// The laptop's Todos, as the phone sees them over `todos:snapshot` /
// `todos:detail`, plus the mutations the phone offers (quick add, sub-task,
// done/status, comment). The app imports `@jarvis/core` type-only, so every
// value is rebuilt field by field from `unknown` (reviews-store.ts's parse
// discipline): a malformed point is dropped, never thrown on, and any extra
// key on the wire is left behind.
import type { Comment, Point, PointStatus, SessionLink, TodoList } from "@jarvis/core";
import type { RpcClient, RpcResult } from "./rpc-client";

type Raw = Record<string, unknown>;

export type TodayGroupsView = {
  overdue: Point[];
  today: Point[];
  doing: Point[];
  blocked: Point[];
  stale: Point[];
};

export type TodoSnapshotView = {
  lists: TodoList[];
  archivedLists: TodoList[];
  points: Point[];
  today: TodayGroupsView;
  upcoming: Point[];
  counts: { openToday: number; overdue: number };
  tags: { tag: string; count: number }[];
  unavailable?: boolean;
  reason?: string;
};

export type LinkedSessionView = SessionLink & {
  state: string;
  summary?: string;
  project?: string;
};

export type PointDetailView = {
  point: Point;
  children: Point[];
  comments: Comment[];
  sessions: LinkedSessionView[];
};

function record(value: unknown): Raw | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Raw)
    : undefined;
}

function str(value: unknown): value is string {
  return typeof value === "string";
}

function time(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

const STATUSES: readonly string[] = ["todo", "doing", "blocked", "done"];

function parseList(value: unknown): TodoList | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const { id, name, kind, project, archived, order, createdAt } = raw;
  if (!str(id) || !str(name) || (kind !== "project" && kind !== "custom")) return undefined;
  if (typeof archived !== "boolean" || typeof order !== "number" || !time(createdAt)) {
    return undefined;
  }
  return {
    id,
    name,
    kind,
    owner: "me",
    archived,
    order,
    createdAt,
    ...(str(project) ? { project } : {}),
  };
}

function parsePoint(value: unknown): Point | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const { id, listId, parentId, title, notes, priority, status, due, remindAt } = raw;
  if (!str(id) || !str(listId) || !str(title)) return undefined;
  if (priority !== 1 && priority !== 2 && priority !== 3) return undefined;
  if (!str(status) || !STATUSES.includes(status)) return undefined;
  if (!time(raw.createdAt) || !time(raw.updatedAt)) return undefined;
  const tags = Array.isArray(raw.tags) ? raw.tags.filter(str) : [];
  return {
    id,
    listId,
    title,
    priority,
    status: status as PointStatus,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    tags,
    ...(str(parentId) ? { parentId } : {}),
    ...(str(notes) ? { notes } : {}),
    ...(str(due) ? { due } : {}),
    ...(time(remindAt) ? { remindAt } : {}),
    ...(time(raw.doneAt) ? { doneAt: raw.doneAt } : {}),
  };
}

function parseMany<T>(value: unknown, one: (v: unknown) => T | undefined): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (const entry of value) {
    const parsed = one(entry);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

/** `todos:snapshot`'s value; undefined when it is not an object at all. */
export function parseTodoSnapshot(value: unknown): TodoSnapshotView | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const today = record(raw.today) ?? {};
  const counts = record(raw.counts) ?? {};
  const tags: { tag: string; count: number }[] = [];
  if (Array.isArray(raw.tags)) {
    for (const entry of raw.tags) {
      const t = record(entry);
      if (t !== undefined && str(t.tag) && count(t.count))
        tags.push({ tag: t.tag, count: t.count });
    }
  }
  return {
    lists: parseMany(raw.lists, parseList),
    archivedLists: parseMany(raw.archivedLists, parseList),
    points: parseMany(raw.points, parsePoint),
    today: {
      overdue: parseMany(today.overdue, parsePoint),
      today: parseMany(today.today, parsePoint),
      doing: parseMany(today.doing, parsePoint),
      blocked: parseMany(today.blocked, parsePoint),
      stale: parseMany(today.stale, parsePoint),
    },
    upcoming: parseMany(raw.upcoming, parsePoint),
    counts: {
      openToday: count(counts.openToday) ? counts.openToday : 0,
      overdue: count(counts.overdue) ? counts.overdue : 0,
    },
    tags,
    ...(raw.unavailable === true ? { unavailable: true } : {}),
    ...(str(raw.reason) ? { reason: raw.reason } : {}),
  };
}

