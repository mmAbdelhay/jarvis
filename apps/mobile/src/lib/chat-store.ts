// The phone's people-chat store (B1): conversations, messages and file offers, through the
// paired laptop over the bridge. The phone may list, read, send, mark read and answer file
// offers; creating a group and offering a file stay on the laptop
// (packages/desktop/src/remote-policy.ts).
//
// The phone imports no desktop code: the shapes below mirror
// packages/desktop/src/core/collab-chat.ts (ChatSummary, ChatMessageView) and collab-files.ts
// (TransferView) structurally, parsed field by field. Every message text, login, group title
// and file name is a contact's untrusted text: it is cleaned here, once, at the parse boundary,
// and rendered by <Text> only (never as markup or a link).

import { hideMarkerLines } from "./chat-markup";
import { type AppStateLike, clean } from "./collab-store";
import type { MessageKey } from "./i18n";
import type { RpcClient } from "./rpc-client";
import { parseTaskView, parseTaskViews, type TaskView } from "./task-share-model";

export type ChatSummary = {
  id: string;
  kind: "direct" | "group";
  members: string[];
  title?: string;
  /** Unread in total: the main chat plus replies in threads I am in. */
  unread: number;
  /** The part of `unread` that is thread replies (the conversation's own pill leaves it out). */
  threadUnread: number;
  last?: { from: string; at: number; text: string };
  unreachable: string[];
  /** Members' own reports of other members they can't reach (best effort). */
  cantReach: { from: string; to: string }[];
};

export type ChatMessage = {
  id: string;
  from: string;
  at: number;
  text: string;
  mine: boolean;
  delivered: string[];
  read: string[];
  /** The author deleted it (its text is then ""), or edited it. */
  deleted?: true;
  edited?: true;
  pinned?: true;
  /** A reply in a thread: the thread's first message. */
  thread?: string;
  /** A thread's first message: how many replies, the newest one's time, who replied. */
  /** A thread's first message: replies in it I have not read. */
  threadUnread?: number;
  replies?: number;
  lastReplyAt?: number;
  repliers?: string[];
  /** A first message that links or tracks a pull request. */
  pr?: PrInfo;
  /** A reply that is a PR marker (the chip it shows; `text` is its readable line). */
  prMarker?: PrManualState | "track";
  reactions: ChatReaction[];
  /** A file announcement ("📎 name [att:<sha256>]"): the file's name and hash, to find its
   *  transfer. `text` then reads "📎 name". */
  att?: { name: string; sha256: string };
  /** A thread's first message that is a shared task: its state (title, status, who, waiting). */
  task?: TaskView;
  /** A reply that is a shared-task marker (`text` is its readable line); quiet ones are the
   *  routine syncs. */
  taskLine?: { quiet: boolean };
  /** A reply that is a fix-room marker (`text` is its readable line); quiet ones are routine.
   *  `pushId` is the request a `push` line is about. */
  roomMarker?: { kind: string; quiet: boolean; pushId?: string };
};

/** One thread I am in (started, replied in, or mentioned in), for the Threads list. */
export type PrStatus =
  | "waiting-review"
  | "changes-requested"
  | "re-review"
  | "approved"
  | "merged"
  | "closed"
  | "draft";
export type PrTurn = "me" | "them" | "none";
export type PrManualState =
  | "changes-requested"
  | "approved"
  | "fixed"
  | "merged"
  | "closed"
  | "reopened";
export type PrEventInfo = { at: number; kind: string; by?: string; comments?: number };

/** A thread that links (or tracks) a pull request. The laptop derives everything: the phone has
 *  no `gh` and only shows it and posts markers. */
export type PrInfo = {
  repo: string;
  number: number;
  /** Always rebuilt from repo and number, never taken from the laptop's text. */
  url: string;
  mode: "none" | "offered" | "tracking" | "stopped";
  offeredBy?: string;
  title?: string;
  status?: PrStatus;
  turn?: PrTurn;
  round?: number;
  author?: string;
  github?: "ok" | "unavailable" | "unknown";
  checkedAt?: number;
  checks?: "passing" | "failing" | "running";
  events?: PrEventInfo[];
  /** This PR's fix room, as the laptop describes it (own side only for the waiting push). */
  fixRoom?: FixRoomInfo;
  /** False when the laptop's owner may not open this PR's room (not its author or first tracker). */
  canOpenFixRoom?: false;
  /** Done only by a manual mark, not by GitHub: "Reopen" can undo it. */
  canReopen?: true;
};

/** A push an agent asks the PR's author to approve: only what the card shows (no path, URL,
 *  command or token ever reaches the phone). */
export type PushRequest = {
  id: string;
  team: string;
  agent: string;
  branch: string;
  head: string;
  commits: number;
  tasks: number[];
  at: number;
};
export type FixRoomState = "offered" | "joined" | "declined" | "denied" | "open" | "closed";
export type FixRoomInfo = {
  team: string;
  state: FixRoomState;
  confirmed: number;
  total: number;
  hosted: boolean;
  pendingPush?: PushRequest;
};

export type ThreadSummary = {
  conv: string;
  root: string;
  from: string;
  at: number;
  text: string;
  mine: boolean;
  replies: number;
  unread: number;
  lastReplyAt: number;
  last?: { from: string; at: number; text: string };
  repliers: string[];
  pr?: PrInfo;
};

export type ChatReaction = { emoji: string; count: number; mine: boolean; by: string[] };

