// One status run over every enabled repo: read the store and the mirrors, then hand plain data to
// the pure parts (docs/04 §1, §4-7). Writes only the patch-id cache; state changes are returned.
import type { DatabaseSync } from "node:sqlite";

import {
  type BranchActivity,
  type BranchChangeSetReading,
  type BranchPresence,
  type BranchPresenceAnswer,
  blockedByStack,
  branchKey,
  type CarriedReading,
  type ChangeSet,
  ChangeSetUnavailableError,
  type CleanupItem,
  type CopyDrift,
  cleanupItems,
  copyDrift,
  EnvironmentBranchUnreadableError,
  type EnvironmentStatusCommit,
  type Feature,
  type FeatureMember,
  type FeatureStateChange,
  type FeatureStatus,
  featureLastActivity,
  featureStateChanges,
  featureStatus,
  isTargeted,
  type MemberReading,
  type NeedsAttentionItem,
  needsAttention,
  type PullRequest,
  type Repository,
  type ReusedManualMember,
  type StackTree,
  stackTree,
  type TrackedBranch,
} from "@jarvis/core/tracker";

import {
  type ChangeSetCache,
  changeSetCacheKey,
  environmentTipsText,
} from "../grouping/run-grouping.js";
import { computeChangeSet } from "../identity/change-set.js";
import { type BranchPresenceRequest, findBranchPresence } from "../identity/presence.js";
import { type CommitReadOptions, readCommitGraph, readCommits } from "../mirror/commit-reads.js";
import { listMirrorBranches, type MirrorBranch } from "../mirror/mirror-git.js";
import { readAppSettings } from "../settings/app-settings.js";
import { listEnvironments } from "../settings/environments.js";
import { listRepositoryMembers } from "../settings/feature-members.js";
import { listFeatures } from "../settings/features.js";
import { listSuggestions } from "../settings/grouping-suggestions.js";
import { listPullRequests } from "../settings/pull-requests.js";
import { listRepositories } from "../settings/repositories.js";
import { getRepositorySyncStatus } from "../settings/repository-sync.js";
import { listTrackedBranches } from "../settings/tracked-branches.js";
import { listWorkspaces } from "../settings/workspaces.js";

export interface StatusRequest {
  database: DatabaseSync;
  /** Where a repo's mirror is; only read. */
  mirrorPathOf: (repositoryId: string) => string;
  /** Picks the patch-id cache scheme. */
  gitVersion: string;
  now: Date;
  /** Change sets kept from earlier runs, shared with grouping (same keys); the caller owns it. */
  changeSetCache?: ChangeSetCache;
  /** Presence answers kept from earlier runs; the caller owns it. */
  presenceCache?: PresenceCache;
  /** From the last grouping run, which doesn't store them. */
  reusedManualMembers?: readonly ReusedManualMember[];
  signal?: AbortSignal;
  /** Jarvis: the host OS, from the entry point, for every timed git read (see `CommitReadOptions`). */
  platform?: NodeJS.Platform | undefined;
}

interface CachedPresence {
  /** The change set's content, the branch checked against and its tip, and the PRs presence reads. */
  key: string;
  presence: BranchPresence;
  /** What a direct merge there would bring that isn't the branch's own; absent until read. */
  carried?: EnvironmentStatusCommit[];
}

/** Per branch and the branch it was checked against, the last answer and what it came from. */
export interface PresenceCache {
  entries: Map<string, CachedPresence>;
}

export const createPresenceCache = (): PresenceCache => ({ entries: new Map() });

/**
 * A read that failed: the whole repo (`branchName` and `against` null), an environment branch for
 * every branch in the repo (`branchName` null), a change set, or one presence or carried check.
 */
export interface StatusReadProblem {
  repositoryId: string;
  branchName: string | null;
  /** The environment branch or stack branch it was checked against; null for a change set. */
  against: string | null;
  /** E.g. `no-mirror`, `head-moved`, core's `ChangeSetUnavailableReason`, or `not-in-mirror`. */
  detail: string;
}

export interface StatusCounts {
  repositories: number;
  /** Features given a status: every one not archived. */
  features: number;
  /** Tracked branches read: active ones, plus deleted ones still in a feature. */
  branches: number;
  changeSetsComputed: number;
  changeSetsReused: number;
  presenceComputed: number;
  presenceReused: number;
  /** Entries in `readProblems`. */
  unreadable: number;
}

