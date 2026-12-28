// People chat over PeerLink (collab B1): 1:1 and groups of up to 4, signed
// messages, delivered/read receipts, and the offline outbox (collab-peer's,
// kinds "chat:*" on the `chat` label).
//
// Everything a contact sends is untrusted: frames are size-capped and
// rate-limited per contact, `from` must be the link's own contact (no relays),
// every message and group record must carry a valid signature by that
// contact's device key, and a repeated message id is stored once. Text is
// only ever stored and handed on as data; renderers show it with textContent.
import { createHash, randomBytes } from "node:crypto";
import {
  type ChatOp,
  type ChatOpKind,
  chatPreview,
  parseAttachmentLine,
  type Contact,
  type Conversation,
  chatOpSigData,
  chatThreadSigData,
  isReactionEmoji,
  isRoomMarkerText,
  isTaskText,
  MAX_CLOCK_SKEW_MS,
  MAX_GROUP_MEMBERS,
  MAX_TEXT_BYTES,
  mentionsOf,
  normalizeLogin,
  type PrManualState,
  type RoomMarker,
  parsePrMarker,
  parseRoomMarker,
  parseTaskMessage,
  UNSAFE_NAME_CHARS,
  validateGroup,
  validateIncomingMessage,
  validateIncomingOp,
  validateIncomingReceipt,
  validThreadParent,
} from "@jarvis/core";
import {
  CALL_HISTORY_MAX,
  type ChatMessageRow,
  type CollabStore,
  type ConversationRow,
  type DeviceKey,
  type PeerLink,
  verifySsh,
} from "@jarvis/platform";
import type { PrListFilter, PrView } from "./collab-prs.js";
import type { FixRoomsService } from "./fix-rooms.js";
import type { TaskView, TasksService } from "./collab-tasks.js";
import type { ChatOutboxKind } from "./collab-peer.js";

export type { ChatOutboxKind };
/** collab-peer's outbox, restricted to chat frames (sent on the `chat` label). */
export type ChatOutbox = {
  enqueue(toMbox: string, kind: ChatOutboxKind, payload: string): void;
  /** Drops queued frames of `kind` to `toMbox` that `match` selects (the peer has them). */
  drop(toMbox: string, kind: ChatOutboxKind, match: (payload: string) => boolean): void;
  /** Makes the frames queued to `toMbox` due now. */
  release(toMbox: string): void;
};

/** Clients refetch: the list for `{list:true}`, the list and that conversation for `{conv}`. */
export type ChatUpdate = { conv: string } | { list: true };

export type ChatSummary = {
  id: string;
  kind: "direct" | "group";
  members: string[];
  title?: string;
  creator: string;
  /** Everything unread here: the main feed plus replies in threads I am in. */
  unread: number;
  /** The part of `unread` that is thread replies (a thread's own read mark covers them). */
  threadUnread: number;
  last?: { from: string; at: number; text: string };
  /** Members (other than us) who are not our active contacts: we cannot reach them. */
  unreachable: string[];
  /** Groups we created: members who reported they cannot reach another member ("@x can't
   *  reach @y"). Best effort: as each member last reported it. */
  cantReach: { from: string; to: string }[];
};

export type ChatReactionView = {
  emoji: string;
  count: number;
  /** We are one of them. */
  mine: boolean;
  by: string[];
};

export type ChatMessageView = {
  id: string;
  from: string;
  at: number;
  /** The markup text (chat-markup.ts renders it); "" for a deleted message. */
  text: string;
  mine: boolean;
  /** For our own messages: who has it, and who has read it. */
  delivered: string[];
  read: string[];
  /** A reply in a thread: the thread's first message. */
  thread?: string;
  /** A thread's first message: its replies among the messages returned, and the newest one. */
  replies?: number;
  lastReplyAt?: number;
  repliers?: string[];
  /** A thread's first message: replies in it that I have not read (only for a thread I am in). */
  threadUnread?: number;
  reactions: ChatReactionView[];
  edited: boolean;
  deleted: boolean;
  pinned: boolean;
  /** From someone else, after this side's read mark. */
  unread: boolean;
  /** A thread's first message that links a pull request: tracked as a PR review, or offered
   *  ("Track as PR review"). */
  pr?: PrView;
  /** A reply that is a PR marker (shown as a chip; `text` is its readable line). */
  prMarker?: { kind: "track" | PrManualState };
  /** A thread's first message that is a shared task: its state (title, status, who, waiting). */
  task?: TaskView;
  /** A reply that is a fix-room marker its sender may post (`text` is its readable line). Quiet
   *  ones are the routine syncs a client may fold away. */
  roomMarker?: { kind: RoomMarker["kind"]; quiet: boolean; pushId?: string };
  /** A reply that is a shared-task marker (`text` is its readable line). Quiet ones are the
   *  routine syncs a client may fold away. */
  taskLine?: { quiet: boolean };
};

/** One thread I am in (I started it, replied in it, or was mentioned in it), for the Threads
 *  list. In a 1:1 every thread is mine. */
export type ThreadView = {
  conv: string;
  /** The thread's first message. */
  root: string;
  from: string;
  at: number;
  /** The first message as a short plain line. */
  text: string;
  mine: boolean;
  replies: number;
  unread: number;
  lastReplyAt: number;
  last?: { from: string; at: number; text: string };
  repliers: string[];
  /** The thread tracks a pull request (status, turn, round). */
  pr?: PrView;
};

/** A message waiting to be sent later (local only). */
export type ScheduledView = {
  sid: string;
  conv: string;
  text: string;
  thread?: string;
  sendAt?: number;
  whenOnline?: string;
  createdAt: number;
};

/** What a chat notification may show beside the login: the contact's name, and a preview. */
export type NotifyInfo = { name?: string; preview: string; conv?: string; thread?: string };

/** "@from is typing" in `conv` (ephemeral, never stored). */
export type ChatTyping = { conv: string; from: string; thread?: string };

export type ChatFileHandler = {
  /** A `file-*` frame on the chat label from an active contact (already rate-limited). */
  onFrame(link: PeerLink, from: Contact, msg: Record<string, unknown>): void;
};

export type ChatDeps = {
  store: CollabStore;
  /** The signed-in login; undefined while signed out (chat is idle). */
  self(): string | undefined;
  key(): Promise<DeviceKey>;
  outbox: ChatOutbox;
  now(): number;
  push(update: ChatUpdate): void;
  /** A new message arrived. `info` carries the sender's name and a short plain preview
   *  (chat-ops chatPreview); compose decides whether to show it (collab.messagePreviews). */
  notify(displayLogin: string, info?: NotifyInfo): void;
  /** A new message mentions us. Defaults to notify. */
  notifyMention?(displayLogin: string, info?: NotifyInfo): void;
  /** A read mark moved or was asked for: the Activity log reads its lines too (a thread by its
   *  canonical root; `thread: ""` is the main chat only, none is the whole conversation). */
  readActivity?(input: { conv?: string; thread?: string; threads?: true }): void;
  /** A member is typing (pushed to clients; never stored). */
  typing?(update: ChatTyping): void;
  /** A missed call from a contact arrived (queued while we were offline): it is already in the
   *  call history; tell the windows and notify. */
  missedCall?(from: Contact, at: number, kind: "audio" | "video"): void;
  /** True while we "Appear offline": no typing frames go out (receipts still do). */
  appearOffline?(): boolean;
  /** True while that contact is online ("send when online"). */
  online?(login: string): boolean | Promise<boolean>;
  log?(line: string): void;
  randomId?(): string;
  files?: ChatFileHandler;
  /** PR review threads (collab-prs.ts): the view of a thread's first message, and a hook that
   *  sees every stored message (ours and members'). Late-bound by compose. */
  prs?: {
    forConv(conv: string): (root: string, text: string) => PrView | undefined;
    /** True when it raised a "your turn" alert, so the ordinary message alert is skipped. */
    onMessage(m: {
      conv: string;
      id: string;
      sender: string;
      at: number;
      text: string;
      thread?: string;
    }): boolean;
    /** A message was edited or deleted: a marker may have gone, so the state is derived again. */
    changed(conv: string, id: string, by?: string): void;
  };
  /** Shared todos (collab-tasks.ts): a hook that sees every stored message (ours and members')
   *  and the task view of each thread root. Late-bound by compose. */
  tasks?: Pick<TasksService, "onMessage" | "forConv">;
  /** PR fix rooms (fix-rooms.ts): a hook that sees every stored message (ours and members') and
   *  the room view of a PR thread. Late-bound by compose. */
  fixRooms?: Pick<FixRoomsService, "onMessage" | "isTrusted" | "viewFor"> &
    Partial<Pick<FixRoomsService, "canOpen" | "rejudge">>;
  /** The contact's verified device key (collab-peer: stored, re-checked on GitHub when stale).
   *  Defaults to the stored key. */
  contactKey?(contact: Contact): Promise<string | undefined>;
};

