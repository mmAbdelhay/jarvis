// What a phone did while it was away, as an ordered log the laptop applies
// exactly once. `seq` alone decides order; `at` and `counter` only say when.
// Todos are the only kinds so far.

export const SYNC_EVENT_VERSION = 1;
export const MAX_SYNC_BATCH = 500;
/** The batch as UTF-8 JSON; half a text frame, so it always fits one message. */
export const MAX_SYNC_BATCH_BYTES = 512 * 1024;
export const MAX_SYNC_ID_LENGTH = 128;
// A transport bound, set above the todo rules' own limits so that only the
// laptop's rules decide what a todo may hold.
export const MAX_SYNC_TEXT_LENGTH = 20_000;
export const SYNC_CLOCK_SKEW_MS = 5 * 60_000;

// Mirrors core's PointStatus: this package may not import it.
const STATUSES = ["todo", "doing", "blocked", "done"] as const;
export type SyncTodoStatus = (typeof STATUSES)[number];

/** One per queued todo op on the phone. `opId` stays stable across resends and
 *  names the temporary id (`local:<opId>`) later events may point at. */
export type SyncEventContent =
  | { kind: "todo.quickAdd"; body: { opId: string; text: string; listId?: string } }
  | {
      kind: "todo.addSubtask";
      body: { opId: string; parentId: string; listId: string; title: string };
    }
  | { kind: "todo.setStatus"; body: { opId: string; id: string; status: SyncTodoStatus } }
  | { kind: "todo.comment"; body: { opId: string; pointId: string; text: string } };

export type EventTime = { at: number; counter: number };
export type SyncEvent = EventTime & {
  v: typeof SYNC_EVENT_VERSION;
  device: string;
  seq: number;
} & SyncEventContent;

export type SyncEventProblem = "malformed" | "too-large" | "unsupported-version";
export type ParsedSyncEvent =
  | { ok: true; event: SyncEvent }
  /** `device` and `seq` are present when the event can still be placed in the queue. */
  | { ok: false; reason: SyncEventProblem; device?: string; seq?: number };

type Raw = Record<string, unknown>;
function record(value: unknown): Raw | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Raw)
    : undefined;
}

