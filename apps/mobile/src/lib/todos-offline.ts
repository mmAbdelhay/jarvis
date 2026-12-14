// Offline Todos: the last snapshot and opened details, plus a queue of the
// changes made while the laptop was not reachable. Pure model + replay; the
// file lives behind `CacheFile` (todos-cache-file.ts) so tests inject a fake.
// The laptop stays the source of truth: the cache is overwritten by every
// successful load, and the queue is sent in order when the connection opens.
//
// todos-store.ts imports only types from here (this file imports its parsers),
// so there is no value cycle.
import type { PointStatus } from "@jarvis/core";
import type { RpcResult } from "./rpc-client";
import {
  parsePointDetail,
  parseTodoSnapshot,
  type PointDetailView,
  type TodoSnapshotView,
} from "./todos-store";

export type CacheFile = {
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
  /** Delete the file (forgetting a machine). */
  remove?(): Promise<void>;
};

type Base = { opId: string; queuedAt: number };
export type QueuedOp =
  | (Base & { kind: "quickAdd"; text: string; listId?: string })
  | (Base & { kind: "addSubtask"; parentId: string; listId: string; title: string })
  | (Base & { kind: "setStatus"; id: string; status: PointStatus })
  | (Base & { kind: "comment"; pointId: string; text: string });

export type NewOp = QueuedOp extends infer O
  ? O extends QueuedOp
    ? Omit<O, "opId" | "queuedAt">
    : never
  : never;

export type PendingPoint = {
  id: string;
  title: string;
  status: PointStatus;
  parentId?: string;
  listId?: string;
  queuedAt: number;
};
export type PendingComment = { opId: string; pointId: string; text: string; queuedAt: number };
export type PendingView = { points: PendingPoint[]; comments: PendingComment[] };

export type SyncNotice = { code: "syncDropped"; count: number };
export type ReplayResult = { sent: number; dropped: number };

export const MAX_CACHED_DETAILS = 50;
const FILE_VERSION = 1;
const STATUSES: readonly string[] = ["todo", "doing", "blocked", "done"];

export const tempIdFor = (opId: string): string => `local:${opId}`;
export const isTempId = (id: string): boolean => id.startsWith("local:");

type Raw = Record<string, unknown>;
function record(value: unknown): Raw | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Raw)
    : undefined;
}
const isStr = (v: unknown): v is string => typeof v === "string";

function parseOp(value: unknown): QueuedOp | undefined {
  const raw = record(value);
  if (raw === undefined || !isStr(raw.opId) || typeof raw.queuedAt !== "number") return undefined;
  const base = { opId: raw.opId, queuedAt: raw.queuedAt };
  switch (raw.kind) {
    case "quickAdd":
      if (!isStr(raw.text)) return undefined;
      return {
        ...base,
        kind: "quickAdd",
        text: raw.text,
        ...(isStr(raw.listId) ? { listId: raw.listId } : {}),
      };
    case "addSubtask":
      if (!isStr(raw.parentId) || !isStr(raw.listId) || !isStr(raw.title)) return undefined;
      return {
        ...base,
        kind: "addSubtask",
        parentId: raw.parentId,
        listId: raw.listId,
        title: raw.title,
      };
    case "setStatus":
      if (!isStr(raw.id) || !isStr(raw.status) || !STATUSES.includes(raw.status)) return undefined;
      return { ...base, kind: "setStatus", id: raw.id, status: raw.status as PointStatus };
    case "comment":
      if (!isStr(raw.pointId) || !isStr(raw.text)) return undefined;
      return { ...base, kind: "comment", pointId: raw.pointId, text: raw.text };
    default:
      return undefined;
  }
}

/** The wire call for an op (ids already remapped to real ones). */
export function opCall(op: QueuedOp): { channel: string; args: unknown[] } {
  switch (op.kind) {
    case "quickAdd":
      return {
        channel: "todos:quickAdd",
        args: op.listId === undefined ? [op.text] : [op.text, op.listId],
      };
    case "addSubtask":
      return {
        channel: "todos:addPoint",
        args: [{ listId: op.listId, parentId: op.parentId, title: op.title }],
      };
    case "setStatus":
      return { channel: "todos:updatePoint", args: [op.id, { status: op.status }] };
    case "comment":
      return { channel: "todos:addComment", args: [op.pointId, op.text] };
  }
}

function targetOf(op: QueuedOp): string | undefined {
  switch (op.kind) {
    case "setStatus":
      return op.id;
    case "comment":
      return op.pointId;
    case "addSubtask":
      return op.parentId;
    default:
      return undefined;
  }
}

function retarget(op: QueuedOp, from: string, to: string): QueuedOp {
  if (op.kind === "setStatus" && op.id === from) return { ...op, id: to };
  if (op.kind === "comment" && op.pointId === from) return { ...op, pointId: to };
  if (op.kind === "addSubtask" && op.parentId === from) return { ...op, parentId: to };
  return op;
}

