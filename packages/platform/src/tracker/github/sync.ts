import type { DatabaseSync } from "node:sqlite";

import {
  type GitHubCheckRun,
  type GitHubCombinedStatus,
  GhError,
  extractPullRequestLinks,
  guessMergeMethod,
  type PullRequest,
  type PullRequestChecksState,
  type PullRequestLink,
  type PullRequestMergeMethodGuess,
  type PullRequestReviewState,
  type Repository,
  type RepositorySyncAccountProblem,
  type RepositorySyncCancelled,
  type RepositorySyncCounts,
  type RepositorySyncFailed,
  type RepositorySyncPartial,
  type RepositorySyncResult,
  type RepositorySyncStatus,
  rollUpChecks,
  rollUpReviews,
  TokenUnavailableError,
} from "@jarvis/core/tracker";

import {
  fetchMirrorPullRequestHead,
  getMirrorCommitParentCount,
  hasMirrorCommit,
} from "../mirror/mirror-git.js";
import {
  deleteHttpCacheEntry,
  getHttpCacheEntry,
  setHttpCacheEntry,
} from "../settings/http-cache.js";
import {
  clearPullRequestMissing,
  deletePullRequest,
  getPullRequest,
  getPullRequestMissingSince,
  listOpenPullRequestNumbers,
  listPullRequests,
  markPullRequestMissing,
  toPullRequestMergeableState,
  upsertPullRequest,
} from "../settings/pull-requests.js";
import { getRepository } from "../settings/repositories.js";
import {
  getRepositorySyncStatus,
  recordRateLimitReset,
  recordRepositorySettings,
  recordSyncAttempt,
  recordSyncFailure,
  recordSyncSuccess,
  wipeRepositoryPullRequestData,
} from "../settings/repository-sync.js";
import { inTransaction } from "../settings/transaction.js";

import type {
  GitHubClient,
  GitHubConditional,
  GitHubModified,
  GitHubPullRequest,
  GitHubPullRequestSummary,
} from "./client.js";
import { GitHubApiError, type GitHubRateLimit } from "./errors.js";

/** The primary limit's window is an hour, so anything later is a bad header, not a real wait. */
export const RATE_LIMIT_MAX_WAIT_MILLISECONDS = 60 * 60 * 1000;

/** GitHub's advice for a secondary limit that doesn't say how long: at least a minute. */
export const RATE_LIMIT_DEFAULT_WAIT_MILLISECONDS = 60 * 1000;

export const PULL_REQUEST_HEAD_FETCH_TIMEOUT_MILLISECONDS = 2 * 60 * 1000;

/** After this many failed ref fetches a run stops trying: they usually share a cause (network, ssh) and each can take the whole timeout. */
export const MAX_HEAD_FETCH_FAILURES_PER_RUN = 3;

/** After this many failed PRs a run does no more per-PR work: that many usually means an outage, so more calls would only hammer it. */
export const MAX_PULL_REQUEST_FAILURES_PER_RUN = 5;

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

/** A stored PR that answers 404 stays this long: one 404 can be a replica or an outage, not a deletion. */
export const PULL_REQUEST_MISSING_GRACE_MILLISECONDS = DAY_MILLISECONDS;

const REPOSITORY_RESOURCE = "repository";
const ALL_PULLS_RESOURCE = "pulls:all";
const OPEN_PULLS_RESOURCE = "pulls:open";

// Per PR even for the check sources: two PRs can share a head, and a newer ETag stored by one
// would answer 304 to the other, whose stored rollup is older.
const pullResource = (number: number) => `pull:${number}`;
const checkRunsResource = (number: number, sha: string) => `pull:${number}:check-runs:${sha}`;
const statusResource = (number: number, sha: string) => `pull:${number}:status:${sha}`;

export interface SyncRepositoryPullRequestsOptions {
  database: DatabaseSync;
  /** The repo as read when the run started; a later rename stops the run. */
  repository: Repository;
  /** Called once. A `TokenUnavailableError` or `GhError` from it is an account problem. */
  getClient: () => GitHubClient | Promise<GitHubClient>;
  mirrorPath: string;
  firstSyncWindowDays: number;
  now?: (() => Date) | undefined;
  /** Defaults to `fetchMirrorPullRequestHead` on `mirrorPath`, started from `baseEnvironment`. */
  fetchPullRequestHead?: ((number: number) => Promise<void>) | undefined;
  /** What the default head fetch starts git from, so a caller's protocol limits still hold. */
  baseEnvironment?: NodeJS.ProcessEnv | undefined;
  /** The host OS, from the entry point: the default head fetch stops a timed-out git with it. */
  platform?: NodeJS.Platform | undefined;
  /** Checked between steps and PRs; a request or git fetch already running finishes first. */
  signal?: AbortSignal | undefined;
}

export type { RepositorySyncCounts, RepositorySyncResult };

export const emptySyncCounts = (): RepositorySyncCounts => ({
  written: 0,
  removed: 0,
  pullRequestFailures: 0,
  headsFetched: 0,
  headFetchFailures: 0,
});

