// PR fix rooms, the dialogs (design/collab/beta2/fix-room.html, screens 2, 4 and 6): the open
// dialog (who is in the room), the connect picker (which agent session gets the room), the push
// request card (Push / Not yet) and the room panel (header, findings, the room's own stream).
//
// Nothing here draws a token, a path, a URL or a command: services answer with codes and plain
// fields, every code maps to a line in MESSAGES.fixRoomUi, and anything unmapped says a generic
// "something went wrong". Names and texts from other people are textContent only.
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./collab-text.js";
import { createModal } from "./collab-modal.js";
import { bdi } from "./collab-ui.js";
import { el } from "./people-shared.js";

export type FixApi = Pick<
  RendererApi,
  | "fixroomOpenOptions"
  | "fixroomOpen"
  | "fixroomSetMembers"
  | "fixroomJoin"
  | "fixroomDecline"
  | "fixroomConnectOptions"
  | "fixroomConnect"
  | "fixroomDisconnect"
  | "fixroomDecidePush"
  | "collabProjects"
  | "collabSetRole"
  | "collabContacts"
  | "roomsMessages"
  | "roomsTasks"
  | "roomsPost"
>;

const T = () => MESSAGES.fixRoomUi(PRIMARY_LANGUAGE);
const NAME_MAX = 40;
const BRIEF_MAX = 8000;
const WORKTREE_MAX = 200;

type Sheet = { body: HTMLElement; foot: HTMLElement; close(): void };

/** A modal sheet over the window: Esc closes, Tab stays inside, a click on the scrim closes. */
function makeSheet(title: string, className: string, onClose?: () => void): Sheet {
  const host = el("div", "fixroom-scrim");
  const dialog = el("div", `fixroom-dialog ${className}`);
  dialog.setAttribute("aria-label", title);
  const heading = el("h4", "fixroom-title");
  heading.dir = "auto";
  heading.textContent = title;
  const body = el("div", "fixroom-body");
  const foot = el("div", "fixroom-foot");
  dialog.append(heading, body, foot);
  host.append(dialog);
  document.body.append(host);
  const modal = createModal({
    host,
    dialog,
    hostKey: className,
    onClose: () => {
      host.remove();
      onClose?.();
    },
  });
  host.addEventListener("mousedown", (e) => {
    if (e.target === host) modal.hide();
  });
  modal.show();
  return { body, foot, close: () => modal.hide() };
}

function button(label: string, run: () => void, className = "people-btn"): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", run);
  return b;
}

const login = (l: string): string => `@${cleanText(l, NAME_MAX)}`;

// ---- the open dialog ---------------------------------------------------------------------------

export type OpenDialogOpts = {
  conv: string;
  root: string;
  /** "owner/repo", for the title and to find the project the role is raised on. */
  repo: string;
  number: number;
  fail(text: string): void;
  onOpened(team: string): void;
  /** "+ Add a contact": the Add person dialog (it replaces this one). */
  addContact?(): void;
};

