// The Todos service: the store's data shaped for the renderer and a paired
// phone. The renderer cannot import core values, so every grouping (Today,
// Upcoming, counts) is computed here and handed over in the snapshot.
import {
  clampEventTime,
  planSyncBatch,
  type SyncAnswer,
  type SyncEvent,
  type SyncRefusal,
  type SyncRefusalCode,
} from "@jarvis/wire";
import {
  dueMs,
  dueState,
  extractTags,
  groupToday,
  hideMarkerLines,
  normalizeTags,
  parseQuickAdd,
  parseTaskMessage,
  removeSpans,
  TodoInputError,
  type Comment,
  type Point,
  type Session,
  type SessionLink,
  type TaskOp,
  type TodayGroups,
  type TodoList,
} from "@jarvis/core";
import {
  createTodoStore,
  type NewPoint,
  type PointPatch,
  type PointShare,
  type TodoStore,
  type SyncDeviceReport,
} from "@jarvis/platform";
import { randomUUID } from "node:crypto";
import type { OwnerEdit, TasksService } from "./core/collab-tasks.js";

/** Caps on what a caller may send, shared by the todos:* channels and todo sync. */
export const TODO_LIMITS = { id: 128, title: 500, comment: 5_000, quickAdd: 1_000 } as const;

/** The signed-in phone: `name` authors its comments, as on todos:addComment. */
export type SyncDevice = { id: string; name: string };
export type TodoSyncReportEntry = Omit<SyncDeviceReport, "device"> & { deviceId: string };

export type TodoSnapshot = {
  // Open lists (the rail); their points are in `points`.
  lists: TodoList[];
  // Lists whose project left the config: kept, under the rail's "Archived".
  archivedLists: TodoList[];
  points: Point[];
  today: TodayGroups;
  // Open top-level points due after today, soonest first.
  upcoming: Point[];
  counts: { openToday: number; overdue: number };
  // Open points and sub-tasks in open lists per tag: most used first, then by name.
  tags: { tag: string; count: number }[];
  // The sharing state of every shared point, by point id.
  shares: Record<string, ShareInfo>;
  // The chat message a point was made from, by point id.
  sources: Record<string, { conv: string; messageId: string }>;
  // My signed-in GitHub login, once sharing is wired (the renderer has no other way to know it).
  self?: string;
  // Set when todos.db could not be opened: everything above is empty.
  unavailable?: boolean;
  reason?: string;
};

export type ShareInfo = {
  taskId: string;
  role: PointShare["role"];
  owner: string;
  assignee?: string;
  state: PointShare["state"];
  /** Edits of mine the owner has not confirmed yet. */
  pending: number;
  conv: string;
  root: string;
};

/** One reply of a shared point's chat thread (the point's comments are these). */
export type ThreadLine = { id: string; from: string; at: number; text: string; quiet: boolean };

export type LinkedSession = SessionLink & {
  state: Session["state"] | "missing";
  summary?: string;
  project?: string;
};

export type PointDetail = {
  point: Point;
  children: Point[];
  comments: Comment[];
  sessions: LinkedSession[];
  /** The chat thread of a shared point, oldest first. The private `comments` stay private. */
  thread?: ThreadLine[];
};

/** What the chat side gives the Todos service so sharing can work; set from compose once the
 *  chat service exists (the todo store opens first). */
export type TodoSharing = {
  /** Builds the shared-tasks service on the todo store. */
  create(store: TodoStore): TasksService;
  self(): string | undefined;
  conversations(): { id: string; title?: string; members: string[]; unreachable: string[] }[];
  /** The messages of one thread, root first. */
  thread(
    conv: string,
    root: string,
  ): { id: string; from: string; at: number; text: string; quiet?: boolean; deleted?: boolean }[];
  message(conv: string, id: string): { text: string; deleted?: boolean } | undefined;
  /** A reply in a shared point's thread. */
  reply(i: { conv: string; root: string; text: string }): Promise<unknown>;
};

export type ShareTargets = {
  convs: { conv: string; title: string; members: { login: string; reachable: boolean }[] }[];
};

