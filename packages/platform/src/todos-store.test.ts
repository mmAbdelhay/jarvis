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
    s.ensureProjectLists(["A", "B"]);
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
    expect(version).toBe(1);
  });
});