/** "Open fix room for owner/repo#n": choose who is in the room, then create it. */
export function openFixRoomDialog(api: FixApi, o: OpenDialogOpts): void {
  const t = T();
  const ref = `${cleanText(o.repo, 80)}#${o.number}`;
  const sheet = makeSheet(t.openTitle(ref), "fixroom-open");
  sheet.body.append(el("div", "fixroom-sub", t.openSub(t.roomName(ref))));
  const list = el("div", "fixroom-list");
  const status = el("div", "fixroom-status");
  status.setAttribute("role", "status");
  const hint = el("div", "fixroom-hint", t.onlineHint);
  const addRow = el("div", "fixroom-member fixroom-member--add");
  if (o.addContact !== undefined) {
    const add = o.addContact;
    addRow.append(button(t.addContact, add, "people-link"));
  }
  sheet.body.append(list, addRow, status, hint);
  const create = button(t.create, () => submit(), "people-btn people-btn--pri");
  sheet.foot.append(button(t.cancel, sheet.close), create);
  create.disabled = true;

  type Row = Awaited<ReturnType<FixApi["fixroomOpenOptions"]>>;
  let rows: { login: string; role: string; box?: HTMLInputElement }[] = [];
  /** The person's own ticks survive a redraw (after a role was raised). */
  const ticked = new Map<string, boolean>();

  const raise = async (who: string): Promise<void> => {
    if (!window.confirm(t.confirmRaise(login(who)))) return;
    try {
      const wanted = `github.com/${o.repo.toLowerCase()}`;
      const project = (await api.collabProjects()).find((p) => p.key?.toLowerCase() === wanted);
      if (project?.key === undefined) throw new Error("no project");
      await api.collabSetRole({ login: who, projectId: project.key, role: "agent-chat" });
      ticked.set(who, true);
      await load();
    } catch {
      status.textContent = t.roleRaiseFailed;
    }
  };

  const draw = (res: Extract<Row, { members: unknown }>): void => {
    rows = [];
    list.replaceChildren();
    const you = el("div", "fixroom-member fixroom-member--you");
    const lock = el("input");
    lock.type = "checkbox";
    lock.checked = true;
    lock.disabled = true;
    lock.setAttribute("aria-label", t.you);
    const name = el("div", "fixroom-member-name");
    // "PR author" only when our own gh data says so; otherwise we host as the first tracker.
    const why = `· ${t.reason(res.self === "author" ? "author" : "first-tracker")} · ${t.hostChip}`;
    name.append(t.you, " ", el("span", "fixroom-why", why));
    you.append(lock, name);
    list.append(you);
    for (const m of res.members) {
      const row = el("div", "fixroom-member");
      const box = el("input");
      box.type = "checkbox";
      box.dataset["login"] = m.login;
      const usable = m.role === "ok";
      box.disabled = !usable;
      box.checked = usable && (ticked.get(m.login) ?? m.checked);
      box.setAttribute("aria-label", login(m.login));
      box.addEventListener("change", () => ticked.set(m.login, box.checked));
      const nameBox = el("div", "fixroom-member-name");
      nameBox.append(
        bdi(login(m.login)),
        " ",
        el("span", "fixroom-why", `· ${t.reason(m.reason)}`),
      );
      row.append(box, nameBox);
      if (m.role === "ok") row.append(el("span", "fixroom-chip fixroom-chip--good", t.agentChat));
      else if (m.role === "needs-agent-chat") {
        row.classList.add("fixroom-member--warn");
        nameBox.append(el("div", "fixroom-why fixroom-why--warn", t.needsRole));
        row.append(button(t.raiseRole, () => void raise(m.login)));
      } else {
        row.classList.add("fixroom-member--off");
        nameBox.append(el("div", "fixroom-why", t.notInChat));
      }
      rows.push({ login: m.login, role: m.role, box });
      list.append(row);
    }
    create.disabled = false;
  };

  const load = async (): Promise<void> => {
    let res: Row;
    try {
      res = await api.fixroomOpenOptions({ conv: o.conv, root: o.root });
    } catch {
      sheet.close();
      o.fail(t.connectError("open-failed"));
      return;
    }
    if ("error" in res) {
      sheet.close();
      o.fail(t.connectError(res.error));
      return;
    }
    draw(res);
  };

  let busy = false;
  const submit = (): void => {
    if (busy) return;
    const members = rows.filter((r) => r.box?.checked === true).map((r) => r.login);
    if (members.length === 0) {
      status.textContent = t.noMembers;
      return;
    }
    busy = true;
    create.disabled = true;
    status.textContent = "";
    api.fixroomOpen({ conv: o.conv, root: o.root, members }).then(
      (res) => {
        busy = false;
        if ("error" in res) {
          create.disabled = false;
          status.textContent = t.connectError(res.error);
          return;
        }
        sheet.close();
        o.onOpened(res.team);
      },
      () => {
        busy = false;
        create.disabled = false;
        status.textContent = t.connectError("open-failed");
      },
    );
  };

  status.textContent = t.loading;
  void load().then(() => {
    if (status.textContent === t.loading) status.textContent = "";
  });
}

// ---- the connect picker ------------------------------------------------------------------------

/** Pickers waiting for a restart-into-room to finish, by session id. */
const connectWaiters = new Map<string, (error: string | undefined) => void>();

/**
 * A `fixroom:update` connect result: hands it to the picker waiting for that session and says
 * whether one did (so the caller shows an error itself only when none was).
 */
