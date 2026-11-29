import { describe, expect, it } from "vitest";
import {
  type ChatMessage,
  type Conversation,
  createConversationState,
  validateGroup,
  validateIncomingMessage,
} from "./chat.js";

const ID = "AAAAAAAAAAAAAAAAAAAAAA";
const conv: Conversation = { id: "BBBBBBBBBBBBBBBBBBBBBB", members: ["me", "bob"], creator: "me" };
const now = 1_000_000;
const msg = (o: Partial<ChatMessage> = {}): ChatMessage => ({
  id: ID,
  conv: conv.id,
  from: "bob",
  at: now,
  text: "hi",
  ...o,
});
const ctx = { self: "me", conv, now };

describe("validateIncomingMessage", () => {
  it("accepts a valid message", () => {
    expect(validateIncomingMessage(msg(), ctx)).toEqual({ ok: true, msg: msg() });
  });
  it("malformed", () => {
    for (const bad of [
      null,
      "x",
      {},
      msg({ id: "short" }),
      msg({ at: Number.NaN }),
      { ...msg(), text: 5 },
    ]) {
      expect(validateIncomingMessage(bad, ctx)).toEqual({ ok: false, reason: "malformed" });
    }
  });
  it("unknown-conv", () => {
    expect(validateIncomingMessage(msg(), { ...ctx, conv: undefined })).toEqual({
      ok: false,
      reason: "unknown-conv",
    });
    expect(validateIncomingMessage(msg({ conv: "CCCCCCCCCCCCCCCCCCCCCC" }), ctx)).toEqual({
      ok: false,
      reason: "unknown-conv",
    });
  });
  it("not-member", () => {
    expect(validateIncomingMessage(msg({ from: "eve" }), ctx)).toEqual({
      ok: false,
      reason: "not-member",
    });
  });
  it("future", () => {
    expect(validateIncomingMessage(msg({ at: now + 120_000 }), ctx).ok).toBe(true);
    expect(validateIncomingMessage(msg({ at: now + 120_001 }), ctx)).toEqual({
      ok: false,
      reason: "future",
    });
  });
  it("too-long counts UTF-8 bytes", () => {
    const max = "€".repeat(5461) + "a"; // 16384 bytes
    expect(validateIncomingMessage(msg({ text: max }), ctx).ok).toBe(true);
    expect(validateIncomingMessage(msg({ text: `${max}a` }), ctx)).toEqual({
      ok: false,
      reason: "too-long",
    });
    expect(validateIncomingMessage(msg({ text: "€".repeat(5461) + "ab" }), ctx).ok).toBe(false);
  });
});

describe("conversation state", () => {
  const ev = (m: ChatMessage) => ({ type: "message" as const, msg: m });
  it("orders by (at, id) and dedupes", () => {
    const s = createConversationState();
    s.apply(ev(msg({ id: "b".repeat(22), at: 5 })));
    s.apply(ev(msg({ id: "a".repeat(22), at: 5 })));
    s.apply(ev(msg({ id: "c".repeat(22), at: 1 })));
    expect(s.apply(ev(msg({ id: "a".repeat(22), at: 9 })))).toBe(false);
    expect(s.messages(conv.id).map((m) => m.id[0])).toEqual(["c", "a", "b"]);
    expect(s.messages("none")).toEqual([]);
  });
  it("tracks unread and lastReadAt", () => {
    const s = createConversationState();
    s.apply(ev(msg({ id: "a".repeat(22), at: 1 })));
    s.apply(ev(msg({ id: "b".repeat(22), at: 2 })));
    s.apply(ev(msg({ id: "c".repeat(22), at: 3, from: "me" })));
    expect(s.unread(conv.id, "me")).toBe(2);
    expect(s.lastReadAt(conv.id, "me")).toBe(0);
    s.apply({
      type: "receipt",
      receipt: { conv: conv.id, id: "a".repeat(22), kind: "read", at: 10, by: "me" },
    });
    expect(s.unread(conv.id, "me")).toBe(1);
    expect(s.lastReadAt(conv.id, "me")).toBe(10);
  });
  it("read receipt may arrive before the message", () => {
    const s = createConversationState();
    s.apply({ type: "receipt", receipt: { conv: conv.id, id: ID, kind: "read", at: 4, by: "me" } });
    s.apply(ev(msg()));
    expect(s.unread(conv.id, "me")).toBe(0);
  });
  it("aggregates receipts", () => {
    const s = createConversationState();
    const r = (kind: "delivered" | "read", by: string) =>
      s.apply({ type: "receipt", receipt: { conv: conv.id, id: ID, kind, at: 1, by } });
    r("delivered", "bob");
    r("delivered", "bob");
    r("delivered", "cy");
    r("read", "bob");
    const a = s.receiptsFor(ID);
    expect([...a.delivered].sort()).toEqual(["bob", "cy"]);
    expect([...a.read]).toEqual(["bob"]);
    expect(s.receiptsFor("zzz")).toEqual({ delivered: new Set(), read: new Set() });
  });
});

describe("validateGroup", () => {
  it("accepts 2..4 unique including self", () => {
    expect(validateGroup(["me", "bob"], "me")).toEqual({ ok: true });
    expect(validateGroup(["me", "a", "b", "c"], "me")).toEqual({ ok: true });
  });
  it("rejects bad groups", () => {
    const r = (m: string[]) => {
      const v = validateGroup(m, "me");
      return v.ok ? "ok" : v.reason;
    };
    expect(r(["me"])).toBe("size");
    expect(r(["me", "a", "b", "c", "d"])).toBe("size");
    expect(r(["me", "me"])).toBe("duplicate");
    expect(r(["bob", "al"])).toBe("missing-self");
    expect(r(["me", "Bob"])).toBe("invalid-login");
    expect(r(["me", "-bob"])).toBe("invalid-login");
    expect(r(["me", "bob-"])).toBe("invalid-login");
    expect(r(["me", "a--b"])).toBe("invalid-login");
    expect(r(["me", "a".repeat(40)])).toBe("invalid-login");
    expect(r(["me", "a".repeat(39)])).toBe("ok");
  });
});
