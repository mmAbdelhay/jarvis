import { describe, expect, it } from "vitest";
import { groupToday } from "./today.js";
import type { Point } from "./types.js";

const NOW = new Date(2026, 11, 9, 12, 0);
const DAY = 86_400_000;

function pt(id: string, over: Partial<Point> = {}): Point {
  return {
    id,
    listId: "l",
    title: id,
    priority: 2,
    status: "todo",
    createdAt: NOW.getTime(),
    updatedAt: NOW.getTime(),
    ...over,
  };
}

describe("groupToday", () => {
  it("puts an overdue doing point only in overdue", () => {
    const g = groupToday([pt("a", { due: "2026-12-01", status: "doing" })], NOW);
    expect(g.overdue.map((p) => p.id)).toEqual(["a"]);
    expect(g.doing).toEqual([]);
  });
  it("groups today, doing and blocked", () => {
    const g = groupToday(
      [
        pt("t", { due: "2026-12-09" }),
        pt("d", { status: "doing" }),
        pt("b", { status: "blocked" }),
        pt("x"),
      ],
      NOW,
    );
    expect(g.today.map((p) => p.id)).toEqual(["t"]);
    expect(g.doing.map((p) => p.id)).toEqual(["d"]);
    expect(g.blocked.map((p) => p.id)).toEqual(["b"]);
  });
  it("omits done and child points", () => {
    const g = groupToday(
      [
        pt("done", { status: "done", due: "2026-12-01" }),
        pt("kid", { parentId: "p", due: "2026-12-01" }),
      ],
      NOW,
    );
    expect(Object.values(g).flat()).toEqual([]);
  });
  it("lists a point untouched for 8 days as stale, regardless of other groups", () => {
    const old = NOW.getTime() - 8 * DAY;
    const g = groupToday(
      [pt("s", { updatedAt: old }), pt("o", { updatedAt: old, due: "2026-12-01" })],
      NOW,
    );
    expect(g.stale.map((p) => p.id).sort()).toEqual(["o", "s"]);
    expect(g.overdue.map((p) => p.id)).toEqual(["o"]);
  });
  it("does not mark a 6-day-old point stale", () => {
    const g = groupToday([pt("s", { updatedAt: NOW.getTime() - 6 * DAY })], NOW);
    expect(g.stale).toEqual([]);
  });
  it("sorts by priority, then due, then createdAt", () => {
    const g = groupToday(
      [
        pt("c", { due: "2026-12-02", priority: 2, createdAt: 2 }),
        pt("b", { due: "2026-12-02", priority: 2, createdAt: 1 }),
        pt("a", { due: "2026-12-05", priority: 1 }),
        pt("d", { due: "2026-12-01", priority: 2 }),
      ],
      NOW,
    );
    expect(g.overdue.map((p) => p.id)).toEqual(["a", "d", "b", "c"]);
  });
});
