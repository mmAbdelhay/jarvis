import type { PrKey, PullRequest } from "./types.js";

export type ReviewNotifyKind =
  | "review-comment"
  | "review-queued"
  | "review-requested"
  | "review-ci-failed"
  | "review-approved"
  | "review-conflict"
  | "review-stale"
  | "review-digest";

export type ReviewNotice = { kind: ReviewNotifyKind; pr?: PrKey; count?: number };

/** What the service remembers of each PR between two listings. */
export type PrSignals = {
  role: PullRequest["role"];
  checks?: PullRequest["checks"];
  reviewDecision?: PullRequest["reviewDecision"];
  mergeable?: PullRequest["mergeable"];
};

/** Further notices for one PR inside this window are counted into one digest. */
export const REVIEW_NOTIFY_GROUP_MS = 120_000;

/**
 * The changes between two listings of one PR worth a notice. Only the user's
 * own PRs raise any, and the first sighting (no `prev`) raises none.
 */
export function reviewTransitions(
  prev: PrSignals | undefined,
  next: PrSignals,
): ("review-ci-failed" | "review-approved" | "review-conflict")[] {
  if (prev === undefined || next.role !== "mine") return [];
  const out: ("review-ci-failed" | "review-approved" | "review-conflict")[] = [];
  if (next.checks === "failure" && prev.checks !== "failure") out.push("review-ci-failed");
  if (next.reviewDecision === "APPROVED" && prev.reviewDecision !== "APPROVED") {
    out.push("review-approved");
  }
  if (next.mergeable === "CONFLICTING" && prev.mergeable !== "CONFLICTING") {
    out.push("review-conflict");
  }
  return out;
}

/**
 * `next` with every value GitHub did not give (missing, or a `mergeable` of UNKNOWN while it
 * recomputes) replaced by the last known one, so a recompute never reads as a change.
 */
export function carrySignals(prev: PrSignals | undefined, next: PrSignals): PrSignals {
  if (prev === undefined) return next;
  const checks = next.checks ?? prev.checks;
  const reviewDecision = next.reviewDecision ?? prev.reviewDecision;
  const mergeable =
    next.mergeable === undefined || next.mergeable === "UNKNOWN" ? prev.mergeable : next.mergeable;
  return {
    role: next.role,
    ...(checks !== undefined ? { checks } : {}),
    ...(reviewDecision !== undefined ? { reviewDecision } : {}),
    ...(mergeable !== undefined ? { mergeable } : {}),
  };
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
}

/** Whether `at` falls in the quiet window; `from > to` spans midnight. */
export function inQuietHours(q: { from: string; to: string } | null, at: Date): boolean {
  if (q === null) return false;
  const from = minutesOf(q.from);
  const to = minutesOf(q.to);
  const now = at.getHours() * 60 + at.getMinutes();
  if (from === to) return false;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

export function createReviewNotifyGate(deps: {
  now(): number;
  schedule(fn: () => void, ms: number): () => void;
  quietHours(): { from: string; to: string } | null;
  emit(n: ReviewNotice): void;
}): { push(n: ReviewNotice): void; dispose(): void } {
  const groups = new Map<PrKey, { count: number; cancel: () => void }>();
  let held = 0;
  let cancelQuiet: (() => void) | undefined;
  let disposed = false;

  const quietNow = (): boolean => inQuietHours(deps.quietHours(), new Date(deps.now()));

  /** Milliseconds until the quiet window's end, at least a second. */
  function untilQuietEnd(): number {
    const q = deps.quietHours();
    if (q === null) return 1_000;
    const at = new Date(deps.now());
    const nowMs = ((at.getHours() * 60 + at.getMinutes()) * 60 + at.getSeconds()) * 1_000;
    let diff = minutesOf(q.to) * 60_000 - nowMs;
    if (diff <= 0) diff += 86_400_000;
    return Math.max(1_000, diff);
  }

  function flushHeld(): void {
    cancelQuiet?.();
    cancelQuiet = undefined;
    if (held === 0 || quietNow()) return;
    const count = held;
    held = 0;
    deps.emit({ kind: "review-digest", count });
  }

  function armQuiet(): void {
    if (cancelQuiet !== undefined) return;
    cancelQuiet = deps.schedule(() => {
      cancelQuiet = undefined;
      if (disposed) return;
      if (quietNow()) armQuiet();
      else flushHeld();
    }, untilQuietEnd());
  }

  function push(n: ReviewNotice): void {
    if (disposed) return;
    if (held > 0 && !quietNow()) flushHeld();
    if (quietNow()) {
      held += 1;
      armQuiet();
      return;
    }
    const pr = n.pr;
    if (pr === undefined) {
      deps.emit(n);
      return;
    }
    const open = groups.get(pr);
    if (open !== undefined) {
      open.count += 1;
      return;
    }
    deps.emit(n);
    const entry = {
      count: 0,
      cancel: deps.schedule(() => {
        groups.delete(pr);
        if (disposed || entry.count === 0) return;
        // Quiet hours began while the group was open: its count joins the quiet digest.
        if (quietNow()) {
          held += entry.count;
          armQuiet();
          return;
        }
        deps.emit({ kind: "review-digest", pr, count: entry.count });
      }, REVIEW_NOTIFY_GROUP_MS),
    };
    groups.set(pr, entry);
  }

  function dispose(): void {
    disposed = true;
    cancelQuiet?.();
    cancelQuiet = undefined;
    for (const g of groups.values()) g.cancel();
    groups.clear();
    held = 0;
  }

  return { push, dispose };
}
