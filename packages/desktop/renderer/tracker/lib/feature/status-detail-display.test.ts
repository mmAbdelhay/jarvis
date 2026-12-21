// PT lib/feature/status-detail-display.test.ts, plus the Jarvis-only status read error words
// (the P3 follow-up in notes.md: a change set or environment branch read's `reason`).
import { describe, expect, it } from "vitest";
import type { EnvironmentStatusPresentCommit } from "@jarvis/core/tracker";

import { richReport } from "../../__fixtures__/feature-fixtures.js";
import {
  copyDriftOutsideParts,
  describeDriftUnknown,
  describeMatch,
  describeStatusFlags,
  describeStatusReadError,
  unknownCommitReason,
} from "./status-detail-display.js";

const present = (
  overrides: Partial<EnvironmentStatusPresentCommit>,
): EnvironmentStatusPresentCommit => ({
  sha: "1111111aaaa",
  subject: "Add login",
  branchName: "feature/login",
  matchedBy: "sha",
  ...overrides,
});

describe("describeMatch", () => {
  it("words every way a commit was found", () => {
    expect(describeMatch(present({}), "en")).toBe("same SHA");
    expect(
      describeMatch(present({ matchedBy: "patch-id", environmentSha: "2222222bbbb" }), "en"),
    ).toBe("patch-id, as 2222222");
    expect(describeMatch(present({ matchedBy: "patch-id" }), "en")).toBe("patch-id");
    expect(describeMatch(present({ matchedBy: "pull-request", pullRequestNumber: 7 }), "en")).toBe(
      "PR #7",
    );
    expect(describeMatch(present({ matchedBy: "pull-request" }), "en")).toBe("a merged PR");
    expect(
      describeMatch(present({ matchedBy: "combined-diff", environmentSha: "3333333" }), "en"),
    ).toBe("combined diff, as 3333333");
  });

  it("adds the conflicted pick it was paired through", () => {
    expect(
      describeMatch(
        present({ matchedBy: "patch-id", environmentSha: "4444444", pairedThrough: "5555555cc" }),
        "en",
      ),
    ).toBe("patch-id, as 4444444, paired through 5555555");
  });

  it("words it in Arabic, keeping the SHAs", () => {
    const ar = describeMatch(
      present({ matchedBy: "patch-id", environmentSha: "4444444", pairedThrough: "5555555cc" }),
      "ar",
    );
    expect(ar).toContain("4444444");
    expect(ar).toContain("5555555");
    expect(ar).not.toContain("paired through");
    expect(describeMatch(present({}), "ar")).not.toBe("same SHA");
  });
});

describe("describeStatusFlags", () => {
  it("words a status PR’s flags, telling changes requested from no review yet", () => {
    expect(
      describeStatusFlags(
        {
          number: 1,
          title: "t",
          url: "u",
          headRef: "h",
          flags: ["draft", "review-pending"],
          reviewPending: "changes-requested",
        },
        "en",
      ),
    ).toEqual(["draft", "changes requested"]);
    expect(
      describeStatusFlags(
        {
          number: 1,
          title: "t",
          url: "u",
          headRef: "h",
          flags: ["review-pending"],
          reviewPending: "pending",
        },
        "en",
      ),
    ).toEqual(["review pending"]);
  });
});

describe("unknown reasons", () => {
  it("words commit and drift reasons", () => {
    expect(unknownCommitReason("empty-commit", "en")).toBe("empty commit");
    expect(unknownCommitReason("unmatched-merge-resolution", "en")).toBe(
      "merge resolution with no match",
    );
    expect(describeDriftUnknown({ reason: "no-source", branchName: "a-uat" }, "en")).toBe(
      "a-uat has no source branch and its repo has no main member",
    );
    expect(describeDriftUnknown({ reason: "several-sources", branchName: "a-uat" }, "en")).toBe(
      "a-uat has no source branch and its repo has several main members",
    );
    expect(
      describeDriftUnknown({ reason: "unreadable", branchName: "a", detail: "no-boundary" }, "en"),
    ).toBe("Couldn't read a (no-boundary)");
    expect(describeDriftUnknown({ reason: "unreadable", branchName: "a" }, "en")).toBe(
      "Couldn't read a",
    );
    expect(unknownCommitReason("empty-commit", "ar")).not.toBe("empty commit");
    expect(describeDriftUnknown({ reason: "no-source", branchName: "a-uat" }, "ar")).toContain(
      "⁨a-uat⁩",
    );
  });
});

describe("copyDriftOutsideParts", () => {
  it("keeps the report’s drift entries that no repo part lists", () => {
    const report = richReport();
    const shown = report.copyDrift[0];
    if (shown === undefined) throw new Error("the rich report has a drift");
    const sameCopyElsewhere = { ...shown, environment: "qa" };
    const otherRepository = { ...shown, repositoryId: "repo-portal" };
    const otherCopy = { ...shown, copyBranch: "feature/login-uat2" };

    expect(
      copyDriftOutsideParts({
        ...report,
        copyDrift: [shown, sameCopyElsewhere, otherRepository, otherCopy],
      }),
    ).toEqual([sameCopyElsewhere, otherRepository, otherCopy]);
    expect(copyDriftOutsideParts(report)).toEqual([]);
  });
});

// Jarvis: a status read that failed on a branch read says why, as PT's CLI words the reason.
describe("describeStatusReadError", () => {
  it("says a branch has no change set yet, and why", () => {
    expect(
      describeStatusReadError(
        {
          kind: "other",
          message: 'No change set for branch "x": no-boundary.',
          reason: "no-boundary",
        },
        "en",
      ),
    ).toBe(
      'No change set yet: no fork point was found, so its own commits can\'t be told from the rest of its history. (No change set for branch "x": no-boundary.)',
    );
    expect(
      describeStatusReadError({ kind: "other", message: "m", reason: "head-missing" }, "en"),
    ).toBe(
      "No change set yet: the mirror doesn't have its head commit; refresh and try again. (m)",
    );
  });

  // Core's message names the branch the reason is about; the reason line alone doesn't.
  it("says an environment branch can't be read, why, and which one", () => {
    expect(
      describeStatusReadError(
        {
          kind: "other",
          message: 'Environment branch "release/uat" is not in the mirror.',
          reason: "not-in-mirror",
        },
        "en",
      ),
    ).toBe(
      "An environment branch isn't in the mirror; check the repo's environment mapping. (Environment branch \"release/uat\" is not in the mirror.)",
    );
    expect(
      describeStatusReadError({ kind: "other", message: "m", reason: "not-a-commit" }, "en"),
    ).toBe("An environment branch doesn't point to a readable commit; refresh and try again. (m)");
    expect(
      describeStatusReadError({ kind: "other", message: "m", reason: "not-a-commit" }, "ar"),
    ).toContain("(\u2068m\u2069)");
  });

  it("keeps core's message for anything else, and words every reason in Arabic", () => {
    expect(describeStatusReadError({ kind: "other", message: "Disk full" }, "en")).toBe(
      "Disk full",
    );
    const reasons = [
      "no-boundary",
      "head-missing",
      "boundary-off-line",
      "resolution-failed",
      "not-in-mirror",
      "not-a-commit",
    ] as const;
    for (const reason of reasons) {
      const en = describeStatusReadError({ kind: "other", message: "m", reason }, "en");
      const ar = describeStatusReadError({ kind: "other", message: "m", reason }, "ar");
      expect(en).not.toBe("m");
      expect(ar).not.toBe(en);
    }
  });
});