function parseComment(value: unknown): Comment | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const { id, pointId, author, text, at, editedAt } = raw;
  if (!str(id) || !str(pointId) || !str(author) || !str(text) || !time(at)) return undefined;
  return { id, pointId, author, text, at, ...(time(editedAt) ? { editedAt } : {}) };
}

function parseLinkedSession(value: unknown): LinkedSessionView | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const { pointId, sessionId, agentId, vendor, linkedAt, state, summary, project } = raw;
  if (!str(pointId) || !str(sessionId) || !str(agentId) || !time(linkedAt) || !str(state)) {
    return undefined;
  }
  return {
    pointId,
    sessionId,
    agentId,
    linkedAt,
    state,
    ...(str(vendor) ? { vendor: vendor as SessionLink["vendor"] } : {}),
    ...(str(summary) ? { summary } : {}),
    ...(str(project) ? { project } : {}),
  };
}

/** `todos:detail`'s value; undefined when the point is missing or malformed. */
export function parsePointDetail(value: unknown): PointDetailView | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const point = parsePoint(raw.point);
  if (point === undefined) return undefined;
  return {
    point,
    children: parseMany(raw.children, parsePoint),
    comments: parseMany(raw.comments, parseComment),
    sessions: parseMany(raw.sessions, parseLinkedSession),
  };
}

// ---- store -----------------------------------------------------------------

export type TodosErrorCode =
  | "loadFailed"
  | "notFound"
  | "addFailed"
  | "updateFailed"
  | "commentFailed";
export type TodosError = { code: TodosErrorCode; detail?: string };

export type TodosState = {
  snapshot?: TodoSnapshotView;
  detail?: PointDetailView;
  error?: TodosError;
};

export type TodosStore = {
  state: TodosState;
  load(): Promise<void>;
  openPoint(id: string): Promise<void>;
  closePoint(): void;
  quickAdd(text: string, listId?: string): Promise<boolean>;
  addSubtask(parentId: string, listId: string, title: string): Promise<boolean>;
  setDone(id: string, done: boolean): Promise<boolean>;
  setStatus(id: string, status: PointStatus): Promise<boolean>;
  comment(pointId: string, text: string): Promise<boolean>;
  clearError(): void;
  subscribe(cb: () => void): () => void;
};

export type TodosStoreDeps = {
  client: Pick<RpcClient, "call" | "onPush" | "subscribe" | "unsubscribe">;
};

function rpcError(result: RpcResult, code: TodosErrorCode): TodosError {
  if (!result.ok && result.error.kind === "remote") return { code, detail: result.error.text };
  return { code };
}

/** A mutate call succeeded unless the laptop answered `{ok: false, reason}`. */
function refusal(value: unknown): string | undefined {
  const raw = record(value);
  if (raw === undefined || raw.ok !== false) return undefined;
  return str(raw.reason) ? raw.reason : "refused";
}

const PUSH = "todos:changed";

