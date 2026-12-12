import { describe, expect, it } from "vitest";
import { jumpPill, newSince } from "./jump-pill";

describe("jumpPill", () => {
  it("shows nothing near the newest message", () => {
    expect(jumpPill({ offset: 40, viewport: 600, unseen: 3, nearEnd: true })).toBeUndefined();
  });
  it("counts new messages that arrived while reading higher up", () => {
    expect(jumpPill({ offset: 200, viewport: 600, unseen: 3, nearEnd: false })).toEqual({
      kind: "new",
      count: 3,
    });
  });
  it("offers Jump to latest only when far from the bottom and nothing is new", () => {
    expect(jumpPill({ offset: 500, viewport: 600, unseen: 0, nearEnd: false })).toBeUndefined();
    expect(jumpPill({ offset: 900, viewport: 600, unseen: 0, nearEnd: false })).toEqual({
      kind: "latest",
    });
    expect(jumpPill({ offset: 350, viewport: 200, unseen: 0, nearEnd: false })).toEqual({
      kind: "latest",
    });
  });
});

describe("newSince", () => {
  const m = (id: string, over: Record<string, unknown> = {}) => ({ id, mine: false, ...over });
  it("counts others' main-feed messages that are not seen", () => {
    const msgs = [
      m("a"),
      m("b"),
      m("c", { mine: true }),
      m("d", { deleted: true }),
      m("e", { thread: "a" }),
    ];
    expect(newSince(msgs, new Set(["a"]))).toBe(1);
    expect(newSince(msgs, new Set(), "a")).toBe(1);
  });
});
