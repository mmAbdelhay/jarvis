// PT lib/attention/attention-display.test.ts. The words moved to MESSAGES (trackerAttentionUi),
// so each function takes the language last; the English cases are PT's, unchanged.
import { describe, expect, it } from "vitest";
import type { NeedsAttentionItem } from "@jarvis/core/tracker";

import {
  attentionItem,
  commit,
  emptyFeatureAttention,
  suggestion,
} from "../../__fixtures__/fake-tracker.js";
import {
  describeAttentionCount,
  describeAttentionFacts,
  describeSuggestion,
  describeSuggestionAction,
  describeSuggestionError,
  describeSuggestionEvidence,
  groupByRank,
  itemSuggestions,
  RELOAD_ON_ERROR,
  rankHeading,
  suggestionDetailBesides,
} from "./attention-display.js";

const ranked = (rank: number, detail: string): NeedsAttentionItem => ({
  ...attentionItem(detail),
  rank,
});

describe("rank headings", () => {
  it("names every docs/04 §7 rank, 1 to 11, plainly", () => {
    expect(Array.from({ length: 11 }, (_, i) => rankHeading(i + 1, "en"))).toEqual([
      "Partly in an environment",
      "PR problems",
      "Blocked by an incomplete stack",
      "Copies behind their source",
      "Repos out of the configured order",
      "Couldn't be told",
      "In a later environment, missing from an earlier one",
      "Suggestions, unassigned branches, reused members and empty features",
      "Missing for too long",
      "Repos out of step",
      "Ready for cleanup",
    ]);
  });

  it("falls back to the number for a rank it does not know", () => {
    expect(rankHeading(42, "en")).toBe("Rank 42");
  });

  it("has an Arabic heading for every rank, in Arabic digits for the fallback", () => {
    const ar = Array.from({ length: 11 }, (_, i) => rankHeading(i + 1, "ar"));
    const en = Array.from({ length: 11 }, (_, i) => rankHeading(i + 1, "en"));
    expect(new Set(ar).size).toBe(11);
    for (const [i, heading] of ar.entries()) {
      expect(heading).not.toBe(en[i]);
    }
    expect(rankHeading(42, "ar")).toContain("٤٢");
  });
});

describe("grouping by rank", () => {
  it("keeps the order core gave, groups and items alike", () => {
    const groups = groupByRank(
      [ranked(2, "a"), ranked(2, "b"), ranked(8, "c"), ranked(11, "d")],
      "en",
    );

    expect(groups.map((group) => [group.rank, group.heading])).toEqual([
      [2, "PR problems"],
      [8, "Suggestions, unassigned branches, reused members and empty features"],
      [11, "Ready for cleanup"],
    ]);
    expect(groups[0]?.items.map((item) => item.detail)).toEqual(["a", "b"]);
  });

  it("puts a later item of a rank seen before into that rank’s first group", () => {
    const groups = groupByRank([ranked(8, "a"), ranked(2, "b"), ranked(8, "c")], "en");

    expect(groups.map((group) => group.rank)).toEqual([8, 2]);
    expect(groups[0]?.items.map((item) => item.detail)).toEqual(["a", "c"]);
  });

  it("gives no groups for no items", () => {
    expect(groupByRank([], "en")).toEqual([]);
  });
});

describe("the attention count", () => {
  it("reads as items, singular and plural, and a dash when unknown", () => {
    expect(describeAttentionCount(0, "en")).toBe("0 items need attention");
    expect(describeAttentionCount(1, "en")).toBe("1 item needs attention");
    expect(describeAttentionCount(30, "en")).toBe("30 items need attention");
    expect(describeAttentionCount(null, "en")).toBe("– items need attention");
  });

  it("counts in Arabic with the dual and plural forms and Arabic digits", () => {
    expect(describeAttentionCount(1, "ar")).toBe("عنصر واحد يحتاج إلى انتباه");
    expect(describeAttentionCount(2, "ar")).toBe("عنصران يحتاجان إلى انتباه");
    expect(describeAttentionCount(3, "ar")).toBe("٣ عناصر تحتاج إلى انتباه");
    expect(describeAttentionCount(30, "ar")).toBe("٣٠ عنصرًا تحتاج إلى انتباه");
    expect(describeAttentionCount(0, "ar")).toBe("لا عناصر تحتاج إلى انتباه");
    expect(describeAttentionCount(null, "ar")).toBe("– عناصر تحتاج إلى انتباه");
  });
});

