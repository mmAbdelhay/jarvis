export interface ChatMessage {
  id: string;
  conv: string;
  from: string;
  at: number;
  text: string;
}

export interface Receipt {
  conv: string;
  id: string;
  kind: "delivered" | "read";
  at: number;
  by: string;
}

export interface Conversation {
  id: string;
  members: string[];
  title?: string;
  creator: string;
}

export const MAX_TEXT_BYTES = 16384;
export const MAX_CLOCK_SKEW_MS = 120_000;
export const MAX_GROUP_MEMBERS = 4;

const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const LOGIN_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;

export type MessageRejection = "malformed" | "unknown-conv" | "not-member" | "too-long" | "future";

export type IncomingResult =
  | { ok: true; msg: ChatMessage }
  | { ok: false; reason: MessageRejection };

export function validateIncomingMessage(
  m: unknown,
  ctx: { self: string; conv?: Conversation; now: number },
): IncomingResult {
  const bad = (reason: MessageRejection): IncomingResult => ({ ok: false, reason });
  if (typeof m !== "object" || m === null) return bad("malformed");
  const o = m as Record<string, unknown>;
  if (
    typeof o.id !== "string" ||
    !ID_RE.test(o.id) ||
    typeof o.conv !== "string" ||
    typeof o.from !== "string" ||
    o.from === "" ||
    typeof o.at !== "number" ||
    !Number.isFinite(o.at) ||
    typeof o.text !== "string"
  ) {
    return bad("malformed");
  }
  if (!ctx.conv || ctx.conv.id !== o.conv) return bad("unknown-conv");
  const from = o.from.toLowerCase();
  if (!ctx.conv.members.includes(from)) return bad("not-member");
  if (new TextEncoder().encode(o.text).length > MAX_TEXT_BYTES) return bad("too-long");
  if (o.at > ctx.now + MAX_CLOCK_SKEW_MS) return bad("future");
  return { ok: true, msg: { id: o.id, conv: o.conv, from, at: o.at, text: o.text } };
}

export type ChatEvent =
  | { type: "message"; msg: ChatMessage }
  | { type: "receipt"; receipt: Receipt };

export interface ReceiptSummary {
  delivered: Set<string>;
  read: Set<string>;
}

export interface ConversationState {
  /** Returns false when the event was a duplicate or changed nothing. */
  apply(event: ChatEvent): boolean;
  messages(conv: string): ChatMessage[];
  unread(conv: string, self: string): number;
  lastReadAt(conv: string, self: string): number;
  receiptsFor(id: string): ReceiptSummary;
}

function compare(a: ChatMessage, b: ChatMessage): number {
  if (a.at !== b.at) return a.at - b.at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function createConversationState(): ConversationState {
  const byConv = new Map<string, ChatMessage[]>();
  const seen = new Set<string>();
  const receipts = new Map<string, ReceiptSummary>();
  const readAt = new Map<string, number>();

  const summary = (id: string): ReceiptSummary => {
    let s = receipts.get(id);
    if (!s) {
      s = { delivered: new Set(), read: new Set() };
      receipts.set(id, s);
    }
    return s;
  };

  return {
    apply(event) {
      if (event.type === "message") {
        const { msg } = event;
        if (seen.has(msg.id)) return false;
        seen.add(msg.id);
        const list = byConv.get(msg.conv) ?? [];
        let i = list.length;
        while (i > 0 && compare(list[i - 1] as ChatMessage, msg) > 0) i--;
        list.splice(i, 0, msg);
        byConv.set(msg.conv, list);
        return true;
      }
      const r = event.receipt;
      const set = summary(r.id)[r.kind];
      const isNew = !set.has(r.by);
      set.add(r.by);
      if (r.kind === "read") {
        const key = `${r.conv}\n${r.by}`;
        readAt.set(key, Math.max(readAt.get(key) ?? 0, r.at));
      }
      return isNew;
    },
    messages: (conv) => [...(byConv.get(conv) ?? [])],
    unread: (conv, self) =>
      (byConv.get(conv) ?? []).filter((m) => m.from !== self && !receipts.get(m.id)?.read.has(self))
        .length,
    lastReadAt: (conv, self) => readAt.get(`${conv}\n${self}`) ?? 0,
    receiptsFor(id) {
      const s = receipts.get(id);
      return { delivered: new Set(s?.delivered), read: new Set(s?.read) };
    },
  };
}

export type GroupRejection = "size" | "duplicate" | "invalid-login" | "missing-self";

export function validateGroup(
  members: readonly string[],
  self: string,
): { ok: true } | { ok: false; reason: GroupRejection } {
  if (members.length < 2 || members.length > MAX_GROUP_MEMBERS)
    return { ok: false, reason: "size" };
  if (!members.every((l) => LOGIN_RE.test(l))) return { ok: false, reason: "invalid-login" };
  if (new Set(members).size !== members.length) return { ok: false, reason: "duplicate" };
  if (!members.includes(self)) return { ok: false, reason: "missing-self" };
  return { ok: true };
}
