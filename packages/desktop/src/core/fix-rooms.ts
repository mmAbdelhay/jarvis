// PR fix rooms, host side: opening a room for a tracked PR, who is in it, and closing it when the
// PR ends. The room itself is a partyline team of its own (rooms-host); this holds the rules:
// who may be chosen (role agent-chat or better on the project AND in the PR thread's
// conversation, checked again at every step that grants something), the thread markers, and the
// fix-denied notices. `fix_room_members` is written only through `rooms.setFixMembers`.
import {
  type Contact,
  parsePrMarker,
  decide,
  formatRoomMarker,
  isRoomMarkerText,
  normalizeLogin,
  parseRoomMarker,
  prLinkOf,
  type PrGhSnapshot,
  type PrRef,
  type PrStatus,
  PARTYLINE_MEMBER_RE,
  prRefKey,
  type RoomMarker,
  ROOM_MARKER_NOTIFY,
  ROOM_MARKER_TRUST,
  roleFor,
} from "@jarvis/core";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { CollabStore, FixRoomRow, FixSessionRow } from "@jarvis/platform";
import { ROOM_TITLE_MAX, type RoomsApi, type RoomTask } from "./rooms-api.js";
import type { FixReply } from "./collab-peer.js";
import { fixTeamName, memberName, type RoomsHost } from "./rooms-host.js";
import type { RoomsMember } from "./rooms-member.js";

export type FixMemberOption = {
  login: string;
  reason: "author" | "reviewer" | "in-thread" | "added";
  role: "ok" | "needs-agent-chat" | "not-in-chat";
  checked: boolean;
};

export type FixRoomView = {
  team: string;
  title: string;
  host: string;
  hosted: boolean;
  state: FixRoomRow["state"];
  confirmed: number;
  total: number;
  members: string[];
  /** Own side only. */
  agents: { sessionId: string; label: string; state: FixSessionRow["state"] }[];
  /** Own side only. */
  pendingPush?: {
    id: string;
    head: string;
    agent: string;
    branch: string;
    commits: number;
    tasks: number[];
  };
  /** The join timed out: the host needs a newer Jarvis. */
  needsUpdate?: true;
  /** Member side: no local project has this repository, so no agent can connect here. */
  noCheckout?: true;
};

export type FixJoinOutcome =
  | { ok: true }
  | { ok: false; reason: "no-answer" | "not-member" | "no-role" | "closed" | "host-offline" };

/** What fix-rooms needs from the per-session access service (fix-sessions.ts). */
export type FixSessionsRevoker = {
  disconnectAll(team: string): Promise<void> | void;
  /** A per-session bearer (member side): swapped, refused, or not ours (undefined). */
  sessionBearer?(
    hostLogin: string,
    bearer: string | undefined,
  ): { token: string } | { refuse: true } | undefined;
};

/** A fix-room milestone for the person at this Jarvis (compose raises the `fix-room` alert). */
export type FixRoomAlert = {
  event: "added" | "filed" | "human" | "done" | "pushed" | "push";
  conv: string;
  thread: string;
  team: string;
  /** The marker's readable line. */
  text: string;
};

export type RoomMarkerMessage = {
  conv: string;
  id: string;
  sender: string;
  at: number;
  text: string;
  thread?: string;
};

export type FixRoomsService = {
  openOptions(input: { conv: string; root: string }): Promise<
    | {
        members: FixMemberOption[];
        /** Why we may host: the PR's author by our own gh data, else whoever tracked it first. */
        self: "author" | "first-tracker";
      }
    | { error: "not-tracked" | "no-project" | "exists" | "not-host" }
  >;
  open(input: {
    conv: string;
    root: string;
    members: string[];
  }): Promise<{ team: string } | { error: string }>;
  /** Host only. */
  setMembers(input: { team: string; members: string[] }): Promise<void>;
  /** Folded into the PR view. */
  viewFor(conv: string, root: string): FixRoomView | undefined;
  /** May this Jarvis open a room for the thread's PR: its author (our gh data) or whoever
   *  tracked it first. Others would host a room nobody accepts. */
  canOpen(conv: string, root: string): boolean;
  /** Re-judges the stored `open`/`members` markers (of one conversation, or all) that could not
   *  be judged when they arrived (no PR snapshot, track line or membership yet) and raises
   *  the offers they now earn. Never throws. */
  rejudge(conv?: string): void;
  /** Merged or closed: the room closes (host only). */
  onPrStatus(conv: string, root: string, status: PrStatus): void;
  /** A contact's role on a project changed: below agent-chat, they leave every fix team of it. */
  onRoleChanged(login: string, projectKey: string): Promise<void>;
  /** A trusted `open` marker from `host` in a PR thread: records an offer when we are named.
   *  The caller (the chat service) has checked the marker's sender is `host`. */
  offer(input: {
    conv: string;
    root: string;
    host: string;
    marker: Extract<RoomMarker, { kind: "open" }>;
  }): Promise<void>;
  /** A stored message (ours or a member's): a room marker from someone trusted for its kind
   *  acts and notifies; anything else is `{handled:false}` and stays plain text. Quiet kinds
   *  (`task`, `push-held`, `closed`) say `quiet`. Never throws. */
  onMessage(m: RoomMarkerMessage): { handled: boolean; quiet: boolean };
  /** True when the message is a room marker its sender may post (no state change): the chat
   *  shows only those as markers. */
  isTrusted(m: Omit<RoomMarkerMessage, "id" | "at">): boolean;
  /** Member side: asks the host for access and waits at most 15 s. */
  join(input: { team: string }): Promise<FixJoinOutcome>;
  /** Member side: turns an offer down. Sends nothing. */
  decline(input: { team: string }): void;
  /** A contact's `fix-joined` / `fix-denied` reply. Anything we did not ask for is ignored. */
  onFixReply(contact: Contact, msg: FixReply): void;
  /** At startup: reopens the proxy of every room we joined. */
  restore(): Promise<void>;
  /**
   * The one way Jarvis itself reaches a fix room (room view, phone, posts). Host: the local
   * partyline URL with the viewer / own-person token. Member: the host's proxy URL with an
   * in-memory internal bearer (random per run) that `sessionBearer` swaps for the real token.
   */
  fixEndpoint(
    team: string,
    as: "view" | "user",
  ): Promise<{ url: string; bearer: string } | undefined>;
  /** rooms-member's `sessionBearer`: Jarvis's own internal bearers first, then the per-session ones. */
  sessionBearer(
    hostLogin: string,
    bearer: string | undefined,
  ): { token: string } | { refuse: true } | undefined;
  /** Host: the tasks others wait for (human decisions, not findings), from the board's structured
   *  waits; [] for a room that is not ours or when they cannot be read. Never rejects. */
  reasons(team: string): Promise<number[]>;
  /** Host: reads the room's tasks and posts what changed since the last pump (a failed read
   *  posts nothing). Never rejects. */
  pump(team: string): Promise<void>;
  /** Stops listening to the rooms host. */
  close(): void;
};

export type FixRoomsDeps = {
  store: CollabStore;
  rooms: Pick<
    RoomsHost,
    | "ensureFixTeam"
    | "fixUser"
    | "setFixMembers"
    | "closeFixRoom"
    | "fixTaskWaits"
    | "dropFixTeam"
    | "onFixRevoked"
    | "fixViewer"
    | "port"
  > &
    // Without it (an older host) every open room is polled instead.
    Partial<Pick<RoomsHost, "onFixPost" | "hasPostEvents">>;
  api: Pick<RoomsApi, "createRoom" | "tasks"> & Partial<Pick<RoomsApi, "read">>;
  /** Our own login. */
  self(): string | undefined;
  now(): number;
  /** Posts a signed thread reply (the chat service). */
  send(input: { conv: string; text: string; thread: string }): Promise<unknown>;
  /** The project key a PR's repository belongs to here, or undefined when it is none of ours. */
  projectKeyOf(repo: string): Promise<string | undefined>;
  /** Queues a `fix-denied` for the contact at `mbox`. */
  notifyFixDenied(mbox: string, team: string, reason: "removed" | "no-role" | "closed"): void;
  /** The conversation changed (its messages carry the PR view). */
  push?(update: { conv: string }): void;
  /** A milestone that notifies this person (compose: the `fix-room` alert). */
  notify?(alert: FixRoomAlert): void;
  /** Member side: asks a contact's Jarvis for a fix room's tokens. */
  requestFixJoin?(mbox: string, team: string): Promise<void>;
  member?: Pick<RoomsMember, "ensureProxy" | "closeProxy">;
  sessions?: FixSessionsRevoker;
  lang?(): "en" | "ar";
  log?(line: string): void;
  /** How long a join waits for the host (default 15 s). */
  joinWaitMs?: number;
};

