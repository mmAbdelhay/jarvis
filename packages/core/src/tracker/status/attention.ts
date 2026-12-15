// Needs attention (docs/04 §7), on plain data.
import type {
  ChangeSet,
  CleanupItem,
  EnvironmentStatus,
  Feature,
  FeatureStatus,
  GroupingSuggestion,
  NeedsAttentionItem,
  NeedsAttentionKind,
  PullRequest,
  Repository,
  RepositoryEnvironmentStatus,
  ReusedManualMember,
  StackTree,
  TrackedBranch,
} from "../model.js";

import { isOwnHead, knownTime, wholeDays, DAY_MILLISECONDS } from "./activity.js";
import { branchKey, staleBranchKeys } from "./cleanup.js";
import { sameEnvironment } from "./environment-status.js";

/**
 * docs/04 §7 positions, renumbered for two choices: `repo-order` is item 8 moved up to just below
 * copy drift, and `unknown` sits below the confirmed problems (1-4 and that move-up) and above the
 * routine warnings, since it may hide a `partial` or a gap. Item 9, agent actions awaiting
 * approval, comes with M5 and will go on top.
 */
export const NEEDS_ATTENTION_RANK: Readonly<Record<NeedsAttentionKind, number>> = {
  partial: 1,
  "pull-request-problem": 2,
  "blocked-by-stack": 3,
  "copy-drift": 4,
  "repo-order": 5,
  unknown: 6,
  "promotion-gap": 7,
  suggestion: 8,
  unassigned: 8,
  "reused-manual-member": 8,
  "empty-feature": 8,
  "missing-too-long": 9,
  "out-of-step": 10,
  cleanup: 11,
};

const KIND_ORDER = Object.keys(NEEDS_ATTENTION_RANK) as NeedsAttentionKind[];

/** A definite gap: the change isn't there and nobody said "not yet" or "not here". */
const GAP: ReadonlySet<EnvironmentStatus> = new Set([
  "missing",
  "partial",
  "pr-open",
  "blocked-by-stack",
]);