/** A message waiting to be sent later (kept on the laptop). */
export type ScheduledMessage = {
  sid: string;
  conv: string;
  text: string;
  thread?: string;
  sendAt?: number;
  whenOnline?: string;
  createdAt: number;
};

/** A contact's chosen status (read from the laptop's status feed when the phone may). */
export type ContactStatusInfo = { status: string; emoji?: string; text?: string; until?: number };

export type GifPick = {
  id: string;
  title: string;
  url: string;
  width: number;
  height: number;
  preview: string;
};
export type GifSearch =
  | { ok: true; results: GifPick[] }
  | { ok: false; reason: "no-key" | "invalid-key" | "failed" };

export type TransferState = "offered" | "accepted" | "streaming" | "done" | "declined" | "failed";

export type Transfer = {
  xfer: string;
  peer: string;
  direction: "in" | "out";
  name: string;
  size: number;
  state: TransferState;
  received: number;
  path?: string;
  error?: string;
  sha256?: string;
  createdAt?: number;
};

export type ChatState = {
  phase: "idle" | "loading" | "ready";
  self?: string;
  conversations: ChatSummary[];
  /** Threads I am in, newest activity first (the Threads list; empty on older laptops). */
  threads: ThreadSummary[];
  /** The shared tasks I am in, for the Threads list's Tasks chip (empty on older laptops). */
  tasks: TaskView[];
  /** The open conversation, or a 1:1 draft to someone with none yet (`to`). */
  open?: { conv: string } | { to: string };
  messages: ChatMessage[];
  transfers: Transfer[];
  sending: boolean;
  /** xfer ids whose Accept/Decline is in flight. */
  busy: string[];
  error?: MessageKey;
  /** Who is typing in the open conversation's main chat (cleared a few seconds after the last frame). */
  typing: string[];
  /** Who is typing a reply, by thread root id (frames from older laptops carry none: main chat). */
  threadTyping: Record<string, string[]>;
  /** Contacts' chosen statuses by lower-case login (empty when the phone may not read them). */
  statuses: Record<string, ContactStatusInfo>;
  scheduled: ScheduledMessage[];
};