/** The most members a room names (the marker's cap). */
const MEMBERS_MAX = 20;
const JOIN_WAIT_MS = 15_000;
/** A post settles this long before the room's tasks are read. */
const PUMP_DELAY_MS = 3_000;
/** Without post events every open room is read this often. */
const POLL_MS = 30_000;
/** At most one `task` marker per room in this window. */
const TASK_WINDOW_MS = 15_000;
/** One `task` marker holds at most this many changes. */
const CHANGES_MAX = 20;
/** A failed send retries after this long, doubling up to the cap. */
const RETRY_MS = 15_000;
const RETRY_MAX_MS = 120_000;
const ZERO_ROOM = "0".repeat(32);
/** Length-checked constant-time string comparison (bearers, secrets). */
export function constantTimeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const titleOf = (ref: PrRef): string => {
  const t = `Fix · ${prRefKey(ref)}`;
  return t.length <= ROOM_TITLE_MAX ? t : `${t.slice(0, ROOM_TITLE_MAX - 1)}…`;
};

/** The last read of a room's task board, as stored in `FixRoomRow.tasks`. */
export type TaskSnap = { n: number; status: RoomTask["status"]; blocked: boolean };
type TaskTo = Extract<RoomMarker, { kind: "task" }>["changes"][number]["to"];

/** One marker `diffTasks` wants posted, and what it changes in the snapshot once it is out. */
type PumpStep = {
  marker: RoomMarker;
  /** A per-task `task` marker (the rest are milestones). */
  quiet: boolean;
  apply(snap: Map<number, TaskSnap>, meta: PumpMeta): void;
};

/** What the row remembers besides the snapshot: tasks that already raised a `human` (once per
 *  task per room lifetime) and whether `done` was announced (once per room). */
type PumpMeta = {
  humans: Set<number>;
  doneSent: boolean;
  /** New tasks seen once and waiting one more read before `filed`. */
  held: Set<number>;
  /** Reason tasks remembered without a `filed` line. */
  silent: Set<number>;
};

export type DiffContext = {
  team: string;
  hostLogin: string;
  /** The room already announced that everything is confirmed (default: `prev` says so). */
  doneSent?: boolean;
  /** Tasks that already raised a `human` marker. */
  humans?: ReadonlySet<number>;
  /** Tasks some other task waits for now (the board's structured waits): human decisions, not
   *  findings, so never counted. Recomputed on every read, never remembered. */
  reasons?: ReadonlySet<number>;
  /** Hold a newly seen task for one read before it is filed (the pump passes this while the room
   *  is open): a blocker's reason task exists a moment before the wait that marks it. The set is
   *  the tasks already held once; without it nothing is held. */
  held?: ReadonlySet<number>;
  /** Tasks remembered without a `filed` line because they were reasons; one that stopped being a
   *  reason is filed like a new finding. */
  silent?: ReadonlySet<number>;
};

/** A room member's name as the thread shows it: our own agents (`host.fx-*`) are the host's
 *  agent, `host.user` is the host; anything that is not a member name is "someone". */
function shownName(raw: string, hostLogin: string): string {
  let name = raw;
  if (raw === "host.user") name = hostLogin;
  else if (raw.startsWith("host.fx-")) name = `${hostLogin}-agent`;
  else if (raw.startsWith("host.")) name = "someone";
  return PARTYLINE_MEMBER_RE.test(name) ? name : "someone";
}

const isDone = (s: RoomTask["status"]): boolean => s === "done" || s === "confirmed";
const LIFECYCLE: RoomTask["status"][] = ["open", "claimed", "done", "confirmed"];

function planTasks(
  prev: readonly TaskSnap[],
  next: readonly RoomTask[],
  ctx: DiffContext,
): PumpStep[] {
  const old = new Map(prev.map((t) => [t.n, t]));
  const merged = new Map(old);
  for (const t of next) merged.set(t.number, { n: t.number, status: t.status, blocked: t.blocked });
  const reasons = ctx.reasons ?? new Set<number>();
  const findings = [...merged.values()].filter((t) => !reasons.has(t.n));
  const total = findings.length;
  const confirmed = findings.filter((t) => t.status === "confirmed").length;
  const { team, hostLogin } = ctx;
  const name = (raw: string | undefined): string =>
    raw === undefined ? "someone" : shownName(raw, hostLogin);
  const sorted = [...next].sort((a, b) => a.number - b.number);
  const steps: PumpStep[] = [];

  const filed = new Map<string, number[]>();
  const filedNow = new Set<number>();
  for (const t of sorted) {
    // A task someone waits for is a human decision (a blocker/reason), never a filed finding.
    if (reasons.has(t.number)) continue;
    const wasSilent = ctx.silent?.has(t.number) === true;
    if (old.has(t.number) && !wasSilent) continue;
    // A brand-new task waits one read: its wait may be recorded a moment later.
    if (!wasSilent && ctx.held !== undefined && !ctx.held.has(t.number)) continue;
    const by = name(t.createdBy);
    filed.set(by, [...(filed.get(by) ?? []), t.number]);
    filedNow.add(t.number);
  }
  for (const [by, tasks] of filed) {
    steps.push({
      marker: { kind: "filed", team, by, tasks, confirmed, total },
      quiet: false,
      apply: (snap, meta) => {
        for (const n of tasks) {
          snap.set(n, { n, status: "open", blocked: false });
          meta.held.delete(n);
          meta.silent.delete(n);
        }
      },
    });
  }

  // A task that was just filed is compared with a fresh open one.
  const base = (t: RoomTask): TaskSnap =>
    old.get(t.number) ?? { n: t.number, status: "open", blocked: false };
  const changes: { n: number; to: TaskTo; by: string; status: RoomTask["status"] }[] = [];
  const byFor = (t: RoomTask, to: TaskTo): string =>
    to === "claimed" || to === "done"
      ? name(t.holder)
      : to === "confirmed" || to === "reopened"
        ? name(t.createdBy)
        : "someone";
  for (const t of sorted) {
    // A task we have not announced (held, or a blocker/reason) stays quiet until it is.
    if (!old.has(t.number) && !filedNow.has(t.number)) continue;
    const was = base(t);
    if (was.status === t.status) continue;
    const from = LIFECYCLE.indexOf(was.status);
    const upTo = LIFECYCLE.indexOf(t.status);
    if (upTo > from) {
      // The pump only sees the board as it is now: a task that moved on twice between two reads
      // (claimed → done → confirmed) still shows every step, in order.
      for (const to of LIFECYCLE.slice(from + 1, upTo + 1)) {
        changes.push({ n: t.number, to, by: byFor(t, to), status: to });
      }
      continue;
    }
    const to: TaskTo = isDone(was.status) && t.status === "open" ? "reopened" : t.status;
    changes.push({ n: t.number, to, by: byFor(t, to), status: t.status });
  }
  for (let i = 0; i < changes.length; i += CHANGES_MAX) {
    const chunk = changes.slice(i, i + CHANGES_MAX);
    steps.push({
      marker: {
        kind: "task",
        team,
        changes: chunk.map(({ n, to, by }) => ({ n, to, by })),
        confirmed,
        total,
      },
      quiet: true,
      apply: (snap) => {
        for (const c of chunk) {
          const cur = snap.get(c.n);
          snap.set(c.n, { n: c.n, status: c.status, blocked: cur?.blocked ?? false });
        }
      },
    });
  }

  for (const t of sorted) {
    if (!old.has(t.number) && !filedNow.has(t.number)) continue;
    if (!t.blocked || base(t).blocked || ctx.humans?.has(t.number) === true) continue;
    steps.push({
      marker: { kind: "human", team, task: t.number, by: name(t.holder), reason: "blocked" },
      quiet: false,
      apply: (snap, meta) => {
        meta.humans.add(t.number);
        const cur = snap.get(t.number);
        snap.set(t.number, { n: t.number, status: cur?.status ?? "open", blocked: true });
      },
    });
  }

  const wasDone = ctx.doneSent ?? (prev.length > 0 && prev.every((t) => t.status === "confirmed"));
  if (total > 0 && confirmed === total && !wasDone) {
    steps.push({
      marker: { kind: "done", team, confirmed, total },
      quiet: false,
      apply: (_snap, meta) => {
        meta.doneSent = true;
      },
    });
  }
  return steps;
}

