// The person's own todos carried between the laptop's core and This phone's: reads and writes
// todos.db one whole todo at a time, each write naming what it expects to replace. Which side
// wins is the app's decision. Shared todos are not touched: they travel with People (mirror.ts).
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  OwnTodo,
  OwnTodoComment,
  OwnTodoList,
  OwnTodoPoint,
  OwnTodosWaiting,
  OwnTodoWriteResult,
} from "@jarvis/wire";

type Row = Record<string, string | number | null>;

export type OwnTodosScope = {
  /** The projects whose todos may be read; undefined for every one. */
  read?: ReadonlySet<string>;
  /** The ones that also take a change; undefined for every one. */
  write?: ReadonlySet<string>;
  /** Every project this machine knows. */
  known: ReadonlySet<string>;
  /** Whether a write may remove something: only on the phone. */
  removes: boolean;
};

const MAX_POINTS = 300;
const MAX_COMMENTS = 1_000;
const MAX_ITEM_CHARS = 200_000;
const MAX_READ_CHARS = 200_000;
const MAX_TITLES = 50;

function inDb<T>(path: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; BEGIN IMMEDIATE");
    try {
      const result = work(db);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

const all = (db: DatabaseSync, sql: string, ...params: SQLInputValue[]): Row[] =>
  db.prepare(sql).all(...params) as Row[];
const one = (db: DatabaseSync, sql: string, ...params: SQLInputValue[]): Row | undefined =>
  db.prepare(sql).get(...params) as Row | undefined;

const TREE = `WITH RECURSIVE tree(id, depth) AS (
  SELECT id, 0 FROM points WHERE id = ?
  UNION ALL SELECT p.id, t.depth + 1 FROM points p JOIN tree t ON p.parentId = t.id
)`;

function readOne(db: DatabaseSync, id: string): OwnTodo | undefined {
  const top = one(
    db,
    `SELECT l.id, l.name, l.project FROM points p JOIN lists l ON l.id = p.listId
     WHERE p.id = ? AND p.parentId IS NULL`,
    id,
  );
  if (top === undefined) return undefined;
  const tags = new Map<string, string[]>();
  for (const row of all(
    db,
    `${TREE} SELECT g.pointId, g.tag FROM point_tags g JOIN tree t ON t.id = g.pointId ORDER BY g.tag`,
    id,
  )) {
    const of = String(row["pointId"]);
    tags.set(of, [...(tags.get(of) ?? []), String(row["tag"])]);
  }
  const points = all(
    db,
    `${TREE} SELECT p.id, p.parentId, p.title, p.notes, p.priority, p.status, p.due, p.remindAt,
       p.createdAt, p.updatedAt, p.doneAt
     FROM points p JOIN tree t ON t.id = p.id ORDER BY t.depth, p.createdAt, p.id`,
    id,
  ).map((row) => ({ ...row, tags: tags.get(String(row["id"])) ?? [] }) as unknown as OwnTodoPoint);
  const comments = all(
    db,
    `${TREE} SELECT c.id, c.pointId, c.author, c.text, c.at, c.editedAt
     FROM comments c JOIN tree t ON t.id = c.pointId ORDER BY c.at, c.id`,
    id,
  ).map((row) => ({ ...row }) as unknown as OwnTodoComment);
  return {
    id,
    list: {
      id: String(top["id"]),
      name: String(top["name"]),
      project: top["project"] === null ? null : String(top["project"]),
    },
    points,
    comments,
  };
}

/** What makes two copies the same: the list and the clock columns may differ. */
export function ownTodoDigest(todo: OwnTodo): string {
  const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
  return createHash("sha256")
    .update(
      JSON.stringify([
        [...todo.points]
          .sort(byId)
          .map((p) => [
            p.id,
            p.parentId,
            p.title,
            p.notes,
            p.priority,
            p.status,
            p.due,
            p.remindAt,
            [...p.tags].sort(),
          ]),
        [...todo.comments].sort(byId).map((c) => [c.id, c.pointId, c.author, c.text]),
      ]),
    )
    .digest("base64url")
    .slice(0, 22);
}

/** Every top todo: the ones that travel, whole, and the ids of the ones that stay. */
function survey(db: DatabaseSync, scope: OwnTodosScope): { todos: OwnTodo[]; kept: string[] } {
  const todos: OwnTodo[] = [];
  const kept: string[] = [];
  const shared = new Set(
    all(
      db,
      `WITH RECURSIVE up(id, parentId) AS (
         SELECT p.id, p.parentId FROM points p JOIN point_shares s ON s.pointId = p.id
         UNION SELECT p.id, p.parentId FROM points p JOIN up ON p.id = up.parentId
       ) SELECT id FROM up WHERE parentId IS NULL`,
    ).map((row) => String(row["id"])),
  );
  for (const row of all(
    db,
    `SELECT p.id, l.kind, l.project, l.archived FROM points p JOIN lists l ON l.id = p.listId
     WHERE p.parentId IS NULL ORDER BY p.createdAt, p.id`,
  )) {
    const id = String(row["id"]);
    const project = row["project"] === null ? undefined : String(row["project"]);
    if (shared.has(id) || row["kind"] === "shared") {
      kept.push(id);
      continue;
    }
    // Not allowed (any more): said to be gone, so that the phone lets its copy go.
    if (project !== undefined && scope.read !== undefined && !scope.read.has(project)) continue;
    const todo = row["archived"] === 1 ? undefined : readOne(db, id);
    if (
      todo === undefined ||
      todo.points.length > MAX_POINTS ||
      todo.comments.length > MAX_COMMENTS ||
      JSON.stringify(todo).length > MAX_ITEM_CHARS
    ) {
      kept.push(id);
    } else todos.push(todo);
  }
  return { todos, kept };
}

export const listOwnTodos = (path: string, scope: OwnTodosScope): OwnTodoList =>
  inDb(path, (db) => {
    const { todos, kept } = survey(db, scope);
    return {
      items: todos.map((todo) => ({
        id: todo.id,
        sha256: ownTodoDigest(todo),
        project: todo.list.project,
      })),
      kept,
      projects: [...scope.known],
    };
  });

/** As many of the asked ones as fit in one answer, at least one; ask again for the rest. */
export const readOwnTodos = (
  path: string,
  scope: OwnTodosScope,
  ids: readonly string[],
): OwnTodo[] =>
  inDb(path, (db) => {
    const there = new Map(survey(db, scope).todos.map((todo) => [todo.id, todo]));
    const found: OwnTodo[] = [];
    let size = 0;
    for (const id of ids) {
      const todo = there.get(id);
      if (todo === undefined) continue;
      size += JSON.stringify(todo).length;
      if (found.length > 0 && size > MAX_READ_CHARS) break;
      found.push(todo);
    }
    return found;
  });

const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[\w:.-]{1,128}$/.test(value);
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;
const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const orNull = <T>(value: unknown, ok: (value: unknown) => value is T): value is T | null =>
  value === null || ok(value);

/** It came over a connection: every field is checked, and each sub-task follows its parent. */
export function isOwnTodo(value: unknown): value is OwnTodo {
  if (typeof value !== "object" || value === null) return false;
  const { id, list, points, comments } = value as OwnTodo;
  if (!isId(id) || typeof list !== "object" || list === null) return false;
  if (!isId(list.id) || !isText(list.name, 300) || list.name.trim() === "") return false;
  if (!orNull(list.project, (v): v is string => isText(v, 300))) return false;
  if (!Array.isArray(points) || points.length === 0 || points.length > MAX_POINTS) return false;
  if (!Array.isArray(comments) || comments.length > MAX_COMMENTS) return false;
  const seen = new Set<string>();
  for (const [at, p] of points.entries()) {
    if (typeof p !== "object" || p === null || !isId(p.id) || seen.has(p.id)) return false;
    if (at === 0 ? p.id !== id || p.parentId !== null : !seen.has(String(p.parentId))) return false;
    if (!isText(p.title, 10_000) || p.title.trim() === "") return false;
    if (!orNull(p.notes, (v): v is string => isText(v, 100_000))) return false;
    if (![1, 2, 3].includes(p.priority)) return false;
    if (!["todo", "doing", "blocked", "done"].includes(p.status)) return false;
    if (!orNull(p.due, (v): v is string => isText(v, 40))) return false;
    if (!orNull(p.remindAt, isTime) || !orNull(p.doneAt, isTime)) return false;
    if (!isTime(p.createdAt) || !isTime(p.updatedAt)) return false;
    if (!Array.isArray(p.tags) || !p.tags.every((tag) => isText(tag, 200) && tag !== "")) {
      return false;
    }
    seen.add(p.id);
  }
  const said = new Set<string>();
  return comments.every((c) => {
    if (typeof c !== "object" || c === null || !isId(c.id) || said.has(c.id)) return false;
    said.add(c.id);
    return (
      seen.has(c.pointId) &&
      isText(c.author, 200) &&
      isText(c.text, 100_000) &&
      isTime(c.at) &&
      orNull(c.editedAt, isTime)
    );
  });
}

/** Where a todo new to this side goes; undefined when this side does not take it. */
function listFor(db: DatabaseSync, list: OwnTodo["list"], scope: OwnTodosScope) {
  if (list.project !== null && scope.known.has(list.project)) {
    if (scope.write !== undefined && !scope.write.has(list.project)) return undefined;
    return one(
      db,
      "SELECT id FROM lists WHERE kind = 'project' AND project = ? AND archived = 0",
      list.project,
    )?.["id"];
  }
  // The laptop's project is not on this phone: there is nowhere for it.
  if (list.project !== null && scope.removes) return undefined;
  const mine = one(
    db,
    `SELECT id FROM lists WHERE kind = 'custom' AND archived = 0 AND (id = ? OR name = ?)
     ORDER BY id = ? DESC, position LIMIT 1`,
    list.id,
    list.name,
    list.id,
  );
  if (mine !== undefined) return mine["id"];
  const id = one(db, "SELECT 1 AS x FROM lists WHERE id = ?", list.id) ? randomUUID() : list.id;
  db.prepare(
    `INSERT INTO lists (id, name, kind, project, archived, position, createdAt)
     VALUES (?, ?, 'custom', NULL, 0, (SELECT COALESCE(MAX(position), 0) + 1 FROM lists), ?)`,
  ).run(id, list.name, Date.now());
  return id;
}

/** Whether every row it would write is new here or already part of this same todo. */
function ownsRows(db: DatabaseSync, next: OwnTodo, now: OwnTodo | undefined): boolean {
  const points = new Set(now?.points.map((p) => p.id));
  const comments = new Set(now?.comments.map((c) => c.id));
  return (
    next.points.every(
      (p) => points.has(p.id) || !one(db, "SELECT 1 AS x FROM points WHERE id = ?", p.id),
    ) &&
    next.comments.every(
      (c) => comments.has(c.id) || !one(db, "SELECT 1 AS x FROM comments WHERE id = ?", c.id),
    )
  );
}

function put(db: DatabaseSync, next: OwnTodo, now: OwnTodo | undefined, scope: OwnTodosScope) {
  const listId = now?.list.id ?? listFor(db, next.list, scope);
  if (listId === undefined || listId === null) return false;
  for (const p of next.points) {
    db.prepare(
      `INSERT INTO points (id, listId, parentId, title, notes, priority, status, due, remindAt,
         createdAt, updatedAt, doneAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET parentId = excluded.parentId, title = excluded.title,
         notes = excluded.notes, priority = excluded.priority, status = excluded.status,
         due = excluded.due, remindAt = excluded.remindAt, updatedAt = excluded.updatedAt,
         doneAt = excluded.doneAt`,
    ).run(
      p.id,
      listId,
      p.parentId,
      p.title,
      p.notes,
      p.priority,
      p.status,
      p.due,
      p.remindAt,
      p.createdAt,
      p.updatedAt,
      p.doneAt,
    );
    db.prepare("DELETE FROM point_tags WHERE pointId = ?").run(p.id);
    for (const tag of p.tags) {
      db.prepare("INSERT OR IGNORE INTO point_tags (pointId, tag) VALUES (?, ?)").run(p.id, tag);
    }
  }
  for (const c of next.comments) {
    db.prepare(
      `INSERT INTO comments (id, pointId, author, text, at, editedAt) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO ${
         scope.removes
           ? "UPDATE SET text = excluded.text, editedAt = excluded.editedAt"
           : // The laptop keeps editing and deleting what was said at its own window.
             "NOTHING"
}`,
    ).run(c.id, c.pointId, c.author, c.text, c.at, c.editedAt);
  }
  if (!scope.removes || now === undefined) return true;
  const keep = new Set([...next.points, ...next.comments].map((entry) => entry.id));
  for (const c of now.comments) {
    if (!keep.has(c.id)) db.prepare("DELETE FROM comments WHERE id = ?").run(c.id);
  }
  for (const p of now.points) {
    if (!keep.has(p.id)) db.prepare("DELETE FROM points WHERE id = ?").run(p.id);
  }
  return true;
}

export type OwnTodoWrite = { id: string; todo: OwnTodo | null; expected: string | null };

export const writeOwnTodos = (
  path: string,
  scope: OwnTodosScope,
  writes: readonly OwnTodoWrite[],
): OwnTodoWriteResult[] =>
  inDb(path, (db) => {
    const { todos, kept } = survey(db, scope);
    const there = new Map(todos.map((todo) => [todo.id, todo]));
    return writes.map(({ id, todo, expected }): OwnTodoWriteResult => {
      const now = there.get(id);
      const sha256 = now === undefined ? null : ownTodoDigest(now);
      const project = now?.list.project ?? null;
      if (kept.includes(id)) return { id, result: "refused", sha256 };
      if (project !== null && scope.write !== undefined && !scope.write.has(project)) {
        return { id, result: "refused", sha256 };
      }
      if (sha256 !== expected) return { id, result: "changed", sha256 };
      if (todo === null) {
        if (!scope.removes) return { id, result: "refused", sha256 };
        db.prepare("DELETE FROM points WHERE id = ?").run(id);
        there.delete(id);
        return { id, result: "written", sha256: null };
      }
      if (!ownsRows(db, todo, now) || !put(db, todo, now, scope)) {
        return { id, result: "refused", sha256 };
      }
      const after = readOne(db, id) as OwnTodo;
      there.set(id, after);
      return { id, result: "written", sha256: ownTodoDigest(after) };
    });
  });

export const ownTodosBase = (path: string, source: string): Record<string, string> =>
  inDb(path, (db) =>
    Object.fromEntries(
      all(db, "SELECT pointId, sha256 FROM own_sync WHERE source = ?", source).map((row) => [
        String(row["pointId"]),
        String(row["sha256"]),
      ]),
    ),
  );

export const saveOwnTodosBase = (
  path: string,
  source: string,
  base: Record<string, string>,
  /** When the two agreed; undefined when the sync did not get to the end. */
  at?: number,
): void =>
  inDb(path, (db) => {
    db.prepare("DELETE FROM own_sync WHERE source = ?").run(source);
    const insert = db.prepare("INSERT INTO own_sync (source, pointId, sha256) VALUES (?, ?, ?)");
    for (const [id, sha256] of Object.entries(base)) insert.run(source, id, sha256);
    if (at === undefined) return;
    db.prepare("INSERT OR REPLACE INTO own_sync_at (source, at) VALUES (?, ?)").run(source, at);
  });

/** What no laptop has as it is here. */
export const waitingOwnTodos = (path: string, scope: OwnTodosScope): OwnTodosWaiting =>
  inDb(path, (db) => {
    const agreed = new Set(
      all(db, "SELECT pointId, sha256 FROM own_sync").map((r) => `${r["pointId"]} ${r["sha256"]}`),
    );
    const waiting = survey(db, scope).todos.filter(
      (todo) => !agreed.has(`${todo.id} ${ownTodoDigest(todo)}`),
    );
    return {
      count: waiting.length,
      titles: waiting.slice(0, MAX_TITLES).map((todo) => todo.points[0]?.title ?? ""),
      syncedAt: (one(db, "SELECT MAX(at) AS at FROM own_sync_at")?.["at"] ?? null) as number | null,
    };
  });

/** The pairing with a laptop is gone: the todos it also has go from here, a changed one stays. */
export function wipeOwnTodos(path: string, source: string, scope: OwnTodosScope): void {
  inDb(path, (db) => {
    db.exec("PRAGMA secure_delete = ON");
    const others = new Set(
      all(db, "SELECT pointId FROM own_sync WHERE source != ?", source).map((r) => r["pointId"]),
    );
    const agreed = new Map(
      all(db, "SELECT pointId, sha256 FROM own_sync WHERE source = ?", source).map((r) => [
        r["pointId"],
        r["sha256"],
      ]),
    );
    for (const todo of survey(db, scope).todos) {
      if (others.has(todo.id) || agreed.get(todo.id) !== ownTodoDigest(todo)) continue;
      db.prepare("DELETE FROM points WHERE id = ?").run(todo.id);
    }
    db.prepare("DELETE FROM own_sync WHERE source = ?").run(source);
    db.prepare("DELETE FROM own_sync_at WHERE source = ?").run(source);
  });
}