const isCount = (value: unknown, min: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min;

type Field<T> = { value: T } | { problem: "malformed" | "too-large" };

function text(value: unknown, max: number, min = 0): Field<string> {
  if (typeof value !== "string" || value.length < min) return { problem: "malformed" };
  return value.length > max ? { problem: "too-large" } : { value };
}
const id = (value: unknown): Field<string> => text(value, MAX_SYNC_ID_LENGTH, 1);
const words = (value: unknown): Field<string> => text(value, MAX_SYNC_TEXT_LENGTH);

class BadField {
  constructor(readonly problem: "malformed" | "too-large") {}
}
function need<T>(field: Field<T>): T {
  if ("problem" in field) throw new BadField(field.problem);
  return field.value;
}

/** undefined: a kind this version does not know. */
function parseContent(kind: string, body: Raw): SyncEventContent | undefined {
  switch (kind) {
    case "todo.quickAdd":
      return {
        kind,
        body: {
          opId: need(id(body.opId)),
          text: need(words(body.text)),
          ...(body.listId === undefined ? {} : { listId: need(id(body.listId)) }),
        },
      };
    case "todo.addSubtask":
      return {
        kind,
        body: {
          opId: need(id(body.opId)),
          parentId: need(id(body.parentId)),
          listId: need(id(body.listId)),
          title: need(words(body.title)),
        },
      };
    case "todo.setStatus": {
      const status = STATUSES.find((s) => s === body.status);
      if (status === undefined) throw new BadField("malformed");
      return { kind, body: { opId: need(id(body.opId)), id: need(id(body.id)), status } };
    }
    case "todo.comment":
      return {
        kind,
        body: {
          opId: need(id(body.opId)),
          pointId: need(id(body.pointId)),
          text: need(words(body.text)),
        },
      };
    default:
      return undefined;
  }
}

// `v`, `device` and `seq` are read first and must keep their meaning in every
// future version, or an older laptop could not say where it stopped.
function parseRaw(value: unknown): ParsedSyncEvent {
  const raw = record(value);
  if (raw === undefined) return { ok: false, reason: "malformed" };
  const { v, device: rawDevice, seq, at, counter, kind } = raw;
  const device = id(rawDevice);
  const place = {
    ...("value" in device ? { device: device.value } : {}),
    ...(isCount(seq, 1) ? { seq } : {}),
  };
  const fail = (reason: SyncEventProblem): ParsedSyncEvent => ({ ok: false, reason, ...place });
  if (!isCount(v, 1)) return fail("malformed");
  if (v !== SYNC_EVENT_VERSION) return fail("unsupported-version");
  if (!("value" in device) || !isCount(seq, 1) || !isCount(at, 0) || !isCount(counter, 0)) {
    return fail("malformed");
  }
  const body = record(raw.body);
  if (typeof kind !== "string" || body === undefined) return fail("malformed");
  try {
    const content = parseContent(kind, body);
    // Refusing would discard the phone's work; stopping keeps it for an update.
    if (content === undefined) return fail("unsupported-version");
    return {
      ok: true,
      event: { v: SYNC_EVENT_VERSION, device: device.value, seq, at, counter, ...content },
    };
  } catch (error) {
    return fail(error instanceof BadField ? error.problem : "malformed");
  }
}

export function parseSyncEvent(value: unknown): ParsedSyncEvent {
  try {
    return parseRaw(value);
  } catch {
    return { ok: false, reason: "malformed" };
  }
}

/** Why the laptop counted an event as handled without doing it. */
const REFUSALS = ["malformed", "too-large", "not-found", "not-allowed", "rejected"] as const;
export type SyncRefusalCode = (typeof REFUSALS)[number];
export type SyncRefusal = { seq: number; reason: SyncRefusalCode };

export type SyncStop =
  | { reason: "gap"; missingSeq: number }
  | { reason: "unsupported-version"; seq?: number }
  | { reason: "malformed" }
  | { reason: "batch-too-large" };

export type SyncStep =
  | { type: "apply"; event: SyncEvent }
  | { type: "refuse"; seq: number; reason: "malformed" | "too-large" };

/** `steps` are in seq order; each one moves the last applied number on by one. */
export type SyncPlan = { steps: SyncStep[]; repeats: number[]; stop?: SyncStop };

export type SyncAnswer = {
  lastSeq: number;
  refused: SyncRefusal[];
  /** Set when a gap stopped the batch. */
  missingSeq?: number;
  /** Set when a newer format stopped the batch; `lastSeq` is the event before it. */
  unsupported?: true;
  /** Set when an event could not be placed in this phone's queue at all. */
  malformed?: true;
};

/** What a phone sends. `log` names its event log, so a phone that lost it can start at 1. */
export type SyncBatch = { log: string; events: SyncEvent[] };

/** The envelope only: `planSyncBatch` judges each event. */
export function parseSyncBatch(value: unknown): { log: string; events: unknown[] } | undefined {
  const raw = record(value);
  if (raw === undefined || !Array.isArray(raw.events)) return undefined;
  const log = id(raw.log);
  return "value" in log ? { log: log.value, events: raw.events } : undefined;
}

export function parseSyncAnswer(value: unknown): SyncAnswer | undefined {
  const raw = record(value);
  if (raw === undefined || !isCount(raw.lastSeq, 0) || !Array.isArray(raw.refused)) {
    return undefined;
  }
  const refused: SyncRefusal[] = [];
  for (const item of raw.refused) {
    const entry = record(item);
    const reason = REFUSALS.find((r) => r === entry?.reason);
    if (entry === undefined || !isCount(entry.seq, 1) || reason === undefined) return undefined;
    refused.push({ seq: entry.seq, reason });
  }
  const { lastSeq, missingSeq, unsupported, malformed } = raw;
  if (missingSeq !== undefined && !isCount(missingSeq, 1)) return undefined;
  if (unsupported !== undefined && unsupported !== true) return undefined;
  if (malformed !== undefined && malformed !== true) return undefined;
  return {
    lastSeq,
    refused,
    ...(missingSeq === undefined ? {} : { missingSeq }),
    ...(unsupported ? { unsupported } : {}),
    ...(malformed ? { malformed } : {}),
  };
}

/** `from.device` is the signed-in phone, not anything the batch claims. */
export function planSyncBatch(
  from: { device: string; lastSeq: number },
  batch: readonly unknown[],
): SyncPlan {
  const steps: SyncStep[] = [];
  const repeats: number[] = [];
  if (batch.length > MAX_SYNC_BATCH) {
    return { steps, repeats, stop: { reason: "batch-too-large" } };
  }

  const placed: { seq: number; parsed: ParsedSyncEvent }[] = [];
  let stray: SyncStop | undefined;
  for (const value of batch) {
    const parsed = parseSyncEvent(value);
    const { device, seq } = parsed.ok ? parsed.event : parsed;
    if (device === from.device && seq !== undefined) {
      placed.push({ seq, parsed });
    } else if (!parsed.ok && parsed.reason === "unsupported-version") {
      stray = { reason: "unsupported-version" };
    } else {
      stray ??= { reason: "malformed" };
    }
  }
  placed.sort((a, b) => a.seq - b.seq);

  let next = from.lastSeq + 1;
  for (const { seq, parsed } of placed) {
    if (seq < next) {
      repeats.push(seq);
      continue;
    }
    if (seq > next) return { steps, repeats, stop: { reason: "gap", missingSeq: next } };
    if (parsed.ok) {
      steps.push({ type: "apply", event: parsed.event });
    } else if (parsed.reason === "unsupported-version") {
      return { steps, repeats, stop: { reason: "unsupported-version", seq } };
    } else {
      steps.push({ type: "refuse", seq, reason: parsed.reason });
    }
    next++;
  }
  return stray === undefined ? { steps, repeats } : { steps, repeats, stop: stray };
}

/** The stamp for a new event. A phone clock set back repeats the last time and
 *  counts up instead. */
export function nextEventTime(previous: EventTime | undefined, now: number): EventTime {
  const clock = Number.isFinite(now) ? Math.max(0, Math.floor(now)) : 0;
  if (previous === undefined || clock > previous.at) return { at: clock, counter: 0 };
  return { at: previous.at, counter: previous.counter + 1 };
}

/** A time too far ahead of the laptop's clock is replaced by it. */
export function clampEventTime(at: number, laptopNow: number): number {
  return at - laptopNow > SYNC_CLOCK_SKEW_MS ? laptopNow : at;
}