export type TodoService = {
  snapshot(): TodoSnapshot;
  detail(pointId: string): PointDetail | undefined;
  quickAdd(text: string, listId?: string): Point;
  /** Tells listeners only when a list was added, archived or restored. */
  ensureProjectLists(projects: string[]): void;
  createList(name: string): TodoList;
  renameList(id: string, name: string): TodoList;
  deleteList(id: string): void;
  addPoint(input: NewPoint): Point;
  updatePoint(id: string, patch: PointPatch): Point;
  deletePoint(id: string): void;
  /** On a shared point the comment is a reply in its chat thread (`{ ok: true }` once sent). */
  addComment(pointId: string, author: string, text: string): Comment | Promise<{ ok: true }>;
  editComment(id: string, text: string): Comment;
  deleteComment(id: string): void;
  link(l: Omit<SessionLink, "linkedAt">): SessionLink;
  unlink(pointId: string, sessionId: string): void;
  pointsForSession(sessionId: string): Point[];
  /** Wires sharing in (compose, once chat exists). Returns the shared-tasks service, or
   *  undefined when todos are unavailable. */
  attachTasks(sharing: TodoSharing): TasksService | undefined;
  share(i: {
    pointId: string;
    conv: string;
    assignee?: string;
    owner: "me" | "assignee";
    confirmDeep?: boolean;
  }): Promise<{ taskId: string; root: string }>;
  assign(i: { pointId: string; assignee: string | null }): Promise<void>;
  makeOwner(i: { pointId: string; login: string }): Promise<void>;
  unshare(i: { pointId: string }): Promise<void>;
  /** A new point from a chat message (title: its readable text, 200 chars), remembering the source. */
  fromMessage(conv: string, messageId: string, listId?: string): Point;
  /** The conversations a point could be shared in, with who can be reached. */
  shareTargets(pointId: string): ShareTargets;
  /** Applies a phone's event log, each event once. One phone's batches run one at a time. */
  sync(device: SyncDevice, batch: { log: string; events: readonly unknown[] }): Promise<SyncAnswer>;
  /** A removed phone: drops its log positions and temporary ids. */
  forgetSyncDevice(deviceId: string): Promise<void>;
  /** For the laptop's Sync screen. */
  syncReport(): Promise<TodoSyncReportEntry[]>;
  onChanged(cb: () => void): () => void;
  dispose(): void;
};

/**
 * What the app runs on when todos.db cannot be opened (corrupt, locked):
 * reads are empty and say so, writes refuse with a clear error. A feature
 * database must never stop Jarvis from starting.
 */
export function createUnavailableTodoService(reason: string): TodoService {
  const refuse = (): never => {
    throw new TodoInputError(`todos unavailable: ${reason}`);
  };
  const emptyDay: TodayGroups = { overdue: [], today: [], doing: [], blocked: [], stale: [] };
  return {
    snapshot: () => ({
      lists: [],
      archivedLists: [],
      points: [],
      today: emptyDay,
      upcoming: [],
      counts: { openToday: 0, overdue: 0 },
      tags: [],
      shares: {},
      sources: {},
      unavailable: true,
      reason,
    }),
    detail: () => undefined,
    quickAdd: refuse,
    ensureProjectLists: () => undefined,
    createList: refuse,
    renameList: refuse,
    deleteList: refuse,
    addPoint: refuse,
    updatePoint: refuse,
    deletePoint: refuse,
    addComment: refuse,
    editComment: refuse,
    deleteComment: refuse,
    link: refuse,
    unlink: refuse,
    pointsForSession: () => [],
    attachTasks: () => undefined,
    share: refuse,
    assign: refuse,
    makeOwner: refuse,
    unshare: refuse,
    fromMessage: refuse,
    shareTargets: refuse,
    sync: async () => refuse(),
    forgetSyncDevice: async () => undefined,
    syncReport: async () => refuse(),
    onChanged: () => () => undefined,
    dispose: () => undefined,
  };
}

/** Opens the Todos service on `dbPath`; on any failure, the unavailable one. */
export function openTodoService(deps: {
  dbPath: string;
  projects: string[];
  sessions: () => Session[];
  now?: () => Date;
}): TodoService {
  let store: TodoStore | undefined;
  try {
    store = createTodoStore(deps.dbPath);
    const service = createTodoService({
      store,
      sessions: deps.sessions,
      ...(deps.now ? { now: deps.now } : {}),
    });
    service.ensureProjectLists(deps.projects);
    return service;
  } catch (error) {
    console.error(`todos: unavailable, could not open ${deps.dbPath}: ${String(error)}`);
    try {
      store?.close();
    } catch {
      // Already closed or never opened.
    }
    return createUnavailableTodoService(error instanceof Error ? error.message : String(error));
  }
}