export const cancelledSyncResult = (
  counts: RepositorySyncCounts = emptySyncCounts(),
): RepositorySyncCancelled => ({
  outcome: "cancelled",
  message: "The sync was stopped before it finished; the next sync picks up from here.",
  counts,
});

/**
 * When a rate limit still keeps this repo from calling GitHub, if at all. Other outcomes leave an
 * old reset behind. One further off than the engine ever stores means the clock moved, so it's ignored.
 */
export const activeRateLimitReset = (
  status: RepositorySyncStatus | undefined,
  now: Date,
): string | undefined => {
  if (status?.lastError?.kind !== "rate-limited" || status.rateLimitResetAt === undefined) {
    return undefined;
  }
  const wait = Date.parse(status.rateLimitResetAt) - now.getTime();
  return wait > 0 && wait <= RATE_LIMIT_MAX_WAIT_MILLISECONDS ? status.rateLimitResetAt : undefined;
};

/** Internal: the run must stop and report an account problem. */
class AccountProblemError extends Error {}

/** Internal: the repo was renamed or deleted under a running sync. */
class RepositoryChangedError extends Error {}

/** Internal: the caller's signal asked the run to stop. */
class SyncCancelledError extends Error {}

interface PullRequestFailure {
  number: number;
  kind: string;
  message: string;
}

interface SyncRun {
  database: DatabaseSync;
  repository: Repository;
  owner: string;
  name: string;
  client: GitHubClient;
  mirrorPath: string;
  firstSyncWindowDays: number;
  now: () => Date;
  fetchPullRequestHead: (number: number) => Promise<void>;
  counts: RepositorySyncCounts;
  /** True once this run has stored or confirmed settings; a wipe by someone else then clears them. */
  settingsConfirmed: boolean;
  pullRequestFailures: PullRequestFailure[];
  signal: AbortSignal | undefined;
}

const assertNotCancelled = (run: Pick<SyncRun, "signal">): void => {
  if (run.signal?.aborted === true) {
    throw new SyncCancelledError();
  }
};

const isSameRepository = (repository: Repository, current: Repository): boolean =>
  repository.owner.toLowerCase() === current.owner.toLowerCase() &&
  repository.name.toLowerCase() === current.name.toLowerCase();

const assertRepositoryUnchanged = (run: SyncRun): void => {
  const fullName = `${run.owner}/${run.name}`;
  const current = getRepository(run.database, run.repository.id);
  if (current === undefined) {
    throw new RepositoryChangedError(
      `${fullName} was removed while it was syncing. Nothing more was stored.`,
    );
  }
  // Settings gone means a rename and back wiped this run's earlier writes, so the watermark would lie.
  if (
    !isSameRepository(run.repository, current) ||
    (run.settingsConfirmed &&
      getRepositorySyncStatus(run.database, run.repository.id)?.defaultBranch === undefined)
  ) {
    throw new RepositoryChangedError(
      `${fullName} was renamed while it was syncing. Nothing more was stored; the next sync reads the new name.`,
    );
  }
};

/** Every write of a run: the repo is re-checked in the same transaction, so old data can't land after a rename. */
const writing = <Result>(run: SyncRun, work: () => Result): Result =>
  inTransaction(run.database, () => {
    assertRepositoryUnchanged(run);
    return work();
  });

const cachedEtag = (run: SyncRun, resource: string): string | undefined =>
  getHttpCacheEntry(run.database, run.repository.id, resource)?.etag;

// Must run inside the write it belongs to. No ETag means the old one no longer answers for this data.
const storeEtag = (run: SyncRun, resource: string, etag: string | undefined): void => {
  if (etag === undefined) {
    deleteHttpCacheEntry(run.database, run.repository.id, resource);
  } else {
    setHttpCacheEntry(run.database, {
      repositoryId: run.repository.id,
      resource,
      etag,
      at: run.now(),
    });
  }
};

const deletePullRequestEtags = (run: SyncRun, number: number, sha: string | undefined): void => {
  storeEtag(run, pullResource(number), undefined);
  if (sha !== undefined) {
    storeEtag(run, checkRunsResource(number, sha), undefined);
    storeEtag(run, statusResource(number, sha), undefined);
  }
};

const inTurn = async <Item>(
  items: readonly Item[],
  work: (item: Item) => Promise<void>,
): Promise<void> => {
  for (const item of items) {
    // One at a time: the first rate limit must stop the rest, and bursts trigger secondary limits.
    // eslint-disable-next-line no-await-in-loop
    await work(item);
  }
};

// Only 304 needs an ETag we send, and these calls don't send one.
const modified = <T>(answer: GitHubConditional<T>): GitHubModified<T> => {
  if (answer.notModified) {
    throw new GitHubApiError(
      "unexpected-response",
      "GitHub answered 304 to an unconditional read.",
    );
  }
  return answer;
};

