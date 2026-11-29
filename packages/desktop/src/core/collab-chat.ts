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
  type Contact,
  type Conversation,
  MAX_GROUP_MEMBERS,
  MAX_TEXT_BYTES,
  normalizeLogin,
  validateGroup,
  validateIncomingMessage,
  validateIncomingReceipt,
} from "@jarvis/core";
import {
  type ChatMessageRow,
  type CollabStore,
  type ConversationRow,
  type DeviceKey,
  type PeerLink,
  verifySsh,
} from "@jarvis/platform";
import type { ChatOutboxKind } from "./collab-peer.js";

export type { ChatOutboxKind };
/** collab-peer's outbox, restricted to chat frames (sent on the `chat` label). */
export type ChatOutbox = {
  enqueue(toMbox: string, kind: ChatOutboxKind, payload: string): void;
  /** Drops queued frames of `kind` to `toMbox` that `match` selects (the peer has them). */
  drop(toMbox: string, kind: ChatOutboxKind, match: (payload: string) => boolean): void;
};

/** Clients refetch: the list for `{list:true}`, the list and that conversation for `{conv}`. */
export type ChatUpdate = { conv: string } | { list: true };

export type ChatSummary = {
  id: string;
  kind: "direct" | "group";
  members: string[];
  title?: string;
  creator: string;
  unread: number;
  last?: { from: string; at: number; text: string };
  /** Members (other than us) who are not our active contacts: we cannot reach them. */
  unreachable: string[];
};

export type ChatMessageView = {
  id: string;
  from: string;
  at: number;
  text: string;
  mine: boolean;
  /** For our own messages: who has it, and who has read it. */
  delivered: string[];
  read: string[];
};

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
  /** A new message arrived: "@login sent you a message" (never the text). */
  notify(displayLogin: string): void;
  log?(line: string): void;
  randomId?(): string;
  files?: ChatFileHandler;
  /** The contact's verified device key (collab-peer: stored, re-checked on GitHub when stale).
   *  Defaults to the stored key. */
  contactKey?(contact: Contact): Promise<string | undefined>;
};

export type ChatService = {
  /** Registers the `chat` label on a contact link. Idempotent; strangers are ignored. */
  attach(link: PeerLink): void;
  list(): ChatSummary[];
  messages(input: { conv: string; limit?: number }): ChatMessageView[];
  send(input: { conv?: string; to?: string; text: string }): Promise<{ conv: string; id: string }>;
  markRead(input: { conv: string }): void;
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

const ID_RE = /^[A-Za-z0-9_-]{22}$/;
// Control characters (C0, DEL, C1) and bidi overrides never belong in a title.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
const TITLE_STRIP = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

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
  return createHash("sha256")
    .update(`jarvis-dm-v1\n${pair.join("\n")}`)
    .digest("base64url")
    .slice(0, 22);
}

