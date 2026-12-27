// "People on phone": one person's collab.db and shared todos carried between their laptop's core
// and their phone's core. Each side applies the other's snapshot with a three-way rule against
// what they last agreed on, so applying the same snapshot twice changes nothing.
//
// Append-only things (messages, receipts, calls) are a union; reactions and pins are
// last-writer-wins by their author's time; everything else takes whichever side changed it, and
// when both did, the laptop's. A shared todo both sides changed takes the higher version.
import { createHash } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export type MirrorRow = Record<string, string | number | null>;

export type MirrorTask = {
  taskId: string;
  share: MirrorRow | null;
  points: MirrorRow[];
  tags: MirrorRow[];
  pending: MirrorRow[];
  left: boolean;
};

export type MirrorSnapshot = {
  v: 1;
  schema: number;
  rows: Record<string, MirrorRow[]>;
  /** Incoming messages not yet read, per conversation (`root` "": the main feed). */
  unread: { conv: string; root: string; ids: string[] }[];
  tasks: MirrorTask[];
};

/** A hash of each replaceable row, by table and key: what a side last saw. */
export type MirrorDigests = Record<string, string>;

export type MirrorApply = {
  /** The other side's snapshot. */
  incoming: MirrorSnapshot;
  /** What the two last agreed on (the phone), or what this side held when it sent its snapshot
   *  (the laptop). */
  base: MirrorDigests;
  /** Who wins a row both changed: the incoming one (on the phone) or this one (on the laptop). */
  prefer: "incoming" | "local";
  /** This person's login, lowercase: their own messages are never unread. */
  self: string;
};

type Table = { name: string; key: string[]; drop?: string[] };

const REPLACEABLE: Table[] = [
  { name: "contacts", key: ["login"] },
  { name: "roles", key: ["login", "projectId"] },
  { name: "contact_grants", key: ["login"] },
  { name: "issued_invites", key: ["nonce"] },
  { name: "pending_requests", key: ["login"] },
  { name: "sent_requests", key: ["mbox"] },
  { name: "conversations", key: ["id"], drop: ["readSeq", "msgCount"] },
  { name: "conv_members", key: ["conv", "login"] },
  { name: "conv_reach", key: ["conv", "reporter"] },
  { name: "scheduled", key: ["sid"] },
  { name: "call_prefs", key: ["key"] },
];
const LATEST: Table[] = [
  { name: "reactions", key: ["conv", "id", "login", "emoji"] },
  { name: "pins", key: ["conv", "id"] },
];
const UNION: Table[] = [
  { name: "receipts", key: ["conv", "id", "login", "kind"] },
  { name: "call_history", key: ["call", "caller"] },
  { name: "chat_pruned", key: ["conv", "id"], drop: ["n"] },
];
/** PR review threads: whether I track it is mine (the three-way rule, over `PR_CHOICE`); what
 *  GitHub and the thread last said is taken from whichever side asked GitHub later. */
const PRS: Table = { name: "pr_threads", key: ["conv", "root"] };
const PR_CHOICE = ["repo", "number", "mode", "offeredBy"];
const OUTBOX_COLUMNS = ["toMbox", "kind", "payload", "createdAt"];
/** Everything a wipe empties, children first. */
const PEOPLE_TABLES = [
  "outbox",
  "messages",
  "reactions",
  "pins",
  "receipts",
  "thread_reads",
  "scheduled",
  "conv_reach",
  "conv_members",
  "conversations",
  "chat_pruned",
  "transfers",
  "call_history",
  "call_prefs",
  "pr_threads",
  "activity_log",
  "github_data",
  "contact_grants",
  "pending_requests",
  "sent_requests",
  "issued_invites",
  "roles",
  "contacts",
];

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 16);

const stable = (row: MirrorRow): unknown =>
  Object.keys(row)
    .sort()
    .map((column) => [column, row[column]]);

const keyOf = (table: Table, row: MirrorRow): string =>
  JSON.stringify(table.key.map((column) => row[column]));

const outboxKey = (row: MirrorRow): string => digest([row["toMbox"], row["kind"], row["payload"]]);