const repositoryLevel = async <T>(read: () => Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (error) {
    if (
      error instanceof GitHubApiError &&
      (error.kind === "forbidden" || error.kind === "not-found")
    ) {
      throw new AccountProblemError(error.message);
    }
    throw error;
  }
};

const syncSettings = async (run: SyncRun): Promise<void> => {
  const fullName = `${run.owner}/${run.name}`;
  const stored = getRepositorySyncStatus(run.database, run.repository.id);
  const sameData =
    stored?.fullName?.toLowerCase() === fullName.toLowerCase() &&
    stored.firstSyncWindowDays === run.firstSyncWindowDays;
  // A 304 can't restore a missing branch, and `assertRepositoryUnchanged` reads its absence as a wipe.
  const etag =
    sameData && stored.defaultBranch !== undefined
      ? cachedEtag(run, REPOSITORY_RESOURCE)
      : undefined;
  const answer = await repositoryLevel(() =>
    run.client.getRepositorySettings(run.owner, run.name, { etag }),
  );
  if (answer.notModified) {
    run.settingsConfirmed = true;
    return;
  }
  writing(run, () => {
    // Only after a good answer: a failed call must not cost the data it could have kept.
    if (!sameData) {
      wipeRepositoryPullRequestData(run.database, run.repository.id);
    }
    recordRepositorySettings(run.database, run.repository.id, {
      fullName,
      firstSyncWindowDays: run.firstSyncWindowDays,
      ...answer.data,
    });
    storeEtag(run, REPOSITORY_RESOURCE, answer.etag);
  });
  run.settingsConfirmed = true;
};

interface ListedPullRequests {
  /** Inside the cutoff, one entry per number. */
  summaries: GitHubPullRequestSummary[];
  /** The latest `updatedAt` listed, as GitHub wrote it. */
  latestUpdatedAt: string | undefined;
  /** Undefined `etag` on a list read means forget it; absent list means a 304. */
  allEtag: { etag: string | undefined } | undefined;
  openEtag: { etag: string | undefined } | undefined;
}

const listChangedPullRequests = async (
  run: SyncRun,
  watermark: string | undefined,
  windowStart: number,
): Promise<ListedPullRequests> => {
  // Strict: updates have one-second resolution, so an equal time may be one we haven't read.
  const cutoff = watermark === undefined ? windowStart : Date.parse(watermark);
  const isOlder = (summary: GitHubPullRequestSummary) => Date.parse(summary.updatedAt) < cutoff;

  // First sync only, and before `state=all`: the later list then decides the watermark, so a PR
  // updated between the two can't end up older than it. Old untouched open PRs come from here.
  const open =
    watermark === undefined
      ? await repositoryLevel(() =>
          run.client.listPullRequests(run.owner, run.name, {
            state: "open",
            etag: cachedEtag(run, OPEN_PULLS_RESOURCE),
          }),
        )
      : undefined;
  assertNotCancelled(run);
  const all = await repositoryLevel(() =>
    run.client.listPullRequests(run.owner, run.name, {
      state: "all",
      etag: cachedEtag(run, ALL_PULLS_RESOURCE),
      stopWhen: isOlder,
    }),
  );

  const byNumber = new Map<number, GitHubPullRequestSummary>();
  let latestUpdatedAt: string | undefined;
  const listed = [
    ...(open === undefined || open.notModified ? [] : open.data),
    // The client returns the first item past the cutoff too.
    ...(all.notModified ? [] : all.data.filter((summary) => !isOlder(summary))),
  ];
  for (const summary of listed) {
    const updatedAt = Date.parse(summary.updatedAt);
    const known = byNumber.get(summary.number);
    if (known === undefined || updatedAt >= Date.parse(known.updatedAt)) {
      byNumber.set(summary.number, summary);
    }
    if (latestUpdatedAt === undefined || updatedAt > Date.parse(latestUpdatedAt)) {
      latestUpdatedAt = summary.updatedAt;
    }
  }
  return {
    summaries: [...byNumber.values()],
    latestUpdatedAt,
    allEtag: all.notModified ? undefined : { etag: all.etag },
    openEtag: open === undefined || open.notModified ? undefined : { etag: open.etag },
  };
};

const isInsideWindow = (time: string | null, windowStart: number): boolean =>
  time !== null && Date.parse(time) >= windowStart;

const secondOf = (time: string): number => Math.floor(Date.parse(time) / 1000);

const shouldRead = (
  run: SyncRun,
  summary: GitHubPullRequestSummary,
  windowStart: number,
  watermark: string | undefined,
): boolean => {
  const stored = getPullRequest(run.database, run.repository.id, summary.number);
  if (stored !== undefined) {
    // Already read in a run that didn't finish, so a restart doesn't pay for it again. In the
    // watermark's second an equal time may hide a change. An open one still gets the open refresh.
    return (
      Date.parse(stored.updatedAt) !== Date.parse(summary.updatedAt) ||
      (watermark !== undefined && secondOf(summary.updatedAt) === secondOf(watermark))
    );
  }
  // The window was checked against today, so a PR closed while the app was off could fall outside it.
  const importFrom =
    watermark === undefined ? windowStart : Math.min(windowStart, Date.parse(watermark));
  // A comment on an ancient closed PR bumps its update time, but doesn't make it worth tracking.
  return (
    summary.state === "open" ||
    isInsideWindow(summary.closedAt, importFrom) ||
    isInsideWindow(summary.mergedAt, importFrom)
  );
};