export type ChatService = {
  /** Registers the `chat` label on a contact link. Idempotent; strangers are ignored. */
  attach(link: PeerLink): void;
  list(): ChatSummary[];
  /** The newest `limit` messages; `thread` also brings in that thread's first message and
   *  replies when they are older than the window. */
  messages(input: { conv: string; limit?: number; thread?: string }): ChatMessageView[];
  send(input: {
    conv?: string;
    to?: string;
    text: string;
    thread?: string;
    /** Only the shared-todos service: reply into `thread` even when its first message has been
     *  pruned from the log (the thread signature needs only the id). Every other check stays. */
    allowPrunedRoot?: boolean;
  }): Promise<{ conv: string; id: string }>;
  /** Marks the main feed read; replies in threads stay unread until `markThreadRead`. */
  /** Reads the conversation. `scope: "main"` reads the main chat only (threads keep their own
   *  marks); without it, as an older phone expects, the threads of the conversation are read too. */
  markRead(input: { conv: string; scope?: "main" }): void;
  /** Reads every unread thread at once (one push). */
  markThreadsRead(input: { conv?: string }): void;
  /** Marks one thread's replies read (opening the thread does this). */
  markThreadRead(input: { conv: string; root: string }): void;
  /** The threads I am in, newest activity first, across every conversation (or one). */
  threads(input: { conv?: string; limit?: number }): ThreadView[];
  /** The threads that track a PR (`filter`: whose turn it is, or done), newest activity first. */
  prThreads(input: { filter?: PrListFilter; limit?: number }): ThreadView[];
  /** Adds (`on`) or removes our reaction `emoji` to a message. */
  react(input: { conv: string; id: string; emoji: string; on: boolean }): Promise<void>;
  /** Replaces the text of one of our own messages. */
  edit(input: { conv: string; id: string; text: string }): Promise<void>;
  /** Deletes one of our own messages: a tombstone everywhere. */
  remove(input: { conv: string; id: string }): Promise<void>;
  pin(input: { conv: string; id: string; on: boolean }): Promise<void>;
  /** Tells the members who are connected now that we are typing (throttled). */
  typing(input: { conv: string; thread?: string }): void;
  /** Moves our read mark back to just before message `id` (local only). */
  markUnread(input: { conv: string; id: string }): void;
  /** Stores a message to send at `sendAt`, or when `whenOnline` (a 1:1 only) is online. */
  schedule(input: {
    conv?: string;
    to?: string;
    text: string;
    thread?: string;
    sendAt?: number;
    whenOnline?: boolean;
  }): Promise<{ sid: string; conv: string }>;
  scheduledList(input: { conv: string }): ScheduledView[];
  cancelScheduled(input: { sid: string }): void;
  /** Sends the scheduled messages that are due (compose runs it on a timer). */
  tick(): Promise<void>;
  /** A call to a contact who is offline: a signed "missed call" notice queued in the outbox,
   *  shown in their call history when they are back. Ours records it as unanswered. */
  offlineCall(input: { to: string; kind: "audio" | "video" }): Promise<{ id: string }>;
  createGroup(input: { members: string[]; title?: string }): Promise<{ conv: string }>;
  /** Sets the file-frame handler (collab-files), wired after both exist. */
  setFiles(files: ChatFileHandler): void;
};

/** Inbound frame cap: 16 KiB of text JSON-escaped (up to 6x for control chars) plus fields. */
export const CHAT_FRAME_MAX = 128 * 1024;
export const CHAT_RATE_MAX = 200;
const CHAT_RATE_WINDOW_MS = 60_000;
const NOTIFY_EVERY_MS = 10_000;
const TITLE_MAX = 80;
const PREVIEW_MAX = 120;
const MESSAGES_DEFAULT = 200;
const MESSAGES_MAX = 1000;
const LOG_EVERY_MS = 60_000;
/** Mention notifications per contact per minute; past it a mention notifies like any message. */
export const MENTION_NOTIFY_MAX = 3;
const MENTION_WINDOW_MS = 60_000;
/** Typing frames from one contact about one conversation are shown at most this often. */
const TYPING_RECEIVE_EVERY_MS = 2_000;
/** Distinct emoji one person may have on one message at a time. */
export const REACTIONS_PER_PERSON_MAX = 20;
/** A typing frame goes out at most this often per conversation. */
export const TYPING_EVERY_MS = 3_000;
/** A scheduled time may be at most this far ahead. */
const SCHEDULE_MAX_AHEAD_MS = 366 * 86_400_000;
const SCHEDULED_MAX = 200;

const ID_RE = /^[A-Za-z0-9_-]{22}$/;
/** Ids live in two disjoint spaces: a 1:1 id starts with "d" (derived from the two logins), a
 *  group id with "g" (random). A group can therefore never take over a 1:1 conversation's id. */
const GROUP_ID_RE = /^g[A-Za-z0-9_-]{21}$/;

/** A call placed while the contact was offline, delivered when they are back (beta 5). */
export const missedSigData = (id: string, to: string, at: number, kind: string): string =>
  `jarvis-missed-call-v1\n${id}\n${to}\n${at}\n${kind}`;

export const chatSigData = (conv: string, id: string, at: number, text: string): string =>
  `jarvis-chat-v1\n${conv}\n${id}\n${at}\n${text}`;
export const convSigData = (
  conv: string,
  members: readonly string[],
  title: string,
  creator: string,
): string => `jarvis-chat-conv-v1\n${conv}\n${members.join(",")}\n${title}\n${creator}`;

/** The 1:1 conversation id of two logins: the same on both sides, no record to exchange. */
export function directConvId(a: string, b: string): string {
  const pair = [normalizeLogin(a), normalizeLogin(b)].sort();
  const hash = createHash("sha256")
    .update(`jarvis-dm-v1\n${pair.join("\n")}`)
    .digest("base64url");
  return `d${hash.slice(0, 21)}`;
}

/** A fresh group id: "g" and 21 random base64url characters (126 bits). */
export const newGroupId = (random: string): string => `g${random.slice(-21)}`;
export const isGroupId = (id: string): boolean => GROUP_ID_RE.test(id);

