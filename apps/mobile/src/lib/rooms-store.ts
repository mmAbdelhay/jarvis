// The phone's Rooms store (A2 Task 3): each project's rooms through the paired laptop — the list
// (rooms:list + the rooms:update push), the selected room's messages and task board, and a
// "post as me" (rooms:post). Creating, joining and leaving rooms stay on the laptop
// (packages/desktop/src/remote-policy.ts, R-A2-2): the phone has no such calls at all.
//
// The phone imports no desktop code: the shapes below mirror
// packages/desktop/src/core/rooms-remote.ts and rooms-api.ts structurally and are parsed field
// by field. Room titles, member names and message text are other people's (and agents')
// writing, so they are cleaned here, once, at the parse boundary.

import type { MessageKey } from "./i18n";
import type { RpcClient } from "./rpc-client";
import type { AppStateLike } from "./collab-store";

export type RoomStatus = "ready" | "host-offline" | "not-allowed";
export type RoomSummary = {
  id: string;
  title: string;
  lastActivity: string;
  lastSeq: number;
  closed: boolean;
};
export type RemoteRooms = {
  host: string;
  status: RoomStatus;
  restartAgents: boolean;
  rooms: RoomSummary[];
  me?: string;
};
export type ProjectRooms = {
  project: string;
  key: string;
  hosted?: { members: number; rooms: RoomSummary[] };
  remote: RemoteRooms[];
};
export type RoomMessage = { seq: number; from: string; text: string; at: number };
export type RoomTask = {
  number: number;
  status: "open" | "claimed" | "done" | "confirmed";
  blocked: boolean;
  title: string;
  holder?: string;
  /** A fix room's decision for a person (some task waited for it): not a finding. */
  human?: true;
};
/** A fix room's own header data from the laptop (the desktop's `FixRoomView`): never a path or
 *  token. Its state is how a live room notices it was closed. */
export type FixMeta = {
  title: string;
  state: "open" | "closed" | "offered" | "joined" | "declined" | "denied";
  host: string;
  /** The host first, then the other members (logins). */
  members: string[];
  /** This laptop hosts the room (only the host can tell which tasks are blockers). */
  hosted: boolean;
  /** The findings the room reports (blocker tasks are not findings). */
  total: number;
};
const FIX_STATES = new Set<string>(["open", "closed", "offered", "joined", "declined", "denied"]);

export type Selected = {
  projectKey: string;
  host?: string;
  roomId: string;
  title: string;
  /** A PR fix room, named by its team (`j-` + 12 hex): read and posted through `{ fix }`, the
   *  laptop resolves the room itself (no project key, host or room id from the phone). */
  fix?: string;
};

/** A fix room's team name (`j-` + 12 hex), as the laptop checks it. */
export const FIX_TEAM = /^j-[0-9a-f]{12}$/;

/** The room a `?fix=<team>` route names, or undefined when it is not a team name. */
export function fixSelection(team: string | undefined, title: string): Selected | undefined {
  if (team === undefined || !FIX_TEAM.test(team)) return undefined;
  return { projectKey: "", roomId: "", title, fix: team };
}
/** A member name the laptop resolved (memberName(), which may hash) to a contact's person or agent. */
export type RoomPerson = { name: string; login: string; kind: "user" | "agent" };

export type RoomsState = {
  phase: "idle" | "loading" | "ready";
  rooms: ProjectRooms[];
  /** rooms:list failed: rooms are off on the laptop or this phone may not read them. */
  unavailable: boolean;
  selected?: Selected;
  messages: RoomMessage[];
  tasks: RoomTask[];
  people: RoomPerson[];
  /** The selected room's unsent text; each room keeps its own. */
  draft: string;
  stale: boolean;
  status: RoomStatus;
  posting: boolean;
  postError?: MessageKey;
  /** The laptop's own (localized) reason for a failed post, cleaned. */
  postDetail?: string;
  error?: MessageKey;
  /** A closed fix room's kept copy: when it was taken, or that none was kept. */
  historyAsOf?: number;
  historyClosed?: boolean;
  historyNotKept?: boolean;
  /** The selected fix room's title, state and members as the laptop last said. */
  fix?: FixMeta;
};