type SourceRead<T> =
  | { outcome: "unavailable" }
  | { outcome: "not-modified" }
  | { outcome: "read"; data: T; etag: string | undefined };

// A fine-grained token can lack the permission, and a SHA can be unknown: neither says anything about the account.
const readCheckSource = async <T>(
  read: () => Promise<GitHubConditional<T>>,
): Promise<SourceRead<T>> => {
  try {
    const answer = await read();
    return answer.notModified
      ? { outcome: "not-modified" }
      : { outcome: "read", data: answer.data, etag: answer.etag };
  } catch (error) {
    if (
      error instanceof GitHubApiError &&
      (error.kind === "forbidden" || error.kind === "not-found" || error.status === 422)
    ) {
      return { outcome: "unavailable" };
    }
    throw error;
  }
};

interface ChecksRead {
  state: PullRequestChecksState;
  checkRunsEtag: string | undefined;
  statusEtag: string | undefined;
}

const readCheckRuns = (run: SyncRun, sha: string, etag?: string) =>
  readCheckSource<GitHubCheckRun[]>(() =>
    run.client.listCheckRuns(run.owner, run.name, sha, { etag }),
  );

const readCombinedStatus = (run: SyncRun, sha: string, etag?: string) =>
  readCheckSource<GitHubCombinedStatus>(() =>
    run.client.getCombinedStatus(run.owner, run.name, sha, { etag }),
  );

const combineChecks = (
  checkRuns: SourceRead<GitHubCheckRun[]>,
  status: SourceRead<GitHubCombinedStatus>,
): ChecksRead => ({
  state: rollUpChecks(
    checkRuns.outcome === "read" ? checkRuns.data : [],
    status.outcome === "read" ? status.data : undefined,
  ),
  checkRunsEtag: checkRuns.outcome === "read" ? checkRuns.etag : undefined,
  statusEtag: status.outcome === "read" ? status.etag : undefined,
});

const readChecksFresh = async (run: SyncRun, sha: string): Promise<ChecksRead> =>
  combineChecks(await readCheckRuns(run, sha), await readCombinedStatus(run, sha));

/**
 * Undefined when nothing changed. The rollup has no per-source columns, so if either source changed
 * the other is read again without an ETag: a 304 alone couldn't rebuild the value.
 */
const refreshChecks = async (
  run: SyncRun,
  number: number,
  sha: string,
): Promise<ChecksRead | undefined> => {
  const checkRunsEtag = cachedEtag(run, checkRunsResource(number, sha));
  const statusEtag = cachedEtag(run, statusResource(number, sha));
  const checkRuns = await readCheckRuns(run, sha, checkRunsEtag);
  const status = await readCombinedStatus(run, sha, statusEtag);
  // A source that had an ETag was in the rollup. One that never had one doesn't change it by staying out.
  const lostSource =
    (checkRuns.outcome === "unavailable" && checkRunsEtag !== undefined) ||
    (status.outcome === "unavailable" && statusEtag !== undefined);
  if (!lostSource && checkRuns.outcome !== "read" && status.outcome !== "read") {
    return undefined;
  }
  return combineChecks(
    checkRuns.outcome === "not-modified" ? await readCheckRuns(run, sha) : checkRuns,
    status.outcome === "not-modified" ? await readCombinedStatus(run, sha) : status,
  );
};

const mergeMethodFromMirror = async (
  run: SyncRun,
  sha: string | null,
): Promise<PullRequestMergeMethodGuess | null> => {
  if (sha === null) {
    return null;
  }
  try {
    return guessMergeMethod(await getMirrorCommitParentCount(run.mirrorPath, sha));
  } catch {
    // A broken mirror shouldn't cost a PR its data; the heads pass counts the same problem.
    return null;
  }
};

export interface DerivedFields {
  checksState: PullRequestChecksState;
  reviewState: PullRequestReviewState;
  links: PullRequestLink[];
  mergeMethodGuess: PullRequestMergeMethodGuess | null;
}