/** At most TITLE_MAX code points (never half a surrogate pair), no unsafe characters. */
export const cleanTitle = (title: string): string =>
  [...title.replace(UNSAFE_NAME_CHARS, "").trim()].slice(0, TITLE_MAX).join("").trim();

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function createChatService(deps: ChatDeps): ChatService {
  const { store } = deps;
  const log = deps.log ?? (() => undefined);
  const randomId = deps.randomId ?? (() => randomBytes(16).toString("base64url"));
  let files = deps.files;
  const attached = new WeakSet<PeerLink>();
  const rate = new Map<string, { start: number; count: number }>();
  const lastNotify = new Map<string, number>();
  /** The newest live link per contact mailbox: typing goes only where a link already is. */
  const liveLinks = new Map<string, PeerLink>();
  const lastTyping = new Map<string, number>();
  const mentionTimes = new Map<string, number[]>();
  const typingSeen = new Map<string, number>();
  let ticking = false;
  const lastLog = new Map<string, number>();
  const logLimited = (key: string, line: string): void => {
    const t = deps.now();
    const last = lastLog.get(key);
    if (last !== undefined && t - last < LOG_EVERY_MS) return;
    lastLog.set(key, t);
    if (lastLog.size > 200) lastLog.delete(lastLog.keys().next().value as string);
    log(line);
  };

  const selfLogin = (): string | undefined => {
    const s = deps.self();
    return s === undefined ? undefined : normalizeLogin(s);
  };
  const requireSelf = (): string => {
    const s = selfLogin();
    if (!s) throw new Error("Sign in to chat");
    return s;
  };
  const activeContact = (login: string): Contact | undefined => {
    const c = store.contact(login);
    return c?.state === "active" ? c : undefined;
  };
  const activeByMbox = (mbox: string): Contact | undefined =>
    store.contacts().find((c) => c.mbox === mbox && c.state === "active");
  const toCore = (c: ConversationRow): Conversation => ({
    id: c.id,
    members: c.members,
    ...(c.title ? { title: c.title } : {}),
    creator: c.creator,
  });

  /** The direct conversation with `other`, created on first use. Undefined when that id is taken
   *  by something else (it never is, short of a hash collision or a hostile group record). */
  function ensureDirect(self: string, other: string): ConversationRow | undefined {
    const id = directConvId(self, other);
    const existing = store.conversation(id);
    if (existing) {
      const pair = [self, other].sort();
      const same =
        existing.kind === "direct" &&
        existing.members.length === 2 &&
        existing.members.every((m, i) => m === pair[i]);
      return same ? existing : undefined;
    }
    store.putConversation({
      id,
      kind: "direct",
      members: [self, other].sort(),
      creator: "",
      createdAt: deps.now(),
      readSeq: 0,
    });
    deps.push({ list: true });
    return store.conversation(id);
  }

  function rateOk(login: string): boolean {
    const now = deps.now();
    let r = rate.get(login);
    if (!r || now - r.start >= CHAT_RATE_WINDOW_MS) {
      r = { start: now, count: 0 };
      rate.set(login, r);
    }
    r.count++;
    return r.count <= CHAT_RATE_MAX;
  }

  const sendLive = (link: PeerLink, frame: Record<string, unknown>): void => {
    try {
      link.channel("chat").send(JSON.stringify(frame));
    } catch {
      // The link is going away; the sender repeats and is answered next time.
    }
  };

  const keyOf = async (c: Contact): Promise<string | undefined> =>
    deps.contactKey ? deps.contactKey(c) : store.contactKey(c.login);

  /** Cheap synchronous gate before a frame is queued: an active contact, the rate, the size. */
  function admit(link: PeerLink, text: string): boolean {
    const from = activeByMbox(link.remote.mbox);
    if (!from) return false;
    if (!rateOk(from.login)) {
      logLimited(`rate:${from.login}`, `collab chat: ${from.login} is over the rate limit`);
      return false;
    }
    return text.length <= CHAT_FRAME_MAX;
  }

  async function handle(link: PeerLink, text: string): Promise<void> {
    const self = selfLogin();
    if (!self) return;
    const from = activeByMbox(link.remote.mbox);
    if (!from) return;
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!isObject(msg)) return;
    switch (msg.t) {
      case "msg":
        return onMessage(link, from, self, msg, await keyOf(from));
      case "rcpt":
        return onReceipt(from, self, msg);
      case "conv":
        return onConv(link, from, self, msg, await keyOf(from));
      case "conv-ack":
        if (typeof msg.conv === "string" && ID_RE.test(msg.conv)) {
          const conv = msg.conv;
          deps.outbox.drop(from.mbox, "chat:conv", (p) => convOf(p) === conv);
          // It has the group now: messages to it that it dropped before need not wait out
          // their back-off.
          deps.outbox.release(from.mbox);
        }
        return;
      case "conv-reach":
        return onConvReach(from, self, msg);
      case "op":
        return onOp(link, from, msg, await keyOf(from));
      case "op-ack":
        if (typeof msg.id === "string" && ID_RE.test(msg.id)) {
          const id = msg.id;
          deps.outbox.drop(from.mbox, "chat:op", (p) => parseFrame(p)?.id === id);
        }
        return;
      case "typing":
        return onTyping(from, self, msg);
      case "missed":
        return onMissed(link, from, self, msg, await keyOf(from));
      case "missed-ack":
        if (typeof msg.id === "string" && ID_RE.test(msg.id)) {
          const id = msg.id;
          deps.outbox.drop(from.mbox, "chat:missed", (p) => parseFrame(p)?.id === id);
        }
        return;
      default:
        if (typeof msg.t === "string" && msg.t.startsWith("file-")) files?.onFrame(link, from, msg);
    }
  }

  function onMessage(
    link: PeerLink,
    from: Contact,
    self: string,
    msg: Record<string, unknown>,
    key: string | undefined,
  ): void {
    // From the link's own contact only: nobody speaks for someone else.
    if (typeof msg.from !== "string" || normalizeLogin(msg.from) !== from.login) return;
    if (typeof msg.conv !== "string" || !ID_RE.test(msg.conv)) return;
    const stored = store.conversation(msg.conv);
    const direct = directConvId(self, from.login);
    // Our 1:1 with them may not exist yet: check against what it would be, and create it only
    // once the message is valid and signed.
    const target: Conversation | undefined = stored
      ? toCore(stored)
      : msg.conv === direct
        ? { id: direct, members: [self, from.login].sort(), creator: "" }
        : undefined;
    const checked = validateIncomingMessage(msg, {
      self,
      ...(target ? { conv: target } : {}),
      now: deps.now(),
    });
    if (!checked.ok) return;
    const m = checked.msg;
    if (
      typeof msg.sig !== "string" ||
      !key ||
      !verifySsh(key, chatSigData(m.conv, m.id, m.at, m.text), msg.sig)
    ) {
      logLimited(
        `sig:${from.login}`,
        `collab chat: dropped a message from ${from.login} with a bad signature`,
      );
      return;
    }
    // A reply carries its thread parent with its own signature (older peers ignore both).
    let thread: string | undefined;
    if (msg.thread !== undefined) {
      if (
        !validThreadParent(msg.thread, m.id) ||
        typeof msg.tsig !== "string" ||
        !verifySsh(key, chatThreadSigData(m.conv, m.id, msg.thread), msg.tsig)
      ) {
        return;
      }
      // Threads are one level deep: a reply to a reply belongs to the first message's thread.
      thread = store.chatMessage(m.conv, msg.thread)?.thread ?? msg.thread;
    }
    const conv = stored ?? ensureDirect(self, from.login);
    if (!conv) return;
    const fresh = store.putChatMessage({
      conv: m.conv,
      id: m.id,
      sender: m.from,
      at: m.at,
      text: m.text,
      sig: msg.sig,
      receivedAt: deps.now(),
      ...(thread === undefined ? {} : { thread }),
    });
    // A repeat too: our earlier receipt may have been lost, and it keeps the sender retrying.
    sendLive(link, { t: "rcpt", conv: m.conv, id: m.id, kind: "delivered", at: deps.now() });
    if (!fresh) return;
    const taskLine = taskHook({
      conv: m.conv,
      id: m.id,
      sender: m.from,
      at: m.at,
      text: m.text,
      ...(thread === undefined ? {} : { thread }),
    });
    deps.push({ conv: m.conv });
    // A task line is announced by the tasks service (deps.loud), when it needs me.
    if (taskLine) return;
    // A room marker acts and notifies (or stays quiet) through the fix-room service.
    if (
      fixRoomHook({
        conv: m.conv,
        id: m.id,
        sender: m.from,
        at: m.at,
        text: m.text,
        ...(thread === undefined ? {} : { thread }),
      })
    ) {
      return;
    }
    const turnAlert = deps.prs?.onMessage({
      conv: m.conv,
      id: m.id,
      sender: m.from,
      at: m.at,
      text: m.text,
      ...(thread === undefined ? {} : { thread }),
    });
    // The "your turn" alert already told me about this one.
    if (turnAlert === true) return;
    const now = deps.now();
    const last = lastNotify.get(from.login);
    // A mention notifies as one, up to MENTION_NOTIFY_MAX a minute per contact; anything else
    // (and mentions past that) at most every 10 s per contact.
    // An attachment's message is announced by its file offer's own notification.
    if (parseAttachmentLine(m.text.trim()) !== undefined) return;
    // A reply in a group thread I am not part of is not mine to hear about.
    if (thread !== undefined && !involvedIn(store.conversation(m.conv), thread, self)) {
      return;
    }
    const info: NotifyInfo = {
      ...(from.name === undefined ? {} : { name: from.name }),
      preview: chatPreview(m.text),
      conv: m.conv,
      ...(thread === undefined ? {} : { thread }),
    };
    const recent = (mentionTimes.get(from.login) ?? []).filter((t) => now - t < MENTION_WINDOW_MS);
    if (mentionsOf(m.text).includes(self) && recent.length < MENTION_NOTIFY_MAX) {
      recent.push(now);
      mentionTimes.set(from.login, recent);
      if (mentionTimes.size > 200) mentionTimes.delete(mentionTimes.keys().next().value as string);
      lastNotify.set(from.login, now);
      (deps.notifyMention ?? deps.notify)(from.displayLogin, info);
    } else if (last === undefined || now - last >= NOTIFY_EVERY_MS) {
      lastNotify.set(from.login, now);
      deps.notify(from.displayLogin, info);
    }
  }

  /** Shared todos see a stored message: a task line is quiet (marked in the store) unless the
   *  service says it needs me. Never throws; true when the message was a task line (the normal
   *  notify path is skipped). Stored first: the ownership replay re-reads the thread. */
  function taskHook(m: {
    conv: string;
    id: string;
    sender: string;
    at: number;
    text: string;
    thread?: string;
  }): boolean {
    if (deps.tasks === undefined || !isTaskText(m.text)) return false;
    try {
      const r = deps.tasks.onMessage(m);
      if (r.quiet) store.setChatQuiet(m.conv, m.id, true);
      return r.handled;
    } catch (e) {
      log(`collab chat: task hook failed: ${e instanceof Error ? e.message : "error"}`);
      // A task line is sync noise even when the service broke: never a notification.
      try {
        store.setChatQuiet(m.conv, m.id, true);
      } catch {}
      return true;
    }
  }

  /** Fix rooms see a stored message: a marker from someone trusted for its kind acts, and its
   *  quiet kinds are marked in the store. Never throws; true when the message was such a marker
   *  (the normal notify path is skipped). Anything else is plain text. */
  function fixRoomHook(m: {
    conv: string;
    id: string;
    sender: string;
    at: number;
    text: string;
    thread?: string;
  }): boolean {
    if (deps.fixRooms === undefined || m.thread === undefined || !isRoomMarkerText(m.text)) {
      return false;
    }
    try {
      const r = deps.fixRooms.onMessage(m);
      if (r.quiet) store.setChatQuiet(m.conv, m.id, true);
      return r.handled;
    } catch (e) {
      log(`collab chat: fix-room hook failed: ${e instanceof Error ? e.message : "error"}`);
      // A room marker is sync noise even when the service broke: never a notification.
      try {
        store.setChatQuiet(m.conv, m.id, true);
      } catch {}
      return true;
    }
  }

  /** A new reaction past REACTIONS_PER_PERSON_MAX on one message, by one person. */
  function overReactionCap(o: ChatOp): boolean {
    if (o.op !== "react") return false;
    const mine = store.reactions(o.conv).filter((r) => r.id === o.target && r.login === o.from);
    return !mine.some((r) => r.emoji === o.value) && mine.length >= REACTIONS_PER_PERSON_MAX;
  }

  /** Applies a stored op (ours or a member's) to the store; true when something changed. */
  function applyOp(o: ChatOp): boolean {
    switch (o.op) {
      case "react":
      case "unreact":
        return store.putReaction({
          conv: o.conv,
          id: o.target,
          login: o.from,
          emoji: o.value,
          active: o.op === "react",
          at: o.at,
        });
      case "edit":
        // A task or room marker is state, not text: it never changes by an edit (nor becomes one).
        if (
          isTaskText(o.value) ||
          isTaskText(store.chatMessage(o.conv, o.target)?.text ?? "") ||
          isRoomMarkerText(o.value) ||
          isRoomMarkerText(store.chatMessage(o.conv, o.target)?.text ?? "") ||
          parsePrMarker(o.value) !== undefined ||
          parsePrMarker(store.chatMessage(o.conv, o.target)?.text ?? "") !== undefined
        ) {
          return false;
        }
        return store.editChatMessage(o.conv, o.target, o.value, o.at);
      case "delete":
        return store.deleteChatMessage(o.conv, o.target, o.at);
      case "pin":
      case "unpin":
        return store.putPin({
          conv: o.conv,
          id: o.target,
          active: o.op === "pin",
          by: o.from,
          at: o.at,
        });
    }
  }

  function onOp(
    link: PeerLink,
    from: Contact,
    msg: Record<string, unknown>,
    key: string | undefined,
  ): void {
    // From the link's own contact only, about a conversation we have.
    if (typeof msg.from !== "string" || normalizeLogin(msg.from) !== from.login) return;
    if (typeof msg.conv !== "string" || !ID_RE.test(msg.conv)) return;
    if (typeof msg.target !== "string" || !ID_RE.test(msg.target)) return;
    const stored = store.conversation(msg.conv);
    if (!stored) return;
    const target = store.chatMessage(msg.conv, msg.target);
    const checked = validateIncomingOp(msg, {
      conv: toCore(stored),
      now: deps.now(),
      ...(target ? { target: { sender: target.sender, deleted: target.deleted === true } } : {}),
    });
    const ack = (): void => sendLive(link, { t: "op-ack", conv: msg.conv, id: msg.id });
    if (!checked.ok) {
      // Not here yet: no ack, so the sender tries again later (after the message itself).
      if (checked.reason === "unknown-target" && !target) return;
      // Never acceptable (not the author, a bad emoji …): acked so it is not sent again.
      if (checked.reason !== "malformed") ack();
      logLimited(`op:${from.login}`, `collab chat: refused an op from ${from.login}`);
      return;
    }
    const o = checked.op;
    if (typeof msg.sig !== "string" || !key || !verifySsh(key, chatOpSigData(o), msg.sig)) {
      logLimited(
        `sig:${from.login}`,
        `collab chat: dropped an op from ${from.login} with a bad signature`,
      );
      return;
    }
    // Past the cap it is acked (so it is not sent again) and not applied.
    const changed = overReactionCap(o) ? false : applyOp(o);
    ack();
    if (changed) {
      deps.push({ conv: o.conv });
      if (o.op === "edit" || o.op === "delete") deps.prs?.changed(o.conv, o.target, o.from);
    }
  }

  function onMissed(
    link: PeerLink,
    from: Contact,
    self: string,
    msg: Record<string, unknown>,
    key: string | undefined,
  ): void {
    const { id, to, at, kind, sig } = msg;
    if (typeof msg.from !== "string" || normalizeLogin(msg.from) !== from.login) return;
    if (typeof id !== "string" || !ID_RE.test(id)) return;
    if (typeof to !== "string" || normalizeLogin(to) !== self) return;
    if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) return;
    if (at > deps.now() + MAX_CLOCK_SKEW_MS) return;
    if (kind !== "audio" && kind !== "video") return;
    if (typeof sig !== "string" || !key || !verifySsh(key, missedSigData(id, to, at, kind), sig)) {
      logLimited(`sig:${from.login}`, `collab chat: dropped a missed call from ${from.login}`);
      return;
    }
    sendLive(link, { t: "missed-ack", id });
    // Stored once: a repeat (our ack was lost) changes nothing and notifies nobody.
    if (store.callHistory(CALL_HISTORY_MAX).some((r) => r.call === id && r.caller === from.login)) {
      return;
    }
    store.putCallHistory({
      call: id,
      caller: from.login,
      direction: "in",
      peer: from.login,
      members: [from.login, self].sort().join(","),
      kind,
      outcome: "missed",
      startedAt: at,
      endedAt: at,
    });
    deps.missedCall?.(from, at, kind);
  }

  function onTyping(from: Contact, self: string, msg: Record<string, unknown>): void {
    if (typeof msg.conv !== "string" || !ID_RE.test(msg.conv)) return;
    const c = store.conversation(msg.conv);
    if (!c?.members.includes(from.login) || from.login === self) return;
    // At most one shown per contact and conversation every 2 s, whatever they send.
    // `thread` is the thread root's id when they type a reply (older peers send none: main chat).
    const thread =
      typeof msg.thread === "string" && ID_RE.test(msg.thread) ? msg.thread : undefined;
    // A thread we do not hold is not shown (it would also let made-up ids dodge the limit below).
    if (thread !== undefined && store.chatMessage(c.id, thread) === undefined) return;
    const k = `${from.login}\n${c.id}\n${thread ?? ""}`;
    const now = deps.now();
    const seen = typingSeen.get(k);
    if (seen !== undefined && now - seen < TYPING_RECEIVE_EVERY_MS) return;
    typingSeen.set(k, now);
    if (typingSeen.size > 200) typingSeen.delete(typingSeen.keys().next().value as string);
    deps.typing?.({
      conv: msg.conv,
      from: from.login,
      ...(thread === undefined ? {} : { thread }),
    });
  }

  function onReceipt(from: Contact, self: string, msg: Record<string, unknown>): void {
    if (typeof msg.conv !== "string" || !ID_RE.test(msg.conv)) return;
    const conv = store.conversation(msg.conv);
    const checked = validateIncomingReceipt(
      { ...msg, by: from.login },
      { self, ...(conv ? { conv: toCore(conv) } : {}), now: deps.now() },
    );
    if (!checked.ok) return;
    const r = checked.receipt;
    // Receipts are only about our own messages.
    if (store.chatMessage(r.conv, r.id)?.sender !== self) return;
    const kinds = r.kind === "read" ? (["delivered", "read"] as const) : (["delivered"] as const);
    let changed = false;
    for (const kind of kinds) {
      if (store.putReceipt({ conv: r.conv, id: r.id, login: r.by, kind, at: r.at })) changed = true;
    }
    deps.outbox.drop(from.mbox, "chat:msg", (p) => {
      const x = parseFrame(p);
      return x?.conv === r.conv && x.id === r.id;
    });
    if (changed) deps.push({ conv: r.conv });
  }

  function onConv(
    link: PeerLink,
    from: Contact,
    self: string,
    msg: Record<string, unknown>,
    key: string | undefined,
  ): void {
    const { conv, members, title, creator, sig } = msg;
    // A group id is random and in its own id space: never a 1:1 id (ours or anyone's).
    if (typeof conv !== "string" || !isGroupId(conv)) return;
    if (!Array.isArray(members) || members.length > MAX_GROUP_MEMBERS) return;
    if (!members.every((m): m is string => typeof m === "string")) return;
    if (typeof title !== "string" || title.length > TITLE_MAX * 4) return;
    if (typeof creator !== "string" || typeof sig !== "string") return;
    // Only the creator announces a group, and only to its members.
    if (normalizeLogin(creator) !== from.login || creator !== from.login) return;
    if (!validateGroup(members, self).ok || !members.includes(creator)) return;
    if (!key || !verifySsh(key, convSigData(conv, members, title, creator), sig)) {
      logLimited(
        `sig:${from.login}`,
        `collab chat: dropped a group from ${from.login} with a bad signature`,
      );
      return;
    }
    const sorted = [...members].sort();
    const clean = cleanTitle(title);
    const existing = store.conversation(conv);
    if (existing) {
      const same =
        existing.kind === "group" &&
        existing.creator === creator &&
        (existing.title ?? "") === clean &&
        existing.members.length === sorted.length &&
        existing.members.every((m, i) => m === sorted[i]);
      if (same) ackGroup(link, existing);
      return;
    }
    store.putConversation({
      id: conv,
      kind: "group",
      members: sorted,
      ...(clean ? { title: clean } : {}),
      creator,
      sig,
      createdAt: deps.now(),
      readSeq: 0,
    });
    const row = store.conversation(conv);
    if (row) ackGroup(link, row);
    deps.push({ list: true });
    deps.fixRooms?.rejudge?.(conv);
  }

  /** Tells the creator we have the group (it stops re-sending it and releases what it queued
   *  for us), and which other members we cannot reach (they are not our contacts). */
  function ackGroup(link: PeerLink, c: ConversationRow): void {
    const self = selfLogin();
    sendLive(link, { t: "conv-ack", conv: c.id });
    const missing = c.members.filter((m) => m !== self && m !== c.creator && !activeContact(m));
    sendLive(link, { t: "conv-reach", conv: c.id, missing });
  }

  function onConvReach(from: Contact, self: string, msg: Record<string, unknown>): void {
    const { conv, missing } = msg;
    if (typeof conv !== "string" || !isGroupId(conv)) return;
    const c = store.conversation(conv);
    // Only about a group we created, only from one of its members, only about the others.
    if (c?.kind !== "group" || c.creator !== self || !c.members.includes(from.login)) return;
    if (!Array.isArray(missing) || missing.length > MAX_GROUP_MEMBERS) return;
    const others = c.members.filter((m) => m !== from.login && m !== self);
    if (!missing.every((m): m is string => typeof m === "string" && others.includes(m))) return;
    const clean = [...new Set(missing)].sort();
    const before = store.convReach(conv).find((r) => r.reporter === from.login)?.missing ?? [];
    store.putConvReach({ conv, reporter: from.login, missing: clean, at: deps.now() });
    if (before.join(",") !== clean.join(",")) deps.push({ list: true });
  }

  const parseFrame = (payload: string): { conv?: unknown; id?: unknown } | undefined => {
    try {
      const x = JSON.parse(payload) as unknown;
      return isObject(x) ? x : undefined;
    } catch {
      return undefined;
    }
  };
  const convOf = (payload: string): unknown => parseFrame(payload)?.conv;

  /** Who has our message `m`, and who has read it (a read receipt covers everything we sent up
   *  to it, in our own order of sending: our local `seq`). */
  function receiptView(conv: string, rows: ChatMessageRow[]) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    const seqOf = new Map(rows.map((r) => [r.id, r.seq]));
    // The main chat and each thread have their own read mark, so a receipt covers only the
    // messages of its own scope (a thread's root, or "main").
    const rootHeld = new Map<string, boolean>();
    const scopeOf = (m: ChatMessageRow): string => {
      if (m.thread === undefined) return "main";
      let held = rootHeld.get(m.thread);
      if (held === undefined) {
        held = byId.has(m.thread) || store.chatMessage(conv, m.thread) !== undefined;
        rootHeld.set(m.thread, held);
      }
      return held ? m.thread : "main";
    };
    const delivered = new Map<string, Set<string>>();
    const readUpTo = new Map<string, number>();
    for (const r of store.receipts(conv)) {
      if (r.kind === "delivered") {
        const s = delivered.get(r.id) ?? new Set<string>();
        s.add(r.login);
        delivered.set(r.id, s);
      } else {
        const row = byId.get(r.id) ?? store.chatMessage(conv, r.id);
        const seq = seqOf.get(r.id) ?? row?.seq;
        if (seq !== undefined && row !== undefined) {
          const key = `${r.login}\n${scopeOf(row)}`;
          readUpTo.set(key, Math.max(readUpTo.get(key) ?? 0, seq));
        }
      }
    }
    return (m: ChatMessageRow): { delivered: string[]; read: string[] } => {
      const scope = scopeOf(m);
      const read = [...readUpTo]
        .filter(([key, seq]) => key.endsWith(`\n${scope}`) && seq >= m.seq)
        .map(([key]) => key.slice(0, key.indexOf("\n")));
      const has = new Set([...(delivered.get(m.id) ?? []), ...read]);
      return { delivered: [...has].sort(), read: read.sort() };
    };
  }

  function fanOut(
    conv: ConversationRow,
    self: string,
    kind: ChatOutboxKind,
    payload: string,
  ): void {
    for (const m of conv.members) {
      if (m === self) continue;
      const c = activeContact(m);
      if (c) deps.outbox.enqueue(c.mbox, kind, payload);
    }
  }

  /** Our own op on a message of `conv`: checked like a member's, applied here, then queued to
   *  every other member (`chat:op`, dropped when they ack it). */
  async function ownOp(convId: string, target: string, op: ChatOpKind, value: string) {
    const self = requireSelf();
    const conv = store.conversation(convId);
    if (!conv) throw new Error("No such conversation");
    const m = store.chatMessage(conv.id, target);
    if (!m) throw new Error("No such message");
    if (m.deleted && op !== "delete") throw new Error("That message was deleted");
    if (op === "edit" && (isTaskText(m.text) || isTaskText(value))) {
      throw new Error("A shared task's message cannot be edited");
    }
    if (op === "edit" && (isRoomMarkerText(m.text) || isRoomMarkerText(value ?? ""))) {
      throw new Error("A fix room's message cannot be edited");
    }
    if (
      op === "edit" &&
      (parsePrMarker(m.text) !== undefined || parsePrMarker(value ?? "") !== undefined)
    ) {
      throw new Error("A PR marker cannot be edited");
    }
    if ((op === "edit" || op === "delete") && m.sender !== self) {
      throw new Error("Only the author can do that");
    }
    const key = await deps.key();
    // An edit is newer than the message and than its last edit, whatever the clock says.
    const at =
      op === "edit" || op === "delete"
        ? Math.max(deps.now(), (m.editedAt ?? m.at) + 1)
        : deps.now();
    const o: ChatOp = { id: randomId(), conv: conv.id, from: self, at, op, target, value };
    const checked = validateIncomingOp(o, {
      conv: toCore(conv),
      now: deps.now(),
      target: { sender: m.sender, deleted: m.deleted === true },
    });
    if (!checked.ok) throw new Error(`Invalid (${checked.reason})`);
    if (overReactionCap(o)) throw new Error("Too many reactions");
    const sig = key.sign(chatOpSigData(o));
    applyOp(o);
    fanOut(conv, self, "chat:op", JSON.stringify({ t: "op", ...o, sig }));
    deps.push({ conv: conv.id });
    if (op === "edit" || op === "delete") deps.prs?.changed(conv.id, target, self);
  }

  /** The conversation a send names: `to` (a contact, 1:1 created on first use) or `conv`. */
  function targetConv(self: string, convId: string | undefined, to: string | undefined) {
    let conv: ConversationRow | undefined;
    if (to !== undefined) {
      const other = normalizeLogin(to);
      if (other === self || !activeContact(other)) throw new Error("Not a contact");
      conv = ensureDirect(self, other);
    } else if (convId !== undefined) {
      conv = store.conversation(convId);
    }
    if (!conv) throw new Error("No such conversation");
    return conv;
  }

  const checkText = (text: unknown): string => {
    if (typeof text !== "string" || text.trim() === "") throw new Error("Message is empty");
    if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) throw new Error("Message is too long");
    return text;
  };

  /** The thread a reply joins: an existing message of `conv`, flattened to its thread's root. */
  function threadRoot(
    conv: string,
    parent: string | undefined,
    allowPruned = false,
  ): string | undefined {
    if (parent === undefined) return undefined;
    if (typeof parent !== "string" || !ID_RE.test(parent)) throw new Error("No such thread");
    const p = store.chatMessage(conv, parent);
    if (!p) {
      if (allowPruned) return parent;
      throw new Error("No such thread");
    }
    return p.thread ?? p.id;
  }

  /** Whether I am in a thread: any thread of a 1:1, else one I wrote the first message of or
   *  replied in, or where someone mentioned me. */
  function involvedIn(conv: ConversationRow | undefined, root: string, self: string): boolean {
    if (conv === undefined) return false;
    if (conv.kind === "direct") return true;
    return store
      .chatThread(conv.id, root)
      .some((m) => m.sender === self || (m.deleted !== true && mentionsOf(m.text).includes(self)));
  }

  /** Unread replies per thread of `conv`, over the threads I am in. */
  function threadUnreadOf(conv: ConversationRow, self: string): Map<string, number> {
    const out = new Map<string, number>();
    const involved = new Map<string, boolean>();
    for (const m of store.unreadThreadMessages(conv.id, self)) {
      const root = m.thread;
      if (root === undefined) continue;
      // A routine room or task line is no badge: it never counts as an unread reply.
      if (m.quiet === true) continue;
      let inv = involved.get(root);
      if (inv === undefined) {
        inv = involvedIn(conv, root, self);
        involved.set(root, inv);
      }
      if (inv) out.set(root, (out.get(root) ?? 0) + 1);
    }
    return out;
  }

  /** One read receipt per sender, for its newest message in its own order (its `at` is
   *  monotonic per conversation): the sender takes it as covering the ones before. */
  function sendReadReceipts(conv: string, unread: readonly ChatMessageRow[]): void {
    const latest = new Map<string, ChatMessageRow>();
    for (const m of unread) {
      const prev = latest.get(m.sender);
      if (!prev || m.at > prev.at || (m.at === prev.at && m.id > prev.id)) latest.set(m.sender, m);
    }
    for (const [sender, m] of latest) {
      const contact = activeContact(sender);
      if (!contact) continue;
      deps.outbox.enqueue(
        contact.mbox,
        "chat:rcpt",
        JSON.stringify({ t: "rcpt", conv, id: m.id, kind: "read", at: deps.now() }),
      );
    }
  }

  /** Reads every thread of `conv` that has unread replies; true when any moved. */
  function readAllThreads(self: string, conv: string): boolean {
    const roots = new Set<string>();
    for (const m of store.unreadThreadMessages(conv, self))
      if (m.thread !== undefined) roots.add(m.thread);
    let moved = false;
    for (const root of roots) if (readThread(self, conv, root)) moved = true;
    return moved;
  }

  /** Reads every reply of one thread; false when there was nothing unread. */
  function readThread(self: string, conv: string, root: string): boolean {
    const rows = store.chatThread(conv, root);
    const unread = store.unreadThreadMessages(conv, self).filter((m) => m.thread === root);
    if (unread.length > 0) sendReadReceipts(conv, unread);
    const top = Math.max(0, ...rows.map((m) => m.seq));
    const before = store.threadReads(conv)[root] ?? 0;
    if (top <= before) return false;
    store.setThreadReadSeq(conv, root, top);
    return true;
  }

  async function sendNow(
    self: string,
    conv: ConversationRow,
    text: string,
    thread: string | undefined,
    fixedId?: string,
  ): Promise<{ conv: string; id: string }> {
    const key = await deps.key();
    const [prev] = store.chatMessages(conv.id, 1);
    // Monotonic per conversation, so our own messages keep their order on every side.
    const at = Math.max(deps.now(), (prev?.at ?? 0) + 1);
    const id = fixedId ?? randomId();
    const sig = key.sign(chatSigData(conv.id, id, at, text));
    const tsig =
      thread === undefined ? undefined : key.sign(chatThreadSigData(conv.id, id, thread));
    store.putChatMessage({
      conv: conv.id,
      id,
      sender: self,
      at,
      text,
      sig,
      receivedAt: deps.now(),
      ...(thread === undefined ? {} : { thread }),
    });
    const frame = {
      t: "msg",
      id,
      conv: conv.id,
      from: self,
      at,
      text,
      sig,
      ...(thread === undefined ? {} : { thread, tsig }),
    };
    fanOut(conv, self, "chat:msg", JSON.stringify(frame));
    taskHook({
      conv: conv.id,
      id,
      sender: self,
      at,
      text,
      ...(thread === undefined ? {} : { thread }),
    });
    deps.push({ conv: conv.id });
    const ownRoomLine = fixRoomHook({
      conv: conv.id,
      id,
      sender: self,
      at,
      text,
      ...(thread === undefined ? {} : { thread }),
    });
    if (!ownRoomLine) {
      deps.prs?.onMessage({
        conv: conv.id,
        id,
        sender: self,
        at,
        text,
        ...(thread === undefined ? {} : { thread }),
      });
    }
    return { conv: conv.id, id };
  }

  return {
    attach(link) {
      if (link.remote.stranger || attached.has(link)) return;
      let channel: ReturnType<PeerLink["channel"]>;
      try {
        channel = link.channel("chat");
      } catch {
        return;
      }
      attached.add(link);
      const mbox = link.remote.mbox;
      liveLinks.set(mbox, link);
      try {
        link.onClose(() => {
          if (liveLinks.get(mbox) === link) liveLinks.delete(mbox);
        });
      } catch {
        // A link without close events is replaced by the next attach.
      }
      // One frame at a time per link: a key lookup must not reorder messages.
      let chain: Promise<void> = Promise.resolve();
      channel.onMessage((text) => {
        if (!admit(link, text)) return;
        chain = chain
          .then(() => handle(link, text))
          .catch((e: unknown) => {
            logLimited("chat-error", `collab chat: ${e instanceof Error ? e.message : "error"}`);
          });
      });
    },

    list() {
      const self = selfLogin();
      if (!self) return [];
      return store.conversations().map((c) => {
        // Quiet task syncs are not the preview.
        const last = store.lastChatMessage(c.id);
        let threadUnread = 0;
        for (const n of threadUnreadOf(c, self).values()) threadUnread += n;
        return {
          id: c.id,
          kind: c.kind,
          members: c.members,
          ...(c.title ? { title: c.title } : {}),
          creator: c.creator,
          unread: store.unreadCount(c.id, self) + threadUnread,
          threadUnread,
          ...(last
            ? {
                last: {
                  from: last.sender,
                  at: last.at,
                  // The list's preview: plain, a GIF as "GIF", a file by its label.
                  text: chatPreview(last.text).slice(0, PREVIEW_MAX),
                },
              }
            : {}),
          unreachable: c.members.filter((m) => m !== self && !activeContact(m)),
          cantReach:
            c.kind === "group" && c.creator === self
              ? store
                  .convReach(c.id)
                  .filter((r) => c.members.includes(r.reporter))
                  .flatMap((r) => r.missing.map((to) => ({ from: r.reporter, to })))
              : [],
        };
      });
    },

    messages({ conv, limit, thread: wanted }) {
      const self = selfLogin();
      const convRow = store.conversation(conv);
      if (!self || !convRow) return [];
      const n = Math.max(1, Math.min(MESSAGES_MAX, Math.floor(limit ?? MESSAGES_DEFAULT)));
      let rows = store.chatMessages(conv, n);
      if (typeof wanted === "string" && ID_RE.test(wanted) && store.chatMessage(conv, wanted)) {
        // An old thread (opened from the Threads list or a notification) outside the window.
        const have = new Set(rows.map((r) => r.id));
        const extra = store.chatThread(conv, wanted).filter((r) => !have.has(r.id));
        rows = [...extra, ...rows].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
      }
      const view = receiptView(conv, rows);
      const readSeq = convRow.readSeq;
      const threadReads = store.threadReads(conv);
      const rootHeld = new Map<string, boolean>();
      const held = (root: string): boolean => {
        let v = rootHeld.get(root);
        if (v === undefined) {
          v = store.chatMessage(conv, root) !== undefined;
          rootHeld.set(root, v);
        }
        return v;
      };
      const threadUnread = threadUnreadOf(convRow, self);
      const stats = new Map(store.threadRoots(2000, conv).map((r) => [r.root, r]));
      const reactions = new Map<string, Map<string, string[]>>();
      for (const r of store.reactions(conv)) {
        const byEmoji = reactions.get(r.id) ?? new Map<string, string[]>();
        byEmoji.set(r.emoji, [...(byEmoji.get(r.emoji) ?? []), r.login]);
        reactions.set(r.id, byEmoji);
      }
      const pinned = new Set(store.pins(conv).map((p) => p.id));
      const prOf = deps.prs?.forConv(conv);
      const taskOf = deps.tasks?.forConv(conv);
      const threads = new Map<string, { n: number; last: number; who: string[] }>();
      for (const r of rows) {
        if (r.thread === undefined) continue;
        const t = threads.get(r.thread) ?? { n: 0, last: 0, who: [] };
        t.n++;
        t.last = Math.max(t.last, r.at);
        if (!t.who.includes(r.sender)) t.who.push(r.sender);
        threads.set(r.thread, t);
      }
      return rows.map((r) => {
        const mine = r.sender === self;
        const t = threads.get(r.id);
        const st = stats.get(r.id);
        const tu = threadUnread.get(r.id) ?? 0;
        // A reply is read by its thread's mark; one whose first message is gone, by the feed's.
        const mark =
          r.thread !== undefined && held(r.thread) ? (threadReads[r.thread] ?? 0) : readSeq;
        const prBase = r.thread !== undefined || r.deleted ? undefined : prOf?.(r.id, r.text);
        const fixRoom = prBase === undefined ? undefined : deps.fixRooms?.viewFor(conv, r.id);
        const canOpen =
          prBase === undefined || fixRoom !== undefined || prBase.mode !== "tracking"
            ? undefined
            : deps.fixRooms?.canOpen?.(conv, r.id);
        const pr =
          prBase === undefined
            ? prBase
            : {
                ...prBase,
                ...(fixRoom === undefined ? {} : { fixRoom }),
                ...(canOpen === false ? { canOpenFixRoom: false as const } : {}),
              };
        // A room marker shows as one only when its sender may post it; anything else is text.
        const roomParsed =
          r.thread === undefined || r.deleted || !isRoomMarkerText(r.text)
            ? undefined
            : deps.fixRooms?.isTrusted({ conv, sender: r.sender, text: r.text, thread: r.thread })
              ? parseRoomMarker(r.text)
              : undefined;
        const roomKind = roomParsed?.kind;
        const marker = r.thread === undefined || r.deleted ? undefined : parsePrMarker(r.text);
        // Only a message that really parses is a task line; prose that looks like one stays whole.
        const isTask = r.deleted !== true && parseTaskMessage(r.text) !== undefined;
        const task = isTask && r.thread === undefined ? taskOf?.get(r.id) : undefined;
        return {
          id: r.id,
          from: r.sender,
          at: r.at,
          text: r.deleted
            ? ""
            : marker === undefined && !isTask && roomKind === undefined
              ? r.text
              : (r.text.trim().split("\n")[0] as string),
          mine,
          ...(task === undefined ? {} : { task }),
          ...(isTask && r.thread !== undefined ? { taskLine: { quiet: r.quiet === true } } : {}),
          ...(roomKind === undefined
            ? {}
            : {
                roomMarker: {
                  kind: roomKind,
                  quiet: r.quiet === true,
                  // The push request this line is about: the thread's buttons match it.
                  ...(roomParsed?.kind === "push" ? { pushId: roomParsed.id } : {}),
                },
              }),
          ...(pr === undefined ? {} : { pr }),
          ...(marker === undefined
            ? {}
            : { prMarker: { kind: marker.kind === "track" ? ("track" as const) : marker.state } }),
          ...(mine ? view(r) : { delivered: [], read: [] }),
          ...(r.thread === undefined ? {} : { thread: r.thread }),
          ...(t === undefined && st === undefined
            ? {}
            : {
                replies: st?.replies ?? t?.n ?? 0,
                lastReplyAt: st?.lastAt ?? t?.last ?? 0,
                repliers: t?.who ?? [],
              }),
          ...(tu > 0 ? { threadUnread: tu } : {}),
          reactions: [...(reactions.get(r.id) ?? [])].map(([emoji, by]) => ({
            emoji,
            count: by.length,
            mine: by.includes(self),
            by,
          })),
          edited: r.editedAt !== undefined && !r.deleted,
          deleted: r.deleted === true,
          pinned: pinned.has(r.id),
          unread: !mine && r.seq > mark && !r.deleted,
        };
      });
    },

    markThreadRead({ conv, root }) {
      const self = requireSelf();
      if (!store.conversation(conv)) throw new Error("No such conversation");
      if (typeof root !== "string" || !ID_RE.test(root) || !store.chatMessage(conv, root)) {
        throw new Error("No such thread");
      }
      // A reply's id stands for its thread.
      root = threadRoot(conv, root) ?? root;
      if (readThread(self, conv, root)) deps.push({ conv });
      deps.readActivity?.({ conv, thread: root });
    },

    threads({ conv, limit }) {
      const self = selfLogin();
      if (!self) return [];
      const max = Math.max(1, Math.min(200, Math.floor(limit ?? 100)));
      const convs = new Map(store.conversations().map((c) => [c.id, c]));
      const unread = new Map<string, Map<string, number>>();
      const prFor = new Map<string, ReturnType<NonNullable<ChatDeps["prs"]>["forConv"]>>();
      const out: ThreadView[] = [];
      for (const r of store.threadRoots(1000, conv)) {
        const c = convs.get(r.conv);
        if (c === undefined) continue;
        const rows = store.chatThread(r.conv, r.root);
        const first = rows.find((m) => m.id === r.root);
        if (first === undefined) continue;
        let prOf = prFor.get(r.conv);
        if (prOf === undefined && deps.prs !== undefined) {
          prOf = deps.prs.forConv(r.conv);
          prFor.set(r.conv, prOf);
        }
        const pr = first.deleted ? undefined : prOf?.(r.root, first.text);
        // A thread I track as a PR review is mine, even in a group thread I never wrote in.
        if (pr?.mode !== "tracking" && !involvedIn(c, r.root, self)) continue;
        const replies = rows.filter((m) => m.thread === r.root && m.deleted !== true);
        const lastRow = replies.at(-1);
        let perConv = unread.get(r.conv);
        if (perConv === undefined) {
          perConv = threadUnreadOf(c, self);
          unread.set(r.conv, perConv);
        }
        out.push({
          conv: r.conv,
          root: r.root,
          ...(pr === undefined ? {} : { pr }),
          from: first.sender,
          at: first.at,
          text: first.deleted ? "" : chatPreview(first.text).slice(0, PREVIEW_MAX),
          mine: first.sender === self,
          replies: r.replies,
          unread: perConv.get(r.root) ?? 0,
          lastReplyAt: r.lastAt,
          ...(lastRow === undefined
            ? {}
            : {
                last: {
                  from: lastRow.sender,
                  at: lastRow.at,
                  text: chatPreview(lastRow.text).slice(0, PREVIEW_MAX),
                },
              }),
          repliers: [...new Set(replies.map((m) => m.sender))].slice(0, 8),
        });
        if (out.length >= max) break;
      }
      return out;
    },

    prThreads({ filter, limit }) {
      const f = filter ?? "all";
      return this.threads({ limit: 200 })
        .filter((t) => {
          const pr = t.pr;
          if (pr === undefined || pr.mode !== "tracking") return false;
          const done = pr.status === "merged" || pr.status === "closed";
          if (f === "all") return true;
          if (f === "done") return done;
          return !done && pr.turn === f;
        })
        .slice(0, Math.max(1, Math.min(200, Math.floor(limit ?? 200))));
    },

    async send({ conv: convId, to, text, thread, allowPrunedRoot }) {
      const self = requireSelf();
      checkText(text);
      const conv = targetConv(self, convId, to);
      const root = threadRoot(conv.id, thread, allowPrunedRoot === true);
      const sent = await sendNow(self, conv, text, root);
      // Answering in a thread means I have seen it.
      if (root !== undefined) {
        if (readThread(self, conv.id, root)) deps.push({ conv: conv.id });
        deps.readActivity?.({ conv: conv.id, thread: root });
      }
      return sent;
    },

    async react({ conv, id, emoji, on }) {
      if (!isReactionEmoji(emoji)) throw new Error("Not an emoji");
      await ownOp(conv, id, on ? "react" : "unreact", emoji);
    },

    async edit({ conv, id, text }) {
      checkText(text);
      await ownOp(conv, id, "edit", text);
    },

    async remove({ conv, id }) {
      await ownOp(conv, id, "delete", "");
    },

    async pin({ conv, id, on }) {
      await ownOp(conv, id, on ? "pin" : "unpin", "");
    },

    typing({ conv, thread }) {
      const self = selfLogin();
      const c = self === undefined ? undefined : store.conversation(conv);
      if (!self || !c || deps.appearOffline?.() === true) return;
      if (thread !== undefined && !ID_RE.test(thread)) return;
      const now = deps.now();
      const tk = `${c.id}\n${thread ?? ""}`;
      const last = lastTyping.get(tk);
      if (last !== undefined && now - last < TYPING_EVERY_MS) return;
      lastTyping.set(tk, now);
      if (lastTyping.size > 100) lastTyping.delete(lastTyping.keys().next().value as string);
      for (const m of c.members) {
        if (m === self) continue;
        const contact = activeContact(m);
        const link = contact && liveLinks.get(contact.mbox);
        if (link)
          sendLive(link, {
            t: "typing",
            conv: c.id,
            ...(thread === undefined ? {} : { thread }),
          });
      }
    },

    markUnread({ conv, id }) {
      requireSelf();
      if (!store.conversation(conv)) throw new Error("No such conversation");
      store.markUnreadFrom(conv, id);
      deps.push({ list: true });
      deps.push({ conv });
    },

    async schedule({ conv: convId, to, text, thread, sendAt, whenOnline }) {
      const self = requireSelf();
      checkText(text);
      if ((sendAt === undefined) === (whenOnline !== true)) {
        throw new Error("Choose a time or when they are online");
      }
      if (
        sendAt !== undefined &&
        (!Number.isSafeInteger(sendAt) || sendAt > deps.now() + SCHEDULE_MAX_AHEAD_MS)
      ) {
        throw new Error("That time is not valid");
      }
      if (store.scheduled().length >= SCHEDULED_MAX) throw new Error("Too many scheduled messages");
      const conv = targetConv(self, convId, to);
      const root = threadRoot(conv.id, thread);
      let other: string | undefined;
      if (whenOnline === true) {
        if (conv.kind !== "direct") throw new Error("Only in a 1:1 conversation");
        other = conv.members.find((m) => m !== self);
      }
      const sid = randomId();
      store.putScheduled({
        sid,
        conv: conv.id,
        text,
        ...(root === undefined ? {} : { thread: root }),
        ...(sendAt === undefined ? {} : { sendAt }),
        ...(other === undefined ? {} : { whenOnline: other }),
        createdAt: deps.now(),
      });
      deps.push({ conv: conv.id });
      return { sid, conv: conv.id };
    },

    async offlineCall({ to, kind }) {
      const self = requireSelf();
      const other = normalizeLogin(to);
      const contact = activeContact(other);
      if (other === self || !contact) throw new Error("Not a contact");
      if (kind !== "audio" && kind !== "video") throw new Error("Unknown call kind");
      const key = await deps.key();
      const id = randomId();
      const at = deps.now();
      const sig = key.sign(missedSigData(id, other, at, kind));
      store.putCallHistory({
        call: id,
        caller: self,
        direction: "out",
        peer: other,
        members: [other, self].sort().join(","),
        kind,
        outcome: "no-answer",
        startedAt: at,
        endedAt: at,
      });
      deps.outbox.enqueue(
        contact.mbox,
        "chat:missed",
        JSON.stringify({ t: "missed", id, from: self, to: other, at, kind, sig }),
      );
      return { id };
    },

    scheduledList({ conv }) {
      return store.scheduled().filter((x) => x.conv === conv);
    },

    cancelScheduled({ sid }) {
      const row = store.scheduled().find((x) => x.sid === sid);
      if (row && store.deleteScheduled(sid)) deps.push({ conv: row.conv });
    },

    async tick() {
      const self = selfLogin();
      if (!self || ticking) return;
      ticking = true;
      try {
        for (const x of store.scheduled()) {
          const due =
            x.sendAt !== undefined
              ? x.sendAt <= deps.now()
              : x.whenOnline !== undefined && (await deps.online?.(x.whenOnline)) === true;
          if (!due) continue;
          // Taken off first: a failure is logged, never sent twice.
          if (!store.deleteScheduled(x.sid)) continue;
          const conv = store.conversation(x.conv);
          if (!conv) continue;
          const thread =
            x.thread !== undefined && store.chatMessage(conv.id, x.thread) ? x.thread : undefined;
          try {
            // The same id on every device holding this schedule ("People on phone"): should two
            // of them send it, the contact keeps one.
            const id = createHash("sha256")
              .update(`jarvis-scheduled\n${x.sid}`)
              .digest("base64url")
              .slice(0, 22);
            await sendNow(self, conv, x.text, thread, id);
          } catch (e) {
            log(
              `collab chat: a scheduled message failed: ${e instanceof Error ? e.message : "error"}`,
            );
            deps.push({ conv: conv.id });
          }
        }
      } finally {
        ticking = false;
      }
    },

    markRead({ conv, scope }) {
      const self = requireSelf();
      const c = store.conversation(conv);
      if (!c) throw new Error("No such conversation");
      // What we received since the last markRead, whatever its senders' clocks say.
      const unread = store.unreadMessages(conv, self);
      let changed = false;
      if (unread.length > 0) {
        sendReadReceipts(conv, unread);
        store.setReadSeq(conv, Math.max(...unread.map((m) => m.seq)));
        changed = true;
      }
      // An older client has no per-thread call: for it, reading the conversation reads its threads.
      if (scope !== "main") changed = readAllThreads(self, conv) || changed;
      if (changed) deps.push({ conv });
      deps.readActivity?.(scope === "main" ? { conv, thread: "" } : { conv });
    },

    markThreadsRead({ conv }) {
      const self = requireSelf();
      const convs = conv === undefined ? store.conversations().map((c) => c.id) : [conv];
      let any = false;
      for (const id of convs) {
        if (!store.conversation(id)) {
          if (conv !== undefined) throw new Error("No such conversation");
          continue;
        }
        if (readAllThreads(self, id)) any = true;
      }
      if (any) deps.push({ list: true });
      deps.readActivity?.({ threads: true, ...(conv === undefined ? {} : { conv }) });
    },

    async createGroup({ members, title }) {
      const self = requireSelf();
      if (!Array.isArray(members)) throw new Error("Members must be a list");
      const all = [...new Set([self, ...members.map((m) => normalizeLogin(String(m)))])].sort();
      const ok = validateGroup(all, self);
      if (!ok.ok) throw new Error(`Invalid group (${ok.reason})`);
      for (const m of all) {
        if (m !== self && !activeContact(m)) throw new Error(`@${m} is not a contact`);
      }
      const clean = cleanTitle(typeof title === "string" ? title : "");
      const key = await deps.key();
      let id = newGroupId(randomId());
      while (store.conversation(id)) id = newGroupId(randomId());
      const sig = key.sign(convSigData(id, all, clean, self));
      const row: ConversationRow = {
        id,
        kind: "group",
        members: all,
        ...(clean ? { title: clean } : {}),
        creator: self,
        sig,
        createdAt: deps.now(),
        readSeq: 0,
      };
      store.putConversation(row);
      fanOut(
        row,
        self,
        "chat:conv",
        JSON.stringify({ t: "conv", conv: id, members: all, title: clean, creator: self, sig }),
      );
      deps.push({ list: true });
      return { conv: id };
    },

    setFiles(f) {
      files = f;
    },
  };
}
