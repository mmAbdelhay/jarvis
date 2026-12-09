import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  isDue,
  isPriority,
  isStatus,
  normalizeTags,
  TodoInputError,
  validateComment,
  validateListName,
  validateNotes,
  validateTitle,
  type AgentAccountRef,
  type Comment,
  type Point,
  type PointStatus,
  type Priority,
  type SessionLink,
  type TicketRef,
  type TodoList,
} from "@jarvis/core";

const SCHEMA_VERSION = 2;

// A sub-task chain is capped at this many levels on insert (root = 1). The
// UI shows fewer; the data is allowed to be deeper than what is drawn.
const MAX_DEPTH = 8;

export type PointPatch = Partial<
  Pick<
    Point,
    "title" | "notes" | "priority" | "status" | "due" | "remindAt" | "listId" | "agentAccount"
  > & {
    // Replaces the whole set.
    tags: string[];
  }
>;

export type NewPoint = {
  listId: string;
  parentId?: string;
  title: string;
  priority?: Priority;
  due?: string;
  notes?: string;
  tags?: string[];
};

export type TodoStore = {
  lists(): TodoList[];
  /** Returns true when a list was added, archived or restored. */
  ensureProjectLists(projects: string[]): boolean;
  createList(name: string): TodoList;
  renameList(id: string, name: string): TodoList;
  deleteList(id: string): void;
  points(listId?: string): Point[];
  point(id: string): Point | undefined;
  addPoint(input: NewPoint): Point;
  updatePoint(id: string, patch: PointPatch): Point;
  deletePoint(id: string): void;
  comments(pointId: string): Comment[];
  addComment(pointId: string, author: string, text: string): Comment;
  editComment(id: string, text: string): Comment;
  deleteComment(id: string): void;
  links(pointId?: string): SessionLink[];
  link(l: Omit<SessionLink, "linkedAt">): SessionLink;
  unlink(pointId: string, sessionId: string): void;
  pointsForSession(sessionId: string): Point[];
  close(): void;
};

type ListRow = {
  id: string;
  name: string;
  kind: string;
  project: string | null;
  archived: number;
  position: number;
  createdAt: number;
};

type PointRow = {
  id: string;
  listId: string;
  parentId: string | null;
  title: string;
  notes: string | null;
  priority: number;
  status: string;
  due: string | null;
  remindAt: number | null;
  createdAt: number;
  updatedAt: number;
  doneAt: number | null;
  agentAccount: string | null;
  ticket: string | null;
};

type CommentRow = {
  id: string;
  pointId: string;
  author: string;
  text: string;
  at: number;
  editedAt: number | null;
};

type LinkRow = {
  pointId: string;
  sessionId: string;
  agentId: string;
  vendor: string | null;
  linkedAt: number;
};

function toList(r: ListRow): TodoList {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind === "project" ? "project" : "custom",
    ...(r.project !== null ? { project: r.project } : {}),
    owner: "me",
    archived: r.archived === 1,
    order: r.position,
    createdAt: r.createdAt,
  };
}

function toPoint(r: PointRow, tags: string[] = []): Point {
  return {
    id: r.id,
    listId: r.listId,
    ...(r.parentId !== null ? { parentId: r.parentId } : {}),
    title: r.title,
    ...(r.notes !== null ? { notes: r.notes } : {}),
    priority: r.priority as Priority,
    status: r.status as PointStatus,
    ...(r.due !== null ? { due: r.due } : {}),
    ...(r.remindAt !== null ? { remindAt: r.remindAt } : {}),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    ...(r.doneAt !== null ? { doneAt: r.doneAt } : {}),
    ...(r.agentAccount !== null
      ? { agentAccount: JSON.parse(r.agentAccount) as AgentAccountRef }
      : {}),
    ...(r.ticket !== null ? { ticket: JSON.parse(r.ticket) as TicketRef } : {}),
    tags,
  };
}

