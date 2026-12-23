import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Contact, type ContactState, normalizeLogin, type Role } from "@jarvis/core";

// Bumped whenever a table shape changes; each bump adds a migration branch
// in migrate() instead of dropping tables.
const SCHEMA_VERSION = 20;

export type IssuedInvite = {
  nonce: string;
  exp: number;
  createdAt: number;
  consumedAt?: number;
};

export type OutboxEntry = {
  id: number;
  toMbox: string;
  kind: string;
  /** The serialized ctl message. */
  payload: string;
  createdAt: number;
  attempts: number;
  /** Not retried before this time (ms); 0 means due now. */
  nextAttemptAt: number;
};

/** A verified contact-request waiting for the owner's decision. */
export type PendingRequest = {
  login: string;
  displayLogin: string;
  name?: string;
  fp: string;
  mbox: string;
  publicSsh: string;
  /** The requester's home relay, when the request carried a valid one. */
  relay?: string;
  /** Invite requests carry our invite's nonce. A "github-card" request (beta 2, "Let people find
   *  me on GitHub") has no invite: its nonce is the requester's own correlation id. */
  nonce: string;
  receivedAt: number;
  source?: "github-card";
};

/** One "Let people find me on GitHub" record (schema v12): a cached lookup or our own gist. */
export type GithubDataRow = { key: string; value: string; at: number };

export type PartylineMemberRow = {
  team: string;
  name: string;
  /** A secret: never logged, never sent to the renderer or a phone. */
  token: string;
  /** The contact's login; null for this Jarvis's own agents. */
  login: string | null;
  agentId: string;
  createdAt: number;
};

/** A room we joined on a contact's Jarvis. `token` is a secret: never logged, never sent to the
 *  renderer or a phone. */
export type RemoteRoomRow = {
  hostLogin: string;
  projectKey: string;
  team: string;
  memberName: string;
  /** Empty once the host turned us away (`denied`). */
  token: string;
  joinedAt: number;
  /** `denied`: the host no longer lets us in; the row stays so the status and cached history
   *  survive a restart. */
  status: "joined" | "denied";
  /** `agent` (default): the member our agents use; `user`: our person, only for posts (R-A2-1). */
  role?: "agent" | "user";
};

/** One cached room message. `host` is "" for a room hosted here. */
export type RoomMessageRow = {
  host: string;
  roomId: string;
  seq: number;
  sender: string;
  text: string;
  at: number;
};

/** A room this Jarvis hosts, with the title it was created under ("" when an agent made it). */
export type RoomBindingRow = { roomId: string; title: string; createdAt: number };

/** Messages kept per room in the cache. */
export const ROOM_MESSAGE_CACHE_MAX = 1000;

/** One finished call (schema v9). `peer` is the caller for an incoming call, else the first
 *  callee; `members` is every participant's login, comma-separated. */
export type CallHistoryRow = {
  call: string;
  /** Who started the call; with `call` the key, so a contact reusing an id cannot overwrite. */
  caller: string;
  direction: "in" | "out";
  peer: string;
  members: string;
  kind: "audio" | "video";
  outcome: string;
  startedAt: number;
  endedAt: number;
  /** v14: when someone answered (the talk time is endedAt − answeredAt). Absent: never, or a
   *  call recorded before v14. */
  answeredAt?: number;
  /** v14: someone shared a screen during the call. */
  screen?: true;
};

/** What a contact lets us target (their `grants` frame, v15): project key, name, our role. */
export type ContactGrant = { key: string; name: string; role: Role };

/** Calls kept in the history. */
export const CALL_HISTORY_MAX = 200;

/** A chat conversation (schema v7). A direct one has two members and no creator-signed record. */
export type ConversationRow = {
  id: string;
  kind: "direct" | "group";
  /** Sorted normalized logins, this side's own included. */
  members: string[];
  title?: string;
  /** "" for a direct conversation. */
  creator: string;
  /** The creator's signature over the group record (groups only). */
  sig?: string;
  createdAt: number;
  /** This side's read mark, a local receive sequence: messages from others whose `seq` is at
   *  or below it are read. The sender's clock (`at`) never decides what is unread. */
  readSeq: number;
};

/** One chat message. `text` is untrusted contact input. */
export type ChatMessageRow = {
  conv: string;
  id: string;
  sender: string;
  at: number;
  text: string;
  sig: string;
  receivedAt: number;
  /** Local, monotonic across all conversations: the order this side stored messages in. */
  seq: number;
  /** v13: the thread parent's id, for a reply in a thread. */
  thread?: string;
  /** v13: when the author last edited it (their clock). */
  editedAt?: number;
  /** v13: the author deleted it; `text` is then "". */
  deleted?: true;
  /** v19: a task timeline line: never unread, never a conversation's last-message preview. */
  quiet?: true;
};
/** v16: one thread: where it is, how many (live) replies it has and when the last one came. */
export type ThreadRootRow = {
  conv: string;
  root: string;
  replies: number;
  lastAt: number;
  lastSeq: number;
};
/** A message to store: the store hands out its `seq`. */
export type NewChatMessage = Omit<ChatMessageRow, "seq" | "editedAt" | "deleted" | "quiet"> & {
  quiet?: boolean;
};

/** One person's reaction to a message (v13). Last writer wins by `at`; `active` false is a
 *  removed reaction, kept so an older "add" arriving late cannot bring it back. */
export type ReactionRow = {
  conv: string;
  id: string;
  login: string;
  emoji: string;
  active: boolean;
  at: number;
};

/** A message's pin state in a conversation (v13), last writer wins by `at`. */
export type PinRow = { conv: string; id: string; active: boolean; by: string; at: number };

/** A message the user scheduled (v13): sent by the chat service at `sendAt`, or once
 *  `whenOnline` (a login) is online. Local only; nothing is signed until it is sent. */
export type ScheduledRow = {
  sid: string;
  conv: string;
  text: string;
  thread?: string;
  sendAt?: number;
  whenOnline?: string;
  createdAt: number;
};

/** A group member's report (to the creator) of the other members it cannot reach. */
export type ConvReachRow = { conv: string; reporter: string; missing: string[]; at: number };

export type ReceiptRow = {
  conv: string;
  id: string;
  login: string;
  kind: "delivered" | "read";
  at: number;
};

export type TransferState = "offered" | "accepted" | "streaming" | "done" | "declined" | "failed";

/** A file transfer, either direction. `path` is the local file (source or saved). */
export type TransferRow = {
  xfer: string;
  conv: string;
  /** The other side's login. */
  peer: string;
  direction: "in" | "out";
  name: string;
  size: number;
  sha256: string;
  state: TransferState;
  received: number;
  path?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
};

/** Reaction rows (shown and removed) kept per person per message; the oldest removed go first. */
export const REACTION_ROWS_MAX = 40;

/** Messages kept per conversation; the oldest go first. */
export const CHAT_MESSAGES_MAX = 5000;
/** Ids of pruned messages remembered, so a replay of one is not stored (and unread) again. */
export const CHAT_PRUNED_IDS_MAX = 10_000;

/** v20: one PR fix room (host or member side). `members`/`tasks` hold JSON. */
export type FixRoomRow = {
  team: string;
  projectKey: string;
  conv: string;
  root: string;
  repo: string;
  number: number;
  roomId: string;
  hostLogin: string;
  hosted: boolean;
  /** The PR author; may be the opener when the author is unknown. */
  author: string;
  state: "offered" | "joined" | "declined" | "denied" | "open" | "closed";
  /** JSON string[] of logins (last known). */
  members: string;
  /** JSON {n,status,blocked}[] (host: last diff base; member: unused "[]"). */
  tasks: string;
  confirmed: number;
  total: number;
  lastSeq: number;
  createdAt: number;
};

/** v20: what a member holds to reach a joined fix room. */
export type FixRoomJoinRow = {
  team: string;
  hostLogin: string;
  agentToken: string;
  userToken: string;
  joinedAt: number;
};

/** v20: a Claude session attached to a fix room. */
export type FixSessionRow = {
  sessionId: string;
  team: string;
  side: "host" | "member";
  memberName: string;
  /** Host: the partyline member token. Member: the local per-session bearer. */
  bearer: string;
  guardSecret: string;
  dir: string;
  state: "pending-guard" | "active" | "revoked";
  createdAt: number;
};

/** v17: a thread that tracks a pull request (PR review threads). Strings the service owns
 *  (status, turn, manual, events, gh) are stored as written. */
export type PrThreadRow = {
  conv: string;
  /** The thread's first message. */
  root: string;
  repo: string;
  number: number;
  title: string;
  /** "tracking" (polled, shown), "offered" (a member announced it; waiting for my choice) or
   *  "stopped" (I stopped tracking it). */
  mode: string;
  /** Who announced it (offered rows). */
  offeredBy: string;
  /** The last `gh pr view` snapshot as JSON, "" before the first check. */
  gh: string;
  /** "ok", "unavailable" (no gh or no access) or "unknown" (not checked yet). */
  ghState: string;
  checkedAt: number;
  status: string;
  turn: string;
  round: number;
  author: string;
  /** The latest manual state, "" for none. */
  manual: string;
  /** The timeline as JSON. */
  events: string;
};

/** v18: one line of the Activity log (what notified the user). `conv`, `thread` and `login` are
 *  "" when absent. The body is stored as shown, so it already obeys `messagePreviews`. */
export type ActivityRow = {
  id: string;
  at: number;
  kind: string;
  title: string;
  body: string;
  conv: string;
  thread: string;
  login: string;
  read: boolean;
};

