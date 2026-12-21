// One grouping run over every enabled repo: read the store and the mirrors, decide with `group`
// per workspace, then write the decisions in one transaction through the store's automatic paths.
import type { DatabaseSync } from "node:sqlite";

import {
  type AppSettings,
  branchKey,
  type BranchRef,
  buildEvidenceContext,
  canMergeAutomatically,
  type EvidenceBranch,
  type EvidenceCommit,
  type EvidenceFeature,
  evidenceFor,
  type Feature,
  type FeatureMember,
  group,
  type GroupingCounts,
  type GroupingSuggestion,
  type GroupPlan,
  isReusedName,
  type MergeFacts,
  type PullRequest,
  type Repository,
  type TrackedBranch,
} from "@jarvis/core/tracker";

import { computeChangeSet } from "../identity/change-set.js";
import { type CommitReadOptions, readCommits } from "../mirror/commit-reads.js";
import { listMirrorBranches, type MirrorBranch } from "../mirror/mirror-git.js";
import { readAppSettings } from "../settings/app-settings.js";
import {
  getMember,
  isManuallyUnlinked,
  listManualUnlinks,
  listMembers,
  listRepositoryMembers,
  type ManualUnlink,
  removeAutomaticMember,
  setAutomaticMember,
} from "../settings/feature-members.js";
import {
  applyAutomaticFeatureUpdate,
  createFeature,
  getFeature,
  listFeatures,
  mergeFeatures,
  resolveFeatureId,
} from "../settings/features.js";
import {
  listSuggestions,
  openSuggestion,
  withdrawSuggestion,
} from "../settings/grouping-suggestions.js";
import { listBranchEvidence } from "../settings/link-evidence.js";
import { listPullRequests } from "../settings/pull-requests.js";
import { getRepository, listRepositories } from "../settings/repositories.js";
import { getTrackedBranch, listTrackedBranches } from "../settings/tracked-branches.js";
import { inTransaction } from "../settings/transaction.js";
import {
  featureWorkspaceId,
  listWorkspaces,
  repositoryWorkspaceId,
} from "../settings/workspaces.js";

export interface GroupingRequest {
  database: DatabaseSync;
  /** Where a repo's mirror is; only read. */
  mirrorPathOf: (repositoryId: string) => string;
  /** Picks the patch-id cache scheme. */
  gitVersion: string;
  at: Date;
  signal?: AbortSignal;
  /** Runs inside the write transaction first; throwing writes nothing. */
  beforeWrite?: () => void;
  /** Change sets kept from earlier runs; the caller owns it (one per service). */
  changeSetCache?: ChangeSetCache;
  /** Jarvis: the host OS, from the entry point, for every timed git read (see `CommitReadOptions`). */
  platform?: NodeJS.Platform | undefined;
}

interface CachedChangeSet {
  /** Everything the change set depends on: repo, head, fork point, environment tips, git. */
  key: string;
  commits: EvidenceCommit[];
}

/** Per branch, the last change set computed and what it was computed from. */
export interface ChangeSetCache {
  entries: Map<string, CachedChangeSet>;
}

export const createChangeSetCache = (): ChangeSetCache => ({ entries: new Map() });

export type { GroupingCounts };

/**
 * `skipped` writes nothing: a repo was renamed, removed or disabled while the run read.
 * `reusedManualMembers`: manual members kept although their branch name was reused, to show.
 */
export type GroupingResult =
  | {
      outcome: "grouped";
      counts: GroupingCounts;
      reusedManualMembers: GroupPlan["reusedManualMembers"];
    }
  | { outcome: "skipped"; reason: "repository-changed"; counts: GroupingCounts };

interface GroupingSnapshot {
  /** In list order; each is grouped on its own (spec 025). */
  workspaceIds: string[];
  /** Every repo's workspace, disabled ones too, to split members and unlinks by. */
  repositoryWorkspaces: ReadonlyMap<string, string>;
  repositories: Repository[];
  branches: TrackedBranch[];
  pullRequests: PullRequest[];
  features: Feature[];
  /** Every repo's, disabled ones too: decision 2 counts them all, as `applyPlan` does. */
  members: FeatureMember[];
  /** Every repo's, for the same reason. */
  unlinks: ManualUnlink[];
  /** Copies "Send to" made: `env-copy` members with `tracker-copy` evidence for their feature. */
  trackerCopies: BranchRef[];
  suggestions: GroupingSuggestion[];
  settings: AppSettings;
}