/** One workspace's lists, worked out with only its repos, features and environment order. */
export interface WorkspaceStatusLists {
  needsAttention: NeedsAttentionItem[];
  cleanup: CleanupItem[];
}

export interface StatusResult {
  /** Each feature not archived, by number, each with its own workspace's environments. */
  statuses: FeatureStatus[];
  /** Each feature's stack per repo where it has `stack` members. */
  stackTrees: StackTree[];
  copyDrift: CopyDrift[];
  /**
   * Every workspace's, one workspace after another in list order: not ranked across workspaces.
   * Reads use `workspaces`; this is for callers that want all, such as a total count.
   */
  needsAttention: NeedsAttentionItem[];
  /** Every workspace's, one after another, not ranked across them; for lookups by repo. */
  cleanup: CleanupItem[];
  /** Per workspace id, its own part of `needsAttention` and `cleanup`. */
  workspaces: Record<string, WorkspaceStatusLists>;
  /** Auto `done` and reopenings to apply; nothing here is written. */
  stateChanges: FeatureStateChange[];
  /** Per feature id, archived ones too: its members' latest activity as an ISO time, or null. */
  lastActivityAt: Record<string, string | null>;
  counts: StatusCounts;
  readProblems: StatusReadProblem[];
}

/** The label stack checks carry in `environment`: they look in a branch, not an environment. */
export const STACK_CHECK_LABEL = "(stack)";

const NO_MIRROR = "no-mirror";

const HEAD_MOVED = "head-moved";

const NOT_IN_MIRROR = "not-in-mirror";

interface StoreSnapshot {
  repositories: Repository[];
  /** In list order: each workspace's features are read with its own environments and repos. */
  workspaceIds: string[];
  /** Per workspace, its environment names in promotion order. */
  environments: ReadonlyMap<string, string[]>;
  /** Archived ones too: needs attention and cleanup are told which are. */
  features: Feature[];
  members: FeatureMember[];
  /** Features with a member in any repo, disabled ones too: only a feature with none is empty. */
  memberFeatureIds: string[];
  /** Deleted ones too. */
  branches: TrackedBranch[];
  pullRequests: PullRequest[];
  syncedFullNames: Record<string, string>;
}

const readStore = (database: DatabaseSync): StoreSnapshot => {
  const everyRepository = listRepositories(database);
  const repositories = everyRepository.filter(({ enabled }) => enabled);
  const syncedFullNames: Record<string, string> = {};
  for (const { id } of repositories) {
    const fullName = getRepositorySyncStatus(database, id)?.fullName;
    if (fullName !== undefined) {
      syncedFullNames[id] = fullName;
    }
  }
  const workspaceIds = listWorkspaces(database).map(({ id }) => id);
  return {
    repositories,
    workspaceIds,
    environments: new Map(
      workspaceIds.map((id) => [id, listEnvironments(database, id).map(({ name }) => name)]),
    ),
    features: listFeatures(database, { includeArchived: true }),
    members: repositories.flatMap(({ id }) => listRepositoryMembers(database, id)),
    memberFeatureIds: [
      ...new Set(
        everyRepository.flatMap(({ id }) =>
          listRepositoryMembers(database, id).map(({ featureId }) => featureId),
        ),
      ),
    ],
    branches: repositories.flatMap(({ id }) =>
      listTrackedBranches(database, id, { includeDeleted: true }),
    ),
    pullRequests: repositories.flatMap(({ id }) => listPullRequests(database, id)),
    syncedFullNames,
  };
};

/** One workspace's enabled repos and environment names, in list and promotion order. */
interface WorkspaceShare {
  repositories: Repository[];
  environments: string[];
}

/** What one repo's reads gave, in the shapes the pure parts take. */
interface RepositoryReads {
  changeSets: BranchChangeSetReading[];
  readings: MemberReading[];
  carried: CarriedReading[];
  stackAnswers: BranchPresenceAnswer[];
  activity: BranchActivity[];
  problems: StatusReadProblem[];
  branches: number;
  changeSetsComputed: number;
  changeSetsReused: number;
  presenceComputed: number;
  presenceReused: number;
}