export type RoomsStore = {
  get(): RoomsState;
  subscribe(fn: (state: RoomsState) => void): () => void;
  open(): void;
  close(): void;
  refresh(): void;
  select(room: Selected | undefined): void;
  setDraft(text: string): void;
  /** Resolves true when posted (and clears that room's draft). Nothing is queued. */
  post(text: string): Promise<boolean>;
};

export const POLL_MS = 5_000;
export const MAX_POST = 8000;
const ROOM_ID = /^[0-9a-f]{32}$/;
const MEMBER = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const STATUSES = new Set<string>(["ready", "host-offline", "not-allowed"]);
const TASK_STATUSES = new Set<string>(["open", "claimed", "done", "confirmed"]);
const MAX_ROOMS = 200;
const MAX_LIST = 200;
const MAX_PEOPLE = 100;
const LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const DROP_PATTERN = /[\u{061C}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them.
const FOLD_PATTERN = /[\x00-\x1F\x7F-\x9F\s]+/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them.
const BODY_CONTROLS = /[\x00-\x08\x0B-\x1F\x7F-\x9F]/g;

/** One display line: bidi/invisible marks dropped, control runs folded, trimmed and capped. */
export function cleanLine(raw: string, max = 80): string {
  const folded = raw.replace(DROP_PATTERN, "").replace(FOLD_PATTERN, " ").trim();
  return [...folded].slice(0, max).join("").trim();
}

/** Message body: newlines and tabs kept, other controls and bidi marks dropped, capped. */
export function cleanBody(raw: string): string {
  return raw.replace(DROP_PATTERN, "").replace(BODY_CONTROLS, "").slice(0, MAX_POST);
}

/** R-A2-1 names, the same rule as the desktop panel: `host.user` is the hosting Jarvis's person
 *  and `host.<agent>` its agents (in a contact's room: `@host` and `hostAgentLabel(host)`); a
 *  contact's person or agent is whatever the laptop resolved into `people` (never guessed from
 *  a suffix). `meLabel`, `agentLabel` and `hostAgentLabel` are translated. */
export function displayName(
  sender: string,
  host: string | undefined,
  me: string | undefined,
  meLabel: string,
  people: readonly RoomPerson[] = [],
  agentLabel = "agent",
  hostAgentLabel: (login: string) => string = (login) => `@${login}'s agent`,
): string {
  if (me !== undefined && sender === me) return meLabel;
  if (sender === "host.user") return host === undefined ? meLabel : `@${host}`;
  // A login never contains a dot, so only the host's own agents are named `host.<id>`.
  if (host !== undefined && sender.startsWith("host.")) return hostAgentLabel(host);
  const p = people.find((x) => x.name === sender);
  if (p !== undefined) return p.kind === "user" ? `@${p.login}` : `@${p.login} (${agentLabel})`;
  return sender;
}

/** `people` from a messages/tasks result: absent → none; anything malformed → undefined. */
export function parsePeople(v: unknown): RoomPerson[] | undefined {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > MAX_PEOPLE) return undefined;
  const out: RoomPerson[] = [];
  for (const p of v) {
    if (!isRecord(p) || typeof p.name !== "string" || !MEMBER.test(p.name)) return undefined;
    if (typeof p.login !== "string" || !LOGIN.test(p.login)) return undefined;
    if (p.kind !== "user" && p.kind !== "agent") return undefined;
    out.push({ name: p.name, login: p.login, kind: p.kind });
  }
  return out;
}

const draftKey = (sel: Selected): string =>
  sel.fix === undefined ? `${sel.host ?? ""}\n${sel.roomId}` : `fix\n${sel.fix}`;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseSummary(v: unknown, hosted: boolean): RoomSummary | undefined {
  if (!isRecord(v) || typeof v.id !== "string" || !ROOM_ID.test(v.id)) return undefined;
  if (typeof v.lastSeq !== "number" || !Number.isSafeInteger(v.lastSeq)) return undefined;
  const closed = hosted ? v.closed !== null && v.closed !== undefined : v.closed === true;
  return {
    id: v.id,
    title: typeof v.title === "string" ? cleanLine(v.title) : "",
    lastActivity: typeof v.lastActivity === "string" ? v.lastActivity.slice(0, 40) : "",
    lastSeq: v.lastSeq,
    closed,
  };
}