export interface NeedsAttentionInput {
  /** Items of features listed here as `archived` are left out. */
  features: ReadonlyArray<Pick<Feature, "id" | "state">>;
  statuses: readonly FeatureStatus[];
  stackTrees?: readonly StackTree[];
  /** Every repo, in the repo list's order, with its configured `order`. */
  repositories: readonly Repository[];
  /** Environment names in promotion order; empty makes every environment independent. */
  promotionOrder: readonly string[];
  /** Tracked branches, for when a feature's main was first seen. */
  branches: readonly TrackedBranch[];
  pullRequests: readonly PullRequest[];
  /** Members' change sets, for the earliest author time of a main's work, where read. */
  changeSets?: readonly ChangeSet[];
  suggestions?: readonly GroupingSuggestion[];
  /** Active tracked branches in no feature. */
  unassigned?: readonly TrackedBranch[];
  reusedManualMembers?: readonly ReusedManualMember[];
  /**
   * Ids of features with any member, in any repo and deleted branches included; the other features
   * not archived are listed as empty. Left out, no feature is.
   */
  memberFeatureIds?: readonly string[];
  /** From `cleanupItems`: shown collapsed, and their branches left out of rank 8. */
  cleanup?: readonly CleanupItem[];
  now: Date;
  staleAfterDays: number;
  /** Repo id to the `owner/name` its last sync read, where known. */
  syncedFullNames?: Readonly<Record<string, string>>;
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

const byText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

// `F-0042` and `F-10000` compare by number; ids are at least four digits, so text would misorder.
const featureNumber = (id: string | null): number =>
  id === null ? Number.POSITIVE_INFINITY : Number.parseInt(id.slice(2), 10);

const pullNumber = (item: NeedsAttentionItem): number =>
  item.kind === "pull-request-problem"
    ? item.pullRequest.number
    : item.kind === "blocked-by-stack"
      ? item.warning.pullRequestNumber
      : item.kind === "suggestion"
        ? item.suggestion.id
        : 0;

const indexOrLast = (index: number): number => (index < 0 ? Number.POSITIVE_INFINITY : index);

// Distributes over the union, so each kind keeps its own fields; the rank comes from the kind.
type WithoutRank<Item> = Item extends unknown ? Omit<Item, "rank"> : never;
type Draft = WithoutRank<NeedsAttentionItem>;

/**
 * docs/04 §7 as a ranked list, worst first; within a rank by kind, feature number, repo list
 * order, promotion order, branch name and PR number, so the same facts always give the same list.
 * Archived features are left out.
 */
export const needsAttention = (input: NeedsAttentionInput): NeedsAttentionItem[] => {
  const archived = new Set(
    input.features.filter((each) => each.state === "archived").map((each) => each.id),
  );
  const repositoryById = new Map(input.repositories.map((each) => [each.id, each]));
  const label = (repositoryId: string): string =>
    repositoryById.get(repositoryId)?.label ?? repositoryId;
  const environmentIndex = (environment: string | null): number =>
    environment === null
      ? Number.POSITIVE_INFINITY
      : indexOrLast(input.promotionOrder.findIndex((each) => sameEnvironment(each, environment)));
  const stale = staleBranchKeys(input.cleanup ?? []);
  const drafts: Draft[] = [];

  const statuses = input.statuses.filter((each) => !archived.has(each.featureId));
  for (const status of statuses) {
    const cells = status.environments.flatMap((each) => each.repositories);
    for (const cell of cells) {
      drafts.push(...cellItems(status.featureId, cell, label));
    }
    const gaps = promotionGaps(status.featureId, cells, input.promotionOrder, label);
    drafts.push(
      ...gaps,
      ...missingTooLong(status.featureId, cells, gaps, input, label),
      ...outOfStep(status, repositoryById, label),
    );
  }

  for (const tree of input.stackTrees ?? []) {
    if (archived.has(tree.featureId)) {
      continue;
    }
    // Detached nodes leave the collapse blind to them, so a problem shows whatever it says.
    for (const problem of tree.problems) {
      drafts.push({
        kind: "unknown",
        about: "stack",
        featureId: tree.featureId,
        repositoryId: tree.repositoryId,
        environment: null,
        branchName: problem.kind === "cycle" ? (problem.branches[0] ?? null) : problem.branchName,
        detail:
          problem.kind === "cycle"
            ? `Stack parents form a cycle in ${label(tree.repositoryId)}: ${problem.branches.join(", ")}`
            : problem.parentBranch === null
              ? `${problem.branchName} has no stack parent in ${label(tree.repositoryId)}`
              : `${problem.branchName}'s stack parent ${problem.parentBranch} isn't a member in ${label(tree.repositoryId)}`,
        unknown: null,
        problem,
      });
    }
    // Only a stack known to be incomplete blocks; an unknown one with an environment PR may.
    if (tree.collapse === "complete") {
      continue;
    }
    for (const warning of tree.warnings) {
      const pullState = warning.state === "open" ? "is open" : "was merged";
      if (tree.collapse === "unknown") {
        drafts.push({
          kind: "unknown",
          about: "stack",
          featureId: tree.featureId,
          repositoryId: tree.repositoryId,
          environment: warning.environment,
          branchName: warning.headRef,
          detail: `Can't tell whether the stack is merged while PR #${warning.pullRequestNumber} from ${warning.headRef} into ${warning.environment} ${pullState}`,
          unknown: null,
          warning,
        });
        continue;
      }
      drafts.push({
        kind: "blocked-by-stack",
        featureId: tree.featureId,
        repositoryId: tree.repositoryId,
        environment: warning.environment,
        branchName: warning.headRef,
        detail: `PR #${warning.pullRequestNumber} from ${warning.headRef} into ${warning.environment} ${pullState} while its stack isn't merged`,
        warning,
        mergeOrder: [...tree.mergeOrder],
      });
    }
  }

  drafts.push(...groupingItems(input, stale, archived));

  if (input.cleanup !== undefined && input.cleanup.length > 0) {
    drafts.push({
      kind: "cleanup",
      featureId: null,
      repositoryId: null,
      environment: null,
      branchName: null,
      detail: `${input.cleanup.length} stale ${input.cleanup.length === 1 ? "branch" : "branches"} ready for cleanup`,
      branches: [...input.cleanup],
    });
  }

  const repositoryIndex = (id: string | null): number =>
    id === null
      ? Number.POSITIVE_INFINITY
      : indexOrLast(input.repositories.findIndex((each) => each.id === id));
  return drafts
    .map((draft) => ({ ...draft, rank: NEEDS_ATTENTION_RANK[draft.kind] }))
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        KIND_ORDER.indexOf(left.kind) - KIND_ORDER.indexOf(right.kind) ||
        compareNumbers(featureNumber(left.featureId), featureNumber(right.featureId)) ||
        compareNumbers(repositoryIndex(left.repositoryId), repositoryIndex(right.repositoryId)) ||
        compareNumbers(environmentIndex(left.environment), environmentIndex(right.environment)) ||
        byText(left.environment ?? "", right.environment ?? "") ||
        byText(left.branchName ?? "", right.branchName ?? "") ||
        pullNumber(left) - pullNumber(right),
    );
};

