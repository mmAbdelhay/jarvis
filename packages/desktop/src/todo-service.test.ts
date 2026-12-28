import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTodoStore } from "@jarvis/platform";
import { formatTaskMessage, type Session } from "@jarvis/core";
import type { TasksService } from "./core/collab-tasks.js";
import {
  createTodoService,
  createUnavailableTodoService,
  openTodoService,
  type TodoService,
  type TodoSharing,
} from "./todo-service.js";

// Each test opens a fresh sqlite file; on the Windows runner that can pass 5 s.
vi.setConfig({ testTimeout: 30_000 });

const NOW = new Date(2026, 11, 9, 10, 0, 0);

let dir: string;
let sessions: Session[];
let svc: TodoService;
let store: ReturnType<typeof createTodoStore>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todo-service-"));
  sessions = [];
  store = createTodoStore(join(dir, "todos.db"));
  svc = createTodoService({
    store,
    sessions: () => sessions,
    now: () => NOW,
  });
  svc.ensureProjectLists(["jarvis", "other"]);
});

afterEach(() => {
  svc.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const listNamed = (project: string) => svc.snapshot().lists.find((l) => l.project === project)!;

describe("quickAdd", () => {
  it("files by #project, case-insensitively, and reads priority", () => {
    const p = svc.quickAdd("Ship it #JARVIS !p1");
    expect(p.listId).toBe(listNamed("jarvis").id);
    expect(p.priority).toBe(1);
    expect(p.title).toBe("Ship it");
  });

  it("uses the given list, else the first project list", () => {
    expect(svc.quickAdd("a", listNamed("other").id).listId).toBe(listNamed("other").id);
    expect(svc.quickAdd("b").listId).toBe(
      svc.snapshot().lists.find((l) => l.kind === "project")!.id,
    );
  });

  it("keeps an unknown #word in the title", () => {
    const p = svc.quickAdd("Fix #nowhere thing !p3");
    expect(p.title).toBe("Fix #nowhere thing");
    expect(p.priority).toBe(3);
  });
});

describe("quickAdd with several #words", () => {
  it("files by the first #word that names a project, keeping the others in the title", () => {
    const a = svc.quickAdd("Fix #123 #jarvis");
    expect(a.listId).toBe(listNamed("jarvis").id);
    expect(a.title).toBe("Fix #123");
    const b = svc.quickAdd("#jarvis #payments do it");
    expect(b.listId).toBe(listNamed("jarvis").id);
    expect(b.title).toBe("#payments do it");
  });

  it("never files into an archived list: its #word stays in the title", () => {
    svc.ensureProjectLists(["jarvis"]);
    const p = svc.quickAdd("Fix #other");
    expect(p.title).toBe("Fix #other");
    expect(p.listId).toBe(listNamed("jarvis").id);
  });

  it("keeps every #word when none names a project", () => {
    expect(svc.quickAdd("x #a #b").title).toBe("x #a #b");
  });

  it("matches a #word with trailing punctuation and keeps the punctuation", () => {
    const a = svc.quickAdd("Fix #jarvis, now");
    expect(a.listId).toBe(listNamed("jarvis").id);
    expect(a.title).toBe("Fix, now");
    const b = svc.quickAdd("see #jarvis.", listNamed("other").id);
    expect(b.listId).toBe(listNamed("jarvis").id);
    expect(b.title).toBe("see.");
  });

  it("drops the punctuation after a leading #word with it", () => {
    const p = svc.quickAdd("#jarvis, fix");
    expect(p.listId).toBe(listNamed("jarvis").id);
    expect(p.title).toBe("fix");
  });

  it("keeps the spacing inside the title as typed", () => {
    const p = svc.quickAdd("a  b #jarvis");
    expect(p.title).toBe("a  b");
    expect(svc.quickAdd("a  b #jarvis  c   d !p1").title).toBe("a  b  c   d");
  });
});

describe("onChanged", () => {
  it("fires once per mutation and not for reads", () => {
    const cb = vi.fn();
    svc.onChanged(cb);
    const p = svc.quickAdd("one");
    svc.snapshot();
    svc.detail(p.id);
    expect(cb).toHaveBeenCalledTimes(1);
    svc.updatePoint(p.id, { status: "doing" });
    svc.addComment(p.id, "me", "hi");
    expect(cb).toHaveBeenCalledTimes(3);
  });

  it("tells listeners about project lists only when they changed", () => {
    const cb = vi.fn();
    svc.onChanged(cb);
    svc.ensureProjectLists(["jarvis", "other"]);
    expect(cb).not.toHaveBeenCalled();
    svc.ensureProjectLists(["jarvis"]);
    expect(cb).toHaveBeenCalledTimes(1);
    svc.ensureProjectLists(["jarvis", "other", "third"]);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it("unsubscribes", () => {
    const cb = vi.fn();
    const off = svc.onChanged(cb);
    off();
    svc.quickAdd("one");
    expect(cb).not.toHaveBeenCalled();
  });
});

describe("detail", () => {
  it("reports a link to an unknown session as missing and a known one with its state", () => {
    const p = svc.quickAdd("task");
    svc.link({ pointId: p.id, sessionId: "gone", agentId: "claude" });
    svc.link({ pointId: p.id, sessionId: "live", agentId: "claude" });
    sessions = [
      { id: "live", project: "jarvis", state: "running", summary: "doing it" } as Session,
    ];
    const d = svc.detail(p.id)!;
    const byId = Object.fromEntries(d.sessions.map((s) => [s.sessionId, s]));
    expect(byId.gone?.state).toBe("missing");
    expect(byId.live).toMatchObject({ state: "running", summary: "doing it", project: "jarvis" });
  });

  it("does not call an external or history-only session missing", () => {
    const p = svc.quickAdd("task");
    svc.link({ pointId: p.id, sessionId: "ext-42", agentId: "claude" });
    svc.link({ pointId: p.id, sessionId: "past", agentId: "claude" });
    sessions = [
      { id: "ext-42", project: null, state: "running", summary: "", origin: "external" } as Session,
      { id: "past", project: "jarvis", state: "done", summary: "old" } as Session,
    ];
    const byId = Object.fromEntries(svc.detail(p.id)!.sessions.map((s) => [s.sessionId, s.state]));
    expect(byId).toEqual({ "ext-42": "running", past: "done" });
  });

  it("lets the live session win over a history row with the same id", () => {
    const p = svc.quickAdd("task");
    svc.link({ pointId: p.id, sessionId: "s1", agentId: "claude" });
    sessions = [
      { id: "s1", project: "jarvis", state: "running", summary: "live" } as Session,
      { id: "s1", project: "jarvis", state: "done", summary: "history" } as Session,
    ];
    expect(svc.detail(p.id)!.sessions[0]).toMatchObject({ state: "running", summary: "live" });
  });

  it("returns children and comments, and undefined for an unknown id", () => {
    const p = svc.quickAdd("parent");
    const child = svc.addPoint({ listId: p.listId, parentId: p.id, title: "child" });
    svc.addComment(p.id, "me", "note");
    const d = svc.detail(p.id)!;
    expect(d.children.map((c) => c.id)).toEqual([child.id]);
    expect(d.comments).toHaveLength(1);
    expect(svc.detail("nope")).toBeUndefined();
  });
});

describe("snapshot", () => {
  it("keeps archived lists out of the rail but their points in today", () => {
    const other = listNamed("other");
    const p = svc.addPoint({ listId: other.id, title: "due today", due: "2026-12-09" });
    svc.ensureProjectLists(["jarvis"]);
    const snap = svc.snapshot();
    expect(snap.lists.map((l) => l.id)).not.toContain(other.id);
    expect(snap.archivedLists.map((l) => l.id)).toEqual([other.id]);
    expect(snap.today.today.map((x) => x.id)).toContain(p.id);
    expect(snap.counts).toEqual({ openToday: 1, overdue: 0 });
  });

  it("lists upcoming top-level open points soonest first", () => {
    const l = listNamed("jarvis").id;
    const later = svc.addPoint({ listId: l, title: "later", due: "2026-12-20" });
    const soon = svc.addPoint({ listId: l, title: "soon", due: "2026-12-10" });
    svc.addPoint({ listId: l, title: "none" });
    const done = svc.addPoint({ listId: l, title: "done", due: "2026-12-11" });
    svc.updatePoint(done.id, { status: "done" });
    expect(svc.snapshot().upcoming.map((p) => p.id)).toEqual([soon.id, later.id]);
  });
});

describe("tags", () => {
  it("quickAdd reads +tags and leaves them out of the title", () => {
    const p = svc.quickAdd("Fix login +Auth +mobile !p1");
    expect(p.title).toBe("Fix login");
    expect(p.tags).toEqual(["auth", "mobile"]);
    expect(svc.quickAdd("C++ parser").title).toBe("C++ parser");
  });

  it("a sub-task added with +ios gets the tag, and nothing else is parsed", () => {
    const l = listNamed("jarvis").id;
    const parent = svc.addPoint({ listId: l, title: "Parent" });
    const sub = svc.addPoint({
      listId: l,
      parentId: parent.id,
      title: "Sign build +iOS #jarvis !p1 due fri",
    });
    expect(sub.tags).toEqual(["ios"]);
    expect(sub.title).toBe("Sign build #jarvis !p1 due fri");
    expect(sub.priority).toBe(2);
  });

  it("a point created without a parent keeps its title literal", () => {
    const p = svc.addPoint({ listId: listNamed("jarvis").id, title: "Fix +auth thing" });
    expect(p.title).toBe("Fix +auth thing");
    expect(p.tags).toEqual([]);
  });

  it("a sub-task title that is only a tag is refused", () => {
    const l = listNamed("jarvis").id;
    const parent = svc.addPoint({ listId: l, title: "Parent" });
    expect(() => svc.addPoint({ listId: l, parentId: parent.id, title: "+ios" })).toThrow(
      /title is required/,
    );
  });

  it("updatePoint validates and replaces the tags", () => {
    const p = svc.addPoint({ listId: listNamed("jarvis").id, title: "x", tags: ["a"] });
    expect(svc.updatePoint(p.id, { tags: ["B", "c"] }).tags).toEqual(["b", "c"]);
    expect(() => svc.updatePoint(p.id, { tags: ["bad tag"] })).toThrow(/invalid tag/);
  });

  it("the snapshot counts open points in open lists only, by count then name", () => {
    const j = listNamed("jarvis").id;
    const o = listNamed("other").id;
    const a = svc.addPoint({ listId: j, title: "a", tags: ["web", "api"] });
    svc.addPoint({ listId: j, parentId: a.id, title: "sub +web" });
    const done = svc.addPoint({ listId: j, title: "d", tags: ["api", "old"] });
    svc.updatePoint(done.id, { status: "done" });
    svc.addPoint({ listId: o, title: "archived", tags: ["api", "gone"] });
    svc.ensureProjectLists(["jarvis"]);
    expect(svc.snapshot().tags).toEqual([
      { tag: "web", count: 2 },
      { tag: "api", count: 1 },
    ]);
  });
});

describe("openTodoService", () => {
  it("opens a good database and syncs the project lists", () => {
    const opened = openTodoService({
      dbPath: join(dir, "good.db"),
      projects: ["jarvis"],
      sessions: () => [],
    });
    expect(opened.snapshot().unavailable).toBeUndefined();
    expect(opened.snapshot().lists.map((l) => l.project)).toEqual(["jarvis"]);
    opened.dispose();
  });

  it("falls back to an unavailable service for a corrupt file instead of throwing", () => {
    const bad = join(dir, "bad.db");
    writeFileSync(bad, Buffer.from("this is not a sqlite database ".repeat(200)));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let opened: TodoService | undefined;
    expect(() => {
      opened = openTodoService({ dbPath: bad, projects: ["jarvis"], sessions: () => [] });
    }).not.toThrow();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    const snap = opened?.snapshot();
    expect(snap).toMatchObject({ unavailable: true, lists: [], points: [] });
    expect(snap?.reason).toBeTruthy();
    expect(opened?.detail("x")).toBeUndefined();
    expect(opened?.pointsForSession("s")).toEqual([]);
    expect(() => opened?.quickAdd("x")).toThrow(/todos unavailable/);
    expect(() => opened?.updatePoint("x", { title: "y" })).toThrow(/todos unavailable/);
    expect(() => opened?.ensureProjectLists(["a"])).not.toThrow();
    opened?.dispose();
  });
});

describe("shared points", () => {
  const TODAY = "2026-12-09";
  let tasks: { [K in keyof TasksService]: ReturnType<typeof vi.fn> };
  let sentReplies: { conv: string; root: string; text: string }[];
  let messages: Record<string, { text: string; deleted?: boolean }>;
  let me: string | undefined;

  beforeEach(() => {
    me = "alice";
    sentReplies = [];
    messages = {};
    tasks = {
      share: vi.fn(async () => ({ taskId: "t", root: "r" })),
      makeOwner: vi.fn(async () => undefined),
      unshare: vi.fn(async () => undefined),
      assign: vi.fn(async () => undefined),
      ownerEdited: vi.fn(),
      forward: vi.fn(async () => true),
      checkForward: vi.fn((): string | undefined => undefined),
      checkOwnerEdit: vi.fn((): string | undefined => undefined),
      leave: vi.fn((pointId: string) => store.deletePoint(pointId)),
      onMessage: vi.fn(),
      forConv: vi.fn(),
      list: vi.fn(),
      reload: vi.fn(),
      dispose: vi.fn(),
    };
    const sharing: TodoSharing = {
      create: () => tasks as unknown as TasksService,
      self: () => me,
      conversations: () => [
        { id: "c1", members: ["alice", "bob", "carol"], unreachable: ["carol"] },
        { id: "c2", title: "Team", members: ["alice", "dave"], unreachable: [] },
      ],
      thread: () => [
        { id: "r", from: "alice", at: 1, text: "Shared\njarvis-task:x" },
        { id: "m1", from: "bob", at: 2, text: "looks good" },
        {
          id: "m2",
          from: "bob",
          at: 3,
          text: formatTaskMessage({
            readable: "Bob set it",
            taskId: "T".repeat(22),
            set: { v: 2, fields: { status: "doing" } },
          }),
          quiet: true,
        },
        { id: "m5", from: "bob", at: 5, text: "see\njarvis-tasks.ts is broken" },
        { id: "m3", from: "bob", at: 4, text: "gone", deleted: true },
      ],
      message: (_c, id) => messages[id],
      reply: async (i) => {
        sentReplies.push(i);
      },
    };
    svc.attachTasks(sharing);
  });

  it("the snapshot carries my signed-in login, and none when signed out", () => {
    expect(svc.snapshot().self).toBe("alice");
    me = undefined;
    expect(svc.snapshot().self).toBeUndefined();
  });

  const owned = (over: Partial<Parameters<typeof store.putShare>[0]> = {}) => {
    const p = store.addPoint({ listId: listNamed("jarvis").id, title: "Mine" });
    store.putShare({
      pointId: p.id,
      taskId: "t-own",
      conv: "c1",
      root: "r",
      owner: "alice",
      v: 1,
      role: "owner",
      state: "active",
      ...over,
    });
    return p;
  };
  const mirror = (over: Partial<Parameters<typeof store.putShare>[0]> = {}, due?: string) => {
    const p = store.addPoint({
      listId: store.sharedList().id,
      title: "Theirs",
      ...(due ? { due } : {}),
    });
    store.putShare({
      pointId: p.id,
      taskId: "t-mir",
      conv: "c1",
      root: "r2",
      owner: "bob",
      v: 1,
      role: "mirror",
      state: "active",
      ...over,
    });
    return p;
  };

  it("Today shows a shared point only when assigned to me", () => {
    const p = mirror({}, TODAY);
    expect(svc.snapshot().today.today.map((x) => x.id)).not.toContain(p.id);
    expect(svc.snapshot().counts.openToday).toBe(0);
    store.putShare({ ...store.share(p.id)!, assignee: "alice" });
    expect(svc.snapshot().today.today.map((x) => x.id)).toContain(p.id);
    expect(svc.snapshot().counts.openToday).toBe(1);
    store.putShare({ ...store.share(p.id)!, assignee: "bob" });
    expect(svc.snapshot().counts.openToday).toBe(0);
  });

  it("Upcoming leaves out a shared point not assigned to me", () => {
    const p = mirror({}, "2026-12-20");
    expect(svc.snapshot().upcoming).toEqual([]);
    store.putShare({ ...store.share(p.id)!, assignee: "alice" });
    expect(svc.snapshot().upcoming.map((x) => x.id)).toEqual([p.id]);
  });

  it("the snapshot lists shares (with pending) and sources", () => {
    const p = mirror({ assignee: "alice" });
    store.addPending("t-mir", "op1", "{}", 1);
    store.setSource(p.id, { conv: "c1", messageId: "m9" });
    const snap = svc.snapshot();
    expect(snap.shares[p.id]).toEqual({
      taskId: "t-mir",
      role: "mirror",
      owner: "bob",
      assignee: "alice",
      state: "active",
      pending: 1,
      conv: "c1",
      root: "r2",
    });
    expect(snap.sources[p.id]).toEqual({ conv: "c1", messageId: "m9" });
  });

  it("updatePoint on a mirror forwards an op", async () => {
    const p = mirror();
    svc.updatePoint(p.id, { status: "done", due: undefined, title: "New" });
    await vi.waitFor(() => expect(tasks.forward).toHaveBeenCalledTimes(3));
    expect(tasks.forward.mock.calls.map((c) => c[1])).toEqual([
      { set: "status", to: "done" },
      { set: "due", to: null },
      { set: "title", to: "New" },
    ]);
    expect(tasks.forward.mock.calls.every((c) => c[0] === p.id)).toBe(true);
    // Nothing was written here: the owner's answer does that.
    expect(store.point(p.id)?.title).toBe("Theirs");
  });

  it("updatePoint on a mirror's sub-task forwards one sub-task op; tags and moves are refused", async () => {
    const p = mirror();
    const c = store.addPoint({ listId: p.listId, parentId: p.id, title: "step" });
    svc.updatePoint(c.id, { status: "done" });
    await vi.waitFor(() => expect(tasks.forward).toHaveBeenCalledTimes(1));
    expect(tasks.forward).toHaveBeenCalledWith(p.id, { subtask: c.id, status: "done" });
    expect(() => svc.updatePoint(p.id, { tags: ["x"] })).toThrow(/tags/);
    expect(() => svc.updatePoint(p.id, { listId: listNamed("jarvis").id })).toThrow(/list/);
  });

  it("a mirror edit the owner side would drop is refused up front, nothing written or sent", () => {
    const p = mirror();
    tasks.checkForward.mockReturnValueOnce("over the limit for a shared point");
    expect(() => svc.updatePoint(p.id, { title: "x".repeat(201), remindAt: 5 })).toThrow(
      /over the limit/,
    );
    expect(tasks.checkForward).toHaveBeenCalledWith(p.id, { set: "title", to: "x".repeat(201) });
    expect(tasks.forward).not.toHaveBeenCalled();
    expect(store.point(p.id)?.remindAt).toBeUndefined();
  });

  it("addPoint of a blank sub-task on a mirror throws and creates nothing", () => {
    const p = mirror();
    expect(() => svc.addPoint({ listId: p.listId, parentId: p.id, title: "  " })).toThrow(
      /title is required/,
    );
    tasks.checkForward.mockReturnValueOnce("over the limit for a shared point");
    expect(() => svc.addPoint({ listId: p.listId, parentId: p.id, title: "ok" })).toThrow(
      /over the limit/,
    );
    expect(tasks.forward).not.toHaveBeenCalled();
    expect(store.points(p.listId).filter((x) => x.parentId === p.id)).toEqual([]);
  });

  it("a read-only (unshared) mirror refuses edits", () => {
    const p = mirror({ state: "unshared" });
    expect(() => svc.updatePoint(p.id, { title: "x" })).toThrow(/read-only/);
    expect(tasks.forward).not.toHaveBeenCalled();
  });

  it("updatePoint on an owned shared point applies locally, then tells the owner side", () => {
    const p = owned();
    const c = store.addPoint({ listId: p.listId, parentId: p.id, title: "step" });
    svc.updatePoint(p.id, { title: "Renamed" });
    expect(store.point(p.id)?.title).toBe("Renamed");
    expect(tasks.ownerEdited).toHaveBeenLastCalledWith(p.id);
    svc.updatePoint(c.id, { status: "done" });
    expect(tasks.ownerEdited).toHaveBeenLastCalledWith(p.id);
    expect(tasks.forward).not.toHaveBeenCalled();
  });

  it("an owner's edit over a share cap is refused with a TodoInputError and writes nothing", () => {
    const p = owned();
    const c = store.addPoint({ listId: p.listId, parentId: p.id, title: "step" });
    const why = "over the limit for a shared point (notes)";
    tasks.checkOwnerEdit.mockReturnValue(why);
    expect(() => svc.updatePoint(p.id, { notes: "n".repeat(2001) })).toThrow(why);
    expect(tasks.checkOwnerEdit).toHaveBeenLastCalledWith(p.id, { notes: "n".repeat(2001) });
    expect(() => svc.updatePoint(p.id, { title: "t".repeat(201) })).toThrow(why);
    expect(tasks.checkOwnerEdit).toHaveBeenLastCalledWith(p.id, { title: "t".repeat(201) });
    expect(() => svc.updatePoint(c.id, { title: "s".repeat(201) })).toThrow(why);
    expect(tasks.checkOwnerEdit).toHaveBeenLastCalledWith(p.id, {
      subtask: { id: c.id, title: "s".repeat(201) },
    });
    expect(() => svc.addPoint({ listId: p.listId, parentId: p.id, title: "new one" })).toThrow(why);
    expect(tasks.checkOwnerEdit).toHaveBeenLastCalledWith(p.id, { subtask: { title: "new one" } });
    expect(store.point(p.id)).toMatchObject({ title: "Mine" });
    expect(store.point(p.id)?.notes).toBeFalsy();
    expect(store.point(c.id)?.title).toBe("step");
    expect(store.points(p.listId).filter((x) => x.parentId === p.id)).toHaveLength(1);
    expect(tasks.ownerEdited).not.toHaveBeenCalled();
  });

  it("an edit that is not about a capped field is not checked against the caps", () => {
    const p = owned();
    svc.updatePoint(p.id, { status: "doing", priority: 1 });
    expect(tasks.checkOwnerEdit).not.toHaveBeenCalled();
  });

  it("addPoint under an owned shared point applies locally and tells the owner side", () => {
    const p = owned();
    const c = svc.addPoint({ listId: p.listId, parentId: p.id, title: "step +tag" });
    expect(store.point(c.id)?.title).toBe("step");
    expect(tasks.ownerEdited).toHaveBeenCalledWith(p.id);
  });

  it("addPoint under a mirror forwards an addSubtask with the id it returns", async () => {
    const p = mirror();
    const c = svc.addPoint({ listId: p.listId, parentId: p.id, title: "step" });
    await vi.waitFor(() => expect(tasks.forward).toHaveBeenCalledTimes(1));
    expect(tasks.forward).toHaveBeenCalledWith(p.id, { addSubtask: "step", id: c.id });
    expect(c).toMatchObject({ parentId: p.id, title: "step", status: "todo" });
    expect(store.point(c.id)).toBeUndefined();
  });

  it("sub-task under a shared sub-task is refused", () => {
    for (const make of [owned, mirror]) {
      const p = make();
      const c = store.addPoint({ listId: p.listId, parentId: p.id, title: "step" });
      expect(() => svc.addPoint({ listId: p.listId, parentId: c.id, title: "deeper" })).toThrow(
        "shared points have one level of sub-tasks",
      );
    }
    // Unshared, it is an ordinary point again.
    const q = owned({ taskId: "t-2", state: "unshared" });
    const d = store.addPoint({ listId: q.listId, parentId: q.id, title: "step" });
    expect(svc.addPoint({ listId: q.listId, parentId: d.id, title: "deeper" }).parentId).toBe(d.id);
  });

  it("deletePoint on an owned active share is refused", () => {
    const p = owned();
    expect(() => svc.deletePoint(p.id)).toThrow("stop sharing first");
    expect(store.point(p.id)).toBeDefined();
    // Once unshared it is deletable.
    store.putShare({ ...store.share(p.id)!, state: "unshared" });
    svc.deletePoint(p.id);
    expect(store.point(p.id)).toBeUndefined();
  });

  it("deleteList refuses a list holding an active owner share", () => {
    const list = svc.createList("Work");
    const p = store.addPoint({ listId: list.id, title: "Mine" });
    store.putShare({
      pointId: p.id,
      taskId: "t-own",
      conv: "c1",
      root: "r",
      owner: "alice",
      v: 1,
      role: "owner",
      state: "active",
    });
    expect(() => svc.deleteList(list.id)).toThrow("stop sharing first");
    store.putShare({ ...store.share(p.id)!, state: "unshared" });
    svc.deleteList(list.id);
    expect(store.lists().some((l) => l.id === list.id)).toBe(false);
  });

  it("deleting a sub-task of an owned share tells the owner side about the parent", () => {
    const p = owned();
    const c = store.addPoint({ listId: p.listId, parentId: p.id, title: "step" });
    svc.deletePoint(c.id);
    expect(store.point(c.id)).toBeUndefined();
    expect(tasks.ownerEdited).toHaveBeenCalledWith(p.id);
    expect(tasks.ownerEdited).not.toHaveBeenCalledWith(c.id);
  });

  it("deleting a mirror leaves the task; deleting its sub-task forwards a removal", async () => {
    const p = mirror();
    const c = store.addPoint({ listId: p.listId, parentId: p.id, title: "step" });
    svc.deletePoint(c.id);
    await vi.waitFor(() => expect(tasks.forward).toHaveBeenCalledTimes(1));
    expect(tasks.forward).toHaveBeenCalledWith(p.id, { subtask: c.id, remove: true });
    expect(store.point(c.id)).toBeDefined();
    svc.deletePoint(p.id);
    expect(tasks.leave).toHaveBeenCalledWith(p.id);
    expect(store.point(p.id)).toBeUndefined();
  });

  it("a comment on a shared point is a thread reply; the private ones stay private", async () => {
    const p = owned();
    const before = store.addComment(p.id, "me", "private note");
    const out = await svc.addComment(p.id, "me", "hello team");
    expect(out).toEqual({ ok: true });
    expect(sentReplies).toEqual([{ conv: "c1", root: "r", text: "hello team" }]);
    const d = svc.detail(p.id)!;
    expect(d.comments).toEqual([before]);
    expect(d.thread?.map((m) => [m.id, m.text, m.quiet])).toEqual([
      ["m1", "looks good", false],
      ["m2", "Bob set it", true],
      ["m5", "see\njarvis-tasks.ts is broken", false],
    ]);
    // A point that is not shared keeps its own comments.
    const q = store.addPoint({ listId: listNamed("jarvis").id, title: "plain" });
    expect(svc.addComment(q.id, "me", "n")).toMatchObject({ text: "n" });
    expect(svc.detail(q.id)?.thread).toBeUndefined();
  });

  it("fromMessage makes a point from the readable text and remembers the source", () => {
    messages.m1 = { text: `${"x".repeat(250)}\njarvis-task-set:abc` };
    messages.m5 = { text: "jarvis-tasks.ts is broken\njarvis-pr-state:fixed\nsee jarvis-notes" };
    expect(svc.fromMessage("c1", "m5").title).toBe("jarvis-tasks.ts is broken see jarvis-notes");
    messages.m6 = { text: "😀".repeat(250) };
    const emoji = svc.fromMessage("c1", "m6").title;
    expect([...emoji]).toHaveLength(200);
    expect(emoji).toBe("😀".repeat(200));
    const p = svc.fromMessage("c1", "m1");
    expect(p.title).toBe("x".repeat(200));
    expect(p.listId).toBe(svc.snapshot().lists.find((l) => l.kind === "project")!.id);
    expect(store.source(p.id)).toEqual({ conv: "c1", messageId: "m1" });
    messages.m2 = { text: "Hello\nthere" };
    expect(svc.fromMessage("c1", "m2", listNamed("other").id)).toMatchObject({
      title: "Hello there",
      listId: listNamed("other").id,
    });
    messages.m3 = { text: "gone", deleted: true };
    expect(() => svc.fromMessage("c1", "m3")).toThrow(/no such message/);
    expect(() => svc.fromMessage("c1", "nope")).toThrow(/no such message/);
    messages.m4 = { text: "jarvis-task:abc" };
    expect(() => svc.fromMessage("c1", "m4")).toThrow(/nothing to add/);
  });

  it("shareTargets lists conversations with who can be reached", () => {
    const p = owned();
    expect(svc.shareTargets(p.id)).toEqual({
      convs: [
        {
          conv: "c1",
          title: "@bob, @carol",
          members: [
            { login: "bob", reachable: true },
            { login: "carol", reachable: false },
          ],
        },
        { conv: "c2", title: "Team", members: [{ login: "dave", reachable: true }] },
      ],
    });
  });

  it("share, makeOwner, unshare and assign pass through; a mirror's assign is an op", async () => {
    const p = store.addPoint({ listId: listNamed("jarvis").id, title: "x" });
    await expect(svc.share({ pointId: p.id, conv: "c1", owner: "me" })).resolves.toEqual({
      taskId: "t",
      root: "r",
    });
    await svc.makeOwner({ pointId: p.id, login: "bob" });
    await svc.unshare({ pointId: p.id });
    await svc.assign({ pointId: p.id, assignee: "bob" });
    expect(tasks.makeOwner).toHaveBeenCalledWith({ pointId: p.id, login: "bob" });
    expect(tasks.unshare).toHaveBeenCalledWith({ pointId: p.id });
    expect(tasks.assign).toHaveBeenCalledWith({ pointId: p.id, assignee: "bob" });
    const m = mirror();
    await svc.assign({ pointId: m.id, assignee: "Alice" });
    expect(tasks.forward).toHaveBeenCalledWith(m.id, { assign: "alice" });
  });

  it("tells listeners after a share", async () => {
    const seen = vi.fn();
    svc.onChanged(seen);
    await svc.unshare({ pointId: "x" });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("without sharing attached, the new methods refuse", async () => {
    const bare = createTodoService({
      store: createTodoStore(join(dir, "bare.db")),
      sessions: () => [],
    });
    await expect(bare.share({ pointId: "x", conv: "c", owner: "me" })).rejects.toThrow(
      /not available/,
    );
    expect(() => bare.fromMessage("c", "m")).toThrow(/no such message/);
    bare.dispose();
  });
});

describe("the unavailable service", () => {
  it("throws for every new method", () => {
    const u = createUnavailableTodoService("broken");
    expect(u.attachTasks({} as TodoSharing)).toBeUndefined();
    expect(u.snapshot()).toMatchObject({ shares: {}, sources: {}, unavailable: true });
    expect(() => u.share({ pointId: "x", conv: "c", owner: "me" })).toThrow(/todos unavailable/);
    expect(() => u.assign({ pointId: "x", assignee: null })).toThrow(/todos unavailable/);
    expect(() => u.makeOwner({ pointId: "x", login: "b" })).toThrow(/todos unavailable/);
    expect(() => u.unshare({ pointId: "x" })).toThrow(/todos unavailable/);
    expect(() => u.fromMessage("c", "m")).toThrow(/todos unavailable/);
    expect(() => u.shareTargets("x")).toThrow(/todos unavailable/);
  });
});
