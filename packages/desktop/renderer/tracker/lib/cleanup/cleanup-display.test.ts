// PT lib/cleanup/cleanup-display.test.ts. The words moved to MESSAGES (trackerCleanupUi), so
// each one is read through a language; the English cases are PT's, the Arabic ones Jarvis's.
import type { CleanupReason } from "@jarvis/core/tracker";
import { describe, expect, it } from "vitest";

import { cleanupItem } from "../../__fixtures__/compare-cleanup.js";

import {
  cleanupRowId,
  describeAuthor,
  describeIdleDays,
  describePullRequestNumbers,
  describeUnmergedCommits,
  filterByRepository,
  reasonDescription,
  reasonLabel,
  unknownValue,
} from "./cleanup-display.js";

const EVERY_REASON: CleanupReason[] = ["merged-everywhere", "inactive"];

describe("cleanup wording", () => {
  it("has plain words for each reason", () => {
    expect(EVERY_REASON.map((reason) => reasonLabel(reason, "en"))).toEqual([
      "Merged everywhere",
      "Inactive",
    ]);
    expect(reasonDescription("merged-everywhere", "en")).toBe(
      "All of its changes are in every environment branch of its repo",
    );
  });

  it("describes inactive with every part of its condition", () => {
    expect(reasonDescription("inactive", "en")).toBe(
      "No commit or PR activity past the stale threshold, no open PR from or into it, and not part of an active feature that has yet to reach one of its target environments",
    );
  });

  it("has Arabic words of its own for each reason", () => {
    for (const reason of EVERY_REASON) {
      expect(reasonLabel(reason, "ar")).not.toBe(reasonLabel(reason, "en"));
      expect(reasonDescription(reason, "ar")).not.toBe(reasonDescription(reason, "en"));
      expect(reasonLabel(reason, "ar")).not.toMatch(/[a-z]/u);
    }
  });

  it("reads nulls as unknown, never 0", () => {
    expect(unknownValue("en")).toBe("unknown");
    expect(describeIdleDays(null, "en")).toBe("unknown");
    expect(describeUnmergedCommits(null, "en")).toBe("unknown");
    expect(describeAuthor(null, "en")).toBe("unknown");
    expect(describeAuthor("  ", "en")).toBe("unknown");
    expect(describeIdleDays(null, "ar")).toBe(unknownValue("ar"));
    expect(unknownValue("ar")).not.toBe("unknown");
  });

  it("keeps real zeros and counts", () => {
    expect(describeIdleDays(0, "en")).toBe("0 days");
    expect(describeIdleDays(1, "en")).toBe("1 day");
    expect(describeIdleDays(45, "en")).toBe("45 days");
    expect(describeUnmergedCommits(0, "en")).toBe("0");
    expect(describeAuthor("Jane Doe", "en")).toBe("Jane Doe");
  });

  it("counts days and commits in Arabic digits with the Arabic noun forms", () => {
    expect(describeIdleDays(0, "ar")).toBe("٠ يوم");
    expect(describeIdleDays(1, "ar")).toBe("يوم واحد");
    expect(describeIdleDays(2, "ar")).toBe("يومان");
    expect(describeIdleDays(5, "ar")).toBe("٥ أيام");
    expect(describeIdleDays(45, "ar")).toBe("٤٥ يومًا");
    expect(describeUnmergedCommits(12, "ar")).toBe("١٢");
    expect(describeUnmergedCommits(0, "ar")).toBe("٠");
  });

  it("lists PR numbers, or none", () => {
    expect(describePullRequestNumbers([], "en")).toBe("none");
    expect(describePullRequestNumbers([12, 14], "en")).toBe("#12, #14");
    expect(describePullRequestNumbers([12, 14], "ar")).toBe("#١٢، #١٤");
    expect(describePullRequestNumbers([], "ar")).not.toBe("none");
  });
});

describe("cleanup rows", () => {
  it("keys a row by repo and branch", () => {
    expect(cleanupRowId({ repositoryId: "a", branchName: "b/c" })).not.toBe(
      cleanupRowId({ repositoryId: "a/b", branchName: "c" }),
    );
  });

  it("filters by repo id, all for none", () => {
    const items = [cleanupItem(), cleanupItem({ repositoryId: "repo-portal" })];
    expect(filterByRepository(items, "")).toHaveLength(2);
    expect(filterByRepository(items, "repo-portal")).toEqual([items[1]]);
  });
});
