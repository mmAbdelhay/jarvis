// PT lib/feature/stack-display.test.ts, the read cases. P4: the merge-next and rebase cases
// (canMergeNext, mergeNextKey, rebaseKey, describeStackPlanError) come with the stack actions.
import { describe, expect, it } from "vitest";

import {
  collapseLabel,
  describeDepth,
  describeMerged,
  describeProblem,
  describeRebase,
  describeWarning,
  onMainLabel,
} from "./stack-display.js";

describe("stack display", () => {
  it("words depth, detached included", () => {
    expect(describeDepth(1, "en")).toBe("Depth 1");
    expect(describeDepth(null, "en")).toBe("Detached");
    expect(describeDepth(3, "ar")).toContain("٣");
  });

  it("words how a node was merged", () => {
    expect(describeMerged(null, "en")).toBe("Not merged");
    expect(describeMerged({ by: "pull-request", pullRequestNumber: 4 }, "en")).toBe(
      "Merged by PR #4",
    );
    expect(describeMerged({ by: "presence" }, "en")).toBe("Merged: its commits are on its parent");
  });

  it("words why a node needs a rebase", () => {
    expect(describeRebase({ reason: "parent-squashed", pullRequestNumber: 9 }, "en")).toBe(
      "Needs a rebase: the parent's PR #9 was squashed or rebased",
    );
    expect(
      describeRebase(
        {
          reason: "parent-moved",
          missingParentCommits: [{ sha: "a", subject: "s", branchName: "p" }],
        },
        "en",
      ),
    ).toBe("Needs a rebase: the parent was rewritten (1 commit under another SHA)");
  });

  it("words problems and warnings", () => {
    expect(
      describeProblem({ kind: "unknown-parent", branchName: "b", parentBranch: "gone" }, "en"),
    ).toBe("b builds on gone, which is not a member");
    expect(
      describeProblem({ kind: "unknown-parent", branchName: "b", parentBranch: null }, "en"),
    ).toBe("b has no parent recorded");
    expect(describeProblem({ kind: "cycle", branches: ["a", "b"] }, "en")).toBe(
      "Parent cycle: a → b → a",
    );
    expect(
      describeWarning(
        {
          environment: "uat",
          environmentBranch: "release/uat",
          pullRequestNumber: 5,
          state: "open",
          headRef: "feature/login",
        },
        "en",
      ),
    ).toBe("feature/login has PR #5 open into release/uat (uat) while the stack isn't complete");
    expect(
      describeWarning(
        {
          environment: "dev",
          environmentBranch: "dev",
          pullRequestNumber: 15,
          state: "open",
          headRef: "feature/import-base",
        },
        "en",
      ),
    ).toBe("feature/import-base has PR #15 open into dev while the stack isn't complete");
  });

  it("labels on-main and collapse as PT does", () => {
    expect(
      (["present", "not-present", "unknown"] as const).map((each) => onMainLabel(each, "en")),
    ).toEqual(["On main", "Not on main", "Unknown whether on main"]);
    expect(collapseLabel("incomplete", "en")).toBe("Incomplete: some nodes aren’t on main yet");
  });

  it("words all of it in Arabic, the branch names isolated", () => {
    const cycle = describeProblem({ kind: "cycle", branches: ["a", "b"] }, "ar");
    expect(cycle).toContain("⁨a⁩");
    expect(cycle).not.toContain("Parent cycle");
    expect(onMainLabel("present", "ar")).not.toBe("On main");
    expect(collapseLabel("complete", "ar")).not.toContain("Complete");
    expect(describeMerged({ by: "pull-request", pullRequestNumber: 4 }, "ar")).toContain("٤");
  });
});
