// The Todos service: the store's data shaped for the renderer and a paired
// phone. The renderer cannot import core values, so every grouping (Today,
// Upcoming, counts) is computed here and handed over in the snapshot.
import {
  dueMs,
  dueState,
  groupToday,
  parseQuickAdd,
  TodoInputError,
  type Comment,
  type Point,
  type Session,
  type SessionLink,
  type TodayGroups,
  type TodoList,
} from "@jarvis/core";
import type { NewPoint, PointPatch, TodoStore } from "@jarvis/platform";

export type TodoSnapshot = {
  // Archived lists are left out (the rail); their points stay in `points`.
  lists: TodoList[];
  points: Point[];
  today: TodayGroups;
  // Open top-level points due after today, soonest first.
  upcoming: Point[];
  counts: { openToday: number; overdue: number };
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

// Stands in for the leading "#" of a word that names no project, so the
// parser leaves it in the title; swapped back afterwards.
const KEEP_HASH = "\u0000";

export function createTodoService(deps: {
  store: TodoStore;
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
    const today = groupToday(points, at);
    const upcoming = points
      .filter((p) => !p.parentId && p.status !== "done" && dueState(p.due, at) === "upcoming")
      .sort((a, b) => dueMs(a.due ?? "") - dueMs(b.due ?? "") || a.createdAt - b.createdAt);
    return {
      lists: store.lists().filter((l) => !l.archived),
      points,
      today,
      upcoming,
      counts: { openToday: today.today.length, overdue: today.overdue.length },
    };
  }

  function detail(pointId: string): PointDetail | undefined {
    const point = store.point(pointId);
    if (!point) return undefined;
    const live = new Map(deps.sessions().map((s) => [s.id, s]));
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
    const open = store.lists().filter((l) => !l.archived);
    const projectOf = (word: string) =>
      open.find((l) => l.kind === "project" && l.project?.toLowerCase() === word.toLowerCase());
    let parsed = parseQuickAdd(text, now());
    let list = parsed.project !== undefined ? projectOf(parsed.project) : undefined;
    if (parsed.project !== undefined && list === undefined) {
      // An unknown #word stays in the title.
      const word = parsed.project;
      const kept = text.replace(
        new RegExp(`(^|\\s)#${escapeRegExp(word)}(?=\\s|$)`),
        `$1${KEEP_HASH}${word}`,
      );
      parsed = parseQuickAdd(kept, now());
      parsed.title = parsed.title.replace(KEEP_HASH, "#");
    }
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
      }),
    );
  }

  return {
    snapshot,
    detail,
    quickAdd,
    ensureProjectLists: (projects) => mutate(() => store.ensureProjectLists(projects)),
    createList: (name) => mutate(() => store.createList(name)),
    renameList: (id, name) => mutate(() => store.renameList(id, name)),
    deleteList: (id) => mutate(() => store.deleteList(id)),
    addPoint: (input) => mutate(() => store.addPoint(input)),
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

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
