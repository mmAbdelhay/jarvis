// PT lib/feature/stack-display.ts, the read part. The words moved to MESSAGES (trackerFeatureUi):
// ON_MAIN_LABELS → onMainLabel, COLLAPSE_LABELS → collapseLabel.
// P4: canMergeNext, mergeNextKey, rebaseKey and describeStackPlanError come with the stack
// actions (merge next, retarget, rebase).
import type {
  StackCollapse,
  StackEnvironmentWarning,
  StackMerge,
  StackPresence,
  StackProblem,
  StackRebase,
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
