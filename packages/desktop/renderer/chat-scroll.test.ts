import { describe, expect, it } from "vitest";
import { followDecision, isAtBottom } from "./chat-scroll.js";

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