const failureDetail = (error: unknown): string =>
  error instanceof ChangeSetUnavailableError || error instanceof EnvironmentBranchUnreadableError
    ? error.reason
    : "read-failed";

// The tips a run read as one text, so filing can tell whether any of them moved meanwhile.
const readTipsText = (listing: readonly MirrorBranch[], read: ReadonlySet<string>): string =>
  JSON.stringify(listing.filter(({ name }) => read.has(name)).map(({ name, sha }) => [name, sha]));

/** What presence reads from a change set: its ends and each commit's SHA and patch-id. */
const changeSetContent = (changeSet: ChangeSet): string =>
  JSON.stringify([
    changeSet.headSha,
    changeSet.forkPointSha,
    changeSet.commits.map(({ sha, patchId }) => [sha, patchId]),
  ]);

/** Commits `tip..head` brings that aren't merges or the change set's own: one bounded graph read. */
const readCarriedCommits = async (
  mirrorPath: string,
  changeSet: ChangeSet,
  tip: string,
  options: CommitReadOptions,
): Promise<EnvironmentStatusCommit[]> => {
  const own = new Set(changeSet.commits.map(({ sha }) => sha));
  const shas = (await readCommitGraph(mirrorPath, [changeSet.headSha], [tip], options)).flatMap(
    ({ sha, parents }) => (parents.length < 2 && !own.has(sha) ? [sha] : []),
  );
  if (shas.length === 0) {
    return [];
  }
  const { commits } = await readCommits(mirrorPath, shas, options);
  return shas.map((sha) => ({
    sha,
    subject: commits.get(sha)?.subject ?? "",
    branchName: changeSet.branch,
  }));
};

/** The stored PRs presence's squash check reads for this branch and target, as one text. */
const squashInputs = (
  pullRequests: readonly PullRequest[],
  branch: string,
  against: string,
): string =>
  JSON.stringify(
    pullRequests
      .filter(
        (pull) => pull.state === "merged" && pull.headRef === branch && pull.baseRef === against,
      )
      .map(({ number, headSha, mergeCommitSha }) => [number, headSha, mergeCommitSha]),
  );

/** The branches a stack node is checked against: its parent and its feature's mains in the repo. */
const stackTargets = (node: FeatureMember, members: readonly FeatureMember[]): string[] => {
  const mains = members
    .filter(
      (each) =>
        each.featureId === node.featureId &&
        each.repositoryId === node.repositoryId &&
        each.role === "main",
    )
    .map((each) => each.branchName);
  return [...new Set([...(node.parentBranch === null ? [] : [node.parentBranch]), ...mains])];
};

/**
 * One repo: one branch listing (environment tips, stack targets' tips, activity, cache keys), then
 * per branch its change set (from the cache when nothing it depends on moved), its presence in each
 * environment and, for a stack node, against its parent and main (cached on what they read). A
 * failure makes only that branch, or that one check, unreadable; a mirror that can't be listed,
 * the repo. A branch whose mirror tip isn't its tracked head waits for tracking (`head-moved`).
 */