export type CollabStore = {
  contacts(): Contact[];
  contact(login: string): Contact | undefined;
  upsertContact(c: Contact): void;
  removeContact(login: string): void;
  setRole(login: string, projectId: string, role: Role | undefined): void;
  recordIssuedInvite(i: IssuedInvite): void;
  issuedInvite(nonce: string): IssuedInvite | undefined;
  /** Marks the invite consumed; false when it is unknown or already consumed. */
  consumeIssuedInvite(nonce: string, at: number): boolean;
  /** The contact's GitHub-verified public key (ssh line), kept so a link can be verified without GitHub. */
  contactKey(login: string): string | undefined;
  setContactKey(login: string, publicSsh: string | undefined): void;
  enqueueOutbox(e: Omit<OutboxEntry, "id" | "attempts" | "nextAttemptAt">): number;
  outbox(): OutboxEntry[];
  removeOutbox(id: number): void;
  /** Removes every entry for `toMbox`, optionally only of one kind. */
  removeOutboxFor(toMbox: string, kind?: string): void;
  /** Makes every entry due now (the rendezvous just reconnected). */
  releaseOutbox(): void;
  /** Makes `toMbox`'s entries whose kind starts with `kindPrefix` due now (a link to it opened). */
  releaseOutboxFor(toMbox: string, kindPrefix: string): void;
  /** Counts one more attempt and holds the entry back until `nextAttemptAt`. */
  scheduleOutboxRetry(id: number, nextAttemptAt: number): void;
  pendingRequests(): PendingRequest[];
  pendingRequest(login: string): PendingRequest | undefined;
  putPendingRequest(r: PendingRequest): void;
  deletePendingRequest(login: string): void;
  /** The invite nonce our contact-request to `mbox` carried (replies must echo it). */
  setSentNonce(mbox: string, nonce: string): void;
  sentNonce(mbox: string): string | undefined;
  deleteSentNonce(mbox: string): void;
  /** Partyline team name per project key (the rooms host). */
  partylineTeam(projectKey: string): string | undefined;
  partylineTeams(): { projectKey: string; team: string }[];
  putPartylineTeam(projectKey: string, team: string, createdAt: number): void;
  partylineMembers(): PartylineMemberRow[];
  putPartylineMember(m: PartylineMemberRow): void;
  deletePartylineMember(team: string, name: string): void;
  /** Rooms joined on contacts' Jarvises (schema v6). */
  remoteRooms(): RemoteRoomRow[];
  putRemoteRoom(r: RemoteRoomRow): void;
  /** Deletes every row of (host, project); the cached messages stay. */
  deleteRemoteRoom(hostLogin: string, projectKey: string): void;
  /** Deletes every cached message of a host's rooms. */
  deleteRoomMessages(host: string): void;
  /** Rooms created here through Jarvis for a project, oldest first (schema v7). */
  roomBindings(projectKey: string): RoomBindingRow[];
  /** Inserts a binding, or updates only the title of an existing one. */
  putRoomBinding(b: RoomBindingRow & { projectKey: string }): void;
  /** Cached messages of a room after `since`, oldest first, at most `limit`. */
  roomMessages(host: string, roomId: string, since: number, limit: number): RoomMessageRow[];
  /** Upserts by seq, then keeps only the newest ROOM_MESSAGE_CACHE_MAX of that room. */
  putRoomMessages(rows: RoomMessageRow[]): void;
  /** Chat (schema v7). */
  conversations(): ConversationRow[];
  conversation(id: string): ConversationRow | undefined;
  /** False when a conversation with that id already exists (it is never redefined). */
  putConversation(c: ConversationRow): boolean;
  deleteConversation(id: string): void;
  /** Moves the read mark (a receive `seq`) forward only. */
  setReadSeq(conv: string, seq: number): void;
  /** False when (conv, id) is already stored, or was stored and pruned. Gives the message the
   *  next receive `seq`. Keeps at most CHAT_MESSAGES_MAX per conversation; a pruned message's
   *  receipts go with it. */
  putChatMessage(m: NewChatMessage): boolean;
  chatMessage(conv: string, id: string): ChatMessageRow | undefined;
  /** The newest `limit` messages of `conv`, oldest first (by at, then id). */
  chatMessages(conv: string, limit: number): ChatMessageRow[];
  /** v19: the newest message of `conv` that is not quiet (the chat list preview). */
  lastChatMessage(conv: string): ChatMessageRow | undefined;
  /** v19: marks a stored message quiet or loud (the decision can come after the insert). */
  setChatQuiet(conv: string, id: string, quiet: boolean): void;
  /** Main-feed messages from others received after the read mark (v16: not thread replies,
   *  which have their own marks; a reply whose first message is gone counts as main feed). */
  unreadCount(conv: string, self: string): number;
  /** Those messages, in receive order. */
  unreadMessages(conv: string, self: string): ChatMessageRow[];
  /** v16: replies from others in threads of `conv` that are newer than each thread's read mark
   *  (a thread never opened since the upgrade is read up to the mark it had), in receive order. */
  unreadThreadMessages(conv: string, self: string): ChatMessageRow[];
  /** v16: each thread's read mark (a receive `seq`), by the thread's first message id. */
  threadReads(conv: string): Record<string, number>;
  /** v16: moves one thread's read mark forward only. */
  setThreadReadSeq(conv: string, root: string, seq: number): void;
  /** v16: the first message of a thread and its replies, in receive order. */
  chatThread(conv: string, root: string): ChatMessageRow[];
  /** v16: threads that have replies, newest activity first; `conv` limits it to one conversation. */
  threadRoots(limit: number, conv?: string): ThreadRootRow[];
  /** v18: adds a log line (an existing id is ignored). */
  putActivity(row: ActivityRow): void;
  /** v18: newest first. `kinds` narrows to those kinds, `unread` to unread lines, `before` (a
   *  line id) to lines older than that one. */
  activity(
    limit: number,
    opts?: { kinds?: readonly string[]; unread?: boolean; before?: string },
  ): ActivityRow[];
  /** Unread lines, of `kinds` when given. */
  unreadActivity(kinds?: readonly string[]): number;
  /** Unread lines no other counter shows: missed calls, and PR turns found by polling (a turn a
   *  marker reply raised has a `login` and is already an unread thread reply). */
  unreadActivityAlone(): number;
  /** v18: empties the quoted text of lines of these kinds (previews turned off). */
  clearActivityBodies(kinds: readonly string[]): void;
  /** v18: marks lines read: one by id, those of a conversation (`thread` "" = main chat lines
   *  only, a root id = that thread only, undefined = every line of it), the thread lines
   *  (optionally of one conversation), or everything. Returns how many changed. */
  markActivityRead(
    target:
      | { id: string }
      | { conv: string; thread?: string }
      | { threads: true; conv?: string }
      | { calls: true; login?: string }
      | { all: true },
  ): number;
  /** v18: drops lines older than `before`, then the oldest beyond `max`. */
  pruneActivity(before: number, max: number): void;
  /** v17: every thread that tracks (or was offered as) a PR. */
  prThreads(): PrThreadRow[];
  prThread(conv: string, root: string): PrThreadRow | undefined;
  /** Inserts or replaces one row (the conversation must exist). */
  putPrThread(row: PrThreadRow): void;
  deletePrThread(conv: string, root: string): void;
  /** v20: PR fix rooms. */
  fixRoom(team: string): FixRoomRow | undefined;
  fixRoomFor(conv: string, root: string): FixRoomRow | undefined;
  fixRooms(): FixRoomRow[];
  /** Inserts or replaces one row (hostLogin is lowercased; updates by team). A second team for the same
   *  conv/root throws (UNIQUE). */
  putFixRoom(row: FixRoomRow): void;
  /** Removes the room and its members, join and sessions; partyline members are cleaned up elsewhere. */
  deleteFixRoom(team: string): void;
  /** The chosen logins (host side). */
  fixRoomMembers(team: string): string[];
  /** Replaces the chosen logins, lowercased and de-duplicated. */
  setFixRoomMembers(team: string, logins: string[]): void;
  fixRoomJoin(team: string): FixRoomJoinRow | undefined;
  putFixRoomJoin(row: FixRoomJoinRow): void;
  deleteFixRoomJoin(team: string): void;
  fixSessions(team?: string): FixSessionRow[];
  putFixSession(row: FixSessionRow): void;
  deleteFixSession(sessionId: string): void;
  /** v13: replaces the text of a message that is not deleted, when `at` is newer than its
   *  last edit. False when nothing changed. */
  editChatMessage(conv: string, id: string, text: string, at: number): boolean;
  /** v13: a tombstone (text emptied, its reactions and pin dropped). False when unknown or
   *  already deleted. */
  deleteChatMessage(conv: string, id: string, at: number): boolean;
  /** v13: moves the read mark back to just before message `id` (mark unread). */
  markUnreadFrom(conv: string, id: string): void;
  /** v13: last writer wins. False when the row is unchanged or older than the stored one. */
  putReaction(r: ReactionRow): boolean;
  /** Active reactions of `conv`, oldest first. */
  reactions(conv: string): ReactionRow[];
  putPin(p: PinRow): boolean;
  /** Active pins of `conv`, newest first. */
  pins(conv: string): PinRow[];
  /** v15: the projects a contact last said we may target, or undefined (never told). */
  contactGrants(login: string): ContactGrant[] | undefined;
  /** v15: every contact's grants, by login. */
  allContactGrants(): Record<string, ContactGrant[]>;
  putContactGrants(login: string, grants: ContactGrant[], at: number): void;
  deleteContactGrants(login: string): void;
  putScheduled(s: ScheduledRow): void;
  scheduled(): ScheduledRow[];
  deleteScheduled(sid: string): boolean;
  /** Replaces `reporter`'s report for `conv`. */
  putConvReach(r: ConvReachRow): void;
  convReach(conv: string): ConvReachRow[];
  /** False when that (message, login, kind) receipt is already stored. */
  putReceipt(r: ReceiptRow): boolean;
  receipts(conv: string): ReceiptRow[];
  transfers(): TransferRow[];
  transfer(xfer: string): TransferRow | undefined;
  putTransfer(t: TransferRow): void;
  updateTransfer(
    xfer: string,
    patch: Partial<Pick<TransferRow, "state" | "received" | "path" | "error">> & {
      updatedAt: number;
    },
  ): void;
  /** Finished calls, newest first (schema v9). */
  callHistory(limit: number): CallHistoryRow[];
  /** Upserts by call id, then keeps only the newest CALL_HISTORY_MAX. */
  putCallHistory(row: CallHistoryRow): void;
  /** A call preference (schema v9), e.g. "dnd". */
  callPref(key: string): string | undefined;
  setCallPref(key: string, value: string): void;
  /** "Let people find me on GitHub" (v12): cached follower lists and cards, and our gist id. */
  githubData(key: string): GithubDataRow | undefined;
  putGithubData(row: GithubDataRow): void;
  /** Deletes every row whose key starts with `prefix` ("" deletes them all). */
  deleteGithubData(prefix: string): void;
  close(): void;
};

type ContactRow = {
  login: string;
  displayLogin: string;
  name: string | null;
  fp: string;
  mbox: string;
  state: string;
  addedAt: number;
  blockedFrom: string | null;
  relay: string | null;
};
type RoleRow = { login: string; projectId: string; role: string };
type InviteRow = {
  nonce: string;
  exp: number;
  createdAt: number;
  consumedAt: number | null;
};

type PendingDbRow = Omit<PendingRequest, "name" | "relay" | "source"> & {
  name: string | null;
  relay: string | null;
  source?: string | null;
};

function toRequest(r: PendingDbRow): PendingRequest {
  const { name, relay, source, ...rest } = r;
  return {
    ...rest,
    ...(name === null ? {} : { name }),
    ...(relay === null || relay === undefined ? {} : { relay }),
    ...(source === "github-card" ? { source } : {}),
  };
}