export function noteFixConnect(c: { sessionId: string; error?: string }): boolean {
  const waiter = connectWaiters.get(c.sessionId);
  if (waiter === undefined) return false;
  connectWaiters.delete(c.sessionId);
  waiter(c.error);
  return true;
}

export type PickerOpts = {
  team: string;
  /** The room's name, for the title. */
  title: string;
  fail(text: string): void;
  /** The connect was accepted (started, or waiting for the session to idle / exit). */
  onConnected?(): void;
};

/** "Connect an agent to <room>": one existing session (restarted into the room) or a new one. */
export function openConnectPicker(api: FixApi, o: PickerOpts): void {
  const t = T();
  let waitingOn: string | undefined;
  const sheet = makeSheet(t.pickerTitle(cleanText(o.title, 80)), "fixroom-picker", () => {
    if (waitingOn !== undefined) connectWaiters.delete(waitingOn);
  });
  sheet.body.append(el("div", "fixroom-sub", t.pickerSub));
  const status = el("div", "fixroom-status");
  status.setAttribute("role", "status");
  sheet.body.append(el("div", "fixroom-status", t.loading));
  const goBtn = button(t.connect, () => void go(), "people-btn people-btn--pri");
  goBtn.disabled = true;
  sheet.foot.append(button(t.cancel, sheet.close), goBtn);

  type Opts = Awaited<ReturnType<FixApi["fixroomConnectOptions"]>>;
  let opts: Opts | undefined;
  let mode: "existing" | "new" = "existing";
  const sel = el("select", "fixroom-session");
  const callout = el("div", "fixroom-callout");
  const account = el("select", "fixroom-account");
  const worktree = el("input", "fixroom-worktree mono");
  worktree.type = "text";
  worktree.dir = "ltr";
  worktree.maxLength = WORKTREE_MAX;
  worktree.placeholder = t.worktreePlaceholder;
  const brief = el("textarea", "fixroom-brief");
  brief.dir = "auto";
  brief.rows = 4;
  brief.maxLength = BRIEF_MAX;
  const newBox = el("div", "fixroom-new");

  const chosen = (): Opts["sessions"][number] | undefined =>
    opts?.sessions.find((s) => s.id === sel.value);
  const isBusy = (s: Opts["sessions"][number]): boolean =>
    s.owner === "jarvis" && (s.state === "running" || s.state === "starting");

  const sync = (): void => {
    newBox.hidden = mode !== "new";
    sel.disabled = mode !== "existing";
    callout.replaceChildren();
    callout.hidden = true;
    const s = chosen();
    if (mode !== "existing" || s === undefined) return;
    callout.hidden = false;
    if (s.owner === "terminal") {
      callout.append(el("b", undefined, t.quitTitle), el("br"), t.quitBody);
    } else {
      callout.append(
        el("b", undefined, t.restartTitle),
        el("br"),
        isBusy(s) ? t.restartBusy : t.restartBody,
      );
      if (isBusy(s)) callout.append(" ", el("span", "fixroom-chip fixroom-chip--wait", t.busy));
    }
  };

  const radio = (value: "existing" | "new", label: string): HTMLLabelElement => {
    const lab = el("label", "fixroom-opt-head");
    const r = el("input");
    r.type = "radio";
    r.name = "fixroom-target";
    r.value = value;
    r.checked = mode === value;
    r.addEventListener("change", () => {
      if (!r.checked) return;
      mode = value;
      status.textContent = "";
      sync();
    });
    lab.append(r, " ", label);
    return lab;
  };

  const draw = (res: Opts): void => {
    opts = res;
    // With no session to resume, the only target there is is a new one.
    if (res.sessions.length === 0) mode = "new";
    for (const s of res.sessions) {
      const o2 = el("option");
      o2.value = s.id;
      const parts = [cleanText(s.label, 60)];
      if (s.branch !== undefined) parts.push(cleanText(s.branch, 60));
      parts.push(t.ago(s.agoMs));
      if (s.owner === "terminal") parts.push(t.terminal);
      o2.textContent = parts.join(" · ");
      sel.append(o2);
    }
    sel.addEventListener("change", sync);
    for (const a of res.accounts) {
      const o2 = el("option");
      o2.value = a.agentId;
      o2.textContent = `${cleanText(a.label, 60)}${a.isDefault ? ` ${t.accountDefault}` : ""}`;
      account.append(o2);
    }
    const def = res.accounts.find((a) => a.isDefault);
    if (def !== undefined) account.value = def.agentId;
    worktree.value = res.defaultWorktree;
    brief.value = res.brief;

    const accLab = el("label", "fixroom-field");
    accLab.append(el("span", "fixroom-field-lbl", t.account), account);
    const wtLab = el("label", "fixroom-field");
    wtLab.append(el("span", "fixroom-field-lbl", t.worktree), worktree);
    const briefLab = el("label", "fixroom-field fixroom-field--brief");
    briefLab.append(el("span", "fixroom-field-lbl", t.brief), brief);
    newBox.append(accLab, wtLab, briefLab);

    const existingOpt = el("div", "fixroom-opt");
    const existingHead = radio("existing", t.existing);
    existingHead.append(" ", sel, " ", el("span", "fixroom-chip", t.resumes));
    existingOpt.append(existingHead);
    if (res.sessions.length === 0) existingOpt.append(el("div", "fixroom-why", t.noSessions));
    const newOpt = el("div", "fixroom-opt");
    newOpt.append(radio("new", t.newSession), newBox);
    sheet.body.replaceChildren(
      el("div", "fixroom-sub", t.pickerSub),
      existingOpt,
      newOpt,
      callout,
      el("div", "fixroom-hint", t.guardrail),
      status,
    );
    sync();
    goBtn.disabled = false;
  };

  let busy = false;
  const go = async (): Promise<void> => {
    if (busy || opts === undefined) return;
    status.textContent = "";
    let target: Parameters<FixApi["fixroomConnect"]>[0]["target"];
    if (mode === "existing") {
      const s = chosen();
      if (s === undefined) {
        status.textContent = t.noTarget;
        return;
      }
      // A session Jarvis runs is ended and resumed: asked first. A terminal one is only waited for.
      if (s.owner === "jarvis" && !window.confirm(t.restartAsk)) return;
      target = { kind: "existing", sessionId: s.id };
    } else {
      const agentId = account.value;
      const wt = worktree.value.trim();
      const text = brief.value.trim();
      if (agentId === "" || wt === "" || text === "") {
        status.textContent =
          agentId === "" ? t.needAccount : wt === "" ? t.needWorktree : t.needBrief;
        return;
      }
      target = { kind: "new", agentId, worktree: wt, brief: text };
    }
    busy = true;
    goBtn.disabled = true;
    try {
      const res = await api.fixroomConnect({ team: o.team, target });
      if ("error" in res) {
        status.textContent = t.connectError(res.error);
        goBtn.disabled = false;
        return;
      }
      o.onConnected?.();
      if (res.phase === "started") {
        sheet.close();
        return;
      }
      status.textContent = res.phase === "waiting-idle" ? t.phaseWaitingIdle : t.phaseWaitingExit;
      // The restart happens later: its result closes this sheet or says why it did not work.
      waitingOn = res.sessionId;
      connectWaiters.set(res.sessionId, (error) => {
        if (error === undefined) {
          sheet.close();
          return;
        }
        status.textContent = t.connectError(error);
        goBtn.disabled = false;
      });
    } catch {
      status.textContent = t.connectError("start-failed");
      goBtn.disabled = false;
    } finally {
      busy = false;
    }
  };

  api.fixroomConnectOptions({ team: o.team }).then(draw, () => {
    sheet.close();
    o.fail(t.connectError("open-failed"));
  });
}

