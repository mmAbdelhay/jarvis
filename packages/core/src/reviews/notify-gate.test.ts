import { describe, expect, it } from "vitest";
import {
  createReviewNotifyGate,
  carrySignals,
  inQuietHours,
  REVIEW_NOTIFY_GROUP_MS,
  reviewTransitions,
  type PrSignals,
  type ReviewNotice,
} from "./notify-gate.js";

function fakeTimers(start = 0) {
  let current = start;
  let seq = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const run = (): void => {
    for (;;) {
      const due = [...pending.entries()]
        .filter(([, t]) => t.at <= current)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) return;
      pending.delete(due[0]);
      due[1].fn();
    }
  };
  return {
    now: () => current,
    schedule: (fn: () => void, ms: number) => {
      const id = ++seq;
      pending.set(id, { at: current + ms, fn });
      return () => {
        pending.delete(id);
      };
    },
    advance(ms: number) {
      current += ms;
      run();
    },
    setTo(t: number) {
      current = t;
      run();
    },
  };
}

describe("review notify gate", () => {
  it("transitions: only changes on my PRs, never on first sight", () => {
    expect(reviewTransitions(undefined, { role: "mine", checks: "failure" })).toEqual([]);
    expect(
      reviewTransitions(
        { role: "mine", checks: "pending", mergeable: "MERGEABLE" },
        { role: "mine", checks: "failure", mergeable: "CONFLICTING", reviewDecision: "APPROVED" },
      ),
    ).toEqual(["review-ci-failed", "review-approved", "review-conflict"]);
    expect(
      reviewTransitions(
        { role: "review-requested", checks: "pending" },
        { role: "review-requested", checks: "failure" },
      ),
    ).toEqual([]);
  });

  it("quiet hours span midnight", () => {
    expect(inQuietHours({ from: "22:00", to: "08:00" }, new Date(2026, 11, 23, 23, 30))).toBe(true);
    expect(inQuietHours({ from: "22:00", to: "08:00" }, new Date(2026, 11, 23, 9, 0))).toBe(false);
    expect(inQuietHours({ from: "09:00", to: "17:00" }, new Date(2026, 11, 23, 10, 0))).toBe(true);
    expect(inQuietHours(null, new Date(2026, 11, 23, 10, 0))).toBe(false);
  });

  it("groups a burst per PR into one follow-up digest", () => {
    const out: ReviewNotice[] = [];
    const t = fakeTimers();
    const gate = createReviewNotifyGate({
      now: t.now,
      schedule: t.schedule,
      quietHours: () => null,
      emit: (n) => out.push(n),
    });
    gate.push({ kind: "review-comment", pr: "a/b#1" });
    gate.push({ kind: "review-comment", pr: "a/b#1" });
    gate.push({ kind: "review-ci-failed", pr: "a/b#1" });
    t.advance(REVIEW_NOTIFY_GROUP_MS);
    expect(out).toEqual([
      { kind: "review-comment", pr: "a/b#1" },
      { kind: "review-digest", pr: "a/b#1", count: 2 },
    ]);
  });

  it("a lone notice emits once, and a later one after the window emits again", () => {
    const out: ReviewNotice[] = [];
    const t = fakeTimers();
    const gate = createReviewNotifyGate({
      now: t.now,
      schedule: t.schedule,
      quietHours: () => null,
      emit: (n) => out.push(n),
    });
    gate.push({ kind: "review-comment", pr: "a/b#1" });
    t.advance(REVIEW_NOTIFY_GROUP_MS);
    gate.push({ kind: "review-comment", pr: "a/b#1" });
    expect(out).toHaveLength(2);
  });

  it("notices without a PR are never grouped", () => {
    const out: ReviewNotice[] = [];
    const t = fakeTimers();
    const gate = createReviewNotifyGate({
      now: t.now,
      schedule: t.schedule,
      quietHours: () => null,
      emit: (n) => out.push(n),
    });
    gate.push({ kind: "review-queued" });
    gate.push({ kind: "review-queued" });
    expect(out).toHaveLength(2);
  });

  it("quiet hours hold everything for one digest", () => {
    const out: ReviewNotice[] = [];
    const t = fakeTimers(new Date(2026, 11, 23, 23, 0).getTime());
    const gate = createReviewNotifyGate({
      now: t.now,
      schedule: t.schedule,
      quietHours: () => ({ from: "22:00", to: "08:00" }),
      emit: (n) => out.push(n),
    });
    gate.push({ kind: "review-comment", pr: "a/b#1" });
    gate.push({ kind: "review-ci-failed", pr: "a/b#2" });
    gate.push({ kind: "review-stale", pr: "a/b#3" });
    expect(out).toEqual([]);
    t.setTo(new Date(2026, 11, 24, 8, 1).getTime());
    gate.push({ kind: "review-approved", pr: "a/b#4" });
    expect(out).toEqual([
      { kind: "review-digest", count: 3 },
      { kind: "review-approved", pr: "a/b#4" },
    ]);
  });

  it("dispose stops pending timers", () => {
    const out: ReviewNotice[] = [];
    const t = fakeTimers();
    const gate = createReviewNotifyGate({
      now: t.now,
      schedule: t.schedule,
      quietHours: () => null,
      emit: (n) => out.push(n),
    });
    gate.push({ kind: "review-comment", pr: "a/b#1" });
    gate.push({ kind: "review-comment", pr: "a/b#1" });
    gate.dispose();
    t.advance(REVIEW_NOTIFY_GROUP_MS);
    expect(out).toHaveLength(1);
  });

  it("UNKNOWN and missing values carry the last known one, so a recompute never re-fires", () => {
    const conflicting: PrSignals = {
      role: "mine",
      mergeable: "CONFLICTING",
      checks: "failure",
      reviewDecision: "APPROVED",
    };
    const unknown: PrSignals = { role: "mine", mergeable: "UNKNOWN" };
    const carried = carrySignals(conflicting, unknown);
    expect(carried).toEqual(conflicting);
    expect(reviewTransitions(conflicting, carried)).toEqual([]);
    expect(reviewTransitions(carried, carrySignals(carried, { ...conflicting }))).toEqual([]);
    // A known value replaces it.
    expect(carrySignals(conflicting, { role: "mine", mergeable: "MERGEABLE" }).mergeable).toBe(
      "MERGEABLE",
    );
  });

  it("a group that closes during quiet hours folds into the quiet digest", () => {
    const out: ReviewNotice[] = [];
    const t = fakeTimers(new Date(2026, 11, 23, 21, 59).getTime());
    const gate = createReviewNotifyGate({
      now: t.now,
      schedule: t.schedule,
      quietHours: () => ({ from: "22:00", to: "08:00" }),
      emit: (n) => out.push(n),
    });
    gate.push({ kind: "review-comment", pr: "a/b#1" });
    gate.push({ kind: "review-comment", pr: "a/b#1" });
    t.advance(REVIEW_NOTIFY_GROUP_MS);
    expect(out).toEqual([{ kind: "review-comment", pr: "a/b#1" }]);
    t.setTo(new Date(2026, 11, 24, 8, 1).getTime());
    expect(out).toEqual([
      { kind: "review-comment", pr: "a/b#1" },
      { kind: "review-digest", count: 1 },
    ]);
  });
});
