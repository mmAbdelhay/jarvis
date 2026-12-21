// PT lib/feature/status-detail-display.ts. The words moved to MESSAGES (trackerFeatureUi):
// UNKNOWN_COMMIT_REASONS → unknownCommitReason. Jarvis adds `describeStatusReadError`: a status
// read that failed on a branch read says why (TrackerError.reason, notes.md P3 follow-up).
import type {
  CommitPresenceUnknownReason,
  CopyDrift,
  CopyDriftUnknown,
  EnvironmentStatusPresentCommit,
  EnvironmentStatusPullRequest,
  FeatureStatusReport,
  TrackerError,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";
import { flagLabel } from "../matrix/status-display.js";
import { shortSha } from "./feature-display.js";

type Language = "ar" | "en";

/** How presence found a commit in the environment branch. */
export const describeMatch = (
  commit: EnvironmentStatusPresentCommit,
  language: Language,
): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  const as = commit.environmentSha === undefined ? "" : T.matchAs(shortSha(commit.environmentSha));
  const paired =
    commit.pairedThrough === undefined ? "" : T.matchPaired(shortSha(commit.pairedThrough));
  switch (commit.matchedBy) {
    case "sha":
      return `${T.matchSha}${paired}`;
    case "patch-id":
      return `${T.matchPatchId}${as}${paired}`;
    case "pull-request":
      return `${commit.pullRequestNumber === undefined ? T.matchMergedPr : T.matchPr(commit.pullRequestNumber)}${paired}`;
    case "combined-diff":
      return `${T.matchCombined}${as}${paired}`;
  }
};

/** A status PR's flags in words; `review-pending` says whether changes were requested. */
export const describeStatusFlags = (
  pullRequest: EnvironmentStatusPullRequest,
  language: Language,
): string[] =>
  pullRequest.flags.map((flag) =>
    flag === "review-pending" && pullRequest.reviewPending === "changes-requested"
      ? MESSAGES.trackerFeatureUi(language).changesRequested
      : flagLabel(flag, language),
  );

export const unknownCommitReason = (
  reason: CommitPresenceUnknownReason,
  language: Language,
): string => MESSAGES.trackerFeatureUi(language).unknownCommitReason(reason);

const sameCopy = (first: CopyDrift, second: CopyDrift): boolean =>
  first.repositoryId === second.repositoryId &&
  first.environment === second.environment &&
  first.copyBranch === second.copyBranch;

/** The report's drift entries no repo part shows, so none goes unseen. */
export const copyDriftOutsideParts = (report: FeatureStatusReport): CopyDrift[] => {
  const shown = report.status.environments.flatMap((cell) =>
    cell.repositories.flatMap((part) => part.copyDrift),
  );
  return report.copyDrift.filter((drift) => !shown.some((each) => sameCopy(each, drift)));
};

/** Why a drift check made no claim. */
export const describeDriftUnknown = (unknown: CopyDriftUnknown, language: Language): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  const S = MESSAGES.trackerStatusUi(language);
  switch (unknown.reason) {
    case "unreadable":
      return unknown.detail === undefined
        ? S.unreadable(unknown.branchName)
        : S.unreadableWithDetail(unknown.branchName, unknown.detail);
    case "no-source":
      return T.driftNoSource(unknown.branchName);
    case "several-sources":
      return T.driftSeveralSources(unknown.branchName);
  }
};

/**
 * A failed status read in words: a missing change set or an unreadable environment branch says
 * why, as PT's CLI words its reason, then core's message, which names the branch; anything else
 * keeps core's message alone.
 */
export const describeStatusReadError = (error: TrackerError, language: Language): string =>
  error.reason === undefined
    ? error.message
    : MESSAGES.trackerFeatureUi(language).statusReadReason(error.reason, error.message);