function mapPoints<T extends { id: string; status: PointStatus }>(
  list: T[],
  id: string,
  status: PointStatus,
): T[] {
  return list.map((p) => (p.id === id ? { ...p, status } : p));
}

/** A status change shows on the point everywhere it is listed. */
export function setStatusInSnapshot(
  s: TodoSnapshotView,
  id: string,
  status: PointStatus,
): TodoSnapshotView {
  return {
    ...s,
    points: mapPoints(s.points, id, status),
    upcoming: mapPoints(s.upcoming, id, status),
    today: {
      overdue: mapPoints(s.today.overdue, id, status),
      today: mapPoints(s.today.today, id, status),
      doing: mapPoints(s.today.doing, id, status),
      blocked: mapPoints(s.today.blocked, id, status),
      stale: mapPoints(s.today.stale, id, status),
    },
  };
}

export function setStatusInDetail(
  d: PointDetailView,
  id: string,
  status: PointStatus,
): PointDetailView {
  return {
    ...d,
    point: d.point.id === id ? { ...d.point, status } : d.point,
    children: mapPoints(d.children, id, status),
  };
}

/** What the queue adds on screen: waiting points (with their own status
 *  changes folded in) and waiting comments. */
export function pendingView(queue: readonly QueuedOp[]): PendingView {
  const points: PendingPoint[] = [];
  const comments: PendingComment[] = [];
  for (const op of queue) {
    if (op.kind === "quickAdd") {
      points.push({
        id: tempIdFor(op.opId),
        title: op.text,
        status: "todo",
        queuedAt: op.queuedAt,
        ...(op.listId !== undefined ? { listId: op.listId } : {}),
      });
    } else if (op.kind === "addSubtask") {
      points.push({
        id: tempIdFor(op.opId),
        title: op.title,
        status: "todo",
        parentId: op.parentId,
        listId: op.listId,
        queuedAt: op.queuedAt,
      });
    } else if (op.kind === "comment") {
      comments.push({ opId: op.opId, pointId: op.pointId, text: op.text, queuedAt: op.queuedAt });
    }
  }
  for (const op of queue) {
    if (op.kind !== "setStatus") continue;
    const hit = points.find((p) => p.id === op.id);
    if (hit !== undefined) hit.status = op.status;
  }
  return { points, comments };
}

function refusalOf(value: unknown): boolean {
  const raw = record(value);
  return raw !== undefined && raw.ok === false;
}

/** The created point's id from `todos:quickAdd` / `todos:addPoint`. */
function createdId(value: unknown): string | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  if (isStr(raw.id) && raw.id.length > 0) return raw.id;
  const nested = record(raw.point);
  return nested !== undefined && isStr(nested.id) && nested.id.length > 0 ? nested.id : undefined;
}

export type TodosOffline = {
  ready(): Promise<void>;
  flush(): Promise<void>;
  snapshot(): TodoSnapshotView | undefined;
  detail(id: string): PointDetailView | undefined;
  queue(): readonly QueuedOp[];
  pending(): PendingView;
  notice(): SyncNotice | undefined;
  clearNotice(): void;
  putSnapshot(s: TodoSnapshotView): void;
  putDetail(d: PointDetailView): void;
  enqueue(op: NewOp): Promise<QueuedOp>;
  /** Optimistic status change on the snapshot and every cached detail. */
  applyStatus(id: string, status: PointStatus): void;
  replay(call: (channel: string, args: unknown[]) => Promise<RpcResult>): Promise<ReplayResult>;
  /** Forget everything (unpair): memory and file. */
  clear(): Promise<void>;
  onChange(cb: () => void): () => void;
};

