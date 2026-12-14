// The laptop's Todos, as the phone sees them over `todos:snapshot` /
// `todos:detail`, plus the mutations the phone offers (quick add, sub-task,
// done/status, comment). The app imports `@jarvis/core` type-only, so every
// value is rebuilt field by field from `unknown` (reviews-store.ts's parse
// discipline): a malformed point is dropped, never thrown on, and any extra
// key on the wire is left behind.
import type { Comment, Point, PointStatus, SessionLink, TodoList } from "@jarvis/core";
import type { RpcClient, RpcResult } from "./rpc-client";
import {
  parseShares,
  parseShareTargets,
  parseSources,
  parseThreadLines,
  type ShareInfo,
  type ShareTargets,
  type SourceRef,
  type ThreadLine,
} from "./task-share-model";
import type { NewOp, PendingView, SyncNotice, TodosOffline } from "./todos-offline";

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
  /** The sharing state of every shared point, by point id (empty on an older laptop). */
  shares: Record<string, ShareInfo>;
  /** The chat message a point was made from, by point id. */
  sources: Record<string, SourceRef>;
  /** My own signed-in login, once sharing is wired on the laptop. */
  self?: string;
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
  /** The chat thread of a shared point, oldest first (the point's comments are these). */
  thread?: ThreadLine[];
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
  if (!str(id) || !str(name) || (kind !== "project" && kind !== "custom" && kind !== "shared"))
    return undefined;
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
    shares: parseShares(raw.shares),
    sources: parseSources(raw.sources),
    ...(str(raw.self) && raw.self !== "" ? { self: raw.self } : {}),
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
  const thread = parseThreadLines(raw.thread);
  return {
    point,
    children: parseMany(raw.children, parsePoint),
    comments: parseMany(raw.comments, parseComment),
    sessions: parseMany(raw.sessions, parseLinkedSession),
    ...(thread === undefined ? {} : { thread }),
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
  /** Set only with an offline cache: the connection is not open, so the data
   *  shown is the last the phone saw and changes wait in the queue. */
  offline?: boolean;
  /** Queued changes (points and comments waiting to sync). */
  pending?: PendingView;
  /** The last sync's drops (changes the laptop refused). */
  notice?: SyncNotice;
};

/**
 * What a sharing call came to. Sharing is online-only: with the laptop away nothing is sent
 * (`offline`); a laptop's refusal carries its text ("<channel>: <code>", read by refusalOf).
 */
export type ShareFailure = { ok: false; reason: "offline" | "refused"; text?: string };
export type ShareResult<T = undefined> =
  | ({ ok: true } & (T extends undefined ? object : T))
  | ShareFailure;

export type ShareInput = {
  pointId: string;
  conv: string;
  assignee?: string;
  owner: "me" | "assignee";
  confirmDeep?: boolean;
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
  /** Shares a point into a conversation (online only). */
  share(input: ShareInput): Promise<ShareResult<{ taskId: string; root: string }>>;
  assign(pointId: string, assignee: string | null): Promise<ShareResult>;
  makeOwner(pointId: string, login: string): Promise<ShareResult>;
  unshare(pointId: string): Promise<ShareResult>;
  /** Makes a point from a chat message ("Add to Todos"). */
  fromMessage(
    conv: string,
    messageId: string,
    listId?: string,
  ): Promise<ShareResult<{ point: Point }>>;
  shareTargets(pointId: string): Promise<ShareResult<{ targets: ShareTargets }>>;
  clearError(): void;
  clearNotice(): void;
  subscribe(cb: () => void): () => void;
};

