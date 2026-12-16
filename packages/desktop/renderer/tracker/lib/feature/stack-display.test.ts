// PT lib/feature/stack-display.test.ts, every case (the merge-next and rebase ones since P4 T6).
import { describe, expect, it } from "vitest";

import {
  canMergeNext,
  collapseLabel,
  describeDepth,
  describeMerged,
  describeProblem,
  describeRebase,
  describeStackPlanError,
  describeWarning,
  mergeNextKey,
  onMainLabel,
  rebaseKey,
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

  it("offers merge next while a node is left in merge order, mergeable or not", () => {
    expect(canMergeNext({ mergeOrder: ["feat-b", "feat-a"] })).toBe(true);
    expect(canMergeNext({ mergeOrder: [] })).toBe(false);
  });

  it("keys stack plans per repo and node, and words their errors", () => {
    expect(mergeNextKey("repo-backend")).toBe("merge-next:repo-backend");
    expect(rebaseKey("repo-backend", "feat-b")).toBe("rebase:repo-backend:feat-b");
    expect(
      describeStackPlanError(
        "merge",
        { kind: "conflict", message: "Nothing to merge next." },
        "en",
      ),
    ).toBe("Couldn't plan the merge: Nothing to merge next.");
    expect(
      describeStackPlanError("rebase", { kind: "service-closed", message: "closed" }, "en"),
    ).toBe("Couldn't plan the rebase: the tracker is closed.");
  });

  it("words the stack plan errors in Arabic, core's message kept", () => {
    const merge = describeStackPlanError("merge", { kind: "conflict", message: "core" }, "ar");
    expect(merge).toContain("core");
    expect(merge).not.toContain("Couldn't");
    expect(
      describeStackPlanError("rebase", { kind: "service-closed", message: "c" }, "ar"),
    ).not.toBe(describeStackPlanError("merge", { kind: "service-closed", message: "c" }, "ar"));
  });
});