type ConversationDbRow = {
  id: string;
  kind: string;
  title: string | null;
  creator: string;
  sig: string | null;
  createdAt: number;
  readSeq: number;
};
type TransferDbRow = Omit<TransferRow, "path" | "error" | "direction" | "state"> & {
  direction: string;
  state: string;
  path: string | null;
  error: string | null;
};

type MessageDbRow = Omit<ChatMessageRow, "thread" | "editedAt" | "deleted" | "quiet"> & {
  thread?: string | null;
  editedAt?: number | null;
  deleted?: number;
  quiet?: number;
};

/** A message row with its v13 columns only when they say something (old rows compare equal). */
function toChatMessage(r: MessageDbRow): ChatMessageRow {
  const { thread, editedAt, deleted, quiet, ...rest } = r;
  return {
    ...rest,
    ...(thread === null || thread === undefined ? {} : { thread }),
    ...(editedAt === null || editedAt === undefined ? {} : { editedAt }),
    ...(deleted === 1 ? { deleted: true as const } : {}),
    ...(quiet === 1 ? { quiet: true as const } : {}),
  };
}

function toTransfer(r: TransferDbRow): TransferRow {
  const { path, error, direction, state, ...rest } = r;
  return {
    ...rest,
    direction: direction as TransferRow["direction"],
    state: state as TransferState,
    ...(path === null ? {} : { path }),
    ...(error === null ? {} : { error }),
  };
}

/** Columns added to existing tables after v5; each is added in place when missing. */
const LATE_COLUMNS: readonly [table: string, column: string, ddl: string][] = [
  // An early build of v6 created remote_rooms without `status`.
  ["remote_rooms", "status", "status TEXT NOT NULL DEFAULT 'joined'"],
  ["room_bindings", "title", "title TEXT NOT NULL DEFAULT ''"],
  ["remote_rooms", "role", "role TEXT NOT NULL DEFAULT 'agent'"],
  // v8 (people chat): columns an early build of the chat tables lacked.
  ["conversations", "readSeq", "readSeq INTEGER NOT NULL DEFAULT 0"],
  ["messages", "seq", "seq INTEGER NOT NULL DEFAULT 0"],
  // v10: the state a contact had when it was blocked, so unblock never grants more.
  ["contacts", "blockedFrom", "blockedFrom TEXT"],
  // v11 (beta 2): a contact's home relay, and the relay a pending request carried.
  ["contacts", "relay", "relay TEXT"],
  ["pending_requests", "relay", "relay TEXT"],
  // v12: where a pending request came from (null: an invite; "github-card": a discovery card).
  ["pending_requests", "source", "source TEXT"],
  // v13 (Slack-style chat): threads, edits and tombstones.
  ["messages", "thread", "thread TEXT"],
  ["messages", "editedAt", "editedAt INTEGER"],
  ["messages", "deleted", "deleted INTEGER NOT NULL DEFAULT 0"],
  // v19: task timeline lines that neither count as unread nor show as a preview.
  ["messages", "quiet", "quiet INTEGER NOT NULL DEFAULT 0"],
  // v14 (Calls page): talk time and screen sharing in the call history.
  ["call_history", "answeredAt", "answeredAt INTEGER"],
  ["call_history", "screen", "screen INTEGER NOT NULL DEFAULT 0"],
];

/** v13: reactions, pins and scheduled messages. They go with their conversation. */
/** v15: what each contact lets us target (their latest `grants` frame). */
const GRANTS_V15_DDL = `
  CREATE TABLE IF NOT EXISTS contact_grants (
    login TEXT PRIMARY KEY,
    grants TEXT NOT NULL,
    at INTEGER NOT NULL
  );
`;

/** v16: a read mark per thread (the conversation's own mark covers the main feed only). */
const THREADS_V16_DDL = `
  CREATE TABLE IF NOT EXISTS thread_reads (
    conv TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    root TEXT NOT NULL,
    readSeq INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (conv, root)
  );
`;

/** v17: threads that track a pull request. */
const PRS_V17_DDL = `
  CREATE TABLE IF NOT EXISTS pr_threads (
    conv TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    root TEXT NOT NULL,
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL,
    offeredBy TEXT NOT NULL DEFAULT '',
    gh TEXT NOT NULL DEFAULT '',
    ghState TEXT NOT NULL DEFAULT 'unknown',
    checkedAt INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'waiting-review',
    turn TEXT NOT NULL DEFAULT 'none',
    round INTEGER NOT NULL DEFAULT 1,
    author TEXT NOT NULL DEFAULT '',
    manual TEXT NOT NULL DEFAULT '',
    events TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (conv, root)
  );
`;

/** v20: PR fix rooms. No foreign key to `partyline_teams`: a row outlives its room's team
 *  until cleanup removes it. */
const FIX_ROOMS_V20_DDL = `
  CREATE TABLE IF NOT EXISTS fix_rooms (
    team TEXT PRIMARY KEY,
    projectKey TEXT NOT NULL,
    conv TEXT NOT NULL,
    root TEXT NOT NULL,
    repo TEXT NOT NULL,
    number INTEGER NOT NULL,
    roomId TEXT NOT NULL,
    hostLogin TEXT NOT NULL,
    hosted INTEGER NOT NULL DEFAULT 0,
    author TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL,
    members TEXT NOT NULL DEFAULT '[]',
    tasks TEXT NOT NULL DEFAULT '[]',
    confirmed INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL DEFAULT 0,
    lastSeq INTEGER NOT NULL DEFAULT 0,
    createdAt INTEGER NOT NULL,
    UNIQUE (conv, root)
  );
  CREATE TABLE IF NOT EXISTS fix_room_members (
    team TEXT NOT NULL,
    login TEXT NOT NULL,
    PRIMARY KEY (team, login)
  );
  CREATE TABLE IF NOT EXISTS fix_room_joins (
    team TEXT PRIMARY KEY,
    hostLogin TEXT NOT NULL,
    agentToken TEXT NOT NULL,
    userToken TEXT NOT NULL,
    joinedAt INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS fix_sessions (
    sessionId TEXT PRIMARY KEY,
    team TEXT NOT NULL,
    side TEXT NOT NULL,
    memberName TEXT NOT NULL DEFAULT '',
    bearer TEXT NOT NULL,
    guardSecret TEXT NOT NULL,
    dir TEXT NOT NULL,
    state TEXT NOT NULL,
    createdAt INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS fix_sessions_by_team ON fix_sessions (team);
`;

/** v18: the Activity log. No foreign key: a line outlives its conversation (30 days). */
const ACTIVITY_V18_DDL = `
  CREATE TABLE IF NOT EXISTS activity_log (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    conv TEXT NOT NULL DEFAULT '',
    thread TEXT NOT NULL DEFAULT '',
    login TEXT NOT NULL DEFAULT '',
    read INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS activity_by_at ON activity_log (at);
`;

const CHAT_V13_DDL = `
  CREATE TABLE IF NOT EXISTS reactions (
    conv TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    login TEXT NOT NULL,
    emoji TEXT NOT NULL,
    active INTEGER NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (conv, id, login, emoji)
  );
  CREATE TABLE IF NOT EXISTS pins (
    conv TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    active INTEGER NOT NULL,
    by TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (conv, id)
  );
  CREATE TABLE IF NOT EXISTS scheduled (
    sid TEXT PRIMARY KEY,
    conv TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    thread TEXT,
    sendAt INTEGER,
    whenOnline TEXT,
    createdAt INTEGER NOT NULL
  );
`;

const GITHUB_DATA_DDL = `
  CREATE TABLE IF NOT EXISTS github_data (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    at INTEGER NOT NULL
  );
`;