describe("per-kind facts", () => {
  const base = attentionItem("detail");

  it("adds nothing for partial, whose detail already counts the commits", () => {
    const item: NeedsAttentionItem = {
      ...base,
      rank: 1,
      kind: "partial",
      missingCommits: [commit("a", "one"), commit("b", "two")],
      presentCount: 3,
    };
    expect(describeAttentionFacts(item, "en")).toBeNull();
  });

  it("names only the PR title for a PR problem, since the detail has the number and flags", () => {
    const item: NeedsAttentionItem = {
      ...base,
      rank: 2,
      kind: "pull-request-problem",
      pullRequest: {
        number: 42,
        title: "Release",
        url: "https://example.invalid/42",
        headRef: "dev",
        flags: ["conflict", "checks-failing"],
      },
    };
    expect(describeAttentionFacts(item, "en")).toBe("Release");
  });

  it("names the status of a promotion gap that is not plain missing", () => {
    const gap: NeedsAttentionItem = {
      ...base,
      rank: 7,
      kind: "promotion-gap",
      environment: "uat",
      status: "partial",
      inEnvironments: ["master"],
    };
    expect(describeAttentionFacts(gap, "en")).toBe("uat: Partly in");
    expect(describeAttentionFacts({ ...gap, status: "missing" }, "en")).toBeNull();
  });

  it("repeats nothing core’s detail already says", () => {
    const drift = {
      repositoryId: "repo-backend",
      environment: "uat",
      copyBranch: "uat-copy",
      sourceBranch: "feature/login",
      behind: [commit("a", "one")],
      onlyOnCopy: [],
      unknownCommits: [],
    };
    const repositories = {
      inRepositoryIds: ["repo-portal"],
      behindRepositoryIds: ["repo-backend"],
    };
    const items: NeedsAttentionItem[] = [
      { ...base, rank: 4, kind: "copy-drift", drift },
      { ...base, rank: 5, kind: "repo-order", ...repositories },
      { ...base, rank: 10, kind: "out-of-step", ...repositories },
      { ...base, rank: 9, kind: "missing-too-long", since: "2026-09-01T00:00:00Z", days: 3 },
      { ...base, rank: 11, kind: "cleanup", branches: [] },
      base,
    ];
    expect(items.map((item) => describeAttentionFacts(item, "en"))).toEqual(items.map(() => null));
  });

  it("adds nothing for an empty feature, whose detail names it and both ways out", () => {
    expect(describeAttentionFacts(emptyFeatureAttention(), "en")).toBeNull();
  });

  it("heads an empty feature under rank 8 with the other grouping items", () => {
    expect(groupByRank([emptyFeatureAttention()], "en").map((group) => group.heading)).toEqual([
      "Suggestions, unassigned branches, reused members and empty features",
    ]);
  });

  it("words the merge order and a branch with no suggestions, in Arabic too", () => {
    const blocked = {
      ...base,
      rank: 3,
      kind: "blocked-by-stack",
      mergeOrder: ["feature/a", "feature/b"],
    } as NeedsAttentionItem;
    const unassigned = {
      ...base,
      rank: 8,
      kind: "unassigned",
      suggestions: [],
    } as NeedsAttentionItem;
    expect(describeAttentionFacts(blocked, "en")).toBe("Merge order: feature/a → feature/b");
    expect(describeAttentionFacts(unassigned, "en")).toBe("No suggestions");
    expect(describeAttentionFacts(blocked, "ar")).toContain("feature/a");
    expect(describeAttentionFacts(blocked, "ar")).not.toContain("Merge order");
    expect(describeAttentionFacts(unassigned, "ar")).not.toBe("No suggestions");
    expect(
      describeAttentionFacts({ ...blocked, mergeOrder: [] } as NeedsAttentionItem, "en"),
    ).toBeNull();
  });
});

