import { describe, expect, it } from "vitest";
import {
  clampEventTime,
  MAX_SYNC_BATCH,
  MAX_SYNC_BATCH_BYTES,
  MAX_SYNC_ID_LENGTH,
  MAX_SYNC_TEXT_LENGTH,
  nextEventTime,
  parseSyncAnswer,
  parseSyncBatch,
  parseSyncEvent,
  planSyncBatch,
  SYNC_CLOCK_SKEW_MS,
  SYNC_EVENT_VERSION,
  type SyncEvent,
} from "./index.js";

const envelope = { v: 1, device: "phone-1", seq: 1, at: 1000, counter: 0 };
const quickAdd = (seq: number) => ({
  ...envelope,
  seq,
  kind: "todo.quickAdd",
  body: { opId: `op${seq}`, text: "milk" },
});

describe("parseSyncEvent", () => {
  it.each<[string, Record<string, unknown>]>([
    ["todo.quickAdd", { opId: "o", text: "milk" }],
    ["todo.quickAdd", { opId: "o", text: "milk", listId: "l" }],
    ["todo.addSubtask", { opId: "o", parentId: "local:a", listId: "l", title: "t" }],
    ["todo.setStatus", { opId: "o", id: "p", status: "done" }],
    ["todo.comment", { opId: "o", pointId: "p", text: "hi" }],
  ])("reads %s", (kind, body) => {
    const raw = { ...envelope, kind, body };
    expect(parseSyncEvent(raw)).toEqual({ ok: true, event: raw });
  });

  it("copies only the fields it knows", () => {
    const raw = quickAdd(1);
    const result = parseSyncEvent({ ...raw, admin: true, body: { ...raw.body, extra: 1 } });
    expect(result).toEqual({ ok: true, event: raw });
  });

  it("is at version 1", () => {
    expect(SYNC_EVENT_VERSION).toBe(1);
  });

  it("reports a newer version or unknown kind with its place in the queue", () => {
    const expected = { ok: false, reason: "unsupported-version", device: "phone-1", seq: 1 };
    expect(parseSyncEvent({ ...quickAdd(1), v: 2, body: 9 })).toEqual(expected);
    expect(parseSyncEvent({ ...quickAdd(1), kind: "git.commit" })).toEqual(expected);
  });

  it("rejects bad envelopes and bodies", () => {
    const good = quickAdd(1);
    for (const bad of [
      null,
      "x",
      [],
      { ...good, v: 0 },
      { ...good, v: "1" },
      { ...good, device: "" },
      { ...good, device: "d".repeat(MAX_SYNC_ID_LENGTH + 1) },
      { ...good, seq: 0 },
      { ...good, seq: 1.5 },
      { ...good, at: -1 },
      { ...good, at: Number.NaN },
      { ...good, counter: -1 },
      { ...good, kind: 3 },
      { ...good, body: null },
      { ...good, body: { text: "milk" } },
      { ...good, body: { opId: "o" } },
      { ...good, body: { opId: "o", text: "milk", listId: 2 } },
      { ...good, kind: "todo.setStatus", body: { opId: "o", id: "p", status: "gone" } },
      { ...good, kind: "todo.comment", body: { opId: "o", pointId: "", text: "x" } },
    ]) {
      expect(parseSyncEvent(bad)).toMatchObject({ ok: false, reason: "malformed" });
    }
  });

  it("limits sizes", () => {
    const long = "x".repeat(MAX_SYNC_TEXT_LENGTH + 1);
    const id = "x".repeat(MAX_SYNC_ID_LENGTH + 1);
    for (const body of [
      { opId: "o", text: long },
      { opId: id, text: "a" },
      { opId: "o", text: "a", listId: id },
    ]) {
      expect(parseSyncEvent({ ...quickAdd(1), body })).toEqual({
        ok: false,
        reason: "too-large",
        device: "phone-1",
        seq: 1,
      });
    }
  });

  it("does not throw on a hostile getter", () => {
    const thrower = Object.defineProperty({}, "v", {
      get: () => {
        throw new Error("boom");
      },
    });
    expect(parseSyncEvent(thrower)).toEqual({ ok: false, reason: "malformed" });
  });
});

