import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFixtureRepo, type FixtureRepo } from "../__fixtures__/index.js";
import type { StackNode, StackTree } from "@jarvis/core/tracker";

import {
  chooseMergeMethod,
  judgeNode,
  parentCommitsHeld,
  type StackPullRequestFacts,
} from "./merge-stack-next.js";

const node = (overrides: Partial<StackNode> & Pick<StackNode, "branchName">): StackNode => ({
  parentBranch: "feat-main",
  depth: 1,
  children: [],
  pullRequest: null,
  merged: null,
  abandoned: false,
  needsRebase: null,
  parentAhead: [],
  conflict: false,
  mergeable: false,
  onMain: "not-present",
  ownCommits: [],
  ...overrides,
});

const openPull = (number: number): StackNode["pullRequest"] => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/acme/backend/pull/${number}`,
  headRef: "feat-b",
  flags: [],
  mergeableState: "clean",
});

/** feat-main ← feat-a ← feat-b, with feat-a merged as `merged` says. */
const stack = (featA: Partial<StackNode>, featB: Partial<StackNode> = {}): StackTree => {
  const a = node({ branchName: "feat-a", children: ["feat-b"], ...featA });
  const b = node({
    branchName: "feat-b",
    parentBranch: "feat-a",
    depth: 2,
    pullRequest: openPull(3),
    ...featB,
  });
  return {
    featureId: "F-0001",
    repositoryId: "backend",
    mainBranches: ["feat-main"],
    nodes: [a, b],
    mergeOrder: [a, b].filter((each) => each.merged === null).map((each) => each.branchName),
    nextMergeable: null,
    collapse: "incomplete",
    problems: [],
    warnings: [],
  };
};

const featB = (tree: StackTree): StackNode => {
  const found = tree.nodes.find((each) => each.branchName === "feat-b");
  if (found === undefined) {
    throw new Error("no feat-b");
  }
  return found;
};

const pulls = (guess: StackPullRequestFacts["mergeMethodGuess"]): StackPullRequestFacts[] => [
  { number: 2, baseRef: "feat-main", mergeMethodGuess: guess },
  { number: 3, baseRef: "feat-a", mergeMethodGuess: null },
];

describe("judgeNode", () => {
  it("retargets a PR into a parent merged by a merge commit", () => {
    const tree = stack({ merged: { by: "pull-request", pullRequestNumber: 2 } });

    expect(judgeNode(tree, featB(tree), pulls("merge"))).toEqual({
      blockers: [],
      base: "feat-a",
      retargetTo: "feat-main",
    });
  });

  it("refuses a retarget when the parent's merge method wasn't guessed", () => {
    const tree = stack({ merged: { by: "pull-request", pullRequestNumber: 2 } });

    expect(judgeNode(tree, featB(tree), pulls(null)).blockers).toEqual([
      "can't tell how feat-a merged; sync or rebase first",
    ]);
  });

  it("refuses a retarget when the parent was only found merged by presence", () => {
    const tree = stack({ merged: { by: "presence" } });

    expect(judgeNode(tree, featB(tree), pulls("merge")).blockers).toEqual([
      "can't tell how feat-a merged; sync or rebase first",
    ]);
  });

  it("blocks a node whose change set, or its parent’s, could not be read", () => {
    const tree = stack({}, { unreadable: { branchName: "feat-a", detail: "no-boundary" } });

    expect(judgeNode(tree, featB(tree), pulls(null)).blockers).toEqual([
      "feat-a's change set couldn't be read; sync and plan again",
    ]);
  });

  it("leaves a merged parent's unreadable branch to the plan's mirror check", () => {
    const tree = stack(
      { merged: { by: "pull-request", pullRequestNumber: 2 } },
      { unreadable: { branchName: "feat-a", detail: "head-missing" } },
    );

    expect(judgeNode(tree, featB(tree), pulls("squash-or-rebase"))).toEqual({
      blockers: [],
      base: "feat-a",
      retargetTo: "feat-main",
    });
  });

  it("refuses a PR on its grandparent while its parent is open", () => {
    const tree = stack({});
    const onGrandparent = [{ number: 3, baseRef: "feat-main", mergeMethodGuess: null }];

    expect(judgeNode(tree, featB(tree), onGrandparent).blockers).toEqual([
      "PR #3 targets feat-main but its parent feat-a isn't merged",
    ]);
  });

  it("merges a PR GitHub retargeted past a merged parent, into the branch below", () => {
    const tree = stack({ merged: { by: "pull-request", pullRequestNumber: 2 } });
    const retargeted = [{ number: 3, baseRef: "feat-main", mergeMethodGuess: null }];

    expect(judgeNode(tree, featB(tree), retargeted)).toEqual({ blockers: [], base: "feat-main" });
  });
});

describe("parentCommitsHeld", () => {
  let repo: FixtureRepo;
  const tips: Record<string, string> = {};
  const gitDirectory = () => join(repo.dir, ".git");

  beforeAll(async () => {
    repo = await createFixtureRepo();
    tips.m0 = await repo.commit("initial", { "README.md": "hello\n" });
    await repo.branch("parent");
    tips.a = await repo.commit("A", { "a.txt": "a\n" });
    tips.b = await repo.commit("B", { "b.txt": "b\n" });
    await repo.branch("child");
    tips.child = await repo.commit("Child", { "child.txt": "child\n" });
    await repo.checkout("parent");
    // A commit after the child was cut: the PR's head is C, which the child lacks.
    tips.c = await repo.commit("C", { "c.txt": "c\n" });
    await repo.checkout("master");
    tips.squash = await repo.commit("Parent (#2)", {
      "a.txt": "a\n",
      "b.txt": "b\n",
      "c.txt": "c\n",
    });
    await repo.git(["switch", "--quiet", "--detach", tips.squash]);
    tips.rebased = await repo.commit("Child", { "child.txt": "child\n" });
    await repo.checkout("master");
  }, 60_000);

  afterAll(async () => {
    await repo.dispose();
  });

  it("finds the squashed commits a child cut before the PR head still holds", async () => {
    expect(
      await parentCommitsHeld(gitDirectory(), tips.child ?? "", tips.c ?? "", tips.squash ?? ""),
    ).toBe("held");
  });

  it("clears a child rebased onto the squash", async () => {
    expect(
      await parentCommitsHeld(gitDirectory(), tips.rebased ?? "", tips.c ?? "", tips.squash ?? ""),
    ).toBe("clear");
  });

  it("can't tell once the PR head is gone", async () => {
    expect(
      await parentCommitsHeld(gitDirectory(), tips.child ?? "", "f".repeat(40), tips.squash ?? ""),
    ).toBe("unknown");
  });
});

describe("chooseMergeMethod", () => {
  it("prefers a merge commit, then squash, then rebase, and knows none without settings", () => {
    expect(chooseMergeMethod({ allowMergeCommit: true, allowSquashMerge: true })).toBe("merge");
    expect(chooseMergeMethod({ allowMergeCommit: false, allowSquashMerge: true })).toBe("squash");
    expect(chooseMergeMethod({ allowRebaseMerge: true })).toBe("rebase");
    expect(chooseMergeMethod(undefined)).toBeUndefined();
  });
});
