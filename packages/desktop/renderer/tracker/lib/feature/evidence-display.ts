// PT lib/feature/evidence-display.ts, the part P3 T1 needs (attention-display uses the labels);
// `describeSuggestionTarget` comes with the feature screen (T3). The words moved to MESSAGES
// (trackerFeatureUi): EVIDENCE_KIND_LABELS → evidenceKindLabel, CONFIDENCE_LABELS → confidenceLabel.
import type { EvidenceConfidence, EvidenceKind } from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

/** The docs/04 §3 rules, in words. */
export const evidenceKindLabel = (kind: EvidenceKind, language: Language): string =>
  MESSAGES.trackerFeatureUi(language).evidenceKind(kind);

export const confidenceLabel = (confidence: EvidenceConfidence, language: Language): string =>
  MESSAGES.trackerFeatureUi(language).confidence(confidence);
