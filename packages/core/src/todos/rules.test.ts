import { describe, expect, it } from "vitest";
import {
  dueState,
  isDue,
  isPriority,
  isStatus,
  progress,
  subtreeIds,
  TodoInputError,
  validateComment,
  validateListName,
  validateNotes,
  validateTitle,
} from "./rules.js";
import type { Point } from "./types.js";

function pt(id: string, parentId?: string, status: Point["status"] = "todo"): Point {
  return {
    id,
    listId: "l",
    parentId,
    title: id,
    priority: 2,
    status,
    createdAt: 1,
    updatedAt: 1,
    tags: [],
  };
}

describe("dueState", () => {
  it("is none without a due", () => {
    expect(dueState(undefined, new Date(2026, 11, 9))).toBe("none");
  });
  it("treats a date due as today until the local day ends", () => {
    expect(dueState("2026-12-09", new Date(2026, 11, 9, 23, 59))).toBe("today");
  });
  it("turns overdue after midnight", () => {
    expect(dueState("2026-12-09", new Date(2026, 11, 10, 0, 1))).toBe("overdue");
  });
  it("is upcoming for a later day", () => {
    expect(dueState("2026-12-10", new Date(2026, 11, 9, 23, 59))).toBe("upcoming");
  });
  it("is overdue once a datetime due has passed", () => {
    const due = "2026-12-09T15:00:00Z";
    expect(dueState(due, new Date("2026-12-09T15:00:01Z"))).toBe("overdue");
  });
  it("is today for a datetime later on the same local day", () => {
    const now = new Date(2026, 11, 9, 8, 0);
    const due = new Date(2026, 11, 9, 18, 0).toISOString();
    expect(dueState(due, now)).toBe("today");
  });
});

describe("validators", () => {
  it("trims and returns a title", () => {
    expect(validateTitle("  hi  ")).toBe("hi");
  });
  it("rejects blank, non-string and over-long titles", () => {
    expect(() => validateTitle("  ")).toThrow(TodoInputError);
    expect(() => validateTitle(5)).toThrow(TodoInputError);
    expect(() => validateTitle("x".repeat(501))).toThrow(TodoInputError);
    expect(validateTitle("x".repeat(500))).toHaveLength(500);
  });
  it("allows empty notes but not over-long ones", () => {
    expect(validateNotes("  ")).toBe("");
    expect(() => validateNotes("x".repeat(20001))).toThrow(TodoInputError);
  });
  it("rejects blank comments and bad list names", () => {
    expect(() => validateComment(" ")).toThrow(TodoInputError);
    expect(() => validateListName("")).toThrow(TodoInputError);
    expect(() => validateListName("x".repeat(81))).toThrow(TodoInputError);
    expect(validateListName(" Payments ")).toBe("Payments");
    expect(validateListName("x".repeat(80))).toHaveLength(80);
  });
  it("guards priority, status and due", () => {
    expect(isPriority(1)).toBe(true);
    expect(isPriority(4)).toBe(false);
    expect(isStatus("blocked")).toBe(true);
    expect(isStatus("nope")).toBe(false);
    expect(isDue("2026-12-09")).toBe(true);
    expect(isDue("2026-12-09T15:00:00Z")).toBe(true);
    expect(isDue("2026-13-40")).toBe(false);
    expect(isDue("tomorrow")).toBe(false);
    expect(isDue(5)).toBe(false);
  });
});

describe("tree helpers", () => {
  const points = [pt("a"), pt("b", "a"), pt("c", "b"), pt("d", "a", "done"), pt("e")];
  it("returns the root plus all descendants depth-first", () => {
    expect(subtreeIds(points, "a")).toEqual(["a", "b", "c", "d"]);
  });
  it("counts direct children only", () => {
    expect(progress(points, "a")).toEqual({ done: 1, total: 2 });
    expect(progress(points, "e")).toEqual({ done: 0, total: 0 });
  });
});