/** Add any LATE_COLUMNS a table lacks (an early build at the current version may miss them). */
function repairColumns(db: DatabaseSync): void {
  for (const [table, column, ddl] of LATE_COLUMNS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (cols.length === 0 || cols.some((c) => c.name === column)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}

const CALL_HISTORY_DDL = `
  CREATE TABLE IF NOT EXISTS call_history (
    call TEXT NOT NULL,
    caller TEXT NOT NULL,
    direction TEXT NOT NULL,
    peer TEXT NOT NULL,
    members TEXT NOT NULL,
    kind TEXT NOT NULL,
    outcome TEXT NOT NULL,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER NOT NULL,
    answeredAt INTEGER,
    screen INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (call, caller)
  );
  CREATE INDEX IF NOT EXISTS call_history_ended ON call_history (endedAt);
`;

/**
 * An early call_history was keyed by `call` alone and may lack `caller`. Anything but the
 * current (call, caller) key is rebuilt: the rows are copied into the new table, `caller`
 * filled for incoming calls (the caller is the peer; outgoing rows were our own, kept as "").
 * A no-op on the current shape.
 */
function guardCallHistoryColumns(db: DatabaseSync): void {
  const columns = db.prepare("PRAGMA table_info(call_history)").all() as {
    name: string;
    pk: number;
  }[];
  const key = columns
    .filter((c) => c.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.name)
    .join(",");
  if (key === "call,caller") return;
  const caller = columns.some((c) => c.name === "caller")
    ? "caller"
    : "CASE WHEN direction = 'in' THEN peer ELSE '' END";
  db.exec(`
    ALTER TABLE call_history RENAME TO call_history_early;
    DROP INDEX IF EXISTS call_history_ended;
    DROP INDEX IF EXISTS call_history_key;
    ${CALL_HISTORY_DDL}
    INSERT OR IGNORE INTO call_history
      (call, caller, direction, peer, members, kind, outcome, startedAt, endedAt)
      SELECT call, ${caller}, direction, peer, members, kind, outcome, startedAt, endedAt
      FROM call_history_early;
    DROP TABLE call_history_early;
  `);
}

/** SQL: a message of `m` that belongs to the main feed's read mark (not a reply in a thread
 *  whose first message we still hold). */
const MAIN_FEED = `(m.thread IS NULL OR NOT EXISTS (
  SELECT 1 FROM messages r WHERE r.conv = m.conv AND r.id = m.thread))`;

/** A fix_rooms row with `hosted` as a boolean (SQLite stores 0/1). */
function fixRoomFromDb(raw: unknown): FixRoomRow | undefined {
  if (!raw) return undefined;
  const r = raw as Omit<FixRoomRow, "hosted"> & { hosted: number };
  return { ...r, hosted: r.hosted === 1 };
}

/** Schema v16 (per-thread read marks). Going back to a v15 build and forward again keeps the
 *  marks, but replies read under the v15 build (which moved only the main mark) show as unread
 *  again, since a v15 build never writes `thread_reads`. */
function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined;
  const version = row?.user_version ?? 0;
  if (version >= SCHEMA_VERSION) {
    repairColumns(db);
    if (version === SCHEMA_VERSION) {
      db.exec(
        GITHUB_DATA_DDL +
          CHAT_V13_DDL +
          GRANTS_V15_DDL +
          THREADS_V16_DDL +
          PRS_V17_DDL +
          ACTIVITY_V18_DDL +
          FIX_ROOMS_V20_DDL,
      );
      // An early build at this version may lack the thread index (repairColumns added the column).
      db.exec("CREATE INDEX IF NOT EXISTS messages_by_thread ON messages (conv, thread)");
    }
    // An early build at this version may have keyed call_history by `call` alone. A newer
    // build's database (version above ours) is never rebuilt: its key is its own.
    if (version > SCHEMA_VERSION || !hasTable(db, "call_history")) return;
    db.exec("BEGIN");
    try {
      guardCallHistoryColumns(db);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return;
  }
  db.exec("BEGIN");
  try {
    if (version < 1) {
      db.exec(`
        CREATE TABLE contacts (
          login TEXT PRIMARY KEY,
          displayLogin TEXT NOT NULL,
          name TEXT,
          fp TEXT NOT NULL,
          mbox TEXT NOT NULL,
          state TEXT NOT NULL,
          addedAt INTEGER NOT NULL
        );
        CREATE TABLE roles (
          login TEXT NOT NULL REFERENCES contacts(login) ON DELETE CASCADE,
          projectId TEXT NOT NULL,
          role TEXT NOT NULL,
          PRIMARY KEY (login, projectId)
        );
        CREATE TABLE issued_invites (
          nonce TEXT PRIMARY KEY,
          exp INTEGER NOT NULL,
          createdAt INTEGER NOT NULL,
          consumedAt INTEGER
        );
      `);
    }
    if (version < 2) {
      db.exec(`
        CREATE TABLE outbox (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          toMbox TEXT NOT NULL,
          kind TEXT NOT NULL,
          payload TEXT NOT NULL,
          createdAt INTEGER NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE pending_requests (
          login TEXT PRIMARY KEY,
          displayLogin TEXT NOT NULL,
          name TEXT,
          fp TEXT NOT NULL,
          mbox TEXT NOT NULL,
          publicSsh TEXT NOT NULL,
          nonce TEXT NOT NULL,
          receivedAt INTEGER NOT NULL
        );
      `);
    }
    if (version < 3) {
      db.exec(`
        CREATE TABLE sent_requests (
          mbox TEXT PRIMARY KEY,
          nonce TEXT NOT NULL
        );
      `);
    }
    if (version < 4) {
      db.exec(`
        ALTER TABLE contacts ADD COLUMN publicSsh TEXT;
        ALTER TABLE outbox ADD COLUMN nextAttemptAt INTEGER NOT NULL DEFAULT 0;
      `);
    }
    if (version < 5) {
      db.exec(`
        CREATE TABLE partyline_teams (
          projectKey TEXT PRIMARY KEY,
          team TEXT NOT NULL,
          createdAt INTEGER NOT NULL
        );
        CREATE TABLE partyline_members (
          team TEXT NOT NULL,
          name TEXT NOT NULL,
          token TEXT NOT NULL,
          login TEXT,
          agentId TEXT NOT NULL,
          createdAt INTEGER NOT NULL,
          PRIMARY KEY (team, name)
        );
        CREATE TABLE room_bindings (
          projectKey TEXT NOT NULL,
          roomId TEXT NOT NULL,
          createdAt INTEGER NOT NULL,
          PRIMARY KEY (projectKey, roomId)
        );
      `);
    }
    if (version < 6) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS remote_rooms (
          hostLogin TEXT NOT NULL,
          projectKey TEXT NOT NULL,
          team TEXT NOT NULL,
          memberName TEXT NOT NULL,
          token TEXT NOT NULL,
          joinedAt INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'joined',
          PRIMARY KEY (hostLogin, projectKey, memberName)
        );
        CREATE TABLE IF NOT EXISTS room_messages (
          host TEXT NOT NULL,
          roomId TEXT NOT NULL,
          seq INTEGER NOT NULL,
          sender TEXT NOT NULL,
          text TEXT NOT NULL,
          at INTEGER NOT NULL,
          PRIMARY KEY (host, roomId, seq)
        );
      `);
    }
    if (version < 7) repairColumns(db);
    // v8: people chat (B1) — conversations, messages, receipts and file transfers.
    if (version < 8) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          title TEXT,
          creator TEXT NOT NULL,
          sig TEXT,
          createdAt INTEGER NOT NULL,
          readSeq INTEGER NOT NULL DEFAULT 0,
          msgCount INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS conv_members (
          conv TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          login TEXT NOT NULL,
          PRIMARY KEY (conv, login)
        );
        CREATE TABLE IF NOT EXISTS messages (
          conv TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          sender TEXT NOT NULL,
          at INTEGER NOT NULL,
          text TEXT NOT NULL,
          sig TEXT NOT NULL,
          receivedAt INTEGER NOT NULL,
          seq INTEGER NOT NULL,
          PRIMARY KEY (conv, id)
        );
        CREATE TABLE IF NOT EXISTS chat_counter (
          k INTEGER PRIMARY KEY CHECK (k = 1),
          seq INTEGER NOT NULL
        );
        INSERT OR IGNORE INTO chat_counter (k, seq) VALUES (1, 0);
        CREATE TABLE IF NOT EXISTS chat_pruned (
          n INTEGER PRIMARY KEY AUTOINCREMENT,
          conv TEXT NOT NULL,
          id TEXT NOT NULL,
          UNIQUE (conv, id)
        );
        CREATE TABLE IF NOT EXISTS conv_reach (
          conv TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          reporter TEXT NOT NULL,
          missing TEXT NOT NULL,
          at INTEGER NOT NULL,
          PRIMARY KEY (conv, reporter)
        );
        CREATE TABLE IF NOT EXISTS receipts (
          conv TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          login TEXT NOT NULL,
          kind TEXT NOT NULL,
          at INTEGER NOT NULL,
          PRIMARY KEY (conv, id, login, kind)
        );
        CREATE TABLE IF NOT EXISTS transfers (
          xfer TEXT PRIMARY KEY,
          conv TEXT NOT NULL,
          peer TEXT NOT NULL,
          direction TEXT NOT NULL,
          name TEXT NOT NULL,
          size INTEGER NOT NULL,
          sha256 TEXT NOT NULL,
          state TEXT NOT NULL,
          received INTEGER NOT NULL DEFAULT 0,
          path TEXT,
          error TEXT,
          createdAt INTEGER NOT NULL,
          updatedAt INTEGER NOT NULL
        );
      `);
      // A chat table from an early build may lack a later column; then the indexes over them.
      repairColumns(db);
      db.exec(`
        CREATE INDEX IF NOT EXISTS messages_by_time ON messages (conv, at, id);
        CREATE INDEX IF NOT EXISTS messages_by_seq ON messages (conv, seq);
      `);
    }
    // v9: calls (B2) — call history and call preferences.
    if (version < 9) {
      db.exec(`
        ${CALL_HISTORY_DDL}
        CREATE TABLE IF NOT EXISTS call_prefs (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
      guardCallHistoryColumns(db);
    }
    // v10: contacts.blockedFrom (added by repairColumns).
    // v11: contacts.relay and pending_requests.relay (added by repairColumns); old rows get none.
    if (version < 11) repairColumns(db);
    // v12: pending_requests.source (repairColumns) and the github_data table.
    if (version < 12) {
      repairColumns(db);
      db.exec(GITHUB_DATA_DDL);
    }
    // v14: call_history.answeredAt and screen (repairColumns), below.
    // v13: messages.thread/editedAt/deleted (repairColumns), reactions, pins and scheduled.
    if (version < 13) {
      repairColumns(db);
      db.exec(CHAT_V13_DDL);
      db.exec("CREATE INDEX IF NOT EXISTS messages_by_thread ON messages (conv, thread)");
    }
    if (version < 14) repairColumns(db);
    if (version < 15) db.exec(GRANTS_V15_DDL);
    // v16: per-thread read marks. Every existing thread starts read up to its conversation's
    // mark, so replies seen before the upgrade stay read and unread ones stay unread.
    if (version < 16) {
      db.exec(THREADS_V16_DDL);
      db.exec(`
        INSERT OR IGNORE INTO thread_reads (conv, root, readSeq)
        SELECT m.conv, m.thread, c.readSeq FROM messages m
        JOIN conversations c ON c.id = m.conv
        WHERE m.thread IS NOT NULL GROUP BY m.conv, m.thread
      `);
    }
    // v17: PR review threads. A new table only; nothing existing changes.
    if (version < 17) db.exec(PRS_V17_DDL);
    // v18: the Activity log. A new table only.
    if (version < 18) db.exec(ACTIVITY_V18_DDL);
    // v19: messages.quiet (repairColumns adds the column).
    if (version < 19) repairColumns(db);
    // v20: PR fix rooms. New tables only; nothing existing changes.
    if (version < 20) db.exec(FIX_ROOMS_V20_DDL);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Sqlite-backed store for contacts, per-project roles and issued invites. */
export function createSqliteCollabStore(dbPath: string): CollabStore {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA foreign_keys = ON");
    migrate(db);
    // The database holds room bearer tokens: owner-only. Only our own files are tightened, never
    // the shared config directory.
    if (dbPath !== ":memory:") {
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          chmodSync(dbPath + suffix, 0o600);
        } catch {
          // Absent (no WAL) or a filesystem without modes.
        }
      }
    }
  } catch (error) {
    db.close();
    throw error;
  }

  const rolesFor = db.prepare("SELECT login, projectId, role FROM roles WHERE login = ?");
  const toContact = (r: ContactRow, roles: RoleRow[]): Contact => {
    const c: Contact = {
      login: r.login,
      displayLogin: r.displayLogin,
      fp: r.fp,
      mbox: r.mbox,
      state: r.state as ContactState,
      roles: Object.fromEntries(roles.map((x) => [x.projectId, x.role as Role])),
      addedAt: r.addedAt,
    };
    if (r.name !== null) c.name = r.name;
    if (r.blockedFrom !== null) c.blockedFrom = r.blockedFrom as Contact["blockedFrom"];
    if (r.relay !== null && r.relay !== undefined) c.relay = r.relay;
    return c;
  };

  const upsertRow = db.prepare(`
    INSERT INTO contacts (login, displayLogin, name, fp, mbox, state, addedAt, blockedFrom, relay)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(login) DO UPDATE SET
      displayLogin = excluded.displayLogin, name = excluded.name, fp = excluded.fp,
      mbox = excluded.mbox, state = excluded.state, addedAt = excluded.addedAt,
      blockedFrom = excluded.blockedFrom, relay = excluded.relay,
      publicSsh = CASE WHEN excluded.fp = contacts.fp THEN contacts.publicSsh ELSE NULL END
  `);
  const clearRoles = db.prepare("DELETE FROM roles WHERE login = ?");
  const insertRole = db.prepare("INSERT INTO roles (login, projectId, role) VALUES (?, ?, ?)");
  const hasContact = db.prepare("SELECT 1 FROM contacts WHERE login = ?");

  return {
    contacts() {
      const rows = db
        .prepare("SELECT * FROM contacts ORDER BY addedAt ASC, login ASC")
        .all() as ContactRow[];
      const roles = db.prepare("SELECT login, projectId, role FROM roles").all() as RoleRow[];
      return rows.map((r) =>
        toContact(
          r,
          roles.filter((x) => x.login === r.login),
        ),
      );
    },
    contact(login) {
      const key = normalizeLogin(login);
      const r = db.prepare("SELECT * FROM contacts WHERE login = ?").get(key) as
        | ContactRow
        | undefined;
      return r ? toContact(r, rolesFor.all(key) as RoleRow[]) : undefined;
    },
    upsertContact(c) {
      const key = normalizeLogin(c.login);
      db.exec("BEGIN");
      try {
        upsertRow.run(
          key,
          c.displayLogin,
          c.name ?? null,
          c.fp,
          c.mbox,
          c.state,
          c.addedAt,
          c.blockedFrom ?? null,
          c.relay ?? null,
        );
        clearRoles.run(key);
        for (const [projectId, role] of Object.entries(c.roles)) {
          insertRole.run(key, projectId, role);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    removeContact(login) {
      db.prepare("DELETE FROM contacts WHERE login = ?").run(normalizeLogin(login));
    },
    setRole(login, projectId, role) {
      const key = normalizeLogin(login);
      if (!hasContact.get(key)) return;
      if (role === undefined) {
        db.prepare("DELETE FROM roles WHERE login = ? AND projectId = ?").run(key, projectId);
        return;
      }
      db.prepare(
        `INSERT INTO roles (login, projectId, role) VALUES (?, ?, ?)
         ON CONFLICT(login, projectId) DO UPDATE SET role = excluded.role`,
      ).run(key, projectId, role);
    },
    recordIssuedInvite(i) {
      db.prepare(
        `INSERT INTO issued_invites (nonce, exp, createdAt, consumedAt) VALUES (?, ?, ?, ?)
         ON CONFLICT(nonce) DO UPDATE SET
           exp = excluded.exp, createdAt = excluded.createdAt, consumedAt = excluded.consumedAt`,
      ).run(i.nonce, i.exp, i.createdAt, i.consumedAt ?? null);
    },
    issuedInvite(nonce) {
      const r = db.prepare("SELECT * FROM issued_invites WHERE nonce = ?").get(nonce) as
        | InviteRow
        | undefined;
      if (!r) return undefined;
      const inv: IssuedInvite = {
        nonce: r.nonce,
        exp: r.exp,
        createdAt: r.createdAt,
      };
      if (r.consumedAt !== null) inv.consumedAt = r.consumedAt;
      return inv;
    },
    consumeIssuedInvite(nonce, at) {
      const r = db
        .prepare("UPDATE issued_invites SET consumedAt = ? WHERE nonce = ? AND consumedAt IS NULL")
        .run(at, nonce);
      return Number(r.changes) === 1;
    },
    contactKey(login) {
      const r = db
        .prepare("SELECT publicSsh FROM contacts WHERE login = ?")
        .get(normalizeLogin(login)) as { publicSsh: string | null } | undefined;
      return r?.publicSsh ?? undefined;
    },
    setContactKey(login, publicSsh) {
      db.prepare("UPDATE contacts SET publicSsh = ? WHERE login = ?").run(
        publicSsh ?? null,
        normalizeLogin(login),
      );
    },
    enqueueOutbox(e) {
      const r = db
        .prepare("INSERT INTO outbox (toMbox, kind, payload, createdAt) VALUES (?, ?, ?, ?)")
        .run(e.toMbox, e.kind, e.payload, e.createdAt);
      return Number(r.lastInsertRowid);
    },
    outbox() {
      return db.prepare("SELECT * FROM outbox ORDER BY id ASC").all() as OutboxEntry[];
    },
    removeOutbox(id) {
      db.prepare("DELETE FROM outbox WHERE id = ?").run(id);
    },
    removeOutboxFor(toMbox, kind) {
      if (kind === undefined) db.prepare("DELETE FROM outbox WHERE toMbox = ?").run(toMbox);
      else db.prepare("DELETE FROM outbox WHERE toMbox = ? AND kind = ?").run(toMbox, kind);
    },
    releaseOutbox() {
      db.prepare("UPDATE outbox SET nextAttemptAt = 0").run();
    },
    releaseOutboxFor(toMbox, kindPrefix) {
      db.prepare(
        "UPDATE outbox SET nextAttemptAt = 0 WHERE toMbox = ? AND substr(kind, 1, length(?)) = ?",
      ).run(toMbox, kindPrefix, kindPrefix);
    },
    scheduleOutboxRetry(id, nextAttemptAt) {
      db.prepare("UPDATE outbox SET attempts = attempts + 1, nextAttemptAt = ? WHERE id = ?").run(
        nextAttemptAt,
        id,
      );
    },
    pendingRequests() {
      return (
        db
          .prepare("SELECT * FROM pending_requests ORDER BY receivedAt ASC, login ASC")
          .all() as PendingDbRow[]
      ).map(toRequest);
    },
    pendingRequest(login) {
      const r = db
        .prepare("SELECT * FROM pending_requests WHERE login = ?")
        .get(normalizeLogin(login)) as PendingDbRow | undefined;
      return r ? toRequest(r) : undefined;
    },
    putPendingRequest(r) {
      db.prepare(
        `INSERT INTO pending_requests (login, displayLogin, name, fp, mbox, publicSsh, relay, nonce, receivedAt, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(login) DO UPDATE SET
           displayLogin = excluded.displayLogin, name = excluded.name, fp = excluded.fp,
           mbox = excluded.mbox, publicSsh = excluded.publicSsh, relay = excluded.relay,
           nonce = excluded.nonce,
           receivedAt = excluded.receivedAt, source = excluded.source`,
      ).run(
        normalizeLogin(r.login),
        r.displayLogin,
        r.name ?? null,
        r.fp,
        r.mbox,
        r.publicSsh,
        r.relay ?? null,
        r.nonce,
        r.receivedAt,
        r.source ?? null,
      );
    },
    deletePendingRequest(login) {
      db.prepare("DELETE FROM pending_requests WHERE login = ?").run(normalizeLogin(login));
    },
    setSentNonce(mbox, nonce) {
      db.prepare(
        "INSERT INTO sent_requests (mbox, nonce) VALUES (?, ?) ON CONFLICT(mbox) DO UPDATE SET nonce = excluded.nonce",
      ).run(mbox, nonce);
    },
    sentNonce(mbox) {
      const r = db.prepare("SELECT nonce FROM sent_requests WHERE mbox = ?").get(mbox) as
        | { nonce: string }
        | undefined;
      return r?.nonce;
    },
    deleteSentNonce(mbox) {
      db.prepare("DELETE FROM sent_requests WHERE mbox = ?").run(mbox);
    },
    partylineTeam(projectKey) {
      const r = db
        .prepare("SELECT team FROM partyline_teams WHERE projectKey = ?")
        .get(projectKey) as { team: string } | undefined;
      return r?.team;
    },
    partylineTeams() {
      return db
        .prepare(
          "SELECT projectKey, team FROM partyline_teams ORDER BY createdAt ASC, projectKey ASC",
        )
        .all() as { projectKey: string; team: string }[];
    },
    putPartylineTeam(projectKey, team, createdAt) {
      db.prepare(
        `INSERT INTO partyline_teams (projectKey, team, createdAt) VALUES (?, ?, ?)
         ON CONFLICT(projectKey) DO NOTHING`,
      ).run(projectKey, team, createdAt);
    },
    partylineMembers() {
      return db
        .prepare("SELECT * FROM partyline_members ORDER BY createdAt ASC, team ASC, name ASC")
        .all() as PartylineMemberRow[];
    },
    putPartylineMember(m) {
      db.prepare(
        `INSERT INTO partyline_members (team, name, token, login, agentId, createdAt)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(team, name) DO UPDATE SET
           token = excluded.token, login = excluded.login, agentId = excluded.agentId`,
      ).run(m.team, m.name, m.token, m.login, m.agentId, m.createdAt);
    },
    deletePartylineMember(team, name) {
      db.prepare("DELETE FROM partyline_members WHERE team = ? AND name = ?").run(team, name);
    },
    remoteRooms() {
      return db
        .prepare("SELECT * FROM remote_rooms ORDER BY joinedAt ASC, hostLogin ASC, memberName ASC")
        .all() as RemoteRoomRow[];
    },
    putRemoteRoom(r) {
      db.prepare(
        `INSERT INTO remote_rooms
           (hostLogin, projectKey, team, memberName, token, joinedAt, status, role)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(hostLogin, projectKey, memberName) DO UPDATE SET
           team = excluded.team, token = excluded.token, joinedAt = excluded.joinedAt,
           status = excluded.status, role = excluded.role`,
      ).run(
        r.hostLogin,
        r.projectKey,
        r.team,
        r.memberName,
        r.token,
        r.joinedAt,
        r.status,
        r.role ?? "agent",
      );
    },
    deleteRemoteRoom(hostLogin, projectKey) {
      db.prepare("DELETE FROM remote_rooms WHERE hostLogin = ? AND projectKey = ?").run(
        hostLogin,
        projectKey,
      );
    },
    deleteRoomMessages(host) {
      db.prepare("DELETE FROM room_messages WHERE host = ?").run(host);
    },
    roomBindings(projectKey) {
      return db
        .prepare(
          `SELECT roomId, title, createdAt FROM room_bindings WHERE projectKey = ?
           ORDER BY createdAt ASC, roomId ASC`,
        )
        .all(projectKey) as RoomBindingRow[];
    },
    putRoomBinding(b) {
      db.prepare(
        `INSERT INTO room_bindings (projectKey, roomId, title, createdAt) VALUES (?, ?, ?, ?)
         ON CONFLICT(projectKey, roomId) DO UPDATE SET title = excluded.title`,
      ).run(b.projectKey, b.roomId, b.title, b.createdAt);
    },
    roomMessages(host, roomId, since, limit) {
      return db
        .prepare(
          `SELECT host, roomId, seq, sender, text, at FROM room_messages
           WHERE host = ? AND roomId = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
        )
        .all(host, roomId, since, limit) as RoomMessageRow[];
    },
    putRoomMessages(rows) {
      if (rows.length === 0) return;
      db.exec("BEGIN");
      try {
        const put = db.prepare(
          `INSERT INTO room_messages (host, roomId, seq, sender, text, at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(host, roomId, seq) DO UPDATE SET
             sender = excluded.sender, text = excluded.text, at = excluded.at`,
        );
        const touched = new Map<string, [string, string]>();
        for (const m of rows) {
          put.run(m.host, m.roomId, m.seq, m.sender, m.text, m.at);
          touched.set(`${m.host}\0${m.roomId}`, [m.host, m.roomId]);
        }
        const prune = db.prepare(
          `DELETE FROM room_messages WHERE host = ? AND roomId = ? AND seq <= (
             SELECT seq FROM room_messages WHERE host = ? AND roomId = ?
             ORDER BY seq DESC LIMIT 1 OFFSET ?)`,
        );
        for (const [host, roomId] of touched.values()) {
          prune.run(host, roomId, host, roomId, ROOM_MESSAGE_CACHE_MAX);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    conversations() {
      const rows = db
        .prepare("SELECT * FROM conversations ORDER BY createdAt ASC, id ASC")
        .all() as ConversationDbRow[];
      return rows.map(toConversation);
    },
    conversation(id) {
      const r = db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as
        | ConversationDbRow
        | undefined;
      return r ? toConversation(r) : undefined;
    },
    putConversation(c) {
      db.exec("BEGIN");
      try {
        const r = db
          .prepare(
            `INSERT INTO conversations (id, kind, title, creator, sig, createdAt, readSeq)
             VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
          )
          .run(c.id, c.kind, c.title ?? null, c.creator, c.sig ?? null, c.createdAt, c.readSeq);
        const added = Number(r.changes) === 1;
        if (added) {
          const put = db.prepare("INSERT INTO conv_members (conv, login) VALUES (?, ?)");
          for (const login of c.members) put.run(c.id, login);
        }
        db.exec("COMMIT");
        return added;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    deleteConversation(id) {
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
        db.prepare("DELETE FROM chat_pruned WHERE conv = ?").run(id);
        // The log keeps its lines (30 days) but not the text quoted from the conversation.
        db.prepare("UPDATE activity_log SET body = '' WHERE conv = ?").run(id);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    setReadSeq(conv, seq) {
      db.prepare("UPDATE conversations SET readSeq = MAX(readSeq, ?) WHERE id = ?").run(seq, conv);
    },
    putChatMessage(m) {
      db.exec("BEGIN");
      try {
        const pruned = db
          .prepare("SELECT 1 AS x FROM chat_pruned WHERE conv = ? AND id = ?")
          .get(m.conv, m.id);
        const exists = db
          .prepare("SELECT 1 AS x FROM messages WHERE conv = ? AND id = ?")
          .get(m.conv, m.id);
        const added = pruned === undefined && exists === undefined;
        if (added) {
          db.prepare("UPDATE chat_counter SET seq = seq + 1 WHERE k = 1").run();
          const { seq } = db.prepare("SELECT seq FROM chat_counter WHERE k = 1").get() as {
            seq: number;
          };
          db.prepare(
            `INSERT INTO messages (conv, id, sender, at, text, sig, receivedAt, seq, thread, quiet)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            m.conv,
            m.id,
            m.sender,
            m.at,
            m.text,
            m.sig,
            m.receivedAt,
            seq,
            m.thread ?? null,
            m.quiet === true ? 1 : 0,
          );
          // Replies that arrived before their first message counted under the main mark; now
          // they are a thread, which starts at the mark they were read under (not at 0).
          db.prepare(
            `INSERT OR IGNORE INTO thread_reads (conv, root, readSeq)
             SELECT ?, ?, c.readSeq FROM conversations c
              WHERE c.id = ? AND EXISTS (SELECT 1 FROM messages r WHERE r.conv = ? AND r.thread = ?)`,
          ).run(m.conv, m.id, m.conv, m.conv, m.id);
          // A running count keeps the cap O(log n) per insert: only the oldest one goes.
          db.prepare("UPDATE conversations SET msgCount = msgCount + 1 WHERE id = ?").run(m.conv);
          const n = db.prepare("SELECT msgCount FROM conversations WHERE id = ?").get(m.conv) as
            | { msgCount: number }
            | undefined;
          if (n !== undefined && n.msgCount > CHAT_MESSAGES_MAX) {
            const oldest = db
              .prepare("SELECT id FROM messages WHERE conv = ? ORDER BY at ASC, id ASC LIMIT 1")
              .get(m.conv) as { id: string };
            db.prepare("DELETE FROM messages WHERE conv = ? AND id = ?").run(m.conv, oldest.id);
            db.prepare("DELETE FROM receipts WHERE conv = ? AND id = ?").run(m.conv, oldest.id);
            db.prepare("DELETE FROM reactions WHERE conv = ? AND id = ?").run(m.conv, oldest.id);
            db.prepare("DELETE FROM pins WHERE conv = ? AND id = ?").run(m.conv, oldest.id);
            db.prepare("INSERT OR IGNORE INTO chat_pruned (conv, id) VALUES (?, ?)").run(
              m.conv,
              oldest.id,
            );
            db.prepare(
              "DELETE FROM chat_pruned WHERE n <= (SELECT MAX(n) FROM chat_pruned) - ?",
            ).run(CHAT_PRUNED_IDS_MAX);
            db.prepare("UPDATE conversations SET msgCount = msgCount - 1 WHERE id = ?").run(m.conv);
          }
        }
        db.exec("COMMIT");
        return added;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    chatMessage(conv, id) {
      const r = db.prepare("SELECT * FROM messages WHERE conv = ? AND id = ?").get(conv, id) as
        | MessageDbRow
        | undefined;
      return r ? toChatMessage(r) : undefined;
    },
    lastChatMessage(conv) {
      const r = db
        .prepare(
          "SELECT * FROM messages WHERE conv = ? AND quiet = 0 ORDER BY at DESC, id DESC LIMIT 1",
        )
        .get(conv) as MessageDbRow | undefined;
      return r ? toChatMessage(r) : undefined;
    },
    setChatQuiet(conv, id, quiet) {
      db.prepare("UPDATE messages SET quiet = ? WHERE conv = ? AND id = ?").run(
        quiet ? 1 : 0,
        conv,
        id,
      );
    },
    chatMessages(conv, limit) {
      const rows = db
        .prepare("SELECT * FROM messages WHERE conv = ? ORDER BY at DESC, id DESC LIMIT ?")
        .all(conv, limit) as MessageDbRow[];
      return rows.reverse().map(toChatMessage);
    },
    editChatMessage(conv, id, text, at) {
      const res = db
        .prepare(
          `UPDATE messages SET text = ?, editedAt = ?
           WHERE conv = ? AND id = ? AND deleted = 0 AND ? >= at AND ? > COALESCE(editedAt, -1)`,
        )
        .run(text, at, conv, id, at, at);
      // The edited message may be quoted in the Activity log: its old text goes (as on delete).
      if (Number(res.changes) === 1) {
        db.prepare("UPDATE activity_log SET body = '' WHERE conv = ?").run(conv);
      }
      return Number(res.changes) === 1;
    },
    deleteChatMessage(conv, id, at) {
      db.exec("BEGIN");
      try {
        const res = db
          .prepare(
            `UPDATE messages SET text = '', deleted = 1, editedAt = ?
             WHERE conv = ? AND id = ? AND deleted = 0`,
          )
          .run(at, conv, id);
        db.prepare("DELETE FROM reactions WHERE conv = ? AND id = ?").run(conv, id);
        db.prepare("DELETE FROM pins WHERE conv = ? AND id = ?").run(conv, id);
        // A deleted message may be quoted in the Activity log: its conversation's quotes go.
        if (Number(res.changes) === 1) {
          db.prepare("UPDATE activity_log SET body = '' WHERE conv = ?").run(conv);
        }
        db.exec("COMMIT");
        return Number(res.changes) === 1;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    markUnreadFrom(conv, id) {
      const m = db
        .prepare("SELECT seq, thread FROM messages WHERE conv = ? AND id = ?")
        .get(conv, id) as { seq: number; thread: string | null } | undefined;
      if (m === undefined) return;
      const rootKept =
        m.thread !== null &&
        db.prepare("SELECT 1 AS x FROM messages WHERE conv = ? AND id = ?").get(conv, m.thread) !==
          undefined;
      if (m.thread !== null && rootKept) {
        // A reply: only its thread's mark moves back.
        db.prepare(
          `INSERT INTO thread_reads (conv, root, readSeq) VALUES (?, ?, ?)
           ON CONFLICT(conv, root) DO UPDATE SET readSeq = excluded.readSeq`,
        ).run(conv, m.thread, m.seq - 1);
        return;
      }
      db.prepare("UPDATE conversations SET readSeq = ? WHERE id = ?").run(m.seq - 1, conv);
    },
    putReaction(r) {
      const existing = db
        .prepare(
          "SELECT 1 AS x FROM reactions WHERE conv = ? AND id = ? AND login = ? AND emoji = ?",
        )
        .get(r.conv, r.id, r.login, r.emoji);
      // Removing a reaction that was never there stores nothing.
      if (existing === undefined && !r.active) return false;
      db.exec("BEGIN");
      try {
        const res = db
          .prepare(
            `INSERT INTO reactions (conv, id, login, emoji, active, at) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(conv, id, login, emoji) DO UPDATE SET active = excluded.active, at = excluded.at
             WHERE excluded.at >= reactions.at AND excluded.active != reactions.active`,
          )
          .run(r.conv, r.id, r.login, r.emoji, r.active ? 1 : 0, r.at);
        let changed = Number(res.changes) === 1;
        if (changed && existing === undefined) {
          // At most REACTION_ROWS_MAX rows per person per message: the oldest removed ones go.
          const count = (): number =>
            Number(
              (
                db
                  .prepare(
                    "SELECT COUNT(*) AS n FROM reactions WHERE conv = ? AND id = ? AND login = ?",
                  )
                  .get(r.conv, r.id, r.login) as { n: number }
              ).n,
            );
          const over = count() - REACTION_ROWS_MAX;
          if (over > 0) {
            db.prepare(
              `DELETE FROM reactions WHERE rowid IN (
                 SELECT rowid FROM reactions WHERE conv = ? AND id = ? AND login = ? AND active = 0
                 ORDER BY at ASC LIMIT ?)`,
            ).run(r.conv, r.id, r.login, over);
          }
          if (count() > REACTION_ROWS_MAX) {
            db.prepare(
              "DELETE FROM reactions WHERE conv = ? AND id = ? AND login = ? AND emoji = ?",
            ).run(r.conv, r.id, r.login, r.emoji);
            changed = false;
          }
        }
        db.exec("COMMIT");
        return changed;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    reactions(conv) {
      const rows = db
        .prepare(
          `SELECT conv, id, login, emoji, active, at FROM reactions
           WHERE conv = ? AND active = 1 ORDER BY at ASC, login ASC`,
        )
        .all(conv) as (Omit<ReactionRow, "active"> & { active: number })[];
      return rows.map((r) => ({ ...r, active: r.active === 1 }));
    },
    putPin(p) {
      const res = db
        .prepare(
          `INSERT INTO pins (conv, id, active, by, at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(conv, id) DO UPDATE SET active = excluded.active, by = excluded.by,
             at = excluded.at
           WHERE excluded.at >= pins.at AND excluded.active != pins.active`,
        )
        .run(p.conv, p.id, p.active ? 1 : 0, p.by, p.at);
      return Number(res.changes) === 1;
    },
    pins(conv) {
      const rows = db
        .prepare(
          "SELECT conv, id, active, by, at FROM pins WHERE conv = ? AND active = 1 ORDER BY at DESC",
        )
        .all(conv) as (Omit<PinRow, "active"> & { active: number })[];
      return rows.map((r) => ({ ...r, active: r.active === 1 }));
    },
    contactGrants(login) {
      const r = db.prepare("SELECT grants FROM contact_grants WHERE login = ?").get(login) as
        | { grants: string }
        | undefined;
      if (r === undefined) return undefined;
      try {
        const v = JSON.parse(r.grants) as unknown;
        return Array.isArray(v) ? (v as ContactGrant[]) : [];
      } catch {
        return [];
      }
    },
    allContactGrants() {
      const out: Record<string, ContactGrant[]> = {};
      const rows = db.prepare("SELECT login, grants FROM contact_grants").all() as {
        login: string;
        grants: string;
      }[];
      for (const r of rows) {
        try {
          const v = JSON.parse(r.grants) as unknown;
          out[r.login] = Array.isArray(v) ? (v as ContactGrant[]) : [];
        } catch {
          out[r.login] = [];
        }
      }
      return out;
    },
    putContactGrants(login, grants, at) {
      db.prepare(
        `INSERT INTO contact_grants (login, grants, at) VALUES (?, ?, ?)
         ON CONFLICT(login) DO UPDATE SET grants = excluded.grants, at = excluded.at`,
      ).run(login, JSON.stringify(grants), at);
    },
    deleteContactGrants(login) {
      db.prepare("DELETE FROM contact_grants WHERE login = ?").run(login);
    },
    putScheduled(x) {
      db.prepare(
        `INSERT INTO scheduled (sid, conv, text, thread, sendAt, whenOnline, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        x.sid,
        x.conv,
        x.text,
        x.thread ?? null,
        x.sendAt ?? null,
        x.whenOnline ?? null,
        x.createdAt,
      );
    },
    scheduled() {
      const rows = db.prepare("SELECT * FROM scheduled ORDER BY createdAt ASC, sid ASC").all() as {
        sid: string;
        conv: string;
        text: string;
        thread: string | null;
        sendAt: number | null;
        whenOnline: string | null;
        createdAt: number;
      }[];
      return rows.map((r) => ({
        sid: r.sid,
        conv: r.conv,
        text: r.text,
        ...(r.thread === null ? {} : { thread: r.thread }),
        ...(r.sendAt === null ? {} : { sendAt: r.sendAt }),
        ...(r.whenOnline === null ? {} : { whenOnline: r.whenOnline }),
        createdAt: r.createdAt,
      }));
    },
    deleteScheduled(sid) {
      return Number(db.prepare("DELETE FROM scheduled WHERE sid = ?").run(sid).changes) === 1;
    },
    unreadCount(conv, self) {
      const r = db
        .prepare(
          `SELECT COUNT(*) AS n FROM messages m JOIN conversations c ON c.id = m.conv
           WHERE m.conv = ? AND m.sender != ? AND m.seq > c.readSeq AND m.deleted = 0
           AND m.quiet = 0 AND ${MAIN_FEED}`,
        )
        .get(conv, self) as { n: number };
      return Number(r.n);
    },
    unreadMessages(conv, self) {
      const rows = db
        .prepare(
          `SELECT m.* FROM messages m JOIN conversations c ON c.id = m.conv
           WHERE m.conv = ? AND m.sender != ? AND m.seq > c.readSeq AND m.quiet = 0
           AND ${MAIN_FEED}
           ORDER BY m.seq ASC`,
        )
        .all(conv, self) as MessageDbRow[];
      return rows.map(toChatMessage);
    },
    unreadThreadMessages(conv, self) {
      const rows = db
        .prepare(
          `SELECT m.* FROM messages m
           LEFT JOIN thread_reads t ON t.conv = m.conv AND t.root = m.thread
           WHERE m.conv = ? AND m.sender != ? AND m.deleted = 0 AND m.quiet = 0 AND m.thread IS NOT NULL
           AND m.seq > COALESCE(t.readSeq, 0)
           AND EXISTS (SELECT 1 FROM messages r WHERE r.conv = m.conv AND r.id = m.thread)
           ORDER BY m.seq ASC`,
        )
        .all(conv, self) as MessageDbRow[];
      return rows.map(toChatMessage);
    },
    threadReads(conv) {
      const rows = db
        .prepare("SELECT root, readSeq FROM thread_reads WHERE conv = ?")
        .all(conv) as { root: string; readSeq: number }[];
      return Object.fromEntries(rows.map((r) => [r.root, Number(r.readSeq)]));
    },
    setThreadReadSeq(conv, root, seq) {
      db.prepare(
        `INSERT INTO thread_reads (conv, root, readSeq)
         SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM conversations WHERE id = ?)
         ON CONFLICT(conv, root) DO UPDATE SET readSeq = MAX(readSeq, excluded.readSeq)`,
      ).run(conv, root, seq, conv);
    },
    prThreads() {
      return db.prepare("SELECT * FROM pr_threads ORDER BY conv, root").all() as PrThreadRow[];
    },
    prThread(conv, root) {
      return db.prepare("SELECT * FROM pr_threads WHERE conv = ? AND root = ?").get(conv, root) as
        | PrThreadRow
        | undefined;
    },
    putPrThread(r) {
      db.prepare(
        `INSERT OR REPLACE INTO pr_threads
          (conv, root, repo, number, title, mode, offeredBy, gh, ghState, checkedAt, status, turn,
           round, author, manual, events)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        r.conv,
        r.root,
        r.repo,
        r.number,
        r.title,
        r.mode,
        r.offeredBy,
        r.gh,
        r.ghState,
        r.checkedAt,
        r.status,
        r.turn,
        r.round,
        r.author,
        r.manual,
        r.events,
      );
    },
    putActivity(r) {
      db.prepare(
        `INSERT OR IGNORE INTO activity_log (id, at, kind, title, body, conv, thread, login, read)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(r.id, r.at, r.kind, r.title, r.body, r.conv, r.thread, r.login, r.read ? 1 : 0);
    },
    activity(limit, opts = {}) {
      const where: string[] = [];
      const args: (string | number)[] = [];
      if (opts.kinds !== undefined) {
        where.push(`kind IN (${opts.kinds.map(() => "?").join(",")})`);
        args.push(...opts.kinds);
      }
      if (opts.unread === true) where.push("read = 0");
      if (opts.before !== undefined) {
        where.push("(at, rowid) < (SELECT at, rowid FROM activity_log WHERE id = ?)");
        args.push(opts.before);
      }
      const rows = db
        .prepare(
          `SELECT * FROM activity_log ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
           ORDER BY at DESC, rowid DESC LIMIT ?`,
        )
        .all(...args, limit) as (Omit<ActivityRow, "read"> & { read: number })[];
      return rows.map((r) => ({ ...r, read: r.read === 1 }));
    },
    unreadActivity(kinds) {
      const r = (
        kinds === undefined
          ? db.prepare("SELECT COUNT(*) AS n FROM activity_log WHERE read = 0").get()
          : db
              .prepare(
                `SELECT COUNT(*) AS n FROM activity_log WHERE read = 0 AND kind IN (${kinds
                  .map(() => "?")
                  .join(",")})`,
              )
              .get(...kinds)
      ) as { n: number };
      return r.n;
    },
    unreadActivityAlone() {
      const r = db
        .prepare(
          `SELECT COUNT(*) AS n FROM activity_log
           WHERE read = 0 AND (kind = 'call' OR (kind = 'pr' AND login = ''))`,
        )
        .get() as { n: number };
      return r.n;
    },
    clearActivityBodies(kinds) {
      if (kinds.length === 0) return;
      db.prepare(
        `UPDATE activity_log SET body = '' WHERE kind IN (${kinds.map(() => "?").join(",")})`,
      ).run(...kinds);
    },
    markActivityRead(target) {
      const run = (where: string, ...args: string[]): number =>
        Number(
          db.prepare(`UPDATE activity_log SET read = 1 WHERE read = 0 AND ${where}`).run(...args)
            .changes,
        );
      if ("id" in target) return run("id = ?", target.id);
      if ("all" in target) return run("1 = 1");
      if ("calls" in target) {
        return target.login === undefined
          ? run("kind = 'call'")
          : run("kind = 'call' AND login = ?", target.login);
      }
      if ("threads" in target) {
        return target.conv === undefined
          ? run("thread != ''")
          : run("thread != '' AND conv = ?", target.conv);
      }
      if (target.thread === undefined) return run("conv = ?", target.conv);
      return target.thread === ""
        ? run("conv = ? AND thread = ''", target.conv)
        : run("conv = ? AND thread = ?", target.conv, target.thread);
    },
    pruneActivity(before, max) {
      db.prepare("DELETE FROM activity_log WHERE at < ?").run(before);
      db.prepare(
        `DELETE FROM activity_log WHERE rowid NOT IN
         (SELECT rowid FROM activity_log ORDER BY at DESC, rowid DESC LIMIT ?)`,
      ).run(max);
    },
    deletePrThread(conv, root) {
      db.prepare("DELETE FROM pr_threads WHERE conv = ? AND root = ?").run(conv, root);
    },
    fixRoom(team) {
      return fixRoomFromDb(db.prepare("SELECT * FROM fix_rooms WHERE team = ?").get(team));
    },
    fixRoomFor(conv, root) {
      return fixRoomFromDb(
        db.prepare("SELECT * FROM fix_rooms WHERE conv = ? AND root = ?").get(conv, root),
      );
    },
    fixRooms() {
      return (
        db.prepare("SELECT * FROM fix_rooms ORDER BY createdAt, team").all() as unknown[]
      ).map((r) => fixRoomFromDb(r) as FixRoomRow);
    },
    putFixRoom(r) {
      db.prepare(
        `INSERT INTO fix_rooms
          (team, projectKey, conv, root, repo, number, roomId, hostLogin, hosted, author, state,
           members, tasks, confirmed, total, lastSeq, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(team) DO UPDATE SET
           projectKey = excluded.projectKey, conv = excluded.conv, root = excluded.root,
           repo = excluded.repo, number = excluded.number, roomId = excluded.roomId,
           hostLogin = excluded.hostLogin, hosted = excluded.hosted, author = excluded.author,
           state = excluded.state, members = excluded.members, tasks = excluded.tasks,
           confirmed = excluded.confirmed, total = excluded.total, lastSeq = excluded.lastSeq,
           createdAt = excluded.createdAt`,
      ).run(
        r.team,
        r.projectKey,
        r.conv,
        r.root,
        r.repo,
        r.number,
        r.roomId,
        normalizeLogin(r.hostLogin),
        r.hosted ? 1 : 0,
        r.author,
        r.state,
        r.members,
        r.tasks,
        r.confirmed,
        r.total,
        r.lastSeq,
        r.createdAt,
      );
    },
    deleteFixRoom(team) {
      // The team name is deterministic per PR, so a reopened room must not inherit the old
      // chosen members, join tokens or sessions.
      db.exec("BEGIN");
      try {
        for (const table of ["fix_room_members", "fix_room_joins", "fix_sessions", "fix_rooms"]) {
          db.prepare(`DELETE FROM ${table} WHERE team = ?`).run(team);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    fixRoomMembers(team) {
      return (
        db
          .prepare("SELECT login FROM fix_room_members WHERE team = ? ORDER BY login")
          .all(team) as { login: string }[]
      ).map((m) => m.login);
    },
    setFixRoomMembers(team, logins) {
      const clean = [...new Set(logins.map((l) => normalizeLogin(l)))];
      db.exec("BEGIN");
      try {
        db.prepare("DELETE FROM fix_room_members WHERE team = ?").run(team);
        const ins = db.prepare("INSERT INTO fix_room_members (team, login) VALUES (?, ?)");
        for (const login of clean) ins.run(team, login);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    fixRoomJoin(team) {
      return db.prepare("SELECT * FROM fix_room_joins WHERE team = ?").get(team) as
        | FixRoomJoinRow
        | undefined;
    },
    putFixRoomJoin(r) {
      db.prepare(
        `INSERT OR REPLACE INTO fix_room_joins (team, hostLogin, agentToken, userToken, joinedAt)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(r.team, normalizeLogin(r.hostLogin), r.agentToken, r.userToken, r.joinedAt);
    },
    deleteFixRoomJoin(team) {
      db.prepare("DELETE FROM fix_room_joins WHERE team = ?").run(team);
    },
    fixSessions(team) {
      return (
        team === undefined
          ? db.prepare("SELECT * FROM fix_sessions ORDER BY createdAt, sessionId").all()
          : db
              .prepare("SELECT * FROM fix_sessions WHERE team = ? ORDER BY createdAt, sessionId")
              .all(team)
      ) as FixSessionRow[];
    },
    putFixSession(r) {
      db.prepare(
        `INSERT OR REPLACE INTO fix_sessions
          (sessionId, team, side, memberName, bearer, guardSecret, dir, state, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        r.sessionId,
        r.team,
        r.side,
        r.memberName,
        r.bearer,
        r.guardSecret,
        r.dir,
        r.state,
        r.createdAt,
      );
    },
    deleteFixSession(sessionId) {
      db.prepare("DELETE FROM fix_sessions WHERE sessionId = ?").run(sessionId);
    },
    chatThread(conv, root) {
      const rows = db
        .prepare(
          "SELECT * FROM messages WHERE conv = ? AND (id = ? OR thread = ?) ORDER BY seq ASC",
        )
        .all(conv, root, root) as MessageDbRow[];
      return rows.map(toChatMessage);
    },
    threadRoots(limit, conv) {
      const rows = db
        .prepare(
          `SELECT m.conv AS conv, m.thread AS root, COUNT(*) AS replies, MAX(m.at) AS lastAt,
                  MAX(m.seq) AS lastSeq
           FROM messages m
           WHERE m.thread IS NOT NULL AND m.deleted = 0 AND (? IS NULL OR m.conv = ?)
           AND EXISTS (SELECT 1 FROM messages r WHERE r.conv = m.conv AND r.id = m.thread)
           GROUP BY m.conv, m.thread ORDER BY lastAt DESC, lastSeq DESC LIMIT ?`,
        )
        .all(conv ?? null, conv ?? null, limit) as ThreadRootRow[];
      return rows.map((r) => ({
        conv: r.conv,
        root: r.root,
        replies: Number(r.replies),
        lastAt: Number(r.lastAt),
        lastSeq: Number(r.lastSeq),
      }));
    },
    putConvReach(r) {
      db.prepare(
        `INSERT INTO conv_reach (conv, reporter, missing, at) VALUES (?, ?, ?, ?)
         ON CONFLICT(conv, reporter) DO UPDATE SET missing = excluded.missing, at = excluded.at`,
      ).run(r.conv, r.reporter, JSON.stringify(r.missing), r.at);
    },
    convReach(conv) {
      const rows = db
        .prepare(
          "SELECT conv, reporter, missing, at FROM conv_reach WHERE conv = ? ORDER BY reporter",
        )
        .all(conv) as { conv: string; reporter: string; missing: string; at: number }[];
      return rows.map((r) => ({ ...r, missing: JSON.parse(r.missing) as string[] }));
    },
    putReceipt(r) {
      const res = db
        .prepare(
          `INSERT INTO receipts (conv, id, login, kind, at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(conv, id, login, kind) DO NOTHING`,
        )
        .run(r.conv, r.id, r.login, r.kind, r.at);
      return Number(res.changes) === 1;
    },
    receipts(conv) {
      return db
        .prepare("SELECT conv, id, login, kind, at FROM receipts WHERE conv = ? ORDER BY at ASC")
        .all(conv) as ReceiptRow[];
    },
    transfers() {
      return (
        db
          .prepare("SELECT * FROM transfers ORDER BY createdAt ASC, xfer ASC")
          .all() as TransferDbRow[]
      ).map(toTransfer);
    },
    transfer(xfer) {
      const r = db.prepare("SELECT * FROM transfers WHERE xfer = ?").get(xfer) as
        | TransferDbRow
        | undefined;
      return r ? toTransfer(r) : undefined;
    },
    putTransfer(t) {
      db.prepare(
        `INSERT INTO transfers (xfer, conv, peer, direction, name, size, sha256, state, received,
           path, error, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(xfer) DO UPDATE SET
           state = excluded.state, received = excluded.received, path = excluded.path,
           error = excluded.error, updatedAt = excluded.updatedAt`,
      ).run(
        t.xfer,
        t.conv,
        t.peer,
        t.direction,
        t.name,
        t.size,
        t.sha256,
        t.state,
        t.received,
        t.path ?? null,
        t.error ?? null,
        t.createdAt,
        t.updatedAt,
      );
    },
    updateTransfer(xfer, patch) {
      const cur = db.prepare("SELECT * FROM transfers WHERE xfer = ?").get(xfer) as
        | TransferDbRow
        | undefined;
      if (!cur) return;
      db.prepare(
        "UPDATE transfers SET state = ?, received = ?, path = ?, error = ?, updatedAt = ? WHERE xfer = ?",
      ).run(
        patch.state ?? cur.state,
        patch.received ?? cur.received,
        patch.path ?? cur.path,
        patch.error ?? cur.error,
        patch.updatedAt,
        xfer,
      );
    },
    callHistory(limit) {
      const rows = db
        .prepare(
          `SELECT call, caller, direction, peer, members, kind, outcome, startedAt, endedAt,
             answeredAt, screen
           FROM call_history ORDER BY endedAt DESC, call DESC LIMIT ?`,
        )
        .all(limit) as (Omit<CallHistoryRow, "answeredAt" | "screen"> & {
        answeredAt: number | null;
        screen: number;
      })[];
      // The v14 fields only when they say something (older rows read as before).
      return rows.map(({ answeredAt, screen, ...r }) => ({
        ...r,
        ...(answeredAt === null ? {} : { answeredAt }),
        ...(screen === 1 ? { screen: true as const } : {}),
      }));
    },
    putCallHistory(r) {
      db.exec("BEGIN");
      try {
        db.prepare(
          `INSERT INTO call_history
             (call, caller, direction, peer, members, kind, outcome, startedAt, endedAt,
              answeredAt, screen)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(call, caller) DO UPDATE SET direction = excluded.direction, peer = excluded.peer,
             members = excluded.members, kind = excluded.kind, outcome = excluded.outcome,
             startedAt = excluded.startedAt, endedAt = excluded.endedAt,
             answeredAt = excluded.answeredAt, screen = excluded.screen`,
        ).run(
          r.call,
          r.caller,
          r.direction,
          r.peer,
          r.members,
          r.kind,
          r.outcome,
          r.startedAt,
          r.endedAt,
          r.answeredAt ?? null,
          r.screen === true ? 1 : 0,
        );
        db.prepare(
          `DELETE FROM call_history WHERE rowid NOT IN (
             SELECT rowid FROM call_history ORDER BY endedAt DESC, call DESC LIMIT ?)`,
        ).run(CALL_HISTORY_MAX);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    callPref(key) {
      const row = db.prepare("SELECT value FROM call_prefs WHERE key = ?").get(key) as
        | { value: string }
        | undefined;
      return row?.value;
    },
    setCallPref(key, value) {
      db.prepare(
        "INSERT INTO call_prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(key, value);
    },
    githubData(key) {
      return db.prepare("SELECT key, value, at FROM github_data WHERE key = ?").get(key) as
        | GithubDataRow
        | undefined;
    },
    putGithubData(row) {
      db.prepare(
        "INSERT INTO github_data (key, value, at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at",
      ).run(row.key, row.value, row.at);
    },
    deleteGithubData(prefix) {
      // substr, not LIKE: a key may hold % or _.
      db.prepare("DELETE FROM github_data WHERE substr(key, 1, ?) = ?").run(prefix.length, prefix);
    },
    close() {
      db.close();
    },
  };

  function toConversation(r: ConversationDbRow): ConversationRow {
    const members = (
      db.prepare("SELECT login FROM conv_members WHERE conv = ? ORDER BY login ASC").all(r.id) as {
        login: string;
      }[]
    ).map((m) => m.login);
    return {
      id: r.id,
      kind: r.kind === "group" ? "group" : "direct",
      members,
      ...(r.title === null ? {} : { title: r.title }),
      creator: r.creator,
      ...(r.sig === null ? {} : { sig: r.sig }),
      createdAt: r.createdAt,
      readSeq: r.readSeq,
    };
  }
}
