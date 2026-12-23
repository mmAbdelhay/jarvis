// The Inbox (design/collab/Inbox.dc.html): a modal sheet over the current view listing everything
// waiting on this person (connect requests, proposed edits, messages to the agent, co-edit
// invitations, missed calls) with a diff review pane for the selected edit. Mounted ONCE: the on*
// pushes cannot be unsubscribed, so state is kept here and the sheet re-renders only while open.
//
// Everything a contact sent (logins, names, titles, message text, paths) is untrusted:
// textContent only, logins in <bdi>. The board's "Room join" item and Rooms chip have no backend
// and are left out.
import type { CollabUpdate } from "../src/core/collab-service.js";
import type { WorkBody, WorkCard } from "../src/core/collab-work.js";
import type { PushRequest } from "../src/core/fix-push.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { pushRequestCard, pushWasDecided } from "./fix-room-dialogs.js";
import { REASONS, cleanText } from "./collab-text.js";
import { icon } from "./collab-icons.js";
import { createModal, rebuildKeepFocus } from "./collab-modal.js";
import { avatar, bdi } from "./collab-ui.js";
import { inboxCount, nextInvitationExpiry } from "./inbox-count.js";
import {
  FILTERS,
  type Filter,
  type InboxSourceData,
  type Item,
  buildItems,
  callKey,
  chipCounts,
  headerLine,
  matches,
} from "./inbox-items.js";
import { type ActResult, createReview } from "./inbox-review.js";
import { btn, clock, el, pathBdi } from "./people-shared.js";
import { hostPlatform, keyLabel, matchChord } from "./keys.js";
import { renderWorkDiff } from "./work-diff.js";

export type InboxApi = Pick<
  RendererApi,
  | "collabRequests"
  | "collabApprove"
  | "collabDecline"
  | "workCards"
  | "workBody"
  | "workApprove"
  | "workReject"
  | "workSendReply"
  | "workRefreshReply"
  | "coeditStatus"
  | "coeditJoin"
  | "callStatus"
  | "collabContacts"
  | "inboxDismissedCalls"
  | "inboxDismissCall"
  | "onCollab"
  | "onWork"
  | "onCoedit"
  | "onCall"
  | "fixroomPending"
  | "fixroomDecidePush"
  | "onFixroom"
>;

/** What a missed call's actions need from the app (the call window, the People view). */
export type InboxOpts = {
  /** Places a call through the call window; called from the button's click. */
  startCall?(logins: string[], kind: "audio" | "video"): void;
  /** Opens the 1:1 conversation with that contact. */
  /** `draft`: what goes in the composer (a request, quoted, to answer it there). */
  openChat?(login: string, draft?: string): void;
};

export type Inbox = {
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
};

const T = () => MESSAGES.inboxUi(PRIMARY_LANGUAGE);

const reasonText = (reason: string | undefined): string => {
  const key = reason ?? "";
  const ar = MESSAGES.peopleUi(PRIMARY_LANGUAGE).reasons[key];
  return ar ?? REASONS[key] ?? T().failed;
};