const emptyCounts = (): GroupingCounts => ({
  created: 0,
  placed: 0,
  merged: 0,
  removed: 0,
  refreshed: 0,
  suggested: 0,
  withdrawn: 0,
  refused: 0,
  skippedBranches: 0,
});

// Every enabled repo at once: cross-repo evidence needs the others' branches and PRs.
const readSnapshot = (database: DatabaseSync): GroupingSnapshot => {
  const everyRepository = listRepositories(database);
  const repositories = everyRepository.filter(({ enabled }) => enabled);
  const covered = new Set(repositories.map(({ id }) => id));
  const members = everyRepository.flatMap(({ id }) => listRepositoryMembers(database, id));
  return {
    workspaceIds: listWorkspaces(database).map(({ id }) => id),
    repositoryWorkspaces: new Map(everyRepository.map(({ id, workspaceId }) => [id, workspaceId])),
    repositories,
    branches: repositories.flatMap(({ id }) =>
      listTrackedBranches(database, id, { includeDeleted: true }),
    ),
    pullRequests: repositories.flatMap(({ id }) => listPullRequests(database, id)),
    features: listFeatures(database, { includeArchived: true }),
    members,
    unlinks: everyRepository.flatMap(({ id }) => listManualUnlinks(database, id)),
    trackerCopies: members
      .filter(
        (member) =>
          member.role === "env-copy" &&
          listBranchEvidence(database, member).some(
            ({ kind, featureId }) => kind === "tracker-copy" && featureId === member.featureId,
          ),
      )
      .map(({ repositoryId, branchName }) => ({ repositoryId, branchName })),
    suggestions: listSuggestions(database).filter(({ repositoryId }) => covered.has(repositoryId)),
    settings: readAppSettings(database),
  };
};

interface EvidenceReads {
  branches: EvidenceBranch[];
  /** Active branches with no change set. */
  skipped: number;
  /** Branches whose change set or author emails couldn't be read, deleted ones included. */
  unread: BranchRef[];
}

const compareNames = (first: string, second: string): number =>
  first < second ? -1 : first > second ? 1 : 0;

/** The environment branches' tips in a mirror listing, as one text for `changeSetCacheKey`. */
export const environmentTipsText = (
  listing: readonly MirrorBranch[],
  environmentBranches: readonly string[],
): string => {
  const wanted = new Set(environmentBranches);
  return JSON.stringify(
    listing
      .filter(({ name }) => wanted.has(name))
      .map(({ name, sha }) => [name, sha] as const)
      .toSorted(([first], [second]) => compareNames(first, second)),
  );
};

export interface ChangeSetCacheKeyParts {
  gitVersion: string;
  mirrorPath: string;
  environmentBranches: readonly string[];
  /** From `environmentTipsText`. */
  tips: string;
  headSha: string;
  forkPointSha: string | null;
}

/** Everything a branch's change set depends on; grouping and status share entries under it. */
export const changeSetCacheKey = (parts: ChangeSetCacheKeyParts): string =>
  JSON.stringify([
    parts.gitVersion,
    parts.mirrorPath,
    parts.environmentBranches,
    parts.tips,
    parts.headSha,
    parts.forkPointSha,
  ]);

// The environment branches' tips as one text; undefined when the mirror can't list them.
const readEnvironmentTips = async (
  mirrorPath: string,
  environmentBranches: readonly string[],
): Promise<string | undefined> => {
  try {
    return environmentTipsText(await listMirrorBranches(mirrorPath), environmentBranches);
  } catch {
    return undefined;
  }
};

/**
 * Change sets one branch at a time (patch-ids come from the store's cache, whole change sets from
 * `changeSetCache` when nothing they depend on moved), then each repo's author emails in one
 * batched read. A branch whose change set can't be read gets null and is counted if active.
 * Changed files aren't read: the weak same-author-files rule stays silent.
 */
