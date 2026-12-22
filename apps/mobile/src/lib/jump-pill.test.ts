import { describe, expect, it } from "vitest";
import { caughtUpAfterSend, jumpPill, newSince } from "./jump-pill";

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

describe("caughtUpAfterSend", () => {
  it("clears the pill: reader is back at the bottom and everything in the feed is seen", () => {
    const msgs = [
      { id: "a", mine: false },
      { id: "b", mine: false },
      { id: "mine", mine: true },
    ];
    const before = newSince(msgs, new Set(["a"]));
    expect(before).toBe(1);
    const after = caughtUpAfterSend(msgs);
    expect(after.away).toBe(false);
    expect(newSince(msgs, after.seen)).toBe(0);
    expect(
      jumpPill({
        offset: 0,
        viewport: 600,
        unseen: newSince(msgs, after.seen),
        nearEnd: !after.away,
      }),
    ).toBeUndefined();
  });
});

describe("newSince quiet lines", () => {
  it("quiet marker lines are not counted new; loud ones are", () => {
    const msgs = [
      { id: "a", mine: false, thread: "r", roomMarker: { quiet: true } },
      { id: "b", mine: false, thread: "r", taskLine: { quiet: true } },
      { id: "c", mine: false, thread: "r", roomMarker: { quiet: false } },
      { id: "d", mine: false, thread: "r" },
    ];
    expect(newSince(msgs, new Set(), "r")).toBe(2);
  });
});
