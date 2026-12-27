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

const SCHEMA_VERSION = 6;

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

/** The sharing state of one point; the desktop sharing service owns the meaning. */
export type PointShare = {
  pointId: string;
  taskId: string;
  conv: string;
  root: string;
  owner: string;
  assignee?: string;
  v: number;
  role: "owner" | "mirror";
  state: "active" | "unshared" | "left";
  lastSnapAt?: number;
};

export type PendingOp = { taskId: string; opId: string; op: string; at: number };

/** One event of a phone's log. `at` is when it happened, already checked
 *  against the laptop's clock. */
export type SyncEventPosition = { device: string; logId: string; seq: number; at: number };

export type SyncOutcome = {
  /** The temporary id the phone used and the point it became. */
  made?: { tempId: string; pointId: string };
  refusal?: string;
  /** What the refused change was, for the laptop's Sync screen. */
  kind?: string;
};

/** What the laptop's Sync screen says about one phone. */
export type SyncDeviceReport = {
  device: string;
  lastSyncAt?: number;
  /** Newest first. */
  refused: { reason: string; at?: number; kind?: string }[];
};

/** Old refusals stay in the table for resends; the screen shows the newest. */
const MAX_REPORTED_REFUSALS = 20;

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
  /** The one list holding shared points; created on first use. */
  sharedList(): TodoList;
  /** Insert or replace by pointId; throws when another point already has the taskId. */
  putShare(s: PointShare): void;
  share(pointId: string): PointShare | undefined;
  shareByTask(taskId: string): PointShare | undefined;
  shares(): PointShare[];
  addPending(taskId: string, opId: string, op: string, at: number): void;
  clearPending(taskId: string, opIds: string[]): void;
  pending(taskId?: string): PendingOp[];
  /** Records a task the user deleted, so its markers are ignored. */
  markLeft(taskId: string): void;
  hasLeft(taskId: string): boolean;
  setSource(pointId: string, src: { conv: string; messageId: string }): void;
  source(pointId: string): { conv: string; messageId: string } | undefined;
  /** Like addPoint, but the point keeps the given id (mirror sub-tasks). */
  addPointWithId(p: NewPoint & { id: string }): Point;
  /** Gives a point a new id, keeping its place and everything attached to it (children,
   *  comments, session links, tags, source). */
  reidPoint(id: string, newId: string): void;
  /** The last event applied from this log; 0 for a log never seen. */
  syncLastSeq(device: string, logId: string): number;
  syncPointId(device: string, tempId: string): string | undefined;
  /** Runs `change` and records the event, in one transaction. What `change` creates is dated
   *  `event.at`. False, with nothing run, when `event.seq` is not the next one. */
  applySyncEvent(event: SyncEventPosition, change: () => SyncOutcome | undefined): boolean;
  syncRefusals(device: string, logId: string, seqs: number[]): { seq: number; reason: string }[];
  clearSyncRefusal(device: string, logId: string, seq: number): void;
  forgetSyncDevice(device: string): void;
  /** A batch of this phone's was just answered. */
  noteSyncContact(device: string, at: number): void;
  syncReport(): SyncDeviceReport[];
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
    kind: r.kind === "project" ? "project" : r.kind === "shared" ? "shared" : "custom",
    ...(r.project !== null ? { project: r.project } : {}),
    owner: "me",
    archived: r.archived === 1,
    order: r.position,
    createdAt: r.createdAt,
  };
}

type ShareRow = Omit<PointShare, "assignee" | "lastSnapAt"> & {
  assignee: string | null;
  lastSnapAt: number | null;
};