// Stands in for the leading "#" of a word that is not the chosen project, so
// the parser leaves it in the title; swapped back afterwards.
const KEEP_HASH = "\u0000";

/** A refusal with the reason a phone is told. */
class SyncRefused extends TodoInputError {
  constructor(
    readonly reason: SyncRefusalCode,
    message: string,
  ) {
    super(message);
  }
}

export function createTodoService(deps: {
  store: TodoStore;
  /** Every session the app knows, live ones first: for an id in both, the first wins. */
  sessions: () => Session[];
  now?: () => Date;
}): TodoService {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const listeners = new Set<() => void>();

  // While a synced event is in its transaction, everything that reaches outside
  // the database waits here: a rollback must leave nothing said or sent.
  type Effect = { run: () => unknown; sends?: true };
  let held: Effect[] | undefined;

  /** Runs `run` now, or after the commit. A `sends` effect resolves false when undelivered. */
  function after(run: () => unknown, sends?: true): unknown {
    if (!held) return run();
    held.push({ run, ...(sends ? { sends } : {}) });
    return undefined;
  }

  function changed(): void {
    after(notify);
  }

  function notify(): void {
    for (const cb of [...listeners]) {
      try {
        cb();
      } catch (error) {
        console.error(`todos: change listener failed: ${String(error)}`);
      }
    }
  }

  // Runs a mutation, then tells listeners once.
  function mutate<T>(fn: () => T): T {
    const result = fn();
    changed();
    return result;
  }

  let sharing: TodoSharing | undefined;
  let tasks: TasksService | undefined;

  const needTasks = (): TasksService => {
    if (tasks === undefined) throw new TodoInputError("shared todos are not available");
    return tasks;
  };

  /** The top-level point a point belongs to (a sub-task's root; a root is itself). */
  function rootOf(p: Point): Point {
    let cur = p;
    for (let i = 0; i < 16 && cur.parentId !== undefined; i++) {
      const up = store.point(cur.parentId);
      if (!up) break;
      cur = up;
    }
    return cur;
  }

  function snapshot(): TodoSnapshot {
    const at = now();
    const points = store.points();
    const all = store.lists();
    // Points of the Shared list are not mine to plan with, unless the task is assigned to me.
    const sharedIds = new Set(all.filter((l) => l.kind === "shared").map((l) => l.id));
    const me = sharing?.self()?.toLowerCase();
    const shareRows = store.shares();
    const byPoint = new Map(shareRows.map((x) => [x.pointId, x]));
    const planned = (p: Point): boolean => {
      if (!sharedIds.has(p.listId)) return true;
      const a = byPoint.get(p.parentId ?? p.id)?.assignee;
      return me !== undefined && a === me;
    };
    const mine = points.filter(planned);
    const today = groupToday(mine, at);
    const upcoming = mine
      .filter((p) => !p.parentId && p.status !== "done" && dueState(p.due, at) === "upcoming")
      .sort((a, b) => dueMs(a.due ?? "") - dueMs(b.due ?? "") || a.createdAt - b.createdAt);
    const openListIds = new Set(all.filter((l) => !l.archived).map((l) => l.id));
    const tagCounts = new Map<string, number>();
    for (const p of points) {
      if (p.status === "done" || !openListIds.has(p.listId)) continue;
      for (const tag of p.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
    const tags = [...tagCounts]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
    const pendingBy = new Map<string, number>();
    for (const o of store.pending()) pendingBy.set(o.taskId, (pendingBy.get(o.taskId) ?? 0) + 1);
    const shares: Record<string, ShareInfo> = {};
    for (const x of shareRows) {
      if (x.state === "left") continue;
      shares[x.pointId] = {
        taskId: x.taskId,
        role: x.role,
        owner: x.owner,
        ...(x.assignee !== undefined ? { assignee: x.assignee } : {}),
        state: x.state,
        pending: pendingBy.get(x.taskId) ?? 0,
        conv: x.conv,
        root: x.root,
      };
    }
    const sources: TodoSnapshot["sources"] = {};
    for (const p of points) {
      const src = store.source(p.id);
      if (src) sources[p.id] = src;
    }
    return {
      lists: all.filter((l) => !l.archived),
      archivedLists: all.filter((l) => l.archived),
      points,
      today,
      upcoming,
      counts: { openToday: today.today.length, overdue: today.overdue.length },
      tags,
      shares,
      sources,
      ...(sharing?.self() === undefined ? {} : { self: sharing.self() }),
    };
  }

  function detail(pointId: string): PointDetail | undefined {
    const point = store.point(pointId);
    if (!point) return undefined;
    const live = new Map<string, Session>();
    for (const s of deps.sessions()) if (!live.has(s.id)) live.set(s.id, s);
    const sessions = store.links(pointId).map((link): LinkedSession => {
      const s = live.get(link.sessionId);
      if (!s) return { ...link, state: "missing" };
      return {
        ...link,
        state: s.state,
        summary: s.summary,
        ...(s.project !== null ? { project: s.project } : {}),
      };
    });
    const share = store.share(pointId);
    const thread =
      share && share.state !== "left" && sharing
        ? sharing
            .thread(share.conv, share.root)
            .filter((m) => m.deleted !== true && m.id !== share.root)
            .map(
              (m): ThreadLine => ({
                id: m.id,
                from: m.from,
                at: m.at,
                // A marker line shows as its readable first line.
                text: parseTaskMessage(m.text) ? (m.text.split("\n")[0] ?? "") : m.text,
                quiet: m.quiet === true,
              }),
            )
        : undefined;
    return {
      point,
      children: store.points(point.listId).filter((p) => p.parentId === pointId),
      // The private comments, made before sharing: never sent anywhere.
      comments: store.comments(pointId),
      sessions,
      ...(thread ? { thread } : {}),
    };
  }

  /** `typedAt`: what "tomorrow" counts from, for text that arrives later than it was typed. */
  function quickAdd(text: string, listId?: string, typedAt = now()): Point {
    // The shared list only gets points through sharing, never a quick add.
    const open = store.lists().filter((l) => !l.archived && l.kind !== "shared");
    // Archived lists are never matched: a #word naming one stays in the title.
    const projectOf = (word: string) =>
      open.find((l) => l.kind === "project" && l.project?.toLowerCase() === word.toLowerCase());
    // The first #word naming a project picks the list and leaves the title.
    let list: TodoList | undefined;
    let rest = text.trim();
    for (const m of rest.matchAll(/\S+/g)) {
      if (!m[0].startsWith("#")) continue;
      // Trailing punctuation is not part of the name: "#jarvis," names jarvis.
      const word = m[0].replace(/[.,;:!?)]+$/, "");
      const found = word.length > 1 ? projectOf(word.slice(1)) : undefined;
      if (!found) continue;
      list = found;
      const start = m.index ?? 0;
      const end = start + m[0].length;
      const trailing = m[0].slice(word.length);
      // Only the #word goes. Punctuation after it stays, closed up to the word
      // before it ("Fix #jarvis, now" -> "Fix, now").
      // At the start there is no word before it, so the punctuation goes too.
      rest = !trailing
        ? removeSpans(rest, [[start, end]])
        : start === 0
          ? rest.slice(end).trim()
          : (rest.slice(0, start).replace(/\s$/, "") + trailing + rest.slice(end)).trim();
      break;
    }
    // Every other #word stays in the title; the parser would take one as its
    // project, so it is hidden behind KEEP_HASH.
    const parsed = parseQuickAdd(rest.replace(/(^|\s)#(?=\S)/g, `$1${KEEP_HASH}`), typedAt);
    parsed.title = parsed.title.split(KEEP_HASH).join("#");
    if (list === undefined && listId !== undefined) list = open.find((l) => l.id === listId);
    list ??= open.find((l) => l.kind === "project") ?? open[0];
    if (!list) throw new TodoInputError("no list to add to");
    const target = list;
    return mutate(() =>
      store.addPoint({
        listId: target.id,
        title: parsed.title,
        ...(parsed.priority !== undefined ? { priority: parsed.priority } : {}),
        ...(parsed.due !== undefined ? { due: parsed.due } : {}),
        ...(parsed.tags !== undefined ? { tags: parsed.tags } : {}),
      }),
    );
  }

  const READ_ONLY = "this shared point is read-only";
  const readOnly = (): SyncRefused => new SyncRefused("not-allowed", READ_ONLY);

  /** The root's share when a point belongs to a shared one. */
  const shareFor = (p: Point): { top: Point; share: PointShare | undefined } => {
    const top = rootOf(p);
    return { top, share: store.share(top.id) };
  };

  /** Refuses (TodoInputError) an edit the owner side would drop: blank, over a cap, invalid. */
  const checkOps = (rootId: string, ops: Omit<TaskOp, "opId">[]): void => {
    const t = needTasks();
    for (const op of ops) {
      const why = t.checkForward(rootId, op);
      if (why !== undefined) throw new TodoInputError(why);
    }
  };

  /** Sends a mirror's edits to the owner one after the other; the point changes when the owner
   *  (or the optimistic write) says so. */
  const forwardAll = (
    rootId: string,
    ops: Omit<TaskOp, "opId">[],
    // Whether the point already reads as asked: forward also says false for that.
    done: () => boolean = () => false,
  ): void => {
    const t = needTasks();
    const send = async (): Promise<boolean> => {
      for (const op of ops) {
        if (!(await t.forward(rootId, op))) {
          if (done()) continue;
          console.error(`todos: an edit of shared point ${rootId} was not sent`);
          return false;
        }
      }
      return true;
    };
    void after(send, true);
  };

  /** An owner of an active share cannot take an edit the mirrors could never receive (over a share
   *  cap): refused before anything is written. */
  const checkOwnerEdit = (top: Point, share: PointShare, edit: OwnerEdit): void => {
    if (share.state !== "active" || Object.keys(edit).length === 0) return;
    const why = tasks?.checkOwnerEdit(top.id, edit);
    if (why !== undefined) throw new TodoInputError(why);
  };

  function mirrorUpdate(p: Point, top: Point, patch: PointPatch): Point {
    const isRoot = p.id === top.id;
    const ops: Omit<TaskOp, "opId">[] = [];
    const local: Record<string, unknown> = {};
    const sub: { status?: Point["status"]; title?: string } = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined && k !== "due" && k !== "notes") continue;
      if (k === "listId") throw new TodoInputError("a shared point cannot move to another list");
      if (isRoot && k === "tags")
        throw new TodoInputError("the owner sets the tags of a shared point");
      if (isRoot && (k === "title" || k === "status" || k === "priority")) {
        ops.push({ set: k, to: v as string | number });
      } else if (isRoot && k === "notes") {
        ops.push({ set: "notes", to: typeof v === "string" && v !== "" ? v : null });
      } else if (isRoot && k === "due") {
        ops.push({ set: "due", to: typeof v === "string" ? v : null });
      } else if (!isRoot && k === "title") sub.title = v as string;
      else if (!isRoot && k === "status") sub.status = v as Point["status"];
      else local[k] = v;
    }
    if (sub.title !== undefined || sub.status !== undefined) {
      ops.push({ subtask: p.id, ...sub });
    }
    checkOps(top.id, ops);
    let out = p;
    if (Object.keys(local).length > 0) {
      out = mutate(() => store.updatePoint(p.id, local as PointPatch));
    }
    if (ops.length > 0) {
      const wanted = sub.status ?? patch.status;
      forwardAll(top.id, ops, () => wanted !== undefined && store.point(p.id)?.status === wanted);
    }
    return out;
  }

  function updatePoint(id: string, patch: PointPatch): Point {
    const p = store.point(id);
    const { top, share } = p ? shareFor(p) : { top: undefined, share: undefined };
    if (!p || !top || !share || share.state === "left")
      return mutate(() => store.updatePoint(id, patch));
    if (share.role === "mirror") {
      if (share.state !== "active") throw readOnly();
      return mirrorUpdate(p, top, patch);
    }
    const edit: OwnerEdit = {};
    if (p.id === top.id) {
      if (typeof patch.title === "string") edit.title = patch.title;
      if (patch.notes !== undefined) edit.notes = patch.notes;
    } else if (typeof patch.title === "string") {
      edit.subtask = { id: p.id, title: patch.title };
    }
    checkOwnerEdit(top, share, edit);
    const out = mutate(() => store.updatePoint(id, patch));
    after(() => tasks?.ownerEdited(top.id));
    return out;
  }

  function addPoint(input: NewPoint): Point {
    // A sub-task's title may carry +tags (the renderer sends the raw line);
    // nothing else in it is read. A point without a parent, such as one a
    // session creates, keeps its title literal.
    if (input.parentId === undefined) return mutate(() => store.addPoint(input));
    const { title, tags } = extractTags(input.title);
    const merged = normalizeTags([...(input.tags ?? []), ...tags]);
    const parent = store.point(input.parentId);
    const { top, share } = parent ? shareFor(parent) : { top: undefined, share: undefined };
    if (!parent || !top || !share || share.state === "left") {
      return mutate(() => store.addPoint({ ...input, title, tags: merged }));
    }
    if (share.state === "active" && parent.id !== top.id) {
      throw new TodoInputError("shared points have one level of sub-tasks");
    }
    if (share.role === "mirror") {
      if (share.state !== "active") throw readOnly();
      if (title.trim() === "") throw new TodoInputError("title is required");
      const id = randomUUID();
      const op = { addSubtask: title, id };
      checkOps(top.id, [op]);
      forwardAll(top.id, [op]);
      // What the owner will have: the point shows up once the edit is applied.
      const at = now().getTime();
      return {
        id,
        listId: parent.listId,
        parentId: parent.id,
        title,
        priority: 2,
        status: "todo",
        createdAt: at,
        updatedAt: at,
        tags: [],
      };
    }
    checkOwnerEdit(top, share, { subtask: { title } });
    const out = mutate(() => store.addPoint({ ...input, title, tags: merged }));
    after(() => tasks?.ownerEdited(top.id));
    return out;
  }

  function deletePoint(id: string): void {
    const p = store.point(id);
    const { top, share } = p ? shareFor(p) : { top: undefined, share: undefined };
    if (!p || !top || !share || share.state === "left") {
      mutate(() => store.deletePoint(id));
      return;
    }
    const topLevel = p.id === top.id;
    if (share.role === "owner") {
      if (share.state === "active" && topLevel) throw new TodoInputError("stop sharing first");
      mutate(() => store.deletePoint(id));
      // The sub-task is gone: the parent is what changed.
      if (!topLevel) tasks?.ownerEdited(top.id);
      return;
    }
    if (topLevel) {
      // Leaving a mirror: remembered as left before the delete.
      mutate(() => needTasks().leave(id));
      return;
    }
    if (share.state !== "active") throw new TodoInputError(READ_ONLY);
    const op = { subtask: id, remove: true as const };
    checkOps(top.id, [op]);
    forwardAll(top.id, [op]);
  }

  function deleteList(id: string): void {
    const owned = store
      .points(id)
      .some((p) => store.share(p.id)?.role === "owner" && store.share(p.id)?.state === "active");
    if (owned) throw new TodoInputError("stop sharing first");
    mutate(() => store.deleteList(id));
  }

  function addComment(pointId: string, author: string, text: string) {
    const share = store.share(pointId);
    if (share && share.state !== "left") {
      if (!sharing) throw new TodoInputError("shared todos are not available");
      if (share.state !== "active") throw readOnly();
      const chat = sharing;
      const reply = () =>
        chat
          .reply({ conv: share.conv, root: share.root, text })
          .then(() => ({ ok: true as const }));
      if (!held) return reply();
      after(
        () =>
          reply().then(
            () => true,
            (error: unknown) => {
              console.error(`todos: a synced comment was not sent: ${String(error)}`);
              return false;
            },
          ),
        true,
      );
      return Promise.resolve({ ok: true as const });
    }
    return mutate(() => store.addComment(pointId, author, text));
  }

  function fromMessage(conv: string, messageId: string, listId?: string): Point {
    const m = sharing?.message(conv, messageId);
    if (!m || m.deleted === true) throw new TodoInputError("no such message");
    // Marker lines are not words: the readable line stays.
    const title = [...hideMarkerLines(m.text).replace(/\s+/g, " ").trim()].slice(0, 200).join("");
    if (title === "") throw new TodoInputError("nothing to add");
    const open = store.lists().filter((l) => !l.archived && l.kind !== "shared");
    const list =
      listId !== undefined
        ? open.find((l) => l.id === listId)
        : (open.find((l) => l.kind === "project") ?? open[0]);
    if (!list) throw new TodoInputError("no list to add to");
    const target = list;
    return mutate(() => {
      const point = store.addPoint({ listId: target.id, title });
      store.setSource(point.id, { conv, messageId });
      return point;
    });
  }

  function shareTargets(pointId: string): ShareTargets {
    const me = sharing?.self()?.toLowerCase();
    if (!store.point(pointId)) throw new TodoInputError("no such point");
    return {
      convs: (sharing?.conversations() ?? []).map((c) => ({
        conv: c.id,
        title:
          c.title ??
          c.members
            .filter((m) => m !== me)
            .map((m) => `@${m}`)
            .join(", "),
        members: c.members
          .filter((m) => m !== me)
          .map((login) => ({ login, reachable: !c.unreachable.includes(login) })),
      })),
    };
  }

  /** A mirror's assignee change goes to the owner as an op; the owner's goes through the service. */
  async function assign(i: { pointId: string; assignee: string | null }): Promise<void> {
    const t = needTasks();
    const s = store.share(i.pointId);
    if (s?.role === "mirror" && s.state === "active") {
      const ok = await t.forward(i.pointId, {
        assign: i.assignee === null ? null : i.assignee.toLowerCase(),
      });
      if (!ok) throw new TodoInputError("could not send the change");
      return;
    }
    await t.assign(i);
    changed();
  }

  /** The same work, with the same limits, as the channel each kind replaces. */
  function runEvent(device: SyncDevice, event: SyncEvent, at: number) {
    const refuse = (reason: SyncRefusalCode): never => {
      throw new SyncRefused(reason, reason);
    };
    const words = (value: string, max: number): string => {
      if (value.length > max) return refuse("too-large");
      return value.trim() === "" ? refuse("malformed") : value;
    };
    const pointId = (value: string): string => {
      const real = value.startsWith("local:") ? store.syncPointId(device.id, value) : value;
      return real !== undefined && store.point(real) ? real : refuse("not-found");
    };
    const made = (opId: string, point: Point) => ({ tempId: `local:${opId}`, pointId: point.id });
    switch (event.kind) {
      case "todo.quickAdd": {
        const point = quickAdd(
          words(event.body.text, TODO_LIMITS.quickAdd),
          event.body.listId,
          new Date(at),
        );
        return { made: made(event.body.opId, point) };
      }
      case "todo.addSubtask": {
        const { opId, parentId, listId, title } = event.body;
        const point = addPoint({
          parentId: pointId(parentId),
          listId: store.lists().some((l) => l.id === listId) ? listId : refuse("not-found"),
          title: words(title, TODO_LIMITS.title),
        });
        return { made: made(opId, point) };
      }
      case "todo.setStatus":
        updatePoint(pointId(event.body.id), { status: event.body.status });
        return {};
      case "todo.comment":
        void addComment(
          pointId(event.body.pointId),
          device.name,
          words(event.body.text, TODO_LIMITS.comment),
        );
        return {};
    }
  }

  async function syncEvent(device: SyncDevice, logId: string, event: SyncEvent): Promise<void> {
    const at = {
      device: device.id,
      logId,
      seq: event.seq,
      at: clampEventTime(event.at, now().getTime()),
    };
    const effects: Effect[] = [];
    let applied: boolean;
    try {
      applied = store.applySyncEvent(at, () => {
        held = effects;
        try {
          const outcome = runEvent(device, event, at.at);
          // Recorded as undelivered until the send succeeds, so a crash in between
          // still tells the phone.
          return effects.some((e) => e.sends)
            ? { ...outcome, refusal: "rejected" satisfies SyncRefusalCode, kind: event.kind }
            : outcome;
        } finally {
          held = undefined;
        }
      });
    } catch (error) {
      // Anything else (a full disk, a bug) must not count the event as handled.
      if (!(error instanceof TodoInputError)) throw error;
      const reason = error instanceof SyncRefused ? error.reason : "rejected";
      store.applySyncEvent(at, () => ({ refusal: reason, kind: event.kind }));
      return;
    }
    if (!applied) return;
    let delivered = true;
    let sent = false;
    for (const effect of effects) {
      try {
        const result = await effect.run();
        if (effect.sends) {
          sent = true;
          delivered &&= result === true;
        }
      } catch (error) {
        console.error(`todos: after a synced event: ${String(error)}`);
        if (effect.sends) delivered = false;
      }
    }
    if (sent && delivered) store.clearSyncRefusal(device.id, logId, event.seq);
  }

  const queues = new Map<string, Promise<unknown>>();
  const removed = new Set<string>();

  /** One phone's work, in the order asked, whether or not the one before failed. */
  function inTurn<T>(deviceId: string, work: () => T | Promise<T>): Promise<T> {
    const next = (queues.get(deviceId) ?? Promise.resolve()).then(work);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    queues.set(deviceId, settled);
    void settled.then(() => {
      if (queues.get(deviceId) === settled) queues.delete(deviceId);
    });
    return next;
  }

  async function syncBatch(
    device: SyncDevice,
    batch: { log: string; events: readonly unknown[] },
  ): Promise<SyncAnswer> {
    const assertPresent = () => {
      if (removed.has(device.id)) throw new TodoInputError("this phone was removed");
    };
    assertPresent();
    const { log } = batch;
    const plan = planSyncBatch(
      { device: device.id, lastSeq: store.syncLastSeq(device.id, log) },
      batch.events,
    );
    if (plan.stop?.reason === "batch-too-large") throw new TodoInputError("batch too large");
    for (const step of plan.steps) {
      assertPresent();
      if (step.type === "apply") await syncEvent(device, log, step.event);
      else {
        store.applySyncEvent(
          { device: device.id, logId: log, seq: step.seq, at: now().getTime() },
          () => ({ refusal: step.reason }),
        );
      }
    }
    store.noteSyncContact(device.id, now().getTime());
    // Read back, so a resend hears again what an answer lost on the way said.
    const seqs = [...plan.repeats, ...plan.steps.map((s) => ("seq" in s ? s.seq : s.event.seq))];
    return {
      lastSeq: store.syncLastSeq(device.id, log),
      refused: store.syncRefusals(device.id, log, seqs) as SyncRefusal[],
      ...(plan.stop?.reason === "gap" ? { missingSeq: plan.stop.missingSeq } : {}),
      ...(plan.stop?.reason === "unsupported-version" ? { unsupported: true as const } : {}),
      ...(plan.stop?.reason === "malformed" ? { malformed: true as const } : {}),
    };
  }

  return {
    sync: (device, batch) => inTurn(device.id, () => syncBatch(device, batch)),
    syncReport: async () =>
      store.syncReport().map(({ device, ...rest }) => ({ deviceId: device, ...rest })),
    forgetSyncDevice(deviceId) {
      // At once, so batches already waiting stop; the rows go after the running one.
      removed.add(deviceId);
      return inTurn(deviceId, () => store.forgetSyncDevice(deviceId));
    },
    snapshot,
    detail,
    quickAdd: (text, listId) => quickAdd(text, listId),
    ensureProjectLists(projects) {
      if (store.ensureProjectLists(projects)) changed();
    },
    createList: (name) => mutate(() => store.createList(name)),
    renameList: (id, name) => mutate(() => store.renameList(id, name)),
    deleteList,
    addPoint,
    updatePoint,
    deletePoint,
    addComment,
    editComment: (id, text) => mutate(() => store.editComment(id, text)),
    deleteComment: (id) => mutate(() => store.deleteComment(id)),
    link: (l) => mutate(() => store.link(l)),
    unlink: (pointId, sessionId) => mutate(() => store.unlink(pointId, sessionId)),
    pointsForSession: (sessionId) => store.pointsForSession(sessionId),
    attachTasks(i) {
      sharing = i;
      tasks?.dispose();
      tasks = i.create(store);
      return tasks;
    },
    share: async (i) => {
      const out = await needTasks().share(i);
      changed();
      return out;
    },
    assign,
    makeOwner: async (i) => {
      await needTasks().makeOwner(i);
      changed();
    },
    unshare: async (i) => {
      await needTasks().unshare(i);
      changed();
    },
    fromMessage,
    shareTargets,
    onChanged(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    dispose() {
      listeners.clear();
      tasks?.dispose();
      store.close();
    },
  };
}