function toComment(r: CommentRow): Comment {
  return {
    id: r.id,
    pointId: r.pointId,
    author: r.author,
    text: r.text,
    at: r.at,
    ...(r.editedAt !== null ? { editedAt: r.editedAt } : {}),
  };
}

function toLink(r: LinkRow): SessionLink {
  return {
    pointId: r.pointId,
    sessionId: r.sessionId,
    agentId: r.agentId,
    ...(r.vendor !== null ? { vendor: r.vendor as SessionLink["vendor"] } : {}),
    linkedAt: r.linkedAt,
  };
}

/**
 * Sqlite-backed todo store (`~/.config/jarvis/todos.db`). Same `node:sqlite`
 * setup and FROZEN-v1 plus append-only migrate pattern as the session store.
 */
export function createTodoStore(
  dbPath: string,
  opts: { now?: () => number; newId?: () => string } = {},
): TodoStore {
  const now = opts.now ?? Date.now;
  const newId = opts.newId ?? randomUUID;

  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    // Outside any transaction: the pragma is a no-op inside one.
    db.exec("PRAGMA foreign_keys = ON");
    // A second core opening the same file waits instead of failing at once.
    db.exec("PRAGMA busy_timeout = 5000");
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }

  const all = <T>(sql: string, ...params: SQLInputValue[]): T[] =>
    db.prepare(sql).all(...params) as T[];
  const get = <T>(sql: string, ...params: SQLInputValue[]): T | undefined =>
    db.prepare(sql).get(...params) as T | undefined;
  const run = (sql: string, ...params: SQLInputValue[]): void => {
    db.prepare(sql).run(...params);
  };

  const inTransaction = <T>(fn: () => T): T => {
    db.exec("BEGIN");
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };

  const listRow = (id: string): ListRow => {
    const row = get<ListRow>("SELECT * FROM lists WHERE id = ?", id);
    if (!row) throw new TodoInputError(`no such list: ${id}`);
    return row;
  };
  const pointRow = (id: string): PointRow => {
    const row = get<PointRow>("SELECT * FROM points WHERE id = ?", id);
    if (!row) throw new TodoInputError(`no such point: ${id}`);
    return row;
  };
  const commentRow = (id: string): CommentRow => {
    const row = get<CommentRow>("SELECT * FROM comments WHERE id = ?", id);
    if (!row) throw new TodoInputError(`no such comment: ${id}`);
    return row;
  };
  const nextPosition = (): number =>
    (get<{ m: number | null }>("SELECT MAX(position) AS m FROM lists")?.m ?? -1) + 1;

  // 1 for a root point, 2 for its child, and so on.
  const depthOf = (id: string): number => {
    const row = get<{ d: number }>(
      `WITH RECURSIVE chain(id, parentId, d) AS (
         SELECT id, parentId, 1 FROM points WHERE id = ?
         UNION ALL
         SELECT p.id, p.parentId, c.d + 1 FROM points p JOIN chain c ON p.id = c.parentId
       ) SELECT MAX(d) AS d FROM chain`,
      id,
    );
    return row?.d ?? 0;
  };

  const tagsOf = (pointId: string): string[] =>
    all<{ tag: string }>("SELECT tag FROM point_tags WHERE pointId = ? ORDER BY tag", pointId).map(
      (r) => r.tag,
    );
  const writeTags = (pointId: string, tags: string[]): void => {
    run("DELETE FROM point_tags WHERE pointId = ?", pointId);
    for (const tag of tags)
      run("INSERT INTO point_tags (pointId, tag) VALUES (?, ?)", pointId, tag);
  };
  // A point with its tags; many rows get theirs in one query.
  const loadPoint = (id: string): Point => toPoint(pointRow(id), tagsOf(id));
  const loadPoints = (rows: PointRow[], listId?: string): Point[] => {
    const byPoint = new Map<string, string[]>();
    for (const t of all<{ pointId: string; tag: string }>(
      listId === undefined
        ? "SELECT pointId, tag FROM point_tags ORDER BY tag"
        : "SELECT t.pointId, t.tag FROM point_tags t JOIN points p ON p.id = t.pointId WHERE p.listId = ? ORDER BY t.tag",
      ...(listId === undefined ? [] : [listId]),
    )) {
      const list = byPoint.get(t.pointId);
      if (list) list.push(t.tag);
      else byPoint.set(t.pointId, [t.tag]);
    }
    return rows.map((r) => toPoint(r, byPoint.get(r.id) ?? []));
  };

  const subtree = (id: string): string[] =>
    all<{ id: string }>(
      `WITH RECURSIVE sub(id) AS (
         SELECT id FROM points WHERE id = ?
         UNION ALL
         SELECT p.id FROM points p JOIN sub s ON p.parentId = s.id
       ) SELECT id FROM sub`,
      id,
    ).map((r) => r.id);

  return {
    lists() {
      return all<ListRow>("SELECT * FROM lists ORDER BY position, createdAt, rowid").map(toList);
    },

    ensureProjectLists(projects) {
      return inTransaction(() => {
        let touched = false;
        const names = new Set(projects);
        for (const name of names) {
          const existing = get<ListRow>(
            "SELECT * FROM lists WHERE kind = 'project' AND project = ?",
            name,
          );
          if (!existing) {
            touched = true;
            run(
              "INSERT INTO lists (id, name, kind, project, archived, position, createdAt) VALUES (?, ?, 'project', ?, 0, ?, ?)",
              newId(),
              name,
              name,
              nextPosition(),
              now(),
            );
          } else if (existing.archived === 1) {
            touched = true;
            run("UPDATE lists SET archived = 0 WHERE id = ?", existing.id);
          }
        }
        for (const row of all<ListRow>(
          "SELECT * FROM lists WHERE kind = 'project' AND archived = 0",
        )) {
          if (row.project !== null && !names.has(row.project)) {
            touched = true;
            run("UPDATE lists SET archived = 1 WHERE id = ?", row.id);
          }
        }
        return touched;
      });
    },

    createList(name) {
      const clean = validateListName(name);
      const id = newId();
      run(
        "INSERT INTO lists (id, name, kind, project, archived, position, createdAt) VALUES (?, ?, 'custom', NULL, 0, ?, ?)",
        id,
        clean,
        nextPosition(),
        now(),
      );
      return toList(listRow(id));
    },

    renameList(id, name) {
      const clean = validateListName(name);
      listRow(id);
      run("UPDATE lists SET name = ? WHERE id = ?", clean, id);
      return toList(listRow(id));
    },

    deleteList(id) {
      const row = listRow(id);
      if (row.kind !== "custom") throw new TodoInputError("project lists cannot be deleted");
      run("DELETE FROM lists WHERE id = ?", id);
    },

    points(listId) {
      const rows =
        listId === undefined
          ? all<PointRow>("SELECT * FROM points ORDER BY createdAt, rowid")
          : all<PointRow>(
              "SELECT * FROM points WHERE listId = ? ORDER BY createdAt, rowid",
              listId,
            );
      return loadPoints(rows, listId);
    },

    point(id) {
      const row = get<PointRow>("SELECT * FROM points WHERE id = ?", id);
      return row ? toPoint(row, tagsOf(id)) : undefined;
    },

    addPoint(input) {
      const title = validateTitle(input.title);
      const notes = input.notes === undefined ? "" : validateNotes(input.notes);
      const priority = input.priority ?? 2;
      if (!isPriority(priority)) throw new TodoInputError("priority must be 1, 2 or 3");
      if (input.due !== undefined && !isDue(input.due)) throw new TodoInputError("invalid due");
      const tags = input.tags === undefined ? [] : normalizeTags(input.tags);
      return inTransaction(() => {
        listRow(input.listId);
        if (input.parentId !== undefined) {
          const parent = pointRow(input.parentId);
          if (parent.listId !== input.listId) {
            throw new TodoInputError("sub-task must be in its parent's list");
          }
          if (depthOf(parent.id) >= MAX_DEPTH) {
            throw new TodoInputError(`sub-tasks nest at most ${MAX_DEPTH} levels`);
          }
        }
        const id = newId();
        const t = now();
        run(
          `INSERT INTO points (id, listId, parentId, title, notes, priority, status, due, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?)`,
          id,
          input.listId,
          input.parentId ?? null,
          title,
          notes === "" ? null : notes,
          priority,
          input.due ?? null,
          t,
          t,
        );
        writeTags(id, tags);
        return loadPoint(id);
      });
    },

    updatePoint(id, patch) {
      return inTransaction(() => {
        const cur = pointRow(id);
        const sets: string[] = [];
        const vals: SQLInputValue[] = [];
        const set = (col: string, v: SQLInputValue) => {
          sets.push(`${col} = ?`);
          vals.push(v);
        };
        const t = now();

        if ("title" in patch) set("title", validateTitle(patch.title));
        if ("notes" in patch) {
          const n = patch.notes === undefined ? "" : validateNotes(patch.notes);
          set("notes", n === "" ? null : n);
        }
        if ("priority" in patch) {
          if (!isPriority(patch.priority)) throw new TodoInputError("priority must be 1, 2 or 3");
          set("priority", patch.priority);
        }
        if ("status" in patch) {
          if (!isStatus(patch.status)) throw new TodoInputError("invalid status");
          set("status", patch.status);
          if (patch.status === "done" && cur.status !== "done") set("doneAt", t);
          else if (patch.status !== "done" && cur.status === "done") set("doneAt", null);
        }
        if ("due" in patch) {
          if (patch.due !== undefined && !isDue(patch.due)) throw new TodoInputError("invalid due");
          set("due", patch.due ?? null);
        }
        if ("remindAt" in patch) {
          if (patch.remindAt !== undefined && !Number.isFinite(patch.remindAt)) {
            throw new TodoInputError("invalid remindAt");
          }
          set("remindAt", patch.remindAt ?? null);
        }
        const tags = "tags" in patch ? normalizeTags(patch.tags) : undefined;
        if ("agentAccount" in patch) {
          set("agentAccount", patch.agentAccount ? JSON.stringify(patch.agentAccount) : null);
        }
        set("updatedAt", t);
        run(`UPDATE points SET ${sets.join(", ")} WHERE id = ?`, ...vals, id);
        if (tags !== undefined) writeTags(id, tags);

        if ("listId" in patch && patch.listId !== undefined && patch.listId !== cur.listId) {
          if (listRow(patch.listId).archived === 1) {
            throw new TodoInputError("cannot move a point into an archived list");
          }
          // The whole sub-tree follows. A sub-task moved on its own has left
          // its parent behind, so it becomes a root of the new list.
          if (cur.parentId !== null) run("UPDATE points SET parentId = NULL WHERE id = ?", id);
          for (const sid of subtree(id)) {
            run("UPDATE points SET listId = ?, updatedAt = ? WHERE id = ?", patch.listId, t, sid);
          }
        }
        return loadPoint(id);
      });
    },

    deletePoint(id) {
      // Children, comments, tags and links go with it through ON DELETE CASCADE.
      inTransaction(() => run("DELETE FROM points WHERE id = ?", id));
    },

    comments(pointId) {
      return all<CommentRow>(
        "SELECT * FROM comments WHERE pointId = ? ORDER BY at, rowid",
        pointId,
      ).map(toComment);
    },

    addComment(pointId, author, text) {
      const clean = validateComment(text);
      pointRow(pointId);
      const id = newId();
      run(
        "INSERT INTO comments (id, pointId, author, text, at) VALUES (?, ?, ?, ?, ?)",
        id,
        pointId,
        author,
        clean,
        now(),
      );
      return toComment(commentRow(id));
    },

    editComment(id, text) {
      const clean = validateComment(text);
      commentRow(id);
      run("UPDATE comments SET text = ?, editedAt = ? WHERE id = ?", clean, now(), id);
      return toComment(commentRow(id));
    },

    deleteComment(id) {
      run("DELETE FROM comments WHERE id = ?", id);
    },

    links(pointId) {
      const rows =
        pointId === undefined
          ? all<LinkRow>("SELECT * FROM session_links ORDER BY linkedAt, rowid")
          : all<LinkRow>(
              "SELECT * FROM session_links WHERE pointId = ? ORDER BY linkedAt, rowid",
              pointId,
            );
      return rows.map(toLink);
    },

    link(l) {
      pointRow(l.pointId);
      run(
        "INSERT OR IGNORE INTO session_links (pointId, sessionId, agentId, vendor, linkedAt) VALUES (?, ?, ?, ?, ?)",
        l.pointId,
        l.sessionId,
        l.agentId,
        l.vendor ?? null,
        now(),
      );
      const row = get<LinkRow>(
        "SELECT * FROM session_links WHERE pointId = ? AND sessionId = ?",
        l.pointId,
        l.sessionId,
      );
      if (!row) throw new Error("session link vanished after insert");
      return toLink(row);
    },

    unlink(pointId, sessionId) {
      run("DELETE FROM session_links WHERE pointId = ? AND sessionId = ?", pointId, sessionId);
    },

    pointsForSession(sessionId) {
      return all<PointRow>(
        `SELECT p.* FROM points p JOIN session_links l ON l.pointId = p.id
         WHERE l.sessionId = ? ORDER BY l.linkedAt, p.rowid`,
        sessionId,
      ).map((r) => toPoint(r, tagsOf(r.id)));
    },

    close() {
      // node:sqlite throws on a second close; a store closed twice is not
      // worth a crash.
      try {
        db.close();
      } catch {
        // Already closed.
      }
    },
  };
}

