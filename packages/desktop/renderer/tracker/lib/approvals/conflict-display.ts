// PT lib/approvals/conflict-display.ts. The picks are PT's as they were; the words moved to
// MESSAGES (trackerApprovalsUi), so every function that returns text takes the language last.
import type { ActionConflictSummary, TrackerError } from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";
import { shortSha } from "./approval-display.js";

type Language = "ar" | "en";

/** "2 commits left to pick after it" or null when the conflicted pick was the last. */
export const describeRemainingPicks = (
  conflict: Pick<ActionConflictSummary, "remainingPicks">,
  language: Language,
): string | null => {
  const count = conflict.remainingPicks.length;
  if (count === 0) {
    return null;
  }
  return MESSAGES.trackerApprovalsUi(language).remainingPicks(count);
};

/** "Cherry-picking c0ffee1 onto feature/login--dev conflicts." */
export const describeConflictedPick = (
  conflict: Pick<ActionConflictSummary, "conflictSha" | "copyBranch">,
  language: Language,
): string =>
  MESSAGES.trackerApprovalsUi(language).conflictedPick(
    shortSha(conflict.conflictSha, language),
    conflict.copyBranch,
  );

/** The open conflicts of one action, oldest first as core lists them. */
export const conflictsOfAction = <Conflict extends ActionConflictSummary>(
  conflicts: readonly Conflict[],
  actionId: string,
): Conflict[] => conflicts.filter((conflict) => conflict.actionId === actionId);

/** The open conflicts of a feature's copies in one environment, for its panel on feature detail. */
export const conflictsInEnvironment = <Conflict extends ActionConflictSummary>(
  conflicts: readonly Conflict[],
  featureId: string,
  environment: string,
): Conflict[] =>
  conflicts.filter(
    (conflict) => conflict.featureId === featureId && conflict.environment === environment,
  );

/** A failed continue plan in plain words; nothing was planned. Core's message says why. */
export const describeContinueError = (error: TrackerError, language: Language): string =>
  MESSAGES.trackerApprovalsUi(language).continueFailed(
    error.kind === "service-closed" ? undefined : error.message,
  );

/** A failed abort in plain words; nothing was aborted. */
export const describeAbortError = (error: TrackerError, language: Language): string =>
  MESSAGES.trackerApprovalsUi(language).abortFailed(
    error.kind === "service-closed" ? undefined : error.message,
  );
