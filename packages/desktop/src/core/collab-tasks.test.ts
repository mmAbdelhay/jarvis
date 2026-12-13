import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatTaskMessage,
  newTaskId,
  parseTaskMessage,
  type TaskMessage,
  type TaskOp,
  type TaskSnapshot,
  TaskCapError,
} from "@jarvis/core";
import { createTodoStore, type TodoStore } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTasksService, type TasksService } from "./collab-tasks.js";

vi.setConfig({ testTimeout: 30_000 });

const CONV = "conv".padEnd(22, "x");
const MEMBERS = ["alice", "bob", "carol"];

type Msg = {
  id: string;
  from: string;
  at: number;
  text: string;
  thread?: string;
  deleted?: boolean;
};

let dir: string;
let store: TodoStore;
let svc: TasksService;
let msgs: Msg[];
let seq: number;
let loud: { kind: string; by: string }[];
let activity: { by: string; text: string }[];
let unreachable: Set<string>;
let members: string[];
let selfLogin: string;
let logs: string[];
let failSends: number;

const parsed = (m: Msg): TaskMessage => parseTaskMessage(m.text) as TaskMessage;
const sentBySelf = (): Msg[] => msgs.filter((m) => m.from === selfLogin);
const lastSet = () =>
  sentBySelf()
    .map(parsed)
    .filter((p) => p.set)
    .at(-1)?.set;

beforeEach(() => {
  vi.useFakeTimers();
  dir = mkdtempSync(join(tmpdir(), "jarvis-tasks-"));
  let n = 0;
  let clock = 1000;
  store = createTodoStore(join(dir, "todos.db"), {
    now: () => ++clock,
    newId: () => `pt${++n}`.padEnd(8, "0"),
  });
  msgs = [];
  seq = 0;
  loud = [];
  activity = [];
  unreachable = new Set();
  members = MEMBERS;
  selfLogin = "alice";
  logs = [];
  failSends = 0;
  svc = makeSvc();
});