function toShare(r: ShareRow): PointShare {
  const { assignee, lastSnapAt, ...rest } = r;
  return {
    ...rest,
    ...(assignee !== null ? { assignee } : {}),
    ...(lastSnapAt !== null ? { lastSnapAt } : {}),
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

  // Savepoints when nested, so a synced event can wrap the ordinary writes
  // and still commit or roll back as one.
  let depth = 0;
  // Set while a synced event is applied: the time it happened on the phone.
  let happenedAt: number | undefined;
  const inTransaction = <T>(fn: () => T, begin = "BEGIN"): T => {
    const nested = depth > 0;
    db.exec(nested ? `SAVEPOINT s${depth}` : begin);
    depth++;
    try {
      const out = fn();
      db.exec(nested ? `RELEASE s${depth - 1}` : "COMMIT");
      return out;
    } catch (error) {
      db.exec(nested ? `ROLLBACK TO s${depth - 1}; RELEASE s${depth - 1}` : "ROLLBACK");
      throw error;
    } finally {
      depth--;
    }
  };

  const lastSeq = (device: string, logId: string): number =>
    get<{ lastSeq: number }>(
      "SELECT lastSeq FROM sync_positions WHERE device = ? AND logId = ?",
      device,
      logId,
    )?.lastSeq ?? 0;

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

  const insertPoint = (input: NewPoint, id: string): Point => {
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
      if (get("SELECT 1 FROM points WHERE id = ?", id)) {
        throw new TodoInputError(`point already exists: ${id}`);
      }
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
        happenedAt ?? t,
        // updatedAt stays the laptop's time: sharing compares it with its last post.
        t,
      );
      writeTags(id, tags);
      return loadPoint(id);
    });
  };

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
      if (listRow(id).kind === "shared")
        throw new TodoInputError("the shared list cannot be renamed");
      run("UPDATE lists SET name = ? WHERE id = ?", clean, id);
      return toList(listRow(id));
    },

    deleteList(id) {
      const row = listRow(id);
      if (row.kind === "shared") throw new TodoInputError("the shared list cannot be deleted");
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
      return insertPoint(input, newId());
    },

    addPointWithId(input) {
      return insertPoint(input, input.id);
    },

    reidPoint(id, to) {
      inTransaction(() => {
        pointRow(id);
        if (get("SELECT 1 FROM points WHERE id = ?", to)) {
          throw new TodoInputError(`point already exists: ${to}`);
        }
        // The references are rewritten one by one: checked at commit, not row by row.
        run("PRAGMA defer_foreign_keys = ON");
        run("UPDATE points SET id = ? WHERE id = ?", to, id);
        run("UPDATE points SET parentId = ? WHERE parentId = ?", to, id);
        for (const table of [
          "comments",
          "session_links",
          "point_tags",
          "point_shares",
          "point_sources",
          "sync_ids",
        ]) {
          run(`UPDATE ${table} SET pointId = ? WHERE pointId = ?`, to, id);
        }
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
          if (patch.status === "done" && cur.status !== "done") set("doneAt", happenedAt ?? t);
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
        happenedAt ?? now(),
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

    sharedList() {
      return inTransaction(() => {
        const existing = get<ListRow>("SELECT * FROM lists WHERE kind = 'shared'");
        if (existing) return toList(existing);
        const id = newId();
        run(
          "INSERT INTO lists (id, name, kind, project, archived, position, createdAt) VALUES (?, 'Shared', 'shared', NULL, 0, ?, ?)",
          id,
          nextPosition(),
          now(),
        );
        return toList(listRow(id));
      });
    },

    putShare(sh) {
      const other = get<{ pointId: string }>(
        "SELECT pointId FROM point_shares WHERE taskId = ? AND pointId != ?",
        sh.taskId,
        sh.pointId,
      );
      if (other) throw new TodoInputError(`task ${sh.taskId} is already shared by another point`);
      run(
        `INSERT OR REPLACE INTO point_shares
           (pointId, taskId, conv, root, owner, assignee, v, role, state, lastSnapAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        sh.pointId,
        sh.taskId,
        sh.conv,
        sh.root,
        sh.owner,
        sh.assignee ?? null,
        sh.v,
        sh.role,
        sh.state,
        sh.lastSnapAt ?? null,
      );
    },

    share(pointId) {
      const row = get<ShareRow>("SELECT * FROM point_shares WHERE pointId = ?", pointId);
      return row ? toShare(row) : undefined;
    },

    shareByTask(taskId) {
      const row = get<ShareRow>("SELECT * FROM point_shares WHERE taskId = ?", taskId);
      return row ? toShare(row) : undefined;
    },

    shares() {
      return all<ShareRow>("SELECT * FROM point_shares ORDER BY rowid").map(toShare);
    },

    addPending(taskId, opId, op, at) {
      run(
        "INSERT OR REPLACE INTO share_pending (taskId, opId, op, at) VALUES (?, ?, ?, ?)",
        taskId,
        opId,
        op,
        at,
      );
    },

    clearPending(taskId, opIds) {
      inTransaction(() => {
        for (const opId of opIds) {
          run("DELETE FROM share_pending WHERE taskId = ? AND opId = ?", taskId, opId);
        }
      });
    },

    pending(taskId) {
      return taskId === undefined
        ? all<PendingOp>("SELECT * FROM share_pending ORDER BY at, rowid")
        : all<PendingOp>("SELECT * FROM share_pending WHERE taskId = ? ORDER BY at, rowid", taskId);
    },

    markLeft(taskId) {
      run("INSERT OR IGNORE INTO share_left (taskId) VALUES (?)", taskId);
    },

    hasLeft(taskId) {
      return get("SELECT 1 FROM share_left WHERE taskId = ?", taskId) !== undefined;
    },

    setSource(pointId, src) {
      run(
        "INSERT OR REPLACE INTO point_sources (pointId, conv, messageId) VALUES (?, ?, ?)",
        pointId,
        src.conv,
        src.messageId,
      );
    },

    source(pointId) {
      return get<{ conv: string; messageId: string }>(
        "SELECT conv, messageId FROM point_sources WHERE pointId = ?",
        pointId,
      );
    },

    syncLastSeq: lastSeq,

    syncPointId(device, tempId) {
      return get<{ pointId: string }>(
        "SELECT pointId FROM sync_ids WHERE device = ? AND tempId = ?",
        device,
        tempId,
      )?.pointId;
    },

    applySyncEvent({ device, logId, seq, at }, change) {
      // IMMEDIATE: a second core on the same file cannot apply between the check and the write.
      return inTransaction(() => {
        if (seq !== lastSeq(device, logId) + 1) return false;
        happenedAt = at;
        let outcome: SyncOutcome | undefined;
        try {
          outcome = change();
        } finally {
          happenedAt = undefined;
        }
        if (outcome?.made) {
          run(
            "INSERT OR REPLACE INTO sync_ids (device, tempId, pointId) VALUES (?, ?, ?)",
            device,
            outcome.made.tempId,
            outcome.made.pointId,
          );
        }
        if (outcome?.refusal !== undefined) {
          run(
            `INSERT OR REPLACE INTO sync_refusals (device, logId, seq, reason, kind, at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            device,
            logId,
            seq,
            outcome.refusal,
            outcome.kind ?? null,
            at,
          );
        }
        run(
          `INSERT INTO sync_positions (device, logId, lastSeq) VALUES (?, ?, ?)
           ON CONFLICT (device, logId) DO UPDATE SET lastSeq = excluded.lastSeq`,
          device,
          logId,
          seq,
        );
        return true;
      }, "BEGIN IMMEDIATE");
    },

    syncRefusals(device, logId, seqs) {
      const wanted = new Set(seqs);
      return all<{ seq: number; reason: string }>(
        "SELECT seq, reason FROM sync_refusals WHERE device = ? AND logId = ? ORDER BY seq",
        device,
        logId,
      )
        .filter((r) => wanted.has(r.seq))
        .map((r) => ({ seq: r.seq, reason: r.reason }));
    },

    clearSyncRefusal(device, logId, seq) {
      run(
        "DELETE FROM sync_refusals WHERE device = ? AND logId = ? AND seq = ?",
        device,
        logId,
        seq,
      );
    },

    forgetSyncDevice(device) {
      inTransaction(() => {
        for (const table of ["sync_positions", "sync_ids", "sync_refusals", "sync_contacts"]) {
          run(`DELETE FROM ${table} WHERE device = ?`, device);
        }
      });
    },

    noteSyncContact(device, at) {
      run("INSERT OR REPLACE INTO sync_contacts (device, lastSyncAt) VALUES (?, ?)", device, at);
    },

    syncReport() {
      const contacts = all<{ device: string; lastSyncAt: number }>(
        "SELECT device, lastSyncAt FROM sync_contacts",
      );
      const devices = new Set(contacts.map((c) => c.device));
      for (const r of all<{ device: string }>("SELECT DISTINCT device FROM sync_refusals")) {
        devices.add(r.device);
      }
      return [...devices].sort().map((device) => {
        const lastSyncAt = contacts.find((c) => c.device === device)?.lastSyncAt;
        const refused = all<{ reason: string; at: number | null; kind: string | null }>(
          `SELECT reason, at, kind FROM sync_refusals WHERE device = ?
           ORDER BY at DESC, seq DESC LIMIT ?`,
          device,
          MAX_REPORTED_REFUSALS,
        ).map((r) => ({
          reason: r.reason,
          ...(r.at === null ? {} : { at: r.at }),
          ...(r.kind === null ? {} : { kind: r.kind }),
        }));
        return { device, ...(lastSyncAt === undefined ? {} : { lastSyncAt }), refused };
      });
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

// v3: sharing (per-point share state, queued ops, tasks left, source message).
function createSchemaV3(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS point_shares (
      pointId TEXT PRIMARY KEY REFERENCES points(id) ON DELETE CASCADE,
      taskId TEXT UNIQUE NOT NULL,
      conv TEXT NOT NULL,
      root TEXT NOT NULL,
      owner TEXT NOT NULL,
      assignee TEXT,
      v INTEGER NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('owner','mirror')),
      state TEXT NOT NULL CHECK(state IN ('active','unshared','left')),
      lastSnapAt INTEGER
    );
    CREATE TABLE IF NOT EXISTS share_pending (
      taskId TEXT NOT NULL,
      opId TEXT NOT NULL,
      op TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (taskId, opId)
    );
    CREATE TABLE IF NOT EXISTS share_left (
      taskId TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS point_sources (
      pointId TEXT PRIMARY KEY REFERENCES points(id) ON DELETE CASCADE,
      conv TEXT NOT NULL,
      messageId TEXT NOT NULL
    );
  `);
}

// v4: what each phone's event log has applied, so a resent event does nothing.
// Refusals are kept because the answer naming them can be lost on the way.
function createSchemaV4(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_positions (
      device TEXT NOT NULL,
      logId TEXT NOT NULL,
      lastSeq INTEGER NOT NULL,
      PRIMARY KEY (device, logId)
    );
    CREATE TABLE IF NOT EXISTS sync_ids (
      device TEXT NOT NULL,
      tempId TEXT NOT NULL,
      pointId TEXT NOT NULL,
      PRIMARY KEY (device, tempId)
    );
    CREATE TABLE IF NOT EXISTS sync_refusals (
      device TEXT NOT NULL,
      logId TEXT NOT NULL,
      seq INTEGER NOT NULL,
      reason TEXT NOT NULL,
      PRIMARY KEY (device, logId, seq)
    );
  `);
}

// v5: what the laptop's Sync screen reads: when each phone last synced, and
// what a refused change was.
function createSchemaV5(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_contacts (
      device TEXT PRIMARY KEY,
      lastSyncAt INTEGER NOT NULL
    );
    ALTER TABLE sync_refusals ADD COLUMN kind TEXT;
    ALTER TABLE sync_refusals ADD COLUMN at INTEGER;
  `);
}

// v6: on This phone, what each todo was when it last matched a laptop's (own-todos.ts).
function createSchemaV6(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS own_sync (
      source TEXT NOT NULL,
      pointId TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      PRIMARY KEY (source, pointId)
    );
    CREATE TABLE IF NOT EXISTS own_sync_at (source TEXT PRIMARY KEY, at INTEGER NOT NULL);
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
    if (version < 3) createSchemaV3(db);
    if (version < 4) createSchemaV4(db);
    if (version < 5) createSchemaV5(db);
    if (version < 6) createSchemaV6(db);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
