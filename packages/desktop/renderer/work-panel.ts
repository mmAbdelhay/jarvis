import type { Contact } from "@jarvis/core";
import type {
  WorkBody,
  WorkCard,
  WorkOutgoing,
  WorkSnapshot,
  WorkViewing,
} from "../src/core/collab-work.js";
import type { RendererApi } from "../src/ipc.js";
import { watchContacts } from "./collab-contacts.js";
import { renderWorkDiff } from "./work-diff.js";
import { renderShareBanner, renderWorkViewer } from "./work-viewer.js";

// B3 Task 5: the Settings "Working together" panel. Incoming cards (a
// contact's message to your agent, a proposed edit) with Approve / Reject /
// Send reply, what you sent and what came back, the shares you give and
// receive, and the forms to message a contact's agent, propose an edit and
// start a view-only share.
//
// No innerHTML anywhere: every word a contact sent (text, title, diff, reply,
// share text) is assigned through textContent or a textarea's value.
//
// Fix round I7: the pushed snapshot is light; a card's text, diff and reply
// are fetched with `work:body` when the card is shown or its state changes,
// and the shares we receive update through `work:viewingUpdate`.

type Api = Pick<
  RendererApi,
  | "workCards"
  | "workApprove"
  | "workReject"
  | "workSendReply"
  | "workRefreshReply"
  | "workSendMessage"
  | "workProposeEdit"
  | "workShareStart"
  | "workShareStop"
  | "workViewing"
  | "workBody"
  | "onWork"
  | "onWorkViewing"
  | "collabContacts"
  | "onCollab"
  | "collabProjects"
  | "listSessions"
  | "workspaceSnapshot"