// Subtraction would give NaN for two Infinity keys (no feature, no repo), breaking the comparator.
const compareNumbers = (left: number, right: number): number =>
  left === right ? 0 : left < right ? -1 : 1;

/** Ranks 1, 2, 4 and 6: what one repo and environment shows by itself. */
const cellItems = (
  featureId: string,
  cell: RepositoryEnvironmentStatus,
  label: (repositoryId: string) => string,
): Draft[] => {
  const where = `${cell.environment} in ${label(cell.repositoryId)}`;
  const base = {
    featureId,
    repositoryId: cell.repositoryId,
    environment: cell.environment,
  };
  const drafts: Draft[] = [];
  if (cell.status === "partial") {
    const total =
      cell.presentCommits.length + cell.missingCommits.length + cell.unknownCommits.length;
    drafts.push({
      ...base,
      kind: "partial",
      branchName: null,
      detail: `${cell.missingCommits.length} of ${plural(total, "commit")} missing from ${where}`,
      missingCommits: [...cell.missingCommits],
      presentCount: cell.presentCommits.length,
    });
  }
  if (cell.status === "unknown") {
    drafts.push({
      ...base,
      kind: "unknown",
      about: "status",
      branchName: cell.unknown?.branchName ?? null,
      detail: `Can't tell whether it's in ${where}${cell.unknown === undefined ? "" : ` (${cell.unknown.reason})`}`,
      unknown: cell.unknown ?? null,
    });
  }
  // Like the roll-up: a PR left open after its change landed doesn't flag anything.
  if (cell.status !== "in") {
    for (const pull of cell.pullRequests) {
      const problems = [
        ...(pull.flags.includes("conflict") ? ["a conflict"] : []),
        ...(pull.flags.includes("checks-failing") ? ["failing checks"] : []),
      ];
      if (problems.length > 0) {
        drafts.push({
          ...base,
          kind: "pull-request-problem",
          branchName: pull.headRef,
          detail: `PR #${pull.number} into ${cell.environment} has ${problems.join(" and ")}`,
          pullRequest: pull,
        });
      }
    }
  }
  // A copy for an environment the feature doesn't aim at can't hold anything back.
  if (cell.status !== "not-targeted") {
    for (const drift of cell.copyDrift) {
      if (drift.behind.length > 0) {
        drafts.push({
          ...base,
          kind: "copy-drift",
          branchName: drift.copyBranch,
          detail: `${drift.copyBranch} is ${plural(drift.behind.length, "commit")} behind ${drift.sourceBranch ?? "its source"}`,
          drift,
        });
      } else if (drift.unknown !== undefined) {
        drafts.push({
          ...base,
          kind: "unknown",
          about: "copy-drift",
          branchName: drift.copyBranch,
          detail: `Can't tell whether ${drift.copyBranch} is behind ${drift.sourceBranch ?? "its source"} in ${where} (${drift.unknown.reason})`,
          unknown: drift.unknown,
          drift,
        });
      }
    }
  }
  return drafts;
};

