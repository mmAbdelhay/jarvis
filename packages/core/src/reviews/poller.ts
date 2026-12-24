import { triggerDecision } from "./trigger.js";
import { GhAuthError, GhRateLimitError, prKey, reviewCommentKey } from "./types.js";
import type {
  PullRequest,
  ReviewCommentWrite,
  ReviewsConfig,
  ReviewsGh,
  ReviewsGhStatus,
  ReviewsStore,
} from "./types.js";

export type ReviewEvent =
  | { kind: "status"; status: ReviewsGhStatus }
  | { kind: "comments"; prKey: string; added: number; held: number }
  | { kind: "review-requested"; pr: PullRequest }
  /** `truncated`: repos with more PRs in a role than one listing page holds. */
  | {
      kind: "prs";
      prs: PullRequest[];
      truncated?: string[];
      /** Repos this tick did not freshly list (rate-limited, or waiting out a retry time):
       *  their PRs are carried over from memory, so nothing may be pruned or dropped for them. */
      unlisted?: string[];
    }
  | { kind: "repo-error"; repo: string; message: string }
  /** GitHub's rate limit holds polling back until `until` (epoch ms). */
  | { kind: "rate-limited"; until: number };

type Options = {
  gh: ReviewsGh;
  store: ReviewsStore;
  config: () => ReviewsConfig;
  repos: () => string[];
  schedule: (fn: () => void, ms: number) => () => void;
  now: () => number;
  onEvent: (event: ReviewEvent) => void;
  /** A GitHub rate-limit gate shared with the PR review threads: either side blocking it holds
   *  the other back until it lifts. */
  gate?: RateGate;
};

/** The gh sign-in is re-checked at most this often while the last check was ok. */
export const REVIEW_STATUS_TTL_MS = 600_000;
/** A manual "Check now" within this long of the last tick's start does not tick again. */
export const REVIEW_POLL_MIN_MS = 15_000;
export type PollOutcome = { ran: true } | { ran: false; retryAt: number };

export type RateGate = { blockedUntil(): number; block(until: number): void };

/** A stored cursor whose time is not a finite number is treated as absent. */
function usable<T extends { since: number }>(cursor: T | undefined): T | undefined {
  return cursor !== undefined && Number.isFinite(cursor.since) ? cursor : undefined;
}