const readEvidenceBranches = async (
  request: GroupingRequest,
  snapshot: GroupingSnapshot,
): Promise<EvidenceReads> => {
  const cache = request.changeSetCache;
  const branches: EvidenceBranch[] = [];
  const unread: BranchRef[] = [];
  let skipped = 0;
  for (const repository of snapshot.repositories) {
    const mirrorPath = request.mirrorPathOf(repository.id);
    const environmentBranches = repository.environments.map(({ branch }) => branch);
    const tracked = snapshot.branches.filter(({ repositoryId }) => repositoryId === repository.id);
    // Sequential repos and branches: a sync shouldn't take every core.
    /* eslint-disable no-await-in-loop */
    const tips =
      cache === undefined || tracked.length === 0
        ? undefined
        : await readEnvironmentTips(mirrorPath, environmentBranches);
    const computed: Array<[string, CachedChangeSet]> = [];
    const ownBranches: EvidenceBranch[] = [];
    for (const branch of tracked) {
      request.signal?.throwIfAborted();
      const entryKey = branchKey(repository.id, branch.name);
      const key =
        tips === undefined
          ? undefined
          : changeSetCacheKey({
              gitVersion: request.gitVersion,
              mirrorPath,
              environmentBranches,
              tips,
              headSha: branch.headSha,
              forkPointSha: branch.forkPointSha,
            });
      const hit = key === undefined ? undefined : cache?.entries.get(entryKey);
      let commits = hit !== undefined && hit.key === key ? hit.commits : null;
      if (commits === null) {
        try {
          const changeSet = await computeChangeSet({
            database: request.database,
            mirrorPath,
            repositoryId: repository.id,
            branch: branch.name,
            headSha: branch.headSha,
            forkPointSha: branch.forkPointSha,
            environmentBranches,
            gitVersion: request.gitVersion,
            at: request.at,
            platform: request.platform,
          });
          commits = changeSet.commits;
          if (key !== undefined) {
            computed.push([entryKey, { key, commits }]);
          }
        } catch {
          request.signal?.throwIfAborted();
          // One unreadable branch mustn't cost the others their grouping.
          unread.push({ repositoryId: repository.id, branchName: branch.name });
          if (branch.deletedAt === null) {
            skipped += 1;
          }
        }
      }
      ownBranches.push({ ...branch, commits });
    }
    // Filed only if the tips didn't move meanwhile: a change set read against newer tips mustn't
    // be served under the older ones.
    if (
      cache !== undefined &&
      computed.length > 0 &&
      (await readEnvironmentTips(mirrorPath, environmentBranches)) === tips
    ) {
      for (const [entryKey, entry] of computed) {
        cache.entries.set(entryKey, entry);
      }
    }
    if (cache !== undefined) {
      pruneCache(cache, repository.id, tracked);
    }
    const shas = ownBranches.flatMap(({ commits }) =>
      (commits ?? []).filter(({ origin }) => origin === "commit").map(({ sha }) => sha),
    );
    const emails = await readAuthorEmails(mirrorPath, shas, { platform: request.platform });
    /* eslint-enable no-await-in-loop */
    if (emails === undefined) {
      for (const branch of ownBranches.filter(({ commits }) => commits !== null)) {
        unread.push({ repositoryId: repository.id, branchName: branch.name });
      }
    }
    branches.push(
      ...ownBranches.map((branch) =>
        branch.commits === null || emails === undefined || emails.size === 0
          ? branch
          : {
              ...branch,
              commits: branch.commits.map((commit) => {
                const authorEmail = emails.get(commit.sha);
                return authorEmail === undefined ? commit : { ...commit, authorEmail };
              }),
            },
      ),
    );
  }
  if (cache !== undefined) {
    pruneRepositories(cache, snapshot.repositories);
  }
  return { branches, skipped, unread };
};

// Repos removed or disabled since an earlier run leave the cache too.
const pruneRepositories = (cache: ChangeSetCache, repositories: readonly Repository[]): void => {
  const covered = new Set(repositories.map(({ id }) => id));
  for (const entryKey of [...cache.entries.keys()]) {
    if (!covered.has(entryKey.slice(0, entryKey.indexOf("\u0000")))) {
      cache.entries.delete(entryKey);
    }
  }
};

// Branches no longer tracked in the repo leave the cache, so it stays the size of the repos.
const pruneCache = (
  cache: ChangeSetCache,
  repositoryId: string,
  tracked: readonly TrackedBranch[],
): void => {
  const kept = new Set(tracked.map(({ name }) => branchKey(repositoryId, name)));
  const prefix = branchKey(repositoryId, "");
  for (const entryKey of [...cache.entries.keys()]) {
    if (entryKey.startsWith(prefix) && !kept.has(entryKey)) {
      cache.entries.delete(entryKey);
    }
  }
};

// Only the weak author rules read these, so a failed read (undefined) leaves them out.
const readAuthorEmails = async (
  mirrorPath: string,
  shas: readonly string[],
  options: CommitReadOptions,
): Promise<Map<string, string> | undefined> => {
  try {
    const { commits } = await readCommits(mirrorPath, shas, options);
    return new Map(
      [...commits.values()].flatMap(({ sha, authorEmail, messageOmitted }) =>
        authorEmail === "" || messageOmitted ? [] : [[sha, authorEmail] as const],
      ),
    );
  } catch {
    return undefined;
  }
};