export type TodosStoreDeps = {
  client: Pick<RpcClient, "call" | "onPush" | "subscribe" | "unsubscribe" | "onState" | "state">;
  /** Shared cache + queue (todos-shared.ts); without it the store is online-only. */
  offline?: TodosOffline;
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
  let stopState: (() => void) | undefined;
  let stopCache: (() => void) | undefined;
  const cache = deps.offline;
  // "Offline" is whenever the connection is not `open`; the client's own
  // state() is read live, so there is no stale copy to keep in step.
  const isOpen = (): boolean => deps.client.state() === "open";

  function refreshOffline(): void {
    if (cache === undefined) return;
    state.offline = !isOpen();
    state.pending = cache.pending();
    state.notice = cache.notice();
  }

  // Serve what the phone last saw; true when there was a snapshot to show.
  function serveCachedSnapshot(): boolean {
    const cached = cache?.snapshot();
    refreshOffline();
    if (cached === undefined) return false;
    state.snapshot = cached;
    if (state.error?.code === "loadFailed" || state.error?.code === "updateFailed") {
      state.error = undefined;
    }
    return true;
  }

  function serveCachedDetail(id: string): boolean {
    const cached = cache?.detail(id);
    refreshOffline();
    if (cached === undefined) return false;
    state.detail = cached;
    if (state.error?.code === "loadFailed" || state.error?.code === "notFound") {
      state.error = undefined;
    }
    return true;
  }

  async function syncNow(): Promise<void> {
    if (cache === undefined) return;
    await cache.ready();
    if (!isOpen() || cache.queue().length === 0) return;
    await cache.replay((channel, args) => deps.client.call(channel, args));
    refreshOffline();
    await Promise.all([load(), openId !== undefined ? openPoint(openId) : Promise.resolve()]);
  }

  function emit(): void {
    for (const listener of [...listeners]) listener();
  }

  async function load(): Promise<void> {
    const sequence = ++loadSequence;
    if (cache !== undefined) {
      await cache.ready();
      if (sequence !== loadSequence) return;
      if (!isOpen()) {
        if (!serveCachedSnapshot()) setLoadError({ code: "loadFailed" });
        emit();
        return;
      }
    }
    const result = await deps.client.call("todos:snapshot", []);
    if (sequence !== loadSequence) return;
    const parsed = result.ok ? parseTodoSnapshot(result.value) : undefined;
    if (!result.ok && result.error.kind !== "remote" && serveCachedSnapshot()) {
      // The connection dropped mid-load: the cache is the answer.
    } else if (!result.ok) setLoadError(rpcError(result, "loadFailed"));
    else if (parsed === undefined) setLoadError({ code: "loadFailed" });
    else {
      state.snapshot = parsed;
      cache?.putSnapshot(parsed);
      refreshOffline();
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
    if (cache !== undefined) {
      await cache.ready();
      if (sequence !== detailSequence) return;
      if (!isOpen()) {
        // Never cached: today's error line.
        if (!serveCachedDetail(id)) setLoadError({ code: "loadFailed" });
        emit();
        return;
      }
    }
    const result = await deps.client.call("todos:detail", [id]);
    if (sequence !== detailSequence) return;
    const parsed = result.ok ? parsePointDetail(result.value) : undefined;
    const detail = parsed?.point.id === id ? parsed : undefined;
    if (!result.ok && result.error.kind !== "remote" && serveCachedDetail(id)) {
      // The connection dropped mid-load: the cache is the answer.
    } else if (!result.ok) setLoadError(rpcError(result, "loadFailed"));
    else if (detail === undefined) {
      state.detail = undefined;
      state.error = { code: "notFound" };
    } else {
      state.detail = detail;
      cache?.putDetail(detail);
      refreshOffline();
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

  async function mutate(
    channel: string,
    args: unknown[],
    code: TodosErrorCode,
    queued?: NewOp,
  ): Promise<boolean> {
    if (
      state.error !== undefined &&
      state.error.code !== "loadFailed" &&
      state.error.code !== "notFound"
    ) {
      state.error = undefined;
      emit();
    }
    // Not open: the change waits in the queue, the laptop is not called. A live
    // call that fails is not queued (it may have reached the laptop).
    if (cache !== undefined && queued !== undefined) {
      await cache.ready();
      if (!isOpen()) {
        await cache.enqueue(queued);
        if (queued.kind === "setStatus") {
          cache.applyStatus(queued.id, queued.status);
          const snapshot = cache.snapshot();
          if (snapshot !== undefined) state.snapshot = snapshot;
          const detail = openId === undefined ? undefined : cache.detail(openId);
          if (detail !== undefined) state.detail = detail;
        }
        refreshOffline();
        emit();
        return true;
      }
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
    return mutate("todos:quickAdd", args, "addFailed", {
      kind: "quickAdd",
      text: trimmed,
      ...(listId === undefined ? {} : { listId }),
    });
  }

  async function addSubtask(parentId: string, listId: string, title: string): Promise<boolean> {
    const trimmed = title.trim();
    if (trimmed.length === 0) return false;
    return mutate("todos:addPoint", [{ listId, parentId, title: trimmed }], "addFailed", {
      kind: "addSubtask",
      parentId,
      listId,
      title: trimmed,
    });
  }

  async function setStatus(id: string, status: PointStatus): Promise<boolean> {
    return mutate("todos:updatePoint", [id, { status }], "updateFailed", {
      kind: "setStatus",
      id,
      status,
    });
  }

  async function setDone(id: string, done: boolean): Promise<boolean> {
    return setStatus(id, done ? "done" : "todo");
  }

  async function comment(pointId: string, text: string): Promise<boolean> {
    const trimmed = text.trim();
    if (trimmed.length === 0) return false;
    return mutate("todos:addComment", [pointId, trimmed], "commentFailed", {
      kind: "comment",
      pointId,
      text: trimmed,
    });
  }

  // Sharing calls: online only, never queued. The laptop's own words come back as text.
  async function sharing(
    channel: string,
    input: Record<string, unknown>,
  ): Promise<{ ok: true; value: unknown } | ShareFailure> {
    if (!isOpen()) return { ok: false, reason: "offline" };
    const result = await deps.client.call(channel, [input]);
    if (!result.ok) {
      return result.error.kind === "remote"
        ? { ok: false, reason: "refused", text: result.error.text }
        : { ok: false, reason: "offline" };
    }
    const refused = refusal(result.value);
    if (refused !== undefined) return { ok: false, reason: "refused", text: refused };
    return { ok: true, value: result.value };
  }

  async function reloadAfterSharing(): Promise<void> {
    await Promise.all([load(), openId !== undefined ? openPoint(openId) : Promise.resolve()]);
  }

  async function share(input: ShareInput): Promise<ShareResult<{ taskId: string; root: string }>> {
    const done = await sharing("todos:share", input);
    if (!done.ok) return done;
    const value = record(done.value);
    if (value === undefined || !str(value.taskId) || !str(value.root)) {
      return { ok: false, reason: "refused" };
    }
    await reloadAfterSharing();
    return { ok: true, taskId: value.taskId, root: value.root };
  }

  async function plain(channel: string, input: Record<string, unknown>): Promise<ShareResult> {
    const done = await sharing(channel, input);
    if (!done.ok) return done;
    await reloadAfterSharing();
    return { ok: true };
  }

  const assign = (pointId: string, assignee: string | null) =>
    plain("todos:assign", { pointId, assignee });
  const makeOwner = (pointId: string, login: string) =>
    plain("todos:makeOwner", { pointId, login });
  const unshare = (pointId: string) => plain("todos:unshare", { pointId });

  async function fromMessage(
    conv: string,
    messageId: string,
    listId?: string,
  ): Promise<ShareResult<{ point: Point }>> {
    const done = await sharing("todos:fromMessage", {
      conv,
      messageId,
      ...(listId === undefined ? {} : { listId }),
    });
    if (!done.ok) return done;
    const point = parsePoint(done.value);
    if (point === undefined) return { ok: false, reason: "refused" };
    void load();
    return { ok: true, point };
  }

  async function shareTargets(pointId: string): Promise<ShareResult<{ targets: ShareTargets }>> {
    const done = await sharing("todos:shareTargets", { pointId });
    if (!done.ok) return done;
    const targets = parseShareTargets(done.value);
    return targets === undefined ? { ok: false, reason: "refused" } : { ok: true, targets };
  }

  function clearError(): void {
    if (state.error === undefined) return;
    state.error = undefined;
    emit();
  }

  function clearNotice(): void {
    if (cache === undefined || cache.notice() === undefined) return;
    cache.clearNotice();
    refreshOffline();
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
      if (cache !== undefined) {
        stopState = deps.client.onState((next) => {
          refreshOffline();
          emit();
          if (next === "open") void syncNow();
        });
        stopCache = cache.onChange(() => {
          // Another store's optimistic change: follow the shared cache.
          if (!isOpen()) {
            state.snapshot = cache.snapshot() ?? state.snapshot;
            if (openId !== undefined) state.detail = cache.detail(openId) ?? state.detail;
          }
          refreshOffline();
          emit();
        });
      }
    }
    return () => {
      listeners.delete(cb);
      if (listeners.size === 0) {
        stopPush?.();
        stopPush = undefined;
        deps.client.unsubscribe(PUSH);
        stopState?.();
        stopState = undefined;
        stopCache?.();
        stopCache = undefined;
      }
    };
  }

  if (cache !== undefined) void syncNow();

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
    share,
    assign,
    makeOwner,
    unshare,
    fromMessage,
    shareTargets,
    clearError,
    clearNotice,
    subscribe,
  };
}