export type ChatStore = {
  get(): ChatState;
  subscribe(fn: (state: ChatState) => void): () => void;
  open(): void;
  close(): void;
  refresh(): void;
  /** Opens a conversation; `thread` also pulls in that thread's root and replies when they are older than the loaded window. */
  select(conv: string, thread?: string): void;
  /** Opens the 1:1 with `login`, or a draft to them when there is none yet. */
  startDirect(login: string): void;
  back(): void;
  /** Reloads the Threads list. */
  loadThreads(): Promise<void>;
  /** Marks one thread read (opening its screen does this). */
  markThreadRead(conv: string, root: string): Promise<void>;
  send(text: string, opts?: { thread?: string }): Promise<boolean>;
  react(id: string, emoji: string, on: boolean): Promise<boolean>;
  edit(id: string, text: string): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  pin(id: string, on: boolean): Promise<boolean>;
  /** Tracks (or stops tracking) a PR thread; the laptop announces it to the thread's members. */
  prTrack(root: string, on: boolean): Promise<boolean>;
  /** Posts a PR thread's manual state as a marker reply (the phone never calls GitHub). */
  prSetState(root: string, state: PrManualState): Promise<boolean>;
  /** Tells the others we are typing (the laptop throttles it). */
  typing(thread?: string): void;
  /** Send later: at `sendAt`, or when the contact is next online (`whenOnline`, a 1:1). */
  schedule(input: {
    text: string;
    sendAt?: number;
    whenOnline?: boolean;
    thread?: string;
  }): Promise<boolean>;
  loadScheduled(): Promise<void>;
  cancelScheduled(sid: string): Promise<boolean>;
  gifStatus(): Promise<boolean>;
  gifSearch(query: string, offset?: number): Promise<GifSearch>;
  /** Offers a file staged on the laptop (remote:uploadFile) to the open conversation. */
  offerUpload(uploadId: string, voice?: boolean, thread?: string): Promise<boolean>;
  /** A clip's or image's bytes, base64, read in ranges; undefined when it cannot be shown. */
  media(xfer: string): Promise<{ mime: string; data: string } | undefined>;
  accept(xfer: string): Promise<void>;
  decline(xfer: string): Promise<void>;
  /** A message mentioning @agent-login-agent: sent, and also a Request to that member's agent
   *  on `project` (chat:sendToAgent). The reason when it went nowhere. */
  sendToAgent(
    text: string,
    agent: string,
    project: string,
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** The contact is offline: leaves them a missed call (chat:offlineCall), as the laptop does. */
  offlineCall(to: string, kind: "audio" | "video"): Promise<boolean>;
};

export const MAX_TEXT_BYTES = 16 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
// Copied from @jarvis/wire (GITHUB_LOGIN_PATTERN), as collab-store does.
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const DROP_PATTERN = /[\u{061C}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them.
const CONTROL_PATTERN = /[\x00-\x08\x0B-\x1F\x7F-\x9F]/g;
const LIST_MAX = 500;
const MESSAGES_MAX = 1000;
const TRANSFER_STATES = new Set<string>([
  "offered",
  "accepted",
  "streaming",
  "done",
  "declined",
  "failed",
]);

const ATT_RE = /^📎 (.{1,200}) \[att:([0-9a-f]{64})\]$/u;

function parseReactions(v: unknown): ChatReaction[] {
  if (!Array.isArray(v)) return [];
  const out: ChatReaction[] = [];
  for (const r of v.slice(0, 40)) {
    if (!isRecord(r) || typeof r.emoji !== "string" || r.emoji === "" || !isCount(r.count))
      continue;
    out.push({
      emoji: [...clean(r.emoji, 16)].join(""),
      count: r.count,
      mine: r.mine === true,
      by: Array.isArray(r.by) ? r.by.filter(isLogin).slice(0, 50) : [],
    });
  }
  return out;
}

/** Message text: bidi/invisible marks and control characters dropped, newlines and tabs kept. */
export function cleanText(raw: string, max = MAX_TEXT_BYTES): string {
  const cleaned = raw.replace(DROP_PATTERN, "").replace(CONTROL_PATTERN, "");
  return [...cleaned].slice(0, max).join("");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const isLogin = (v: unknown): v is string => typeof v === "string" && GITHUB_LOGIN_PATTERN.test(v);
const isId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);
const isCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const logins = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.length <= 4 && v.every(isLogin) ? [...v] : undefined;

export function parseConversations(v: unknown): ChatSummary[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ChatSummary[] = [];
  for (const c of v.slice(0, LIST_MAX)) {
    if (!isRecord(c) || !isId(c.id) || (c.kind !== "direct" && c.kind !== "group"))
      return undefined;
    const members = logins(c.members);
    const unreachable = logins(c.unreachable) ?? [];
    const cantReach = Array.isArray(c.cantReach)
      ? c.cantReach
          .slice(0, 16)
          .filter(
            (r): r is { from: string; to: string } =>
              isRecord(r) && isLogin(r.from) && isLogin(r.to),
          )
          .map((r) => ({ from: r.from, to: r.to }))
      : [];
    if (members === undefined || !isCount(c.unread)) return undefined;
    const title = typeof c.title === "string" ? clean(c.title, 80) : "";
    const last = c.last;
    out.push({
      id: c.id,
      kind: c.kind,
      members,
      ...(title === "" ? {} : { title }),
      unread: c.unread,
      threadUnread: isCount(c.threadUnread) ? Math.min(c.threadUnread, c.unread) : 0,
      ...(isRecord(last) && isLogin(last.from) && isCount(last.at) && typeof last.text === "string"
        ? { last: { from: last.from, at: last.at, text: clean(hideMarkerLines(last.text), 120) } }
        : {}),
      unreachable,
      cantReach,
    });
  }
  return out;
}

const PR_REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const PR_STATUSES = new Set<string>([
  "waiting-review",
  "changes-requested",
  "re-review",
  "approved",
  "merged",
  "closed",
  "draft",
]);
const PR_STATES = new Set<string>([
  "changes-requested",
  "approved",
  "fixed",
  "merged",
  "closed",
  "reopened",
]);
const PR_EVENTS = new Set<string>([
  "asked",
  "changes-requested",
  "approved",
  "fixed",
  "pushed",
  "merged",
  "closed",
  "reopened",
]);

const ROOM_KINDS = new Set<string>([
  "open",
  "members",
  "filed",
  "task",
  "push",
  "push-held",
  "pushed",
  "human",
  "done",
  "closed",
]);
const FIX_TEAM_RE = /^j-[0-9a-f]{12}$/;
const PUSH_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const FIX_STATES = new Set<string>(["offered", "joined", "declined", "denied", "open", "closed"]);
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,200}$/;

/** One waiting push request, field by field; undefined when any field is out of range. */
export function parsePushRequest(v: unknown, team?: string): PushRequest | undefined {
  if (!isRecord(v)) return undefined;
  const t = team ?? v.team;
  if (typeof t !== "string" || !FIX_TEAM_RE.test(t)) return undefined;
  if (typeof v.id !== "string" || !PUSH_ID_RE.test(v.id)) return undefined;
  if (typeof v.agent !== "string" || !NAME_RE.test(v.agent)) return undefined;
  if (typeof v.branch !== "string" || !BRANCH_RE.test(v.branch)) return undefined;
  if (typeof v.head !== "string" || !/^[0-9a-f]{7,40}$/.test(v.head)) return undefined;
  if (!isCount(v.commits) || v.commits > 100_000) return undefined;
  const tasks = Array.isArray(v.tasks) ? v.tasks : undefined;
  if (tasks === undefined || tasks.length > 100) return undefined;
  if (!tasks.every((n) => Number.isSafeInteger(n) && (n as number) >= 1)) return undefined;
  return {
    id: v.id,
    team: t,
    agent: v.agent,
    branch: v.branch,
    head: v.head,
    commits: v.commits,
    tasks: tasks as number[],
    at: isCount(v.at) ? v.at : 0,
  };
}

export function parseFixRoom(v: unknown): FixRoomInfo | undefined {
  if (!isRecord(v) || typeof v.team !== "string" || !FIX_TEAM_RE.test(v.team)) return undefined;
  if (typeof v.state !== "string" || !FIX_STATES.has(v.state)) return undefined;
  if (!isCount(v.confirmed) || !isCount(v.total) || v.confirmed > v.total || v.total > 100) {
    return undefined;
  }
  const pending = v.pendingPush === undefined ? undefined : parsePushRequest(v.pendingPush, v.team);
  return {
    team: v.team,
    state: v.state as FixRoomState,
    confirmed: v.confirmed,
    total: v.total,
    hosted: v.hosted === true,
    ...(pending === undefined ? {} : { pendingPush: pending }),
  };
}

/** The PR view a laptop sends; undefined when it is not one (an older laptop sends none). */
export function parsePr(v: unknown): PrInfo | undefined {
  if (
    !isRecord(v) ||
    typeof v.repo !== "string" ||
    !PR_REPO_RE.test(v.repo) ||
    v.repo.startsWith("-") ||
    typeof v.number !== "number" ||
    !Number.isSafeInteger(v.number) ||
    v.number < 1 ||
    (v.mode !== "none" && v.mode !== "offered" && v.mode !== "tracking" && v.mode !== "stopped")
  )
    return undefined;
  const events = Array.isArray(v.events)
    ? v.events.slice(-40).flatMap((e): PrEventInfo[] =>
        isRecord(e) && isCount(e.at) && typeof e.kind === "string" && PR_EVENTS.has(e.kind)
          ? [
              {
                at: e.at,
                kind: e.kind,
                ...(isLogin(e.by) ? { by: e.by } : {}),
                ...(isCount(e.comments) ? { comments: e.comments } : {}),
              },
            ]
          : [],
      )
    : undefined;
  return {
    repo: v.repo,
    number: v.number,
    url: `https://github.com/${v.repo}/pull/${v.number}`,
    mode: v.mode,
    ...(isLogin(v.offeredBy) ? { offeredBy: v.offeredBy } : {}),
    ...(typeof v.title === "string" && v.title !== "" ? { title: clean(v.title, 200) } : {}),
    ...(typeof v.status === "string" && PR_STATUSES.has(v.status)
      ? { status: v.status as PrStatus }
      : {}),
    ...(v.turn === "me" || v.turn === "them" || v.turn === "none" ? { turn: v.turn } : {}),
    ...(isCount(v.round) && v.round >= 1 ? { round: v.round } : {}),
    ...(isLogin(v.author) ? { author: v.author } : {}),
    ...(v.github === "ok" || v.github === "unavailable" || v.github === "unknown"
      ? { github: v.github }
      : {}),
    ...(isCount(v.checkedAt) ? { checkedAt: v.checkedAt } : {}),
    ...(v.checks === "passing" || v.checks === "failing" || v.checks === "running"
      ? { checks: v.checks }
      : {}),
    ...(events === undefined ? {} : { events }),
    ...(v.canOpenFixRoom === false ? { canOpenFixRoom: false as const } : {}),
    ...(v.canReopen === true ? { canReopen: true as const } : {}),
    ...(parseFixRoom(v.fixRoom) === undefined
      ? {}
      : { fixRoom: parseFixRoom(v.fixRoom) as FixRoomInfo }),
  };
}

export function parseThreads(v: unknown): ThreadSummary[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ThreadSummary[] = [];
  for (const x of v.slice(0, LIST_MAX)) {
    if (
      !isRecord(x) ||
      !isId(x.conv) ||
      !isId(x.root) ||
      !isLogin(x.from) ||
      !isCount(x.at) ||
      typeof x.text !== "string" ||
      !isCount(x.replies) ||
      !isCount(x.unread) ||
      !isCount(x.lastReplyAt)
    )
      return undefined;
    const last = x.last;
    out.push({
      conv: x.conv,
      root: x.root,
      from: x.from,
      at: x.at,
      text: clean(hideMarkerLines(x.text), 120),
      mine: x.mine === true,
      replies: x.replies,
      unread: x.unread,
      lastReplyAt: x.lastReplyAt,
      ...(isRecord(last) && isLogin(last.from) && isCount(last.at) && typeof last.text === "string"
        ? { last: { from: last.from, at: last.at, text: clean(hideMarkerLines(last.text), 120) } }
        : {}),
      repliers: Array.isArray(x.repliers) ? x.repliers.filter(isLogin).slice(0, 8) : [],
      ...(parsePr(x.pr) === undefined ? {} : { pr: parsePr(x.pr) as PrInfo }),
    });
  }
  return out;
}

export function parseMessages(v: unknown): ChatMessage[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ChatMessage[] = [];
  for (const m of v.slice(-MESSAGES_MAX)) {
    if (
      !isRecord(m) ||
      !isId(m.id) ||
      !isLogin(m.from) ||
      !isCount(m.at) ||
      typeof m.text !== "string" ||
      typeof m.mine !== "boolean"
    )
      return undefined;
    const full = cleanText(m.text);
    const att = ATT_RE.exec(full.trim());
    out.push({
      id: m.id,
      from: m.from,
      at: m.at,
      // A file announcement ("📎 name [att:<sha256>]") reads as "📎 name"; the hash is kept apart.
      text: att === null ? full : `📎 ${att[1] as string}`,
      mine: m.mine,
      delivered: Array.isArray(m.delivered) ? m.delivered.filter(isLogin) : [],
      read: Array.isArray(m.read) ? m.read.filter(isLogin) : [],
      reactions: parseReactions(m.reactions),
      ...(m.deleted === true ? { deleted: true as const } : {}),
      ...(m.edited === true && m.deleted !== true ? { edited: true as const } : {}),
      ...(m.pinned === true && m.deleted !== true ? { pinned: true as const } : {}),
      ...(isId(m.thread) ? { thread: m.thread } : {}),
      ...(isCount(m.replies) && m.replies > 0 ? { replies: m.replies } : {}),
      ...(isCount(m.threadUnread) && m.threadUnread > 0 ? { threadUnread: m.threadUnread } : {}),
      ...(isCount(m.lastReplyAt) ? { lastReplyAt: m.lastReplyAt } : {}),
      ...(Array.isArray(m.repliers) ? { repliers: m.repliers.filter(isLogin).slice(0, 8) } : {}),
      ...(parsePr(m.pr) === undefined || m.deleted === true ? {} : { pr: parsePr(m.pr) as PrInfo }),
      ...(isRecord(m.prMarker) &&
      (m.prMarker.kind === "track" ||
        (typeof m.prMarker.kind === "string" && PR_STATES.has(m.prMarker.kind)))
        ? { prMarker: m.prMarker.kind as PrManualState | "track" }
        : {}),
      ...(m.deleted === true || parseTaskView(m.task) === undefined
        ? {}
        : { task: parseTaskView(m.task) as TaskView }),
      ...(isRecord(m.taskLine) && m.deleted !== true
        ? { taskLine: { quiet: m.taskLine.quiet === true } }
        : {}),
      ...(isRecord(m.roomMarker) &&
      m.deleted !== true &&
      typeof m.roomMarker.kind === "string" &&
      ROOM_KINDS.has(m.roomMarker.kind)
        ? {
            roomMarker: {
              kind: m.roomMarker.kind,
              quiet: m.roomMarker.quiet === true,
              ...(typeof m.roomMarker.pushId === "string" && PUSH_ID_RE.test(m.roomMarker.pushId)
                ? { pushId: m.roomMarker.pushId }
                : {}),
            },
          }
        : {}),
      ...(att !== null && m.deleted !== true
        ? { att: { name: clean(att[1] as string, 200), sha256: att[2] as string } }
        : {}),
    });
  }
  return out;
}

export function parseTransfers(v: unknown): Transfer[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: Transfer[] = [];
  for (const t of v.slice(0, LIST_MAX)) {
    if (
      !isRecord(t) ||
      !isId(t.xfer) ||
      !isLogin(t.peer) ||
      (t.direction !== "in" && t.direction !== "out") ||
      typeof t.name !== "string" ||
      !isCount(t.size) ||
      typeof t.state !== "string" ||
      !TRANSFER_STATES.has(t.state) ||
      !isCount(t.received)
    )
      return undefined;
    out.push({
      xfer: t.xfer,
      peer: t.peer,
      direction: t.direction,
      name: clean(t.name, 200) || "file",
      size: t.size,
      state: t.state as TransferState,
      received: t.received,
      ...(typeof t.path === "string" ? { path: clean(t.path, 1024) } : {}),
      ...(typeof t.error === "string" ? { error: clean(t.error, 200) } : {}),
      ...(typeof t.sha256 === "string" && /^[0-9a-f]{64}$/.test(t.sha256)
        ? { sha256: t.sha256 }
        : {}),
      ...(isCount(t.createdAt) ? { createdAt: t.createdAt } : {}),
    });
  }
  return out;
}

/** The name of a conversation: its title, else the other members' logins. */
export function conversationName(c: ChatSummary, self: string | undefined): string {
  if (c.title !== undefined) return c.title;
  const others = c.members.filter((m) => m.toLowerCase() !== self?.toLowerCase());
  return others.map((m) => `@${m}`).join(", ");
}

/** "sent" | "delivered" | "read" for our own message, against everyone else in it. */
export function receiptOf(m: ChatMessage, memberCount: number): "sent" | "delivered" | "read" {
  const others = Math.max(1, memberCount - 1);
  if (m.read.length >= others) return "read";
  if (m.delivered.length >= others) return "delivered";
  return "sent";
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const TYPING_SHOW_MS = 5_000;
const MEDIA_RANGE = 384 * 1024;
const MEDIA_PARTS_MAX = 40;

/** Base64 pieces joined into one string: every range but the last is a whole number of 3-byte
 *  groups (MEDIA_RANGE is a multiple of 3), so only the last carries padding. */
export const joinBase64 = (parts: readonly string[]): string => parts.join("");

export function parseGifSearch(v: Record<string, unknown>): GifSearch {
  if (v.ok === true && Array.isArray(v.results)) {
    const results: GifPick[] = [];
    for (const r of v.results.slice(0, 60)) {
      if (!isRecord(r) || typeof r.id !== "string" || typeof r.url !== "string") continue;
      if (typeof r.preview !== "string" || !isCount(r.width) || !isCount(r.height)) continue;
      if (!/^https:\/\/media[0-9]?\.giphy\.com\//.test(r.url) || r.width < 1 || r.height < 1)
        continue;
      if (!/^https:\/\/media[0-9]?\.giphy\.com\//.test(r.preview)) continue;
      results.push({
        id: clean(r.id, 64),
        title: typeof r.title === "string" ? clean(r.title, 100) : "",
        url: r.url,
        width: r.width,
        height: r.height,
        preview: r.preview,
      });
    }
    return { ok: true, results };
  }
  const reason = v.reason === "no-key" || v.reason === "invalid-key" ? v.reason : "failed";
  return { ok: false, reason };
}

export function createChatStore(deps: { client: RpcClient; appState?: AppStateLike }): ChatStore {
  const listeners = new Set<(state: ChatState) => void>();
  let state: ChatState = {
    phase: "idle",
    conversations: [],
    messages: [],
    transfers: [],
    sending: false,
    busy: [],
    typing: [],
    threadTyping: {},
    threads: [],
    tasks: [],
    statuses: {},
    scheduled: [],
  };
  let visible = false;
  let attached = false;
  let generation = 0;
  let unsubscribePush: (() => void) | undefined;
  let unsubscribeTyping: (() => void) | undefined;
  const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let unsubscribeState: (() => void) | undefined;
  let appStateSub: { remove(): void } | undefined;

  function setState(patch: Partial<ChatState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener(state);
  }
  const openConv = (): string | undefined =>
    state.open !== undefined && "conv" in state.open ? state.open.conv : undefined;

  const call = (channel: string, args: unknown[] = []) =>
    deps.client.call(channel, args, { whenNotOpen: "reject" });

  /** "@x is typing": shown for TYPING_SHOW_MS after the last frame. */
  function applyTyping(payload: unknown): void {
    if (!attached || !isRecord(payload) || !isLogin(payload.from) || payload.conv !== openConv()) {
      return;
    }
    const from = payload.from;
    if (from.toLowerCase() === state.self?.toLowerCase()) return;
    const thread =
      typeof payload.thread === "string" && payload.thread !== "" ? payload.thread : undefined;
    const login = from.toLowerCase();
    const key = `${thread ?? ""}\n${login}`;
    const current = (): string[] =>
      thread === undefined ? state.typing : (state.threadTyping[thread] ?? []);
    const put = (list: string[]): void => {
      if (thread === undefined) {
        setState({ typing: list });
        return;
      }
      const next = { ...state.threadTyping };
      if (list.length === 0) delete next[thread];
      else next[thread] = list;
      setState({ threadTyping: next });
    };
    clearTimeout(typingTimers.get(key));
    typingTimers.set(
      key,
      setTimeout(() => {
        typingTimers.delete(key);
        put(current().filter((l) => l.toLowerCase() !== login));
      }, TYPING_SHOW_MS),
    );
    if (!current().some((l) => l.toLowerCase() === login)) put([...current(), from]);
  }

  /** Contacts' chosen statuses: best effort, only where the paired laptop lets this phone read. */
  async function loadStatuses(gen = generation): Promise<void> {
    const result = await call("status:get");
    if (!attached || gen !== generation || !result.ok || !isRecord(result.value)) return;
    const contacts = result.value.contacts;
    if (!isRecord(contacts)) return;
    const statuses: Record<string, ContactStatusInfo> = {};
    for (const [login, v] of Object.entries(contacts).slice(0, LIST_MAX)) {
      if (!isLogin(login) || !isRecord(v) || typeof v.status !== "string") continue;
      const message = isRecord(v.message) ? v.message : undefined;
      const text = typeof message?.text === "string" ? clean(message.text, 100) : "";
      const emoji = typeof message?.emoji === "string" ? clean(message.emoji, 16) : "";
      statuses[login.toLowerCase()] = {
        status: clean(v.status, 24),
        ...(text === "" ? {} : { text }),
        ...(emoji === "" ? {} : { emoji }),
        ...(isCount(v.until) ? { until: v.until } : {}),
      };
    }
    setState({ statuses });
  }

  /** One action on the open conversation's message; reloads on success. */
  async function act(channel: string, args: Record<string, unknown>): Promise<boolean> {
    const conv = openConv();
    if (conv === undefined) return false;
    const result = await call(channel, [{ conv, ...args }]);
    if (!result.ok) {
      setState({ error: "chat.err.action" });
      return false;
    }
    if (attached) void loadOpen();
    return true;
  }

  async function loadList(gen = generation): Promise<void> {
    if (state.self === undefined) {
      const status = await call("collab:status");
      if (!attached || gen !== generation) return;
      if (status.ok && isRecord(status.value) && isLogin(status.value.login)) {
        setState({ self: status.value.login });
      }
    }
    const result = await call("chat:list");
    if (!attached || gen !== generation) return;
    const conversations = result.ok ? parseConversations(result.value) : undefined;
    if (conversations === undefined) setState({ error: "chat.err.list", phase: "ready" });
    else setState({ conversations, phase: "ready" });
    // The Threads list is fetched only once something asked for it (the segment, a thread).
    if (wantThreads) void loadThreads(gen);
  }

  let wantThreads = false;

  async function loadThreads(gen = generation): Promise<void> {
    const result = await call("chat:threads");
    if (!attached || gen !== generation) return;
    // An older laptop has no such channel: the list stays empty.
    const threads = result.ok ? parseThreads(result.value) : undefined;
    if (threads !== undefined) setState({ threads });
    // The shared tasks ride along; without them the Tasks chip simply stays away.
    const taskResult = await call("chat:taskThreads", [{ limit: 200 }]);
    if (!attached || gen !== generation) return;
    const tasks = taskResult.ok ? parseTaskViews(taskResult.value) : undefined;
    if (tasks !== undefined) setState({ tasks });
  }

  async function markThreadRead(conv: string, root: string): Promise<void> {
    const t = state.threads.find((x) => x.conv === conv && x.root === root);
    const read = await call("chat:markThreadRead", [{ conv, root }]);
    if (!read.ok || !attached) return;
    // What this thread had unread when the mark went out (the list may have moved meanwhile).
    const gone = t?.unread ?? 0;
    setState({
      threads: state.threads.map((x) =>
        x.conv === conv && x.root === root ? { ...x, unread: 0 } : x,
      ),
      messages: state.messages.map((m) =>
        m.id === root && m.threadUnread !== undefined ? { ...m, threadUnread: 0 } : m,
      ),
      conversations: state.conversations.map((c) =>
        c.id === conv
          ? {
              ...c,
              unread: Math.max(0, c.unread - gone),
              threadUnread: Math.max(0, c.threadUnread - gone),
            }
          : c,
      ),
    });
  }

  let wantThread: string | undefined;

  async function loadOpen(gen = generation): Promise<void> {
    const conv = openConv();
    if (conv === undefined) return;
    const [m, t] = await Promise.all([
      call("chat:messages", [wantThread === undefined ? { conv } : { conv, thread: wantThread }]),
      call("files:list", [{ conv }]),
    ]);
    if (!attached || gen !== generation || openConv() !== conv) return;
    const messages = m.ok ? parseMessages(m.value) : undefined;
    const transfers = t.ok ? parseTransfers(t.value) : undefined;
    if (messages === undefined || transfers === undefined) {
      setState({ error: "chat.err.messages" });
      return;
    }
    setState({ messages, transfers });
    // Opening the conversation reads its main chat only; thread replies stay unread until
    // that thread is opened. `unread` keeps the thread part.
    const open = state.conversations.find((c) => c.id === conv);
    if (open !== undefined && open.unread - open.threadUnread > 0) {
      const read = await call("chat:markRead", [{ conv, scope: "main" }]);
      if (read.ok && attached && gen === generation) {
        setState({
          conversations: state.conversations.map((c) =>
            c.id === conv ? { ...c, unread: c.threadUnread } : c,
          ),
        });
      }
    }
  }

  function applyUpdate(payload: unknown): void {
    if (!attached || !isRecord(payload)) return;
    const gen = generation;
    void loadList(gen).then(() => {
      if (payload.conv !== undefined && payload.conv === openConv()) void loadOpen(gen);
    });
  }

  function attach(): void {
    if (!visible || attached) return;
    attached = true;
    generation += 1;
    unsubscribePush = deps.client.onPush("chat:update", (payload) => applyUpdate(payload));
    deps.client.subscribe("chat:update");
    unsubscribeTyping = deps.client.onPush("chat:typingUpdate", (payload) => applyTyping(payload));
    deps.client.subscribe("chat:typingUpdate");
    unsubscribeState = deps.client.onState((s) => {
      if (s === "open") reload();
    });
    reload();
  }

  function detach(): void {
    if (!attached) return;
    attached = false;
    generation += 1;
    deps.client.unsubscribe("chat:update");
    deps.client.unsubscribe("chat:typingUpdate");
    unsubscribeTyping?.();
    unsubscribeTyping = undefined;
    for (const timer of typingTimers.values()) clearTimeout(timer);
    typingTimers.clear();
    unsubscribePush?.();
    unsubscribeState?.();
    unsubscribePush = undefined;
    unsubscribeState = undefined;
  }

  function reload(): void {
    const gen = generation;
    setState({ error: undefined });
    void loadList(gen).then(() => loadOpen(gen));
    void loadStatuses(gen);
  }

  function select(conv: string, thread?: string): void {
    if (!isId(conv)) return;
    wantThread = thread !== undefined && isId(thread) ? thread : undefined;
    setState({ open: { conv }, messages: [], transfers: [], error: undefined });
    if (attached) void loadOpen();
  }

  async function answer(channel: "files:accept" | "files:decline", xfer: string): Promise<void> {
    if (state.busy.includes(xfer)) return;
    setState({ busy: [...state.busy, xfer], error: undefined });
    const result = await call(channel, [{ xfer }]);
    setState({
      busy: state.busy.filter((b) => b !== xfer),
      ...(result.ok ? {} : { error: "chat.err.file" as const }),
    });
    if (attached) void loadOpen();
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
      // A backgrounded app (or hidden web tab) stops listening and resumes on return.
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
      setState({
        phase: "idle",
        busy: [],
        sending: false,
        typing: [],
        threadTyping: {},
        threads: [],
        tasks: [],
      });
    },
    refresh() {
      if (attached) reload();
    },
    select,
    loadThreads: () => {
      wantThreads = true;
      return loadThreads();
    },
    markThreadRead,
    startDirect(raw) {
      const login = raw.trim().replace(/^@/, "");
      if (!isLogin(login)) {
        setState({ error: "chat.err.login" });
        return;
      }
      const existing = state.conversations.find(
        (c) =>
          c.kind === "direct" && c.members.some((m) => m.toLowerCase() === login.toLowerCase()),
      );
      if (existing !== undefined) {
        select(existing.id);
        return;
      }
      setState({ open: { to: login }, messages: [], transfers: [], error: undefined });
    },
    back() {
      setState({ open: undefined, messages: [], transfers: [], error: undefined });
    },
    async send(text, opts) {
      const target = state.open;
      if (target === undefined || state.sending || text.trim() === "") return false;
      if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
        setState({ error: "chat.err.tooLong" });
        return false;
      }
      setState({ sending: true, error: undefined });
      const result = await call("chat:send", [
        { ...target, text, ...(opts?.thread === undefined ? {} : { thread: opts.thread }) },
      ]);
      const sent =
        result.ok && isRecord(result.value) && isId(result.value.conv)
          ? result.value.conv
          : undefined;
      setState({
        sending: false,
        ...(sent === undefined ? { error: "chat.err.send" as const } : { open: { conv: sent } }),
      });
      if (sent !== undefined && attached) {
        const gen = generation;
        void loadList(gen).then(() => loadOpen(gen));
      }
      return sent !== undefined;
    },
    react: (id, emoji, on) => act("chat:react", { id, emoji, on }),
    edit: (id, text) => act("chat:edit", { id, text }),
    remove: (id) => act("chat:delete", { id }),
    pin: (id, on) => act("chat:pin", { id, on }),
    prTrack: (root, on) => act("chat:prTrack", { root, on }),
    prSetState: (root, state) => act("chat:prSetState", { root, state }),
    typing(thread) {
      const conv = openConv();
      if (conv !== undefined) {
        void call("chat:typing", [thread === undefined ? { conv } : { conv, thread }]);
      }
    },
    async schedule(input) {
      const target = state.open;
      if (target === undefined || input.text.trim() === "") return false;
      const result = await call("chat:schedule", [
        {
          ...target,
          text: input.text,
          ...(input.sendAt === undefined ? {} : { sendAt: input.sendAt }),
          ...(input.whenOnline === true ? { whenOnline: true } : {}),
          ...(input.thread === undefined ? {} : { thread: input.thread }),
        },
      ]);
      if (!result.ok) {
        setState({ error: "chat.err.send" });
        return false;
      }
      const conv =
        isRecord(result.value) && isId(result.value.conv) ? result.value.conv : undefined;
      if (conv !== undefined && openConv() === undefined) setState({ open: { conv } });
      await this.loadScheduled();
      return true;
    },
    async loadScheduled() {
      const conv = openConv();
      if (conv === undefined) return;
      const result = await call("chat:scheduled", [{ conv }]);
      if (!result.ok || !Array.isArray(result.value)) return;
      const scheduled: ScheduledMessage[] = [];
      for (const v of result.value.slice(0, 200)) {
        if (!isRecord(v) || typeof v.sid !== "string" || !isCount(v.createdAt)) continue;
        if (typeof v.text !== "string" || !isId(v.conv)) continue;
        scheduled.push({
          sid: clean(v.sid, 64),
          conv: v.conv,
          text: cleanText(v.text, 400),
          createdAt: v.createdAt,
          ...(isCount(v.sendAt) ? { sendAt: v.sendAt } : {}),
          ...(typeof v.whenOnline === "string" ? { whenOnline: v.whenOnline } : {}),
          ...(isId(v.thread) ? { thread: v.thread } : {}),
        });
      }
      setState({ scheduled });
    },
    async cancelScheduled(sid) {
      const result = await call("chat:cancelScheduled", [{ sid }]);
      if (result.ok) await this.loadScheduled();
      return result.ok;
    },
    async gifStatus() {
      const result = await call("chat:gifStatus");
      return result.ok && isRecord(result.value) && result.value.configured === true;
    },
    async gifSearch(query, offset) {
      const result = await call("chat:gifSearch", [
        { query, ...(offset === undefined ? {} : { offset }) },
      ]);
      if (!result.ok || !isRecord(result.value)) return { ok: false, reason: "failed" };
      return parseGifSearch(result.value);
    },
    async offerUpload(uploadId, voice, thread) {
      const conv = openConv();
      if (conv === undefined) return false;
      const result = await call("files:offerUpload", [
        {
          conv,
          uploadId,
          ...(voice === true ? { voice: true } : {}),
          ...(thread === undefined ? {} : { thread }),
        },
      ]);
      if (!result.ok) {
        setState({ error: "chat.err.send" });
        return false;
      }
      if (attached) void loadOpen();
      return true;
    },
    async media(xfer) {
      const parts: string[] = [];
      let mime = "";
      let size = Number.POSITIVE_INFINITY;
      let got = 0;
      while (got < size && parts.length < MEDIA_PARTS_MAX) {
        const result = await call("files:media", [{ xfer, offset: got, length: MEDIA_RANGE }]);
        if (!result.ok || !isRecord(result.value)) return undefined;
        const v = result.value;
        if (typeof v.mime !== "string" || typeof v.data !== "string" || !isCount(v.size)) {
          return undefined;
        }
        mime = v.mime;
        size = v.size;
        const bytes =
          Math.floor((v.data.length * 3) / 4) -
          (v.data.endsWith("==") ? 2 : v.data.endsWith("=") ? 1 : 0);
        if (bytes <= 0) return undefined;
        parts.push(v.data);
        got += bytes;
      }
      return mime === "" || got < size ? undefined : { mime, data: joinBase64(parts) };
    },
    accept: (xfer) => answer("files:accept", xfer),
    decline: (xfer) => answer("files:decline", xfer),
    async sendToAgent(text, agent, project) {
      const target = state.open;
      if (target === undefined || state.sending) return { ok: false, reason: "busy" };
      if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
        setState({ error: "chat.err.tooLong" });
        return { ok: false, reason: "too-long" };
      }
      setState({ sending: true, error: undefined });
      const result = await call("chat:sendToAgent", [{ ...target, text, agent, project }]);
      const v = result.ok && isRecord(result.value) ? result.value : undefined;
      const sent = v !== undefined && v.ok === true && isId(v.conv) ? v.conv : undefined;
      setState({
        sending: false,
        ...(sent === undefined ? { error: "chat.err.send" as const } : { open: { conv: sent } }),
      });
      if (sent !== undefined && attached) {
        const gen = generation;
        void loadList(gen).then(() => loadOpen(gen));
      }
      if (sent === undefined) {
        return {
          ok: false,
          reason: v !== undefined && typeof v.reason === "string" ? v.reason : "failed",
        };
      }
      const request = isRecord(v?.request) ? v.request : undefined;
      if (request?.ok !== true) {
        return {
          ok: false,
          reason: typeof request?.reason === "string" ? request.reason : "failed",
        };
      }
      return { ok: true };
    },
    async offlineCall(to, kind) {
      if (!GITHUB_LOGIN_PATTERN.test(to)) return false;
      const result = await call("chat:offlineCall", [{ to, kind }]);
      if (!result.ok) setState({ error: "chat.err.send" });
      else if (attached) {
        const gen = generation;
        void loadOpen(gen);
      }
      return result.ok;
    },
  };
}