/**
 * Features as evidence sees them: members of the covered repos only, without members of an earlier
 * branch of the same name.
 */
const evidenceFeatures = (
  snapshot: GroupingSnapshot,
  branches: ReadonlyMap<string, EvidenceBranch>,
): EvidenceFeature[] => {
  const covered = new Set(snapshot.repositories.map(({ id }) => id));
  return snapshot.features.map(({ id }) => ({
    id,
    members: snapshot.members.filter((member) => {
      const branch = branches.get(branchKey(member.repositoryId, member.branchName));
      return (
        member.featureId === id &&
        covered.has(member.repositoryId) &&
        !(member.source === "auto" && branch !== undefined && isReusedName(member, branch))
      );
    }),
  }));
};

/** One workspace's share of the snapshot and the evidence reads: rules never see another's. */
const workspacePart = (
  snapshot: GroupingSnapshot,
  reads: EvidenceReads,
  workspaceId: string,
): { snapshot: GroupingSnapshot; branches: EvidenceBranch[]; unread: BranchRef[] } => {
  const inWorkspace = ({ repositoryId }: { repositoryId: string }): boolean =>
    snapshot.repositoryWorkspaces.get(repositoryId) === workspaceId;
  return {
    snapshot: {
      ...snapshot,
      repositories: snapshot.repositories.filter((each) => each.workspaceId === workspaceId),
      branches: snapshot.branches.filter(inWorkspace),
      pullRequests: snapshot.pullRequests.filter(inWorkspace),
      features: snapshot.features.filter((each) => each.workspaceId === workspaceId),
      members: snapshot.members.filter(inWorkspace),
      unlinks: snapshot.unlinks.filter(inWorkspace),
      trackerCopies: snapshot.trackerCopies.filter(inWorkspace),
      suggestions: snapshot.suggestions.filter(inWorkspace),
    },
    branches: reads.branches.filter(inWorkspace),
    unread: reads.unread.filter(inWorkspace),
  };
};

/** One workspace's plan, decided with only its repos, branches, PRs, features and evidence. */
const planWorkspace = (
  snapshot: GroupingSnapshot,
  branches: readonly EvidenceBranch[],
  unread: readonly BranchRef[],
): GroupPlan => {
  const byKey = new Map(
    branches.map((branch) => [branchKey(branch.repositoryId, branch.name), branch]),
  );
  const context = buildEvidenceContext({
    repositories: snapshot.repositories,
    branches,
    pullRequests: snapshot.pullRequests,
    features: evidenceFeatures(snapshot, byKey),
    settings: snapshot.settings,
  });
  return group({
    repositories: snapshot.repositories,
    branches,
    pullRequests: snapshot.pullRequests,
    features: snapshot.features,
    members: snapshot.members,
    unlinks: snapshot.unlinks,
    suggestions: snapshot.suggestions,
    findings: branches.flatMap((branch) => evidenceFor(branch, context)),
    unreadBranches: unread,
    trackerCopies: snapshot.trackerCopies,
    settings: snapshot.settings,
  });
};

// Workspaces share nothing, so their plans apply one after another in a single write.
const joinPlans = (plans: readonly GroupPlan[]): GroupPlan => ({
  removals: plans.flatMap(({ removals }) => removals),
  reusedManualMembers: plans.flatMap(({ reusedManualMembers }) => reusedManualMembers),
  newFeatures: plans.flatMap(({ newFeatures }) => newFeatures),
  merges: plans.flatMap(({ merges }) => merges),
  placements: plans.flatMap(({ placements }) => placements),
  refreshes: plans.flatMap(({ refreshes }) => refreshes),
  suggestions: plans.flatMap(({ suggestions }) => suggestions),
  withdrawals: plans.flatMap(({ withdrawals }) => withdrawals),
});

const sameRepositories = (database: DatabaseSync, repositories: readonly Repository[]): boolean =>
  repositories.every((repository) => {
    const current = getRepository(database, repository.id);
    return (
      current?.enabled === true &&
      current.owner === repository.owner &&
      current.name === repository.name
    );
  });

const pairKey = (first: string, second: string): string => [first, second].sort().join("\u0000");