// ---- the push request --------------------------------------------------------------------------

export type PushCardOpts = {
  fail(text: string): void;
  /** Something was decided (or went stale): the lists should be read again. */
  onDecided(): void;
};

type PushOutcome =
  | { state: "busy" }
  /** `retry`: a push GitHub refused or that failed can be asked again; the rest is final. */
  | { state: "done" | "bad"; text: string; retry: boolean };

/** What became of each request, kept outside the cards: a list that is drawn again while the push
 *  runs (the pending list changes at once) must still show the answer when it arrives. */
const outcomes = new Map<string, PushOutcome>();
const OUTCOMES_KEPT = 50;
const appliers = new WeakMap<HTMLElement, (o: PushOutcome | undefined) => void>();

function setOutcome(id: string, o: PushOutcome): void {
  outcomes.delete(id);
  outcomes.set(id, o);
  for (const k of outcomes.keys()) {
    if (outcomes.size <= OUTCOMES_KEPT) break;
    outcomes.delete(k);
  }
  for (const c of document.querySelectorAll<HTMLElement>(".fixroom-push")) {
    if (c.dataset["push"] === id) appliers.get(c)?.(o);
  }
}

/** Whether a request was ever decided from this window (its card should outlive the waiting list). */
export function pushWasDecided(id: string): boolean {
  return outcomes.has(id);
}

