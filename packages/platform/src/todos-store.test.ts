import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTodoStore, type TodoStore } from "./todos-store.js";

let dir: string;
let dbPath: string;
const open: TodoStore[] = [];

function openStore(): TodoStore {
  let n = 0;
  let clock = 1000;
  const s = createTodoStore(dbPath, { now: () => ++clock, newId: () => `id${++n}-${clock}` });
  open.push(s);
  return s;
}

function count(table: string): number {
  const db = new DatabaseSync(dbPath);
  try {
    return (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
  } finally {
    db.close();
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "jarvis-todos-"));
  dbPath = join(dir, "todos.db");
});

afterEach(() => {
  for (const s of open.splice(0)) s.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("todo store", () => {
  it("archives project lists that disappear and restores them", () => {
    const s = openStore();
    expect(s.ensureProjectLists(["A", "B"])).toBe(true);
    expect(s.ensureProjectLists(["A", "B"])).toBe(false);
    const b = s.lists().find((l) => l.project === "B");
    expect(b).toBeDefined();
    const p = s.addPoint({ listId: b?.id ?? "", title: "keep me" });
    s.ensureProjectLists(["A"]);
    expect(s.lists().find((l) => l.project === "B")?.archived).toBe(true);
    expect(s.points(b?.id)).toHaveLength(1);
    expect(s.point(p.id)?.title).toBe("keep me");
    s.ensureProjectLists(["A", "B"]);
    expect(s.lists().find((l) => l.project === "B")?.archived).toBe(false);
    expect(s.lists()).toHaveLength(2);
  });

  it("only deletes custom lists", () => {
    const s = openStore();
    s.ensureProjectLists(["A"]);
    const custom = s.createList("  Home ");
    expect(custom.name).toBe("Home");
    expect(() => s.deleteList(s.lists()[0]?.id ?? "")).toThrow();
    s.deleteList(custom.id);
    expect(s.lists()).toHaveLength(1);
  });

  it("deletePoint removes the sub-tree, comments and links", () => {
    const s = openStore();
    const list = s.createList("L");
    const root = s.addPoint({ listId: list.id, title: "root" });
    const child = s.addPoint({ listId: list.id, parentId: root.id, title: "child" });
    const grand = s.addPoint({ listId: list.id, parentId: child.id, title: "grand" });
    for (const p of [root, child, grand]) {
      s.addComment(p.id, "me", "hi");
      s.link({ pointId: p.id, sessionId: "s1", agentId: "a" });
    }
    const other = s.addPoint({ listId: list.id, title: "other" });
    s.addComment(other.id, "me", "stay");
    s.deletePoint(root.id);
    expect(count("points")).toBe(1);
    expect(count("comments")).toBe(1);
    expect(count("session_links")).toBe(0);
  });

  it("sets and clears doneAt with status", () => {
    const s = openStore();
    const list = s.createList("L");
    const p = s.addPoint({ listId: list.id, title: "t" });
    const done = s.updatePoint(p.id, { status: "done" });
    expect(done.doneAt).toBeTypeOf("number");
    expect(done.updatedAt).toBeGreaterThan(p.updatedAt);
    const back = s.updatePoint(p.id, { status: "todo" });
    expect(back.doneAt).toBeUndefined();
  });

  it("moves the whole sub-tree with a listId change", () => {
    const s = openStore();
    const a = s.createList("A");
    const b = s.createList("B");
    const root = s.addPoint({ listId: a.id, title: "root" });
    const child = s.addPoint({ listId: a.id, parentId: root.id, title: "child" });
    s.updatePoint(root.id, { listId: b.id });
    expect(s.point(child.id)?.listId).toBe(b.id);
    expect(s.point(child.id)?.parentId).toBe(root.id);
  });

  it("detaches a sub-task moved on its own, and its own children follow it", () => {
    const s = openStore();
    const a = s.createList("A");
    const b = s.createList("B");
    const root = s.addPoint({ listId: a.id, title: "root" });
    const child = s.addPoint({ listId: a.id, parentId: root.id, title: "child" });
    const grand = s.addPoint({ listId: a.id, parentId: child.id, title: "grand" });
    s.updatePoint(child.id, { listId: b.id });
    expect(s.point(child.id)?.listId).toBe(b.id);
    expect(s.point(child.id)?.parentId).toBeUndefined();
    expect(s.point(grand.id)?.listId).toBe(b.id);
    expect(s.point(grand.id)?.parentId).toBe(child.id);
    expect(s.point(root.id)?.listId).toBe(a.id);
  });

  it("refuses to move a point into an archived list", () => {
    const s = openStore();
    s.ensureProjectLists(["A", "B"]);
    const live = s.createList("L");
    const p = s.addPoint({ listId: live.id, title: "t" });
    s.ensureProjectLists(["A"]);
    const archived = s.lists().find((l) => l.project === "B");
    expect(() => s.updatePoint(p.id, { listId: archived?.id })).toThrow(/archived/);
    expect(s.point(p.id)?.listId).toBe(live.id);
  });

  it("throws a TodoInputError for unknown ids", () => {
    const s = openStore();
    s.createList("L");
    expect(() => s.updatePoint("nope", { title: "x" })).toThrow(/no such point/);
    expect(() => s.addPoint({ listId: "nope", title: "x" })).toThrow(/no such list/);
    expect(() => s.addComment("nope", "me", "x")).toThrow(/no such point/);
    expect(() => s.editComment("nope", "x")).toThrow(/no such comment/);
    expect(() => s.renameList("nope", "x")).toThrow(/no such list/);
    expect(() => s.deleteList("nope")).toThrow(/no such list/);
    expect(s.point("nope")).toBeUndefined();
    expect(s.lists()).toHaveLength(1);
  });

  it("renames a list and validates the name", () => {
    const s = openStore();
    const list = s.createList("Old");
    expect(s.renameList(list.id, "  New ").name).toBe("New");
    expect(() => s.renameList(list.id, "   ")).toThrow();
    expect(() => s.renameList(list.id, "x".repeat(81))).toThrow();
    expect(s.lists()[0]?.name).toBe("New");
  });

  it("deleting a custom list deletes its points", () => {
    const s = openStore();
    const list = s.createList("L");
    const p = s.addPoint({ listId: list.id, title: "t" });
    s.addComment(p.id, "me", "c");
    s.deleteList(list.id);
    expect(count("points")).toBe(0);
    expect(count("comments")).toBe(0);
  });

  it("validates remindAt and keeps doneAt when a done point is set done again", () => {
    const s = openStore();
    const list = s.createList("L");
    const p = s.addPoint({ listId: list.id, title: "t" });
    expect(() => s.updatePoint(p.id, { remindAt: Number.NaN })).toThrow(/remindAt/);
    expect(s.updatePoint(p.id, { remindAt: 5000 }).remindAt).toBe(5000);
    expect(s.updatePoint(p.id, { remindAt: undefined }).remindAt).toBeUndefined();
    const done = s.updatePoint(p.id, { status: "done" });
    const again = s.updatePoint(p.id, { status: "done" });
    expect(again.doneAt).toBe(done.doneAt);
  });

  it("unlinking a link that does not exist is a silent no-op", () => {
    const s = openStore();
    const list = s.createList("L");
    const p = s.addPoint({ listId: list.id, title: "t" });
    expect(() => s.unlink(p.id, "never")).not.toThrow();
    expect(s.links(p.id)).toEqual([]);
  });

  it("caps nesting at 8 levels", () => {
    const s = openStore();
    const list = s.createList("L");
    let parent: string | undefined;
    for (let i = 1; i <= 8; i++) {
      parent = s.addPoint({ listId: list.id, parentId: parent, title: `d${i}` }).id;
    }
    expect(() => s.addPoint({ listId: list.id, parentId: parent, title: "d9" })).toThrow();
  });

  it("validates inputs through the core validators", () => {
    const s = openStore();
    const list = s.createList("L");
    expect(() => s.addPoint({ listId: list.id, title: "   " })).toThrow();
    const p = s.addPoint({ listId: list.id, title: "t", notes: "n", due: "2026-12-09" });
    expect(p.notes).toBe("n");
    expect(s.updatePoint(p.id, { notes: "" }).notes).toBeUndefined();
    expect(() => s.updatePoint(p.id, { due: "tomorrow" })).toThrow();
    expect(s.updatePoint(p.id, { due: undefined }).due).toBeUndefined();
    expect(() => s.addComment(p.id, "me", "")).toThrow();
  });

  it("edits comments", () => {
    const s = openStore();
    const list = s.createList("L");
    const p = s.addPoint({ listId: list.id, title: "t" });
    const c = s.addComment(p.id, "me", "one");
    expect(s.editComment(c.id, "two")).toMatchObject({ text: "two" });
    expect(s.comments(p.id)[0]?.editedAt).toBeTypeOf("number");
    s.deleteComment(c.id);
    expect(s.comments(p.id)).toEqual([]);
  });

  it("links a session once and finds points by session", () => {
    const s = openStore();
    const list = s.createList("L");
    const p = s.addPoint({ listId: list.id, title: "t" });
    const first = s.link({ pointId: p.id, sessionId: "s1", agentId: "a" });
    const second = s.link({ pointId: p.id, sessionId: "s1", agentId: "a" });
    expect(second.linkedAt).toBe(first.linkedAt);
    expect(count("session_links")).toBe(1);
    expect(s.pointsForSession("s1").map((x) => x.id)).toEqual([p.id]);
    s.unlink(p.id, "s1");
    expect(s.links(p.id)).toEqual([]);
  });

  it("round-trips agentAccount and keeps data across reopen at user_version 1", () => {
    const s = openStore();
    const list = s.createList("L");
    const p = s.addPoint({ listId: list.id, title: "t" });
    s.updatePoint(p.id, { agentAccount: { agentId: "claude-acme" } });
    s.close();
    s.close();
    const again = openStore();
    expect(again.point(p.id)?.agentAccount).toEqual({ agentId: "claude-acme" });
    const db = new DatabaseSync(dbPath);
    const version = (db.prepare("PRAGMA user_version").get() as { user_version: number })
      .user_version;
    db.close();
    expect(version).toBe(6);
  });
});

describe("todo store tags", () => {
  it("upgrades a v1 database in place, keeping its rows", () => {
    const db = new DatabaseSync(dbPath);
    // The v1 shape, as shipped (a frozen copy of createSchemaV1's tables).
    db.exec(`
      CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, project TEXT,
        archived INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL, createdAt INTEGER NOT NULL);
      CREATE TABLE points (id TEXT PRIMARY KEY,
        listId TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
        parentId TEXT REFERENCES points(id) ON DELETE CASCADE, title TEXT NOT NULL, notes TEXT,
        priority INTEGER NOT NULL DEFAULT 2, status TEXT NOT NULL DEFAULT 'todo', due TEXT,
        remindAt INTEGER, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, doneAt INTEGER,
        agentAccount TEXT, ticket TEXT);
      CREATE TABLE comments (id TEXT PRIMARY KEY,
        pointId TEXT NOT NULL REFERENCES points(id) ON DELETE CASCADE, author TEXT NOT NULL,
        text TEXT NOT NULL, at INTEGER NOT NULL, editedAt INTEGER);
      CREATE TABLE session_links (pointId TEXT NOT NULL REFERENCES points(id) ON DELETE CASCADE,
        sessionId TEXT NOT NULL, agentId TEXT NOT NULL, vendor TEXT, linkedAt INTEGER NOT NULL,
        PRIMARY KEY (pointId, sessionId));
      INSERT INTO lists VALUES ('l1', 'Inbox', 'custom', NULL, 0, 0, 1);
      INSERT INTO points (id, listId, title, createdAt, updatedAt) VALUES ('p1', 'l1', 'Old', 1, 1);
      INSERT INTO comments VALUES ('c1', 'p1', 'me', 'hi', 2, NULL);
      PRAGMA user_version = 1;
    `);
    db.close();
    const s = openStore();
    expect(s.point("p1")).toMatchObject({ title: "Old", tags: [] });
    expect(s.comments("p1")).toHaveLength(1);
    expect(s.updatePoint("p1", { tags: ["a"] }).tags).toEqual(["a"]);
    expect(count("point_tags")).toBe(1);
    s.deletePoint("p1");
    expect(count("point_tags")).toBe(0);
    s.close();
    const raw = new DatabaseSync(dbPath);
    const version = (raw.prepare("PRAGMA user_version").get() as { user_version: number })
      .user_version;
    raw.close();
    expect(version).toBe(6);
  });

  it("drops a list's tags when the list is deleted", () => {
    const s = openStore();
    const l = s.createList("Inbox");
    s.addPoint({ listId: l.id, title: "x", tags: ["a", "b"] });
    expect(count("point_tags")).toBe(2);
    s.deleteList(l.id);
    expect(count("point_tags")).toBe(0);
  });

  it("round-trips tags, sorted, unique and lowercased", () => {
    const s = openStore();
    const l = s.createList("Inbox");
    const p = s.addPoint({ listId: l.id, title: "x", tags: ["Zed", "api", "zed", "+Api"] });
    expect(p.tags).toEqual(["api", "zed"]);
    expect(s.point(p.id)?.tags).toEqual(["api", "zed"]);
    expect(s.points(l.id)[0]?.tags).toEqual(["api", "zed"]);
    expect(s.addPoint({ listId: l.id, title: "y" }).tags).toEqual([]);
  });

  it("replaces the set on a patch and clears it with an empty list", () => {
    const s = openStore();
    const l = s.createList("Inbox");
    const p = s.addPoint({ listId: l.id, title: "x", tags: ["a", "b"] });
    expect(s.updatePoint(p.id, { tags: ["c"] }).tags).toEqual(["c"]);
    expect(s.updatePoint(p.id, { title: "z" }).tags).toEqual(["c"]);
    expect(s.updatePoint(p.id, { tags: [] }).tags).toEqual([]);
  });

  it("rejects bad tags and leaves the point untouched", () => {
    const s = openStore();
    const l = s.createList("Inbox");
    const p = s.addPoint({ listId: l.id, title: "x", tags: ["a"] });
    const eleven = Array.from({ length: 11 }, (_, i) => `t${i}`);
    expect(() => s.updatePoint(p.id, { tags: eleven, title: "new" })).toThrow(/at most 10/);
    expect(() => s.updatePoint(p.id, { tags: ["a b"] })).toThrow(/invalid tag/);
    expect(() => s.addPoint({ listId: l.id, title: "y", tags: eleven })).toThrow(/at most 10/);
    expect(s.point(p.id)).toMatchObject({ title: "x", tags: ["a"] });
  });

  it("removes a point's tags with it, sub-tasks included", () => {
    const s = openStore();
    const l = s.createList("Inbox");
    const p = s.addPoint({ listId: l.id, title: "x", tags: ["a"] });
    s.addPoint({ listId: l.id, parentId: p.id, title: "sub", tags: ["b"] });
    expect(count("point_tags")).toBe(2);
    s.deletePoint(p.id);
    expect(count("point_tags")).toBe(0);
  });
});

function userVersion(): number {
  const raw = new DatabaseSync(dbPath);
  try {
    return (raw.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  } finally {
    raw.close();
  }
}

const share = (pointId: string, taskId: string) => ({
  pointId,
  taskId,
  conv: "c1",
  root: "r1",
  owner: "alice",
  v: 1,
  role: "owner" as const,
  state: "active" as const,
});

describe("todo store shares", () => {
  it("upgrades a v2 database in place, keeping points and tags", () => {
    const db = new DatabaseSync(dbPath);
    // The v2 shape, as shipped (frozen copies of createSchemaV1 and createSchemaV2).
    db.exec(`
      CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, project TEXT,
        archived INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL, createdAt INTEGER NOT NULL);
      CREATE TABLE points (id TEXT PRIMARY KEY,
        listId TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
        parentId TEXT REFERENCES points(id) ON DELETE CASCADE, title TEXT NOT NULL, notes TEXT,
        priority INTEGER NOT NULL DEFAULT 2, status TEXT NOT NULL DEFAULT 'todo', due TEXT,
        remindAt INTEGER, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, doneAt INTEGER,
        agentAccount TEXT, ticket TEXT);
      CREATE TABLE comments (id TEXT PRIMARY KEY,
        pointId TEXT NOT NULL REFERENCES points(id) ON DELETE CASCADE, author TEXT NOT NULL,
        text TEXT NOT NULL, at INTEGER NOT NULL, editedAt INTEGER);
      CREATE TABLE session_links (pointId TEXT NOT NULL REFERENCES points(id) ON DELETE CASCADE,
        sessionId TEXT NOT NULL, agentId TEXT NOT NULL, vendor TEXT, linkedAt INTEGER NOT NULL,
        PRIMARY KEY (pointId, sessionId));
      CREATE TABLE point_tags (pointId TEXT NOT NULL REFERENCES points(id) ON DELETE CASCADE,
        tag TEXT NOT NULL, PRIMARY KEY (pointId, tag));
      INSERT INTO lists VALUES ('l1', 'Inbox', 'custom', NULL, 0, 0, 1);
      INSERT INTO points (id, listId, title, createdAt, updatedAt) VALUES ('p1', 'l1', 'Old', 1, 1);
      INSERT INTO point_tags VALUES ('p1', 'api');
      PRAGMA user_version = 2;
    `);
    db.close();
    const s = openStore();
    expect(s.point("p1")).toMatchObject({ title: "Old", tags: ["api"] });
    for (const t of ["point_shares", "share_pending", "share_left", "point_sources"]) {
      expect(count(t)).toBe(0);
    }
    s.close();
    expect(userVersion()).toBe(6);
  });

  it("leaves a newer database alone", () => {
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA user_version = 9");
    db.close();
    openStore().close();
    expect(userVersion()).toBe(9);
  });

  it("sharedList is created once and refuses rename and delete", () => {
    const s = openStore();
    const a = s.sharedList();
    expect(a).toMatchObject({ kind: "shared", name: "Shared", archived: false });
    expect(s.sharedList().id).toBe(a.id);
    expect(s.lists().filter((l) => l.kind === "shared")).toHaveLength(1);
    expect(() => s.renameList(a.id, "Mine")).toThrow(/shared list/);
    expect(() => s.deleteList(a.id)).toThrow(/cannot be deleted/);
    s.close();
    expect(openStore().sharedList().id).toBe(a.id);
  });

  it("putShare refuses a taskId already used by another point", () => {
    const s = openStore();
    const l = s.createList("Inbox");
    const p1 = s.addPoint({ listId: l.id, title: "a" });
    const p2 = s.addPoint({ listId: l.id, title: "b" });
    s.putShare(share(p1.id, "t1"));
    s.putShare({ ...share(p1.id, "t1"), v: 2, assignee: "bob", lastSnapAt: 5 });
    expect(s.share(p1.id)).toMatchObject({ v: 2, assignee: "bob", lastSnapAt: 5 });
    expect(s.shareByTask("t1")?.pointId).toBe(p1.id);
    expect(s.share(p2.id)).toBeUndefined();
    expect(() => s.putShare(share(p2.id, "t1"))).toThrow(/t1/);
    expect(s.shares()).toHaveLength(1);
    expect(s.shares()[0]?.pointId).toBe(p1.id);
  });

  it("deleting a point removes its share and source rows", () => {
    const s = openStore();
    const l = s.createList("Inbox");
    const p = s.addPoint({ listId: l.id, title: "a" });
    s.putShare(share(p.id, "t1"));
    s.setSource(p.id, { conv: "c1", messageId: "m1" });
    expect(s.source(p.id)).toEqual({ conv: "c1", messageId: "m1" });
    s.setSource(p.id, { conv: "c1", messageId: "m2" });
    expect(s.source(p.id)?.messageId).toBe("m2");
    expect(count("point_shares")).toBe(1);
    s.deletePoint(p.id);
    expect(count("point_shares")).toBe(0);
    expect(count("point_sources")).toBe(0);
  });

  it("pending survives reopen and clearPending removes only the given ops", () => {
    const s = openStore();
    s.addPending("t1", "o1", "x", 1);
    s.addPending("t1", "o2", "y", 2);
    s.addPending("t2", "o1", "z", 3);
    s.markLeft("t9");
    s.close();
    const again = openStore();
    expect(again.pending()).toHaveLength(3);
    expect(again.pending("t1").map((p) => p.opId)).toEqual(["o1", "o2"]);
    again.clearPending("t1", ["o1"]);
    expect(again.pending("t1")).toEqual([{ taskId: "t1", opId: "o2", op: "y", at: 2 }]);
    expect(again.pending("t2")).toHaveLength(1);
    again.clearPending("t1", []);
    expect(again.pending("t1")).toHaveLength(1);
    expect(again.hasLeft("t9")).toBe(true);
    expect(again.hasLeft("t1")).toBe(false);
  });

  it("addPointWithId refuses an id that exists and follows addPoint's rules", () => {
    const s = openStore();
    const l = s.createList("Inbox");
    const p = s.addPointWithId({ id: "fixed", listId: l.id, title: " a ", tags: ["Api"] });
    expect(p).toMatchObject({ id: "fixed", title: "a", tags: ["api"] });
    const child = s.addPointWithId({ id: "kid", listId: l.id, parentId: "fixed", title: "b" });
    expect(child.parentId).toBe("fixed");
    expect(() => s.addPointWithId({ id: "fixed", listId: l.id, title: "again" })).toThrow(
      /already exists/,
    );
    expect(() => s.addPointWithId({ id: "x", listId: l.id, title: "  " })).toThrow();
    expect(s.point("x")).toBeUndefined();
  });

  it("reidPoint gives a point a new id and keeps everything that hangs off it", () => {
    const s = openStore();
    const l = s.createList("Inbox");
    s.addPointWithId({ id: "top", listId: l.id, title: "top" });
    s.addPointWithId({
      id: "kid",
      listId: l.id,
      parentId: "top",
      title: "kid",
      tags: ["api"],
      notes: "n",
    });
    s.addPointWithId({ id: "grand", listId: l.id, parentId: "kid", title: "grand" });
    s.updatePoint("kid", { status: "done" });
    s.addComment("kid", "me", "private");
    s.link({ pointId: "kid", sessionId: "sess", agentId: "a1" });
    s.setSource("kid", { conv: "c", messageId: "m" });
    s.reidPoint("kid", "kid2");
    expect(s.point("kid")).toBeUndefined();
    expect(s.point("kid2")).toMatchObject({
      title: "kid",
      status: "done",
      parentId: "top",
      tags: ["api"],
      notes: "n",
    });
    expect(s.point("grand")?.parentId).toBe("kid2");
    expect(s.comments("kid2").map((c) => c.text)).toEqual(["private"]);
    expect(s.links("kid2")).toHaveLength(1);
    expect(s.source("kid2")).toEqual({ conv: "c", messageId: "m" });
    // Order among siblings and the point count are unchanged.
    expect(s.points(l.id)).toHaveLength(3);
    expect(() => s.reidPoint("kid2", "top")).toThrow(/already exists/);
    expect(() => s.reidPoint("nope", "x")).toThrow(/no such point/);
  });
});

describe("todo store sync", () => {
  const at = (seq: number, extra: { device?: string; logId?: string; at?: number } = {}) => ({
    device: "d1",
    logId: "log1",
    seq,
    at: 500,
    ...extra,
  });

  function withList() {
    const s = openStore();
    return { s, list: s.createList("L") };
  }

  const exec = (sql: string): void => {
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  };

  it("upgrades a v3 database, keeping its rows", () => {
    const { s, list } = withList();
    s.addPoint({ listId: list.id, title: "kept" });
    s.close();
    // v4 only adds tables, so a v3 file is a v4 one without them.
    exec("DROP TABLE sync_positions; DROP TABLE sync_ids; DROP TABLE sync_refusals");
    exec("PRAGMA user_version = 3");
    const again = openStore();
    expect(again.points().map((p) => p.title)).toEqual(["kept"]);
    expect(again.syncLastSeq("d1", "log1")).toBe(0);
    again.close();
    expect(userVersion()).toBe(6);
  });

  it("saves the change, the number and the temporary id together", () => {
    const { s, list } = withList();
    const ran = s.applySyncEvent(at(1), () => {
      const p = s.addPoint({ listId: list.id, title: "a" });
      return { made: { tempId: "local:o1", pointId: p.id } };
    });
    expect(ran).toBe(true);
    expect(s.syncLastSeq("d1", "log1")).toBe(1);
    expect(s.syncLastSeq("d1", "log2")).toBe(0);
    expect(s.syncLastSeq("d2", "log1")).toBe(0);
    expect(s.syncPointId("d1", "local:o1")).toBe(s.points()[0]?.id);
    expect(s.syncPointId("d2", "local:o1")).toBeUndefined();
  });

  it("runs nothing for a number that is not the next one", () => {
    const { s } = withList();
    const change = vi.fn();
    expect(s.applySyncEvent(at(2), change)).toBe(false);
    expect(s.applySyncEvent(at(1), () => undefined)).toBe(true);
    expect(s.applySyncEvent(at(1), change)).toBe(false);
    expect(change).not.toHaveBeenCalled();
    expect(s.syncLastSeq("d1", "log1")).toBe(1);
  });

  it.each([
    ["the change", ""],
    [
      "saving the id map",
      "CREATE TRIGGER boom BEFORE INSERT ON sync_ids BEGIN SELECT RAISE(ABORT, 'boom'); END",
    ],
    [
      "saving the number",
      "CREATE TRIGGER boom BEFORE INSERT ON sync_positions BEGIN SELECT RAISE(ABORT, 'boom'); END",
    ],
    [
      "saving a refusal",
      "CREATE TRIGGER boom BEFORE INSERT ON sync_refusals BEGIN SELECT RAISE(ABORT, 'boom'); END",
    ],
  ])("leaves nothing changed when %s fails", (_step, trigger) => {
    const { s, list } = withList();
    if (trigger !== "") exec(trigger);
    expect(() =>
      s.applySyncEvent(at(1), () => {
        const p = s.addPoint({ listId: list.id, title: "a", tags: ["x"] });
        s.addComment(p.id, "me", "c");
        if (trigger === "") throw new Error("boom");
        return { made: { tempId: "local:o1", pointId: p.id }, refusal: "rejected" };
      }),
    ).toThrow("boom");
    for (const table of ["points", "comments", "point_tags", "sync_ids", "sync_positions"]) {
      expect(count(table)).toBe(0);
    }
    expect(count("sync_refusals")).toBe(0);
    // The store is still usable: no transaction was left open.
    s.addPoint({ listId: list.id, title: "after" });
    expect(count("points")).toBe(1);
  });

  it("stamps what an event creates with its time, but not updatedAt", () => {
    const { s, list } = withList();
    let id = "";
    s.applySyncEvent(at(1), () => {
      id = s.addPoint({ listId: list.id, title: "a" }).id;
      s.addComment(id, "me", "c");
      s.updatePoint(id, { status: "done" });
    });
    expect(s.point(id)).toMatchObject({ createdAt: 500, doneAt: 500 });
    expect(s.point(id)!.updatedAt).toBeGreaterThan(1000);
    expect(s.comments(id)[0]?.at).toBe(500);
    expect(s.addPoint({ listId: list.id, title: "b" }).createdAt).toBeGreaterThan(1000);
  });

  it("keeps refusals until cleared", () => {
    const { s } = withList();
    s.applySyncEvent(at(1), () => ({ refusal: "not-found" }));
    s.applySyncEvent(at(2), () => ({ refusal: "rejected" }));
    expect(s.syncRefusals("d1", "log1", [1, 2, 3])).toEqual([
      { seq: 1, reason: "not-found" },
      { seq: 2, reason: "rejected" },
    ]);
    s.clearSyncRefusal("d1", "log1", 2);
    expect(s.syncRefusals("d1", "log1", [1, 2])).toEqual([{ seq: 1, reason: "not-found" }]);
    expect(s.syncRefusals("d1", "log1", [])).toEqual([]);
  });

  it("reports each phone's last contact and newest refusals, until it is forgotten", () => {
    const { s } = withList();
    expect(s.syncReport()).toEqual([]);
    s.noteSyncContact("d1", 900);
    s.noteSyncContact("d1", 1000);
    s.noteSyncContact("d2", 1100);
    s.applySyncEvent(at(1), () => ({ refusal: "not-found", kind: "todo.comment" }));
    s.applySyncEvent(at(2, { at: 600 }), () => ({ refusal: "rejected" }));
    expect(s.syncReport()).toEqual([
      {
        device: "d1",
        lastSyncAt: 1000,
        refused: [
          { reason: "rejected", at: 600 },
          { reason: "not-found", at: 500, kind: "todo.comment" },
        ],
      },
      { device: "d2", lastSyncAt: 1100, refused: [] },
    ]);
    s.forgetSyncDevice("d1");
    expect(s.syncReport()).toEqual([{ device: "d2", lastSyncAt: 1100, refused: [] }]);
  });

  it("follows a re-ided point and forgets one device only", () => {
    const { s, list } = withList();
    s.addPointWithId({ id: "p", listId: list.id, title: "a" });
    for (const device of ["d1", "d2"]) {
      s.applySyncEvent(at(1, { device }), () => ({
        made: { tempId: "local:o", pointId: "p" },
        refusal: "rejected",
      }));
    }
    s.reidPoint("p", "q");
    expect(s.syncPointId("d1", "local:o")).toBe("q");
    s.forgetSyncDevice("d1");
    expect(s.syncLastSeq("d1", "log1")).toBe(0);
    expect(s.syncPointId("d1", "local:o")).toBeUndefined();
    expect(s.syncRefusals("d1", "log1", [1])).toEqual([]);
    expect(s.syncLastSeq("d2", "log1")).toBe(1);
    expect(s.syncPointId("d2", "local:o")).toBe("q");
  });
});