const readRepository = async (
  request: StatusRequest,
  repository: Repository,
  snapshot: StoreSnapshot,
): Promise<RepositoryReads> => {
  const mirrorPath = request.mirrorPathOf(repository.id);
  const environmentBranches = repository.environments.map(({ branch }) => branch);
  const members = snapshot.members.filter(({ repositoryId }) => repositoryId === repository.id);
  const memberNames = new Set(members.map(({ branchName }) => branchName));
  const toRead = snapshot.branches.filter(
    (branch) =>
      branch.repositoryId === repository.id &&
      (branch.deletedAt === null || memberNames.has(branch.name)),
  );
  const pullRequests = snapshot.pullRequests.filter(
    ({ repositoryId }) => repositoryId === repository.id,
  );
  const stackNodes = members.filter(({ role }) => role === "stack");
  const reads: RepositoryReads = {
    changeSets: [],
    readings: [],
    carried: [],
    stackAnswers: [],
    activity: [],
    problems: [],
    branches: toRead.length,
    changeSetsComputed: 0,
    changeSetsReused: 0,
    presenceComputed: 0,
    presenceReused: 0,
  };

  let listing: MirrorBranch[];
  try {
    listing = await listMirrorBranches(mirrorPath);
  } catch {
    request.signal?.throwIfAborted();
    reads.problems.push({
      repositoryId: repository.id,
      branchName: null,
      against: null,
      detail: NO_MIRROR,
    });
    for (const branch of toRead) {
      const base = { repositoryId: repository.id, branchName: branch.name };
      reads.changeSets.push({ ...base, state: "unreadable", detail: NO_MIRROR });
      for (const { environment } of repository.environments) {
        reads.readings.push({ ...base, environment, state: "unreadable", detail: NO_MIRROR });
      }
    }
    for (const node of stackNodes) {
      for (const againstBranch of stackTargets(node, members)) {
        reads.stackAnswers.push({
          repositoryId: repository.id,
          branchName: node.branchName,
          againstBranch,
          state: "unreadable",
          detail: NO_MIRROR,
        });
      }
    }
    return reads;
  }

  const tipOf = new Map(listing.map(({ name, sha }) => [name, sha]));
  const trackedNames = new Set(toRead.map(({ name }) => name));
  reads.activity = listing
    .filter(({ name }) => trackedNames.has(name))
    .map(({ name, committedAt, authorName }) => ({
      repositoryId: repository.id,
      branchName: name,
      lastCommitAt: committedAt,
      lastAuthor: authorName,
    }));
  const tips = environmentTipsText(listing, environmentBranches);
  const allStackTargets = new Set(stackNodes.flatMap((node) => stackTargets(node, members)));
  const readTips = new Set([...environmentBranches, ...allStackTargets]);
  const trackedByName = new Map(
    snapshot.branches
      .filter(({ repositoryId }) => repositoryId === repository.id)
      .map((branch) => [branch.name, branch]),
  );
  const filedChangeSets: Array<[string, { key: string; commits: ChangeSet["commits"] }]> = [];
  const filedPresence: Array<[string, CachedPresence]> = [];
  const usedPresenceKeys = new Set<string>();

  // One problem per missing environment branch, not one per branch checked against it.
  const missingEnvironmentBranches = new Set(
    environmentBranches.filter((branch) => !tipOf.has(branch)),
  );
  for (const against of missingEnvironmentBranches) {
    reads.problems.push({
      repositoryId: repository.id,
      branchName: null,
      against,
      detail: NOT_IN_MIRROR,
    });
  }

  // Branches a run reads only once a feature targets them with this branch as its `main`.
  const carriedEnvironments = (branchName: string): Set<string> => {
    const featureIds = new Set(
      members
        .filter((each) => each.branchName === branchName && each.role === "main")
        .map(({ featureId }) => featureId),
    );
    const targeted = snapshot.features.filter(
      ({ id, state }) => featureIds.has(id) && state !== "archived",
    );
    return new Set(
      repository.environments
        .filter(({ environment }) =>
          targeted.some(({ targetEnvironments }) => isTargeted(targetEnvironments, environment)),
        )
        .map(({ environment }) => environment),
    );
  };

  /** The cache entry key, what the answer depends on, and the answer, read or reused. */
  interface PresenceAnswer {
    entryKey: string;
    entry: CachedPresence;
  }

  const presenceFor = async (
    branch: TrackedBranch,
    changeSet: ChangeSet,
    environment: string,
    against: string,
    tip: string,
  ): Promise<PresenceAnswer> => {
    const entryKey = JSON.stringify([repository.id, branch.name, environment, against]);
    usedPresenceKeys.add(entryKey);
    const key = JSON.stringify([
      request.gitVersion,
      mirrorPath,
      changeSetContent(changeSet),
      against,
      tip,
      squashInputs(pullRequests, branch.name, against),
    ]);
    const hit = request.presenceCache?.entries.get(entryKey);
    if (hit?.key === key) {
      reads.presenceReused += 1;
      return { entryKey, entry: hit };
    }
    const presenceRequest: BranchPresenceRequest = {
      database: request.database,
      mirrorPath,
      repositoryId: repository.id,
      branch: branch.name,
      headSha: branch.headSha,
      forkPointSha: branch.forkPointSha,
      environmentBranches,
      gitVersion: request.gitVersion,
      at: request.now,
      environment,
      environmentBranch: against,
      platform: request.platform,
    };
    const presence = await findBranchPresence(presenceRequest, changeSet, tip);
    reads.presenceComputed += 1;
    const entry = { key, presence };
    filedPresence.push([entryKey, entry]);
    return { entryKey, entry };
  };

  // Read once per answer and kept beside it, since it depends on the same things.
  const carriedFor = async (
    answer: PresenceAnswer,
    changeSet: ChangeSet,
    tip: string,
  ): Promise<EnvironmentStatusCommit[]> => {
    if (answer.entry.carried !== undefined) {
      return answer.entry.carried;
    }
    const carried = await readCarriedCommits(mirrorPath, changeSet, tip, {
      platform: request.platform,
    });
    filedPresence.push([answer.entryKey, { ...answer.entry, carried }]);
    return carried;
  };

  const unreadableBranch = (branch: TrackedBranch, detail: string): void => {
    const base = { repositoryId: repository.id, branchName: branch.name };
    reads.problems.push({ ...base, against: null, detail });
    reads.changeSets.push({ ...base, state: "unreadable", detail });
    for (const { environment } of repository.environments) {
      reads.readings.push({ ...base, environment, state: "unreadable", detail });
    }
  };

  // Sequential branches: a status run shouldn't take every core, and they share the mirror.
  /* eslint-disable no-await-in-loop */
  for (const branch of toRead) {
    request.signal?.throwIfAborted();
    const base = { repositoryId: repository.id, branchName: branch.name };
    // Its stored change set and fork point are for the old head: `in` could be false. A deleted
    // branch pushed again counts too.
    const listedTip = tipOf.get(branch.name);
    if (listedTip !== undefined && listedTip !== branch.headSha) {
      unreadableBranch(branch, HEAD_MOVED);
      continue;
    }
    const changeSetKey = changeSetCacheKey({
      gitVersion: request.gitVersion,
      mirrorPath,
      environmentBranches,
      tips,
      headSha: branch.headSha,
      forkPointSha: branch.forkPointSha,
    });
    const entryKey = branchKey(repository.id, branch.name);
    const hit = request.changeSetCache?.entries.get(entryKey);
    let changeSet: ChangeSet | undefined;
    if (hit?.key === changeSetKey && branch.forkPointSha !== null) {
      reads.changeSetsReused += 1;
      changeSet = {
        repositoryId: repository.id,
        branch: branch.name,
        headSha: branch.headSha,
        forkPointSha: branch.forkPointSha,
        commits: [...hit.commits],
      };
    } else {
      try {
        changeSet = await computeChangeSet({
          database: request.database,
          mirrorPath,
          repositoryId: repository.id,
          branch: branch.name,
          headSha: branch.headSha,
          forkPointSha: branch.forkPointSha,
          environmentBranches,
          gitVersion: request.gitVersion,
          at: request.now,
          platform: request.platform,
        });
        reads.changeSetsComputed += 1;
        filedChangeSets.push([entryKey, { key: changeSetKey, commits: changeSet.commits }]);
      } catch (error) {
        request.signal?.throwIfAborted();
        unreadableBranch(branch, failureDetail(error));
        continue;
      }
    }
    reads.changeSets.push({ ...base, state: "read", changeSet });
    const carriedIn = carriedEnvironments(branch.name);
    for (const { environment, branch: environmentBranch } of repository.environments) {
      const tip = tipOf.get(environmentBranch);
      if (tip === undefined) {
        reads.readings.push({ ...base, environment, state: "unreadable", detail: NOT_IN_MIRROR });
        continue;
      }
      let answer: PresenceAnswer;
      try {
        answer = await presenceFor(branch, changeSet, environment, environmentBranch, tip);
      } catch (error) {
        request.signal?.throwIfAborted();
        const detail = failureDetail(error);
        reads.problems.push({ ...base, against: environmentBranch, detail });
        reads.readings.push({ ...base, environment, state: "unreadable", detail });
        continue;
      }
      const { presence } = answer.entry;
      reads.readings.push({ ...base, environment, state: "read", changeSet, presence });
      // Only where it isn't all there: a branch fully in brings nothing a merge would add.
      if (
        carriedIn.has(environment) &&
        (presence.overall === "some" || presence.overall === "none")
      ) {
        try {
          const commits = await carriedFor(answer, changeSet, tip);
          reads.carried.push({ ...base, environment, commits });
        } catch (error) {
          request.signal?.throwIfAborted();
          reads.problems.push({
            ...base,
            against: environmentBranch,
            detail: failureDetail(error),
          });
        }
      }
    }
  }

  const readChangeSets = new Map(
    reads.changeSets.flatMap((each) =>
      each.state === "read" ? [[each.branchName, each.changeSet] as const] : [],
    ),
  );
  for (const node of stackNodes) {
    const branch = toRead.find(({ name }) => name === node.branchName);
    const changeSet = readChangeSets.get(node.branchName);
    for (const againstBranch of stackTargets(node, members)) {
      request.signal?.throwIfAborted();
      const base = { repositoryId: repository.id, branchName: node.branchName, againstBranch };
      if (branch === undefined || changeSet === undefined) {
        const found = reads.changeSets.find((each) => each.branchName === node.branchName);
        const detail = found?.state === "unreadable" ? found.detail : "not-tracked";
        reads.stackAnswers.push({ ...base, state: "unreadable", detail });
        continue;
      }
      // A deleted target is gone from the mirror listing; its stored head is what it held.
      const target = trackedByName.get(againstBranch);
      const deleted = target !== undefined && target.deletedAt !== null;
      const tip = deleted ? target?.headSha : tipOf.get(againstBranch);
      if (deleted && tip === "") {
        continue;
      }
      try {
        if (tip === undefined) {
          throw new EnvironmentBranchUnreadableError(repository.id, againstBranch, {
            reason: NOT_IN_MIRROR,
          });
        }
        const { entry } = await presenceFor(
          branch,
          changeSet,
          STACK_CHECK_LABEL,
          againstBranch,
          tip,
        );
        reads.stackAnswers.push({ ...base, state: "read", overall: entry.presence.overall });
      } catch (error) {
        request.signal?.throwIfAborted();
        // The stored head can be gone after a gc: then nothing is known, and nothing is wrong.
        if (deleted) {
          continue;
        }
        const detail = failureDetail(error);
        reads.problems.push({
          repositoryId: repository.id,
          branchName: node.branchName,
          against: againstBranch,
          detail,
        });
        reads.stackAnswers.push({ ...base, state: "unreadable", detail });
      }
    }
  }

  // Filed only if no tip the run read moved meanwhile: an answer read against newer tips mustn't
  // be served under the older ones. Branch heads come from the store, and keys hold them.
  request.signal?.throwIfAborted();
  const filing = filedChangeSets.length > 0 || filedPresence.length > 0;
  const caching = request.changeSetCache !== undefined || request.presenceCache !== undefined;
  if (filing && caching) {
    let still = false;
    try {
      const relisted = await listMirrorBranches(mirrorPath);
      still = readTipsText(relisted, readTips) === readTipsText(listing, readTips);
    } catch {
      request.signal?.throwIfAborted();
    }
    request.signal?.throwIfAborted();
    if (still) {
      for (const [key, entry] of filedChangeSets) {
        request.changeSetCache?.entries.set(key, entry);
      }
      for (const [key, entry] of filedPresence) {
        request.presenceCache?.entries.set(key, entry);
      }
    }
  }
  /* eslint-enable no-await-in-loop */
  // Answers for branches or targets no longer read leave, so the cache stays the size of the repos.
  const presenceCache = request.presenceCache;
  if (presenceCache !== undefined) {
    const prefix = JSON.stringify([repository.id]).slice(0, -1);
    for (const key of [...presenceCache.entries.keys()]) {
      if (key.startsWith(`${prefix},`) && !usedPresenceKeys.has(key)) {
        presenceCache.entries.delete(key);
      }
    }
  }
  return reads;
};