function parseSummaries(v: unknown, hosted: boolean): RoomSummary[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: RoomSummary[] = [];
  for (const r of v.slice(0, MAX_ROOMS)) {
    const s = parseSummary(r, hosted);
    if (s === undefined) return undefined;
    out.push(s);
  }
  return out;
}

export function parseRoomsUpdate(v: unknown): ProjectRooms[] | undefined {
  if (!isRecord(v) || !Array.isArray(v.rooms)) return undefined;
  const out: ProjectRooms[] = [];
  for (const e of v.rooms) {
    if (!isRecord(e) || typeof e.project !== "string" || typeof e.key !== "string")
      return undefined;
    if (!Array.isArray(e.remote)) return undefined;
    const entry: ProjectRooms = { project: cleanLine(e.project), key: e.key, remote: [] };
    if (e.hosted !== undefined) {
      if (!isRecord(e.hosted) || !Array.isArray(e.hosted.members)) return undefined;
      const rooms = parseSummaries(e.hosted.rooms, true);
      if (rooms === undefined) return undefined;
      entry.hosted = { members: e.hosted.members.length, rooms };
    }
    for (const r of e.remote) {
      if (!isRecord(r) || typeof r.host !== "string" || typeof r.status !== "string") {
        return undefined;
      }
      if (!STATUSES.has(r.status)) return undefined;
      const rooms = r.rooms === undefined ? [] : parseSummaries(r.rooms, false);
      if (rooms === undefined) return undefined;
      entry.remote.push({
        host: cleanLine(r.host, 40),
        status: r.status as RoomStatus,
        restartAgents: r.restartAgents === true,
        rooms,
        ...(typeof r.me === "string" && MEMBER.test(r.me) ? { me: r.me } : {}),
      });
    }
    out.push(entry);
  }
  return out;
}

export function parseMessagesResult(v: unknown):
  | {
      messages: RoomMessage[];
      people: RoomPerson[];
      stale: boolean;
      status: RoomStatus;
      /** A closed fix room read from the laptop's kept copy: when it was taken (ms). */
      asOf?: number;
      /** The room is closed (a member's kept copy is being shown). */
      closed?: true;
      /** Nothing was kept for this closed fix room. */
      notKept?: true;
      /** A fix room's own title, state and members. */
      fix?: FixMeta;
    }
  | undefined {
  if (!isRecord(v) || !Array.isArray(v.messages) || typeof v.stale !== "boolean") return undefined;
  if (typeof v.status !== "string" || !STATUSES.has(v.status)) return undefined;
  const people = parsePeople(v.people);
  if (people === undefined) return undefined;
  const messages: RoomMessage[] = [];
  for (const m of v.messages.slice(0, MAX_LIST)) {
    if (!isRecord(m) || typeof m.seq !== "number" || !Number.isSafeInteger(m.seq)) return undefined;
    if (typeof m.from !== "string" || typeof m.text !== "string" || typeof m.at !== "number") {
      return undefined;
    }
    messages.push({ seq: m.seq, from: cleanLine(m.from, 40), text: cleanBody(m.text), at: m.at });
  }
  return {
    messages,
    people,
    stale: v.stale,
    status: v.status as RoomStatus,
    ...(typeof v.asOf === "number" && v.asOf > 0 ? { asOf: v.asOf } : {}),
    ...(v.closed === true ? { closed: true as const } : {}),
    ...(v.notKept === true ? { notKept: true as const } : {}),
    ...(parseFixMeta(v.fix) === undefined ? {} : { fix: parseFixMeta(v.fix) as FixMeta }),
  };
}

function parseFixMeta(v: unknown): FixMeta | undefined {
  if (!isRecord(v) || typeof v.title !== "string") return undefined;
  if (typeof v.state !== "string" || !FIX_STATES.has(v.state)) return undefined;
  // One odd login must not cost the room its title and live state: skip it.
  const members: string[] = [];
  if (Array.isArray(v.members)) {
    for (const m of v.members.slice(0, MAX_PEOPLE)) {
      if (typeof m === "string" && LOGIN.test(m)) members.push(m);
    }
  }
  const host = typeof v.host === "string" && LOGIN.test(v.host) ? v.host : "";
  return {
    title: cleanLine(v.title, 80),
    state: v.state as FixMeta["state"],
    host,
    members,
    hosted: v.hosted === true,
    total:
      typeof v.total === "number" && Number.isSafeInteger(v.total) && v.total >= 0 ? v.total : 0,
  };
}

