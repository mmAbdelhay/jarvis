// PT lib/feature/stack-display.ts, the read part. The words moved to MESSAGES (trackerFeatureUi):
// ON_MAIN_LABELS → onMainLabel, COLLAPSE_LABELS → collapseLabel.
// canMergeNext, mergeNextKey, rebaseKey and describeStackPlanError are the stack actions' (P4 T6):
// merge next (which core plans as a retarget only, when the PR must move first) and rebase.
import type {
  StackCollapse,
  StackEnvironmentWarning,
  StackMerge,
  StackPresence,
  StackProblem,
  StackRebase,
  StackTree,
  TrackerError,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";
import { countCommits } from "../matrix/status-display.js";

type Language = "ar" | "en";

export const onMainLabel = (presence: StackPresence, language: Language): string =>
  MESSAGES.trackerFeatureUi(language).onMain(presence);

export const collapseLabel = (collapse: StackCollapse, language: Language): string =>
  MESSAGES.trackerFeatureUi(language).collapse(collapse);

export const describeDepth = (depth: number | null, language: Language): string =>
  MESSAGES.trackerFeatureUi(language).depth(depth);

export const describeMerged = (merged: StackMerge | null, language: Language): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  if (merged === null) {
    return T.notMerged;
  }
  return merged.by === "pull-request" ? T.mergedByPr(merged.pullRequestNumber) : T.mergedByPresence;
};

export const describeRebase = (rebase: StackRebase, language: Language): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  return rebase.reason === "parent-squashed"
    ? T.rebaseSquashed(rebase.pullRequestNumber)
    : T.rebaseMoved(countCommits(rebase.missingParentCommits.length, language));
};

export const describeProblem = (problem: StackProblem, language: Language): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  if (problem.kind === "cycle") {
    return T.problemCycle(problem.branches);
  }
  return problem.parentBranch === null
    ? T.problemNoParent(problem.branchName)
    : T.problemNotMember(problem.branchName, problem.parentBranch);
};

export const describeWarning = (warning: StackEnvironmentWarning, language: Language): string =>
  // Name the environment only when its branch is called something else, avoiding "dev (dev)".
  MESSAGES.trackerFeatureUi(language).stackWarning(
    warning.headRef,
    warning.pullRequestNumber,
    warning.state,
    warning.environmentBranch,
    warning.environmentBranch === warning.environment ? null : warning.environment,
  );

/**
 * Whether the stack panel offers "Merge next": a node is left in merge order. Whether it can go
 * now (or needs a retarget first) is core's call when planning, which says why it can't.
 */
export const canMergeNext = (tree: Pick<StackTree, "mergeOrder">): boolean =>
  tree.mergeOrder.length > 0;

/** The keys a stack plan is planned and its error kept under: one per repo, one per node. */
export const mergeNextKey = (repositoryId: string): string => `merge-next:${repositoryId}`;

export const rebaseKey = (repositoryId: string, branch: string): string =>
  `rebase:${repositoryId}:${branch}`;

/** A failed stack plan in plain words, next to its button; nothing was planned. */
export const describeStackPlanError = (
  action: "merge" | "rebase",
  error: TrackerError,
  language: Language,
): string =>
  MESSAGES.trackerFeatureUi(language).stackPlanFailed(
    action,
    error.kind === "service-closed" ? undefined : error.message,
  );