/** Rank 7, per repo: a definite gap in an environment while a later one in promotion order is `in`. */
const promotionGaps = (
  featureId: string,
  cells: readonly RepositoryEnvironmentStatus[],
  promotionOrder: readonly string[],
  label: (repositoryId: string) => string,
): Draft[] => {
  const position = (environment: string): number =>
    promotionOrder.findIndex((each) => sameEnvironment(each, environment));
  const drafts: Draft[] = [];
  for (const cell of cells) {
    const at = position(cell.environment);
    if (at < 0 || !GAP.has(cell.status)) {
      continue;
    }
    const later = cells
      .filter(
        (each) =>
          each.repositoryId === cell.repositoryId &&
          each.status === "in" &&
          position(each.environment) > at,
      )
      .sort((left, right) => position(left.environment) - position(right.environment))
      .map((each) => each.environment);
    if (later.length > 0) {
      drafts.push({
        kind: "promotion-gap",
        featureId,
        repositoryId: cell.repositoryId,
        environment: cell.environment,
        branchName: null,
        detail: `In ${later.join(", ")} but not in ${cell.environment} in ${label(cell.repositoryId)}`,
        status: cell.status,
        inEnvironments: later,
      });
    }
  }
  return drafts;
};

/**
 * Rank 9: `missing` for longer than `staleAfterDays`, counted from the earliest known time the
 * work existed in that repo: a `main` member's first sighting, the creation of its first PR (of
 * its own repo, any state) or its change set's earliest author time. No known time means not old.
 * A gap already listed at rank 7 isn't repeated.
 */
const missingTooLong = (
  featureId: string,
  cells: readonly RepositoryEnvironmentStatus[],
  gaps: readonly Draft[],
  input: NeedsAttentionInput,
  label: (repositoryId: string) => string,
): Draft[] => {
  const drafts: Draft[] = [];
  for (const cell of cells) {
    if (
      cell.status !== "missing" ||
      gaps.some(
        (gap) =>
          gap.repositoryId === cell.repositoryId &&
          gap.environment !== null &&
          sameEnvironment(gap.environment, cell.environment),
      )
    ) {
      continue;
    }
    const repository = input.repositories.find((each) => each.id === cell.repositoryId);
    const times: number[] = [];
    for (const member of cell.members.filter((each) => each.role === "main")) {
      const branch = input.branches.find(
        (each) => each.repositoryId === member.repositoryId && each.name === member.branchName,
      );
      const firstSeen = knownTime(branch?.firstSeenAt);
      if (firstSeen !== null) {
        times.push(firstSeen);
      }
      for (const changeSet of input.changeSets ?? []) {
        if (
          changeSet.repositoryId === member.repositoryId &&
          changeSet.branch === member.branchName
        ) {
          for (const each of changeSet.commits) {
            const authored = knownTime(each.authoredAt);
            if (authored !== null) {
              times.push(authored);
            }
          }
        }
      }
      if (repository === undefined) {
        continue;
      }
      for (const pull of input.pullRequests) {
        const created = knownTime(pull.createdAt);
        if (
          created !== null &&
          pull.headRef === member.branchName &&
          isOwnHead(pull, repository, input.syncedFullNames?.[repository.id])
        ) {
          times.push(created);
        }
      }
    }
    if (times.length === 0) {
      continue;
    }
    const since = Math.min(...times);
    if (input.now.getTime() - since <= input.staleAfterDays * DAY_MILLISECONDS) {
      continue;
    }
    const days = wholeDays(since, input.now);
    drafts.push({
      kind: "missing-too-long",
      featureId,
      repositoryId: cell.repositoryId,
      environment: cell.environment,
      branchName: null,
      detail: `Missing from ${cell.environment} in ${label(cell.repositoryId)} for ${days} days`,
      since: new Date(since).toISOString(),
      days,
    });
  }
  return drafts;
};

/**
 * Ranks 5 and 10, per environment: some repos `in`, others with a definite gap. It breaks the
 * configured repo order (rank 5) when a repo with a higher `order` is `in` while one with a lower
 * `order` isn't; repos without an `order` never break it. Held, untargeted and unknown repos
 * aren't compared.
 */