/** Forgets every answer (tests). */
export function forgetPushOutcomes(): void {
  outcomes.clear();
}

/** The answer line of a request that is no longer waiting, for a thread line to keep showing. */
export function pushOutcomeText(id: string): string | undefined {
  const o = outcomes.get(id);
  return o === undefined || o.state === "busy" ? undefined : o.text;
}

/** One request, as buttons: Push (Jarvis pushes now) / Not yet. `line` is what is being asked;
 *  `head` is the commit the request names, shown shortened once it is pushed. */
export function pushDecisionCard(
  api: Pick<FixApi, "fixroomDecidePush">,
  p: { id: string; line: string; head?: string },
  o: PushCardOpts,
): HTMLElement {
  const t = T();
  const card = el("div", "fixroom-push");
  card.dataset["push"] = p.id;
  const title = el("div", "fixroom-push-line");
  title.dir = "auto";
  title.textContent = cleanText(p.line, 300);
  const sub = el("div", "fixroom-why", t.onlyYou);
  const note = el("div", "fixroom-push-note");
  note.setAttribute("role", "status");
  const acts = el("div", "fixroom-push-acts");
  const go = button(t.push, () => decide(true), "people-btn people-btn--good fixroom-push-go");
  const no = button(t.notYet, () => decide(false), "people-btn fixroom-push-no");
  acts.append(go, no);
  card.append(title, sub, acts, note);
  // Draws the stored state: the buttons go away after a final answer and the card says what happened.
  const apply = (out: PushOutcome | undefined): void => {
    const waiting = out?.state === "busy";
    go.disabled = waiting;
    no.disabled = waiting;
    if (out === undefined || out.state === "busy") {
      note.textContent = "";
      return;
    }
    note.textContent = out.text;
    note.className = `fixroom-push-note fixroom-push-note--${out.state}`;
    if (!out.retry) {
      acts.remove();
      sub.remove();
    }
  };
  appliers.set(card, apply);
  apply(outcomes.get(p.id));
  const decide = (push: boolean): void => {
    if (outcomes.get(p.id)?.state === "busy") return;
    setOutcome(p.id, { state: "busy" });
    api.fixroomDecidePush({ id: p.id, push }).then(
      (res) => {
        if ("ok" in res) {
          const text = push ? t.pushedLine((p.head ?? "").slice(0, 7)) : t.heldLine;
          setOutcome(p.id, { state: "done", text, retry: false });
        } else {
          const text = t.pushError(res.error);
          const retry = res.error === "rejected" || res.error === "failed";
          setOutcome(p.id, { state: "bad", text, retry });
          o.fail(text);
        }
        o.onDecided();
      },
      () => {
        const text = t.pushError("failed");
        setOutcome(p.id, { state: "bad", text, retry: true });
        o.fail(text);
        o.onDecided();
      },
    );
  };
  return card;
}

/** The Inbox's push request: its line is built from the request's own fields. */
export function pushRequestCard(
  api: Pick<FixApi, "fixroomDecidePush">,
  req: {
    id: string;
    agent: string;
    branch: string;
    head: string;
    commits: number;
    tasks: number[];
  },
  o: PushCardOpts,
): HTMLElement {
  const line = T().pushWants(
    cleanText(req.agent, NAME_MAX),
    req.commits,
    cleanText(req.branch, 100),
    req.tasks,
  );
  return pushDecisionCard(api, { id: req.id, line, head: req.head }, o);
}
