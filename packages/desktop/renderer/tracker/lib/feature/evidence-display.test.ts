// PT lib/feature/evidence-display.test.ts, with the Arabic beside PT's English.
import { describe, expect, it } from "vitest";
import type { EvidenceConfidence, EvidenceKind, OpenSuggestion } from "@jarvis/core/tracker";

import {
  confidenceLabel,
  describeSuggestionTarget,
  evidenceKindLabel,
} from "./evidence-display.js";

const suggestion = (overrides: Partial<OpenSuggestion> = {}): OpenSuggestion => ({
  id: 1,
  repositoryId: "repo-backend",
  branchName: "feature/login-fix",
  target: { type: "feature", featureId: "F-0001" },
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  kind: "same-pr-title",
  confidence: "medium",
  detail: "Same PR title",
  state: "open",
  createdAt: "2026-11-01T10:00:00.000Z",
  decidedAt: null,
  targetFeatureId: "F-0001",
  ...overrides,
});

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

describe("describeSuggestionTarget", () => {
  it("says a suggestion links into this feature", () => {
    expect(describeSuggestionTarget(suggestion(), "F-0001", "en")).toBe("into this feature");
  });

  it("says a suggestion takes a member to another feature", () => {
    expect(
      describeSuggestionTarget(suggestion({ targetFeatureId: "F-0009" }), "F-0001", "en"),
    ).toBe("into F-0009");
  });

  it("says a branch target in no feature yet", () => {
    expect(
      describeSuggestionTarget(
        suggestion({
          target: { type: "branch", repositoryId: "repo-backend", branchName: "feature/other" },
          targetFeatureId: null,
        }),
        "F-0001",
        "en",
      ),
    ).toBe("with feature/other, which is in no feature yet");
  });

  it("words each target in Arabic, the names isolated", () => {
    expect(describeSuggestionTarget(suggestion(), "F-0001", "ar")).not.toBe("into this feature");
    expect(
      describeSuggestionTarget(suggestion({ targetFeatureId: "F-0009" }), "F-0001", "ar"),
    ).toContain("\u2068F-0009\u2069");
    expect(
      describeSuggestionTarget(
        suggestion({
          target: { type: "branch", repositoryId: "repo-backend", branchName: "feature/other" },
          targetFeatureId: null,
        }),
        "F-0001",
        "ar",
      ),
    ).toContain("\u2068feature/other\u2069");
  });
});