describe("planSyncBatch", () => {
  const from = (lastSeq: number) => ({ device: "phone-1", lastSeq });
  const event = (seq: number) => quickAdd(seq) as SyncEvent;
  const apply = (seq: number) => ({ type: "apply", event: event(seq) });

  it("applies in seq order whatever order they arrived in", () => {
    expect(planSyncBatch(from(0), [event(2), event(1)])).toEqual({
      steps: [apply(1), apply(2)],
      repeats: [],
    });
  });

  it("ignores repeats, including a number twice in one batch", () => {
    expect(planSyncBatch(from(2), [event(1), event(2), event(3), event(3)])).toEqual({
      steps: [apply(3)],
      repeats: [1, 2, 3],
    });
  });

  it("stops at a gap and asks for the missing number", () => {
    expect(planSyncBatch(from(1), [event(2), event(4), event(5)])).toEqual({
      steps: [apply(2)],
      repeats: [],
      stop: { reason: "gap", missingSeq: 3 },
    });
  });

  it("stops at a newer version without counting it or anything after", () => {
    expect(planSyncBatch(from(0), [event(1), { ...event(2), v: 2 }, event(3)])).toEqual({
      steps: [apply(1)],
      repeats: [],
      stop: { reason: "unsupported-version", seq: 2 },
    });
  });

  it("treats an already applied newer event as a repeat", () => {
    expect(planSyncBatch(from(1), [{ ...event(1), v: 2 }])).toEqual({ steps: [], repeats: [1] });
  });

  it("refuses a bad body and carries on", () => {
    expect(planSyncBatch(from(0), [{ ...event(1), body: {} }, event(2)])).toEqual({
      steps: [{ type: "refuse", seq: 1, reason: "malformed" }, apply(2)],
      repeats: [],
    });
  });

  it("never counts an event it cannot place, or another device's", () => {
    for (const bad of [null, { ...event(2), seq: "2" }, { ...event(2), device: "phone-2" }]) {
      expect(planSyncBatch(from(0), [event(1), bad])).toEqual({
        steps: [apply(1)],
        repeats: [],
        stop: { reason: "malformed" },
      });
    }
    expect(planSyncBatch(from(0), [{ v: 2 }])).toEqual({
      steps: [],
      repeats: [],
      stop: { reason: "unsupported-version" },
    });
  });

  it("takes nothing from a batch over the limit", () => {
    const batch = Array.from({ length: MAX_SYNC_BATCH + 1 }, (_, i) => event(i + 1));
    expect(planSyncBatch(from(0), batch)).toEqual({
      steps: [],
      repeats: [],
      stop: { reason: "batch-too-large" },
    });
  });
});

describe("event time", () => {
  it("follows the clock while it moves forward", () => {
    expect(nextEventTime(undefined, 50)).toEqual({ at: 50, counter: 0 });
    expect(nextEventTime({ at: 50, counter: 3 }, 60.7)).toEqual({ at: 60, counter: 0 });
  });

  it("never goes backwards when the phone clock does", () => {
    const last = { at: 100, counter: 0 };
    expect(nextEventTime(last, 100)).toEqual({ at: 100, counter: 1 });
    expect(nextEventTime(last, 5)).toEqual({ at: 100, counter: 1 });
    expect(nextEventTime(last, Number.NaN)).toEqual({ at: 100, counter: 1 });
  });

  it("reduces a time more than five minutes ahead to the laptop's", () => {
    const now = 1_000_000;
    expect(SYNC_CLOCK_SKEW_MS).toBe(300_000);
    expect(clampEventTime(now + SYNC_CLOCK_SKEW_MS, now)).toBe(now + SYNC_CLOCK_SKEW_MS);
    expect(clampEventTime(now + SYNC_CLOCK_SKEW_MS + 1, now)).toBe(now);
    expect(clampEventTime(5, now)).toBe(5);
  });
});

describe("sync batch and answer", () => {
  it("reads a batch envelope and leaves the events to the planner", () => {
    expect(parseSyncBatch({ log: "l1", events: [{ a: 1 }, 2], device: "x" })).toEqual({
      log: "l1",
      events: [{ a: 1 }, 2],
    });
    for (const bad of [
      null,
      [],
      { events: [] },
      { log: "", events: [] },
      { log: "l".repeat(MAX_SYNC_ID_LENGTH + 1), events: [] },
      { log: "l1", events: {} },
    ]) {
      expect(parseSyncBatch(bad)).toBeUndefined();
    }
    expect(MAX_SYNC_BATCH_BYTES).toBe(512 * 1024);
  });

  it("reads an answer field by field", () => {
    const full = {
      lastSeq: 3,
      refused: [{ seq: 2, reason: "not-found" }],
      missingSeq: 4,
      unsupported: true,
      malformed: true,
    };
    expect(parseSyncAnswer({ ...full, extra: 1 })).toEqual(full);
    expect(parseSyncAnswer({ lastSeq: 0, refused: [] })).toEqual({ lastSeq: 0, refused: [] });
    for (const bad of [
      null,
      { refused: [] },
      { lastSeq: -1, refused: [] },
      { lastSeq: 1 },
      { lastSeq: 1, refused: [{ seq: 0, reason: "rejected" }] },
      { lastSeq: 1, refused: [{ seq: 1, reason: "because" }] },
      { lastSeq: 1, refused: [], missingSeq: "2" },
      { lastSeq: 1, refused: [], unsupported: 1 },
    ]) {
      expect(parseSyncAnswer(bad)).toBeUndefined();
    }
  });
});