export function createTodosStore(deps: TodosStoreDeps): TodosStore {
  const state: TodosState = {};
  const listeners = new Set<() => void>();
  let stopPush: (() => void) | undefined;
  let openId: string | undefined;
  let detailSequence = 0;
  let loadSequence = 0;

  function emit(): void {
    for (const listener of [...listeners]) listener();
  }

  async function load(): Promise<void> {
    const sequence = ++loadSequence;
    const result = await deps.client.call("todos:snapshot", []);
    if (sequence !== loadSequence) return;
    const parsed = result.ok ? parseTodoSnapshot(result.value) : undefined;
    if (!result.ok) setLoadError(rpcError(result, "loadFailed"));
    else if (parsed === undefined) setLoadError({ code: "loadFailed" });
    else {
      state.snapshot = parsed;
      if (state.error?.code === "loadFailed" || state.error?.code === "updateFailed") {
        state.error = undefined;
      }
    }
    emit();
  }

  // A background load must not replace an inline mutation error (the user's
  // text is still in its input).
  function setLoadError(error: TodosError): void {
    const current = state.error?.code;
    if (current === undefined || current === "loadFailed" || current === "notFound") {
      state.error = error;
    }
  }

  async function openPoint(id: string): Promise<void> {
    if (openId !== id) {
      state.detail = undefined;
      emit();
    }
    openId = id;
    const sequence = ++detailSequence;
    const result = await deps.client.call("todos:detail", [id]);
    if (sequence !== detailSequence) return;
    const parsed = result.ok ? parsePointDetail(result.value) : undefined;
    const detail = parsed?.point.id === id ? parsed : undefined;
    if (!result.ok) setLoadError(rpcError(result, "loadFailed"));
    else if (detail === undefined) {
      state.detail = undefined;
      state.error = { code: "notFound" };
    } else {
      state.detail = detail;
      if (state.error?.code === "loadFailed" || state.error?.code === "notFound") {
        state.error = undefined;
      }
    }
    emit();
  }

  function closePoint(): void {
    openId = undefined;
    detailSequence++;
    state.detail = undefined;
    if (state.error?.code === "notFound") state.error = undefined;
    emit();
  }

  async function mutate(channel: string, args: unknown[], code: TodosErrorCode): Promise<boolean> {
    if (
      state.error !== undefined &&
      state.error.code !== "loadFailed" &&
      state.error.code !== "notFound"
    ) {
      state.error = undefined;
      emit();
    }
    const result = await deps.client.call(channel, args);
    const refused = result.ok ? refusal(result.value) : undefined;
    if (!result.ok || refused !== undefined) {
      state.error = result.ok ? { code, detail: refused } : rpcError(result, code);
      emit();
      return false;
    }
    state.error = undefined;
    await Promise.all([load(), openId !== undefined ? openPoint(openId) : Promise.resolve()]);
    return true;
  }

  async function quickAdd(text: string, listId?: string): Promise<boolean> {
    const trimmed = text.trim();
    if (trimmed.length === 0) return false;
    const args = listId === undefined ? [trimmed] : [trimmed, listId];
    return mutate("todos:quickAdd", args, "addFailed");
  }

  async function addSubtask(parentId: string, listId: string, title: string): Promise<boolean> {
    const trimmed = title.trim();
    if (trimmed.length === 0) return false;
    return mutate("todos:addPoint", [{ listId, parentId, title: trimmed }], "addFailed");
  }

  async function setStatus(id: string, status: PointStatus): Promise<boolean> {
    return mutate("todos:updatePoint", [id, { status }], "updateFailed");
  }

  async function setDone(id: string, done: boolean): Promise<boolean> {
    return setStatus(id, done ? "done" : "todo");
  }

  async function comment(pointId: string, text: string): Promise<boolean> {
    const trimmed = text.trim();
    if (trimmed.length === 0) return false;
    return mutate("todos:addComment", [pointId, trimmed], "commentFailed");
  }

  function clearError(): void {
    if (state.error === undefined) return;
    state.error = undefined;
    emit();
  }

  function subscribe(cb: () => void): () => void {
    listeners.add(cb);
    if (listeners.size === 1) {
      stopPush = deps.client.onPush(PUSH, () => {
        void load();
        if (openId !== undefined) void openPoint(openId);
      });
      deps.client.subscribe(PUSH);
    }
    return () => {
      listeners.delete(cb);
      if (listeners.size === 0) {
        stopPush?.();
        stopPush = undefined;
        deps.client.unsubscribe(PUSH);
      }
    };
  }

  return {
    state,
    load,
    openPoint,
    closePoint,
    quickAdd,
    addSubtask,
    setDone,
    setStatus,
    comment,
    clearError,
    subscribe,
  };
}
