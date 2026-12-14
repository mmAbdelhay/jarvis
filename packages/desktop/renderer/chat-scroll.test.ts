import { describe, expect, it } from "vitest";
import { followDecision, isAtBottom, jumpPill, settleStick } from "./chat-scroll.js";

const base = { keyChanged: false, newItems: true, shown: true, focused: true, wasAtBottom: false };

describe("isAtBottom", () => {
  it("is true within 80 px of the end, false above", () => {
    expect(isAtBottom({ scrollHeight: 1000, scrollTop: 520, clientHeight: 400 })).toBe(true);
    expect(isAtBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 400 })).toBe(false);
    expect(isAtBottom({ scrollHeight: 0, scrollTop: 0, clientHeight: 0 })).toBe(true);
  });
});

describe("followDecision", () => {
  it("follows a reader who is at the bottom", () => {
    expect(followDecision({ ...base, wasAtBottom: true })).toBe("bottom");
  });
  it("never moves a reader who scrolled up", () => {
    expect(followDecision(base)).toBe("keep");
    expect(followDecision({ ...base, newItems: false })).toBe("keep");
  });
  it("goes to the bottom when a conversation opens", () => {
    expect(followDecision({ ...base, keyChanged: true })).toBe("bottom");
  });
  it("defers while the chat cannot be seen", () => {
    expect(followDecision({ ...base, shown: false })).toBe("defer");
    // An unfocused window that is still on screen never moves a reader who scrolled up.
    expect(followDecision({ ...base, focused: false })).toBe("keep");
    expect(followDecision({ ...base, shown: false, wasAtBottom: true })).toBe("defer");
    expect(followDecision({ ...base, shown: false, keyChanged: true })).toBe("defer");
  });
  it("keeps a hidden reader's place when nothing new arrived", () => {
    expect(followDecision({ ...base, shown: false, newItems: false })).toBe("keep");
  });
});

describe("jumpPill", () => {
  const box = (scrollTop: number) => ({ scrollHeight: 3000, scrollTop, clientHeight: 400 });
  it("is hidden at the bottom, even with new messages counted", () => {
    expect(jumpPill(box(2560), 0)).toBeUndefined();
    expect(jumpPill(box(2560), 3)).toBeUndefined();
  });
  it("counts the new messages while the reader is away from the bottom", () => {
    expect(jumpPill(box(1000), 3)).toEqual({ kind: "new", count: 3 });
    expect(jumpPill(box(2400), 1)).toEqual({ kind: "new", count: 1 });
  });
  it("offers Jump to latest only when far from the bottom and nothing is new", () => {
    expect(jumpPill(box(2400), 0)).toBeUndefined();
    expect(jumpPill(box(1000), 0)).toEqual({ kind: "latest" });
  });
});

describe("settleStick", () => {
  const mid = { scrollHeight: 3000, scrollTop: 1500, clientHeight: 400 };
  const end = { scrollHeight: 3000, scrollTop: 2600, clientHeight: 400 };
  it("follows the position normally", () => {
    expect(settleStick(mid, false)).toEqual({ stick: false, holding: false });
    expect(settleStick(end, false)).toEqual({ stick: true, holding: false });
  });
  it("holds the flag until a smooth scroll lands", () => {
    expect(settleStick(mid, true)).toEqual({ stick: true, holding: true });
    expect(settleStick(end, true)).toEqual({ stick: true, holding: false });
  });
});
