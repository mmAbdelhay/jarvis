// The Todos service: the store's data shaped for the renderer and a paired
// phone. The renderer cannot import core values, so every grouping (Today,
// Upcoming, counts) is computed here and handed over in the snapshot.
import {
  dueMs,
  dueState,
  extractTags,
  groupToday,
  normalizeTags,
  parseQuickAdd,
  removeSpans,
  TodoInputError,
  type Comment,
  type Point,
  type Session,
  type SessionLink,
  type TodayGroups,
  type TodoList,
} from "@jarvis/core";
import { createTodoStore, type NewPoint, type PointPatch, type TodoStore } from "@jarvis/platform";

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
  // Set when todos.db could not be opened: everything above is empty.
  unavailable?: boolean;
  reason?: string;
};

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
  addComment(pointId: string, author: string, text: string): Comment;
  editComment(id: string, text: string): Comment;
  deleteComment(id: string): void;
  link(l: Omit<SessionLink, "linkedAt">): SessionLink;
  unlink(pointId: string, sessionId: string): void;
  pointsForSession(sessionId: string): Point[];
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

export function createTodoService(deps: {
  store: TodoStore;
  /** Every session the app knows, live ones first: for an id in both, the first wins. */
  sessions: () => Session[];
  now?: () => Date;
}): TodoService {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const listeners = new Set<() => void>();

  function changed(): void {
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

  function snapshot(): TodoSnapshot {
    const at = now();
    const points = store.points();
    const all = store.lists();
    const today = groupToday(points, at);
    const upcoming = points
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
    return {
      lists: all.filter((l) => !l.archived),
      archivedLists: all.filter((l) => l.archived),
      points,
      today,
      upcoming,
      counts: { openToday: today.today.length, overdue: today.overdue.length },
      tags,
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
    return {
      point,
      children: store.points(point.listId).filter((p) => p.parentId === pointId),
      comments: store.comments(pointId),
      sessions,
    };
  }

  function quickAdd(text: string, listId?: string): Point {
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
    const parsed = parseQuickAdd(rest.replace(/(^|\s)#(?=\S)/g, `$1${KEEP_HASH}`), now());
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

  return {
    snapshot,
    detail,
    quickAdd,
    ensureProjectLists(projects) {
      if (store.ensureProjectLists(projects)) changed();
    },
    createList: (name) => mutate(() => store.createList(name)),
    renameList: (id, name) => mutate(() => store.renameList(id, name)),
    deleteList: (id) => mutate(() => store.deleteList(id)),
    addPoint(input) {
      // A sub-task's title may carry +tags (the renderer sends the raw line);
      // nothing else in it is read. A point without a parent, such as one a
      // session creates, keeps its title literal.
      if (input.parentId === undefined) return mutate(() => store.addPoint(input));
      const { title, tags } = extractTags(input.title);
      const merged = normalizeTags([...(input.tags ?? []), ...tags]);
      return mutate(() => store.addPoint({ ...input, title, tags: merged }));
    },
    updatePoint: (id, patch) => mutate(() => store.updatePoint(id, patch)),
    deletePoint: (id) => mutate(() => store.deletePoint(id)),
    addComment: (pointId, author, text) => mutate(() => store.addComment(pointId, author, text)),
    editComment: (id, text) => mutate(() => store.editComment(id, text)),
    deleteComment: (id) => mutate(() => store.deleteComment(id)),
    link: (l) => mutate(() => store.link(l)),
    unlink: (pointId, sessionId) => mutate(() => store.unlink(pointId, sessionId)),
    pointsForSession: (sessionId) => store.pointsForSession(sessionId),
    onChanged(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    dispose() {
      listeners.clear();
      store.close();
    },
  };
}