describe("suggestions", () => {
  it("says where accepting would put the branch", () => {
    expect(describeSuggestion(suggestion(), "en")).toBe("into F-0001 as main");
    expect(
      describeSuggestion(
        suggestion({
          target: { type: "branch", repositoryId: "repo-backend", branchName: "feature/other" },
        }),
        "en",
      ),
    ).toBe("with feature/other as main");
  });

  it("names the branch and target on each action button", () => {
    expect(describeSuggestionAction("accept", suggestion(), "en")).toBe(
      "Accept: feature/orphan into F-0001 as main",
    );
    expect(describeSuggestionAction("dismiss", suggestion(), "en")).toBe(
      "Dismiss: feature/orphan into F-0001 as main",
    );
  });

  it("names the evidence kind and confidence once", () => {
    expect(describeSuggestionEvidence(suggestion(), "en")).toBe("Same PR title · Medium");
  });

  it("drops a suggestion detail that repeats the item detail", () => {
    const own = suggestion();
    expect(suggestionDetailBesides(own, "Same PR title as feature/login")).toBeNull();
    expect(suggestionDetailBesides(own, "feature/orphan is in no feature")).toBe(
      "Same PR title as feature/login",
    );
  });

  it("finds the suggestions an item carries", () => {
    const own = suggestion({ id: 3 });
    expect(itemSuggestions({ ...attentionItem("x"), kind: "suggestion", suggestion: own })).toEqual(
      [own],
    );
    expect(itemSuggestions(attentionItem("x"))).toEqual([]);
  });

  it("says a vanished suggestion is gone, and only claims a reload that worked", () => {
    const gone = { kind: "not-found" as const, message: "No suggestion 7." };
    expect(describeSuggestionError("dismiss", gone, true, "en")).toBe(
      "This suggestion is gone; the list was reloaded.",
    );
    expect(describeSuggestionError("dismiss", gone, false, "en")).toBe("This suggestion is gone.");
  });

  it("puts the core message in plain words for other failures", () => {
    expect(
      describeSuggestionError(
        "accept",
        { kind: "conflict", message: "Suggestion 7 was already dismissed." },
        true,
        "en",
      ),
    ).toBe("Couldn't accept: Suggestion 7 was already dismissed. The list was reloaded.");
    expect(
      describeSuggestionError("dismiss", { kind: "other", message: "disk full" }, false, "en"),
    ).toBe("Couldn't dismiss: disk full");
    expect(
      describeSuggestionError("accept", { kind: "service-closed", message: "closed" }, false, "en"),
    ).toBe("Couldn't accept: the tracker is closed.");
  });

  it("reloads on not-found and conflict only", () => {
    expect([...RELOAD_ON_ERROR].sort()).toEqual(["conflict", "not-found"]);
  });

  it("words every suggestion line in Arabic, keeping the branch and feature names", () => {
    const action = describeSuggestionAction("accept", suggestion(), "ar");
    expect(action).toContain("feature/orphan");
    expect(action).toContain("F-0001");
    expect(action).not.toContain("Accept");
    expect(describeSuggestionEvidence(suggestion(), "ar")).not.toContain("Same PR title");
    const failed = describeSuggestionError(
      "dismiss",
      { kind: "other", message: "disk full" },
      true,
      "ar",
    );
    expect(failed).toContain("disk full");
    expect(failed).not.toContain("Couldn't");
  });
});