>;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, onClick: () => void, extra = ""): HTMLButtonElement {
  const b = el("button", `settings-add${extra}`, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function select(options: Array<[string, string]>, value: string): HTMLSelectElement {
  const s = el("select", "work-select collab-control");
  for (const [v, label] of options) {
    const o = el("option", undefined, label);
    o.value = v;
    s.append(o);
  }
  if (options.some(([v]) => v === value)) s.value = value;
  return s;
}

export const REASONS: Record<string, string> = {
  "no-role": "They no longer have a role that allows this.",
  "not-pending": "This card was already handled.",
  "unknown-session": "That session is gone.",
  "start-failed": "Couldn't start an agent for this project.",
  "does-not-apply": "The diff does not apply to your working tree.",
  "not-a-repo": "The project folder is not the root of a git repository.",
  symlink: "The diff writes through a symbolic link.",
  path: "The diff has a path outside the project.",
  "git-dir": "The diff touches .git.",
  binary: "Binary patches are not accepted.",
  mode: "The diff changes a file mode that is not allowed.",
  malformed: "That is not a unified diff with a diff --git header for every file.",
  invisible: "The diff adds invisible or direction-changing characters.",
  "not-claude": "Messages only go to a Claude Code agent; this project's agent is not one.",
  "too-large": "The diff is too large.",
  offline: "They are not reachable right now.",
  "not-a-contact": "Not one of your contacts.",
  "already-sharing": "You already share something with them.",
  "no-project": "That terminal or session is not in a project with a git origin.",
  empty: "The reply is empty.",
  stale: "The reply changed since you reviewed it. Review it again before sending.",
  "no-change": "There is nothing newer from the agent.",
  "confirm-sensitive": "This diff touches files that can run code. Confirm to apply it.",
  "sensitive-desktop-only":
    "A diff touching files that can run code is applied only on the desktop.",
};
const reasonText = (reason: string): string => REASONS[reason] ?? "That didn't work.";

const OPEN = new Set(["pending", "waiting-idle", "waiting-reply", "reply-ready", "applying"]);

/** C1: the same words as collab-work.ts GUARD_BLOCKED_TEXT (the renderer imports no core values). */
const GUARD_BLOCKED_TEXT = "This session is blocked by a room guard";

/** The reason of an action the owner called off at a confirm (never shown as an error). */
const CANCELLED = "cancelled-by-owner";
/** I2: the extra confirmation before a diff touching sensitive paths is applied. */
const SENSITIVE_CONFIRM =
  "This diff changes files that can run code or change how the repository behaves " +
  "(hooks, scripts, agent or editor settings, CI). Apply it anyway?";

const STATE_TEXT: Record<string, string> = {
  "waiting-idle": "Waiting for the agent to be idle…",
  "waiting-reply": "Waiting for your agent's reply…",
  ended: "Agent session ended.",
};

export function renderWorkPanel(root: HTMLElement, api: Api): () => void {
  let disposed = false;
  let snapshot: WorkSnapshot = { cards: [], outgoing: [], shares: [], viewing: [] };
  let lastShape = "";
  let viewingSeq = "";
  /** Cards whose diff is open for editing, with the owner's current text. */
  const editing = new Map<string, string>();
  /** Card ids with a request in flight. */
  const busy = new Set<string>();
  /** Fetched bodies, keyed by id, with the state they were fetched for. */
  const bodies = new Map<string, { key: string; body: WorkBody | undefined }>();
  const fetching = new Set<string>();
  /** The session the owner picked for a pending message. */
  const picked = new Map<string, string>();

  /** The body for `id` as of `key` (its state); fetches it once and re-renders. */
  const bodyOf = (id: string, key: string): WorkBody | undefined => {
    const have = bodies.get(id);
    if (have?.key !== key && !fetching.has(`${id}\n${key}`)) {
      fetching.add(`${id}\n${key}`);
      api
        .workBody({ id })
        .then((body) => {
          bodies.set(id, { key, body });
          if (!disposed) renderCards(true);
        })
        .catch(() => {})
        .finally(() => fetching.delete(`${id}\n${key}`));
    }
    return have?.body;
  };
  let contacts: Contact[] = [];
  let projectKeys: Array<{ name: string; key: string }> = [];

  const heading = el("div", "lbl", "Working together");
  const banner = el("div", "work-banner-slot");
  const errorLine = el("div", "settings-note work-error");
  const cardsBox = el("div", "work-cards");
  const outgoingBox = el("div", "work-outgoing");
  const viewingBox = el("div", "work-viewing");
  const forms = el("div", "work-forms");
  root.replaceChildren(heading, banner, errorLine, cardsBox, outgoingBox, viewingBox, forms);

  const showError = (text: string | undefined): void => {
    errorLine.textContent = text ?? "";
  };

  /** Runs a work call; a refusal or a rejection becomes one short line. */
  const act = async (
    id: string | undefined,
    call: () => Promise<{ ok: boolean; reason?: string }>,
  ): Promise<boolean> => {
    showError(undefined);
    if (id !== undefined) {
      if (busy.has(id)) return false;
      busy.add(id);
      renderCards(true);
    }
    try {
      const result = await call();
      // A confirm the owner cancelled is not an error: nothing happened.
      if (!result.ok && result.reason !== CANCELLED) showError(reasonText(result.reason ?? ""));
      return result.ok;
    } catch {
      showError("That didn't work.");
      return false;
    } finally {
      if (id !== undefined) {
        busy.delete(id);
        renderCards(true);
      }
    }
  };

  function cardView(card: WorkCard): HTMLElement {
    const box = el("article", `work-card work-card--${card.state}`);
    const disabled = busy.has(card.id);
    /** I6: Apply stays off until the owner can see the whole diff. */
    let applyBlocked = false;
    const title =
      card.kind === "agent-msg"
        ? `@${card.login} → your agent in ${card.projectName}`
        : `@${card.login} proposes an edit to ${card.projectName}: ${card.title ?? ""}`;
    box.append(el("div", "work-card-title", title));
    const actions = el("div", "work-card-actions");
    // The reply revision is part of the key: a new revision is fetched again.
    const body = bodyOf(card.id, `${card.state}:${card.hasReply === true}:${card.replyRev ?? 0}`);
    if (card.kind === "agent-msg") {
      box.append(el("pre", "work-card-text", body?.text ?? ""));
      if (card.state === "pending") {
        if (card.guardBlocked === true) {
          box.append(
            el("div", "settings-note work-guard work-sensitive", `${GUARD_BLOCKED_TEXT}.`),
          );
        }
        const targets = card.targets ?? [];
        let target: HTMLSelectElement | undefined;
        if (targets.length > 0) {
          target = select(
            targets.map((t) => [t.id, `Session: ${t.label}`]),
            picked.get(card.id) ?? targets[0]?.id ?? "",
          );
          target.addEventListener("change", () => picked.set(card.id, target?.value ?? ""));
          box.append(target);
          // C1: say which sessions a room is instructing before the owner picks one.
          const guarded = targets.filter((t) => t.roomGuard === true);
          if (guarded.length > 0) {
            box.append(
              el(
                "div",
                "settings-note work-guard",
                `${GUARD_BLOCKED_TEXT}: ${guarded.map((t) => t.label).join(", ")}`,
              ),
            );
          }
        } else {
          box.append(el("div", "settings-note", "Approving starts this project's agent."));
        }
        actions.append(
          button("Approve", () => {
            const sessionId = target?.value;
            void act(card.id, () =>
              api.workApprove(
                sessionId === undefined || sessionId === ""
                  ? { id: card.id }
                  : { id: card.id, sessionId },
              ),
            );
          }),
          button("Reject", () => void act(card.id, () => api.workReject({ id: card.id }))),
        );
      } else if (card.state === "waiting-idle" || card.state === "waiting-reply") {
        box.append(el("div", "settings-note", STATE_TEXT[card.state] ?? card.state));
        actions.append(
          button("Decline", () => void act(card.id, () => api.workReject({ id: card.id }))),
        );
      } else if (card.state === "reply-ready") {
        box.append(el("div", "settings-note", "Your agent's reply — review before sending:"));
        // Only the revision on screen is ever sent; until it is fetched there is nothing to send.
        const rev = body?.replyRev === card.replyRev ? body?.replyRev : undefined;
        box.append(el("pre", "work-card-reply", rev === undefined ? "" : (body?.reply ?? "")));
        if (card.replyMore === true) {
          box.append(el("div", "settings-note", "The agent added more since this reply."));
          actions.append(
            button(
              "Refresh reply",
              () => void act(card.id, () => api.workRefreshReply({ id: card.id })),
            ),
          );
        }
        const sendBtn = button("Send reply", () => {
          if (rev !== undefined) void act(card.id, () => api.workSendReply({ id: card.id, rev }));
        });
        sendBtn.disabled = rev === undefined;
        actions.append(
          sendBtn,
          button("Decline", () => void act(card.id, () => api.workReject({ id: card.id }))),
        );
      } else {
        box.append(el("div", "settings-note", STATE_TEXT[card.state] ?? card.state));
      }
    } else {
      if (card.paths !== undefined && card.paths.length > 0) {
        box.append(el("div", "settings-note", `Files: ${card.paths.join(", ")}`));
      }
      if (card.sensitive !== undefined && card.sensitive.length > 0) {
        box.append(
          el(
            "div",
            "settings-note work-sensitive",
            `⚠ Warning — can run code or change how the repository behaves: ${card.sensitive.join(", ")}`,
          ),
        );
      }
      const draft = editing.get(card.id);
      const diff = renderWorkDiff(draft ?? body?.diff ?? "", {
        editable: draft !== undefined && card.state === "pending",
      });
      const box2 = diff.element.querySelector("textarea");
      box2?.addEventListener("input", () => editing.set(card.id, box2.value));
      box.append(diff.element);
      if (card.state === "pending") {
        if (diff.truncated) {
          box.append(el("div", "settings-note", "Open Edit diff to review the whole change."));
        }
        applyBlocked = diff.truncated || body?.diff === undefined;
        const applyButton = button("Apply", () => {
          const edited = editing.get(card.id);
          const input: { id: string; editedDiff?: string; confirmSensitive?: true } =
            edited === undefined ? { id: card.id } : { id: card.id, editedDiff: edited };
          // I2: sensitive paths need the owner's extra confirmation, asked up front when the
          // card names them, or when the service finds them in an edited diff.
          if ((card.sensitive?.length ?? 0) > 0) {
            if (!window.confirm(SENSITIVE_CONFIRM)) return;
            input.confirmSensitive = true;
          }
          void act(card.id, async () => {
            const first = await api.workApprove(input);
            if (first.ok || first.reason !== "confirm-sensitive") return first;
            // Cancelled: the card stays pending and the owner's edited diff stays.
            if (!window.confirm(SENSITIVE_CONFIRM)) return { ok: false, reason: CANCELLED };
            return api.workApprove({ ...input, confirmSensitive: true });
          }).then((ok) => {
            if (ok) editing.delete(card.id);
          });
        });
        actions.append(
          applyButton,
          button(draft === undefined ? "Edit diff" : "Discard edits", () => {
            if (draft === undefined) editing.set(card.id, body?.diff ?? "");
            else editing.delete(card.id);
            renderCards(true);
          }),
          button("Reject", () => void act(card.id, () => api.workReject({ id: card.id }))),
        );
      } else {
        const note = card.state === "failed" ? `failed: ${card.detail ?? ""}` : card.state;
        box.append(el("div", "settings-note", note));
      }
    }
    for (const b of actions.querySelectorAll("button")) b.disabled = disabled;
    if (applyBlocked) {
      for (const b of actions.querySelectorAll("button")) {
        if (b.textContent === "Apply") b.disabled = true;
      }
    }
    if (actions.childElementCount > 0) box.append(actions);
    return box;
  }

  function outgoingView(item: WorkOutgoing): HTMLElement {
    const row = el("div", "work-outgoing-row");
    const body =
      item.kind === "agent-msg"
        ? bodyOf(item.id, `${item.state}:${item.hasReply === true}`)
        : undefined;
    const what =
      item.kind === "agent-msg"
        ? `To @${item.login}'s agent: ${body?.text ?? ""}`
        : `Edit for @${item.login}: ${item.title ?? ""}`;
    row.append(el("div", undefined, what), el("div", "settings-note", item.state));
    if (body?.reply !== undefined) row.append(el("pre", "work-card-reply", body.reply));
    if (item.detail !== undefined) row.append(el("div", "settings-note", item.detail));
    return row;
  }

  function renderCards(force = false): void {
    if (disposed) return;
    const shape = JSON.stringify([snapshot.cards, snapshot.outgoing, snapshot.shares]);
    if (!force && shape === lastShape) return;
    lastShape = shape;
    const bannerNode = renderShareBanner(snapshot.shares, (id) => {
      void act(undefined, () => api.workShareStop({ id }));
    });
    banner.replaceChildren(...(bannerNode ? [bannerNode] : []));
    const open = snapshot.cards.filter((c) => OPEN.has(c.state));
    const done = snapshot.cards.filter((c) => !OPEN.has(c.state)).slice(0, 10);
    cardsBox.replaceChildren(
      ...(open.length + done.length === 0
        ? [el("div", "settings-note", "No requests from contacts.")]
        : [...open, ...done].map(cardView)),
    );
    outgoingBox.replaceChildren(
      ...(snapshot.outgoing.length === 0
        ? []
        : [el("div", "lbl", "Sent"), ...snapshot.outgoing.slice(0, 10).map(outgoingView)]),
    );
  }

  async function renderViewing(): Promise<void> {
    const seq = JSON.stringify(snapshot.viewing.map((v) => [v.id, v.seq, v.state]));
    if (seq === viewingSeq) return;
    viewingSeq = seq;
    if (snapshot.viewing.length === 0) {
      viewingBox.replaceChildren();
      return;
    }
    let list: Awaited<ReturnType<Api["workViewing"]>>;
    try {
      list = await api.workViewing({});
    } catch {
      return;
    }
    if (disposed) return;
    viewingBox.replaceChildren(
      ...list.map((v) =>
        renderWorkViewer(v, (id) => void act(undefined, () => api.workShareStop({ id }))),
      ),
    );
  }

  const apply = (next: WorkSnapshot): void => {
    if (disposed) return;
    snapshot = next;
    const live = new Set([...next.cards, ...next.outgoing].map((x) => x.id));
    for (const id of bodies.keys()) if (!live.has(id)) bodies.delete(id);
    for (const id of picked.keys()) if (!live.has(id)) picked.delete(id);
    renderCards();
    void renderViewing();
  };

  const applyViewing = (viewing: WorkViewing[]): void => {
    if (disposed) return;
    snapshot = { ...snapshot, viewing };
    void renderViewing();
  };

  // ---- forms (built once, so typing survives updates) ------------------

  /** The forms' contact selects, refilled whenever the contact list changes. */
  const contactSelects: HTMLSelectElement[] = [];
  const contactOptions = (): Array<[string, string]> =>
    contacts.filter((c) => c.state === "active").map((c) => [c.login, `@${c.displayLogin}`]);
  const contactSelect = (): HTMLSelectElement => {
    const s = select(contactOptions(), "");
    contactSelects.push(s);
    return s;
  };
  const refillContacts = (): void => {
    const options = contactOptions();
    for (const s of contactSelects) {
      const previous = s.value;
      s.replaceChildren(...select(options, "").childNodes);
      s.value = options.some(([v]) => v === previous) ? previous : (options[0]?.[0] ?? "");
    }
  };
  const projectSelect = (): HTMLSelectElement =>
    select(
      projectKeys.map((p) => [p.key, p.name]),
      "",
    );

  function buildForms(): void {
    const message = el("div", "work-form");
    const mContact = contactSelect();
    const mProject = projectSelect();
    const mText = el("textarea", "work-form-text collab-control");
    mText.placeholder = "Ask their agent…";
    message.append(
      el("div", "lbl", "Message a contact's agent"),
      mContact,
      mProject,
      mText,
      button("Send", () => {
        void act(undefined, () =>
          api.workSendMessage({
            login: mContact.value,
            project: mProject.value,
            text: mText.value,
          }),
        ).then((ok) => {
          if (ok) mText.value = "";
        });
      }),
    );

    const edit = el("div", "work-form");
    const eContact = contactSelect();
    const eProject = projectSelect();
    const eTitle = el("input", "work-form-title collab-control");
    eTitle.placeholder = "Title";
    eTitle.maxLength = 120;
    const eDiff = el("textarea", "work-form-text work-diff-edit collab-control");
    eDiff.placeholder = "Paste a unified diff (git diff)";
    edit.append(
      el("div", "lbl", "Propose an edit"),
      eContact,
      eProject,
      eTitle,
      eDiff,
      button("Send proposal", () => {
        void act(undefined, () =>
          api.workProposeEdit({
            login: eContact.value,
            project: eProject.value,
            title: eTitle.value,
            diff: eDiff.value,
          }),
        ).then((ok) => {
          if (ok) {
            eTitle.value = "";
            eDiff.value = "";
          }
        });
      }),
    );

    const share = el("div", "work-form");
    const sContact = contactSelect();
    const sTarget = select([], "");
    share.append(
      el("div", "lbl", "Share a view (read only)"),
      sContact,
      sTarget,
      button("Refresh", () => void loadTargets(sTarget)),
      button("Start sharing", () => {
        const [kind, id] = sTarget.value.split("\n");
        if (id === undefined || id === "") return;
        void act(undefined, () =>
          api.workShareStart(
            kind === "terminal"
              ? { login: sContact.value, terminalId: id }
              : { login: sContact.value, sessionId: id },
          ),
        );
      }),
    );
    forms.replaceChildren(message, edit, share);
    void loadTargets(sTarget);
  }

  async function loadTargets(target: HTMLSelectElement): Promise<void> {
    const options: Array<[string, string]> = [];
    try {
      const sessions = await api.listSessions();
      for (const s of sessions) {
        if (s.project === null || s.state === "done" || s.state === "dead") continue;
        options.push([`session\n${s.id}`, `Agent session · ${s.project}`]);
      }
      const ws = await api.workspaceSnapshot();
      for (const t of ws.tabs) {
        if (t.kind !== "terminal") continue;
        const name = t.customTitle ?? (t.title !== "" ? t.title : "Terminal");
        options.push([`terminal\n${t.id}`, `${name} · ${t.project}`]);
      }
    } catch {
      // Leave the list as it is.
    }
    if (disposed) return;
    const previous = target.value;
    target.replaceChildren(...select(options, "").childNodes);
    target.value = options.some(([v]) => v === previous) ? previous : (options[0]?.[0] ?? "");
  }

  void (async () => {
    try {
      const projects = await api.collabProjects();
      projectKeys = projects.flatMap((p) =>
        p.key === undefined ? [] : [{ name: p.name, key: p.key }],
      );
    } catch {
      // The project selects stay empty; the cards still work.
    }
    if (!disposed) buildForms();
  })();
  // Read again on every collab push and when the panel comes into view: collab may not be ready
  // at mount, and a contact added later must show up in the selects.
  const stopContacts = watchContacts(root, api, (list) => {
    if (disposed) return;
    contacts = list;
    refillContacts();
  });

  api.onWork(apply);
  api.onWorkViewing((update) => applyViewing(update.viewing));
  api
    .workCards()
    .then(apply)
    .catch(() => showError("Couldn't load requests."));
  renderCards(true);

  return () => {
    disposed = true;
    stopContacts();
  };
}
