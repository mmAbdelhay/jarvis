import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
    expect(version).toBe(2);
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
    expect(version).toBe(2);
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