// Repos removed or disabled since an earlier run leave the presence cache too.
const prunePresenceRepositories = (
  cache: PresenceCache,
  repositories: readonly Repository[],
): void => {
  const covered = new Set(repositories.map(({ id }) => id));
  for (const key of [...cache.entries.keys()]) {
    const [repositoryId] = JSON.parse(key) as [string];
    if (!covered.has(repositoryId)) {
      cache.entries.delete(key);
    }
  }
};

/**
 * Status of every feature not archived (docs/04 §4), with stacks (§6), copy drift (§5), cleanup
 * (§1), needs attention (§7) and auto `done` (spec 007 decision 2), each worked out per workspace
 * with only its repos and environments (spec 025). Git processes: one branch
 * listing per repo; per branch read, its change set unless cached; per branch and environment,
 * and per stack node and target, one presence check unless cached (each a fixed number of
 * processes, none per commit); per `main` and targeted environment it isn't all in, one bounded
 * graph read for carried commits and 2 more for their subjects when there are any, unless cached;
 * and one more listing per repo when it filed anything new in a cache.
 */
export const runStatus = async (request: StatusRequest): Promise<StatusResult> => {
  const { database, now } = request;
  const snapshot = readStore(database);
  const settings = readAppSettings(database);

  const changeSets: BranchChangeSetReading[] = [];
  const readings: MemberReading[] = [];
  const carriedCommits: CarriedReading[] = [];
  const stackAnswers: BranchPresenceAnswer[] = [];
  const activity: BranchActivity[] = [];
  const readProblems: StatusReadProblem[] = [];
  const counts: StatusCounts = {
    repositories: snapshot.repositories.length,
    features: 0,
    branches: 0,
    changeSetsComputed: 0,
    changeSetsReused: 0,
    presenceComputed: 0,
    presenceReused: 0,
    unreadable: 0,
  };
  // Sequential repos: a status run shouldn't take every core.
  /* eslint-disable no-await-in-loop */
  for (const repository of snapshot.repositories) {
    const reads = await readRepository(request, repository, snapshot);
    changeSets.push(...reads.changeSets);
    readings.push(...reads.readings);
    carriedCommits.push(...reads.carried);
    stackAnswers.push(...reads.stackAnswers);
    activity.push(...reads.activity);
    readProblems.push(...reads.problems);
    counts.branches += reads.branches;
    counts.changeSetsComputed += reads.changeSetsComputed;
    counts.changeSetsReused += reads.changeSetsReused;
    counts.presenceComputed += reads.presenceComputed;
    counts.presenceReused += reads.presenceReused;
  }
  /* eslint-enable no-await-in-loop */
  request.signal?.throwIfAborted();
  if (request.presenceCache !== undefined) {
    prunePresenceRepositories(request.presenceCache, snapshot.repositories);
  }
  counts.unreadable = readProblems.length;

  const { repositories, features, members, branches, pullRequests } = snapshot;
  const syncedFullNames = snapshot.syncedFullNames;
  const live = features.filter(({ state }) => state !== "archived");
  counts.features = live.length;
  const sourcePresence = readings.flatMap((each) => (each.state === "read" ? [each.presence] : []));
  // A feature is read only with its own workspace's repos and environments (spec 025).
  const shareOf = (workspaceId: string): WorkspaceShare => ({
    repositories: repositories.filter((each) => each.workspaceId === workspaceId),
    environments: snapshot.environments.get(workspaceId) ?? [],
  });
  const shares = new Map(snapshot.workspaceIds.map((id) => [id, shareOf(id)]));

  const stackTrees: StackTree[] = [];
  const drift: CopyDrift[] = [];
  const statuses: FeatureStatus[] = [];
  for (const feature of live) {
    const { repositories: own, environments } =
      shares.get(feature.workspaceId) ?? shareOf(feature.workspaceId);
    const featureMembers = members.filter(({ featureId }) => featureId === feature.id);
    const trees = own
      .filter((repository) =>
        featureMembers.some(
          ({ repositoryId, role }) => repositoryId === repository.id && role === "stack",
        ),
      )
      .map((repository) => {
        const syncedFullName = syncedFullNames[repository.id];
        return stackTree({
          featureId: feature.id,
          repository,
          members: featureMembers,
          pullRequests,
          changeSets,
          presence: stackAnswers,
          branches,
          ...(syncedFullName === undefined ? {} : { syncedFullName }),
        });
      });
    const featureDrift = copyDrift({
      repositories: own,
      members: featureMembers,
      changeSets,
      sourcePresence,
    });
    stackTrees.push(...trees);
    drift.push(...featureDrift);
    statuses.push(
      featureStatus({
        feature,
        members: featureMembers,
        repositories: own,
        environments,
        readings,
        carriedCommits,
        pullRequests,
        // Keys carry no feature, so only this feature's trees may block it.
        blockedByStack: blockedByStack(trees, own),
        copyDrift: featureDrift,
        syncedFullNames,
      }),
    );
  }

  const openSuggestions = listSuggestions(database, { state: "open" });
  const workspaceLists: Record<string, WorkspaceStatusLists> = {};
  const stateChanges: FeatureStateChange[] = [];
  for (const workspaceId of snapshot.workspaceIds) {
    const share = shares.get(workspaceId) ?? shareOf(workspaceId);
    const covered = new Set(share.repositories.map(({ id }) => id));
    const inWorkspace = ({ repositoryId }: { repositoryId: string }): boolean =>
      covered.has(repositoryId);
    const ownFeatures = features.filter((each) => each.workspaceId === workspaceId);
    const ownIds = new Set(ownFeatures.map(({ id }) => id));
    const ownStatuses = statuses.filter(({ featureId }) => ownIds.has(featureId));
    const ownTrees = stackTrees.filter(({ featureId }) => ownIds.has(featureId));
    const ownMembers = members.filter(inWorkspace);
    const ownBranches = branches.filter(inWorkspace);
    const ownPullRequests = pullRequests.filter(inWorkspace);
    const ownActivity = activity.filter(inWorkspace);
    const cleanup = cleanupItems({
      repositories: share.repositories,
      branches: ownBranches,
      activity: ownActivity,
      readings: readings.filter(inWorkspace),
      pullRequests: ownPullRequests,
      members: ownMembers,
      features: ownFeatures,
      statuses: ownStatuses,
      now,
      staleAfterDays: settings.staleAfterDays,
      syncedFullNames,
    });
    const placed = new Set(ownMembers.map((each) => branchKey(each.repositoryId, each.branchName)));
    const attention = needsAttention({
      features: ownFeatures,
      statuses: ownStatuses,
      stackTrees: ownTrees,
      repositories: share.repositories,
      promotionOrder: share.environments,
      branches: ownBranches,
      pullRequests: ownPullRequests,
      changeSets: changeSets.flatMap((each) =>
        each.state === "read" && covered.has(each.repositoryId) ? [each.changeSet] : [],
      ),
      suggestions: openSuggestions.filter(inWorkspace),
      unassigned: ownBranches.filter(
        (each) => each.deletedAt === null && !placed.has(branchKey(each.repositoryId, each.name)),
      ),
      ...(request.reusedManualMembers === undefined
        ? {}
        : { reusedManualMembers: request.reusedManualMembers.filter(inWorkspace) }),
      memberFeatureIds: snapshot.memberFeatureIds,
      cleanup,
      now,
      staleAfterDays: settings.staleAfterDays,
      syncedFullNames,
    });
    workspaceLists[workspaceId] = { needsAttention: attention, cleanup };
    stateChanges.push(
      ...featureStateChanges({
        features: live
          .filter(({ id }) => ownIds.has(id))
          .map(({ id, state, doneAt }) => ({ id, state, doneAt })),
        statuses: ownStatuses,
        members: ownMembers,
        activity: ownActivity,
        pullRequests: ownPullRequests,
        stackTrees: ownTrees,
        repositories: share.repositories,
        now,
        doneAfterDays: settings.doneAfterDays,
        syncedFullNames,
      }),
    );
  }
  const lists = snapshot.workspaceIds.flatMap((id) => workspaceLists[id] ?? []);
  const lastActivityAt: Record<string, string | null> = {};
  for (const { id } of features) {
    const time = featureLastActivity({
      featureId: id,
      members,
      repositories,
      activity,
      pullRequests,
      syncedFullNames,
    });
    lastActivityAt[id] = time === null ? null : new Date(time).toISOString();
  }

  return {
    statuses,
    stackTrees,
    copyDrift: drift,
    needsAttention: lists.flatMap(({ needsAttention: items }) => items),
    cleanup: lists.flatMap(({ cleanup }) => cleanup),
    workspaces: workspaceLists,
    stateChanges,
    lastActivityAt,
    counts,
    readProblems,
  };
};