afterEach(() => {
  svc.dispose();
  store.close();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function makeSvc(): TasksService {
  return createTasksService({
    store,
    self: () => selfLogin,
    log: (l) => logs.push(l),
    send: async ({ conv, text, thread }) => {
      if (failSends > 0) {
        failSends--;
        throw new Error("offline");
      }
      const id = `m${++seq}`.padEnd(22, "x");
      msgs.push({ id, from: selfLogin, at: seq, text, ...(thread ? { thread } : {}) });
      return { conv, id };
    },
    thread: (_c, root) => msgs.filter((m) => m.id === root || m.thread === root),
    conversation: (conv) => (conv === CONV ? { id: conv, members } : undefined),
    reachable: (l) => !unreachable.has(l),
    readable: (key, vars) => `${key} ${vars.title ?? ""}`.trim(),
    loud: (e) => loud.push({ kind: e.kind, by: e.by }),
    activity: (e) => activity.push({ by: e.by, text: e.text }),
    changed: () => {},
    now: () => Date.now(),
  });
}

function mkPoint(title = "Fix login", subs: string[] = []): string {
  const list = store.createList("Work");
  const p = store.addPoint({ listId: list.id, title });
  for (const s of subs) store.addPoint({ listId: list.id, parentId: p.id, title: s });
  return p.id;
}

async function shared(
  over: { assignee?: string; owner?: "me" | "assignee" } = {},
  subs: string[] = [],
) {
  const pointId = mkPoint("Fix login", subs);
  const r = await svc.share({
    pointId,
    conv: CONV,
    owner: over.owner ?? "me",
    ...(over.assignee ? { assignee: over.assignee } : {}),
  });
  return { pointId, ...r };
}

/** Delivers a message from `from` into the thread, as the chat service does. */
function deliver(from: string, m: TaskMessage, thread: string | undefined, taskId?: string) {
  const text = formatTaskMessage({ ...(taskId ? { taskId } : {}), ...m });
  const id = `m${++seq}`.padEnd(22, "x");
  msgs.push({ id, from, at: seq, text, ...(thread ? { thread } : {}) });
  return {
    id,
    res: svc.onMessage({
      conv: CONV,
      id,
      sender: from,
      at: seq,
      text,
      ...(thread ? { thread } : {}),
    }),
  };
}

const op = (o: Record<string, unknown>): TaskOp => ({ opId: "op1", ...o }) as TaskOp;
const opMsg = (o: TaskOp): TaskMessage => ({ readable: "bob changed it", op: o });
const snapOf = (over: Partial<TaskSnapshot> = {}): TaskSnapshot => ({
  v: 2,
  owner: "alice",
  title: "Fix login",
  status: "todo",
  priority: 2,
  subtasks: [],
  tags: [],
  ...over,
});

describe("share", () => {
  it("posts one root whose text parses to taskId, owner and v1 snapshot", async () => {
    const { taskId, root, pointId } = await shared({ assignee: "bob" }, ["a", "b"]);
    expect(msgs).toHaveLength(1);
    const p = parsed(msgs[0] as Msg);
    expect(p.taskId).toBe(taskId);
    expect(p.owner).toBe("alice");
    expect(p.snap).toMatchObject({ v: 1, owner: "alice", assignee: "bob", title: "Fix login" });
    expect(p.snap?.subtasks.map((s) => s.title)).toEqual(["a", "b"]);
    expect(msgs[0]?.thread).toBeUndefined();
    expect(msgs[0]?.id).toBe(root);
    expect(store.share(pointId)).toMatchObject({
      taskId,
      root,
      role: "owner",
      state: "active",
      v: 1,
      assignee: "bob",
    });
  });

  it("refuses a point over the caps with TaskCapError and posts nothing", async () => {
    const pointId = mkPoint();
    store.updatePoint(pointId, { notes: "x".repeat(2001) });
    await expect(svc.share({ pointId, conv: CONV, owner: "me" })).rejects.toBeInstanceOf(
      TaskCapError,
    );
    expect(msgs).toHaveLength(0);
    expect(store.share(pointId)).toBeUndefined();
  });

  it("refuses an assignee who is not a member or not reachable", async () => {
    const pointId = mkPoint();
    await expect(
      svc.share({ pointId, conv: CONV, owner: "me", assignee: "mallory" }),
    ).rejects.toMatchObject({ reason: "assignee" });
    unreachable.add("bob");
    await expect(
      svc.share({ pointId, conv: CONV, owner: "me", assignee: "bob" }),
    ).rejects.toMatchObject({ reason: "unreachable" });
    await expect(svc.share({ pointId, conv: CONV, owner: "assignee" })).rejects.toMatchObject({
      reason: "assignee",
    });
    expect(msgs).toHaveLength(0);
  });

  it("refuses a point that is already shared or a sub-task", async () => {
    const { pointId } = await shared();
    await expect(svc.share({ pointId, conv: CONV, owner: "me" })).rejects.toMatchObject({
      reason: "shared",
    });
    const child = store.addPoint({
      listId: store.point(pointId)?.listId as string,
      parentId: pointId,
      title: "c",
    });
    await expect(svc.share({ pointId: child.id, conv: CONV, owner: "me" })).rejects.toMatchObject({
      reason: "subtask",
    });
  });

  it("share of a point with grandchildren needs confirmDeep and omits them", async () => {
    const pointId = mkPoint("Fix login", ["child"]);
    const listId = store.point(pointId)?.listId as string;
    const child = store.points(listId).find((p) => p.parentId === pointId) as { id: string };
    store.addPoint({ listId, parentId: child.id, title: "grandchild" });
    await expect(svc.share({ pointId, conv: CONV, owner: "me" })).rejects.toMatchObject({
      reason: "deep",
    });
    expect(msgs).toHaveLength(0);
    await svc.share({ pointId, conv: CONV, owner: "me", confirmDeep: true });
    expect(parsed(msgs[0] as Msg).snap?.subtasks.map((s) => s.title)).toEqual(["child"]);
  });

  it("owner = assignee stores a mirror share on the sharer's side", async () => {
    const { pointId } = await shared({ assignee: "bob", owner: "assignee" });
    expect(parsed(msgs[0] as Msg).owner).toBe("bob");
    expect(store.share(pointId)).toMatchObject({ role: "mirror", owner: "bob" });
  });
});

describe("owner", () => {
  it("coalesces three edits within 1 s into one set with v+1", async () => {
    const { pointId, taskId } = await shared();
    store.updatePoint(pointId, { title: "One" });
    svc.ownerEdited(pointId);
    store.updatePoint(pointId, { status: "doing" });
    svc.ownerEdited(pointId);
    store.updatePoint(pointId, { priority: 1 });
    svc.ownerEdited(pointId);
    await vi.advanceTimersByTimeAsync(900);
    expect(msgs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(msgs).toHaveLength(2);
    expect(lastSet()).toMatchObject({
      v: 2,
      fields: { title: "One", status: "doing", priority: 1 },
    });
    expect(msgs[1]?.thread).toBe(msgs[0]?.id);
    expect(store.shareByTask(taskId)?.v).toBe(2);
  });

  it("posts nothing for an edit that changes nothing", async () => {
    const { pointId } = await shared();
    svc.ownerEdited(pointId);
    await vi.advanceTimersByTimeAsync(1500);
    expect(msgs).toHaveLength(1);
  });

  it("applies a member's op, updates the point and lists the op id in applied", async () => {
    const { pointId, taskId, root } = await shared({}, ["a"]);
    const sub = store.points().find((p) => p.parentId === pointId) as { id: string };
    const r = deliver(
      "bob",
      opMsg(op({ opId: "o1", subtask: sub.id, status: "done" })),
      root,
      taskId,
    );
    expect(r.res.handled).toBe(true);
    deliver("bob", opMsg(op({ opId: "o2", set: "status", to: "doing" })), root, taskId);
    expect(store.point(sub.id)?.status).toBe("done");
    expect(store.point(pointId)?.status).toBe("doing");
    await vi.advanceTimersByTimeAsync(1100);
    expect(lastSet()).toMatchObject({ v: 2, applied: ["o1", "o2"] });
    expect(activity.map((a) => a.by)).toEqual(["bob", "bob"]);
  });

  it("owner posts a dropped line for an op on a deleted sub-task", async () => {
    const { taskId, root } = await shared();
    deliver("bob", opMsg(op({ opId: "gone", subtask: "nope", status: "done" })), root, taskId);
    await vi.advanceTimersByTimeAsync(1100);
    const last = sentBySelf().at(-1) as Msg;
    expect(last.text.split("\n")[0]).toMatch(/^dropped/);
    expect(parsed(last).set).toMatchObject({ v: 2, fields: {}, applied: ["gone"] });
  });

  it("drops an op that assigns a non-member", async () => {
    const { pointId, taskId, root } = await shared();
    deliver("bob", opMsg(op({ opId: "x", assign: "mallory" })), root, taskId);
    expect(store.share(pointId)?.assignee).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1100);
    expect(lastSet()?.applied).toEqual(["x"]);
  });

  it("assign puts the assignee on the share row and posts it", async () => {
    const { pointId } = await shared();
    await svc.assign({ pointId, assignee: "carol" });
    await vi.advanceTimersByTimeAsync(1100);
    expect(lastSet()).toMatchObject({ v: 2, fields: { assignee: "carol" } });
    await expect(svc.assign({ pointId, assignee: "mallory" })).rejects.toMatchObject({
      reason: "assignee",
    });
  });
});

describe("trust", () => {
  it("ignores a snapshot from a non-owner member", async () => {
    const { pointId, taskId, root } = await shared();
    const r = deliver(
      "bob",
      { readable: "x", snap: snapOf({ v: 9, title: "Hacked", owner: "bob" }) },
      root,
      taskId,
    );
    expect(r.res).toEqual({ handled: true, quiet: true });
    expect(store.point(pointId)?.title).toBe("Fix login");
    expect(store.shareByTask(taskId)?.owner).toBe("alice");
    deliver("bob", { readable: "x", set: { v: 2, fields: { title: "Hacked" } } }, root, taskId);
    deliver("bob", { readable: "x", owner: "bob", snap: snapOf({ owner: "bob" }) }, root, taskId);
    deliver("bob", { readable: "x", unshared: true }, root, taskId);
    expect(store.point(pointId)?.title).toBe("Fix login");
    expect(store.shareByTask(taskId)).toMatchObject({
      owner: "alice",
      state: "active",
      role: "owner",
    });
  });

  it("ignores a task marker in another thread", async () => {
    const { pointId, taskId, root } = await shared();
    const other = deliver(
      "carol",
      { readable: "other", taskId: newTaskId(), snap: snapOf({ owner: "carol" }) },
      undefined,
    ).id;
    deliver("bob", opMsg(op({ set: "title", to: "Elsewhere" })), other, taskId);
    deliver("bob", opMsg(op({ set: "title", to: "No thread" })), undefined, taskId);
    deliver("bob", opMsg(op({ set: "title", to: "Wrong id" })), root, newTaskId());
    expect(store.point(pointId)?.title).toBe("Fix login");
    await vi.advanceTimersByTimeAsync(1500);
    expect(msgs.filter((m) => m.from === "alice")).toHaveLength(1);
  });

  it("ignores everything from a sender who is not in the conversation", async () => {
    const { pointId, taskId, root } = await shared();
    const r = deliver("mallory", opMsg(op({ set: "title", to: "Mallory" })), root, taskId);
    expect(r.res).toEqual({ handled: true, quiet: true });
    deliver("mallory", { readable: "x", resync: 0 }, root, taskId);
    expect(store.point(pointId)?.title).toBe("Fix login");
    await vi.advanceTimersByTimeAsync(1500);
    expect(sentBySelf()).toHaveLength(1);
  });

  it("ignores everything for a task I left", async () => {
    const { pointId, taskId, root } = await shared();
    store.markLeft(taskId);
    deliver("bob", opMsg(op({ set: "title", to: "Late" })), root, taskId);
    expect(store.point(pointId)?.title).toBe("Fix login");
  });

  it("plain text is not handled", () => {
    expect(svc.onMessage({ conv: CONV, id: "m", sender: "bob", at: 1, text: "hello" })).toEqual({
      handled: false,
      quiet: false,
    });
  });
});

describe("ownership", () => {
  it("makeOwner posts owner marker plus snapshot and turns my share into a mirror", async () => {
    const { pointId, taskId, root } = await shared();
    store.updatePoint(pointId, { status: "doing" });
    svc.ownerEdited(pointId);
    await svc.makeOwner({ pointId, login: "bob" });
    const last = parsed(sentBySelf().at(-1) as Msg);
    expect(last.owner).toBe("bob");
    expect(last.snap).toMatchObject({ owner: "bob", status: "doing" });
    expect(sentBySelf().at(-1)?.thread).toBe(root);
    expect(store.shareByTask(taskId)).toMatchObject({
      role: "mirror",
      owner: "bob",
      v: last.snap?.v,
    });
    await vi.advanceTimersByTimeAsync(2000);
    const count = msgs.length;
    deliver("carol", opMsg(op({ set: "title", to: "Too late" })), root, taskId);
    await vi.advanceTimersByTimeAsync(2000);
    expect(msgs).toHaveLength(count + 1);
    await expect(svc.makeOwner({ pointId, login: "carol" })).rejects.toMatchObject({
      reason: "notOwner",
    });
  });

  it("makeOwner refuses a non-member or unreachable login", async () => {
    const { pointId } = await shared();
    await expect(svc.makeOwner({ pointId, login: "mallory" })).rejects.toBeTruthy();
    unreachable.add("bob");
    await expect(svc.makeOwner({ pointId, login: "bob" })).rejects.toMatchObject({
      reason: "unreachable",
    });
  });

  it("new owner applies ops posted after the last snapshot that it did not apply", async () => {
    const pointId = mkPoint("Fix login", ["a"]);
    const sub = store.points().find((p) => p.parentId === pointId) as { id: string };
    const taskId = newTaskId();
    const root = deliver(
      "bob",
      { readable: "shared", taskId, owner: "bob", snap: snapOf({ v: 1, owner: "bob" }) },
      undefined,
    ).id;
    store.putShare({
      pointId,
      taskId,
      conv: CONV,
      root,
      owner: "bob",
      v: 1,
      role: "mirror",
      state: "active",
    });
    // Before the handover snapshot: the snapshot is the truth, this op is not replayed.
    deliver("carol", opMsg(op({ opId: "o1", set: "priority", to: 1 })), root, taskId);
    const ownerText = formatTaskMessage({
      readable: "owner",
      taskId,
      owner: "alice",
      snap: snapOf({
        v: 3,
        owner: "alice",
        applied: ["o3"],
        subtasks: [{ id: sub.id, title: "a", status: "todo" }],
      }),
    });
    const ownerId = `m${++seq}`.padEnd(22, "x");
    msgs.push({ id: ownerId, from: "bob", at: seq, text: ownerText, thread: root });
    // After it, already stored when the message is processed: o3 is in applied, o2 and o4 are not.
    for (const o of [
      op({ opId: "o3", set: "priority", to: 3 }),
      op({ opId: "o2", subtask: sub.id, status: "done" }),
      op({ opId: "o4", set: "status", to: "doing" }),
    ]) {
      msgs.push({
        id: `m${++seq}`.padEnd(22, "x"),
        from: "carol",
        at: seq,
        text: formatTaskMessage({ taskId, ...opMsg(o) }),
        thread: root,
      });
    }
    store.addPending(taskId, "o4", "{}", 1);
    const r = svc.onMessage({
      conv: CONV,
      id: ownerId,
      sender: "bob",
      at: seq,
      text: ownerText,
      thread: root,
    });
    expect(r.quiet).toBe(false);
    expect(loud).toEqual([{ kind: "owner", by: "bob" }]);
    expect(store.shareByTask(taskId)).toMatchObject({ role: "owner", owner: "alice", v: 3 });
    expect(store.point(pointId)).toMatchObject({ status: "doing", priority: 2 });
    expect(store.point(sub.id)?.status).toBe("done");
    expect(store.pending(taskId)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1100);
    expect(lastSet()).toMatchObject({ v: 4, applied: ["o2", "o4"] });
  });

  it("is not loud for an owner marker naming someone else", async () => {
    const pointId = mkPoint();
    const taskId = newTaskId();
    const root = deliver(
      "bob",
      { readable: "shared", taskId, owner: "bob", snap: snapOf({ v: 1, owner: "bob" }) },
      undefined,
    ).id;
    store.putShare({
      pointId,
      taskId,
      conv: CONV,
      root,
      owner: "bob",
      v: 1,
      role: "mirror",
      state: "active",
    });
    deliver(
      "bob",
      { readable: "owner", owner: "carol", snap: snapOf({ v: 2, owner: "carol" }) },
      root,
      taskId,
    );
    expect(store.shareByTask(taskId)).toMatchObject({ role: "mirror", owner: "carol" });
    expect(loud).toEqual([]);
  });
});

describe("unshare and resync", () => {
  it("unshare posts the state marker; later ops are ignored", async () => {
    const { pointId, taskId, root } = await shared();
    await svc.unshare({ pointId });
    const last = parsed(sentBySelf().at(-1) as Msg);
    expect(last.unshared).toBe(true);
    expect(store.shareByTask(taskId)?.state).toBe("unshared");
    expect(store.point(pointId)).toBeDefined();
    deliver("bob", opMsg(op({ set: "title", to: "After" })), root, taskId);
    await vi.advanceTimersByTimeAsync(1500);
    expect(store.point(pointId)?.title).toBe("Fix login");
    expect(msgs.filter((m) => m.from === "alice")).toHaveLength(2);
    expect(svc.list("done")).toHaveLength(1);
  });

  it("resync answers with a full snapshot at most once a minute", async () => {
    const { taskId, root } = await shared();
    deliver("bob", { readable: "resync", resync: 0 }, root, taskId);
    await vi.advanceTimersByTimeAsync(0);
    const snaps = () => sentBySelf().filter((m) => parsed(m).snap && m.thread).length;
    expect(snaps()).toBe(1);
    deliver("carol", { readable: "resync", resync: 0 }, root, taskId);
    await vi.advanceTimersByTimeAsync(0);
    expect(snaps()).toBe(1);
    await vi.advanceTimersByTimeAsync(61_000);
    deliver("carol", { readable: "resync", resync: 0 }, root, taskId);
    await vi.advanceTimersByTimeAsync(0);
    expect(snaps()).toBe(2);
    expect(
      sentBySelf()
        .filter((m) => m.thread)
        .map((m) => parsed(m).snap?.v),
    ).toEqual([2, 3]);
  });
});

describe("alerts and views", () => {
  it("onMessage is loud only for assigned-to-me, done-on-my-point and owner-to-me", async () => {
    const { pointId, taskId, root } = await shared();
    // Not loud: a title change and an in-progress status.
    expect(
      deliver("bob", opMsg(op({ opId: "a", set: "title", to: "T" })), root, taskId).res.quiet,
    ).toBe(true);
    expect(
      deliver("bob", opMsg(op({ opId: "b", set: "status", to: "doing" })), root, taskId).res.quiet,
    ).toBe(true);
    expect(loud).toEqual([]);
    // Done on my point.
    expect(
      deliver("bob", opMsg(op({ opId: "c", set: "status", to: "done" })), root, taskId).res.quiet,
    ).toBe(false);
    expect(loud).toEqual([{ kind: "done", by: "bob" }]);
    // Assigned to me by a member.
    store.putShare({
      ...(store.shareByTask(taskId) as never as Parameters<TodoStore["putShare"]>[0]),
      assignee: "carol",
    });
    expect(deliver("bob", opMsg(op({ opId: "d", assign: "alice" })), root, taskId).res.quiet).toBe(
      false,
    );
    expect(loud.at(-1)).toEqual({ kind: "assigned", by: "bob" });
    expect(pointId).toBeTruthy();
  });

  it("never alerts for my own messages", async () => {
    const { taskId, root } = await shared({ assignee: "alice" });
    const text = formatTaskMessage({ readable: "x", taskId, snap: snapOf({ assignee: "alice" }) });
    const r = svc.onMessage({ conv: CONV, id: "mm", sender: "alice", at: 1, text, thread: root });
    expect(r).toEqual({ handled: true, quiet: true });
    expect(loud).toEqual([]);
    expect(activity).toEqual([]);
  });

  it("views carry waiting, subtask counts and unreachable members", async () => {
    const { pointId, root } = await shared({ assignee: "bob" }, ["a", "b"]);
    const sub = store.points().find((p) => p.parentId === pointId) as { id: string };
    store.updatePoint(sub.id, { status: "done" });
    unreachable.add("bob");
    const v = svc.forConv(CONV).get(root);
    expect(v).toMatchObject({
      role: "owner",
      waiting: "them",
      subtasks: { done: 1, total: 2 },
      unreachable: ["bob"],
      state: "active",
      pending: 0,
    });
    expect(svc.list("them")).toHaveLength(1);
    expect(svc.list("me")).toHaveLength(0);
    expect(await svc.forward(pointId, { set: "status", to: "done" })).toBe(false);
  });

  it("rebuilds the last posted snapshot at start so a later edit diffs against it", async () => {
    const { pointId } = await shared();
    svc.dispose();
    svc = makeSvc();
    store.updatePoint(pointId, { title: "Renamed" });
    svc.ownerEdited(pointId);
    await vi.advanceTimersByTimeAsync(1100);
    expect(lastSet()).toMatchObject({ v: 2, fields: { title: "Renamed" } });
  });
});

describe("hostile and oversized input", () => {
  it("drops an op with a blank title and acks it, without throwing", async () => {
    const { pointId, taskId, root } = await shared({}, ["a"]);
    const sub = store.points().find((p) => p.parentId === pointId) as { id: string };
    for (const o of [
      op({ opId: "b1", set: "title", to: "   " }),
      op({ opId: "b2", subtask: sub.id, title: "  " }),
      op({ opId: "b3", addSubtask: " ", id: "newsub" }),
    ]) {
      expect(() => deliver("bob", opMsg(o), root, taskId)).not.toThrow();
    }
    expect(store.point(pointId)?.title).toBe("Fix login");
    expect(store.point(sub.id)?.title).toBe("a");
    await vi.advanceTimersByTimeAsync(1100);
    const last = sentBySelf().at(-1) as Msg;
    expect(last.text.split("\n")[0]).toMatch(/^dropped/);
    expect(parsed(last).set?.applied).toEqual(["b1", "b2", "b3"]);
  });

  it("onMessage never throws: a failing dependency is logged and the text ignored", async () => {
    const { taskId, root } = await shared();
    members = new Proxy([] as string[], {
      get() {
        throw new Error("boom");
      },
    });
    const r = deliver("bob", opMsg(op({ set: "title", to: "x" })), root, taskId).res;
    expect(r).toEqual({ handled: true, quiet: true });
    expect(logs.join("\n")).toMatch(/failed/);
    expect(svc.onMessage({ conv: CONV, id: "z", sender: "bob", at: 1, text: "plain" })).toEqual({
      handled: false,
      quiet: false,
    });
  });

  it("malformed task text is handled and quiet", () => {
    const r = svc.onMessage({
      conv: CONV,
      id: "z",
      sender: "bob",
      at: 1,
      text: "hi\njarvis-task-op:@@@",
      thread: "t",
    });
    expect(r).toEqual({ handled: true, quiet: true });
  });

  it("an ownership snapshot that cannot be written still makes me owner and posts my copy", async () => {
    const pointId = mkPoint("Fix login", ["a"]);
    const other = store.addPoint({ listId: store.createList("Other").id, title: "unrelated" });
    const taskId = newTaskId();
    const root = deliver(
      "bob",
      { readable: "shared", taskId, owner: "bob", snap: snapOf({ v: 1, owner: "bob" }) },
      undefined,
    ).id;
    store.putShare({
      pointId,
      taskId,
      conv: CONV,
      root,
      owner: "bob",
      v: 1,
      role: "mirror",
      state: "active",
    });
    const bad = snapOf({
      v: 5,
      owner: "alice",
      title: "Theirs",
      subtasks: [{ id: other.id, title: "x", status: "todo" }],
    });
    deliver("bob", { readable: "owner", owner: "alice", snap: bad }, root, taskId);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.shareByTask(taskId)).toMatchObject({ role: "owner", owner: "alice" });
    expect(store.point(pointId)?.title).toBe("Fix login");
    expect(store.point(other.id)?.title).toBe("unrelated");
    const full = sentBySelf()
      .map(parsed)
      .find((p) => p.snap);
    expect(full?.snap).toMatchObject({ title: "Fix login", owner: "alice" });
    expect(full?.snap?.v).toBeGreaterThan(5);
  });

  it("trims applied ids so a near-cap set still goes out", async () => {
    const ar = (n: number, c = "ب") => c.repeat(n);
    const pointId = mkPoint(ar(200));
    const listId = store.point(pointId)?.listId as string;
    store.updatePoint(pointId, { notes: ar(2000) });
    for (let i = 0; i < 12; i++) store.addPoint({ listId, parentId: pointId, title: ar(150, "ت") });
    const { taskId, root } = await svc.share({ pointId, conv: CONV, owner: "me" }).then((r) => r);
    for (let i = 0; i < 50; i++) {
      deliver(
        "bob",
        opMsg(op({ opId: `op-${"x".repeat(26)}-${i}`, subtask: "nope", status: "done" })),
        root,
        taskId,
      );
    }
    store.updatePoint(pointId, { notes: ar(1999) });
    const kid = store.points(listId).find((p) => p.parentId === pointId) as { id: string };
    store.updatePoint(kid.id, { title: ar(149, "ت") });
    svc.ownerEdited(pointId);
    await vi.advanceTimersByTimeAsync(1100);
    const set = lastSet();
    expect(set?.v).toBe(2);
    expect(set?.applied?.length ?? 0).toBeLessThan(50);
    expect(store.shareByTask(taskId)?.v).toBe(2);
    expect(logs).toEqual([]);
  });

  it("keeps the batch on a failed send, retries, and gives up after three", async () => {
    const { pointId, taskId, root } = await shared();
    deliver("bob", opMsg(op({ opId: "keep", subtask: "nope" })), root, taskId);
    failSends = 1;
    await vi.advanceTimersByTimeAsync(1100);
    expect(store.shareByTask(taskId)?.v).toBe(1);
    expect(logs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1100);
    expect(lastSet()).toMatchObject({ v: 2, applied: ["keep"] });

    deliver("bob", opMsg(op({ opId: "lost", subtask: "nope" })), root, taskId);
    failSends = 3;
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.shareByTask(taskId)?.v).toBe(2);
    expect(logs).toHaveLength(4);
    store.updatePoint(pointId, { title: "After" });
    svc.ownerEdited(pointId);
    await vi.advanceTimersByTimeAsync(1100);
    const set = lastSet();
    expect(set).toMatchObject({ v: 3, fields: { title: "After" } });
    expect(set?.applied).toBeUndefined();
  });

  it("a resync and a coalesced flush that fire together post v2 and v3, never the same v twice", async () => {
    const { pointId, taskId, root } = await shared();
    store.updatePoint(pointId, { title: "Changed" });
    svc.ownerEdited(pointId);
    await vi.advanceTimersByTimeAsync(990);
    deliver("bob", { readable: "resync", resync: 0 }, root, taskId);
    await vi.advanceTimersByTimeAsync(1100);
    const vs = sentBySelf()
      .filter((m) => m.thread)
      .map(parsed)
      .map((p) => p.snap?.v ?? p.set?.v);
    expect(vs).toEqual([2, 3]);
    expect(store.shareByTask(taskId)?.v).toBe(3);
  });
});
