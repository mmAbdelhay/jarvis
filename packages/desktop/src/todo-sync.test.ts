import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dueMs } from "@jarvis/core";
import { createTodoStore } from "@jarvis/platform";
import type { TasksService } from "./core/collab-tasks.js";
import {
  createTodoService,
  createUnavailableTodoService,
  type TodoService,
  type TodoSharing,
} from "./todo-service.js";

// Each test opens a fresh sqlite file; on the Windows runner that can pass 5 s.
vi.setConfig({ testTimeout: 30_000 });

const NOW = new Date(2026, 11, 9, 10, 0, 0);
const PHONE = { id: "phone-1", name: "Pixel" };

let dir: string;
let dbPath: string;
let svc: TodoService;
let store: ReturnType<typeof createTodoStore>;
let changes: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todo-sync-"));
  dbPath = join(dir, "todos.db");
  store = createTodoStore(dbPath);
  svc = createTodoService({ store, sessions: () => [], now: () => NOW });
  svc.ensureProjectLists(["jarvis", "other"]);
  changes = 0;
  svc.onChanged(() => changes++);
});

afterEach(() => {
  svc.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const ev = (seq: number, kind: string, body: object, over: object = {}) => ({
  v: 1,
  device: PHONE.id,
  seq,
  at: NOW.getTime() - 60_000,
  counter: 0,
  kind,
  body: { opId: `o${seq}`, ...body },
  ...over,
});
const add = (seq: number, text: string, over: object = {}) =>
  ev(seq, "todo.quickAdd", { text }, over);
const sync = (events: unknown[], log = "log1", device = PHONE) => svc.sync(device, { log, events });
const titles = () => store.points().map((p) => p.title);
const project = () => store.lists().find((l) => l.project === "jarvis")!;

describe("todo sync", () => {
  it("reads a relative date from the day it was typed, not the day it arrived", async () => {
    const typed = new Date(2026, 11, 7, 9, 0, 0);
    await sync([add(1, "Call the bank due tomorrow", { at: typed.getTime() })]);
    const [p] = store.points();
    expect(p!.title).toBe("Call the bank");
    expect(new Date(dueMs(p!.due!)).toDateString()).toBe(new Date(2026, 11, 8).toDateString());
  });

  it("applies in seq order, with temporary ids across batches, like the single channels", async () => {
    expect(
      await sync([
        ev(2, "todo.setStatus", { id: "local:o1", status: "done" }),
        add(1, "Ship it #jarvis !p1"),
      ]),
    ).toEqual({ lastSeq: 2, refused: [] });
    const [p] = store.points();
    expect(p).toMatchObject({ title: "Ship it", priority: 1, status: "done" });
    expect(p!.listId).toBe(project().id);
    expect(
      await sync([
        ev(3, "todo.addSubtask", {
          parentId: "local:o1",
          listId: p!.listId,
          title: "step +api",
        }),
        ev(4, "todo.comment", { pointId: "local:o3", text: "note" }),
      ]),
    ).toEqual({ lastSeq: 4, refused: [] });
    const child = store.points().find((c) => c.parentId === p!.id)!;
    expect(child).toMatchObject({ title: "step", tags: ["api"] });
    expect(store.comments(child.id)).toMatchObject([{ author: "Pixel", text: "note" }]);
    // One notification per change, as the single channels give.
    expect(changes).toBe(4);
  });

  it("ignores repeats and applies nothing twice", async () => {
    const batch = [add(1, "a"), add(2, "b")];
    await sync(batch);
    changes = 0;
    expect(await sync(batch)).toEqual({ lastSeq: 2, refused: [] });
    expect(titles()).toEqual(["a", "b"]);
    expect(changes).toBe(0);
  });

  it("stops at a gap and asks for the missing number", async () => {
    expect(await sync([add(1, "a"), add(3, "c")])).toEqual({
      lastSeq: 1,
      refused: [],
      missingSeq: 2,
    });
    // A log the laptop has never seen starts at 1.
    expect(await sync([add(5, "e")], "log2")).toEqual({ lastSeq: 0, refused: [], missingSeq: 1 });
    expect(titles()).toEqual(["a"]);
  });

  it("stops at a newer format and flags events that are not this phone's", async () => {
    expect(await sync([add(1, "a"), add(2, "b", { v: 2 }), add(3, "c")])).toEqual({
      lastSeq: 1,
      refused: [],
      unsupported: true,
    });
    expect(await sync([add(2, "b", { device: "someone-else" })])).toEqual({
      lastSeq: 1,
      refused: [],
      malformed: true,
    });
    expect(titles()).toEqual(["a"]);
  });

  it("refuses with a reason, carries on, and repeats the reason on a resend", async () => {
    const batch = [
      ev(1, "todo.setStatus", { id: "nope", status: "done" }),
      ev(2, "todo.comment", { pointId: "local:never", text: "x" }),
      add(3, "x".repeat(1_001)),
      add(4, "   "),
      add(5, "x".repeat(501)),
      ev(6, "todo.addSubtask", { parentId: "nope", listId: project().id, title: "t" }),
      { ...add(7, "bad"), body: {} },
      add(8, "kept"),
    ];
    const refused = [
      { seq: 1, reason: "not-found" },
      { seq: 2, reason: "not-found" },
      { seq: 3, reason: "too-large" },
      { seq: 4, reason: "malformed" },
      { seq: 5, reason: "rejected" },
      { seq: 6, reason: "not-found" },
      { seq: 7, reason: "malformed" },
    ];
    expect(await sync(batch)).toEqual({ lastSeq: 8, refused });
    expect(titles()).toEqual(["kept"]);
    // The first answer may never have arrived.
    expect(await sync(batch)).toEqual({ lastSeq: 8, refused });
  });

  it("applies the channel limits for comments and subtask titles", async () => {
    await sync([add(1, "a")]);
    const id = store.points()[0]!.id;
    expect(
      await sync([
        ev(2, "todo.comment", { pointId: id, text: "x".repeat(5_001) }),
        ev(3, "todo.addSubtask", { parentId: id, listId: project().id, title: "x".repeat(501) }),
      ]),
    ).toEqual({
      lastSeq: 3,
      refused: [
        { seq: 2, reason: "too-large" },
        { seq: 3, reason: "too-large" },
      ],
    });
  });

  it("stores the event time, reduced to the laptop's when too far ahead", async () => {
    await sync([
      add(1, "old", { at: 1_000 }),
      add(2, "future", { at: NOW.getTime() + 3_600_000 }),
      add(3, "near", { at: NOW.getTime() + 60_000 }),
    ]);
    expect(store.points().map((p) => p.createdAt)).toEqual(
      expect.arrayContaining([1_000, NOW.getTime(), NOW.getTime() + 60_000]),
    );
  });

  it("does not interleave or double-apply two batches from one phone", async () => {
    const batch = [add(1, "a"), add(2, "b")];
    const [first, second] = await Promise.all([sync(batch), sync(batch)]);
    expect(first).toEqual({ lastSeq: 2, refused: [] });
    expect(second).toEqual(first);
    expect(titles()).toEqual(["a", "b"]);
  });

  it("leaves nothing and tells nobody when the database fails", async () => {
    await sync([add(1, "a")]);
    changes = 0;
    const db = new DatabaseSync(dbPath);
    db.exec(
      "CREATE TRIGGER boom BEFORE UPDATE ON sync_positions BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    await expect(sync([add(2, "b")])).rejects.toThrow("boom");
    expect(titles()).toEqual(["a"]);
    expect(changes).toBe(0);
    db.exec("DROP TRIGGER boom");
    db.close();
    // A failed batch does not wedge the phone's queue.
    expect(await sync([add(2, "b")])).toEqual({ lastSeq: 2, refused: [] });
  });

  it("forgets a removed phone, and stops its waiting batches", async () => {
    await sync([add(1, "a")]);
    await sync([add(1, "z", { device: "phone-2" })], "log1", { id: "phone-2", name: "Other" });
    // Waiting behind the removal: it must not run.
    const gone = svc.forgetSyncDevice(PHONE.id);
    await expect(sync([add(2, "again")])).rejects.toThrow(/removed/);
    await gone;
    expect(store.syncLastSeq(PHONE.id, "log1")).toBe(0);
    expect(store.syncLastSeq("phone-2", "log1")).toBe(1);
    expect(titles()).toEqual(["a", "z"]);
  });

  it("reports when a phone last synced and what was refused", async () => {
    await sync([add(1, "a"), ev(2, "todo.setStatus", { id: "nope", status: "done" })]);
    await expect(svc.syncReport()).resolves.toEqual([
      {
        deviceId: PHONE.id,
        lastSyncAt: NOW.getTime(),
        refused: [{ reason: "not-found", at: NOW.getTime() - 60_000, kind: "todo.setStatus" }],
      },
    ]);
  });

  it("counts an empty batch as contact and starts no log position", async () => {
    const applied = vi.spyOn(store, "applySyncEvent");
    await expect(sync([])).resolves.toEqual({ lastSeq: 0, refused: [] });
    expect(applied).not.toHaveBeenCalled();
    await expect(svc.syncReport()).resolves.toEqual([
      { deviceId: PHONE.id, lastSyncAt: NOW.getTime(), refused: [] },
    ]);
  });

  it("refuses when todos are unavailable", async () => {
    const bare = createUnavailableTodoService("broken");
    await expect(bare.sync(PHONE, { log: "l", events: [] })).rejects.toThrow(/todos unavailable/);
    await expect(bare.forgetSyncDevice("x")).resolves.toBeUndefined();
  });
});

describe("todo sync of shared points", () => {
  let tasks: Record<string, ReturnType<typeof vi.fn>>;
  let reply: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    tasks = {
      ownerEdited: vi.fn(),
      forward: vi.fn(async () => true),
      checkForward: vi.fn((): string | undefined => undefined),
      checkOwnerEdit: vi.fn((): string | undefined => undefined),
      dispose: vi.fn(),
    };
    reply = vi.fn(async () => undefined);
    svc.attachTasks({
      create: () => tasks as unknown as TasksService,
      self: () => "alice",
      conversations: () => [],
      thread: () => [],
      message: () => undefined,
      reply,
    } as TodoSharing);
  });

  const shared = (role: "owner" | "mirror", state: "active" | "unshared" = "active") => {
    const listId = role === "owner" ? project().id : store.sharedList().id;
    const p = store.addPoint({ listId, title: role });
    store.putShare({
      pointId: p.id,
      taskId: `t-${role}`,
      conv: "c1",
      root: "r",
      owner: role === "owner" ? "alice" : "bob",
      v: 1,
      role,
      state,
    });
    return p;
  };

  it("tells the owner side only after the commit, and once", async () => {
    const p = shared("owner");
    const seen: number[] = [];
    tasks.ownerEdited!.mockImplementation(() => seen.push(store.syncLastSeq(PHONE.id, "log1")));
    const batch = [ev(1, "todo.setStatus", { id: p.id, status: "done" })];
    await sync(batch);
    await sync(batch);
    expect(seen).toEqual([1]);
  });

  it("forwards a mirror's edits once, after the commit and in order", async () => {
    const p = shared("mirror");
    const order: string[] = [];
    tasks.forward!.mockImplementation(async (_id: string, op: object) => {
      order.push(`start ${store.syncLastSeq(PHONE.id, "log1")}`);
      await new Promise((r) => setTimeout(r, 5));
      // What the real forward does once sent, so a later event finds the sub-task.
      if ("addSubtask" in op) {
        const { id, addSubtask } = op as { id: string; addSubtask: string };
        store.addPointWithId({ id, listId: p.listId, parentId: p.id, title: addSubtask });
      }
      order.push("sent");
      return true;
    });
    const batch = [
      ev(1, "todo.addSubtask", { parentId: p.id, listId: p.listId, title: "step" }),
      ev(2, "todo.setStatus", { id: "local:o1", status: "done" }),
    ];
    expect(await sync(batch)).toEqual({ lastSeq: 2, refused: [] });
    expect(await sync(batch)).toEqual({ lastSeq: 2, refused: [] });
    expect(order).toEqual(["start 1", "sent", "start 2", "sent"]);
  });

  it("sends a comment on a shared point once, as a reply", async () => {
    const p = shared("mirror");
    const batch = [ev(1, "todo.comment", { pointId: p.id, text: "hi" })];
    expect(await sync(batch)).toEqual({ lastSeq: 1, refused: [] });
    expect(await sync(batch)).toEqual({ lastSeq: 1, refused: [] });
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply).toHaveBeenCalledWith({ conv: "c1", root: "r", text: "hi" });
    expect(store.comments(p.id)).toEqual([]);
  });

  it("reports what could not be sent, also on a resend", async () => {
    const p = shared("mirror");
    reply.mockRejectedValue(new Error("offline"));
    tasks.forward!.mockResolvedValue(false);
    const batch = [
      ev(1, "todo.comment", { pointId: p.id, text: "hi" }),
      ev(2, "todo.setStatus", { id: p.id, status: "done" }),
      // Already so: forward says false for a change with nothing to send.
      ev(3, "todo.setStatus", { id: p.id, status: "todo" }),
    ];
    const refused = [
      { seq: 1, reason: "rejected" },
      { seq: 2, reason: "rejected" },
    ];
    expect(await sync(batch)).toEqual({ lastSeq: 3, refused });
    expect(await sync(batch)).toEqual({ lastSeq: 3, refused });
    expect(reply).toHaveBeenCalledTimes(1);
  });

  it("refuses what the channels refuse", async () => {
    const gone = shared("mirror", "unshared");
    expect(
      await sync([
        ev(1, "todo.setStatus", { id: gone.id, status: "done" }),
        ev(2, "todo.comment", { pointId: gone.id, text: "x" }),
      ]),
    ).toEqual({
      lastSeq: 2,
      refused: [
        { seq: 1, reason: "not-allowed" },
        { seq: 2, reason: "not-allowed" },
      ],
    });
    expect(tasks.forward).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });
});