/** A PR as the store keeps it, from GitHub's answer and what was derived from its other sources. */
export const pullRequestRow = (
  repositoryId: string,
  pull: GitHubPullRequest,
  derived: DerivedFields,
): PullRequest => {
  const merged = pull.mergedAt !== null;
  return {
    repositoryId,
    number: pull.number,
    title: pull.title,
    body: pull.body,
    authorLogin: pull.authorLogin,
    headRef: pull.head.ref,
    headSha: pull.head.sha,
    headRepositoryFullName: pull.head.repositoryFullName,
    baseRef: pull.base.ref,
    state: merged ? "merged" : pull.state,
    draft: pull.draft,
    // `mergeable_state` can look settled while `mergeable` is still being computed.
    mergeableState:
      pull.mergeable === null ? "unknown" : toPullRequestMergeableState(pull.mergeableState),
    // On an unmerged PR GitHub may fill this with a test merge, which says nothing about the PR.
    mergeCommitSha: merged ? pull.mergeCommitSha : null,
    url: pull.url,
    labels: pull.labels,
    createdAt: pull.createdAt,
    updatedAt: pull.updatedAt,
    mergedAt: pull.mergedAt,
    closedAt: pull.closedAt,
    ...derived,
  };
};

/**
 * A PR the tracker just opened, stored as a sync stores one, so status shows it before the next
 * sync. Checks and reviews start `pending`; the next sync's open-PR refresh reads them for real.
 */
export const recordOpenedPullRequest = (
  database: DatabaseSync,
  repository: Pick<Repository, "id" | "owner" | "name">,
  pull: GitHubPullRequest,
): PullRequest | undefined =>
  upsertPullRequest(
    database,
    pullRequestRow(repository.id, pull, {
      checksState: "pending",
      reviewState: "pending",
      links: extractPullRequestLinks([pull.body], {
        owner: repository.owner,
        repo: repository.name,
        number: pull.number,
      }),
      mergeMethodGuess: null,
    }),
  );

/** A good answer, a 304 included, proves the PR exists, so it clears a missing mark. */
const readPullRequest = async (
  run: SyncRun,
  number: number,
  etag?: string,
): Promise<GitHubConditional<GitHubPullRequest>> => {
  const answer = await run.client.getPullRequest(run.owner, run.name, number, { etag });
  if (getPullRequestMissingSince(run.database, run.repository.id, number) !== undefined) {
    writing(run, () => clearPullRequestMissing(run.database, run.repository.id, number));
  }
  return answer;
};

const removePullRequest = (run: SyncRun, number: number): void => {
  const stored = getPullRequest(run.database, run.repository.id, number);
  deletePullRequestEtags(run, number, stored?.headSha);
  if (deletePullRequest(run.database, run.repository.id, number)) {
    run.counts.removed += 1;
  }
};

/**
 * A stored PR the list didn't mention answered 404. It only runs after this run's settings and list
 * reads were good, so the repo itself is reachable; deleting still takes a second 404 a day later.
 */
const handleMissingPullRequest = (run: SyncRun, number: number): void => {
  writing(run, () => {
    const missingSince = getPullRequestMissingSince(run.database, run.repository.id, number);
    if (missingSince === undefined) {
      markPullRequestMissing(run.database, run.repository.id, number, run.now());
    } else if (
      run.now().getTime() - Date.parse(missingSince) >=
      PULL_REQUEST_MISSING_GRACE_MILLISECONDS
    ) {
      removePullRequest(run, number);
    }
  });
};

const isOlderThan = (time: string, other: string): boolean => Date.parse(time) < Date.parse(other);

/** Reads every source fresh, since the PR changed, and writes the row and its ETags in one go. */
const processChangedPullRequest = async (
  run: SyncRun,
  number: number,
  source: { alreadyRead: GitHubModified<GitHubPullRequest> } | { listedUpdatedAt: string },
): Promise<void> => {
  const { data: pull, etag } =
    "alreadyRead" in source ? source.alreadyRead : modified(await readPullRequest(run, number));
  // A lagging replica: counted as done, the watermark would move past a change nobody has read.
  if ("listedUpdatedAt" in source && isOlderThan(pull.updatedAt, source.listedUpdatedAt)) {
    throw new GitHubApiError(
      "unexpected-response",
      `GitHub answered for PR #${number} with data older than its list showed.`,
    );
  }
  const reviews = modified(
    await run.client.listPullRequestReviews(run.owner, run.name, number),
  ).data;
  const comments = modified(await run.client.listIssueComments(run.owner, run.name, number)).data;
  const checks = await readChecksFresh(run, pull.head.sha);
  const row = pullRequestRow(run.repository.id, pull, {
    checksState: checks.state,
    reviewState: rollUpReviews(reviews),
    // From the full body and all comments, before the store caps the body.
    links: extractPullRequestLinks([pull.body, ...comments.map((comment) => comment.body)], {
      owner: run.owner,
      repo: run.name,
      number,
    }),
    mergeMethodGuess:
      pull.mergedAt === null ? null : await mergeMethodFromMirror(run, pull.mergeCommitSha),
  });
  writing(run, () => {
    const stored = getPullRequest(run.database, run.repository.id, number);
    // The upsert would refuse this older row, so its ETags would answer for data the row doesn't hold.
    if (stored !== undefined && isOlderThan(row.updatedAt, stored.updatedAt)) {
      return;
    }
    if (stored !== undefined && stored.headSha !== row.headSha) {
      deletePullRequestEtags(run, number, stored.headSha);
    }
    upsertPullRequest(run.database, row);
    if (row.state === "open") {
      storeEtag(run, pullResource(number), etag);
      storeEtag(run, checkRunsResource(number, row.headSha), checks.checkRunsEtag);
      storeEtag(run, statusResource(number, row.headSha), checks.statusEtag);
    } else {
      // It won't be refreshed again, so these would just pile up.
      deletePullRequestEtags(run, number, row.headSha);
    }
    run.counts.written += 1;
  });
};

