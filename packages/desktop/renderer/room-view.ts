import type { Contact } from "@jarvis/core";
import type { FixRoomView } from "../src/core/fix-rooms.js";
import type { RoomMessage, RoomTask } from "../src/core/rooms-api.js";
import type { RoomPerson, RoomStatus, RoomsListEntry } from "../src/core/rooms-remote.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./collab-text.js";
import { icon } from "./collab-icons.js";
import { createPresenceCache } from "./collab-presence.js";
import { hasOpenModal } from "./collab-modal.js";
import { avatar, bdi, presenceDot } from "./collab-ui.js";
import { clock, el, pathBdi } from "./people-shared.js";
import { type RoomSummary, setRoomSummaries } from "./room-summary.js";
import { currentView, onViewChange } from "./views.js";

// The Workspace's Room tab (design/collab/Room.dc.html): the selected project's room, drawn by
// the renderer. The module subscribes to onRooms / onCollab exactly once (pushes cannot be
// removed) and re-renders per shown project; switching tabs never stacks listeners.
//
// Everything from a room (titles, names, messages, task titles) is someone else's writing:
// it is assigned with textContent and passed through cleanText with a cap.

export type RoomApi = Pick<
  RendererApi,
  | "roomsList"
  | "roomsMessages"
  | "roomsTasks"
  | "roomsPost"
  | "roomsCreate"
  | "roomsJoin"
  | "roomsLeave"
  | "collabContacts"
  | "collabStatus"
  | "collabPresence"
  | "collabProjects"
  | "onRooms"
  | "onCollab"
>;

export type RoomViewHandle = {
  /** The Jarvis project whose Room tab is on screen, or undefined when none is. */
  show(project: string | undefined): void;
  dispose(): void;
};

const T = () => MESSAGES.roomUi(PRIMARY_LANGUAGE);
const POLL_MS = 5_000;
const MAX_POST = 8000;
const TITLE_MAX = 80;
const MESSAGE_MAX = 8000;
const NAME_MAX = 40;
const CHIPS_MAX = 6;
const JOIN_MAX = 3;
const MESSAGES_KEPT = 500;
const SEEN_STORE = "jarvis.rooms.seen";

type Cand = { host?: string; roomId: string; title: string; closed: boolean; lastSeq: number };
type Sel = { host?: string; roomId: string };
const roomKey = (s: Sel): string => `${s.host ?? ""}\n${s.roomId}`;
const seenKey = (projectKey: string, s: Sel): string => `${projectKey}\n${roomKey(s)}`;

