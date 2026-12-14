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
import { createTasksService, type TasksService, whenTasksUnavailable } from "./collab-tasks.js";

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
let activity: { by: string; text: string; quiet: boolean }[];
let unreachable: Set<string>;
let members: string[];
let selfLogin: string;
let logs: string[];
let failSends: number;
let prunedRoots: Set<string>;
let sendErrorText: string;
let sendFlags: (boolean | undefined)[];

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
  prunedRoots = new Set();
  sendErrorText = "offline";
  sendFlags = [];
  svc = makeSvc();
});

afterEach(() => {
  svc.dispose();
  store.close();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function makeSvc(clock: () => number = () => Date.now()): TasksService {
  return createTasksService({
    store,
    self: () => selfLogin,
    log: (l) => logs.push(l),
    send: async ({ conv, text, thread, allowPrunedRoot }) => {
      sendFlags.push(allowPrunedRoot);
      if (thread !== undefined && prunedRoots.has(thread) && allowPrunedRoot !== true) {
        throw new Error("No such thread");
      }
      if (failSends > 0) {
        failSends--;
        throw new Error(sendErrorText);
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
    activity: (e) => activity.push({ by: e.by, text: e.text, quiet: e.quiet }),
    changed: () => {},
    now: clock,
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

/** A thread root in the chat log that the service never saw (the share row is made by hand). */
function plantRoot(from: string, m: TaskMessage, _thread: undefined) {
  const id = `m${++seq}`.padEnd(22, "x");
  msgs.push({ id, from, at: seq, text: formatTaskMessage(m) });
  return { id };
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
    const root = plantRoot(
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
    // Before the handover snapshot but never listed by the old owner (it reached the new owner
    // first): replayed too, whatever its place in the thread.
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
    expect(store.point(pointId)).toMatchObject({ status: "doing", priority: 1 });
    expect(store.point(sub.id)?.status).toBe("done");
    expect(store.pending(taskId)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1100);
    expect(lastSet()).toMatchObject({ v: 4, applied: ["o1", "o2", "o4"] });
  });

  /** I am alice, a mirror of bob's task; `thread` is what the chat log holds when bob's handover
   *  arrives. Returns what the handover needs to be delivered. */
  function handoverSetup(
    before: { from: string; o: TaskOp }[] | ((subId: string) => { from: string; o: TaskOp }[]),
    opts: { priorSet?: { applied?: string[] }; applied?: string[]; pending?: string[] } = {},
  ) {
    const pointId = mkPoint("Fix login", ["a"]);
    const sub = store.points().find((p) => p.parentId === pointId) as { id: string };
    const taskId = newTaskId();
    const root = plantRoot(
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
    const put = (from: string, m: TaskMessage) =>
      msgs.push({
        id: `m${++seq}`.padEnd(22, "x"),
        from,
        at: seq,
        text: formatTaskMessage({ taskId, ...m }),
        thread: root,
      });
    for (const b of typeof before === "function" ? before(sub.id) : before) {
      put(b.from, opMsg(b.o));
    }
    if (opts.priorSet) {
      put("bob", {
        readable: "bob changed it",
        set: {
          v: 2,
          fields: {},
          ...(opts.priorSet.applied ? { applied: opts.priorSet.applied } : {}),
        },
      });
    }
    for (const id of opts.pending ?? []) store.addPending(taskId, id, "{}", 1);
    const text = formatTaskMessage({
      readable: "owner",
      taskId,
      owner: "alice",
      snap: snapOf({
        v: 5,
        owner: "alice",
        subtasks: [{ id: sub.id, title: "a", status: "todo" }],
        ...(opts.applied ? { applied: opts.applied } : {}),
      }),
    });
    const id = `m${++seq}`.padEnd(22, "x");
    msgs.push({ id, from: "bob", at: seq, text, thread: root });
    const handover = () =>
      svc.onMessage({ conv: CONV, id, sender: "bob", at: seq, text, thread: root });
    return { pointId, sub, taskId, root, handover };
  }

  it("replays an op that sat in the old owner's lost batch (before the handover, never listed)", async () => {
    const h = handoverSetup([
      { from: "carol", o: op({ opId: "lost1", set: "status", to: "doing" }) },
    ]);
    h.handover();
    expect(store.point(h.pointId)?.status).toBe("doing");
    await vi.advanceTimersByTimeAsync(1100);
    expect(lastSet()?.applied).toEqual(["lost1"]);
  });

  it("replays an op that reached the new owner before the handover but the old owner after it", async () => {
    // Order in the log: carol's op, then bob's owner marker; bob (now a mirror) ignored the op.
    const h = handoverSetup((sub) => [
      { from: "carol", o: op({ opId: "early", subtask: sub, status: "done" }) },
    ]);
    h.handover();
    expect(store.point(h.sub.id)?.status).toBe("done");
  });

  it("does not replay an op older than the old owner's previous post, or one any post lists", async () => {
    const h = handoverSetup(
      [
        { from: "carol", o: op({ opId: "stale", set: "priority", to: 1 }) },
        { from: "carol", o: op({ opId: "listed", set: "status", to: "blocked" }) },
      ],
      { priorSet: { applied: ["listed"] } },
    );
    h.handover();
    expect(store.point(h.pointId)).toMatchObject({ priority: 2, status: "todo" });
  });

  it("clears my own pending ops the handover snapshot lists, though they are not in the thread", async () => {
    const h = handoverSetup([], { applied: ["mine"], pending: ["mine", "other"] });
    h.handover();
    expect(store.pending(h.taskId).map((p) => p.opId)).toEqual(["other"]);
  });

  it("is not loud for an owner marker naming someone else", async () => {
    const pointId = mkPoint();
    const taskId = newTaskId();
    const root = plantRoot(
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
    // Every change is logged, the quiet ones as quiet (compose writes them as read).
    expect(activity.map((a) => a.quiet)).toEqual([true, true]);
    // Done on my point.
    expect(
      deliver("bob", opMsg(op({ opId: "c", set: "status", to: "done" })), root, taskId).res.quiet,
    ).toBe(false);
    expect(activity.at(-1)?.quiet).toBe(false);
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
    const root = plantRoot(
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

describe("mirror", () => {
  const TID = "T".repeat(22);
  const rootSnap = (over: Partial<TaskSnapshot> = {}) =>
    snapOf({
      v: 1,
      assignee: "bob",
      subtasks: [
        { id: "subA", title: "a", status: "todo" },
        { id: "subB", title: "b", status: "done" },
      ],
      ...over,
    });

  /** I am bob; alice shared a task with me. */
  function mirrorOf(over: Partial<TaskSnapshot> = {}) {
    selfLogin = "bob";
    const r = deliver(
      "alice",
      { readable: "alice shared", owner: "alice", snap: rootSnap(over) },
      undefined,
      TID,
    );
    const share = store.shareByTask(TID);
    return { root: r.id, r, share, pointId: share?.pointId as string };
  }
  const setMsg = (v: number, fields: object, applied?: string[]) =>
    ({
      readable: "alice changed",
      set: { v, fields, ...(applied ? { applied } : {}) },
    }) as TaskMessage;
  const resyncs = () => sentBySelf().filter((m) => parsed(m).resync !== undefined);

  it("a root from a member creates one mirror in the Shared list with the owner's sub-task ids", () => {
    const { r, share, pointId } = mirrorOf();
    expect(r.res).toEqual({ handled: true, quiet: false }); // assigned to me: loud
    expect(loud).toEqual([{ kind: "assigned", by: "alice" }]);
    expect(share).toMatchObject({
      role: "mirror",
      owner: "alice",
      state: "active",
      v: 1,
      assignee: "bob",
    });
    expect(store.point(pointId)?.listId).toBe(store.sharedList().id);
    const subs = store.points().filter((p) => p.parentId === pointId);
    expect(subs.map((p) => [p.id, p.title, p.status])).toEqual([
      ["subA", "a", "todo"],
      ["subB", "b", "done"],
    ]);
    expect(svc.list().map((v) => v.role)).toEqual(["mirror"]);
  });

  it("a re-delivered root creates no second mirror", () => {
    const { root, pointId } = mirrorOf({ title: "Fix login" });
    deliver(
      "alice",
      { readable: "again", owner: "alice", snap: rootSnap({ title: "Other" }) },
      undefined,
      TID,
    );
    expect(store.shares()).toHaveLength(1);
    expect(store.point(pointId)?.title).toBe("Fix login");
    expect(store.shareByTask(TID)?.root).toBe(root);
  });

  it("a root naming me the owner creates my owner copy", () => {
    selfLogin = "bob";
    deliver(
      "alice",
      { readable: "x", owner: "bob", snap: rootSnap({ owner: "bob", assignee: "bob" }) },
      undefined,
      TID,
    );
    expect(store.shareByTask(TID)).toMatchObject({ role: "owner", owner: "bob" });
  });

  it("ignores a root from a non-member, for a non-member owner, or when I am not a member", () => {
    selfLogin = "bob";
    deliver(
      "mallory",
      { readable: "x", owner: "mallory", snap: rootSnap({ owner: "mallory" }) },
      undefined,
      TID,
    );
    deliver(
      "alice",
      { readable: "x", owner: "mallory", snap: rootSnap({ owner: "mallory" }) },
      undefined,
      TID,
    );
    deliver(
      "alice",
      { readable: "x", owner: "carol", snap: rootSnap({ owner: "carol", assignee: undefined }) },
      undefined,
      TID,
    );
    members = ["alice", "carol"];
    deliver(
      "alice",
      { readable: "x", owner: "alice", snap: rootSnap({ owner: "alice" }) },
      undefined,
      TID,
    );
    expect(store.shares()).toHaveLength(0);
  });

  it("a root with colliding sub-task ids creates nothing", () => {
    mkPoint("x");
    const taken = store.points()[0]?.id as string;
    selfLogin = "bob";
    deliver(
      "alice",
      {
        readable: "x",
        owner: "alice",
        snap: rootSnap({ subtasks: [{ id: taken, title: "a", status: "todo" }] }),
      },
      undefined,
      TID,
    );
    expect(store.shares()).toHaveLength(0);
    expect(store.points().filter((p) => p.listId === store.sharedList().id)).toHaveLength(0);
  });

  it("a lower or equal v is ignored", () => {
    const { root, pointId } = mirrorOf();
    deliver("alice", { readable: "x", snap: rootSnap({ v: 1, title: "Same v" }) }, root, TID);
    expect(store.point(pointId)?.title).toBe("Fix login");
    deliver("alice", { readable: "x", snap: rootSnap({ v: 3, title: "Three" }) }, root, TID);
    expect(store.point(pointId)?.title).toBe("Three");
    deliver("alice", { readable: "x", snap: rootSnap({ v: 2, title: "Two" }) }, root, TID);
    deliver("alice", setMsg(3, { title: "Dup" }), root, TID);
    expect(store.point(pointId)?.title).toBe("Three");
    expect(store.shareByTask(TID)?.v).toBe(3);
  });

  it("applies the next set and a snapshot, only from the owner", () => {
    const { root, pointId } = mirrorOf();
    deliver("carol", setMsg(2, { title: "Hacked" }), root, TID);
    expect(store.point(pointId)?.title).toBe("Fix login");
    deliver("alice", setMsg(2, { title: "New", status: "doing", due: "2030-01-01" }), root, TID);
    expect(store.point(pointId)).toMatchObject({ title: "New", status: "doing" });
    expect(store.shareByTask(TID)?.v).toBe(2);
    deliver(
      "alice",
      {
        readable: "x",
        snap: rootSnap({ v: 5, subtasks: [{ id: "subC", title: "c", status: "todo" }] }),
      },
      root,
      TID,
    );
    expect(
      store
        .points()
        .filter((p) => p.parentId === pointId)
        .map((p) => p.id),
    ).toEqual(["subC"]);
  });

  it("a set with a gap posts one resync per minute", async () => {
    const { root } = mirrorOf();
    deliver("alice", setMsg(4, { title: "Gap" }), root, TID);
    await vi.advanceTimersByTimeAsync(0);
    expect(resyncs()).toHaveLength(1);
    expect(parsed(resyncs()[0] as Msg)).toMatchObject({ taskId: TID, resync: 1 });
    expect(resyncs()[0]?.thread).toBe(root);
    deliver("alice", setMsg(5, { title: "Gap2" }), root, TID);
    expect(resyncs()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 61_000);
    deliver("alice", setMsg(6, { title: "Gap3" }), root, TID);
    await vi.advanceTimersByTimeAsync(0);
    expect(resyncs()).toHaveLength(2);
  });

  it("an invalid snapshot is ignored and asks for a resync", async () => {
    const { root, pointId } = mirrorOf();
    mkPoint("other");
    const taken = store.points().find((p) => p.title === "other")?.id as string;
    deliver(
      "alice",
      {
        readable: "x",
        snap: rootSnap({ v: 2, subtasks: [{ id: taken, title: "c", status: "todo" }] }),
      },
      root,
      TID,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(store.shareByTask(TID)?.v).toBe(1);
    expect(
      store
        .points()
        .filter((p) => p.parentId === pointId)
        .map((p) => p.id),
    ).toEqual(["subA", "subB"]);
    expect(resyncs()).toHaveLength(1);
    // blank-title set result
    vi.setSystemTime(Date.now() + 61_000);
    deliver("alice", setMsg(2, { title: "  " }), root, TID);
    await vi.advanceTimersByTimeAsync(0);
    expect(resyncs()).toHaveLength(2);
    expect(store.point(pointId)?.title).toBe("Fix login");
  });

  it("forward stores a pending op, shows pending 1, and a set listing its id clears it", async () => {
    const { root, pointId } = mirrorOf();
    const ok = await svc.forward(pointId, { set: "status", to: "doing" });
    expect(ok).toBe(true);
    const sent = sentBySelf().at(-1) as Msg;
    expect(sent.thread).toBe(root);
    const o = parsed(sent).op as TaskOp;
    expect(parsed(sent).taskId).toBe(TID);
    expect(sent.text.split("\n")[0]).toMatch(/^\S/);
    expect(store.point(pointId)?.status).toBe("doing");
    expect(store.pending(TID).map((p) => p.opId)).toEqual([o.opId]);
    expect(svc.list()[0]?.pending).toBe(1);
    deliver("alice", setMsg(2, { status: "doing" }, [o.opId]), root, TID);
    expect(store.pending(TID)).toHaveLength(0);
    expect(svc.list()[0]?.pending).toBe(0);
    expect(store.point(pointId)?.status).toBe("doing");
  });

  it("the owner's set wins over an unconfirmed edit", async () => {
    const { root, pointId } = mirrorOf();
    await svc.forward(pointId, { set: "status", to: "doing" });
    const o = parsed(sentBySelf().at(-1) as Msg).op as TaskOp;
    deliver("alice", setMsg(2, {}, [o.opId]), root, TID);
    expect(store.point(pointId)?.status).toBe("todo");
  });

  it("after a restart a dropped set does not confirm an unconfirmed edit; the snapshot decides", async () => {
    const { root, pointId } = mirrorOf();
    await svc.forward(pointId, { set: "status", to: "doing" });
    const o = parsed(sentBySelf().at(-1) as Msg).op as TaskOp;
    svc.dispose();
    svc = makeSvc();
    await vi.advanceTimersByTimeAsync(0);
    expect(resyncs()).toHaveLength(1);
    deliver(
      "alice",
      { readable: "dropped x", set: { v: 2, fields: {}, applied: [o.opId] } },
      root,
      TID,
    );
    expect(store.pending(TID)).toHaveLength(1);
    expect(store.point(pointId)?.status).toBe("doing");
    deliver("alice", { readable: "x", snap: rootSnap({ v: 3, applied: [o.opId] }) }, root, TID);
    expect(store.point(pointId)?.status).toBe("todo");
    expect(store.pending(TID)).toHaveLength(0);
    expect(store.shareByTask(TID)?.v).toBe(3);
  });

  it("leave refuses a point that is not shared and deletes nothing", () => {
    const pointId = mkPoint("private");
    expect(() => svc.leave(pointId)).toThrow("not a shared point");
    expect(store.point(pointId)).toBeDefined();
  });

  it("a dropped line naming the op clears pending", async () => {
    const { root, pointId } = mirrorOf();
    await svc.forward(pointId, { subtask: "subA", status: "done" });
    const o = parsed(sentBySelf().at(-1) as Msg).op as TaskOp;
    deliver(
      "alice",
      { readable: "dropped x", set: { v: 2, fields: {}, applied: [o.opId] } },
      root,
      TID,
    );
    expect(store.pending(TID)).toHaveLength(0);
    expect(store.point("subA")?.status).toBe("todo");
  });

  it("forward refuses invalid ops, non-mirrors and offline sends, leaving no trace", async () => {
    const { pointId } = mirrorOf();
    const n = msgs.length;
    expect(await svc.forward(pointId, { set: "title", to: "  " })).toBe(false);
    expect(await svc.forward(pointId, { addSubtask: " ", id: "zz" })).toBe(false);
    expect(await svc.forward(pointId, { assign: "mallory" })).toBe(false);
    expect(await svc.forward(pointId, { set: "status", to: "todo" })).toBe(false);
    expect(await svc.forward(pointId, { subtask: "nope", status: "done" })).toBe(false);
    failSends = 1;
    expect(await svc.forward(pointId, { set: "status", to: "done" })).toBe(false);
    expect(msgs).toHaveLength(n);
    expect(store.pending(TID)).toHaveLength(0);
    expect(store.point(pointId)?.status).toBe("todo");
    expect(await svc.forward("missing", { set: "status", to: "done" })).toBe(false);
  });

  it("checkForward names what forward would refuse and touches nothing", () => {
    const { pointId } = mirrorOf();
    const n = msgs.length;
    expect(svc.checkForward(pointId, { set: "title", to: "  " })).toMatch(/not valid/);
    expect(svc.checkForward(pointId, { set: "title", to: "x".repeat(201) })).toMatch(/limit/);
    expect(svc.checkForward(pointId, { set: "notes", to: "x".repeat(2001) })).toMatch(/limit/);
    expect(svc.checkForward(pointId, { addSubtask: "", id: "zz" })).toBeDefined();
    expect(svc.checkForward(pointId, { assign: "mallory" })).toMatch(/not valid/);
    expect(svc.checkForward("missing", { set: "status", to: "done" })).toBeDefined();
    expect(svc.checkForward(pointId, { set: "status", to: "doing" })).toBeUndefined();
    expect(msgs).toHaveLength(n);
    expect(store.pending(TID)).toHaveLength(0);
  });

  it("forward adds a sub-task optimistically with the op's id", async () => {
    const { pointId } = mirrorOf();
    expect(await svc.forward(pointId, { addSubtask: "c", id: "subC" })).toBe(true);
    expect(store.point("subC")).toMatchObject({ title: "c", parentId: pointId });
  });

  it("an owner marker naming a third party updates the owner and applies its snapshot", () => {
    const { root, pointId } = mirrorOf();
    deliver(
      "alice",
      { readable: "x", owner: "carol", snap: rootSnap({ v: 2, owner: "carol", title: "Handed" }) },
      root,
      TID,
    );
    expect(store.shareByTask(TID)).toMatchObject({ owner: "carol", v: 2, role: "mirror" });
    expect(store.point(pointId)?.title).toBe("Handed");
    // carol is now the only valid sender
    deliver("alice", setMsg(3, { title: "Old owner" }), root, TID);
    expect(store.point(pointId)?.title).toBe("Handed");
    deliver("carol", setMsg(3, { title: "Carol" }), root, TID);
    expect(store.point(pointId)?.title).toBe("Carol");
  });

  it("an owner marker naming me turns my mirror into the owner copy", () => {
    const { root, pointId } = mirrorOf();
    deliver(
      "alice",
      { readable: "x", owner: "bob", snap: rootSnap({ v: 2, owner: "bob", title: "Mine" }) },
      root,
      TID,
    );
    expect(store.shareByTask(TID)).toMatchObject({ role: "owner", owner: "bob", v: 2 });
    expect(store.point(pointId)?.title).toBe("Mine");
  });

  describe("a full snapshot that does not list an old pending op", () => {
    const opMsgs = () => sentBySelf().filter((m) => parsed(m).op !== undefined);

    it("sends the op once more, once, and keeps waiting for the owner to list it", async () => {
      const { root, pointId } = mirrorOf();
      await svc.forward(pointId, { set: "priority", to: 1 });
      const opId = store.pending(TID)[0]?.opId as string;
      expect(opMsgs()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(40_000);
      deliver("alice", { readable: "alice sent all", snap: rootSnap({ v: 2 }) }, root, TID);
      await vi.advanceTimersByTimeAsync(10);
      expect(opMsgs().map((m) => parsed(m).op?.opId)).toEqual([opId, opId]);
      expect(store.pending(TID)).toHaveLength(1);
      deliver("alice", { readable: "alice sent all", snap: rootSnap({ v: 3 }) }, root, TID);
      await vi.advanceTimersByTimeAsync(10);
      expect(opMsgs()).toHaveLength(2);
      deliver("alice", setMsg(4, { priority: 1 }, [opId]), root, TID);
      expect(store.pending(TID)).toHaveLength(0);
    });

    it("leaves a young op alone: the owner has had no time to list it", async () => {
      const { root, pointId } = mirrorOf();
      await svc.forward(pointId, { set: "priority", to: 1 });
      await vi.advanceTimersByTimeAsync(5_000);
      deliver("alice", { readable: "alice sent all", snap: rootSnap({ v: 2 }) }, root, TID);
      expect(opMsgs()).toHaveLength(1);
      expect(store.pending(TID)).toHaveLength(1);
    });

    it("stops waiting for an op the snapshot already carries", async () => {
      const { root, pointId } = mirrorOf();
      await svc.forward(pointId, { set: "priority", to: 1 });
      await vi.advanceTimersByTimeAsync(40_000);
      deliver(
        "alice",
        { readable: "alice sent all", snap: rootSnap({ v: 2, priority: 1 }) },
        root,
        TID,
      );
      expect(opMsgs()).toHaveLength(1);
      expect(store.pending(TID)).toHaveLength(0);
    });

    it("drops an op the owner could not take (its sub-task is gone) and says so in the log", async () => {
      const { root, pointId } = mirrorOf();
      await svc.forward(pointId, { subtask: "subA", status: "done" });
      await vi.advanceTimersByTimeAsync(40_000);
      deliver(
        "alice",
        {
          readable: "alice sent all",
          snap: rootSnap({ v: 2, subtasks: [{ id: "subB", title: "b", status: "done" }] }),
        },
        root,
        TID,
      );
      expect(opMsgs()).toHaveLength(1);
      expect(store.pending(TID)).toHaveLength(0);
      expect(logs.some((l) => /dropped/.test(l))).toBe(true);
    });
  });

  it("after Stop sharing, sharing the same point again reaches a member who kept the stopped copy", () => {
    const { root, pointId } = mirrorOf();
    deliver("alice", { readable: "stopped", unshared: true }, root, TID);
    const kept = store.points().filter((p) => p.parentId === pointId);
    // The stopped copy keeps its content under ids of its own.
    expect(kept.map((p) => p.title).sort()).toEqual(["a", "b"]);
    expect(kept.map((p) => p.id)).not.toContain("subA");
    expect(kept.map((p) => p.id)).not.toContain("subB");
    const T2 = "U".repeat(22);
    const again = deliver(
      "alice",
      { readable: "alice shared", owner: "alice", snap: rootSnap() },
      undefined,
      T2,
    );
    expect(again.res.handled).toBe(true);
    const fresh = store.shareByTask(T2);
    expect(fresh).toMatchObject({ role: "mirror", state: "active" });
    const subs = store.points().filter((p) => p.parentId === fresh?.pointId);
    expect(subs.map((p) => p.id).sort()).toEqual(["subA", "subB"]);
    expect(store.shareByTask(TID)).toMatchObject({ state: "unshared" });
    expect(store.points().filter((p) => p.parentId === pointId)).toHaveLength(2);
  });

  it("a stopped copy archived before the fix still gives way to a new root", () => {
    const { pointId } = mirrorOf();
    // As an older build left it: unshared, children still under the owner's ids.
    const share = store.shareByTask(TID) as NonNullable<ReturnType<typeof store.shareByTask>>;
    store.putShare({ ...share, state: "unshared" });
    const T2 = "V".repeat(22);
    const again = deliver(
      "alice",
      { readable: "alice shared", owner: "alice", snap: rootSnap() },
      undefined,
      T2,
    );
    expect(again.res.handled).toBe(true);
    const fresh = store.shareByTask(T2);
    expect(fresh).toMatchObject({ role: "mirror", state: "active" });
    expect(
      store
        .points()
        .filter((p) => p.parentId === fresh?.pointId)
        .map((p) => p.id)
        .sort(),
    ).toEqual(["subA", "subB"]);
    expect(store.points().filter((p) => p.parentId === pointId)).toHaveLength(2);
  });

  it("a root whose sub-task ids belong to a live point is still refused", () => {
    const { pointId } = mirrorOf();
    const T2 = "W".repeat(22);
    deliver("alice", { readable: "alice shared", owner: "alice", snap: rootSnap() }, undefined, T2);
    expect(store.shareByTask(T2)).toBeUndefined();
    expect(
      store
        .points()
        .filter((p) => p.parentId === pointId)
        .map((p) => p.id)
        .sort(),
    ).toEqual(["subA", "subB"]);
  });

  it("an unshared marker from the owner archives the mirror and clears pending", async () => {
    const { root, pointId } = mirrorOf();
    await svc.forward(pointId, { set: "status", to: "doing" });
    deliver("carol", { readable: "x", unshared: true }, root, TID);
    expect(store.shareByTask(TID)?.state).toBe("active");
    deliver("alice", { readable: "alice stopped sharing", unshared: true }, root, TID);
    expect(store.shareByTask(TID)?.state).toBe("unshared");
    expect(store.pending(TID)).toHaveLength(0);
    expect(svc.list()[0]).toMatchObject({ state: "unshared", waiting: "none" });
    expect(await svc.forward(pointId, { set: "status", to: "done" })).toBe(false);
    deliver("alice", setMsg(2, { title: "late" }), root, TID);
    expect(store.point(pointId)?.title).toBe("Fix login");
  });

  it("after leave, a new snapshot or root does not recreate the point", async () => {
    const { root, pointId } = mirrorOf();
    const n = msgs.length;
    svc.leave(pointId);
    expect(store.point(pointId)).toBeUndefined();
    expect(store.hasLeft(TID)).toBe(true);
    expect(store.shares()).toHaveLength(0);
    deliver("alice", { readable: "x", snap: rootSnap({ v: 9 }) }, root, TID);
    deliver("alice", { readable: "x", owner: "alice", snap: rootSnap({ v: 9 }) }, undefined, TID);
    expect(store.shares()).toHaveLength(0);
    expect(store.points().filter((p) => p.listId === store.sharedList().id)).toHaveLength(0);
    expect(msgs.slice(n).every((m) => m.from === "alice")).toBe(true);
  });

  it("leave refuses an active owner share", async () => {
    selfLogin = "alice";
    const { pointId } = await shared();
    expect(() => svc.leave(pointId)).toThrow();
    expect(store.point(pointId)).toBeDefined();
  });

  it("my own messages never alert or change a mirror", () => {
    const { root, pointId } = mirrorOf();
    loud.length = 0;
    activity.length = 0;
    deliver("bob", setMsg(2, { title: "mine" }), root, TID);
    expect(loud).toEqual([]);
    expect(activity).toEqual([]);
    expect(store.point(pointId)?.title).toBe("Fix login");
  });
});

describe("owner caps", () => {
  it("checkOwnerEdit names each cap a shared owner's edit would pass, and writes nothing", async () => {
    const { pointId } = await shared({}, ["a"]);
    const sub = store.points().find((p) => p.parentId === pointId) as { id: string };
    expect(svc.checkOwnerEdit(pointId, { title: "x".repeat(201) })).toMatch(/title/);
    expect(svc.checkOwnerEdit(pointId, { notes: "x".repeat(2001) })).toMatch(/notes/);
    expect(svc.checkOwnerEdit(pointId, { subtask: { title: "x".repeat(201) } })).toMatch(
      /subTitle/,
    );
    expect(
      svc.checkOwnerEdit(pointId, { subtask: { id: sub.id, title: "y".repeat(201) } }),
    ).toMatch(/subTitle/);
    expect(svc.checkOwnerEdit(pointId, { title: "ok", notes: "fine" })).toBeUndefined();
    expect(svc.checkOwnerEdit(pointId, { notes: null })).toBeUndefined();
    expect(msgs).toHaveLength(1);
  });

  it("refuses a 31st sub-task", async () => {
    const pointId = mkPoint();
    const listId = store.point(pointId)?.listId as string;
    for (let i = 0; i < 30; i++) {
      store.addPointWithId({ id: `sub-${i}`, listId, parentId: pointId, title: `s${i}` });
    }
    await svc.share({ pointId, conv: CONV, owner: "me" });
    expect(svc.checkOwnerEdit(pointId, { subtask: { title: "one more" } })).toMatch(/subtasks/);
  });

  it("is quiet for a point that is not an active owner share", async () => {
    const { pointId } = await shared();
    const plain = store.addPoint({ listId: store.point(pointId)?.listId as string, title: "P" }).id;
    expect(svc.checkOwnerEdit(plain, { title: "x".repeat(900) })).toBeUndefined();
    await svc.unshare({ pointId });
    expect(svc.checkOwnerEdit(pointId, { title: "x".repeat(900) })).toBeUndefined();
  });

  it("one over-cap change never wedges the task: a later valid edit still syncs", async () => {
    const { pointId, taskId } = await shared();
    // Bypasses the service guard on purpose: defence in depth for flushNow.
    store.updatePoint(pointId, { notes: "n".repeat(2500) });
    svc.ownerEdited(pointId);
    await vi.advanceTimersByTimeAsync(1100);
    expect(logs.some((l) => /does not fit/.test(l))).toBe(true);
    expect(store.shareByTask(taskId)?.v).toBe(1);
    store.updatePoint(pointId, { title: "After" });
    svc.ownerEdited(pointId);
    await vi.advanceTimersByTimeAsync(1100);
    expect(lastSet()).toMatchObject({ v: 2, fields: { title: "After" } });
  });
});

describe("without a tasks service", () => {
  it("a task line is handled and quiet, other text is not ours", () => {
    const line = formatTaskMessage({
      readable: "bob did it",
      taskId: newTaskId(),
      set: { v: 2, fields: { status: "done" } },
    });
    expect(whenTasksUnavailable(line)).toEqual({ handled: true, quiet: true });
    expect(whenTasksUnavailable("hello\njarvis-task-set:!!!")).toEqual({
      handled: true,
      quiet: true,
    });
    expect(whenTasksUnavailable("jarvis-tasks.ts is broken")).toEqual({
      handled: false,
      quiet: false,
    });
  });
});

describe("a pruned thread root", () => {
  it("owner posts still go out, by the root id", async () => {
    const { pointId, taskId, root } = await shared();
    prunedRoots.add(root);
    msgs = msgs.filter((m) => m.id !== root);
    store.updatePoint(pointId, { title: "After prune" });
    svc.ownerEdited(pointId);
    await vi.advanceTimersByTimeAsync(1100);
    expect(lastSet()).toMatchObject({ v: 2, fields: { title: "After prune" } });
    expect(store.shareByTask(taskId)?.v).toBe(2);
    expect(sendFlags.at(-1)).toBe(true);
    // The root post itself is not a reply and carries no flag.
    expect(sendFlags[0]).toBeUndefined();
  });

  it("unshare works when the root is pruned", async () => {
    const { pointId, root } = await shared();
    prunedRoots.add(root);
    await svc.unshare({ pointId });
    expect(store.share(pointId)?.state).toBe("unshared");
    expect(parsed(sentBySelf().at(-1) as Msg).unshared).toBe(true);
  });

  it("unshare still archives locally when the conversation itself is gone", async () => {
    const { pointId } = await shared();
    failSends = 99;
    sendErrorText = "No such conversation";
    await svc.unshare({ pointId });
    expect(store.share(pointId)?.state).toBe("unshared");
    expect(logs.some((l) => /unshare/.test(l))).toBe(true);
  });

  it("unshare keeps the share active when the send fails for another reason", async () => {
    const { pointId } = await shared();
    failSends = 99;
    await expect(svc.unshare({ pointId })).rejects.toThrow("offline");
    expect(store.share(pointId)?.state).toBe("active");
  });
});

describe("quit and restart", () => {
  it("an edit still inside the coalescing window goes out when the service is disposed", async () => {
    const { pointId, taskId } = await shared();
    store.updatePoint(pointId, { status: "done" });
    svc.ownerEdited(pointId);
    svc.dispose();
    await vi.advanceTimersByTimeAsync(10);
    expect(lastSet()).toMatchObject({ v: 2, fields: { status: "done" } });
    expect(store.shareByTask(taskId)?.v).toBe(2);
    // After the restart nothing more is said: the edit is not posted twice.
    const count = msgs.length;
    svc = makeSvc();
    await vi.advanceTimersByTimeAsync(3000);
    expect(msgs).toHaveLength(count);
  });

  it("a member's op applied just before quit is listed in the set posted at quit", async () => {
    const { taskId, root, pointId } = await shared({}, ["a"]);
    const sub = store.points().find((p) => p.parentId === pointId) as { id: string };
    deliver("bob", opMsg(op({ opId: "late", subtask: sub.id, status: "done" })), root, taskId);
    svc.dispose();
    await vi.advanceTimersByTimeAsync(10);
    expect(lastSet()?.applied).toEqual(["late"]);
  });

  it("an edit that was never posted (crash) is announced once by a full snapshot after restart", async () => {
    let t = 500;
    svc.dispose();
    svc = makeSvc(() => t);
    const { pointId, taskId } = await shared();
    // Edited after the last post, then the app died before the set went out.
    store.updatePoint(pointId, { title: "Edited before the crash" });
    svc.dispose();
    const before = msgs.length;
    svc = makeSvc(() => t);
    expect(msgs).toHaveLength(before);
    t = 1_000_000;
    await vi.advanceTimersByTimeAsync(1100);
    expect(msgs).toHaveLength(before + 1);
    const snap = parsed(msgs.at(-1) as Msg).snap;
    expect(snap).toMatchObject({ v: 2, title: "Edited before the crash" });
    expect(store.shareByTask(taskId)?.v).toBe(2);
    // Posted: a later restart has nothing to add.
    svc.dispose();
    svc = makeSvc(() => t);
    await vi.advanceTimersByTimeAsync(3000);
    expect(msgs).toHaveLength(before + 1);
  });

  it("a sub-task edited after the last post counts too", async () => {
    let t = 500;
    svc.dispose();
    svc = makeSvc(() => t);
    const { pointId } = await shared({}, ["a"]);
    const sub = store.points().find((p) => p.parentId === pointId) as { id: string };
    store.updatePoint(sub.id, { status: "done" });
    svc.dispose();
    svc = makeSvc(() => t);
    t = 1_000_000;
    await vi.advanceTimersByTimeAsync(1100);
    expect(parsed(msgs.at(-1) as Msg).snap?.subtasks[0]?.status).toBe("done");
  });

  it("no snapshot at start when nothing changed since the last post", async () => {
    await shared({}, ["a"]);
    svc.dispose();
    const count = msgs.length;
    svc = makeSvc();
    await vi.advanceTimersByTimeAsync(3000);
    expect(msgs).toHaveLength(count);
  });
});