function open(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

function inDb<T>(path: string, work: (db: DatabaseSync) => T): T {
  const db = open(path);
  try {
    db.exec("BEGIN IMMEDIATE");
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

const all = (db: DatabaseSync, sql: string, ...params: SQLInputValue[]): MirrorRow[] =>
  db.prepare(sql).all(...params) as MirrorRow[];
const one = (db: DatabaseSync, sql: string, ...params: SQLInputValue[]): MirrorRow | undefined =>
  db.prepare(sql).get(...params) as MirrorRow | undefined;

function columnsOf(db: DatabaseSync, table: string): string[] {
  return all(db, `PRAGMA table_info(${table})`).map((c) => String(c["name"]));
}

function without(row: MirrorRow, drop: string[] = []): MirrorRow {
  const out: MirrorRow = {};
  for (const [column, value] of Object.entries(row))
    if (!drop.includes(column)) out[column] = value;
  return out;
}

/** Only columns this database has, and only plain values: the snapshot came over a connection. */
function clean(columns: string[], row: MirrorRow, drop: string[] = []): MirrorRow {
  const out: MirrorRow = {};
  for (const column of columns) {
    const value = row[column];
    if (drop.includes(column) || value === undefined) continue;
    if (value !== null && typeof value !== "string" && typeof value !== "number") continue;
    out[column] = value;
  }
  return out;
}

const where = (table: Table): string => table.key.map((c) => `"${c}" = ?`).join(" AND ");
const keyValues = (table: Table, row: MirrorRow): SQLInputValue[] =>
  table.key.map((c) => row[c] ?? null);

function upsert(db: DatabaseSync, table: Table, row: MirrorRow): void {
  const columns = Object.keys(row);
  const names = columns.map((c) => `"${c}"`).join(", ");
  const rest = columns.filter((c) => !table.key.includes(c));
  const update =
    rest.length === 0
      ? "DO NOTHING"
      : `DO UPDATE SET ${rest.map((c) => `"${c}" = excluded."${c}"`).join(", ")}`;
  db.prepare(
    `INSERT INTO ${table.name} (${names}) VALUES (${columns.map(() => "?").join(", ")})
     ON CONFLICT(${table.key.map((c) => `"${c}"`).join(", ")}) ${update}`,
  ).run(...columns.map((c) => row[c] as SQLInputValue));
}

/** A row whose parent is gone (a contact removed here) is not put back. */
function hasParent(db: DatabaseSync, table: string, row: MirrorRow): boolean {
  if (table === "roles") {
    return (
      one(db, "SELECT 1 AS x FROM contacts WHERE login = ?", String(row["login"])) !== undefined
    );
  }
  const conv = table === "conversations" ? undefined : row["conv"];
  if (typeof conv !== "string") return true;
  if (table === "chat_pruned" || table === "call_history") return true;
  return one(db, "SELECT 1 AS x FROM conversations WHERE id = ?", conv) !== undefined;
}

type Read = { conv: string; root: string; mark: number; unread: MirrorRow[] };

/** Every read mark (the main feed's and each thread's) with what is still unread past it. */
function reads(db: DatabaseSync, self: string): Read[] {
  const out: Read[] = [];
  for (const c of all(db, "SELECT id, readSeq FROM conversations")) {
    const conv = String(c["id"]);
    const mark = Number(c["readSeq"]);
    const incoming = all(
      db,
      `SELECT m.id AS id, m.seq AS seq,
              CASE WHEN m.thread IS NOT NULL AND EXISTS
                (SELECT 1 FROM messages r WHERE r.conv = m.conv AND r.id = m.thread)
              THEN m.thread ELSE '' END AS root
         FROM messages m WHERE m.conv = ? AND lower(m.sender) != ? ORDER BY m.seq`,
      conv,
      self,
    );
    const marks = new Map<string, number>([["", mark]]);
    for (const t of all(db, "SELECT root, readSeq FROM thread_reads WHERE conv = ?", conv)) {
      marks.set(String(t["root"]), Number(t["readSeq"]));
    }
    for (const m of incoming) if (!marks.has(String(m["root"]))) marks.set(String(m["root"]), mark);
    for (const [root, seq] of marks) {
      out.push({
        conv,
        root,
        mark: seq,
        unread: incoming.filter((m) => m["root"] === root && Number(m["seq"]) > seq),
      });
    }
  }
  return out;
}

export function exportPeople(path: string, self: string): Omit<MirrorSnapshot, "tasks"> {
  return inDb(path, (db) => {
    const rows: Record<string, MirrorRow[]> = {};
    for (const table of [...REPLACEABLE, ...LATEST, ...UNION]) {
      rows[table.name] = all(db, `SELECT * FROM ${table.name}`).map((r) => without(r, table.drop));
    }
    rows["messages"] = all(db, "SELECT * FROM messages ORDER BY seq");
    rows[PRS.name] = all(db, `SELECT * FROM ${PRS.name}`);
    rows["outbox"] = all(db, `SELECT ${OUTBOX_COLUMNS.join(", ")} FROM outbox ORDER BY id`);
    return {
      v: 1,
      schema: Number(one(db, "PRAGMA user_version")?.["user_version"] ?? 0),
      rows,
      unread: reads(db, self).map((r) => ({
        conv: r.conv,
        root: r.root,
        ids: r.unread.map((m) => String(m["id"])),
      })),
    };
  });
}

export function peopleDigests(snapshot: MirrorSnapshot): MirrorDigests {
  const out: MirrorDigests = {};
  for (const table of REPLACEABLE) {
    for (const row of snapshot.rows[table.name] ?? []) {
      out[`${table.name} ${keyOf(table, row)}`] = digest(stable(row));
    }
  }
  for (const row of snapshot.rows[PRS.name] ?? []) {
    out[`${PRS.name} ${keyOf(PRS, row)}`] = prDigest(row);
  }
  for (const row of snapshot.rows["outbox"] ?? []) out[`outbox ${outboxKey(row)}`] = "1";
  for (const task of snapshot.tasks) out[`task ${task.taskId}`] = taskDigest(task);
  return out;
}

const prDigest = (row: MirrorRow): string => digest(PR_CHOICE.map((c) => row[c] ?? null));

function applyPrThreads(db: DatabaseSync, o: MirrorApply, theirs: MirrorDigests): void {
  const columns = columnsOf(db, PRS.name);
  for (const raw of o.incoming.rows[PRS.name] ?? []) {
    const next = clean(columns, raw);
    const conv = String(next["conv"]);
    const root = String(next["root"]);
    const first = one(db, "SELECT deleted FROM messages WHERE conv = ? AND id = ?", conv, root);
    if (first === undefined || first["deleted"] === 1) continue;
    const mine = one(db, "SELECT * FROM pr_threads WHERE conv = ? AND root = ?", conv, root);
    if (mine === undefined) {
      upsert(db, PRS, next);
      continue;
    }
    const id = `${PRS.name} ${keyOf(PRS, next)}`;
    const newer = Number(next["checkedAt"] ?? 0) > Number(mine["checkedAt"] ?? 0);
    const row = newer ? { ...mine, ...next } : { ...mine };
    const chosen = takesIncoming(prDigest(mine), theirs[id], o.base[id], o.prefer) ? next : mine;
    for (const column of PR_CHOICE) row[column] = chosen[column] ?? null;
    upsert(db, PRS, row);
  }
}

/** The three-way rule for one row: whether the incoming side's state replaces this one. */
function takesIncoming(
  local: string | undefined,
  incoming: string | undefined,
  base: string | undefined,
  prefer: MirrorApply["prefer"],
): boolean {
  if (local === incoming) return false;
  if (local === base) return true;
  if (incoming === base) return false;
  return prefer === "incoming";
}

function applyMessages(db: DatabaseSync, incoming: MirrorRow[]): void {
  const columns = columnsOf(db, "messages");
  for (const raw of incoming) {
    const row = clean(columns, raw, ["seq"]);
    const conv = String(row["conv"]);
    const id = String(row["id"]);
    if (!hasParent(db, "messages", row)) continue;
    if (one(db, "SELECT 1 AS x FROM chat_pruned WHERE conv = ? AND id = ?", conv, id)) continue;
    const have = one(db, "SELECT * FROM messages WHERE conv = ? AND id = ?", conv, id);
    if (have === undefined) {
      db.prepare("UPDATE chat_counter SET seq = seq + 1 WHERE k = 1").run();
      const seq = Number(one(db, "SELECT seq FROM chat_counter WHERE k = 1")?.["seq"]);
      upsert(db, { name: "messages", key: ["conv", "id"] }, { ...row, seq });
      db.prepare("UPDATE conversations SET msgCount = msgCount + 1 WHERE id = ?").run(conv);
      continue;
    }
    if (have["deleted"] === 1) continue;
    if (row["deleted"] === 1) {
      db.prepare(
        "UPDATE messages SET text = '', deleted = 1, editedAt = ? WHERE conv = ? AND id = ?",
      ).run(row["editedAt"] ?? null, conv, id);
    } else if (Number(row["editedAt"] ?? 0) > Number(have["editedAt"] ?? 0)) {
      db.prepare("UPDATE messages SET text = ?, editedAt = ? WHERE conv = ? AND id = ?").run(
        row["text"] ?? "",
        row["editedAt"] ?? null,
        conv,
        id,
      );
    }
  }
}

/** Moves each read mark forward over the messages the other side has read, by message id: the two
 *  databases number what they receive in their own order. */
function applyReads(db: DatabaseSync, snapshot: MirrorSnapshot, self: string): void {
  const there = new Set((snapshot.rows["messages"] ?? []).map((m) => `${m["conv"]} ${m["id"]}`));
  const unreadThere = new Map<string, Set<string>>();
  for (const u of snapshot.unread) unreadThere.set(`${u.conv} ${u.root}`, new Set(u.ids));
  for (const local of reads(db, self)) {
    const theirs = unreadThere.get(`${local.conv} ${local.root}`);
    if (theirs === undefined) continue;
    let mark = local.mark;
    for (const m of local.unread) {
      const id = String(m["id"]);
      if (!there.has(`${local.conv} ${id}`) || theirs.has(id)) break;
      mark = Number(m["seq"]);
    }
    if (mark === local.mark) continue;
    if (local.root === "") {
      db.prepare("UPDATE conversations SET readSeq = ? WHERE id = ?").run(mark, local.conv);
    } else {
      upsert(
        db,
        { name: "thread_reads", key: ["conv", "root"] },
        { conv: local.conv, root: local.root, readSeq: mark },
      );
    }
  }
}

export function applyPeople(path: string, o: MirrorApply): void {
  inDb(path, (db) => {
    const theirs = peopleDigests(o.incoming);
    for (const table of REPLACEABLE) {
      const columns = columnsOf(db, table.name);
      const rows = (o.incoming.rows[table.name] ?? []).map((r) => clean(columns, r, table.drop));
      const incoming = new Map(rows.map((r) => [keyOf(table, r), r]));
      const local = new Map(
        all(db, `SELECT * FROM ${table.name}`).map((r) => [
          keyOf(table, r),
          without(r, table.drop),
        ]),
      );
      for (const key of new Set([...incoming.keys(), ...local.keys()])) {
        const mine = local.get(key);
        const id = `${table.name} ${key}`;
        const take = takesIncoming(mine && digest(stable(mine)), theirs[id], o.base[id], o.prefer);
        if (!take) continue;
        const next = incoming.get(key);
        if (next !== undefined) {
          if (hasParent(db, table.name, next)) upsert(db, table, next);
        } else if (mine !== undefined) {
          db.prepare(`DELETE FROM ${table.name} WHERE ${where(table)}`).run(
            ...keyValues(table, mine),
          );
        }
      }
    }

    const local = new Map(
      all(db, `SELECT id, ${OUTBOX_COLUMNS.join(", ")} FROM outbox`).map((r) => [outboxKey(r), r]),
    );
    const incoming = new Map((o.incoming.rows["outbox"] ?? []).map((r) => [outboxKey(r), r]));
    for (const key of new Set([...incoming.keys(), ...local.keys()])) {
      const id = `outbox ${key}`;
      const mine = local.get(key);
      if (!takesIncoming(mine && "1", theirs[id], o.base[id], o.prefer)) continue;
      const next = incoming.get(key);
      if (next !== undefined) {
        db.prepare("INSERT INTO outbox (toMbox, kind, payload, createdAt) VALUES (?, ?, ?, ?)").run(
          ...OUTBOX_COLUMNS.map((c) => (next[c] ?? null) as SQLInputValue),
        );
      } else {
        db.prepare("DELETE FROM outbox WHERE toMbox = ? AND kind = ? AND payload = ?").run(
          mine?.["toMbox"] as string,
          mine?.["kind"] as string,
          mine?.["payload"] as string,
        );
      }
    }

    applyMessages(db, o.incoming.rows["messages"] ?? []);
    applyPrThreads(db, o, theirs);
    for (const table of [...LATEST, ...UNION]) {
      const columns = columnsOf(db, table.name);
      for (const raw of o.incoming.rows[table.name] ?? []) {
        const row = clean(columns, raw, table.drop);
        if (!hasParent(db, table.name, row)) continue;
        const have = one(
          db,
          `SELECT * FROM ${table.name} WHERE ${where(table)}`,
          ...keyValues(table, row),
        );
        const newer = LATEST.includes(table) && Number(row["at"]) > Number(have?.["at"]);
        if (have === undefined || newer) upsert(db, table, row);
      }
    }
    db.exec(
      `DELETE FROM reactions WHERE (conv, id) IN (SELECT conv, id FROM messages WHERE deleted = 1);
       DELETE FROM pins WHERE (conv, id) IN (SELECT conv, id FROM messages WHERE deleted = 1);`,
    );
    applyReads(db, o.incoming, o.self);
  });
}

/** Empties everything about people from this database, leaving nothing in its free pages. */
export function wipePeople(path: string): void {
  const db = open(path);
  try {
    db.exec("PRAGMA secure_delete = ON");
    for (const table of PEOPLE_TABLES) db.exec(`DELETE FROM ${table}`);
    db.exec("VACUUM");
  } finally {
    db.close();
  }
}

// ---- shared todos (todos.db) ------------------------------------------

/** What makes two copies of a shared todo the same: list, order and clock columns differ. */
function taskDigest(t: MirrorTask): string {
  const point = (p: MirrorRow): unknown =>
    ["id", "parentId", "title", "notes", "priority", "status", "due"].map((c) => p[c] ?? null);
  const share = t.share;
  return digest([
    share &&
      ["conv", "root", "owner", "assignee", "v", "role", "state"].map((c) => share[c] ?? null),
    t.points
      .map(point)
      .map((p) => JSON.stringify(p))
      .sort(),
    t.tags.map((x) => `${x["pointId"]} ${x["tag"]}`).sort(),
    t.pending.map((x) => String(x["opId"])).sort(),
    t.left,
  ]);
}

function tasksOf(db: DatabaseSync): MirrorTask[] {
  const out = new Map<string, MirrorTask>();
  const empty = (taskId: string): MirrorTask => ({
    taskId,
    share: null,
    points: [],
    tags: [],
    pending: [],
    left: false,
  });
  const task = (taskId: string): MirrorTask => {
    const found = out.get(taskId) ?? empty(taskId);
    out.set(taskId, found);
    return found;
  };
  for (const share of all(db, "SELECT * FROM point_shares")) {
    const t = task(String(share["taskId"]));
    t.share = share;
    const pointId = String(share["pointId"]);
    t.points = all(
      db,
      "SELECT * FROM points WHERE id = ? OR parentId = ? ORDER BY parentId IS NOT NULL, createdAt",
      pointId,
      pointId,
    );
    for (const p of t.points) {
      t.tags.push(...all(db, "SELECT * FROM point_tags WHERE pointId = ?", String(p["id"])));
    }
  }
  for (const op of all(db, "SELECT * FROM share_pending ORDER BY at")) {
    task(String(op["taskId"])).pending.push(op);
  }
  for (const row of all(db, "SELECT taskId FROM share_left"))
    task(String(row["taskId"])).left = true;
  return [...out.values()];
}

export const exportTasks = (path: string): MirrorTask[] => inDb(path, tasksOf);

function sharedListId(db: DatabaseSync): string {
  const have = one(db, "SELECT id FROM lists WHERE kind = 'shared'");
  if (have !== undefined) return String(have["id"]);
  const id = `shared-${createHash("sha256").update("jarvis-shared-list").digest("hex").slice(0, 16)}`;
  db.prepare(
    "INSERT INTO lists (id, name, kind, project, archived, position, createdAt) VALUES (?, 'Shared', 'shared', NULL, 0, 0, ?)",
  ).run(id, Date.now());
  return id;
}

/** A higher version wins, then the later snapshot: what a mirror already does with the owner's. */
function newer(a: MirrorTask, b: MirrorTask): boolean | undefined {
  for (const column of ["v", "lastSnapAt"]) {
    const x = Number(a.share?.[column] ?? 0);
    const y = Number(b.share?.[column] ?? 0);
    if (x !== y) return x > y;
  }
  return undefined;
}

function writeTask(db: DatabaseSync, next: MirrorTask, mine: MirrorTask | undefined): void {
  const points = columnsOf(db, "points");
  const table = { name: "points", key: ["id"] };
  const rootId = next.share === null ? undefined : String(next.share["pointId"]);
  const keep = new Set(next.points.map((p) => String(p["id"])));
  for (const p of mine?.points ?? []) {
    if (!keep.has(String(p["id"])))
      db.prepare("DELETE FROM points WHERE id = ?").run(String(p["id"]));
  }
  // The root first: a sub-task points at it.
  const ordered = [...next.points].sort(
    (a, b) => Number(a["id"] !== rootId) - Number(b["id"] !== rootId),
  );
  for (const raw of ordered) {
    const row = clean(points, raw, ["listId", "agentAccount", "ticket", "remindAt"]);
    const have = one(db, "SELECT listId FROM points WHERE id = ?", String(row["id"]));
    upsert(db, table, { ...row, listId: have?.["listId"] ?? sharedListId(db) });
    db.prepare("DELETE FROM point_tags WHERE pointId = ?").run(String(row["id"]));
  }
  const tags = columnsOf(db, "point_tags");
  for (const tag of next.tags) {
    if (keep.has(String(tag["pointId"]))) {
      upsert(db, { name: "point_tags", key: ["pointId", "tag"] }, clean(tags, tag));
    }
  }
  if (next.share !== null && rootId !== undefined && keep.has(rootId)) {
    db.prepare("DELETE FROM point_shares WHERE taskId = ?").run(next.taskId);
    upsert(
      db,
      { name: "point_shares", key: ["pointId"] },
      clean(columnsOf(db, "point_shares"), next.share),
    );
  }
  db.prepare("DELETE FROM share_pending WHERE taskId = ?").run(next.taskId);
  const pending = columnsOf(db, "share_pending");
  for (const op of next.pending) {
    upsert(db, { name: "share_pending", key: ["taskId", "opId"] }, clean(pending, op));
  }
  if (next.left) {
    db.prepare("INSERT OR IGNORE INTO share_left (taskId) VALUES (?)").run(next.taskId);
  }
}

export function applyTasks(path: string, o: MirrorApply): void {
  inDb(path, (db) => {
    const incoming = new Map(o.incoming.tasks.map((t) => [t.taskId, t]));
    const local = new Map(tasksOf(db).map((t) => [t.taskId, t]));
    for (const id of new Set([...incoming.keys(), ...local.keys()])) {
      const mine = local.get(id);
      const theirs = incoming.get(id);
      const a = mine && taskDigest(mine);
      const b = theirs && taskDigest(theirs);
      const base = o.base[`task ${id}`];
      let take = takesIncoming(a, b, base, o.prefer);
      if (mine && theirs && a !== base && b !== base) take = newer(theirs, mine) ?? take;
      if (!take) continue;
      if (theirs !== undefined) writeTask(db, theirs, mine);
      else if (mine?.share) {
        db.prepare("DELETE FROM points WHERE id = ?").run(String(mine.share["pointId"]));
        db.prepare("DELETE FROM share_pending WHERE taskId = ?").run(id);
      }
    }
  });
}

/** Removes every shared todo, and the marks of the ones that were left. */
export function wipeTasks(path: string): void {
  const db = open(path);
  try {
    db.exec("PRAGMA secure_delete = ON");
    db.exec(
      `DELETE FROM points WHERE id IN (SELECT pointId FROM point_shares);
       DELETE FROM point_shares; DELETE FROM share_pending; DELETE FROM share_left;`,
    );
    db.exec("VACUUM");
  } finally {
    db.close();
  }
}