const outOfStep = (
  status: FeatureStatus,
  repositoryById: ReadonlyMap<string, Repository>,
  label: (repositoryId: string) => string,
): Draft[] =>
  status.environments.flatMap((environment): Draft[] => {
    const inRepositories = environment.repositories.filter((each) => each.status === "in");
    const behind = environment.repositories.filter((each) => GAP.has(each.status));
    if (inRepositories.length === 0 || behind.length === 0) {
      return [];
    }
    const orderOf = (cell: RepositoryEnvironmentStatus): number | undefined =>
      repositoryById.get(cell.repositoryId)?.order;
    const breaksOrder = inRepositories.some((ahead) =>
      behind.some((late) => {
        const aheadOrder = orderOf(ahead);
        const lateOrder = orderOf(late);
        return aheadOrder !== undefined && lateOrder !== undefined && lateOrder < aheadOrder;
      }),
    );
    const names = (cells: readonly RepositoryEnvironmentStatus[]): string =>
      cells.map((each) => label(each.repositoryId)).join(", ");
    return [
      {
        kind: breaksOrder ? "repo-order" : "out-of-step",
        featureId: status.featureId,
        repositoryId: null,
        environment: environment.environment,
        branchName: null,
        detail: `In ${environment.environment} in ${names(inRepositories)} but not in ${names(behind)}${breaksOrder ? ", which goes first" : ""}`,
        inRepositoryIds: inRepositories.map((each) => each.repositoryId),
        behindRepositoryIds: behind.map((each) => each.repositoryId),
      },
    ];
  });

/**
 * Rank 8. Stale branches go to cleanup instead (spec scenario 8), with their suggestions that
 * target a branch. An unassigned branch's open suggestions ride on its item rather than being
 * listed twice. A feature with no members is kept, not archived (no unarchive yet), so it's named.
 */
const groupingItems = (
  input: NeedsAttentionInput,
  stale: ReadonlySet<string>,
  archived: ReadonlySet<string>,
): Draft[] => {
  const unassigned = (input.unassigned ?? []).filter(
    (each) => each.deletedAt === null && !stale.has(branchKey(each.repositoryId, each.name)),
  );
  const unassignedKeys = new Set(unassigned.map((each) => branchKey(each.repositoryId, each.name)));
  // A feature target still says where the work belongs; a branch target only builds a stale stack.
  const open = (input.suggestions ?? []).filter(
    (each) =>
      each.state === "open" &&
      (each.target.type === "feature" || !stale.has(branchKey(each.repositoryId, each.branchName))),
  );
  const drafts: Draft[] = [];
  for (const suggestion of open) {
    if (unassignedKeys.has(branchKey(suggestion.repositoryId, suggestion.branchName))) {
      continue;
    }
    drafts.push({
      kind: "suggestion",
      featureId: suggestion.target.type === "feature" ? suggestion.target.featureId : null,
      repositoryId: suggestion.repositoryId,
      environment: null,
      branchName: suggestion.branchName,
      detail: `Suggested for ${suggestion.branchName}: ${suggestion.detail}`,
      suggestion,
    });
  }
  for (const branch of unassigned) {
    const suggestions = open.filter(
      (each) => each.repositoryId === branch.repositoryId && each.branchName === branch.name,
    );
    drafts.push({
      kind: "unassigned",
      featureId: null,
      repositoryId: branch.repositoryId,
      environment: null,
      branchName: branch.name,
      detail: `${branch.name} is in no feature${suggestions.length > 0 ? ` (${plural(suggestions.length, "suggestion")})` : ""}`,
      branch,
      suggestions,
    });
  }
  for (const reused of input.reusedManualMembers ?? []) {
    if (archived.has(reused.featureId)) {
      continue;
    }
    drafts.push({
      kind: "reused-manual-member",
      featureId: reused.featureId,
      repositoryId: reused.repositoryId,
      environment: null,
      branchName: reused.branchName,
      detail: `Manual member ${reused.branchName} may now name newer work`,
    });
  }
  if (input.memberFeatureIds !== undefined) {
    const withMembers = new Set(input.memberFeatureIds);
    for (const feature of input.features) {
      if (!archived.has(feature.id) && !withMembers.has(feature.id)) {
        drafts.push({
          kind: "empty-feature",
          featureId: feature.id,
          repositoryId: null,
          environment: null,
          branchName: null,
          detail: `${feature.id} has no members: link a branch or archive it`,
        });
      }
    }
  }
  return drafts;
};
