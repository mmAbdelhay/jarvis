// Offline Todos: the last snapshot and opened details, plus a queue of the
// changes made while the laptop was not reachable. Pure model + replay; the
// file lives behind `CacheFile` (todos-cache-file.ts) so tests inject a fake.
// The laptop stays the source of truth: the cache is overwritten by every
// successful load, and the queue is sent in order when the connection opens.
//
// The queue goes over `todos:sync` as an event log the laptop applies once.
// An older laptop gets one call per change instead. A change is only ever sent
// one of the two ways once either may have reached the laptop.
//
// todos-store.ts imports only types from here (this file imports its parsers),
// so there is no value cycle.
import type { PointStatus } from "@jarvis/core";
import { type EventTime, nextEventTime, parseSyncAnswer, type SyncAnswer } from "@jarvis/wire";
import type { RpcResult } from "./rpc-client";
import {
  parsePointDetail,
  parseTodoSnapshot,
  type PointDetailView,
  type TodoSnapshotView,
} from "./todos-store";
import {
  likelyList,
  MAX_REFUSED,
  parseEventTime,
  parseRefused,
  parseSyncLog,
  type RefusedChange,
  type RefusedReason,
  refusedChange,
  SYNC_CHANNEL,
  type SyncLog,
  takeBatch,
} from "./todos-sync-log";

export type CacheFile = {
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
  /** Delete the file (forgetting a machine). */
  remove?(): Promise<void>;
};

type Base = {
  opId: string;
  queuedAt: number;
  /** The event's time (wire's nextEventTime). */
  at?: number;
  counter?: number;
  /** Set, and saved, before the first send through todos:sync. */
  seq?: number;
  /** It may have reached the laptop through todos:sync: never the old way. */
  tried?: true;
  /** It may have reached the laptop the old way: never through todos:sync. */
  old?: true;
  /** A sub-task whose list the phone could not know for certain. */
  guess?: true;
  listsTried?: string[];
};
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
/** `failed`: the laptop was not reached, though there was nothing to send. */
export type ReplayResult = { sent: number; dropped: number; failed?: true };
export type SyncStatus = {
  waiting: number;
  refused: readonly RefusedChange[];
  lastSyncAt?: number;
  /** The laptop must be updated before what waits can be sent safely. */
  stuck?: "laptop-outdated";
};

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
  const time = parseEventTime(raw);
  const base: Base = {
    opId: raw.opId,
    queuedAt: raw.queuedAt,
    ...time,
    ...(typeof raw.seq === "number" && Number.isSafeInteger(raw.seq) && raw.seq >= 1
      ? { seq: raw.seq }
      : {}),
    ...(raw.tried === true ? { tried: true } : {}),
    ...(raw.old === true ? { old: true } : {}),
    ...(raw.guess === true ? { guess: true } : {}),
    ...(Array.isArray(raw.listsTried) ? { listsTried: raw.listsTried.filter(isStr) } : {}),
  };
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

type Call = (channel: string, args: unknown[]) => Promise<RpcResult>;

type Answer = { kind: "answer"; answer: SyncAnswer } | { kind: "no-channel" } | { kind: "failed" };

async function ask(call: Call, log: string, events: unknown[]): Promise<Answer> {
  const result = await call(SYNC_CHANNEL, [{ log, events }]);
  if (!result.ok) {
    const old = result.error.kind === "remote" && result.error.code === "unknown-channel";
    return { kind: old ? "no-channel" : "failed" };
  }
  const answer = parseSyncAnswer(result.value);
  return answer === undefined ? { kind: "failed" } : { kind: "answer", answer };
}

const unnumbered = (op: QueuedOp): QueuedOp => {
  const { seq: _seq, ...rest } = op;
  return rest as QueuedOp;
};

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
  replay(call: Call): Promise<ReplayResult>;
  status(): SyncStatus;
  /** Take a refused change off the list. */
  dismiss(id: string): void;
  /** Forget everything (unpair): memory and file. */
  clear(): Promise<void>;
  /** Drop what is in memory and write no more; the file stays. */
  discard(): Promise<void>;
  onChange(cb: () => void): () => void;
};