export function parseTasksResult(
  v: unknown,
): { tasks: RoomTask[]; people: RoomPerson[] } | undefined {
  if (!isRecord(v) || !Array.isArray(v.tasks)) return undefined;
  const people = parsePeople(v.people);
  if (people === undefined) return undefined;
  const out: RoomTask[] = [];
  for (const t of v.tasks.slice(0, MAX_LIST)) {
    if (!isRecord(t) || typeof t.number !== "number" || !Number.isSafeInteger(t.number)) {
      return undefined;
    }
    if (typeof t.status !== "string" || !TASK_STATUSES.has(t.status)) return undefined;
    if (typeof t.title !== "string") return undefined;
    out.push({
      number: t.number,
      status: t.status as RoomTask["status"],
      blocked: t.blocked === true,
      title: cleanLine(t.title, 200),
      ...(typeof t.holder === "string" ? { holder: cleanLine(t.holder, 40) } : {}),
      ...(t.human === true ? { human: true as const } : {}),
    });
  }
  return { tasks: out, people };
}

export function createRoomsStore(deps: {
  client: RpcClient;
  appState?: AppStateLike;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}): RoomsStore {
  const startTimer = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const stopTimer =
    deps.clearInterval ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>));
  const listeners = new Set<(state: RoomsState) => void>();
  let state: RoomsState = {
    phase: "idle",
    rooms: [],
    unavailable: false,
    messages: [],
    tasks: [],
    people: [],
    draft: "",
    stale: false,
    status: "ready",
    posting: false,
  };
  const drafts = new Map<string, string>();
  let visible = false;
  let attached = false;
  let generation = 0;
  let timer: unknown;
  let polling = false;
  let unsubscribePush: (() => void) | undefined;
  let unsubscribeState: (() => void) | undefined;
  let appStateSub: { remove(): void } | undefined;

  function setState(patch: Partial<RoomsState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener(state);
  }

  /** The push, the poll and the loads: live only while the screen is open AND foregrounded. */
  function attach(): void {
    if (!visible || attached) return;
    attached = true;
    generation += 1;
    unsubscribePush = deps.client.onPush("rooms:update", (payload) => {
      if (!attached) return;
      const rooms = parseRoomsUpdate(payload);
      if (rooms) setState({ rooms, unavailable: false });
      // Something changed on the laptop: the task board is read again (polls don't).
      if (state.selected !== undefined) void loadTasks(state.selected);
    });
    deps.client.subscribe("rooms:update");
    unsubscribeState = deps.client.onState((s) => {
      if (s === "open") loadAll();
    });
    timer = startTimer(poll, POLL_MS);
    loadAll();
  }

  function detach(): void {
    if (!attached) return;
    attached = false;
    generation += 1;
    deps.client.unsubscribe("rooms:update");
    unsubscribePush?.();
    unsubscribeState?.();
    unsubscribePush = undefined;
    unsubscribeState = undefined;
    stopTimer(timer);
    timer = undefined;
    polling = false;
  }

  function loadAll(): void {
    const gen = generation;
    setState({ error: undefined });
    void deps.client.call("rooms:list", [], { whenNotOpen: "reject" }).then((result) => {
      if (!attached || gen !== generation) return;
      const rooms = result.ok ? parseRoomsUpdate(result.value) : undefined;
      if (rooms === undefined) {
        setState({ phase: "ready", unavailable: true, error: "rooms.err.list" });
        return;
      }
      setState({ phase: "ready", rooms, unavailable: false });
    });
    if (state.selected !== undefined) void load(state.selected, 0);
  }

  const where = (sel: Selected) =>
    sel.fix !== undefined
      ? { fix: sel.fix }
      : {
          projectKey: sel.projectKey,
          ...(sel.host === undefined ? {} : { host: sel.host }),
          roomId: sel.roomId,
        };

  const mergePeople = (more: RoomPerson[]): RoomPerson[] => {
    const known = new Map(state.people.map((p) => [p.name, p]));
    for (const p of more) known.set(p.name, p);
    return [...known.values()].slice(-MAX_PEOPLE * 2);
  };

  async function loadTasks(sel: Selected): Promise<void> {
    const gen = generation;
    const t = await deps.client.call("rooms:tasks", [where(sel)], { whenNotOpen: "reject" });
    if (!attached || gen !== generation || state.selected !== sel) return;
    const parsed = t.ok ? parseTasksResult(t.value) : undefined;
    if (parsed !== undefined) {
      setState({ tasks: parsed.tasks, people: mergePeople(parsed.people) });
    }
  }

  /** Messages since `since`; the task board only on a fresh read (since 0), not on every poll. */
  async function load(sel: Selected, since: number): Promise<void> {
    if (since === 0) void loadTasks(sel);
    const gen = generation;
    const m = await deps.client.call(
      "rooms:messages",
      [since === 0 ? where(sel) : { ...where(sel), since }],
      { whenNotOpen: "reject" },
    );
    if (!attached || gen !== generation || state.selected !== sel) return;
    const parsed = m.ok ? parseMessagesResult(m.value) : undefined;
    if (parsed === undefined) {
      setState({ error: "rooms.err.read" });
      return;
    }
    const last = state.messages.at(-1)?.seq ?? 0;
    const messages =
      since === 0
        ? parsed.messages
        : [...state.messages, ...parsed.messages.filter((x) => x.seq > last)];
    setState({
      messages,
      people: mergePeople(parsed.people),
      stale: parsed.stale,
      status: parsed.status,
      historyAsOf: parsed.asOf,
      historyClosed: parsed.closed === true,
      historyNotKept: parsed.notKept === true,
      // A read without the room's note (a failed or older read) keeps what was known.
      ...(parsed.fix === undefined ? {} : { fix: parsed.fix }),
    });
  }

  function poll(): void {
    const sel = state.selected;
    if (!attached || polling || sel === undefined) return;
    polling = true;
    void load(sel, state.messages.at(-1)?.seq ?? 0).finally(() => {
      polling = false;
    });
  }

  return {
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    open() {
      if (visible) return;
      visible = true;
      setState({ phase: "loading" });
      appStateSub = deps.appState?.addEventListener("change", (next) => {
        if (next === "active") attach();
        else detach();
      });
      attach();
    },
    close() {
      if (!visible) return;
      detach();
      visible = false;
      appStateSub?.remove();
      appStateSub = undefined;
      setState({ phase: "idle", posting: false });
    },
    refresh() {
      if (attached) loadAll();
    },
    select(room) {
      const prev = state.selected;
      if (prev !== undefined) {
        if (state.draft === "") drafts.delete(draftKey(prev));
        else drafts.set(draftKey(prev), state.draft);
      }
      setState({
        selected: room,
        draft: room === undefined ? "" : (drafts.get(draftKey(room)) ?? ""),
        messages: [],
        tasks: [],
        people: [],
        stale: false,
        status: "ready",
        historyAsOf: undefined,
        historyClosed: false,
        historyNotKept: false,
        fix: undefined,
        postError: undefined,
        postDetail: undefined,
        error: undefined,
      });
      if (room !== undefined && attached) void load(room, 0);
    },
    setDraft(text) {
      setState({ draft: text });
    },
    async post(text) {
      const sel = state.selected;
      if (sel === undefined || state.posting || text.trim() === "") return false;
      // Read-only while the host is offline or refuses this laptop: nothing is sent.
      if (state.status !== "ready") return false;
      if (text.length > MAX_POST) {
        setState({ postError: "rooms.err.tooLong", postDetail: undefined });
        return false;
      }
      setState({ posting: true, postError: undefined, postDetail: undefined });
      const result = await deps.client.call("rooms:post", [{ ...where(sel), text }], {
        whenNotOpen: "reject",
      });
      if (!result.ok) {
        const detail =
          result.error.kind === "remote" ? cleanLine(result.error.text, 300) : undefined;
        setState({
          posting: false,
          postError: result.error.kind === "remote" ? "rooms.err.post" : "rooms.err.offline",
          ...(detail === undefined || detail === "" ? {} : { postDetail: detail }),
        });
        return false;
      }
      if (state.selected === sel && state.draft === text) setState({ posting: false, draft: "" });
      else {
        if (drafts.get(draftKey(sel)) === text) drafts.delete(draftKey(sel));
        setState({ posting: false });
      }
      if (attached && state.selected === sel) await load(sel, state.messages.at(-1)?.seq ?? 0);
      return true;
    },
  };
}
