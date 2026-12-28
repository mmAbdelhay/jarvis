// The queue as the laptop's event log (todos:sync): the log's own numbers, one
// event per queued change, and what the laptop refused. Pure; todos-offline.ts
// decides when to send.
import {
  type EventTime,
  MAX_SYNC_BATCH,
  MAX_SYNC_BATCH_BYTES,
  SYNC_EVENT_VERSION,
  type SyncEvent,
  type SyncEventContent,
  type SyncRefusalCode,
} from "@jarvis/wire";
import type { QueuedOp } from "./todos-offline";
import type { TodoSnapshotView } from "./todos-store";

export const SYNC_CHANNEL = "todos:sync";
export const MAX_REFUSED = 100;

/** `next` is the first number never given out; `acked` the laptop's last word.
 *  `device` is the pairing the numbers were given under. */
export type SyncLog = { id: string; next: number; acked: number; device: string };

/** `possible-duplicate` is the phone's own: the change was sent again and the
 *  first try may have reached the laptop. */
export type RefusedReason = SyncRefusalCode | "possible-duplicate";

export type RefusedChange = {
  id: string;
  kind: QueuedOp["kind"];
  /** The words that were typed; for a status change, the new status. */
  text: string;
  reason: RefusedReason;
  at: number;
};

const REASONS: readonly string[] = [
  "malformed",
  "too-large",
  "not-found",
  "not-allowed",
  "rejected",
  "possible-duplicate",
];
const KINDS: readonly string[] = ["quickAdd", "addSubtask", "setStatus", "comment"];

const isCount = (v: unknown, min: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min;
const record = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;

export function parseSyncLog(value: unknown): SyncLog | undefined {
  const raw = record(value);
  if (raw === undefined) return undefined;
  const { id, next, acked, device } = raw;
  if (typeof id !== "string" || id === "" || typeof device !== "string") return undefined;
  return isCount(next, 1) && isCount(acked, 0) ? { id, next, acked, device } : undefined;
}

export function parseEventTime(value: unknown): EventTime | undefined {
  const raw = record(value);
  return raw !== undefined && isCount(raw.at, 0) && isCount(raw.counter, 0)
    ? { at: raw.at, counter: raw.counter }
    : undefined;
}

export function parseRefused(value: unknown): RefusedChange[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const raw = record(entry);
    if (raw === undefined) return [];
    const { id, kind, text, reason, at } = raw;
    if (typeof id !== "string" || typeof text !== "string" || typeof at !== "number") return [];
    if (!KINDS.includes(kind as string) || !REASONS.includes(reason as string)) return [];
    return [{ id, kind, text, reason, at } as RefusedChange];
  });
}

export function refusedChange(op: QueuedOp, reason: RefusedReason, at: number): RefusedChange {
  const text = op.kind === "addSubtask" ? op.title : op.kind === "setStatus" ? op.status : op.text;
  return { id: op.opId, kind: op.kind, text, reason, at };
}

function content(op: QueuedOp): SyncEventContent {
  const { opId } = op;
  switch (op.kind) {
    case "quickAdd":
      return {
        kind: "todo.quickAdd",
        body: { opId, text: op.text, ...(op.listId ? { listId: op.listId } : {}) },
      };
    case "addSubtask":
      return {
        kind: "todo.addSubtask",
        // An empty id is malformed; an unknown one is merely refused, and retried.
        body: { opId, parentId: op.parentId, listId: op.listId || "unknown", title: op.title },
      };
    case "setStatus":
      return { kind: "todo.setStatus", body: { opId, id: op.id, status: op.status } };
    case "comment":
      return { kind: "todo.comment", body: { opId, pointId: op.pointId, text: op.text } };
  }
}

const bytes = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/** The head of the queue as one batch, within both limits. Events already
 *  numbered keep their number. `numberedOnly` holds back the rest. `tooLarge`
 *  is a head that could never be sent. */
export function takeBatch(
  queue: readonly QueuedOp[],
  log: SyncLog,
  numberedOnly: boolean,
): { events: SyncEvent[]; tooLarge?: QueuedOp } {
  const events: SyncEvent[] = [];
  let size = bytes({ log: log.id, events: [] });
  let next = log.next;
  for (const op of queue) {
    if (events.length === MAX_SYNC_BATCH || op.old) break;
    if (numberedOnly && op.seq === undefined) break;
    const event: SyncEvent = {
      v: SYNC_EVENT_VERSION,
      device: log.device,
      seq: op.seq ?? next++,
      at: op.at ?? 0,
      counter: op.counter ?? 0,
      ...content(op),
    };
    size += bytes(event) + 1;
    if (size > MAX_SYNC_BATCH_BYTES) {
      return events.length === 0 ? { events, tooLarge: op } : { events };
    }
    events.push(event);
    // Its list is a guess: nothing may be numbered after it until the laptop agrees.
    if (op.kind === "addSubtask" && op.guess) break;
  }
  return { events };
}

/** The list the laptop will most likely give a quick add: its own rule
 *  (todo-service.ts), over what the phone last saw. */
export function likelyList(
  snapshot: TodoSnapshotView | undefined,
  text: string,
  listId: string | undefined,
): string {
  const open = (snapshot?.lists ?? []).filter((l) => !l.archived && l.kind !== "shared");
  for (const word of text.split(/\s+/)) {
    if (!word.startsWith("#")) continue;
    const name = word
      .slice(1)
      .replace(/[.,;:!?)]+$/, "")
      .toLowerCase();
    const hit = open.find((l) => l.kind === "project" && l.project?.toLowerCase() === name);
    if (hit !== undefined) return hit.id;
  }
  if (listId !== undefined && (open.length === 0 || open.some((l) => l.id === listId))) {
    return listId;
  }
  return (open.find((l) => l.kind === "project") ?? open[0])?.id ?? "";
}
