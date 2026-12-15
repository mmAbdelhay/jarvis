// PT lib/feature/feature-display.ts. The words moved to MESSAGES (trackerFeatureUi, and the
// status words' held lines).
import type { TargetEnvironments } from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

/** Lists longer than this start closed. */
export const LONG_LIST = 5;

const FEATURE_ID = /^F-(\d+)$/i;

export const shortSha = (sha: string): string => sha.slice(0, 7);

export const describeTargets = (targets: TargetEnvironments, language: Language): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  if (targets === "all") {
    return T.targetsAll;
  }
  return targets.length === 0 ? T.targetsNone : T.targetList(targets);
};

/** Why the feature shown isn't the ref in the address; null when it is. Core reads F-1 as F-0001. */
export const describeReference = (
  reference: string,
  featureId: string,
  language: Language,
): string | null => {
  const T = MESSAGES.trackerFeatureUi(language);
  const trimmed = reference.trim();
  const wanted = FEATURE_ID.exec(trimmed)?.[1];
  const shown = FEATURE_ID.exec(featureId)?.[1];
  if (wanted !== undefined && shown !== undefined) {
    return Number(wanted) === Number(shown) ? null : T.referenceMerged(trimmed, featureId);
  }
  return trimmed === featureId ? null : T.referenceOpened(trimmed);
};

export const describeHold = (note: string, language: Language): string => {
  const T = MESSAGES.trackerStatusUi(language);
  return note.trim() === "" ? T.held : T.heldNote(note);
};

/** Short lists start open; empty and long ones start closed. */
export const defaultPanelOpen = (count: number): boolean => count > 0 && count <= LONG_LIST;