export function createReviewPoller({
  gh,
  store,
  config,
  repos,
  schedule,
  now,
  onEvent,
  gate,
}: Options) {
  const retryAt = new Map<string, number>();
  const lastPrs = new Map<string, PullRequest[]>();
  let inFlight: Promise<void> | undefined;
  let running = false;
  let cancel: (() => void) | undefined;
  const lastTruncated = new Set<string>();
  let lowQuota = false;
  let lastTickStart: number | undefined;
  // The login from the last ok status, and when it was read.
  let cachedLogin: string | undefined;
  let statusCheckedAt = 0;
  let authFailed = false;

  async function tick() {
    const cfg = config();
    if (!cfg.enabled) return;
    if (gate !== undefined && now() < gate.blockedUntil()) {
      onEvent({ kind: "rate-limited", until: gate.blockedUntil() });
      return;
    }
    let status: ReviewsGhStatus;
    if (
      cachedLogin !== undefined &&
      !authFailed &&
      now() - statusCheckedAt < REVIEW_STATUS_TTL_MS
    ) {
      // Only an ok status is ever cached, so reuse it quietly: no status event.
      status = { kind: "ok", login: cachedLogin };
    } else {
      try {
        status = await gh.status();
      } catch {
        status = { kind: "unreachable", reason: "api" };
      }
      authFailed = false;
      statusCheckedAt = now();
      cachedLogin = status.kind === "ok" ? status.login : undefined;
      onEvent({ kind: "status", status });
    }
    if (status.kind !== "ok") return;
    lowQuota = false;
    const seenRepos = new Set<string>();
    const prs: PullRequest[] = [];
    const truncated: string[] = [];
    const unlisted: string[] = [];
    let limitedUntil = 0;
    for (const repo of repos()) {
      const normalized = repo.toLowerCase();
      if (seenRepos.has(normalized)) continue;
      seenRepos.add(normalized);
      if (
        Object.entries(cfg.repos).some(
          ([name, enabled]) => name.toLowerCase() === normalized && !enabled,
        )
      )
        continue;
      if (now() < (retryAt.get(normalized) ?? 0)) {
        unlisted.push(repo);
        prs.push(...(lastPrs.get(normalized) ?? []));
        if (lastTruncated.has(normalized)) truncated.push(repo);
        continue;
      }
      try {
        const firstRun = await store.isFirstRun(normalized);
        // Reserved repo key: PrKey is a string; no store interface extension needed.
        const repoKey = `repo:${normalized}`;
        const repoCursor = usable(await store.cursor(repoKey));
        let repoSince = repoCursor?.since ?? 0;
        const {
          prs: listed,
          truncated: cut,
          remainingRatio: listRatio,
        } = await gh.listPrs(repo, status.login);
        // The GraphQL quota is the listing's budget: low means poll half as often.
        if (listRatio !== undefined && listRatio < 0.1) lowQuota = true;
        lastPrs.set(normalized, listed);
        if (cut) {
          lastTruncated.add(normalized);
          truncated.push(repo);
        } else lastTruncated.delete(normalized);
        prs.push(...listed);
        let complete = true;
        for (const pr of listed) {
          const key = prKey(pr.repo, pr.number);
          if (pr.role === "review-requested" && !(await store.wasNotified(key))) {
            await store.markNotified(key);
            onEvent({ kind: "review-requested", pr });
          }
          const mine = pr.role === "mine";
          const cursor = usable(await store.cursor(key));
          const previousSince = cursor?.since ?? repoCursor?.since;
          const result = await gh.listComments(pr, {
            ...cursor,
            ...(previousSince === undefined ? {} : { since: previousSince - 5 * 60 * 1000 }),
          });
          if (result.kind === "rate-limited") {
            retryAt.set(normalized, result.retryAt);
            gate?.block(result.retryAt);
            limitedUntil = Math.max(limitedUntil, result.retryAt);
            complete = false;
            break;
          }
          if (result.kind === "unchanged") {
            if (!cursor) await store.setCursor(key, { since: previousSince ?? 0 });
            repoSince = Math.max(repoSince, previousSince ?? 0);
            continue;
          }
          if (result.remainingRatio !== undefined && result.remainingRatio < 0.1) {
            lowQuota = true;
            gate?.block(now() + 5 * 60_000);
          }
          const existing = new Set(
            (await store.thread(key)).map((entry) =>
              reviewCommentKey(key, entry.comment.kind, entry.comment.id),
            ),
          );
          let added = 0;
          let held = 0;
          let since = previousSince ?? 0;
          // Every comment of the PR goes to the store in one call (one file write).
          const writes: ReviewCommentWrite[] = [];
          for (const comment of result.comments) {
            const timed = Number.isFinite(comment.createdAt);
            if (timed) since = Math.max(since, comment.createdAt);
            const id = reviewCommentKey(key, comment.kind, comment.id);
            // The store refreshes edited text while preserving the stored state.
            // PRs you were asked to review keep their discussion as history only (R5).
            const own = comment.author.toLowerCase() === status.login.toLowerCase();
            if (!mine) {
              writes.push({ comment, state: own ? "own" : "history" });
            } else if (
              existing.has(id) ||
              !timed ||
              previousSince === undefined ||
              comment.createdAt <= previousSince
            ) {
              writes.push({ comment, state: "history" });
            } else if (own) {
              writes.push({ comment, state: "own" });
            } else {
              const decision = triggerDecision(comment, status.login, cfg);
              if (decision === "queue") {
                writes.push({ comment, state: "queued" });
                added++;
              } else if (decision === "hold") {
                writes.push({ comment, state: "history", held: true });
                held++;
              } else {
                writes.push({ comment, state: "history" });
              }
            }
            existing.add(id);
          }
          if (writes.length > 0) await store.applyComments(key, writes);
          await store.setCursor(key, {
            since,
            etag: result.etag,
          });
          repoSince = Math.max(repoSince, since);
          if (added + held > 0) onEvent({ kind: "comments", prKey: key, added, held });
        }
        if (complete) {
          await store.setCursor(repoKey, { since: repoSince });
          if (firstRun) await store.markSeeded(normalized, repoSince);
        }
      } catch (error) {
        if (error instanceof GhRateLimitError) {
          retryAt.set(normalized, error.retryAt);
          gate?.block(error.retryAt);
          limitedUntil = Math.max(limitedUntil, error.retryAt);
          // Keep the repo's last PRs on the board, as the retryAt skip above does.
          prs.push(...(lastPrs.get(normalized) ?? []));
          unlisted.push(repo);
          if (lastTruncated.has(normalized)) truncated.push(repo);
          continue;
        }
        // A 401 means the cached login cannot be trusted: read the status again next tick.
        if (error instanceof GhAuthError) authFailed = true;
        onEvent({
          kind: "repo-error",
          repo,
          message: (error instanceof Error ? error.message : String(error)).slice(0, 300),
        });
      }
    }
    onEvent({ kind: "prs", prs, truncated, ...(unlisted.length > 0 ? { unlisted } : {}) });
    // After the prs event, which clears an earlier limit: this one is from this tick.
    if (limitedUntil > 0) onEvent({ kind: "rate-limited", until: limitedUntil });
  }

  function arm() {
    if (!running) return;
    cancel = schedule(
      () => {
        cancel = undefined;
        // A transient failure must not stop background polling; manual calls reject.
        void pollNow().catch(() => {});
      },
      config().intervalSeconds * 1000 * (lowQuota ? 2 : 1),
    );
  }

  function pollNow(opts?: { manual?: boolean }): Promise<PollOutcome> {
    if (inFlight) return inFlight.then(() => ({ ran: true as const }));
    if (
      opts?.manual === true &&
      lastTickStart !== undefined &&
      now() - lastTickStart < REVIEW_POLL_MIN_MS
    ) {
      return Promise.resolve({
        ran: false,
        retryAt: lastTickStart + REVIEW_POLL_MIN_MS,
      });
    }
    cancel?.();
    cancel = undefined;
    lastTickStart = now();
    const run = tick().finally(() => {
      inFlight = undefined;
      arm();
    });
    inFlight = run;
    return run.then(() => ({ ran: true as const }));
  }

  return {
    start() {
      if (running) return;
      running = true;
      void pollNow().catch(() => {});
    },
    stop() {
      running = false;
      cancel?.();
      cancel = undefined;
    },
    pollNow,
  };
}
