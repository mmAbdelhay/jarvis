import { afterEach, describe, expect, it, vi } from "vitest";
import { hideMarkerLines } from "./chat-ops.js";
import {
  applyTaskOp,
  applyTaskSet,
  checkTaskCaps,
  formatTaskMessage,
  isTaskText,
  loudFor,
  newTaskId,
  parseTaskMessage,
  TaskCapError,
  type TaskMessage,
  type TaskSnapshot,
  taskTurn,
  taskWaiting,
} from "./task-threads.js";

const snap = (over: Partial<TaskSnapshot> = {}): TaskSnapshot => ({
  v: 3,
  owner: "alice",
  assignee: "bob",
  title: "Fix login",
  notes: "see the ticket",
  status: "todo",
  priority: 2,
  due: "2026-12-20",
  subtasks: [{ id: "s1", title: "Repro", status: "doing" }],
  tags: ["auth"],
  applied: ["op1"],
  ...over,
});

const b64 = (o: unknown): string => {
  const ascii = JSON.stringify(o).replace(
    /[^ -~]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return btoa(ascii).replace(/=+$/, "");
};

afterEach(() => vi.restoreAllMocks());

describe("task markers", () => {
  it("round-trips a root with taskId, snapshot and owner", () => {
    const m: TaskMessage = {
      readable: "📌 Fix login · assigned to bob",
      taskId: newTaskId(),
      owner: "alice",
      snap: snap(),
    };
    expect(parseTaskMessage(formatTaskMessage(m))).toEqual(m);
  });

  it("round-trips a set, an op, unshare and resync", () => {
    const m: TaskMessage = {
      readable: "x",
      set: { v: 4, fields: { status: "done", due: null, assignee: null }, applied: ["a"] },
      op: { opId: "o1", subtask: "s1", status: "done" },
      unshared: true,
      resync: 7,
    };
    expect(parseTaskMessage(formatTaskMessage(m))).toEqual(m);
  });

  it("every marker line it writes is hidden by the generic rule", () => {
    const text = formatTaskMessage({
      readable: "hi",
      taskId: newTaskId(),
      owner: "a",
      snap: snap(),
    });
    expect(hideMarkerLines(text)).toBe("hi");
  });

  it("mints 22-character base64url ids", () => {
    expect(newTaskId()).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("rejects text whose later lines are not task markers", () => {
    expect(parseTaskMessage("hi\nhello")).toBeUndefined();
    expect(parseTaskMessage("hi\njarvis-pr:a/b#1")).toBeUndefined();
    expect(parseTaskMessage("hi")).toBeUndefined();
    expect(isTaskText("hi\njarvis-task:abc")).toBe(true);
    expect(isTaskText("hi")).toBe(false);
  });

  it("isTaskText needs a whole marker line after the first, not a word that starts like one", () => {
    expect(isTaskText("jarvis-tasks.ts is broken")).toBe(false);
    expect(isTaskText("look\njarvis-tasks.ts is broken")).toBe(false);
    expect(isTaskText("look\njarvis-task-share branch is merged")).toBe(false);
    expect(isTaskText("look\njarvis-task: not a marker")).toBe(false);
    expect(isTaskText("jarvis-task:abc")).toBe(false); // the first line is the readable one
    expect(isTaskText("hi\r\njarvis-task-future:xyz")).toBe(true);
    expect(isTaskText("hi\njarvis-task-set:abc\nextra words")).toBe(true);
  });

  it("rejects a readable line that is itself a marker or too long", () => {
    expect(
      parseTaskMessage(`jarvis-task-state:unshared\njarvis-task-state:unshared`),
    ).toBeUndefined();
    expect(parseTaskMessage(`${"a".repeat(201)}\njarvis-task-state:unshared`)).toBeUndefined();
  });

  it("rejects a payload over 12 000 bytes before decoding", () => {
    const spy = vi.spyOn(JSON, "parse");
    expect(parseTaskMessage(`hi\njarvis-task-snap:${"A".repeat(12_001)}`)).toBeUndefined();
    expect(spy).not.toHaveBeenCalled();
  });

  it("rejects invalid base64 and JSON that is not an object", () => {
    expect(parseTaskMessage("hi\njarvis-task-snap:!!!!")).toBeUndefined();
    expect(parseTaskMessage(`hi\njarvis-task-snap:${b64([1])}`)).toBeUndefined();
    expect(parseTaskMessage(`hi\njarvis-task-op:${b64(null)}`)).toBeUndefined();
  });

  it("drops unknown snapshot fields and rejects wrong types", () => {
    const ok = parseTaskMessage(`hi\njarvis-task-snap:${b64({ ...snap(), x: 1 })}`);
    expect(ok?.snap).toEqual(snap());
    expect(ok?.snap).not.toHaveProperty("x");
    expect(
      parseTaskMessage(`hi\njarvis-task-snap:${b64({ ...snap(), priority: "2" })}`),
    ).toBeUndefined();
    expect(
      parseTaskMessage(`hi\njarvis-task-snap:${b64({ ...snap(), priority: 4 })}`),
    ).toBeUndefined();
    expect(parseTaskMessage(`hi\njarvis-task-snap:${b64({ ...snap(), v: 1.5 })}`)).toBeUndefined();
    expect(parseTaskMessage(`hi\njarvis-task-snap:${b64({ ...snap(), v: 0 })}`)).toBeUndefined();
    expect(
      parseTaskMessage(`hi\njarvis-task-snap:${b64({ ...snap(), due: "2026-02-31" })}`),
    ).toBeUndefined();
  });

  it("lowercases logins and rejects bad ones", () => {
    const ok = parseTaskMessage(
      `hi\njarvis-task-snap:${b64({ ...snap(), owner: "Alice", assignee: "Bob-1" })}`,
    );
    expect(ok?.snap?.owner).toBe("alice");
    expect(ok?.snap?.assignee).toBe("bob-1");
    for (const bad of ["-a", "a-", "a--b", "a b", "x".repeat(40), ""]) {
      expect(parseTaskMessage(`hi\njarvis-task-owner:${bad}`)).toBeUndefined();
    }
  });

  it("ignores an unknown task marker kind but rejects a duplicate known one", () => {
    expect(parseTaskMessage("hi\njarvis-task-state:unshared\njarvis-task-future:1")?.unshared).toBe(
      true,
    );
    expect(parseTaskMessage("hi\njarvis-task-future:1")).toBeUndefined();
    expect(parseTaskMessage("hi\njarvis-task-resync:1\njarvis-task-resync:2")).toBeUndefined();
  });
});

describe("task caps", () => {
  const long = (ch: string, n: number): string => ch.repeat(n);
  const shape = (ch: string): Omit<TaskSnapshot, "v" | "owner"> => ({
    title: long(ch, 200),
    status: "todo",
    priority: 1,
    subtasks: Array.from({ length: 30 }, (_, i) => ({
      id: `s${i}`,
      title: long(ch, 200),
      status: "todo" as const,
    })),
    tags: [],
  });

  it("refuses a 200-char Arabic title with 30 Arabic sub-tasks over the message limit", () => {
    const s = { ...shape("ع"), v: 1, owner: "alice" };
    try {
      formatTaskMessage({ readable: "x", snap: s });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(TaskCapError);
      expect((e as TaskCapError).reason).toBe("tooLarge");
    }
  });

  it("accepts the same shape in ASCII", () => {
    const s = { ...shape("a"), v: 1, owner: "alice" };
    const text = formatTaskMessage({ readable: "x", snap: s });
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(12_288);
    expect(parseTaskMessage(text)?.snap).toEqual(s);
  });

  it("names the cap that was broken", () => {
    const reason = (s: Omit<TaskSnapshot, "v" | "owner">): string | undefined => {
      try {
        checkTaskCaps(s);
      } catch (e) {
        return (e as TaskCapError).reason;
      }
    };
    const base = shape("a");
    expect(reason({ ...base, title: "a".repeat(201) })).toBe("title");
    expect(reason({ ...base, notes: "a".repeat(2001) })).toBe("notes");
    expect(reason({ ...base, subtasks: [...base.subtasks, base.subtasks[0] as never] })).toBe(
      "subtasks",
    );
    expect(
      reason({ ...base, subtasks: [{ id: "x", title: "a".repeat(201), status: "todo" }] }),
    ).toBe("subTitle");
    expect(reason({ ...base, tags: Array.from({ length: 11 }, (_, i) => `t${i}`) })).toBe("tags");
    expect(reason({ ...base, subtasks: [] })).toBeUndefined();
  });
});

describe("applyTaskOp", () => {
  it("drops a sub-task change for a missing id", () => {
    expect(applyTaskOp(snap(), { opId: "o", subtask: "nope", status: "done" })).toEqual({
      dropped: "no-subtask",
    });
  });

  it("refuses a 31st sub-task", () => {
    const subtasks = Array.from({ length: 30 }, (_, i) => ({
      id: `s${i}`,
      title: "t",
      status: "todo" as const,
    }));
    expect(applyTaskOp(snap({ subtasks }), { opId: "o", addSubtask: "more", id: "new" })).toEqual({
      dropped: "caps",
    });
  });

  it("applies field changes and reports no-ops", () => {
    const s = snap();
    expect(applyTaskOp(s, { opId: "o", set: "status", to: "done" })).toEqual({
      next: { ...s, status: "done" },
    });
    expect(applyTaskOp(s, { opId: "o", set: "status", to: "todo" })).toEqual({ dropped: "same" });
    expect(applyTaskOp(s, { opId: "o", set: "priority", to: 5 })).toEqual({ dropped: "caps" });
    expect(applyTaskOp(s, { opId: "o", set: "due", to: "nope" })).toEqual({ dropped: "caps" });
    const cleared = applyTaskOp(s, { opId: "o", set: "due", to: null });
    expect("next" in cleared && "due" in cleared.next).toBe(false);
    const un = applyTaskOp(s, { opId: "o", assign: null });
    expect("next" in un && un.next.assignee).toBeUndefined();
    expect(applyTaskOp(s, { opId: "o", assign: "Carol" })).toEqual({
      next: { ...s, assignee: "carol" },
    });
  });

  it("adds, edits and removes sub-tasks", () => {
    const s = snap();
    const added = applyTaskOp(s, { opId: "o", addSubtask: "Fix", id: "s2" });
    expect("next" in added && added.next.subtasks.map((t) => t.id)).toEqual(["s1", "s2"]);
    const edited = applyTaskOp(s, { opId: "o", subtask: "s1", status: "done", title: "Repro it" });
    expect("next" in edited && edited.next.subtasks[0]).toEqual({
      id: "s1",
      title: "Repro it",
      status: "done",
    });
    const removed = applyTaskOp(s, { opId: "o", subtask: "s1", remove: true });
    expect("next" in removed && removed.next.subtasks).toEqual([]);
    expect(applyTaskOp(s, { opId: "o", subtask: "s1" })).toEqual({ dropped: "same" });
  });
});

describe("applyTaskSet", () => {
  it("reports a gap when v skips", () => {
    expect(applyTaskSet(snap({ v: 3 }), { v: 5, fields: {} })).toBe("gap");
    expect(applyTaskSet(snap({ v: 3 }), { v: 3, fields: {} })).toBe("gap");
  });

  it("applies the next version, clearing with null", () => {
    const next = applyTaskSet(snap({ v: 3 }), {
      v: 4,
      fields: { status: "done", assignee: null, due: null, notes: null },
      applied: ["z"],
    });
    expect(next).toEqual({
      ...snap({ v: 4 }),
      status: "done",
      applied: ["z"],
      assignee: undefined,
      due: undefined,
      notes: undefined,
    });
    expect(next).not.toHaveProperty("assignee");
  });
});

describe("task turn", () => {
  it("is the assignee while todo or doing", () => {
    expect(taskTurn(snap({ status: "todo" }), false)).toBe("bob");
    expect(taskTurn(snap({ status: "doing" }), false)).toBe("bob");
  });
  it("is the owner when blocked", () => {
    expect(taskTurn(snap({ status: "blocked" }), false)).toBe("alice");
  });
  it("is nobody when done", () => {
    expect(taskTurn(snap({ status: "done" }), false)).toBeUndefined();
  });
  it("is the owner with no assignee", () => {
    const { assignee: _a, ...s } = snap();
    expect(taskTurn(s, false)).toBe("alice");
  });
  it("is nobody when unshared", () => {
    expect(taskTurn(snap(), true)).toBeUndefined();
  });

  it("taskWaiting is me, them or none", () => {
    expect(taskWaiting(snap(), "Bob", false)).toBe("me");
    expect(taskWaiting(snap(), "alice", false)).toBe("them");
    expect(taskWaiting(snap(), "carol", false)).toBe("none");
    expect(taskWaiting(snap({ status: "done" }), "bob", false)).toBe("none");
  });

  it("taskWaiting is none for a member who is neither owner nor assignee", () => {
    expect(taskWaiting(snap({ status: "blocked" }), "carol", false)).toBe("none");
  });
});

describe("loudFor", () => {
  it("is assigned when the assignee becomes me", () => {
    expect(loudFor(snap({ assignee: "carol" }), snap({ assignee: "bob" }), "bob")).toBe("assigned");
    expect(loudFor(snap(), snap({ v: 4 }), "bob")).toBeUndefined();
  });
  it("is done for the owner when the status becomes done", () => {
    expect(loudFor(snap(), snap({ status: "done" }), "alice")).toBe("done");
    expect(loudFor(snap({ status: "done" }), snap({ status: "done" }), "alice")).toBeUndefined();
    expect(loudFor(snap(), snap({ status: "done" }), "carol")).toBeUndefined();
  });
  it("is owner on a handover", () => {
    expect(
      loudFor(snap({ owner: "alice" }), snap({ owner: "carol", assignee: "bob" }), "carol"),
    ).toBe("owner");
  });
  it("is undefined for a title change", () => {
    expect(loudFor(snap(), snap({ title: "New" }), "alice")).toBeUndefined();
    expect(loudFor(snap(), snap({ title: "New" }), "bob")).toBeUndefined();
  });
});

describe("fix round 1", () => {
  const reasonOf = (f: () => unknown): string | undefined => {
    try {
      f();
    } catch (e) {
      return e instanceof TaskCapError ? e.reason : "plain";
    }
  };

  it("round-trips each marker kind alone", () => {
    const id = newTaskId();
    for (const m of [
      { readable: "r", taskId: id },
      { readable: "r", owner: "alice" },
      { readable: "r", snap: snap() },
      { readable: "r", set: { v: 2, fields: { title: "t" } } },
      { readable: "r", op: { opId: "o", assign: "bob" } },
      { readable: "r", unshared: true as const },
      { readable: "r", resync: 0 },
    ] satisfies TaskMessage[]) {
      expect(parseTaskMessage(formatTaskMessage(m))).toEqual(m);
    }
  });

  it("refuses to format anything a peer would reject", () => {
    expect(reasonOf(() => formatTaskMessage({ readable: "r", taskId: "short" }))).toBe("plain");
    expect(reasonOf(() => formatTaskMessage({ readable: "r", owner: "Bad Login" }))).toBe("plain");
    expect(reasonOf(() => formatTaskMessage({ readable: "r", owner: "Alice" }))).toBe("plain");
    expect(reasonOf(() => formatTaskMessage({ readable: "r", resync: -1 }))).toBe("plain");
    expect(reasonOf(() => formatTaskMessage({ readable: "r", resync: 1.5 }))).toBe("plain");
    expect(
      reasonOf(() =>
        formatTaskMessage({ readable: "r", set: { v: 2, fields: { title: "a".repeat(201) } } }),
      ),
    ).toBe("title");
    expect(reasonOf(() => formatTaskMessage({ readable: "r", set: { v: 0, fields: {} } }))).toBe(
      "plain",
    );
    expect(
      reasonOf(() =>
        formatTaskMessage({ readable: "r", op: { opId: "o", set: "notes", to: "a".repeat(2001) } }),
      ),
    ).toBe("notes");
    expect(
      reasonOf(() =>
        formatTaskMessage({
          readable: "r",
          op: { opId: "o", addSubtask: "a".repeat(201), id: "x" },
        }),
      ),
    ).toBe("subTitle");
    expect(
      reasonOf(() =>
        formatTaskMessage({ readable: "r", op: { opId: "o", set: "priority", to: 9 } }),
      ),
    ).toBe("plain");
  });

  it("applyTaskOp drops a change whose result would not fit the encoded limit", () => {
    const sub = (i: number) => ({ id: `s${i}`, title: "ع".repeat(200), status: "todo" as const });
    const s = snap({
      title: "ع".repeat(200),
      notes: undefined,
      subtasks: Array.from({ length: 19 }, (_, i) => sub(i)),
    });
    expect(() => checkTaskCaps(s)).not.toThrow();
    expect(applyTaskOp(s, { opId: "o", addSubtask: "ع".repeat(200), id: "new" })).toEqual({
      dropped: "caps",
    });
    expect(applyTaskOp(s, { opId: "o", addSubtask: "x", id: "new" })).toHaveProperty("next");
  });

  it("parse applies the core tag rule", () => {
    const parse = (tags: unknown) =>
      parseTaskMessage(`hi\njarvis-task-snap:${b64({ ...snap(), tags })}`);
    expect(parse(["+1"])).toBeUndefined();
    expect(parse(["a b"])).toBeUndefined();
    expect(parse(["x".repeat(33)])).toBeUndefined();
    expect(parse(["B", "a", "a"])?.snap?.tags).toEqual(["a", "b"]);
    expect(parse(["عمل"])?.snap?.tags).toEqual(["عمل"]);
  });
});