export const cleanTitle = (title: string): string =>
  title.replace(TITLE_STRIP, "").trim().slice(0, TITLE_MAX);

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
      readAt: 0,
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
    let conv = store.conversation(msg.conv);
    if (!conv && msg.conv === directConvId(self, from.login)) conv = ensureDirect(self, from.login);
    const checked = validateIncomingMessage(msg, {
      self,
      ...(conv ? { conv: toCore(conv) } : {}),
      now: deps.now(),
    });
    if (!checked.ok || !conv) return;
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
    const fresh = store.putChatMessage({
      conv: m.conv,
      id: m.id,
      sender: m.from,
      at: m.at,
      text: m.text,
      sig: msg.sig,
      receivedAt: deps.now(),
    });
    // A repeat too: our earlier receipt may have been lost, and it keeps the sender retrying.
    sendLive(link, { t: "rcpt", conv: m.conv, id: m.id, kind: "delivered", at: deps.now() });
    if (!fresh) return;
    deps.push({ conv: m.conv });
    const now = deps.now();
    const last = lastNotify.get(from.login);
    if (last === undefined || now - last >= NOTIFY_EVERY_MS) {
      lastNotify.set(from.login, now);
      deps.notify(from.displayLogin);
    }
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
    if (typeof conv !== "string" || !ID_RE.test(conv)) return;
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
    // A group may not take over the id of a 1:1 conversation of ours.
    const directs = new Set([...members, ...store.contacts().map((c) => c.login)]);
    for (const l of directs) if (l !== self && directConvId(self, l) === conv) return;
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
      if (same) sendLive(link, { t: "conv-ack", conv });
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
      readAt: 0,
    });
    sendLive(link, { t: "conv-ack", conv });
    deps.push({ list: true });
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

  /** Who has our message `m`, and who has read it (a read receipt covers everything up to it). */
  function receiptView(conv: string, rows: ChatMessageRow[]) {
    const atOf = new Map(rows.map((r) => [r.id, r.at]));
    const delivered = new Map<string, Set<string>>();
    const readUpTo = new Map<string, number>();
    for (const r of store.receipts(conv)) {
      if (r.kind === "delivered") {
        const s = delivered.get(r.id) ?? new Set<string>();
        s.add(r.login);
        delivered.set(r.id, s);
      } else {
        const at = atOf.get(r.id) ?? store.chatMessage(conv, r.id)?.at;
        if (at !== undefined) readUpTo.set(r.login, Math.max(readUpTo.get(r.login) ?? 0, at));
      }
    }
    return (m: ChatMessageRow): { delivered: string[]; read: string[] } => {
      const read = [...readUpTo].filter(([, at]) => at >= m.at).map(([l]) => l);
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
        const [last] = store.chatMessages(c.id, 1);
        return {
          id: c.id,
          kind: c.kind,
          members: c.members,
          ...(c.title ? { title: c.title } : {}),
          creator: c.creator,
          unread: store.unreadCount(c.id, self),
          ...(last
            ? { last: { from: last.sender, at: last.at, text: last.text.slice(0, PREVIEW_MAX) } }
            : {}),
          unreachable: c.members.filter((m) => m !== self && !activeContact(m)),
        };
      });
    },

    messages({ conv, limit }) {
      const self = selfLogin();
      if (!self || !store.conversation(conv)) return [];
      const n = Math.max(1, Math.min(MESSAGES_MAX, Math.floor(limit ?? MESSAGES_DEFAULT)));
      const rows = store.chatMessages(conv, n);
      const view = receiptView(conv, rows);
      return rows.map((r) => {
        const mine = r.sender === self;
        return {
          id: r.id,
          from: r.sender,
          at: r.at,
          text: r.text,
          mine,
          ...(mine ? view(r) : { delivered: [], read: [] }),
        };
      });
    },

    async send({ conv: convId, to, text }) {
      const self = requireSelf();
      if (typeof text !== "string" || text.trim() === "") throw new Error("Message is empty");
      if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) throw new Error("Message is too long");
      let conv: ConversationRow | undefined;
      if (to !== undefined) {
        const other = normalizeLogin(to);
        if (other === self || !activeContact(other)) throw new Error("Not a contact");
        conv = ensureDirect(self, other);
      } else if (convId !== undefined) {
        conv = store.conversation(convId);
      }
      if (!conv) throw new Error("No such conversation");
      const key = await deps.key();
      const [prev] = store.chatMessages(conv.id, 1);
      // Monotonic per conversation, so our own messages keep their order on every side.
      const at = Math.max(deps.now(), (prev?.at ?? 0) + 1);
      const id = randomId();
      const sig = key.sign(chatSigData(conv.id, id, at, text));
      store.putChatMessage({
        conv: conv.id,
        id,
        sender: self,
        at,
        text,
        sig,
        receivedAt: deps.now(),
      });
      const frame = { t: "msg", id, conv: conv.id, from: self, at, text, sig };
      fanOut(conv, self, "chat:msg", JSON.stringify(frame));
      deps.push({ conv: conv.id });
      return { conv: conv.id, id };
    },

    markRead({ conv }) {
      const self = requireSelf();
      const c = store.conversation(conv);
      if (!c) throw new Error("No such conversation");
      const unread = store
        .chatMessages(conv, MESSAGES_MAX)
        .filter((m) => m.sender !== self && m.at > c.readAt);
      if (unread.length === 0) return;
      const latest = new Map<string, ChatMessageRow>();
      for (const m of unread) latest.set(m.sender, m);
      for (const [sender, m] of latest) {
        const contact = activeContact(sender);
        if (!contact) continue;
        deps.outbox.enqueue(
          contact.mbox,
          "chat:rcpt",
          JSON.stringify({ t: "rcpt", conv, id: m.id, kind: "read", at: deps.now() }),
        );
      }
      store.setReadAt(conv, Math.max(...unread.map((m) => m.at)));
      deps.push({ conv });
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
      let id = randomId();
      while (store.conversation(id)) id = randomId();
      const sig = key.sign(convSigData(id, all, clean, self));
      const row: ConversationRow = {
        id,
        kind: "group",
        members: all,
        ...(clean ? { title: clean } : {}),
        creator: self,
        sig,
        createdAt: deps.now(),
        readAt: 0,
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