/** What a pump would post: new tasks per author (`filed`), status changes in groups of 20
 *  (`task`), a `human` per task that became blocked, and `done` when everything is confirmed.
 *  `prev` is the stored snapshot; a task missing from `next` is no change. */
export function diffTasks(
  prev: readonly TaskSnap[],
  next: readonly RoomTask[],
  ctx: DiffContext,
): RoomMarker[] {
  return planTasks(prev, next, ctx).map((s) => s.marker);
}

type StoredBoard = {
  t: TaskSnap[];
  humans: number[];
  done: boolean;
  held: number[];
  silent: number[];
};

/** `FixRoomRow.tasks`: `{ t: snapshot, humans: [task numbers], done }` (a bare snapshot array is
 *  read too). */
export function parseBoard(json: string): StoredBoard {
  const empty: StoredBoard = { t: [], humans: [], done: false, held: [], silent: [] };
  try {
    const v = JSON.parse(json) as unknown;
    const list = Array.isArray(v) ? v : (v as { t?: unknown } | null)?.t;
    if (!Array.isArray(list)) return empty;
    const t = list.filter(
      (x): x is TaskSnap =>
        typeof x === "object" &&
        x !== null &&
        Number.isSafeInteger((x as TaskSnap).n) &&
        typeof (x as TaskSnap).blocked === "boolean" &&
        ["open", "claimed", "done", "confirmed"].includes((x as TaskSnap).status),
    );
    if (Array.isArray(v)) return { ...empty, t };
    const o = v as { humans?: unknown; done?: unknown; held?: unknown; silent?: unknown };
    const nums = (x: unknown): number[] =>
      Array.isArray(x) ? (x.filter(Number.isSafeInteger) as number[]) : [];
    return {
      t,
      humans: nums(o.humans),
      done: o.done === true,
      held: nums(o.held),
      silent: nums(o.silent),
    };
  } catch {
    return empty;
  }
}