/** An open PR the list didn't mention: checks and mergeability can change without its update time moving. */
const refreshOpenPullRequest = async (
  run: SyncRun,
  number: number,
  listedNumbers: ReadonlySet<number>,
): Promise<void> => {
  const stored = getPullRequest(run.database, run.repository.id, number);
  // A stored `unknown` must be read for real: a 304 would keep it unknown for as long as it matches.
  const etag =
    stored === undefined || stored.mergeableState === "unknown"
      ? undefined
      : cachedEtag(run, pullResource(number));
  let answer: GitHubConditional<GitHubPullRequest>;
  try {
    answer = await readPullRequest(run, number, etag);
  } catch (error) {
    // A PR the list just returned exists, so its 404 says nothing about it being gone.
    if (
      error instanceof GitHubApiError &&
      error.kind === "not-found" &&
      !listedNumbers.has(number)
    ) {
      handleMissingPullRequest(run, number);
      return;
    }
    throw error;
  }
  // A row too damaged to read has nothing to compare with.
  if (stored === undefined) {
    await processChangedPullRequest(run, number, { alreadyRead: modified(answer) });
    return;
  }
  // A read older than the row holds nothing to keep, but the stored head's checks can still move.
  const fresh =
    answer.notModified || isOlderThan(answer.data.updatedAt, stored.updatedAt) ? undefined : answer;
  if (fresh !== undefined) {
    const pull = fresh.data;
    const moved =
      Date.parse(pull.updatedAt) !== Date.parse(stored.updatedAt) ||
      pull.head.sha !== stored.headSha ||
      pull.state !== (stored.state === "merged" ? "closed" : stored.state);
    if (moved) {
      await processChangedPullRequest(run, number, { alreadyRead: fresh });
      return;
    }
  }
  const checks = await refreshChecks(run, number, stored.headSha);
  if (fresh === undefined && checks === undefined) {
    return;
  }
  const base =
    fresh === undefined
      ? stored
      : pullRequestRow(run.repository.id, fresh.data, {
          checksState: stored.checksState,
          reviewState: stored.reviewState,
          links: stored.links,
          mergeMethodGuess: stored.mergeMethodGuess,
        });
  writing(run, () => {
    upsertPullRequest(run.database, {
      ...base,
      checksState: checks?.state ?? stored.checksState,
    });
    if (fresh !== undefined) {
      storeEtag(run, pullResource(number), fresh.etag);
    }
    if (checks !== undefined) {
      storeEtag(run, checkRunsResource(number, stored.headSha), checks.checkRunsEtag);
      storeEtag(run, statusResource(number, stored.headSha), checks.statusEtag);
    }
    run.counts.written += 1;
  });
};

/**
 * Every stored PR, not just this run's: a closed PR's head goes missing when a mirror is rebuilt.
 * Also fills a merge method guess whose commit only reached the mirror after the PR was read.
 */
const syncHeadsAndMergeGuesses = async (run: SyncRun): Promise<void> => {
  let failedFetches = 0;
  await inTurn(listPullRequests(run.database, run.repository.id), async (pull) => {
    assertNotCancelled(run);
    try {
      if (!(await hasMirrorCommit(run.mirrorPath, pull.headSha))) {
        if (failedFetches >= MAX_HEAD_FETCH_FAILURES_PER_RUN) {
          run.counts.headFetchFailures += 1;
        } else {
          await run.fetchPullRequestHead(pull.number);
          run.counts.headsFetched += 1;
        }
      }
    } catch {
      failedFetches += 1;
      run.counts.headFetchFailures += 1;
    }
    if (pull.state === "merged" && pull.mergeMethodGuess === null) {
      const mergeMethodGuess = await mergeMethodFromMirror(run, pull.mergeCommitSha);
      if (mergeMethodGuess !== null) {
        writing(run, () => upsertPullRequest(run.database, { ...pull, mergeMethodGuess }));
        run.counts.written += 1;
      }
    }
  });
};

/** These say the run itself can't go on, so more PRs would only repeat them. */
const stopsTheRun = (error: unknown): boolean =>
  error instanceof AccountProblemError ||
  error instanceof RepositoryChangedError ||
  (error instanceof GitHubApiError &&
    (error.kind === "rate-limited" ||
      error.kind === "bad-credentials" ||
      error.kind === "network"));