// FROZEN: `createSchemaV1` is the shape v1 shipped. Never edit it; every
// later change is a new append-only `if (version < N)` branch in `migrate`,
// each bumping SCHEMA_VERSION by one (see session-store.ts).
function createSchemaV1(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      project TEXT,
      archived INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL,
      createdAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS points (
      id TEXT PRIMARY KEY,
      listId TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
      parentId TEXT REFERENCES points(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      notes TEXT,
      priority INTEGER NOT NULL DEFAULT 2,
      status TEXT NOT NULL DEFAULT 'todo',
      due TEXT,
      remindAt INTEGER,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      doneAt INTEGER,
      agentAccount TEXT,
      ticket TEXT
    );
    CREATE INDEX IF NOT EXISTS points_parentId ON points(parentId);
    CREATE INDEX IF NOT EXISTS points_listId ON points(listId);
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      pointId TEXT NOT NULL REFERENCES points(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      text TEXT NOT NULL,
      at INTEGER NOT NULL,
      editedAt INTEGER
    );
    CREATE INDEX IF NOT EXISTS comments_pointId ON comments(pointId);
    CREATE TABLE IF NOT EXISTS session_links (
      pointId TEXT NOT NULL REFERENCES points(id) ON DELETE CASCADE,
      sessionId TEXT NOT NULL,
      agentId TEXT NOT NULL,
      vendor TEXT,
      linkedAt INTEGER NOT NULL,
      PRIMARY KEY (pointId, sessionId)
    );
    CREATE INDEX IF NOT EXISTS session_links_sessionId ON session_links(sessionId);
  `);
}

// v2: tags on points.
function createSchemaV2(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS point_tags (
      pointId TEXT NOT NULL REFERENCES points(id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      PRIMARY KEY (pointId, tag)
    );
    CREATE INDEX IF NOT EXISTS point_tags_tag ON point_tags(tag);
  `);
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined;
  const version = row?.user_version ?? 0;
  if (version >= SCHEMA_VERSION) return;

  // One transaction, so a crash mid-step leaves the db exactly as it was.
  db.exec("BEGIN");
  try {
    if (version < 1) createSchemaV1(db);
    if (version < 2) createSchemaV2(db);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