const hasManualMember = (database: DatabaseSync, featureId: string): boolean =>
  listMembers(database, featureId).some(({ source }) => source === "manual");

// Decision 2's member facts from the store as it is now, not as the run read it.
const storedMergeFacts = (database: DatabaseSync): MergeFacts => ({
  hasManual: (id) => hasManualMember(database, id),
  hasUnlinkedMember: (memberFeatureId, otherFeatureId) =>
    listMembers(database, memberFeatureId).some((member) =>
      isManuallyUnlinked(database, member, otherFeatureId),
    ),
});

// Never before the branch was first seen: an earlier link would read as a reused name next run.
const linkTime = (database: DatabaseSync, branch: BranchRef, at: Date): Date => {
  const tracked = getTrackedBranch(database, branch.repositoryId, branch.branchName);
  const seen = Date.parse(tracked?.firstSeenAt ?? "");
  return Number.isNaN(seen) || seen <= at.getTime() ? at : new Date(seen);
};

/** The plan only holds repos read in the same transaction, so a missing one is a broken invariant. */
const requireRepositoryWorkspace = (database: DatabaseSync, repositoryId: string): string => {
  const workspaceId = repositoryWorkspaceId(database, repositoryId);
  if (workspaceId === undefined) {
    throw new Error(`Grouping planned a feature for repository ${repositoryId}, which is gone.`);
  }
  return workspaceId;
};

/** The branch's repo and the suggested feature or branch are in two workspaces. */
const suggestionCrossesWorkspaces = (
  database: DatabaseSync,
  suggestion: GroupPlan["suggestions"][number],
): boolean => {
  const { target } = suggestion;
  const featureId =
    target.type === "feature" ? resolveFeatureId(database, target.featureId) : undefined;
  const targetWorkspace =
    target.type === "feature"
      ? featureId === undefined
        ? undefined
        : featureWorkspaceId(database, featureId)
      : repositoryWorkspaceId(database, target.repositoryId);
  const branchWorkspace = repositoryWorkspaceId(database, suggestion.repositoryId);
  return (
    targetWorkspace !== undefined &&
    branchWorkspace !== undefined &&
    targetWorkspace !== branchWorkspace
  );
};

/**
 * Applies a plan, re-checking what the store's automatic paths don't: a new feature's branch is
 * still unplaced, a merge still fits decision 2 (unlinks included) and its branch is still an
 * automatic main, a placement doesn't go into a feature archived since, and a refresh doesn't land
 * on a feature merged since. Nothing crosses workspaces: such a merge or placement is refused and
 * such a suggestion isn't stored, so one run never throws on it. Exported for its tests: plans are
 * made per workspace, so a run never reaches those refusals.
 */