/** One bad PR must not block the rest of the repo: its failure is noted and the next run retries it. */
const forEachPullRequest = async <Item>(
  run: SyncRun,
  items: readonly Item[],
  numberOf: (item: Item) => number,
  work: (item: Item) => Promise<void>,
): Promise<void> => {
  await inTurn(items, async (item) => {
    assertNotCancelled(run);
    if (run.pullRequestFailures.length >= MAX_PULL_REQUEST_FAILURES_PER_RUN) {
      return;
    }
    try {
      await work(item);
    } catch (error) {
      if (stopsTheRun(error)) {
        throw error;
      }
      run.pullRequestFailures.push({
        number: numberOf(item),
        kind: error instanceof GitHubApiError ? error.kind : "unexpected",
        message: error instanceof Error ? error.message : "Unexpected sync failure.",
      });
      run.counts.pullRequestFailures += 1;
    }
  });
};

const partialFailureMessage = (failures: readonly PullRequestFailure[]): string => {
  const numbers = failures.map(({ number }) => `#${number}`).join(", ");
  const stopped =
    failures.length >= MAX_PULL_REQUEST_FAILURES_PER_RUN
      ? ` Stopped after ${failures.length} failures, so other PRs may not have been read.`
      : "";
  return `Couldn't sync pull requests ${numbers}; the next sync retries them.${stopped} First error: ${failures[0]?.message ?? "unknown"}`;
};

const syncPullRequests = async (run: SyncRun): Promise<RepositorySyncPartial | undefined> => {
  await syncSettings(run);
  assertNotCancelled(run);

  const windowStart = run.now().getTime() - run.firstSyncWindowDays * DAY_MILLISECONDS;
  // Read after the settings step: a wipe there is what makes this a first sync.
  const watermark = getRepositorySyncStatus(run.database, run.repository.id)?.updatedAtWatermark;
  const listed = await listChangedPullRequests(run, watermark, windowStart);
  assertNotCancelled(run);

  const toRead = listed.summaries.filter((summary) =>
    shouldRead(run, summary, windowStart, watermark),
  );
  await forEachPullRequest(
    run,
    toRead,
    (summary) => summary.number,
    (summary) =>
      processChangedPullRequest(run, summary.number, { listedUpdatedAt: summary.updatedAt }),
  );

  // After the changed ones, so a PR they just closed isn't read again.
  const processed = new Set(toRead.map((summary) => summary.number));
  const listedNumbers = new Set(listed.summaries.map((summary) => summary.number));
  const openNumbers = listOpenPullRequestNumbers(run.database, run.repository.id);
  await forEachPullRequest(
    run,
    openNumbers.filter((number) => !processed.has(number)),
    (number) => number,
    (number) => refreshOpenPullRequest(run, number, listedNumbers),
  );

  assertNotCancelled(run);
  await syncHeadsAndMergeGuesses(run);
  // A fetch can outlast the stop: a stopped run never records a finish.
  assertNotCancelled(run);

  const [firstFailure] = run.pullRequestFailures;
  if (firstFailure !== undefined) {
    // Watermark and list ETags stay put, or a 304 would hide the PRs that failed.
    const message = partialFailureMessage(run.pullRequestFailures);
    const { kind } = firstFailure;
    writing(run, () => {
      recordSyncFailure(run.database, run.repository.id, { at: run.now(), kind, message });
    });
    return {
      outcome: "partial",
      kind,
      message,
      failedPullRequests: run.pullRequestFailures.map(({ number }) => number),
      counts: run.counts,
    };
  }

  // Atomic and last: storing the list ETag earlier would let a 304 hide PRs not processed yet. The
  // watermark comes only from lists, never single reads: a PR read just now can be newer than one
  // updated after the list, and a later cutoff would skip that one for good.
  writing(run, () => {
    const status = recordSyncSuccess(run.database, run.repository.id, {
      at: run.now(),
      watermark: listed.latestUpdatedAt,
    });
    if (listed.allEtag !== undefined) {
      storeEtag(run, ALL_PULLS_RESOURCE, listed.allEtag.etag);
    }
    // Only a repo still without a watermark lists open PRs again.
    if (status?.updatedAtWatermark !== undefined) {
      storeEtag(run, OPEN_PULLS_RESOURCE, undefined);
    } else if (listed.openEtag !== undefined) {
      storeEtag(run, OPEN_PULLS_RESOURCE, listed.openEtag.etag);
    }
  });
  return undefined;
};

/**
 * When the run may call GitHub again. `Retry-After` wins, but with the quota at 0 it's the later of
 * that and the quota reset. A reset says nothing while quota is left: on a secondary limit it can be
 * nearly an hour off. Always a valid date no more than the cap away, since a bad one would throw
 * while recording the failure and overflow a timer later.
 */