export function createTodosOffline(
  file: CacheFile,
  options: { now?: () => number; newId?: () => string; machineId?: string } = {},
): TodosOffline {
  const now = options.now ?? Date.now;
  let counter = 0;
  const newId =
    options.newId ??
    (() =>
      `${now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`);
  let snapshot: TodoSnapshotView | undefined;
  let details: PointDetailView[] = []; // oldest first
  let queue: QueuedOp[] = [];
  let notice: SyncNotice | undefined;
  let loaded: Promise<void> | undefined;
  let writing: Promise<void> = Promise.resolve();
  let inflight: Promise<ReplayResult> | undefined;
  const listeners = new Set<() => void>();

  function changed(): void {
    for (const cb of [...listeners]) cb();
  }

  function persist(): void {
    const text = JSON.stringify({
      v: FILE_VERSION,
      machineId: options.machineId,
      snapshot,
      details,
      queue,
    });
    writing = writing.then(() => file.write(text)).catch(() => undefined);
  }

  function ready(): Promise<void> {
    loaded ??= (async () => {
      let text: string | undefined;
      try {
        text = await file.read();
      } catch {
        return;
      }
      if (text === undefined) return;
      let raw: Raw | undefined;
      try {
        raw = record(JSON.parse(text));
      } catch {
        return;
      }
      if (raw === undefined || raw.v !== FILE_VERSION) return;
      // Defence in depth: a file stamped for another machine is never ours.
      if (options.machineId !== undefined && raw.machineId !== options.machineId) return;
      // A write made before the read finished wins over the file.
      if (snapshot === undefined && raw.snapshot !== undefined) {
        snapshot = parseTodoSnapshot(raw.snapshot);
      }
      if (Array.isArray(raw.details) && details.length === 0) {
        for (const entry of raw.details) {
          const parsed = parsePointDetail(entry);
          if (parsed !== undefined) details.push(parsed);
        }
        details = details.slice(-MAX_CACHED_DETAILS);
      }
      if (Array.isArray(raw.queue) && queue.length === 0) {
        for (const entry of raw.queue) {
          const op = parseOp(entry);
          if (op !== undefined) queue.push(op);
        }
      }
    })();
    return loaded;
  }

  function dependants(dropIds: Set<string>, from: QueuedOp[]): QueuedOp[] {
    // Ops that (transitively) target a temp id in `dropIds`.
    const dropped: QueuedOp[] = [];
    let grew = true;
    const gone = new Set<string>();
    while (grew) {
      grew = false;
      for (const op of from) {
        if (gone.has(op.opId)) continue;
        const target = targetOf(op);
        if (target !== undefined && dropIds.has(target)) {
          gone.add(op.opId);
          dropped.push(op);
          if (op.kind === "addSubtask") dropIds.add(tempIdFor(op.opId));
          grew = true;
        }
      }
    }
    return dropped;
  }

  function remove(ids: Set<string>): void {
    queue = queue.filter((op) => !ids.has(op.opId));
  }

  async function run(
    call: (channel: string, args: unknown[]) => Promise<RpcResult>,
  ): Promise<ReplayResult> {
    await ready();
    let sent = 0;
    let dropped = 0;
    for (;;) {
      const op = queue[0];
      if (op === undefined) break;
      const { channel, args } = opCall(op);
      const result = await call(channel, args);
      let refused = false;
      if (!result.ok) {
        if (result.error.kind !== "remote") break; // transport: keep the rest
        refused = true;
      } else if (refusalOf(result.value)) {
        refused = true;
      }
      const creates = op.kind === "quickAdd" || op.kind === "addSubtask";
      const temp = tempIdFor(op.opId);
      if (refused) {
        const doomed = new Set<string>([op.opId]);
        if (creates) for (const d of dependants(new Set([temp]), queue)) doomed.add(d.opId);
        dropped += doomed.size;
        remove(doomed);
        persist();
        changed();
        continue;
      }
      sent++;
      queue = queue.filter((q) => q.opId !== op.opId);
      if (creates) {
        const real = result.ok ? createdId(result.value) : undefined;
        if (real === undefined) {
          const lost = dependants(new Set([temp]), queue);
          dropped += lost.length;
          remove(new Set(lost.map((d) => d.opId)));
        } else {
          queue = queue.map((q) => retarget(q, temp, real));
        }
      }
      persist();
      changed();
    }
    if (dropped > 0) notice = { code: "syncDropped", count: dropped };
    await writing;
    changed();
    return { sent, dropped };
  }

  return {
    ready,
    flush: () => writing,
    snapshot: () => snapshot,
    detail: (id) => details.find((d) => d.point.id === id),
    queue: () => queue,
    pending: () => pendingView(queue),
    notice: () => notice,
    clearNotice() {
      if (notice === undefined) return;
      notice = undefined;
      changed();
    },
    putSnapshot(s) {
      snapshot = s;
      persist();
    },
    putDetail(d) {
      details = [...details.filter((x) => x.point.id !== d.point.id), d].slice(-MAX_CACHED_DETAILS);
      persist();
    },
    async enqueue(op) {
      await ready();
      const full = { ...op, opId: newId(), queuedAt: now() } as QueuedOp;
      queue = [...queue, full];
      persist();
      changed();
      await writing;
      return full;
    },
    applyStatus(id, status) {
      if (snapshot !== undefined) snapshot = setStatusInSnapshot(snapshot, id, status);
      details = details.map((d) => setStatusInDetail(d, id, status));
      persist();
      changed();
    },
    replay(call) {
      inflight ??= run(call).finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
    async clear() {
      await ready();
      snapshot = undefined;
      details = [];
      queue = [];
      notice = undefined;
      persist();
      await writing;
      try {
        await file.remove?.();
      } catch {
        // the emptied file is already written
      }
      changed();
    },
    onChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}