export const applyPlan = (database: DatabaseSync, plan: GroupPlan, at: Date): GroupingCounts => {
  const counts = emptyCounts();
  for (const removal of plan.removals) {
    if (removeAutomaticMember(database, removal)) {
      counts.removed += 1;
    } else {
      counts.refused += 1;
    }
  }
  for (const id of plan.withdrawals) {
    if (withdrawSuggestion(database, id)) {
      counts.withdrawn += 1;
    }
  }

  const created = new Map<string, string>();
  for (const planned of plan.newFeatures) {
    if (getMember(database, planned.main.repositoryId, planned.main.branchName) !== undefined) {
      counts.refused += 1;
      continue;
    }
    const feature = createFeature(
      database,
      {
        source: "auto",
        title: planned.title,
        kind: planned.kind,
        kindGuessed: planned.kindGuessed,
        originBase: planned.originBase,
        // In its main branch's workspace, the one whose plan made it.
        workspaceId: requireRepositoryWorkspace(database, planned.main.repositoryId),
      },
      at,
    );
    setAutomaticMember(
      database,
      { ...planned.main, featureId: feature.id, role: "main" },
      linkTime(database, planned.main, at),
    );
    created.set(planned.key, feature.id);
    counts.created += 1;
  }

  const refusedMerges = new Set<string>();
  for (const merge of plan.merges) {
    const survivorId = resolveFeatureId(database, merge.survivorId);
    const mergedId = resolveFeatureId(database, merge.mergedId);
    if (survivorId !== undefined && survivorId === mergedId) {
      continue;
    }
    const member = getMember(database, merge.branch.repositoryId, merge.branch.branchName);
    const memberFeature =
      member === undefined ? undefined : resolveFeatureId(database, member.featureId);
    const survivor = survivorId === undefined ? undefined : getFeature(database, survivorId);
    const merged = mergedId === undefined ? undefined : getFeature(database, mergedId);
    const otherFeature = memberFeature === survivor?.id ? merged : survivor;
    if (
      survivor === undefined ||
      merged === undefined ||
      otherFeature === undefined ||
      member?.source !== "auto" ||
      member.role !== "main" ||
      (memberFeature !== survivor.id && memberFeature !== merged.id) ||
      isManuallyUnlinked(database, merge.branch, otherFeature.id) ||
      !canMergeAutomatically(survivor, merged, storedMergeFacts(database)) ||
      // A safety net: plans are per workspace, and the store refuses a crossing merge.
      featureWorkspaceId(database, survivor.id) !== featureWorkspaceId(database, merged.id)
    ) {
      refusedMerges.add(pairKey(merge.survivorId, merge.mergedId));
      counts.refused += 1;
      continue;
    }
    mergeFeatures(database, survivor.id, merged.id, at);
    counts.merged += 1;
  }

  for (const placement of plan.placements) {
    const planned =
      placement.feature.type === "new"
        ? created.get(placement.feature.key)
        : placement.feature.featureId;
    const featureId = planned === undefined ? undefined : resolveFeatureId(database, planned);
    const current = getMember(database, placement.repositoryId, placement.branchName);
    const target = featureId === undefined ? undefined : getFeature(database, featureId);
    if (
      target === undefined ||
      (placement.mergedFrom !== null &&
        planned !== undefined &&
        refusedMerges.has(pairKey(placement.mergedFrom, planned))) ||
      (target.state === "archived" && current?.featureId !== target.id)
    ) {
      counts.refused += 1;
      continue;
    }
    const outcome = setAutomaticMember(
      database,
      {
        repositoryId: placement.repositoryId,
        branchName: placement.branchName,
        featureId: target.id,
        role: placement.role,
        forEnvironment: placement.forEnvironment,
        sourceBranch: placement.sourceBranch,
        parentBranch: placement.parentBranch,
      },
      linkTime(database, placement, at),
      placement.evidence === null ? undefined : { source: "auto", ...placement.evidence },
    );
    if (outcome.outcome === "linked") {
      counts.placed += 1;
    } else if (outcome.outcome === "refused") {
      counts.refused += 1;
    }
  }

  for (const { featureId, ...update } of plan.refreshes) {
    // Merged away since the reads: the update describes that feature, not its survivor.
    if (resolveFeatureId(database, featureId) !== featureId) {
      counts.refused += 1;
      continue;
    }
    const before = getFeature(database, featureId);
    const after = applyAutomaticFeatureUpdate(database, featureId, update, at);
    if (
      before !== undefined &&
      after !== undefined &&
      (after.title !== before.title ||
        after.kind !== before.kind ||
        after.kindGuessed !== before.kindGuessed)
    ) {
      counts.refreshed += 1;
    }
  }

  for (const planned of plan.suggestions) {
    // A safety net: plans are per workspace, and accepting a crossing would mix two.
    if (suggestionCrossesWorkspaces(database, planned)) {
      continue;
    }
    const result = openSuggestion(database, planned, at);
    if (result.outcome === "opened" && result.raised) {
      counts.suggested += 1;
    }
  }
  return counts;
};

/**
 * Groups every enabled repo's tracked branches (docs/04 §3): reads the store, change sets and
 * stored PRs, decides with `group` once per workspace, and writes it all in one transaction.
 * Local writes only.
 */
export const runGrouping = async (request: GroupingRequest): Promise<GroupingResult> => {
  const { database } = request;
  const snapshot = readSnapshot(database);
  const reads = await readEvidenceBranches(request, snapshot);
  const { skipped } = reads;
  const plan = joinPlans(
    snapshot.workspaceIds.map((workspaceId) => {
      const part = workspacePart(snapshot, reads, workspaceId);
      return planWorkspace(part.snapshot, part.branches, part.unread);
    }),
  );
  request.signal?.throwIfAborted();
  return inTransaction(database, (): GroupingResult => {
    request.beforeWrite?.();
    if (!sameRepositories(database, snapshot.repositories)) {
      return {
        outcome: "skipped",
        reason: "repository-changed",
        counts: { ...emptyCounts(), skippedBranches: skipped },
      };
    }
    const counts = applyPlan(database, plan, request.at);
    return {
      outcome: "grouped",
      counts: { ...counts, skippedBranches: skipped },
      reusedManualMembers: plan.reusedManualMembers,
    };
  });
};