const rateLimitResetDate = (
  error: GitHubApiError,
  lastRateLimit: GitHubRateLimit | undefined,
  now: Date,
): Date => {
  const start = now.getTime();
  const retryAt =
    error.retryAfterSeconds === undefined ? undefined : start + error.retryAfterSeconds * 1000;
  const resetAt =
    lastRateLimit?.remaining === 0 ? (error.resetAt ?? lastRateLimit.resetAt).getTime() : undefined;
  let wakeAt: number;
  if (retryAt !== undefined) {
    wakeAt = resetAt === undefined ? retryAt : Math.max(retryAt, resetAt);
  } else {
    // A reset already past gives no real wait, and the limit was still hit just now.
    wakeAt =
      resetAt !== undefined && resetAt > start
        ? resetAt
        : start + RATE_LIMIT_DEFAULT_WAIT_MILLISECONDS;
  }
  return new Date(Math.min(wakeAt, start + RATE_LIMIT_MAX_WAIT_MILLISECONDS));
};

const accountProblem = (
  run: {
    database: DatabaseSync;
    repositoryId: string;
    now: () => Date;
    counts: RepositorySyncCounts;
  },
  reason: string,
): RepositorySyncAccountProblem => {
  const message = `${reason} Check the repo's account: run the repo check again in Settings → Tracker.`;
  recordSyncFailure(run.database, run.repositoryId, {
    at: run.now(),
    kind: "account-problem",
    message,
  });
  return { outcome: "account-problem", message, counts: run.counts };
};

/** Keeps what was already written; the watermark and list ETags stay, so the next run re-reads. */
const resultFromError = (
  run: {
    database: DatabaseSync;
    repositoryId: string;
    now: () => Date;
    counts: RepositorySyncCounts;
  },
  client: GitHubClient | undefined,
  error: unknown,
): RepositorySyncResult => {
  const failed = (kind: string, message: string): RepositorySyncFailed => {
    recordSyncFailure(run.database, run.repositoryId, { at: run.now(), kind, message });
    return { outcome: "failed", kind, message, counts: run.counts };
  };
  // Asked for, so not a failure: the last error stays whatever it was.
  if (error instanceof SyncCancelledError) {
    return cancelledSyncResult(run.counts);
  }
  if (error instanceof AccountProblemError) {
    return accountProblem(run, error.message);
  }
  if (error instanceof RepositoryChangedError) {
    return failed("repository-changed", error.message);
  }
  if (!(error instanceof GitHubApiError)) {
    return failed(
      "unexpected",
      error instanceof Error ? error.message : "Unexpected sync failure.",
    );
  }
  if (error.kind === "bad-credentials") {
    return accountProblem(run, error.message);
  }
  if (error.kind === "rate-limited") {
    const at = run.now();
    const resetAt = rateLimitResetDate(error, client?.lastRateLimit, at);
    inTransaction(run.database, () => {
      recordSyncFailure(run.database, run.repositoryId, {
        at,
        kind: "rate-limited",
        message: error.message,
      });
      recordRateLimitReset(run.database, run.repositoryId, resetAt);
    });
    return {
      outcome: "rate-limited",
      message: error.message,
      resetAt: resetAt.toISOString(),
      counts: run.counts,
    };
  }
  return failed(error.kind, error.message);
};

/**
 * Syncs one repo's GitHub data into local storage. Expected GitHub errors come back as a result.
 * Sends GET requests only. The caller fetches the mirror's branches first and keeps runs from overlapping.
 */
export const syncRepositoryPullRequests = async ({
  database,
  repository,
  getClient,
  mirrorPath,
  firstSyncWindowDays,
  now = () => new Date(),
  fetchPullRequestHead,
  baseEnvironment,
  platform,
  signal,
}: SyncRepositoryPullRequestsOptions): Promise<RepositorySyncResult> => {
  const counts = emptySyncCounts();
  const reporting = { database, repositoryId: repository.id, now, counts };
  const current = getRepository(database, repository.id);
  if (current !== undefined && !current.enabled) {
    return {
      outcome: "skipped",
      message: `${repository.owner}/${repository.name} is disabled, so it wasn't synced.`,
      counts,
    };
  }
  if (signal?.aborted === true) {
    return cancelledSyncResult(counts);
  }
  recordSyncAttempt(database, repository.id, now());

  let client: GitHubClient | undefined;
  try {
    client = await getClient();
  } catch (error) {
    if (error instanceof TokenUnavailableError || error instanceof GhError) {
      return accountProblem(reporting, error.message);
    }
    return resultFromError(reporting, undefined, error);
  }

  try {
    const run: SyncRun = {
      database,
      repository,
      owner: repository.owner,
      name: repository.name,
      client,
      mirrorPath,
      firstSyncWindowDays,
      now,
      fetchPullRequestHead:
        fetchPullRequestHead ??
        ((number) =>
          fetchMirrorPullRequestHead({
            path: mirrorPath,
            number,
            timeoutMilliseconds: PULL_REQUEST_HEAD_FETCH_TIMEOUT_MILLISECONDS,
            baseEnvironment,
            ...(platform === undefined ? {} : { platform }),
          })),
      counts,
      settingsConfirmed: false,
      pullRequestFailures: [],
      signal,
    };
    assertNotCancelled(run);
    assertRepositoryUnchanged(run);
    return (await syncPullRequests(run)) ?? { outcome: "synced", counts };
  } catch (error) {
    return resultFromError(reporting, client, error);
  }
};