export function mountInbox(api: InboxApi, opts: InboxOpts = {}): Inbox {
  let data: InboxSourceData = { requests: [], cards: [], invitations: [], history: [] };
  /** Contacts' names (and states), for the missed-call cards' name line. */
  let names = new Map<string, string>();
  const readNames = (): Promise<void> =>
    keep(api.collabContacts?.() ?? Promise.resolve([]), (v) => {
      names = new Map(
        v.flatMap((c) =>
          c.name !== undefined && cleanText(c.name).trim() !== ""
            ? [[c.login, cleanText(c.name, 60)] as [string, string]]
            : [],
        ),
      );
    });
  /** The waiting pushes; one decided here that has left the list stays, with its answer. */
  const setPushes = (next: readonly PushRequest[]): void => {
    const gone = (data.pushes ?? []).filter(
      (p) => !next.some((n) => n.id === p.id) && pushWasDecided(p.id),
    );
    const settled = [...gone, ...(data.settledPushes ?? [])]
      .filter((p) => !next.some((n) => n.id === p.id))
      .slice(0, 5);
    data = { ...data, pushes: next, settledPushes: settled };
  };
  const readDismissed = (): Promise<void> =>
    keep(api.inboxDismissedCalls?.() ?? Promise.resolve([]), (v) => {
      data = { ...data, dismissed: v };
    });
  let filter: Filter = "all";
  let selected: string | undefined;
  let error: string | undefined;
  let lastShape = "";
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const busy = new Set<string>();
  /** Message text of agent cards, fetched once per card. */
  const bodies = new Map<string, { key: string; body: WorkBody | undefined }>();
  const fetching = new Set<string>();
  /** The session picked on an agent card with more than one. */
  const picked = new Map<string, string>();
  /** A pending request's "Handle it as" choice, per card. */
  const handleAs = new Map<string, "agent" | "apply" | "chat">();

  const sheet = el("div", "inbox-sheet");
  sheet.hidden = true;
  const panel = el("div", "inbox-panel");
  sheet.append(panel);
  const aside = el("aside", "inbox-aside");
  const main = el("main", "inbox-main");
  panel.append(aside, main);
  document.body.append(sheet);
  panel.setAttribute("aria-label", T().title);

  const bell = (): HTMLElement | null => document.getElementById("inbox-button");

  const modal = createModal({
    host: sheet,
    dialog: panel,
    hostKey: "inbox",
    onClose: () => {
      data = { ...data, settledPushes: [] };
      bell()?.setAttribute("aria-pressed", "false");
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onNavClick, true);
      clearTimeout(expiryTimer);
    },
    fallbackFocus: () => bell(),
  });

  const act = async (
    id: string,
    call: () => Promise<ActResult>,
    quiet: readonly string[] = [],
  ): Promise<ActResult> => {
    if (busy.has(id)) return { ok: false, reason: "busy" };
    busy.add(id);
    error = undefined;
    render();
    try {
      const result = await call();
      if (!result.ok && !quiet.includes(result.reason ?? "")) error = reasonText(result.reason);
      return result;
    } catch {
      error = T().failed;
      return { ok: false, reason: "failed" };
    } finally {
      busy.delete(id);
      void load();
      render(true);
    }
  };

  const review = createReview(api, {
    act,
    isBusy: (id) => busy.has(id),
    changed: () => render(true),
  });

  // --- data -----------------------------------------------------------------------------------
  const keep = <V>(p: Promise<V>, apply: (v: V) => void): Promise<void> =>
    p.then(apply, () => undefined);
  async function load(): Promise<void> {
    await Promise.all([
      keep(api.collabRequests(), (v) => {
        data = { ...data, requests: v };
      }),
      keep(api.workCards(), (v) => {
        data = { ...data, cards: v.cards };
      }),
      keep(api.coeditStatus(), (v) => {
        data = { ...data, invitations: v.invitations };
      }),
      keep(api.callStatus(), (v) => {
        data = { ...data, history: v.history };
      }),
      readDismissed(),
      readNames(),
      keep(api.fixroomPending?.() ?? Promise.resolve([]), setPushes),
    ]);
    render();
  }

  api.onCollab((update: CollabUpdate) => {
    if ("contacts" in update) void readNames().then(() => render(true));
    if (!("requests" in update)) return;
    data = { ...data, requests: update.requests };
    render();
  });
  api.onWork((snapshot) => {
    data = { ...data, cards: snapshot.cards };
    render();
  });
  api.onCoedit((s) => {
    data = { ...data, invitations: s.invitations };
    render();
  });
  api.onFixroom?.((u) => {
    setPushes(u.pending);
    render();
  });
  api.onCall((event) => {
    if (event.type !== "ended" && event.type !== "history") return;
    void Promise.all([
      keep(api.callStatus(), (v) => {
        data = { ...data, history: v.history };
      }),
      readDismissed(),
    ]).then(() => render());
  });
  void load();

  // --- rows -----------------------------------------------------------------------------------
  /**
   * The body of an agent card, fetched again when its state, reply flag or reply revision
   * changes (a new reply revision is new text). The previous body is shown while it loads.
   */
  const agentBody = (card: WorkCard): WorkBody | undefined => {
    const key = `${card.state}:${card.hasReply === true}:${card.replyRev ?? 0}`;
    const have = bodies.get(card.id);
    if (have?.key !== key && !fetching.has(`${card.id}\n${key}`)) {
      fetching.add(`${card.id}\n${key}`);
      api
        .workBody({ id: card.id })
        .then((b) => bodies.set(card.id, { key, body: b }))
        .catch(() => bodies.set(card.id, { key, body: undefined }))
        .finally(() => {
          fetching.delete(`${card.id}\n${key}`);
          render(true);
        });
    }
    return have?.body;
  };
  /** The frozen reply, only when it is the revision the card names (never a stale one). */
  const replyOf = (card: WorkCard): string | undefined => {
    const body = agentBody(card);
    return body?.replyRev !== undefined && body.replyRev === card.replyRev ? body.reply : undefined;
  };

  const row = (item: Item): HTMLElement => {
    const t = T();
    const box = el("div", `inbox-item${item.key === selected ? " inbox-item--sel" : ""}`);
    box.dataset["k"] = `item:${item.key}`;
    box.tabIndex = 0;
    box.setAttribute("role", "listitem");
    if (item.key === selected) box.setAttribute("aria-current", "true");
    box.addEventListener("click", () => {
      selected = item.key;
      render(true);
    });
    box.addEventListener("keydown", (event) => {
      if ((event.key === "Enter" || event.key === " ") && event.target === box) {
        event.preventDefault();
        selected = item.key;
        render(true);
      }
    });
    const text = el("div", "inbox-item-text");
    const kind = el("div", "inbox-kind");
    const sub = el("div", "inbox-sub");
    const actions = el("div", "inbox-actions");
    const login = (l: string): HTMLElement => bdi(`@${cleanText(l, 39)}`);
    const run = (id: string, call: () => Promise<ActResult>): void => void act(id, call);
    const disabled = (id: string): boolean => busy.has(id);
    const stop = (b: HTMLButtonElement): HTMLButtonElement => {
      b.addEventListener("click", (e) => e.stopPropagation());
      b.disabled = disabled(item.key);
      return b;
    };

    switch (item.kind) {
      case "edit": {
        const c = item.card;
        const sens = (c.sensitive?.length ?? 0) > 0;
        kind.textContent = sens ? `${t.proposedEdit} · ${t.sensitiveTag}` : t.proposedEdit;
        if (sens) kind.classList.add("inbox-kind--warn");
        text.append(kind, el("div", "inbox-title", cleanText(c.title ?? "", 200)));
        sub.append(login(c.login), " · ", pathBdi(c.projectName, 80));
        const n = c.paths?.length ?? 0;
        if (n > 0) sub.append(` · ${t.files(n)}`);
        sub.append(" · ", Object.assign(el("span", "mono"), { textContent: clock(c.at) }));
        text.append(sub);
        box.append(avatar(c.login), text);
        break;
      }
      case "connect": {
        const r = item.req;
        kind.textContent = t.connectRequest;
        const title = el("div", "inbox-title");
        title.append(login(r.displayLogin), t.wantsToConnect);
        text.append(kind, title, el("div", "inbox-verified", t.verified));
        if (r.source === "github-card") text.append(el("div", "inbox-note", t.viaGithub));
        actions.append(
          stop(
            btn(
              t.approve,
              () =>
                run(item.key, () =>
                  api.collabApprove({ login: r.login }).then(() => ({ ok: true })),
                ),
              "people-btn inbox-btn-good",
            ),
          ),
          stop(
            btn(t.decline, () =>
              run(item.key, () => api.collabDecline({ login: r.login }).then(() => ({ ok: true }))),
            ),
          ),
        );
        text.append(actions);
        box.append(avatar(r.login, r.name === undefined ? {} : { name: r.name }), text);
        break;
      }
      case "agent": {
        const c = item.card;
        if (c.kind === "request") {
          requestCard(c, { box, text, kind, sub, actions, login, run, stop });
          break;
        }
        const q = el("div", "inbox-quote", cleanText(agentBody(c)?.text ?? "", 400));
        q.dir = "auto";
        kind.textContent = c.state === "reply-ready" ? t.agentReply : t.agentMessage;
        text.append(kind, q);
        sub.append(login(c.login), " · ", pathBdi(c.projectName, 80));
        text.append(sub);
        if (c.state === "reply-ready") {
          const reply = replyOf(c);
          const pre = el(
            "pre",
            "inbox-reply",
            reply === undefined ? t.loadingReply : cleanText(reply, 600),
          );
          pre.dir = "auto";
          text.append(pre);
          if (c.replyMore === true) text.append(el("div", "inbox-note", t.replyMore));
          if (c.replyMore === true) {
            actions.append(
              stop(
                btn(t.refreshReply, () => run(item.key, () => api.workRefreshReply({ id: c.id }))),
              ),
            );
          }
          const rev = c.replyRev;
          const send = stop(
            btn(
              t.sendReply,
              () => {
                if (rev !== undefined && reply !== undefined) {
                  run(item.key, () => api.workSendReply({ id: c.id, rev }));
                }
              },
              "people-btn inbox-btn-good",
            ),
          );
          send.disabled = send.disabled || reply === undefined || rev === undefined;
          actions.append(
            send,
            stop(btn(t.decline, () => run(item.key, () => api.workReject({ id: c.id })))),
          );
          text.append(actions);
          box.append(avatar(c.login), text);
          break;
        }
        if (c.state !== "pending") {
          text.append(
            el("div", "inbox-note", c.state === "waiting-idle" ? t.waitingIdle : t.waitingReply),
          );
          actions.append(
            stop(btn(t.decline, () => run(item.key, () => api.workReject({ id: c.id })))),
          );
          text.append(actions);
          box.append(avatar(c.login), text);
          break;
        }
        if (c.guardBlocked === true) {
          text.append(el("div", "inbox-note inbox-note--warn", t.guardBlocked));
        }
        const targets = c.targets ?? [];
        let sessionSel: HTMLSelectElement | undefined;
        if (targets.length > 1) {
          sessionSel = el("select", "collab-control inbox-select");
          for (const tg of targets) {
            const o = el("option", undefined, cleanText(tg.label, 80));
            o.value = tg.id;
            sessionSel.append(o);
          }
          sessionSel.value = picked.get(c.id) ?? targets[0]?.id ?? "";
          sessionSel.addEventListener("click", (e) => e.stopPropagation());
          sessionSel.addEventListener("change", () => picked.set(c.id, sessionSel?.value ?? ""));
          text.append(sessionSel);
        }
        actions.append(
          stop(
            btn(
              t.letAgentAnswer,
              () => {
                const sessionId = sessionSel?.value ?? targets[0]?.id;
                run(item.key, () =>
                  api.workApprove(
                    sessionId === undefined || sessionId === ""
                      ? { id: c.id }
                      : { id: c.id, sessionId },
                  ),
                );
              },
              "people-btn inbox-btn-good",
            ),
          ),
          stop(btn(t.decline, () => run(item.key, () => api.workReject({ id: c.id })))),
        );
        text.append(actions);
        box.append(avatar(c.login), text);
        break;
      }
      case "notice": {
        const c = item.card;
        kind.textContent = t.refused;
        kind.classList.add("inbox-kind--bad");
        text.append(kind, el("div", "inbox-title", t.refusedTitle(cleanText(c.title ?? "", 120))));
        text.append(
          el(
            "div",
            "inbox-sub",
            item.reason === "git-dir" ? t.refusedGit : reasonText(item.reason),
          ),
        );
        box.classList.add("inbox-item--dim");
        box.append(avatar(c.login), text);
        break;
      }
      case "coedit": {
        const inv = item.inv;
        kind.textContent = t.coedit;
        const title = el("div", "inbox-title");
        title.append(login(inv.owner), t.invitedYou);
        sub.append(pathBdi(inv.projectKey, 80), ` · ${t.files(inv.files.length)}`);
        text.append(kind, title, sub);
        actions.append(
          stop(
            btn(
              t.join,
              () =>
                run(item.key, async () => {
                  const r = await api.coeditJoin({ sid: inv.sid });
                  if (r.ok) return r;
                  const joinReasons = t.joinReasons;
                  error = joinReasons[r.reason] ?? t.joinFailed;
                  return { ok: true };
                }),
              "people-btn inbox-btn-good",
            ),
          ),
        );
        text.append(actions);
        box.append(avatar(inv.owner), text);
        break;
      }
      case "fixpush": {
        const p = item.push;
        kind.textContent = MESSAGES.fixRoomUi(PRIMARY_LANGUAGE).pushKind;
        const card = pushRequestCard(api, p, {
          fail: (text) => {
            error = text;
            render(true);
          },
          onDecided: () => undefined,
        });
        card.addEventListener("click", (e) => e.stopPropagation());
        sub.append(Object.assign(el("span", "mono"), { textContent: clock(p.at) }));
        text.append(kind, card, sub);
        const bot = el("span", "room-bot");
        bot.append(icon("robot", 17));
        box.append(bot, text);
        break;
      }
      case "call": {
        const r = item.row;
        kind.textContent =
          r.outcome === "declined" ? t.declinedCall : t.missedCall(r.kind === "video");
        kind.classList.add("inbox-kind--bad");
        // The name line like the other cards: the contact's name, then @login.
        const title = el("div", "inbox-title");
        const name = names.get(r.peer.toLowerCase());
        if (name !== undefined) title.append(bdi(name), " ", el("span", "inbox-muted"));
        (title.lastElementChild ?? title).append(login(r.peer));
        sub.append(
          `${r.kind === "video" ? t.videoCall : t.voiceCall} · `,
          Object.assign(el("span", "mono"), {
            textContent: `${clock(r.startedAt)} · ${t.ago(Date.now() - r.startedAt)}`,
          }),
        );
        const dismiss = (): void =>
          run(item.key, async () => {
            data = { ...data, dismissed: await api.inboxDismissCall({ key: callKey(r) }) };
            return { ok: true };
          });
        actions.append(
          stop(
            btn(
              t.callBack,
              () => {
                modal.hide();
                opts.startCall?.([r.peer], "audio");
              },
              "people-btn inbox-btn-good",
            ),
          ),
          stop(
            btn(t.callBackVideo, () => {
              modal.hide();
              opts.startCall?.([r.peer], "video");
            }),
          ),
          stop(
            btn(t.message, () => {
              modal.hide();
              opts.openChat?.(r.peer);
            }),
          ),
          stop(btn(t.dismiss, dismiss, "people-link")),
        );
        text.append(kind, title, sub, actions);
        box.append(avatar(r.peer, name === undefined ? {} : { name }), text);
        break;
      }
    }
    return box;
  };

  /**
   * A pending request (design/collab/beta2/call-extras.html 01 B): the request, then "Handle it
   * as" Ask my agent (pick the session) · Apply the change (a change attached and their role
   * allows it) · Just reply in chat (the chat opens with it quoted), then Decline / Approve.
   */
  function requestCard(
    c: WorkCard,
    p: {
      box: HTMLElement;
      text: HTMLElement;
      kind: HTMLElement;
      sub: HTMLElement;
      actions: HTMLElement;
      login(l: string): HTMLElement;
      run(id: string, call: () => Promise<ActResult>): void;
      stop(b: HTMLButtonElement): HTMLButtonElement;
    },
  ): void {
    const t = T();
    const key = `card:${c.id}`;
    const body = agentBody(c);
    p.kind.textContent = t.requestKind;
    const q = el("div", "inbox-quote", cleanText(body?.text ?? "", 400));
    q.dir = "auto";
    p.sub.append(p.login(c.login), " · ", pathBdi(c.projectName, 80));
    const n = c.paths?.length ?? 0;
    if (c.hasDiff === true) p.sub.append(` · ${t.files(n)}`);
    p.sub.append(" · ", Object.assign(el("span", "mono"), { textContent: clock(c.at) }));
    p.text.append(p.kind, q, p.sub);
    // Asked in a chat (@you-agent): the reply you send also appears in that conversation.
    if (c.inChat === true) p.text.append(el("div", "inbox-note", t.requestInChat));
    const canApply = c.canApply === true;
    let mode = handleAs.get(c.id) ?? "agent";
    if (mode === "apply" && !canApply) mode = "agent";
    p.text.append(el("div", "inbox-hint", t.handleAs));
    const seg = el("div", "inbox-seg");
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", t.handleAs);
    const choice = (value: "agent" | "apply" | "chat", label: string, off = false) => {
      const b = el("button", `inbox-seg-btn${mode === value ? " is-on" : ""}`, label);
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(mode === value));
      b.disabled = off;
      if (off) b.title = t.handleApplyOff;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        handleAs.set(c.id, value);
        render(true);
      });
      return b;
    };
    seg.append(
      choice("agent", t.handleAgent),
      choice("apply", t.handleApply, !canApply),
      choice("chat", t.handleChat),
    );
    p.text.append(seg);
    if ((c.sensitive?.length ?? 0) > 0 && mode === "apply") {
      p.text.append(
        el(
          "div",
          "inbox-note inbox-note--warn",
          `${t.sensitiveBannerTitle} ${(c.sensitive ?? []).join(", ")}`,
        ),
      );
    }
    const targets = c.targets ?? [];
    let sessionSel: HTMLSelectElement | undefined;
    if (mode === "agent") {
      if (c.guardBlocked === true)
        p.text.append(el("div", "inbox-note inbox-note--warn", t.guardBlocked));
      const line = el("div", "inbox-hint inbox-session");
      line.append(`${t.agentSession} `);
      if (targets.length === 0) line.append(t.newSession);
      else {
        sessionSel = el("select", "collab-control inbox-select");
        sessionSel.setAttribute("aria-label", t.agentSession);
        for (const tg of targets) {
          const o = el("option", undefined, cleanText(tg.label, 80));
          o.value = tg.id;
          sessionSel.append(o);
        }
        // The default: the most recent session on that project (the list is most recent first).
        sessionSel.value = picked.get(c.id) ?? targets[0]?.id ?? "";
        sessionSel.addEventListener("click", (e) => e.stopPropagation());
        sessionSel.addEventListener("change", () => picked.set(c.id, sessionSel?.value ?? ""));
        line.append(sessionSel);
      }
      p.text.append(line);
    }
    const approve = (): void => {
      if (mode === "chat") {
        const quoted = (body?.text ?? "")
          .split("\n")
          .map((l) => `> ${l}`)
          .join("\n");
        p.run(key, () => api.workApprove({ id: c.id, as: "chat" }));
        modal.hide();
        opts.openChat?.(c.login, `${quoted}\n\n`);
        return;
      }
      if (mode === "apply") {
        // A sensitive change is never applied from here: the card turns into the full diff
        // review, whose own confirmation applies it.
        p.run(key, () => api.workApprove({ id: c.id, as: "apply" }));
        return;
      }
      const sessionId = sessionSel?.value ?? targets[0]?.id;
      p.run(key, () =>
        api.workApprove(
          sessionId === undefined || sessionId === ""
            ? { id: c.id, as: "agent" }
            : { id: c.id, as: "agent", sessionId },
        ),
      );
    };
    p.actions.append(
      p.stop(btn(t.decline, () => p.run(key, () => api.workReject({ id: c.id })))),
      p.stop(btn(t.approve, approve, "people-btn inbox-btn-good")),
    );
    p.text.append(p.actions);
    p.box.append(avatar(c.login), p.text);
  }

  // --- frame ----------------------------------------------------------------------------------
  const visibleItems = (items: readonly Item[]): Item[] => items.filter((i) => matches(i, filter));

  function renderMain(items: readonly Item[]): HTMLElement[] {
    const t = T();
    const item = items.find((i) => i.key === selected);
    if (item === undefined) {
      return [el("div", "inbox-empty", items.length === 0 ? t.nothing : t.pickItem)];
    }
    if (item.kind === "edit") {
      const part = review.render(item.card);
      return [part.head, part.body, part.foot];
    }
    if (item.kind === "agent") {
      const head = el("div", "inbox-main-head");
      const text = el("div", "inbox-main-text");
      const isRequest = item.card.kind === "request";
      text.append(el("div", "inbox-main-title", isRequest ? t.requestKind : t.agentMessage));
      const sub = el("div", "inbox-main-sub");
      sub.append(
        bdi(`@${cleanText(item.card.login, 39)}`),
        " · ",
        pathBdi(item.card.projectName, 80),
      );
      text.append(sub);
      head.append(avatar(item.card.login), text);
      const body = el("div", "inbox-main-body");
      const pre = el("pre", "inbox-message", agentBody(item.card)?.text ?? "");
      pre.dir = "auto";
      body.append(pre);
      const change = isRequest ? agentBody(item.card)?.diff : undefined;
      if (change !== undefined) {
        // Shown line by line, invisible characters made visible: nothing applies from here.
        body.append(el("div", "inbox-hint", t.attachedChange), renderWorkDiff(change).element);
      }
      if (item.card.state === "reply-ready") {
        const reply = el("pre", "inbox-message", replyOf(item.card) ?? t.loadingReply);
        reply.dir = "auto";
        body.append(el("div", "inbox-hint", t.agentReply), reply);
      }
      return [head, body];
    }
    return [el("div", "inbox-empty", t.noDetail)];
  }

  function render(force = false): void {
    if (!modal.isOpen()) return;
    const now = Date.now();
    const shape = JSON.stringify([data, filter, selected, error, [...busy]]);
    if (!force && shape === lastShape) return;
    lastShape = shape;
    const t = T();
    const all = buildItems(data, now);
    const live = new Set(data.cards.map((c) => c.id));
    review.prune(live);
    for (const id of bodies.keys()) if (!live.has(id)) bodies.delete(id);
    for (const id of picked.keys()) if (!live.has(id)) picked.delete(id);
    const items = visibleItems(all);
    if (!items.some((i) => i.key === selected)) selected = items[0]?.key;

    const counts = chipCounts(data, all, now);
    const waiting = inboxCount(data, now);
    const head = el("div", "inbox-head");
    const h = el("h1", "inbox-title-h", t.title);
    head.append(
      h,
      el("span", "inbox-muted", headerLine(waiting, all, t)),
      el("span", "inbox-grow"),
      el("span", "mono inbox-dim", keyLabel("inbox", hostPlatform())),
    );
    const close = el("button", "people-ibtn inbox-x");
    close.type = "button";
    close.dataset["k"] = "close";
    close.setAttribute("aria-label", t.close);
    close.append(icon("close", 16));
    close.addEventListener("click", () => modal.hide());
    head.append(close);

    const chips = el("div", "inbox-chips");
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", t.filterAria);
    for (const f of FILTERS) {
      const chip = el("button", `inbox-chip${f === filter ? " inbox-chip--on" : ""}`);
      chip.type = "button";
      chip.dataset["k"] = `chip:${f}`;
      chip.setAttribute("aria-pressed", String(f === filter));
      chip.append(t.filters[f]);
      if (counts[f] > 0) chip.append(" ", el("span", "inbox-chip-n", String(counts[f])));
      chip.addEventListener("click", () => {
        filter = f;
        render(true);
      });
      chips.append(chip);
    }

    const list = el("div", "inbox-list");
    list.setAttribute("role", "list");
    if (items.length === 0) list.append(el("div", "inbox-empty", t.nothing));
    for (const item of items) list.append(row(item));
    const parts: HTMLElement[] = [head, chips];
    if (error !== undefined) {
      const err = el("div", "people-error", error);
      err.setAttribute("role", "alert");
      parts.push(err);
    }
    parts.push(list);
    const scroll = aside.querySelector(".inbox-list")?.scrollTop ?? 0;
    rebuildKeepFocus(aside, parts);
    const newList = aside.querySelector(".inbox-list");
    if (newList !== null) newList.scrollTop = scroll;
    rebuildKeepFocus(main, renderMain(items));

    // An invitation lapses with no push: look again when the next one does.
    clearTimeout(expiryTimer);
    const next = nextInvitationExpiry(data.invitations, now);
    if (next !== undefined) {
      expiryTimer = setTimeout(() => render(true), Math.min(next - now + 50, 2 ** 31 - 1));
    }
  }

  // --- keys -----------------------------------------------------------------------------------
  function onKey(event: KeyboardEvent): void {
    if (!modal.isTop()) return;
    if (event.defaultPrevented || event.repeat) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.closest("input, textarea, select") !== null || target.isContentEditable)
    ) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "j" || key === "k") {
      const items = visibleItems(buildItems(data, Date.now()));
      if (items.length === 0) return;
      const at = items.findIndex((i) => i.key === selected);
      const next = items[Math.min(items.length - 1, Math.max(0, at + (key === "j" ? 1 : -1)))];
      if (next === undefined) return;
      event.preventDefault();
      selected = next.key;
      render(true);
      aside.querySelector(".inbox-item--sel")?.scrollIntoView?.({ block: "nearest" });
    } else if (key === "a" || key === "r") {
      const b = main.querySelector<HTMLButtonElement>(
        key === "a" ? ".inbox-apply" : ".inbox-reject",
      );
      if (b === null || b.disabled) return;
      event.preventDefault();
      b.click();
    }
  }

  /** A top-bar tab click leaves the inbox; the bell itself toggles. */
  function onNavClick(event: MouseEvent): void {
    const target = event.target;
    if (target instanceof Element && target.closest(".nav-btn") !== null) modal.hide();
  }

  const inbox: Inbox = {
    open() {
      if (modal.isOpen()) return;
      lastShape = "";
      modal.show(null);
      bell()?.setAttribute("aria-pressed", "true");
      document.addEventListener("keydown", onKey);
      document.addEventListener("click", onNavClick, true);
      render(true);
      // Focus the selected row once the sheet has content.
      (
        aside.querySelector<HTMLElement>(".inbox-item--sel") ??
        aside.querySelector<HTMLElement>("[data-k]")
      )?.focus();
      void load();
    },
    close: () => modal.hide(),
    toggle() {
      if (modal.isOpen()) modal.hide();
      else inbox.open();
    },
    isOpen: () => modal.isOpen(),
  };
  return inbox;
}

/**
 * ⌘⇧A (Ctrl+Shift+A) opens or closes the inbox from anywhere. Capture phase, so a focused
 * terminal or editor never sees the keystroke.
 */
export function wireInboxChord(inbox: Inbox, platform: () => NodeJS.Platform): void {
  document.addEventListener(
    "keydown",
    (event) => {
      if (matchChord(event, platform()) !== "inbox") return;
      event.preventDefault();
      event.stopPropagation();
      inbox.toggle();
    },
    true,
  );
}
