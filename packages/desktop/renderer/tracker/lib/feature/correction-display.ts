// PT lib/feature/correction-display.ts. The words moved to MESSAGES (trackerFeatureUi).
import type { HoldReleaseResult, TrackerError, UnlinkResult } from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

export type CorrectionAction = "edit" | "hold" | "release" | "unlink" | "link" | "archive";

/** A failed local correction in plain words; `reloaded` says whether the page was read again. */
export const describeCorrectionError = (
  action: CorrectionAction,
  error: TrackerError,
  reloaded: boolean,
  language: Language,
): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  if (error.kind === "service-closed") {
    return T.correctionClosed(action);
  }
  if (error.kind === "not-found" && (error.entity === undefined || error.entity === "feature")) {
    return T.correctionGone(action, reloaded);
  }
  return T.correctionFailed(action, error.message, reloaded);
};

/** The live region's line after an unlink; says so when the branch wasn't in the feature. */
export const describeUnlink = (
  branchName: string,
  featureId: string,
  result: UnlinkResult,
  language: Language,
): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  return result.removed ? T.unlinked(branchName, featureId) : T.unlinkedGone(branchName, featureId);
};

/** The live region's line after a release; says so when there was no hold to release. */
export const describeRelease = (
  environment: string,
  result: HoldReleaseResult,
  language: Language,
): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  return result.released ? T.released(environment) : T.noHoldLeft(environment);
};