export function createTodosOffline(
  file: CacheFile,
  options: {
    now?: () => number;
    newId?: () => string;
    machineId?: string;
    newLogId?: () => string;
    /** This phone's paired device id on that laptop. Without the option the
     *  queue is only ever sent the old way. */
    deviceId?: () => Promise<string | undefined>;
  } = {},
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
  let log: SyncLog | undefined;
  let time: EventTime | undefined;
  let refused: RefusedChange[] = [];
  let lastSyncAt: number | undefined;
  let stuck: SyncStatus["stuck"];
  // Changes made since the app started: a restored file cannot hold these.
  const added = new Set<string>();
  const newLogId =
    options.newLogId ??
    (() => `${now().toString(36)}-${Math.random().toString(36).slice(2)}${newId()}`);
  let notice: SyncNotice | undefined;
  let loaded: Promise<void> | undefined;
  let writing: Promise<unknown> = Promise.resolve();
  // Until the file has been read, memory is not the whole truth: writing or
  // replaying it would lose, or overtake, what is still on disk.
  let readOk = false;
  let cleared = false;
  let unsaved = false;
  let inflight: Promise<ReplayResult> | undefined;
  const listeners = new Set<() => void>();

  function changed(): void {
    for (const cb of [...listeners]) cb();
  }

  /** False when it did not reach the file. */
  function persist(): Promise<boolean> {
    const saved = writing.then(async () => {
      await ready();
      if (!readOk) unsaved = true;
      if (!readOk || cleared) return false;
      await file.write(
        JSON.stringify({
          v: FILE_VERSION,
          machineId: options.machineId,
          snapshot,
          details,
          queue,
          log,
          time,
          refused,
          lastSyncAt,
        }),
      );
      return true;
    });
    const settled = saved.catch(() => false);
    writing = settled;
    return settled;
  }

  /** A queue from before the event log: each change gets its event, in order. */
  function withEvent(op: QueuedOp): QueuedOp {
    if (op.at !== undefined) return op;
    time = nextEventTime(time, op.queuedAt);
    const guess = op.kind === "addSubtask" && isTempId(op.parentId);
    return { ...op, ...time, ...(guess ? { guess: true as const } : {}) };
  }

  async function load(): Promise<void> {
    const text = await file.read();
    readOk = true;
    if (text === undefined || cleared) return;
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
    if (Array.isArray(raw.details)) {
      const stored: PointDetailView[] = [];
      for (const entry of raw.details) {
        const parsed = parsePointDetail(entry);
        if (parsed === undefined) continue;
        if (!details.some((d) => d.point.id === parsed.point.id)) stored.push(parsed);
      }
      details = [...stored, ...details].slice(-MAX_CACHED_DETAILS);
    }
    log ??= parseSyncLog(raw.log);
    const saved = parseEventTime(raw.time);
    if (saved !== undefined && (time === undefined || saved.at > time.at)) time = saved;
    refused = [...parseRefused(raw.refused), ...refused];
    if (typeof raw.lastSyncAt === "number") lastSyncAt ??= raw.lastSyncAt;
    if (Array.isArray(raw.queue)) {
      const stored: QueuedOp[] = [];
      for (const entry of raw.queue) {
        const op = parseOp(entry);
        if (op === undefined) continue;
        if (op.at === undefined) unsaved = true;
        stored.push(withEvent(op));
      }
      // Changes made while the file could not be read came after these.
      queue = [...stored, ...queue];
    }
  }

  function ready(): Promise<void> {
    loaded ??= load().then(
      () => {
        if (cleared) return;
        // What was changed while the file could not be read is saved now.
        if (unsaved) {
          unsaved = false;
          void persist();
        }
        changed();
      },
      () => {
        // Asked again next time: the storage may only be locked for now.
        loaded = undefined;
      },
    );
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

  function refuse(op: QueuedOp, reason: RefusedReason): void {
    refused = [...refused.filter((r) => r.id !== op.opId), refusedChange(op, reason, now())].slice(
      -MAX_REFUSED,
    );
  }

  /** A new log, numbered from 1, for everything still unsent. Changes that may
   *  now arrive twice are listed, never held back or dropped. */
  function rotate(device: string, why: "paired" | "restored" | "lost"): void {
    for (const op of queue) {
      // A status set twice is the same status.
      if (op.kind === "setStatus" || op.old) continue;
      if ((why === "paired" && op.tried) || (why === "restored" && !added.has(op.opId))) {
        refuse(op, "possible-duplicate");
      }
    }
    log = { id: newLogId(), next: 1, acked: 0, device };
    queue = queue.map(unnumbered);
    void persist();
    changed();
  }

  /** One change through its own channel. False: the connection did not answer. */
  async function sendOld(head: QueuedOp, call: Call, tally: ReplayResult): Promise<boolean> {
    if (!head.old) {
      queue = queue.map((q) => (q.opId === head.opId ? { ...q, old: true } : q));
      // Unsaved, a restart could send it again through todos:sync.
      if (!(await persist()) && options.deviceId !== undefined) return false;
    }
    const { channel, args } = opCall(head);
    const result = await call(channel, args);
    let rejected = false;
    if (!result.ok) {
      if (result.error.kind !== "remote") return false; // transport: keep the rest
      rejected = true;
    } else if (refusalOf(result.value)) {
      rejected = true;
    }
    const creates = head.kind === "quickAdd" || head.kind === "addSubtask";
    const temp = tempIdFor(head.opId);
    if (rejected) {
      const doomed = [head, ...(creates ? dependants(new Set([temp]), queue) : [])];
      for (const op of doomed) refuse(op, "rejected");
      tally.dropped += doomed.length;
      remove(new Set(doomed.map((d) => d.opId)));
    } else {
      tally.sent++;
      lastSyncAt = now();
      queue = queue.filter((q) => q.opId !== head.opId);
      if (creates) {
        const real = result.ok ? createdId(result.value) : undefined;
        if (real === undefined) {
          const lost = dependants(new Set([temp]), queue);
          for (const op of lost) refuse(op, "not-found");
          tally.dropped += lost.length;
          remove(new Set(lost.map((d) => d.opId)));
        } else {
          queue = queue.map((q) => retarget(q, temp, real));
        }
      }
    }
    void persist();
    changed();
    return true;
  }

  /** A guessed list the laptop refused: nothing was made, so the sub-task goes
   *  again under the next list. False: the lists could not be read. */
  async function tryNextList(opId: string, reason: RefusedReason, call: Call): Promise<boolean> {
    const result = await call("todos:snapshot", []);
    const lists = result.ok ? parseTodoSnapshot(result.value) : undefined;
    const op = queue.find((q) => q.opId === opId);
    if (lists === undefined || op?.kind !== "addSubtask") return false;
    const used = [...(op.listsTried ?? []), op.listId];
    const next = [...lists.lists, ...lists.archivedLists].find((l) => !used.includes(l.id))?.id;
    if (next === undefined) {
      refuse(op, reason);
      remove(new Set([opId]));
      return true;
    }
    // Sub-tasks under it share its list.
    const below = new Set(dependants(new Set([tempIdFor(opId)]), queue).map((d) => d.opId));
    queue = queue.map((q) => {
      if (q.opId === opId) return { ...op, listId: next, listsTried: used };
      return below.has(q.opId) && q.kind === "addSubtask" ? { ...q, listId: next } : q;
    });
    return true;
  }

  async function send(call: Call, tally: ReplayResult): Promise<void> {
    let device: string | undefined;
    if (options.deviceId !== undefined) {
      // A locked keychain: asked again at the next replay.
      device = await options.deviceId().catch(() => undefined);
      if (device === undefined) {
        tally.failed = true;
        return;
      }
    }
    let oldLaptop = device === undefined;
    /** The laptop's last number for this log, once it has said. */
    let theirs: number | undefined;
    /** A batch of this replay already told the laptop the phone was here. */
    let contacted = false;
    while (!cleared) {
      const head = queue[0];
      if (head === undefined) {
        if (contacted || oldLaptop || device === undefined) return;
        // Nothing to send: an empty batch still counts as a sync on both sides.
        // It goes through this loop, so it cannot run beside a real send, and
        // what is added while it is on its way is sent next.
        const hello = await ask(call, log?.id ?? newLogId(), []);
        if (hello.kind === "failed") tally.failed = true;
        if (hello.kind !== "answer") return;
        lastSyncAt = now();
        contacted = true;
        continue;
      }
      if (head.old || (oldLaptop && !head.tried)) {
        if (!(await sendOld(head, call, tally))) return;
        continue;
      }
      if (oldLaptop || device === undefined) {
        // Holding it, and what follows, keeps both the order and the work.
        stuck = "laptop-outdated";
        return;
      }
      if (log === undefined) log = { id: newLogId(), next: 1, acked: 0, device };
      else if (log.device !== device) {
        rotate(device, "paired");
        theirs = undefined;
        continue;
      }
      if (theirs === undefined) {
        // An empty batch asks where the laptop is before any number is given.
        const probe = await ask(call, log.id, []);
        if (probe.kind === "failed") return;
        if (probe.kind === "no-channel") {
          oldLaptop = true;
          continue;
        }
        theirs = probe.answer.lastSeq;
        const lost = theirs < log.acked || (head.seq !== undefined && theirs < head.seq - 1);
        if (lost) {
          rotate(device, "lost");
          theirs = 0;
        }
        continue;
      }
      // The laptop knows numbers this file never gave out: it is an older copy.
      const behind = theirs >= log.next;
      if (behind && head.seq === undefined) {
        rotate(device, "restored");
        theirs = 0;
        continue;
      }
      const { events, tooLarge } = takeBatch(queue, log, behind);
      if (tooLarge !== undefined) {
        refuse(tooLarge, "too-large");
        tally.dropped++;
        remove(new Set([tooLarge.opId]));
        void persist();
        changed();
        continue;
      }
      // Numbered and saved before the first send, never after.
      const batch = queue.slice(0, events.length);
      const fresh = new Set(batch.filter((q) => q.seq === undefined).map((q) => q.opId));
      const before = log.next;
      queue = queue.map((q, i) => {
        const event = events[i];
        return event === undefined ? q : { ...q, seq: event.seq, tried: true };
      });
      log = { ...log, next: Math.max(before, (events.at(-1)?.seq ?? 0) + 1) };
      const takeBack = (): void => {
        queue = queue.map((q) => {
          if (!fresh.has(q.opId)) return q;
          const { seq: _seq, tried, ...rest } = q;
          // `tried` from an earlier log stands.
          const was = batch.find((b) => b.opId === q.opId)?.tried;
          return { ...rest, ...(was ? { tried } : {}) } as QueuedOp;
        });
        if (log !== undefined) log = { ...log, next: before };
      };
      if (!(await persist())) {
        takeBack();
        return;
      }
      if (cleared) return;
      const reply = await ask(call, log.id, events);
      if (reply.kind === "failed" || cleared) return;
      if (reply.kind === "no-channel") {
        // A definite no: what was numbered just now never reached the laptop.
        takeBack();
        void persist();
        oldLaptop = true;
        continue;
      }
      const { answer } = reply;
      theirs = answer.lastSeq;
      log = { ...log, acked: answer.lastSeq };
      lastSyncAt = now();
      contacted = true;
      const reasons = new Map(answer.refused.map((r) => [r.seq, r.reason]));
      const done = new Set<string>();
      let again: { opId: string; reason: RefusedReason } | undefined;
      let covered = 0;
      for (const [i, event] of events.entries()) {
        const op = queue[i];
        if (op === undefined || event.seq > answer.lastSeq) continue;
        covered++;
        const reason = reasons.get(event.seq);
        if (reason === undefined) {
          done.add(op.opId);
          tally.sent++;
          continue;
        }
        const orphan =
          op.kind === "addSubtask" && refused.some((r) => tempIdFor(r.id) === op.parentId);
        if (op.kind === "addSubtask" && op.guess && !orphan) {
          if (reason === "rejected" || reason === "not-found") {
            again = { opId: op.opId, reason };
            continue;
          }
        }
        refuse(op, reason);
        done.add(op.opId);
        tally.dropped++;
      }
      remove(done);
      let listsRead = true;
      if (again !== undefined) {
        const { opId } = again;
        // Counted by the laptop and not made: unsent again.
        queue = queue.map((q) => {
          if (q.opId !== opId) return q;
          const { seq: _seq, tried: _tried, ...rest } = q;
          return rest as QueuedOp;
        });
        const before = queue.length;
        listsRead = await tryNextList(opId, again.reason, call);
        if (queue.length < before) tally.dropped++;
      }
      void persist();
      changed();
      if (!listsRead) return;
      const { missingSeq } = answer;
      if (missingSeq !== undefined && !queue.some((q) => q.seq === missingSeq)) {
        rotate(device, "lost");
        theirs = 0;
        continue;
      }
      if (answer.unsupported) {
        stuck = "laptop-outdated";
        return;
      }
      if (answer.malformed || covered === 0) return;
    }
  }

  async function run(call: Call): Promise<ReplayResult> {
    await ready();
    const tally: ReplayResult = { sent: 0, dropped: 0 };
    if (!readOk) return { ...tally, failed: true };
    stuck = undefined;
    await send(call, tally);
    if (tally.dropped > 0) notice = { code: "syncDropped", count: tally.dropped };
    void persist();
    await writing;
    changed();
    return tally;
  }

  async function discard(): Promise<void> {
    cleared = true;
    snapshot = undefined;
    details = [];
    queue = [];
    refused = [];
    log = undefined;
    lastSyncAt = undefined;
    notice = undefined;
    await writing;
  }

  return {
    ready,
    flush: async () => {
      await writing;
    },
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
    status: () => ({
      waiting: queue.length,
      refused,
      ...(lastSyncAt === undefined ? {} : { lastSyncAt }),
      ...(stuck === undefined ? {} : { stuck }),
    }),
    dismiss(id) {
      if (!refused.some((r) => r.id === id)) return;
      refused = refused.filter((r) => r.id !== id);
      void persist();
      changed();
    },
    putSnapshot(s) {
      snapshot = s;
      lastSyncAt = now();
      void persist();
    },
    putDetail(d) {
      details = [...details.filter((x) => x.point.id !== d.point.id), d].slice(-MAX_CACHED_DETAILS);
      void persist();
    },
    async enqueue(op) {
      await ready();
      const queuedAt = now();
      time = nextEventTime(time, queuedAt);
      let full = { ...op, opId: newId(), queuedAt, ...time } as QueuedOp;
      if (full.kind === "addSubtask" && isTempId(full.parentId)) {
        const { parentId } = full;
        const parent = queue.find((q) => tempIdFor(q.opId) === parentId);
        const listId =
          parent?.kind === "quickAdd"
            ? likelyList(snapshot, parent.text, parent.listId)
            : parent?.kind === "addSubtask"
              ? parent.listId
              : full.listId;
        full = { ...full, listId, guess: true };
      }
      added.add(full.opId);
      queue = [...queue, full];
      void persist();
      changed();
      await writing;
      return full;
    },
    applyStatus(id, status) {
      if (snapshot !== undefined) snapshot = setStatusInSnapshot(snapshot, id, status);
      details = details.map((d) => setStatusInDetail(d, id, status));
      void persist();
      changed();
    },
    replay(call) {
      inflight ??= run(call).finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
    discard,
    async clear() {
      await discard();
      try {
        if (file.remove !== undefined) await file.remove();
        else await file.write(JSON.stringify({ v: FILE_VERSION, queue: [] }));
      } catch {
        // the vault keeps the wipe marked and finishes it later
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