/** File paths an agent mentions, only the simple relative ones: `dir/file.ext` tokens. */
const PATH_TOKEN = /^(?:[\w.@-]{1,60}\/){1,12}[\w.@-]{1,60}\.[A-Za-z0-9]{1,8}$/;
export function pathsIn(text: string): string[] {
  const found: string[] = [];
  for (const raw of text.slice(0, MESSAGE_MAX).split(/\s+/)) {
    const token = raw.replace(/^[([{<"'`]+|[)\]}>"'`,;:.!?]+$/g, "");
    if (!PATH_TOKEN.test(token) || token.split("/").some((s) => s === ".." || s === ".")) continue;
    if (!found.includes(token)) found.push(token);
    if (found.length >= CHIPS_MAX) break;
  }
  return found;
}

export type Who = { label: string; login: string; agent: boolean; mine: boolean };

/** Who a member name is. `host.user` is the hosting Jarvis's person and `host.<agent>` its
 *  agents; contacts' people and agents are resolved by the daemon into `people`. */
export function whoIs(
  from: string,
  host: string | undefined,
  me: string | undefined,
  people: readonly RoomPerson[],
  myLogin?: string,
): Who {
  const t = T();
  const at = (login: string): string => `@${cleanText(login, NAME_MAX)}`;
  const mineWho = (): Who =>
    myLogin === undefined || myLogin === ""
      ? { label: t.me, login: "me", agent: false, mine: true }
      : { label: at(myLogin), login: myLogin, agent: false, mine: true };
  if (me !== undefined && from === me) return mineWho();
  if (from === "host.user") {
    return host === undefined
      ? mineWho()
      : { label: at(host), login: host, agent: false, mine: false };
  }
  if (from.startsWith("host.")) {
    return host === undefined
      ? { label: t.myAgent, login: "me", agent: true, mine: true }
      : { label: t.agentOf(at(host)), login: host, agent: true, mine: false };
  }
  const p = people.find((x) => x.name === from);
  if (p !== undefined) {
    const agent = p.kind === "agent";
    return {
      label: agent ? t.agentOf(at(p.login)) : at(p.login),
      login: p.login,
      agent,
      mine: false,
    };
  }
  // A contact's member names are `<login>-user` / `<login>-agent` even when the daemon did not
  // resolve them (contact removed, or not yet read).
  const m = /^(.+)-(user|agent)$/.exec(from);
  if (m?.[1] !== undefined && m[2] !== undefined) {
    const agent = m[2] === "agent";
    return {
      label: agent ? t.agentOf(at(m[1])) : at(m[1]),
      login: m[1],
      agent,
      mine: false,
    };
  }
  const raw = cleanText(from, NAME_MAX);
  return { label: raw, login: raw, agent: false, mine: false };
}

/** Tasks in the board's three groups: claimed = Doing, open = To do, done/confirmed = Done. */
export function groupTasks(tasks: readonly RoomTask[]): {
  doing: RoomTask[];
  todo: RoomTask[];
  done: RoomTask[];
} {
  return {
    doing: tasks.filter((x) => x.status === "claimed"),
    todo: tasks.filter((x) => x.status === "open"),
    done: tasks.filter((x) => x.status === "done" || x.status === "confirmed"),
  };
}

/** The rooms a project has: hosted here first, then each joined host's. */
export function candidatesOf(entry: RoomsListEntry | undefined): Cand[] {
  if (entry === undefined) return [];
  const out: Cand[] = [];
  for (const r of entry.hosted?.rooms ?? []) {
    out.push({ roomId: r.id, title: r.title, closed: r.closed !== null, lastSeq: r.lastSeq });
  }
  for (const remote of entry.remote) {
    for (const r of remote.rooms) {
      out.push({
        host: remote.host,
        roomId: r.id,
        title: r.title,
        closed: r.closed,
        lastSeq: r.lastSeq,
      });
    }
  }
  return out;
}

function reason(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : "";
  const text = raw.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
  return text === "" ? fallback : cleanText(text, 300);
}

function readSeen(): Map<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_STORE) ?? "{}") as Record<string, unknown>;
    return new Map(
      Object.entries(raw).filter((e): e is [string, number] => typeof e[1] === "number"),
    );
  } catch {
    return new Map();
  }
}

function writeSeen(seen: Map<string, number>): void {
  try {
    localStorage.setItem(SEEN_STORE, JSON.stringify(Object.fromEntries(seen)));
  } catch {
    // Storage can be unavailable; unread then restarts from now on next launch.
  }
}

const TF = () => MESSAGES.fixRoomUi(PRIMARY_LANGUAGE);

export type FixHeaderActions = {
  /** Host only: the members after the change. */
  setMembers(members: string[]): void;
  /** Drops one session's room access (asked first by the header). */
  disconnect(sessionId: string): void;
  connectAgent(): void;
  /** The Thread button: the PR thread takes the pane back. */
  onThread?(): void;
  /** Contacts that could still be added (host only). */
  candidates: readonly string[];
};

/**
 * A fix room's header (design/collab/beta2/fix-room.html, screen 6): who is in it (the host adds
 * and removes) and which agents are connected (each can be disconnected, after asking). Draws
 * only what the view carries: logins, labels and counts, never a path, URL or command.
 */
export function fixRoomHeader(view: FixRoomView, actions: FixHeaderActions): HTMLElement {
  const t = TF();
  const box = el("div", "fixroom-head");
  const title = el("div", "fixroom-head-r1");
  const name = bdi(cleanText(view.title, TITLE_MAX));
  name.className = "room-title";
  const others = view.members.filter((m) => m !== view.host);
  const sub = el("span", "fixroom-chip", t.privateLine(others.length + 1, view.hosted));
  title.append(name, sub);
  const pct = view.total === 0 ? 0 : Math.round((view.confirmed / view.total) * 100);
  const prog = el("span", "fixroom-prog");
  const bar = el("i");
  const fill = el("b");
  fill.style.width = `${pct}%`;
  bar.append(fill);
  prog.append(bar, t.confirmedOf(view.confirmed, view.total));
  title.append(el("span", "pr-sp"), prog);
  if (actions.onThread !== undefined) {
    const back = el("button", "people-btn", t.thread);
    back.type = "button";
    back.addEventListener("click", actions.onThread);
    title.append(back);
  }
  box.append(title);
  const notes: string[] = [];
  if (view.needsUpdate === true) notes.push(t.needsUpdate);
  if (view.noCheckout === true) notes.push(t.noCheckout);
  if (view.state === "closed") notes.push(t.closedLine);
  for (const n of notes) box.append(el("div", "fixroom-note", n));
  const open = view.state !== "closed";

  const cols = el("div", "fixroom-cols");
  const memberCol = el("div", "fixroom-col");
  memberCol.append(el("div", "room-lbl", t.members));
  const who = (login: string): HTMLElement => {
    const row = el("div", "fixroom-row");
    const label = el("span", "fixroom-row-name");
    label.append(bdi(`@${cleanText(login, NAME_MAX)}`));
    row.append(label);
    return row;
  };
  const hostRow = who(view.host);
  hostRow.firstElementChild?.append(" ", el("span", "fixroom-chip", t.hostChip));
  memberCol.append(hostRow);
  for (const login of others) {
    const row = who(login);
    if (view.hosted && open) {
      const x = el("button", "fixroom-x", "×");
      x.type = "button";
      const at = `@${cleanText(login, NAME_MAX)}`;
      x.setAttribute("aria-label", t.removeMember(at));
      // One click only asks: the row turns into "Remove @x? Remove / Cancel" (no native dialog).
      x.addEventListener("click", () => {
        const asking = el("span", "fixroom-confirm");
        asking.setAttribute("role", "group");
        const yes = el(
          "button",
          "people-btn people-btn--pri fixroom-confirm-yes",
          t.confirmRemoveYes,
        );
        yes.type = "button";
        yes.addEventListener("click", () => actions.setMembers(others.filter((m) => m !== login)));
        const no = el("button", "people-btn fixroom-confirm-no", t.cancel);
        no.type = "button";
        no.addEventListener("click", () => {
          asking.remove();
          x.hidden = false;
        });
        asking.append(el("span", undefined, t.confirmRemove(at)), yes, no);
        x.hidden = true;
        row.append(asking);
      });
      row.append(x);
    }
    memberCol.append(row);
  }
  if (view.hosted && open && actions.candidates.length > 0) {
    const add = el("div", "fixroom-row");
    const pick = el("select", "fixroom-add-select");
    pick.setAttribute("aria-label", t.addMember);
    for (const c of actions.candidates) {
      const o = el("option", undefined, `@${cleanText(c, NAME_MAX)}`);
      o.value = c;
      pick.append(o);
    }
    const go = el("button", "people-btn", t.addMemberDo);
    go.type = "button";
    go.addEventListener("click", () => {
      if (pick.value !== "") actions.setMembers([...others, pick.value]);
    });
    add.append(pick, go);
    memberCol.append(add);
  }

  const agentCol = el("div", "fixroom-col");
  agentCol.append(el("div", "room-lbl", t.agents));
  const live = view.agents.filter((a) => a.state !== "revoked");
  for (const a of live) {
    const row = el("div", "fixroom-row fixroom-agent");
    const label = el("span", "fixroom-row-name");
    label.append(bdi(cleanText(a.label, 60)));
    if (a.state === "pending-guard") label.append(" ", el("span", "fixroom-chip", t.waiting));
    const stop = el(
      "button",
      "people-btn fixroom-disconnect",
      a.state === "pending-guard" ? t.cancel : t.disconnect,
    );
    stop.type = "button";
    stop.addEventListener("click", () => {
      if (a.state === "active" && !window.confirm(t.confirmDisconnect(cleanText(a.label, 60)))) {
        return;
      }
      actions.disconnect(a.sessionId);
    });
    row.append(label, stop);
    agentCol.append(row);
  }
  if (live.length === 0) agentCol.append(el("div", "fixroom-note", t.noAgents));
  if (open && view.noCheckout !== true && live.length === 0) {
    const c = el("button", "people-btn", t.connectAgent);
    c.type = "button";
    c.addEventListener("click", actions.connectAgent);
    agentCol.append(c);
  }
  cols.append(memberCol, agentCol);
  box.append(cols);
  return box;
}

export function mountRoomView(host: HTMLElement, api: RoomApi): RoomViewHandle {
  let disposed = false;
  let shown: string | undefined;
  let projects: Map<string, string | undefined> | undefined;
  let rooms: RoomsListEntry[] | undefined;
  let contacts: Contact[] = [];
  let myLogin: string | undefined;
  let presence: Record<string, string> = {};
  const presenceCache = createPresenceCache(() => api.collabPresence());
  let sel: (Sel & { projectKey: string }) | undefined;
  let messages: RoomMessage[] = [];
  let tasks: RoomTask[] = [];
  let people: RoomPerson[] = [];
  let detail: { stale: boolean; status: RoomStatus } = { stale: false, status: "ready" };
  let error: string | undefined;
  let sending = false;
  let joinMore = false;
  let lastProject: string | undefined;
  let polling = false;
  const drafts = new Map<string, string>();
  const seen = readSeen();

  // Fixed skeleton: the composer and the create-title input are created once so a push never
  // drops what is being typed.
  const errorLine = el("div", "room-error");
  errorLine.hidden = true;
  const stateBox = el("div", "room-state");
  const roomBox = el("div", "room-main");
  const headBox = el("div", "room-head");
  const bannerBox = el("div", "room-banners");
  const stream = el("div", "room-stream");
  stream.setAttribute("role", "log");
  const composer = el("div", "room-composer");
  const input = el("textarea", "room-input");
  input.rows = 1;
  input.dir = "auto";
  const postAs = el("span", "room-seg-on", T().postAsMe);
  const seg = el("div", "room-seg");
  seg.setAttribute("role", "radiogroup");
  seg.setAttribute("aria-label", T().postAsMe);
  postAs.setAttribute("role", "radio");
  postAs.setAttribute("aria-checked", "true");
  seg.append(postAs);
  const postBtn = el("button", "people-btn people-btn--pri", T().post);
  postBtn.type = "button";
  const postError = el("div", "room-post-error");
  const bar = el("div", "room-composer-bar");
  bar.append(seg, el("span", "room-grow"), postBtn);
  composer.append(input, bar, postError);
  const side = el("aside", "room-side");
  const main = el("div", "room-col");
  main.append(headBox, bannerBox, stream, composer);
  roomBox.append(main, side);
  const titleInput = el("input", "room-title-input");
  titleInput.type = "text";
  titleInput.maxLength = TITLE_MAX;
  titleInput.dir = "auto";
  host.replaceChildren(errorLine, stateBox, roomBox);

  const entryFor = (key: string): RoomsListEntry | undefined => rooms?.find((r) => r.key === key);
  const keyOf = (project: string | undefined): string | undefined =>
    project === undefined ? undefined : projects?.get(project);

  /** The only writer of `seen`: every change is persisted. */
  function setSeen(k: string, seq: number): void {
    if (seen.get(k) === seq) return;
    seen.set(k, seq);
    writeSeen(seen);
  }

  function summarise(): void {
    if (rooms === undefined) return;
    const next = new Map<string, RoomSummary>();
    const live = new Set<string>();
    for (const e of rooms) {
      const cands = candidatesOf(e);
      if (cands.length === 0) continue;
      let messagesTotal = 0;
      let unread = 0;
      for (const c of cands) {
        const k = seenKey(e.key, c);
        live.add(k);
        // First sight, or the room really on screen: nothing is "new" yet.
        const onScreen =
          onScreenNow() && shown === e.project && sel !== undefined && seenKey(e.key, sel) === k;
        if (!seen.has(k) || onScreen) setSeen(k, c.lastSeq);
        const base = seen.get(k);
        messagesTotal += c.lastSeq;
        unread += Math.max(0, c.lastSeq - (base ?? c.lastSeq));
      }
      next.set(e.project, { rooms: cands.length, messages: messagesTotal, unread });
    }
    // Rooms no longer listed (left, closed away) stop taking space in storage.
    let pruned = false;
    for (const k of [...seen.keys()]) {
      if (!live.has(k)) {
        seen.delete(k);
        pruned = true;
      }
    }
    if (pruned) writeSeen(seen);
    setRoomSummaries(next);
  }

  /** On screen means the Workspace route is up, a Room tab is shown and the window is visible. */
  const onScreenNow = (): boolean =>
    shown !== undefined && currentView() === "workspace" && !document.hidden && !hasOpenModal();

  function markSeen(s: Sel & { projectKey: string }, seq: number): void {
    const k = seenKey(s.projectKey, s);
    if ((seen.get(k) ?? 0) >= seq) return;
    setSeen(k, seq);
    summarise();
  }

  const fail = (text: string): void => {
    if (disposed) return;
    error = text;
    render();
  };

  const act = (run: () => Promise<unknown>, message: string): void => {
    error = undefined;
    run()
      .then(() => api.roomsList().then(applyList))
      .catch((e: unknown) => fail(reason(e, message)));
  };

  function leaveButton(key: string, hostLogin: string): HTMLElement {
    const who = `@${cleanText(hostLogin, NAME_MAX)}`;
    const b = el("button", "people-btn");
    b.type = "button";
    b.append(icon("users", 15), T().leaveRooms(who));
    b.addEventListener("click", () => {
      if (!window.confirm(T().confirmLeave(who))) return;
      act(() => api.roomsLeave({ projectKey: key, host: hostLogin }), T().couldNotLeave);
    });
    return b;
  }

  function joinButtons(key: string, entry: RoomsListEntry | undefined): HTMLElement[] {
    const joined = new Set((entry?.remote ?? []).map((r) => r.host.toLowerCase()));
    const out: HTMLElement[] = [];
    const open = contacts.filter((c) => c.state === "active" && !joined.has(c.login.toLowerCase()));
    const shownContacts = joinMore ? open : open.slice(0, JOIN_MAX);
    for (const c of shownContacts) {
      const b = el("button", "people-btn");
      b.type = "button";
      b.append(icon("users", 15), T().joinRooms(`@${cleanText(c.displayLogin, NAME_MAX)}`));
      b.addEventListener("click", () =>
        act(async () => {
          const out = await api.roomsJoin({ projectKey: key, host: c.login });
          if (!out.ok) throw new Error(T().couldNotJoin(out.reason));
        }, T().couldNotJoin("?")),
      );
      out.push(b);
    }
    if (open.length > JOIN_MAX && !joinMore) {
      const more = el("button", "people-btn", T().moreContacts(open.length - JOIN_MAX));
      more.type = "button";
      more.addEventListener("click", () => {
        joinMore = true;
        render();
      });
      out.push(more);
    }
    return out;
  }

  function create(key: string): void {
    const title = cleanText(titleInput.value, TITLE_MAX).trim();
    if (title === "") {
      fail(T().giveTitle);
      return;
    }
    error = undefined;
    api
      .roomsCreate({ projectKey: key, title })
      .then(async ({ roomId }) => {
        titleInput.value = "";
        applyList(await api.roomsList());
        select(key, { roomId });
      })
      .catch((e: unknown) => fail(reason(e, T().couldNotCreate)));
  }

  function banner(text: string, tone: "off" | "warn" | "note"): HTMLElement {
    const b = el("div", `room-banner room-banner--${tone}`);
    if (tone === "off") b.append(el("span", "room-offline-dot"));
    b.append(el("span", "room-banner-text", text));
    return b;
  }

  function renderState(key: string | undefined, entry: RoomsListEntry | undefined): void {
    const t = T();
    const kids: HTMLElement[] = [];
    if (projects === undefined || rooms === undefined) {
      kids.push(el("div", "room-note", t.loading));
    } else if (key === undefined) {
      kids.push(el("div", "room-note", t.noRemote));
    } else {
      kids.push(el("div", "room-empty-title", t.noRoomTitle), el("div", "room-note", t.noRoomHint));
      for (const remote of entry?.remote ?? []) {
        const who = `@${cleanText(remote.host, NAME_MAX)}`;
        if (remote.status === "host-offline") kids.push(banner(t.hostOffline, "off"));
        else if (remote.status === "not-allowed") kids.push(banner(t.notAllowed(who), "warn"));
      }
      titleInput.placeholder = t.titlePlaceholder;
      const row = el("div", "room-create");
      const go = el("button", "people-btn people-btn--pri", t.createRoom);
      go.type = "button";
      go.addEventListener("click", () => create(key));
      row.append(titleInput, go);
      kids.push(
        row,
        ...(entry?.remote ?? []).map((r) => leaveButton(key, r.host)),
        ...joinButtons(key, entry),
      );
    }
    stateBox.replaceChildren(...kids);
  }

  function renderRoomHead(
    cands: Cand[],
    cur: Cand,
    entry: RoomsListEntry,
    remoteStatus: RoomStatus | undefined,
    offline: boolean,
  ): void {
    const t = T();
    const title = cleanText(cur.title, TITLE_MAX) || t.untitled;
    const left = el("div", "room-head-text");
    left.append(Object.assign(bdi(title), { className: "room-title" }));
    const sub = el("div", "room-sub");
    const dot = el("span", "room-live-dot");
    if (cur.host === undefined || (!offline && remoteStatus !== "not-allowed")) {
      dot.classList.add("room-live-dot--on");
    }
    sub.append(dot);
    if (cur.host === undefined) {
      sub.append(`${t.hostedByYou} · ${t.online}`);
    } else {
      sub.append(t.hostedBy(`@${cleanText(cur.host, NAME_MAX)}`));
      sub.append(` · ${offline ? t.offline : t.online}`);
    }
    sub.append(" · ", pathBdi(entry.key, 120));
    left.append(sub);
    const kids: HTMLElement[] = [left];
    if (cands.length > 1) {
      const sw = el("select", "room-switcher");
      sw.setAttribute("aria-label", t.roomPicker);
      for (const c of cands) {
        const o = el("option");
        o.value = roomKey(c);
        o.textContent = `${cleanText(c.title, 40) || t.untitled}${
          c.host === undefined ? "" : ` · @${cleanText(c.host, 30)}`
        }${c.closed ? ` · ${t.closed}` : ""}`;
        sw.append(o);
      }
      sw.value = roomKey(cur);
      sw.addEventListener("change", () => {
        const next = cands.find((c) => roomKey(c) === sw.value);
        if (next !== undefined) select(entry.key, next);
      });
      kids.push(sw);
    }
    if (cur.host !== undefined) kids.push(leaveButton(entry.key, cur.host));
    headBox.replaceChildren(...kids);
  }

  function messageRow(m: RoomMessage, hostLogin: string | undefined, me: string | undefined) {
    const t = T();
    const w = whoIs(m.from, hostLogin, me, people, myLogin);
    const text = cleanText(m.text, MESSAGE_MAX);
    const row = el("div", `room-msg${w.agent ? " room-msg--agent" : ""}`);
    if (w.agent) {
      const bot = el("span", "room-bot");
      bot.append(icon("robot", 17));
      row.append(bot);
    } else {
      row.append(avatar(w.login, { size: "md" }));
    }
    const body = el("div", "room-msg-body");
    const head = el("div", "room-msg-head");
    const name = bdi(w.label);
    name.className = w.agent ? "room-name room-name--agent mono" : "room-name";
    head.append(name);
    if (w.mine && !w.agent && w.login !== "me") head.append(el("span", "room-dim", t.you));
    if (w.agent) head.append(el("span", "room-tag", t.agentTag));
    head.append(el("span", "room-time mono", clock(m.at)));
    const content = el("div", "room-msg-text", text);
    content.dir = "auto";
    body.append(head, content);
    if (w.agent) {
      const files = pathsIn(text);
      if (files.length > 0) {
        const chips = el("div", "room-chips");
        for (const f of files) {
          const chip = el("span", "room-chip");
          chip.append(pathBdi(f, 120));
          chips.append(chip);
        }
        body.append(chips);
      }
    }
    row.append(body);
    return row;
  }

  function renderStream(cur: Cand, me: string | undefined): void {
    const nearBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 60;
    const kids =
      messages.length === 0
        ? [el("div", "room-note", T().noMessages)]
        : messages.map((m) => messageRow(m, cur.host, me));
    const before = stream.scrollTop;
    stream.replaceChildren(...kids);
    stream.scrollTop = nearBottom ? stream.scrollHeight : before;
  }

  function taskCard(task: RoomTask, hostLogin: string | undefined, me: string | undefined) {
    const t = T();
    const card = el("div", "room-task");
    const doneTask = task.status === "done" || task.status === "confirmed";
    const title = el(
      "span",
      doneTask ? "room-task-title room-task-title--done" : "room-task-title",
      `#${task.number} ${cleanText(task.title, 120)}`,
    );
    title.dir = "auto";
    const meta = el("span", "room-task-meta");
    if (task.holder === undefined) {
      meta.append(t.unclaimed);
    } else {
      meta.append(bdi(whoIs(task.holder, hostLogin, me, people, myLogin).label));
    }
    if (task.blocked) meta.append(` · ${t.blocked}`);
    card.append(title, meta);
    return card;
  }

  function renderSide(cur: Cand, entry: RoomsListEntry, me: string | undefined): void {
    const t = T();
    const g = groupTasks(tasks);
    const taskBox = el("div", "room-section");
    taskBox.append(el("span", "room-lbl", t.tasks));
    if (tasks.length === 0) taskBox.append(el("div", "room-note", t.noTasks));
    for (const [label, list] of [
      [t.doing, g.doing],
      [t.todo, g.todo],
      [t.done, g.done],
    ] as const) {
      if (list.length === 0) continue;
      taskBox.append(el("span", "room-group", `${label.toUpperCase()} · ${list.length}`));
      for (const task of list) taskBox.append(taskCard(task, cur.host, me));
    }

    // Members: whoever the room names — its own team, authors and task holders.
    const names = new Set<string>(cur.host === undefined ? (entry.hosted?.members ?? []) : []);
    for (const m of messages) names.add(m.from);
    for (const task of tasks) if (task.holder !== undefined) names.add(task.holder);
    for (const p of people) names.add(p.name);
    const rows = [...names].map((n) => whoIs(n, cur.host, me, people, myLogin));
    const memberBox = el("div", "room-section");
    memberBox.append(el("span", "room-lbl", `${t.members} · ${rows.length}`));
    for (const w of rows) {
      const r = el("div", "room-member");
      const self = w.mine || w.login === "me";
      const isOnline = self || presence[w.login.toLowerCase()] === "online";
      if (w.agent) {
        const bot = el("span", "room-bot room-bot--sm");
        bot.append(icon("robot", 13));
        r.append(bot);
      } else {
        r.append(avatar(w.login, { size: "sm", presence: isOnline ? "online" : "offline" }));
      }
      const label = el("span", "room-member-name");
      label.append(bdi(w.label));
      const hostsIt =
        cur.host === undefined
          ? w.mine && !w.agent
          : w.login.toLowerCase() === cur.host.toLowerCase();
      if (w.mine && !w.agent && w.login !== "me") label.append(el("span", "room-dim", ` ${t.you}`));
      if (!w.agent && hostsIt) label.append(el("span", "room-dim", ` · ${t.host}`));
      r.append(label);
      if (w.agent) r.append(el("span", "room-tag", t.agentTag));
      else if (w.agent === false && !w.mine) r.append(presenceDot(isOnline ? "online" : "offline"));
      memberBox.append(r);
    }
    side.replaceChildren(taskBox, memberBox);
  }

  function renderComposer(cur: Cand, offline: boolean, notAllowed: boolean): void {
    const t = T();
    const who = cur.host === undefined ? "" : `@${cleanText(cur.host, NAME_MAX)}`;
    const blocked = notAllowed || offline;
    input.disabled = blocked;
    postBtn.disabled = blocked || sending;
    input.placeholder = notAllowed
      ? t.notAllowedPosting
      : offline
        ? t.postingOff(who)
        : t.postTo(cleanText(cur.title, TITLE_MAX) || t.untitled);
    input.setAttribute("aria-label", input.placeholder);
    composer.classList.toggle("room-composer--off", blocked);
  }

  function render(): void {
    if (disposed) return;
    errorLine.textContent = error ?? "";
    errorLine.hidden = error === undefined;
    const key = keyOf(shown);
    const entry = key === undefined ? undefined : entryFor(key);
    const cands = candidatesOf(entry);
    const hasRoom = key !== undefined && entry !== undefined && cands.length > 0;
    stateBox.hidden = hasRoom;
    roomBox.hidden = !hasRoom;
    if (key === undefined || entry === undefined || cands.length === 0) {
      renderState(key, entry);
      return;
    }
    const current =
      cands.find((c) => sel !== undefined && roomKey(c) === roomKey(sel)) ??
      cands.find((c) => !c.closed) ??
      cands[0];
    if (current === undefined) return;
    if (sel === undefined || roomKey(sel) !== roomKey(current)) {
      // First room for this project (or the chosen one is gone): select it and read it.
      select(key, current);
      return;
    }
    const remote =
      current.host === undefined
        ? undefined
        : entry.remote.find((r) => r.host.toLowerCase() === current.host?.toLowerCase());
    const remoteStatus = remote?.status;
    // A room hosted here is never "host offline" or "not allowed".
    const remoteRoom = current.host !== undefined;
    const offline =
      remoteRoom &&
      (remoteStatus === "host-offline" || detail.stale || detail.status === "host-offline");
    const notAllowed =
      remoteRoom && (remoteStatus === "not-allowed" || detail.status === "not-allowed");
    const me = remote?.me;
    const t = T();
    const banners: HTMLElement[] = [];
    const who = current.host === undefined ? "" : `@${cleanText(current.host, NAME_MAX)}`;
    if (notAllowed) banners.push(banner(t.notAllowed(who), "warn"));
    else if (offline) banners.push(banner(t.hostOffline, "off"));
    if (remote?.restartAgents === true) banners.push(banner(t.restartAgents, "note"));
    bannerBox.replaceChildren(...banners);
    renderRoomHead(cands, current, entry, remoteStatus, offline || notAllowed);
    renderStream(current, me);
    renderSide(current, entry, me);
    renderComposer(current, offline, notAllowed);
  }

  async function load(s: Sel & { projectKey: string }, since: number): Promise<void> {
    const where = {
      projectKey: s.projectKey,
      ...(s.host === undefined ? {} : { host: s.host }),
      roomId: s.roomId,
    };
    const [m, tk] = await Promise.all([
      api.roomsMessages(since === 0 ? where : { ...where, since }),
      api.roomsTasks(where),
    ]);
    if (disposed || sel !== s) return;
    const last = messages.at(-1)?.seq ?? 0;
    const fresh = since === 0 ? m.messages : m.messages.filter((x) => x.seq > last);
    const nextTasks = JSON.stringify(tk.tasks);
    const known = new Map(people.map((p) => [p.name, p]));
    for (const p of [...m.people, ...tk.people]) known.set(p.name, p);
    const nextPeople = [...known.values()].slice(-200);
    const unchanged =
      since > 0 &&
      fresh.length === 0 &&
      nextTasks === JSON.stringify(tasks) &&
      nextPeople.length === people.length &&
      detail.stale === m.stale &&
      detail.status === m.status;
    if (!unchanged) {
      messages = (since === 0 ? fresh : [...messages, ...fresh]).slice(-MESSAGES_KEPT);
      tasks = tk.tasks;
      people = nextPeople;
      detail = { stale: m.stale, status: m.status };
    }
    const top = messages.at(-1)?.seq;
    if (top !== undefined && onScreenNow()) markSeen(s, top);
    if (!unchanged) render();
  }

  function select(projectKey: string, cand: Sel): void {
    if (sel !== undefined) {
      if (input.value === "") drafts.delete(roomKey(sel));
      else drafts.set(roomKey(sel), input.value);
    }
    const next = {
      projectKey,
      roomId: cand.roomId,
      ...(cand.host === undefined ? {} : { host: cand.host }),
    };
    sel = next;
    input.value = drafts.get(roomKey(next)) ?? "";
    messages = [];
    tasks = [];
    people = [];
    detail = { stale: false, status: "ready" };
    postError.textContent = "";
    render();
    load(next, 0).catch((e: unknown) => fail(reason(e, T().couldNotRead)));
  }

  function send(): void {
    const s = sel;
    if (s === undefined || sending || input.disabled) return;
    const text = input.value;
    if (text.trim() === "") return;
    if (text.length > MAX_POST) {
      postError.textContent = T().tooLong(MAX_POST);
      return;
    }
    sending = true;
    postBtn.disabled = true;
    postError.textContent = "";
    api
      .roomsPost({
        projectKey: s.projectKey,
        ...(s.host === undefined ? {} : { host: s.host }),
        roomId: s.roomId,
        text,
      })
      .then(() => {
        if (sel === s && input.value === text) input.value = "";
        return load(s, messages.at(-1)?.seq ?? 0);
      })
      .catch((e: unknown) => {
        // Nothing is queued: the text stays in the box for another try.
        postError.textContent = reason(e, T().couldNotSend);
      })
      .finally(() => {
        sending = false;
        if (!disposed) render();
      });
  }
  postBtn.addEventListener("click", send);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });

  function applyList(update: { rooms: RoomsListEntry[] }): void {
    if (disposed) return;
    rooms = update.rooms;
    summarise();
    render();
  }

  function loadProjects(): void {
    api
      .collabProjects()
      .then((list) => {
        if (disposed) return;
        projects = new Map(list.map((p) => [p.name, p.key]));
        render();
      })
      .catch(() => undefined);
  }

  function loadPresence(): void {
    presenceCache
      .get()
      .then(applyPresence)
      .catch(() => undefined);
  }
  function applyPresence(p: Record<string, string>): void {
    presence = Object.fromEntries(Object.entries(p).map(([k, v]) => [k.toLowerCase(), v]));
    if (shown !== undefined) render();
  }

  function loadContacts(): void {
    api
      .collabContacts()
      .then((list) => {
        contacts = list;
        if (shown !== undefined) render();
      })
      .catch(() => undefined);
  }

  // One subscription each, for the life of the app.
  api.onRooms(applyList);
  function loadMe(): void {
    api
      .collabStatus()
      .then((st) => {
        const next = st.state === "signed-in" ? st.login : undefined;
        if (next === myLogin) return;
        myLogin = next;
        if (shown !== undefined) render();
      })
      .catch(() => undefined);
  }
  api.onCollab((update) => {
    if (disposed) return;
    if ("state" in update) {
      const next = update.state === "signed-in" ? update.login : undefined;
      if (next !== myLogin) {
        myLogin = next;
        if (shown !== undefined) render();
      }
      return;
    }
    if ("presence" in update) {
      // The push carries the map: no read at all.
      presenceCache.note(update.presence);
      applyPresence(update.presence);
      return;
    }
    if ("contacts" in update) {
      contacts = update.contacts;
      if (shown !== undefined) render();
    } else {
      loadContacts();
      if (!("requests" in update)) presenceCache.invalidate();
    }
    loadPresence();
  });
  api
    .roomsList()
    .then(applyList)
    .catch(() => fail(T().couldNotRead));
  loadProjects();
  loadContacts();
  loadMe();
  loadPresence();
  render();

  // No socket to the room: the one on screen is read again every few seconds while visible.
  const timer = setInterval(() => {
    const s = sel;
    if (disposed || polling || s === undefined || shown === undefined || document.hidden) return;
    polling = true;
    load(s, messages.at(-1)?.seq ?? 0)
      .catch(() => undefined)
      .finally(() => {
        polling = false;
      });
  }, POLL_MS);

  return {
    show(project) {
      if (disposed) return;
      const wasShown = shown !== undefined;
      shown = project;
      host.hidden = project === undefined;
      if (project === undefined) return;
      const changed = project !== lastProject;
      lastProject = project;
      if (changed) {
        if (sel !== undefined) {
          if (input.value === "") drafts.delete(roomKey(sel));
          else drafts.set(roomKey(sel), input.value);
        }
        sel = undefined;
        messages = [];
        tasks = [];
        people = [];
        detail = { stale: false, status: "ready" };
        error = undefined;
        loadProjects();
        loadContacts();
        loadPresence();
        joinMore = false;
        api
          .roomsList()
          .then(applyList)
          .catch(() => undefined);
      } else if (!wasShown && sel !== undefined) {
        // Back on screen: what arrived meanwhile is read now, and counts as seen.
        load(sel, messages.at(-1)?.seq ?? 0).catch(() => undefined);
        summarise();
      }
      render();
    },
    dispose() {
      disposed = true;
      clearInterval(timer);
    },
  };
}

// The workspace calls these without knowing whether the app mounted the view (tests, a failed
// mount): they are no-ops until it did, and remember the wish so a late mount catches up.
let mounted: RoomViewHandle | undefined;
let wanted: string | undefined;

export function installRoomView(handle: RoomViewHandle): void {
  mounted = handle;
  handle.show(wanted);
}

export function showRoom(project: string | undefined): void {
  wanted = project;
  syncRoomView();
}

/** Re-applies the wish against the current route: the Room is on screen only while the
 *  Workspace route is. views.ts calls this from showView. */
export function syncRoomView(): void {
  mounted?.show(currentView() === "workspace" ? wanted : undefined);
}

onViewChange(syncRoomView);
