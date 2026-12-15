// PT lib/feature/evidence-display.test.ts, the part P3 T1 needs (attention-display uses the
// labels); `describeSuggestionTarget` and its cases come with the feature screen (T3).
import { describe, expect, it } from "vitest";
import type { EvidenceConfidence, EvidenceKind } from "@jarvis/core/tracker";

import { confidenceLabel, evidenceKindLabel } from "./evidence-display.js";

const KINDS: EvidenceKind[] = [
  "cherry-pick-trailer",
  "tracker-copy",
  "pr-base",
  "patch-id-overlap",
  "env-suffix-name",
  "same-pr-title",
  "pr-mention",
  "forked-from-feature-branch",
  "same-author-files",
  "cross-repo-pr-link",
  "cross-repo-branch-name",
  "cross-repo-pr-title",
  "cross-repo-author-time",
  "manual",
];
const CONFIDENCES: EvidenceConfidence[] = ["strong", "medium", "weak"];

describe("evidence kind labels", () => {
  it("words every kind", () => {
    for (const kind of KINDS) {
      expect(evidenceKindLabel(kind, "en")).toMatch(/\S/);
    }
    expect(evidenceKindLabel("same-pr-title", "en")).toBe("Same PR title");
  });

  it("words every kind and confidence in Arabic, never as the English", () => {
    for (const kind of KINDS) {
      expect(evidenceKindLabel(kind, "ar")).not.toBe(evidenceKindLabel(kind, "en"));
    }
    expect(CONFIDENCES.map((c) => confidenceLabel(c, "en"))).toEqual(["Strong", "Medium", "Weak"]);
    for (const confidence of CONFIDENCES) {
      expect(confidenceLabel(confidence, "ar")).not.toBe(confidenceLabel(confidence, "en"));
    }
  });
});