function parseList(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function snapshotOf(json: string): PrGhSnapshot | undefined {
  if (json === "") return undefined;
  try {
    return JSON.parse(json) as PrGhSnapshot;
  } catch {
    return undefined;
  }
}

const uniq = (logins: readonly string[]): string[] => [
  ...new Set(logins.map((l) => normalizeLogin(l))),
];

export function createFixRoomsService(deps: FixRoomsDeps): FixRoomsService {
  const { store, rooms } = deps;
  const lang = (): "en" | "ar" => deps.lang?.() ?? "en";
  const opening = new Set<string>();
  /** (team, login) pairs a setMembers call is removing and announcing itself. */
  const quiet = new Set<string>();
  const key = (conv: string, root: string): string => `${conv}/${root}`;
  const log = (line: string): void => deps.log?.(line);

  /** Joins waiting for an answer, by team. */
  const pending = new Map<
    string,
    {
      promise: Promise<FixJoinOutcome>;
      /** Takes the pending join: stops the timer, so nothing else can answer it. */
      claim(): void;
      settle(r: FixJoinOutcome): void;
    }
  >();
  const needsUpdate = new Set<string>();
  /** Jarvis's own bearers for member-side rooms (random per run, never stored or sent out). */
  const internal = new Map<string, { team: string; as: "view" | "user" }>();
  const internalFor = (team: string, as: "view" | "user"): string => {
    for (const [bearer, v] of internal) if (v.team === team && v.as === as) return bearer;
    const bearer = randomBytes(32).toString("hex");
    internal.set(bearer, { team, as });
    return bearer;
  };

  /** Their room, as the member side: never a room we host. */
  const memberRoom = (team: string): FixRoomRow | undefined => {
    const r = store.fixRoom(team);
    return r !== undefined && !r.hosted ? r : undefined;
  };

  /** The proxy of a host stays while another joined fix room or project room still uses it. */
  async function releaseProxy(host: string, except: string): Promise<void> {
    if (deps.member === undefined) return;
    const used =
      store
        .fixRooms()
        .some(
          (r) => !r.hosted && r.state === "joined" && r.team !== except && r.hostLogin === host,
        ) || store.remoteRooms().some((r) => normalizeLogin(r.hostLogin) === host);
    if (!used) await deps.member.closeProxy(host).catch(() => undefined);
  }

  /** Our access to a member-side room is gone: the join row, every local session, the proxy. The
   *  room row and the thread markers stay, so what was read stays readable. */
  async function revoke(room: FixRoomRow, state: "denied" | "closed"): Promise<void> {
    // The member's rolling copy (fix-room-api keeps it while joined) stays in the row: nothing is
    // read through the tunnel once the room is closed.
    store.putFixRoom({ ...room, state });
    store.deleteFixRoomJoin(room.team);
    try {
      await deps.sessions?.disconnectAll(room.team);
    } catch (e) {
      log(`fix rooms: disconnect: ${e instanceof Error ? e.message : "error"}`);
    }
    await releaseProxy(room.hostLogin, room.team);
    deps.push?.({ conv: room.conv });
  }

  // ---- receiving room markers ------------------------------------------------------------

  type Judged = {
    marker: RoomMarker;
    /** The stored room, when there is one. */
    room?: FixRoomRow;
    /** `members` for a room we hold no row of: the thread's first valid `open`. */
    open?: Extract<RoomMarker, { kind: "open" }>;
    own: boolean;
  };

  /** May this login host a fix room for the PR a thread tracks? The PR's author (the thread's
   *  stored row or its GitHub snapshot) or whoever started tracking it (the signed sender of the
   *  thread's tracker marker), and a current member of the conversation. */
  function legitHost(conv: string, root: string, pr: string, login: string): boolean {
    const l = normalizeLogin(login);
    if (!(store.conversation(conv)?.members ?? []).some((x) => normalizeLogin(x) === l)) {
      return false;
    }
    // The PR's author as our own gh read says (never the row's root-poster fallback).
    const row = store.prThread(conv, root);
    const author = row === undefined ? undefined : snapshotOf(row.gh)?.author;
    if (typeof author === "string" && author !== "" && normalizeLogin(author) === l) return true;
    // Whoever started tracking: the sender of the thread's earliest track marker (by store order).
    for (const r of store.chatThread(conv, root)) {
      // An edited row is never a tracker: an edit keeps its place in the thread.
      if (r.thread === undefined || r.deleted === true || r.editedAt !== undefined) continue;
      const t = parsePrMarker(r.text);
      if (t?.kind !== "track" || prRefKey(t.ref).toLowerCase() !== pr.toLowerCase()) continue;
      return normalizeLogin(r.sender) === l;
    }
    return false;
  }

  /** The first valid `open` for a team in a PR thread: its sender is the payload's host. */
  function openIn(conv: string, root: string, team: string): Judged["open"] {
    for (const r of store.chatThread(conv, root)) {
      if (r.thread === undefined || r.deleted === true || r.editedAt !== undefined) continue;
      const o = isRoomMarkerText(r.text) ? parseRoomMarker(r.text) : undefined;
      if (o?.kind !== "open" || o.team !== team) continue;
      if (
        normalizeLogin(r.sender) === normalizeLogin(o.host) &&
        legitHost(conv, root, o.pr, o.host)
      ) {
        return o;
      }
    }
    return undefined;
  }

  /** Whether the thread's root links the marker's PR (any tracking mode but `stopped`). */
  function rootIs(conv: string, root: string, pr: string): boolean {
    const first = store.chatMessage(conv, root);
    if (first === undefined || first.deleted === true || first.thread !== undefined) return false;
    const ref = prLinkOf(first.text);
    if (ref === undefined || prRefKey(ref).toLowerCase() !== pr.toLowerCase()) return false;
    return store.prThread(conv, root)?.mode !== "stopped";
  }

  const membersOf = (room: FixRoomRow): string[] =>
    uniq([...parseList(room.members), ...(room.hosted ? store.fixRoomMembers(room.team) : [])]).map(
      (l) => normalizeLogin(l),
    );

  /** Everything a marker must satisfy: a thread reply in the room's own thread, the PR the room
   *  is for, and a sender trusted for its kind. A marker that fails is plain text. */
  function judge(m: Omit<RoomMarkerMessage, "id" | "at">): Judged | undefined {
    if (m.thread === undefined || !isRoomMarkerText(m.text)) return undefined;
    const marker = parseRoomMarker(m.text);
    const self = deps.self();
    if (marker === undefined || self === undefined) return undefined;
    const sender = normalizeLogin(m.sender);
    const own = sender === normalizeLogin(self);
    const root = m.thread;
    const room = store.fixRoom(marker.team);
    const there = store.fixRoomFor(m.conv, root);
    if (marker.kind === "open") {
      if (sender !== normalizeLogin(marker.host) || !rootIs(m.conv, root, marker.pr)) {
        return undefined;
      }
      // First open wins: a stored team or thread keeps its host.
      const stored = room ?? there;
      // Only a legitimate host's open counts (a room we already hold was vetted when stored).
      if (stored === undefined && !legitHost(m.conv, root, marker.pr, sender)) return undefined;
      if (stored !== undefined) {
        const same =
          stored.team === marker.team &&
          stored.conv === m.conv &&
          stored.root === root &&
          normalizeLogin(stored.hostLogin) === sender;
        return same ? { marker, room: stored, own } : undefined;
      }
      return { marker, own };
    }
    if (room === undefined) {
      if (marker.kind !== "members" || there !== undefined) return undefined;
      const open = openIn(m.conv, root, marker.team);
      if (open === undefined || normalizeLogin(open.host) !== sender) return undefined;
      return rootIs(m.conv, root, open.pr) ? { marker, open, own } : undefined;
    }
    if (room.conv !== m.conv || room.root !== root) return undefined;
    const host = normalizeLogin(room.hostLogin);
    const trust = ROOM_MARKER_TRUST[marker.kind];
    const ok =
      trust === "host" || trust === "self-host"
        ? sender === host
        : sender === host || membersOf(room).includes(sender);
    return ok ? { marker, room, own } : undefined;
  }

  const readableOf = (text: string): string => text.trim().split("\n")[0] as string;

  function alert(
    m: RoomMarkerMessage,
    event: FixRoomAlert["event"],
    team: string,
    thread: string,
  ): void {
    try {
      deps.notify?.({ event, conv: m.conv, thread, team, text: readableOf(m.text) });
    } catch (e) {
      log(`fix rooms: notify: ${e instanceof Error ? e.message : "error"}`);
    }
  }

  /** Teams whose `open` offer is being recorded: a re-judge never doubles it. */
  const offering = new Set<string>();

  /** Acts on a marker that passed `judge`. */
  function act(
    m: RoomMarkerMessage,
    j: Judged,
    silent = false,
  ): { handled: boolean; quiet: boolean } {
    const { marker: k, room, own } = j;
    const me = normalizeLogin(deps.self() as string);
    const thread = m.thread as string;
    const notify = ROOM_MARKER_NOTIFY[k.kind];
    if (k.kind === "closed" && room !== undefined && !own && !room.hosted) {
      // The host's signed word that the room is over: stop reading through the tunnel and keep
      // the rolling copy as the history (composer gone, view shows "as of").
      if (room.state === "joined" || room.state === "offered") {
        needsUpdate.delete(room.team);
        pending.get(room.team)?.settle({ ok: false, reason: "closed" });
        revoke(room, "closed").catch((e: unknown) => {
          log(`fix rooms: revoke: ${e instanceof Error ? e.message : "error"}`);
        });
      }
      return { handled: true, quiet: true };
    }
    if (k.kind === "task" || k.kind === "push-held" || k.kind === "closed") {
      if (k.kind === "task" && room !== undefined && !own && !room.hosted) {
        store.putFixRoom({ ...room, confirmed: k.confirmed, total: k.total });
        deps.push?.({ conv: m.conv });
      }
      return { handled: true, quiet: true };
    }
    if (k.kind === "open") {
      if (own || room !== undefined) return { handled: true, quiet: false };
      // Addressed to someone else: nothing for me to hear.
      if (!k.members.map((l) => normalizeLogin(l)).includes(me)) {
        return { handled: true, quiet: true };
      }
      if (offering.has(k.team)) return { handled: true, quiet: false };
      offering.add(k.team);
      void service
        .offer({ conv: m.conv, root: thread, host: m.sender, marker: k })
        .then(() => {
          if (!silent && store.fixRoom(k.team)?.state === "offered") {
            alert(m, "added", k.team, thread);
          }
        })
        .catch((e: unknown) => log(`fix rooms: offer: ${e instanceof Error ? e.message : "error"}`))
        .finally(() => offering.delete(k.team));
      return { handled: true, quiet: false };
    }
    if (k.kind === "members") {
      if (own) return { handled: true, quiet: false };
      const added = k.added.map((l) => normalizeLogin(l)).includes(me);
      const removed = k.removed.map((l) => normalizeLogin(l)).includes(me);
      if (room === undefined) {
        if (added && j.open !== undefined) {
          void service
            .offer({
              conv: m.conv,
              root: thread,
              host: m.sender,
              marker: { ...j.open, members: uniq([...j.open.members, ...k.members]) },
            })
            .then(() => {
              if (!silent && store.fixRoom(k.team)?.state === "offered") {
                alert(m, "added", k.team, thread);
              }
            })
            .catch((e: unknown) =>
              log(`fix rooms: offer: ${e instanceof Error ? e.message : "error"}`),
            );
        }
        return { handled: true, quiet: true };
      }
      if (room.hosted) return { handled: true, quiet: false };
      store.putFixRoom({ ...room, members: JSON.stringify(uniq(k.members)) });
      if (removed && (room.state === "offered" || room.state === "joined")) {
        // The same effect as a `fix-denied` for "removed".
        needsUpdate.delete(room.team);
        pending.get(room.team)?.settle({ ok: false, reason: "not-member" });
        // The row as just written: a stale copy would undo the new member list.
        revoke(store.fixRoom(room.team) ?? room, "denied").catch((e: unknown) => {
          log(`fix rooms: revoke: ${e instanceof Error ? e.message : "error"}`);
        });
      } else if (added && (room.state === "declined" || room.state === "denied")) {
        store.putFixRoom({ ...room, state: "offered", members: JSON.stringify(uniq(k.members)) });
      }
      deps.push?.({ conv: m.conv });
      if (added && !silent) alert(m, "added", k.team, thread);
      return { handled: true, quiet: false };
    }
    // The member side keeps the last counts the host reported.
    if (
      room !== undefined &&
      !own &&
      !room.hosted &&
      (k.kind === "filed" || k.kind === "done") &&
      (room.confirmed !== k.confirmed || room.total !== k.total)
    ) {
      store.putFixRoom({ ...room, confirmed: k.confirmed, total: k.total });
      deps.push?.({ conv: m.conv });
    }
    if (room === undefined) return { handled: true, quiet: true };
    // A row we declined, were denied or that closed raises nothing.
    if (room.state !== "open" && room.state !== "offered" && room.state !== "joined") {
      return { handled: true, quiet: true };
    }
    if (k.kind === "filed" || k.kind === "human" || k.kind === "done") {
      // Both people hear it, whoever's agent acted: the host's own person too.
      if (notify === "all-but-sender") alert(m, k.kind, k.team, thread);
    } else if (k.kind === "pushed" && notify === "reviewers") {
      // The reviewer: in the room (or its host), and not the PR's author.
      const inRoom = room.hosted || membersOf(room).includes(me);
      if (!own && inRoom && me !== normalizeLogin(room.author)) {
        alert(m, "pushed", k.team, thread);
      }
    }
    return { handled: true, quiet: false };
  }

  const hostedRoom = (team: string): FixRoomRow | undefined => {
    const r = store.fixRoom(team);
    return r?.hosted === true ? r : undefined;
  };

  /** Why a login can or cannot be chosen: a contact, active, agent-chat or better on the project,
   *  and a member of the PR thread's conversation. */
  function roleOf(
    login: string,
    projectKey: string,
    conv: string,
  ): FixMemberOption["role"] | "no-contact" {
    const contact: Contact | undefined = store.contact(login);
    if (contact === undefined || contact.state !== "active") return "no-contact";
    if (!(store.conversation(conv)?.members ?? []).includes(login)) return "not-in-chat";
    return decide(roleFor(contact, projectKey), "join-room") === "allow"
      ? "ok"
      : "needs-agent-chat";
  }

  const mayJoinProject = (login: string, projectKey: string): boolean => {
    const contact = store.contact(login);
    return (
      contact !== undefined &&
      contact.state === "active" &&
      decide(roleFor(contact, projectKey), "join-room") === "allow"
    );
  };

  const qualifies = (logins: readonly string[], projectKey: string, conv: string): boolean =>
    logins.every((l) => roleOf(l, projectKey, conv) === "ok");

  function marker(m: RoomMarker): string {
    return formatRoomMarker(m, lang());
  }

  async function post(conv: string, root: string, text: string): Promise<void> {
    await deps.send({ conv, text, thread: root });
  }

  /** Marks logins as gone from a hosted room: the stored list, one `members` marker and a
   *  fix-denied each. Idempotent: only logins still in the room's last known list count. */
  async function afterRemoved(team: string, logins: readonly string[]): Promise<void> {
    const room = hostedRoom(team);
    if (room === undefined) return;
    const known = parseList(room.members);
    const gone = uniq(logins).filter((l) => known.includes(l));
    if (gone.length === 0) return;
    const members = known.filter((l) => !gone.includes(l));
    store.putFixRoom({ ...room, members: JSON.stringify(members) });
    deps.push?.({ conv: room.conv });
    if (room.state !== "open") return;
    for (const l of gone) {
      const mbox = store.contact(l)?.mbox;
      if (mbox !== undefined) deps.notifyFixDenied(mbox, team, "removed");
    }
    try {
      await post(
        room.conv,
        room.root,
        marker({ kind: "members", team, members, added: [], removed: gone }),
      );
    } catch (e) {
      log(`fix rooms: members marker: ${e instanceof Error ? e.message : "error"}`);
    }
  }

  async function fixEndpoint(
    team: string,
    as: "view" | "user",
  ): Promise<{ url: string; bearer: string } | undefined> {
    const room = store.fixRoom(team);
    if (room === undefined) return undefined;
    if (room.hosted) {
      const port = rooms.port();
      // A closed room can still be read (its history stays); nothing may be posted to it.
      if (port === undefined || (room.state === "closed" && as === "user")) return undefined;
      const bearer = as === "view" ? await rooms.fixViewer(team) : await rooms.fixUser(team);
      return { url: `http://127.0.0.1:${port}/mcp`, bearer };
    }
    const join = store.fixRoomJoin(team);
    if (room.state !== "joined" || join === undefined || deps.member === undefined) {
      return undefined;
    }
    if ((as === "view" ? join.agentToken : join.userToken) === "") return undefined;
    const proxy = await deps.member.ensureProxy(room.hostLogin);
    return { url: proxy.url, bearer: internalFor(team, as) };
  }

  // ---- progress lines: the room's task board becomes thread markers -----------------------------

  /** Teams whose pump is reading or posting now (a post meanwhile asks for one more pass). */
  const pumping = new Map<string, { again: boolean }>();
  const pumpTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Teams inside their 15 s `task` window, and whether changes are waiting for it to end. */
  const windows = new Map<string, { timer: ReturnType<typeof setTimeout>; waiting: boolean }>();
  const oversized = new Set<string>();
  /** Failed sends per team, for the retry backoff. */
  const retries = new Map<string, number>();

  function schedulePump(team: string, ms: number): void {
    if (pumpTimers.has(team)) return;
    const t = setTimeout(() => {
      pumpTimers.delete(team);
      void pump(team);
    }, ms);
    t.unref?.();
    pumpTimers.set(team, t);
  }

  function openWindow(team: string): void {
    const timer = setTimeout(() => {
      const w = windows.get(team);
      windows.delete(team);
      if (w?.waiting === true) void pump(team);
    }, TASK_WINDOW_MS);
    timer.unref?.();
    windows.set(team, { timer, waiting: false });
  }

  /** Rooms whose PR just merged or closed: one last pump still runs for them. */
  const finalPumps = new Set<string>();
  const pumpable = (room: FixRoomRow | undefined): room is FixRoomRow =>
    room !== undefined &&
    (room.state === "open" || (room.state === "closed" && finalPumps.has(room.team)));

  async function pumpOnce(team: string): Promise<void> {
    const room = hostedRoom(team);
    if (!pumpable(room)) return;
    const ep = await fixEndpoint(team, "view");
    if (ep === undefined) return;
    const read = await deps.api.tasks(ep.url, ep.bearer, room.roomId, { includeConfirmed: true });
    // A failed read is nothing: the next post or poll tries again.
    if (read.kind !== "ok") return;
    // The board's structured waits, read fresh each time (a failure is a failed read).
    let reasons: Set<number>;
    try {
      reasons = new Set(await rooms.fixTaskWaits(team, room.roomId));
    } catch (e) {
      log(`fix rooms: waits: ${e instanceof Error ? e.message : "error"}`);
      return;
    }
    const fresh = hostedRoom(team);
    if (!pumpable(fresh)) return;
    const board = parseBoard(fresh.tasks);
    const prev = board.t;
    const merged = new Set([...prev.map((t) => t.n), ...read.value.map((t) => t.number)]);
    if (merged.size > 100) {
      if (!oversized.has(team)) log(`fix rooms: ${team} has ${merged.size} tasks: no markers`);
      oversized.add(team);
      return;
    }
    oversized.delete(team);
    const hostLogin = normalizeLogin(deps.self() ?? fresh.hostLogin);
    const meta: PumpMeta = {
      humans: new Set(board.humans),
      doneSent: board.done,
      held: new Set<number>(),
      silent: new Set(board.silent),
    };
    const holding = fresh.state === "open";
    const steps = planTasks(prev, read.value, {
      team,
      hostLogin,
      doneSent: board.done,
      humans: meta.humans,
      reasons,
      silent: meta.silent,
      ...(holding ? { held: new Set(board.held) } : {}),
    });
    const snap = new Map(prev.map((t) => [t.n, t]));
    let failed = false;
    for (const step of steps) {
      // Only the quiet per-task lines wait for the window; milestones go out at once.
      if (step.quiet) {
        const w = windows.get(team);
        if (w !== undefined) {
          w.waiting = true;
          continue;
        }
      }
      let text: string | undefined;
      try {
        text = marker(step.marker);
      } catch (e) {
        // A marker that cannot be built would repeat forever: drop it and move on.
        log(`fix rooms: progress marker: ${e instanceof Error ? e.message : "error"}`);
      }
      if (text !== undefined) {
        try {
          await post(fresh.conv, fresh.root, text);
        } catch (e) {
          log(`fix rooms: progress post: ${e instanceof Error ? e.message : "error"}`);
          failed = true;
          break;
        }
      }
      step.apply(snap, meta);
      if (step.quiet) openWindow(team);
    }
    // A blocker/reason task is remembered without a `filed` line; a new task not filed yet is held
    // for the next read (a follow-up pump is scheduled below).
    for (const t of read.value) {
      if (snap.has(t.number)) continue;
      if (reasons.has(t.number)) {
        snap.set(t.number, { n: t.number, status: t.status, blocked: t.blocked });
        meta.silent.add(t.number);
      } else if (holding) {
        meta.held.add(t.number);
      }
    }
    // Bookkeeping without a marker: a task that is no longer blocked, and a re-block of a task
    // that already raised its one `human`.
    for (const t of read.value) {
      const cur = snap.get(t.number);
      if (
        cur !== undefined &&
        cur.blocked !== t.blocked &&
        (!t.blocked || meta.humans.has(t.number))
      ) {
        snap.set(t.number, { ...cur, blocked: t.blocked });
      }
    }
    if (failed) {
      const k = retries.get(team) ?? 0;
      retries.set(team, k + 1);
      schedulePump(team, Math.min(RETRY_MS * 2 ** k, RETRY_MAX_MS));
    } else {
      retries.delete(team);
    }
    const list = [...snap.values()].sort((a, b) => a.n - b.n);
    const findings = [...merged].filter((n) => !reasons.has(n));
    const total = findings.length;
    const confirmed = findings.filter((n) => {
      const t = read.value.find((x) => x.number === n);
      return (t?.status ?? prev.find((x) => x.n === n)?.status) === "confirmed";
    }).length;
    const row = hostedRoom(team) ?? fresh;
    const tasks = JSON.stringify({
      t: list,
      humans: [...meta.humans].sort((a, b) => a - b),
      done: meta.doneSent,
      held: [...meta.held].sort((a, b) => a - b),
      silent: [...meta.silent].sort((a, b) => a - b),
    });
    if (meta.held.size > 0 && !failed) schedulePump(team, TASK_WINDOW_MS);
    // Nothing changed (most polls): no write and no push.
    if (tasks === row.tasks && confirmed === row.confirmed && total === row.total) return;
    store.putFixRoom({ ...row, tasks, confirmed, total });
    deps.push?.({ conv: row.conv });
  }

  function pump(team: string): Promise<void> {
    const running = pumping.get(team);
    if (running !== undefined) {
      running.again = true;
      return Promise.resolve();
    }
    const state = { again: false };
    pumping.set(team, state);
    return (async () => {
      try {
        await pumpOnce(team);
      } catch (e) {
        log(`fix rooms: pump: ${e instanceof Error ? e.message : "error"}`);
      } finally {
        pumping.delete(team);
      }
      if (state.again) schedulePump(team, 0);
    })();
  }

  const unsubscribePosts = rooms.onFixPost?.((team) => schedulePump(team, PUMP_DELAY_MS));
  // A safety poll always runs: every 30 s without post events, every 60 s with them.
  let tick = 0;
  const poller = setInterval(() => {
    tick += 1;
    const events = rooms.onFixPost !== undefined && rooms.hasPostEvents?.() === true;
    if (events && tick % 2 === 1) return;
    for (const r of store.fixRooms()) {
      if (r.hosted && r.state === "open") void pump(r.team);
    }
  }, POLL_MS);
  poller.unref?.();

  // The role path: a downgrade, a block or a removed contact reached the rooms host's revoke.
  const unsubscribe = rooms.onFixRevoked((login, team) => {
    if (!quiet.has(`${team}\0${normalizeLogin(login)}`)) void afterRemoved(team, [login]);
  });

  async function defaults(
    conv: string,
    root: string,
    row: { author: string; gh: string },
    self: string,
  ): Promise<{ login: string; reason: FixMemberOption["reason"] }[]> {
    const out: { login: string; reason: FixMemberOption["reason"] }[] = [];
    const add = (raw: string, reason: FixMemberOption["reason"]): void => {
      const login = normalizeLogin(raw);
      if (login === self || out.some((o) => o.login === login)) return;
      if (store.contact(login) === undefined) return;
      out.push({ login, reason });
    };
    const snap = snapshotOf(row.gh);
    add(row.author !== "" ? row.author : (snap?.author ?? ""), "author");
    for (const r of snap?.reviewRequests ?? []) add(r, "reviewer");
    for (const m of store.chatThread(conv, root))
      if (m.deleted !== true) add(m.sender, "in-thread");
    for (const l of store.conversation(conv)?.members ?? []) add(l, "added");
    return out.filter((o) => o.login !== "");
  }

  const service: FixRoomsService = {
    async openOptions({ conv, root }) {
      const pr = store.prThread(conv, root);
      if (pr === undefined || pr.mode !== "tracking") return { error: "not-tracked" };
      const existing = store.fixRoomFor(conv, root);
      if (existing !== undefined && !existing.hosted) return { error: "exists" };
      const selfRaw = deps.self();
      if (selfRaw === undefined) throw new Error("Sign in to GitHub first");
      const self = normalizeLogin(selfRaw);
      if (existing === undefined && !legitHost(conv, root, prRefKey(pr), self)) {
        return { error: "not-host" };
      }
      const projectKey = existing?.projectKey ?? (await deps.projectKeyOf(pr.repo));
      if (projectKey === undefined) return { error: "no-project" };
      const current = existing === undefined ? [] : store.fixRoomMembers(existing.team);
      const list = await defaults(conv, root, pr, self);
      for (const l of current) {
        if (!list.some((o) => o.login === l)) list.push({ login: l, reason: "added" });
      }
      const members: FixMemberOption[] = [];
      for (const o of list) {
        const role = roleOf(o.login, projectKey, conv);
        if (role === "no-contact") continue;
        const wanted = existing === undefined ? o.reason !== "added" : current.includes(o.login);
        members.push({ ...o, role, checked: role === "ok" && wanted });
      }
      const author = snapshotOf(pr.gh)?.author;
      const isAuthor =
        typeof author === "string" && author !== "" && normalizeLogin(author) === self;
      return { members, self: isAuthor ? "author" : "first-tracker" };
    },

    async open({ conv, root, members }) {
      const k = key(conv, root);
      if (opening.has(k) || store.fixRoomFor(conv, root) !== undefined) return { error: "exists" };
      opening.add(k);
      try {
        const pr = store.prThread(conv, root);
        if (pr === undefined || pr.mode !== "tracking") return { error: "not-tracked" };
        const selfRaw = deps.self();
        if (selfRaw === undefined) return { error: "not-signed-in" };
        const self = normalizeLogin(selfRaw);
        if (!legitHost(conv, root, prRefKey(pr), self)) return { error: "not-host" };
        const projectKey = await deps.projectKeyOf(pr.repo);
        if (projectKey === undefined) return { error: "no-project" };
        const chosen = uniq(members).filter((l) => l !== self);
        if (chosen.length > MEMBERS_MAX) return { error: "too-many-members" };
        if (!qualifies(chosen, projectKey, conv)) return { error: "members-changed" };
        const ref: PrRef = { repo: pr.repo, number: pr.number };
        const title = titleOf(ref);
        const base = { host: self, pr: prRefKey(ref), members: chosen, title };
        // A marker that cannot be formatted must fail before anything is created.
        try {
          marker({ kind: "open", ...base, team: "j-000000000000", room: ZERO_ROOM });
        } catch {
          return { error: "invalid-room" };
        }
        const team = await rooms.ensureFixTeam({ projectKey, ref });
        let roomId: string | undefined;
        // Any failure from here on takes the whole team back, so a retry starts clean.
        const rollback = async (why: string): Promise<{ error: string }> => {
          await rooms.dropFixTeam(team, roomId).catch((e: unknown) => {
            log(`fix rooms: rollback: ${e instanceof Error ? e.message : "error"}`);
          });
          return { error: why };
        };
        try {
          const token = await rooms.fixUser(team);
          const port = rooms.port();
          if (port === undefined) return await rollback("rooms-off");
          const created = await deps.api.createRoom(`http://127.0.0.1:${port}/mcp`, token);
          if (created.kind !== "ok") return await rollback("no-room");
          roomId = created.value;
          // Everything above awaited: a downgrade may have landed.
          if (!qualifies(chosen, projectKey, conv)) return await rollback("members-changed");
          store.putFixRoom({
            team,
            projectKey,
            conv,
            root,
            repo: pr.repo,
            number: pr.number,
            roomId,
            hostLogin: self,
            hosted: true,
            author: normalizeLogin(pr.author !== "" ? pr.author : selfRaw),
            state: "open",
            members: JSON.stringify(chosen),
            tasks: "[]",
            confirmed: 0,
            total: 0,
            lastSeq: 0,
            createdAt: deps.now(),
          });
          await rooms.setFixMembers(team, chosen);
          await post(conv, root, marker({ kind: "open", ...base, team, room: roomId }));
        } catch (e) {
          log(`fix rooms: open: ${e instanceof Error ? e.message : "error"}`);
          return await rollback("open-failed");
        }
        deps.push?.({ conv });
        return { team };
      } finally {
        opening.delete(k);
      }
    },

    async setMembers({ team, members }) {
      const room = hostedRoom(team);
      if (room === undefined) throw new Error("Only the host changes the members");
      if (room.state !== "open") throw new Error("The room is closed");
      const self = deps.self() === undefined ? "" : normalizeLogin(deps.self() as string);
      const next = uniq(members).filter((l) => l !== self);
      if (next.length > MEMBERS_MAX) throw new Error("Too many members");
      const before = store.fixRoomMembers(team);
      const added = next.filter((l) => !before.includes(l));
      const removed = before.filter((l) => !next.includes(l));
      if (added.length === 0 && removed.length === 0) return;
      if (!qualifies(added, room.projectKey, room.conv)) throw new Error("members-changed");
      const text = marker({ kind: "members", team, members: next, added, removed });
      // This call announces its own removals: the revoke listener skips them meanwhile.
      for (const l of removed) quiet.add(`${team}\0${l}`);
      try {
        await rooms.setFixMembers(team, next);
      } finally {
        for (const l of removed) quiet.delete(`${team}\0${l}`);
      }
      const now = hostedRoom(team);
      if (now !== undefined) {
        const kept = parseList(now.members).filter((l) => !removed.includes(l));
        store.putFixRoom({ ...now, members: JSON.stringify(uniq([...kept, ...added])) });
      }
      deps.push?.({ conv: room.conv });
      for (const l of removed) {
        const mbox = store.contact(l)?.mbox;
        if (mbox !== undefined) deps.notifyFixDenied(mbox, team, "removed");
      }
      await post(room.conv, room.root, text);
    },

    viewFor(conv, root) {
      const r = store.fixRoomFor(conv, root);
      if (r === undefined) return undefined;
      const own = r.hosted ? "host" : "member";
      return {
        ...(r.hosted || r.projectKey !== "" ? {} : { noCheckout: true as const }),
        ...(needsUpdate.has(r.team) ? { needsUpdate: true as const } : {}),
        team: r.team,
        title: titleOf(r),
        host: r.hostLogin,
        hosted: r.hosted,
        state: r.state,
        confirmed: r.confirmed,
        total: r.total,
        members: r.hosted ? store.fixRoomMembers(r.team) : parseList(r.members),
        agents: store
          .fixSessions(r.team)
          .filter((s) => s.side === own)
          .map((s) => ({ sessionId: s.sessionId, label: s.memberName, state: s.state })),
      };
    },

    async reasons(team) {
      const room = hostedRoom(team);
      if (room === undefined) return [];
      try {
        return await rooms.fixTaskWaits(team, room.roomId);
      } catch {
        return [];
      }
    },

    onPrStatus(conv, root, status) {
      if (status !== "merged" && status !== "closed") return;
      const room = store.fixRoomFor(conv, root);
      if (room === undefined || !room.hosted || room.state !== "open") return;
      // Closed first: nobody joins while the server call is pending.
      store.putFixRoom({ ...room, state: "closed" });
      deps.push?.({ conv });
      void (async () => {
        // One last read first, so the stored counts and the last markers show the final board
        // (partyline still serves reads on the closed room).
        finalPumps.add(room.team);
        try {
          await pump(room.team);
        } catch (e) {
          log(`fix rooms: final pump: ${e instanceof Error ? e.message : "error"}`);
        }
        // A pass already running asked for one more: let it finish, then forget the room.
        while (pumping.has(room.team)) await new Promise((r) => setTimeout(r, 50));
        finalPumps.delete(room.team);
        try {
          await rooms.closeFixRoom(room.team, room.roomId);
        } catch (e) {
          log(`fix rooms: close: ${e instanceof Error ? e.message : "error"}`);
        }
        try {
          await post(conv, root, marker({ kind: "closed", team: room.team, reason: status }));
        } catch (e) {
          log(`fix rooms: closed marker: ${e instanceof Error ? e.message : "error"}`);
        }
      })();
    },

    async onRoleChanged(login, projectKey) {
      const key = normalizeLogin(login);
      for (const r of store.fixRooms()) {
        if (!r.hosted || r.projectKey !== projectKey || r.state !== "open") continue;
        const chosen = store.fixRoomMembers(r.team);
        if (!chosen.includes(key) && !parseList(r.members).includes(key)) continue;
        if (mayJoinProject(key, projectKey)) continue;
        await rooms.setFixMembers(
          r.team,
          chosen.filter((l) => l !== key),
        );
        await afterRemoved(r.team, [key]);
      }
    },

    async offer({ conv, root, host, marker: m }) {
      const self = deps.self();
      if (self === undefined) return;
      const me = normalizeLogin(self);
      const hostLogin = normalizeLogin(host);
      if (hostLogin === me || normalizeLogin(m.host) !== hostLogin) return;
      if (!m.members.map((l) => normalizeLogin(l)).includes(me)) return;
      if (store.fixRoom(m.team) !== undefined || store.fixRoomFor(conv, root) !== undefined) return;
      const pr = /^(.+)#(\d+)$/.exec(m.pr);
      if (pr === null) return;
      const repo = pr[1] as string;
      const projectKey = (await deps.projectKeyOf(repo)) ?? "";
      // The team name belongs to the PR: a marker carrying another PR's team is not an offer.
      // Without a local checkout the key is the one every GitHub PR gets from its remote.
      const teamKey = projectKey !== "" ? projectKey : `github.com/${repo.toLowerCase()}`;
      if (m.team !== fixTeamName(teamKey, { repo, number: Number(pr[2]) })) return;
      const thread = store.prThread(conv, root);
      const prAuthor = thread === undefined ? "" : (snapshotOf(thread.gh)?.author ?? "");
      // Everything above awaited: the same marker may have been offered twice.
      if (store.fixRoom(m.team) !== undefined || store.fixRoomFor(conv, root) !== undefined) return;
      store.putFixRoom({
        team: m.team,
        projectKey,
        conv,
        root,
        repo,
        number: Number(pr[2]),
        roomId: m.room,
        hostLogin,
        hosted: false,
        author: prAuthor === "" ? "" : normalizeLogin(prAuthor),
        state: "offered",
        members: JSON.stringify(uniq(m.members)),
        tasks: "[]",
        confirmed: 0,
        total: 0,
        lastSeq: 0,
        createdAt: deps.now(),
      });
      deps.push?.({ conv });
    },

    isTrusted(m) {
      return judge(m) !== undefined;
    },

    onMessage(m) {
      const none = { handled: false, quiet: false };
      // A well-formed marker we cannot judge (yet) is held quiet; it is re-judged later.
      const quietIfMarker = (): { handled: boolean; quiet: boolean } =>
        m.thread !== undefined && isRoomMarkerText(m.text) ? { handled: true, quiet: true } : none;
      try {
        const j = judge(m);
        if (j === undefined) {
          const k = parseRoomMarker(m.text);
          if (m.thread === undefined || k === undefined) return none;
          // A room we hold that rejects the sender is plain text; with no row it is just unjudgeable.
          const known =
            store.fixRoom(k.team) !== undefined || store.fixRoomFor(m.conv, m.thread) !== undefined;
          return known ? none : { handled: true, quiet: true };
        }
        return act(m, j);
      } catch (e) {
        log(`fix rooms: marker: ${e instanceof Error ? e.message : "error"}`);
        return quietIfMarker();
      }
    },

    canOpen(conv, root) {
      const pr = store.prThread(conv, root);
      const self = deps.self();
      if (pr === undefined || self === undefined) return false;
      return legitHost(conv, root, prRefKey(pr), normalizeLogin(self));
    },

    rejudge(conv) {
      try {
        for (const row of store.prThreads()) {
          if (conv !== undefined && row.conv !== conv) continue;
          if (row.mode === "stopped") continue;
          // A merged or closed PR has no live room to offer.
          const ghState = snapshotOf(row.gh)?.state;
          if (ghState === "MERGED" || ghState === "CLOSED") continue;
          if (row.status === "merged" || row.status === "closed") continue;
          const thread = store.chatThread(row.conv, row.root);
          const closedTeams = new Set<string>();
          for (const r of thread) {
            if (r.thread === undefined || r.deleted === true || !isRoomMarkerText(r.text)) continue;
            const c = parseRoomMarker(r.text);
            if (c?.kind === "closed") closedTeams.add(c.team);
          }
          for (const r of thread) {
            if (r.thread === undefined || r.deleted === true || !isRoomMarkerText(r.text)) continue;
            // As on the live path (openIn), an edited row is never a marker.
            if (r.editedAt !== undefined) continue;
            const k = parseRoomMarker(r.text);
            if (k?.kind !== "open" && k?.kind !== "members") continue;
            if (closedTeams.has(k.team)) continue;
            if (store.fixRoom(k.team) !== undefined || store.fixRoomFor(row.conv, row.root))
              continue;
            const m: RoomMarkerMessage = {
              conv: r.conv,
              id: r.id,
              sender: r.sender,
              at: r.at,
              text: r.text,
              thread: r.thread,
            };
            const j = judge(m);
            if (j === undefined || j.own) continue;
            // Late offers are created silently: an old marker never raises an alert.
            act(m, j, true);
          }
        }
      } catch (e) {
        log(`fix rooms: rejudge: ${e instanceof Error ? e.message : "error"}`);
      }
    },

    join({ team }) {
      const room = memberRoom(team);
      if (room === undefined || (room.state !== "offered" && room.state !== "joined")) {
        return Promise.resolve({ ok: false, reason: "closed" });
      }
      const waiting = pending.get(team);
      if (waiting !== undefined) return waiting.promise;
      const host = store.contact(room.hostLogin);
      const request = deps.requestFixJoin;
      if (host === undefined || host.state !== "active" || request === undefined) {
        return Promise.resolve({ ok: false, reason: "host-offline" });
      }
      let settle: (r: FixJoinOutcome) => void = () => undefined;
      let claim: () => void = () => undefined;
      const promise = new Promise<FixJoinOutcome>((resolve) => {
        const timer = setTimeout(() => {
          needsUpdate.add(team);
          deps.push?.({ conv: room.conv });
          settle({ ok: false, reason: "no-answer" });
        }, deps.joinWaitMs ?? JOIN_WAIT_MS);
        claim = () => {
          clearTimeout(timer);
          if (pending.get(team)?.promise === promise) pending.delete(team);
        };
        settle = (r) => {
          claim();
          resolve(r);
        };
      });
      pending.set(team, { promise, claim, settle });
      needsUpdate.delete(team);
      request(host.mbox, team).catch(() => settle({ ok: false, reason: "host-offline" }));
      return promise;
    },

    decline({ team }) {
      const room = memberRoom(team);
      if (room === undefined || room.state !== "offered") return;
      store.putFixRoom({ ...room, state: "declined" });
      // A join still waiting is over: a late answer finds nothing pending.
      pending.get(team)?.settle({ ok: false, reason: "closed" });
      deps.push?.({ conv: room.conv });
    },

    onFixReply(contact, msg) {
      const room = memberRoom(msg.team);
      // Only the room's own host may speak for it.
      if (room === undefined || normalizeLogin(contact.login) !== room.hostLogin) return;
      const waiting = pending.get(msg.team);
      if (msg.t === "fix-joined") {
        if (waiting === undefined) return;
        const me = deps.self();
        const [agent, user] = msg.members;
        if (
          me === undefined ||
          msg.members.length > 2 ||
          agent?.name !== memberName(normalizeLogin(me), "agent") ||
          (user !== undefined && user.name !== memberName(normalizeLogin(me), "user"))
        ) {
          return waiting.settle({ ok: false, reason: "not-member" });
        }
        // Claimed before anything awaits: a replay or the timer finds nothing pending.
        waiting.claim();
        needsUpdate.delete(msg.team);
        store.putFixRoomJoin({
          team: msg.team,
          hostLogin: room.hostLogin,
          agentToken: agent.token,
          userToken: user?.token ?? "",
          joinedAt: deps.now(),
        });
        store.putFixRoom({ ...room, state: "joined" });
        deps.push?.({ conv: room.conv });
        void (async () => {
          try {
            await deps.member?.ensureProxy(room.hostLogin);
            waiting.settle({ ok: true });
          } catch (e) {
            log(`fix rooms: proxy: ${e instanceof Error ? e.message : "error"}`);
            // Back to the offer: state and answer agree, and no token stays behind.
            store.deleteFixRoomJoin(msg.team);
            const now = memberRoom(msg.team);
            if (now !== undefined && now.state === "joined") {
              store.putFixRoom({ ...now, state: "offered" });
            }
            deps.push?.({ conv: room.conv });
            waiting.settle({ ok: false, reason: "host-offline" });
          }
        })();
        return;
      }
      needsUpdate.delete(msg.team);
      if (waiting !== undefined) {
        waiting.settle({
          ok: false,
          reason: msg.reason === "removed" ? "not-member" : msg.reason,
        });
      }
      // A notice about a room we hold (or were offered) takes our access away.
      if (room.state !== "joined" && room.state !== "offered") return;
      // A refused first join (not-member, no-role) is only that answer; the offer stays.
      if (room.state === "offered" && (msg.reason === "not-member" || msg.reason === "no-role")) {
        return;
      }
      revoke(room, msg.reason === "closed" ? "closed" : "denied").catch((e: unknown) => {
        log(`fix rooms: revoke: ${e instanceof Error ? e.message : "error"}`);
      });
    },

    async restore() {
      service.rejudge();
      for (const r of store.fixRooms()) {
        if (r.hosted || r.state !== "joined" || store.fixRoomJoin(r.team) === undefined) continue;
        const projectKey = (await deps.projectKeyOf(r.repo)) ?? "";
        if (projectKey !== r.projectKey) store.putFixRoom({ ...r, projectKey });
        try {
          await deps.member?.ensureProxy(r.hostLogin);
        } catch (e) {
          log(`fix rooms: restore: ${e instanceof Error ? e.message : "error"}`);
        }
      }
    },

    fixEndpoint,

    sessionBearer(hostLogin, bearer) {
      if (bearer === undefined) return undefined;
      let own: { team: string; as: "view" | "user" } | undefined;
      for (const [b, v] of internal) if (constantTimeEqual(b, bearer)) own = v;
      if (own === undefined) {
        // A real fix token sent straight to the proxy is never accepted.
        for (const r of store.fixRooms()) {
          const j = r.hosted ? undefined : store.fixRoomJoin(r.team);
          if (
            j !== undefined &&
            (constantTimeEqual(j.agentToken, bearer) || constantTimeEqual(j.userToken, bearer))
          ) {
            return { refuse: true };
          }
        }
        return deps.sessions?.sessionBearer?.(hostLogin, bearer);
      }
      const room = store.fixRoom(own.team);
      const join = store.fixRoomJoin(own.team);
      const token = own.as === "view" ? join?.agentToken : join?.userToken;
      if (
        room === undefined ||
        room.hosted ||
        room.state !== "joined" ||
        normalizeLogin(room.hostLogin) !== normalizeLogin(hostLogin) ||
        token === undefined ||
        token === ""
      ) {
        return { refuse: true };
      }
      return { token };
    },

    pump,

    close() {
      unsubscribe();
      unsubscribePosts?.();
      clearInterval(poller);
      for (const t of pumpTimers.values()) clearTimeout(t);
      pumpTimers.clear();
      for (const w of windows.values()) clearTimeout(w.timer);
      windows.clear();
      for (const w of [...pending.values()]) w.settle({ ok: false, reason: "host-offline" });
    },
  };
  return service;
}
