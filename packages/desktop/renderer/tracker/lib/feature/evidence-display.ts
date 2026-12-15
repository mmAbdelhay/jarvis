// PT lib/feature/evidence-display.ts. The words moved to MESSAGES (trackerFeatureUi):
// EVIDENCE_KIND_LABELS → evidenceKindLabel, CONFIDENCE_LABELS → confidenceLabel.
import type { EvidenceConfidence, EvidenceKind, OpenSuggestion } from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

/** The docs/04 §3 rules, in words. */
export const evidenceKindLabel = (kind: EvidenceKind, language: Language): string =>
  MESSAGES.trackerFeatureUi(language).evidenceKind(kind);

export const confidenceLabel = (confidence: EvidenceConfidence, language: Language): string =>
  MESSAGES.trackerFeatureUi(language).confidence(confidence);

/** Where accepting a suggestion would put its branch, seen from the feature shown. */
export const describeSuggestionTarget = (
  suggestion: OpenSuggestion,
  featureId: string,
  language: Language,
): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  if (suggestion.targetFeatureId === featureId) {
    return T.suggestionIntoThis;
  }
  if (suggestion.targetFeatureId !== null) {
    return T.suggestionInto(suggestion.targetFeatureId);
  }
  return suggestion.target.type === "branch"
    ? T.suggestionWithBranch(suggestion.target.branchName)
    : T.suggestionInto(suggestion.target.featureId);
};
