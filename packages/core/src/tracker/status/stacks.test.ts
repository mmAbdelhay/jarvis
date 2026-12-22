import { describe, expect, it } from "vitest";

import type {
  BranchPresenceOverall,
  ChangeSetCommit,
  FeatureMember,
  PullRequest,
  Repository,
  StackTree,
  TrackedBranch,
} from "../model.js";

import type { BranchChangeSetReading } from "./copy-drift.js";
import {
  blockedByStack,
  type BranchPresenceAnswer,
  stackTree,
  type StackTreeInput,
  subtractParentCommits,
} from "./stacks.js";

const REPOSITORY: Repository = {
  id: "backend",
  workspaceId: "workspace-1",
  owner: "acme",
  name: "backend",
  label: "BE",
  accountProfileId: "work",
  environments: [
    { environment: "dev", branch: "dev" },
    { environment: "uat", branch: "uat" },
    { environment: "master", branch: "master" },
  ],
  enabled: true,
};

const MAIN = "feature/x";

const member = (branchName: string, changes: Partial<FeatureMember> = {}): FeatureMember => ({
  featureId: "F-0001",
  repositoryId: "backend",
  branchName,
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  source: "auto",
  linkedAt: "2026-11-01T00:00:00Z",
  ...changes,
});

const stack = (branchName: string, parentBranch: string | null): FeatureMember =>
  member(branchName, { role: "stack", parentBranch });

const commit = (sha: string, changes: Partial<ChangeSetCommit> = {}): ChangeSetCommit => ({
  sha,
  subject: `subject ${sha}`,
  patchId: `p-${sha}`,
  cherryPickedFrom: [],
  origin: "commit",
  authoredAt: "2026-11-01T00:00:00Z",
  ...changes,
});

// The first commit is the head, as `headSha` of a real change set.
const read = (
  branchName: string,
  entries: ReadonlyArray<string | ChangeSetCommit>,
): BranchChangeSetReading => {
  const commits = entries.map((each) => (typeof each === "string" ? commit(each) : each));
  return {
    repositoryId: "backend",
    branchName,
    state: "read",
    changeSet: {
      repositoryId: "backend",
      branch: branchName,
      headSha: commits[0]?.sha ?? "fork",
      forkPointSha: "fork",
      commits,
    },
  };
};

const deleted = (name: string): TrackedBranch => ({
  repositoryId: "backend",
  name,
  headSha: `head-${name}`,
  forkPointSha: "fork",
  forkedFrom: MAIN,
  firstSeenAt: "2026-11-01T00:00:00Z",
  lastSeenAt: "2026-11-02T00:00:00Z",
  deletedAt: "2026-11-02T00:00:00Z",
});

const answer = (
  branchName: string,
  againstBranch: string,
  overall: BranchPresenceOverall,
): BranchPresenceAnswer => ({
  repositoryId: "backend",
  branchName,
  againstBranch,
  state: "read",
  overall,
});

let nextNumber = 1;
const pull = (
  headRef: string,
  baseRef: string,
  changes: Partial<PullRequest> = {},
): PullRequest => ({
  repositoryId: "backend",
  number: nextNumber++,
  title: `PR ${headRef}`,
  body: null,
  authorLogin: "dev",
  headRef,
  headSha: `head-${headRef}`,
  headRepositoryFullName: "acme/backend",
  baseRef,
  state: "open",
  draft: false,
  mergeableState: "clean",
  checksState: "passing",
  reviewState: "approved",
  mergeCommitSha: null,
  mergeMethodGuess: null,
  url: `https://github.com/acme/backend/pull/${headRef}`,
  labels: [],
  links: [],
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  ...changes,
});

const merged = (
  headRef: string,
  baseRef: string,
  method: PullRequest["mergeMethodGuess"] = "merge",
  changes: Partial<PullRequest> = {},
): PullRequest =>
  pull(headRef, baseRef, {
    state: "merged",
    mergeMethodGuess: method,
    mergedAt: "2026-11-02T00:00:00Z",
    mergeCommitSha: `merge-${headRef}`,
    ...changes,
  });

// main <- A <- B <- C; each child's change set holds its parent's commits too (005 rule 5).
const THREE_LEVELS: FeatureMember[] = [
  member(MAIN),
  stack("feature/x-a", MAIN),
  stack("feature/x-b", "feature/x-a"),
  stack("feature/x-c", "feature/x-b"),
];
const THREE_CHANGE_SETS: BranchChangeSetReading[] = [
  read(MAIN, ["m1"]),
  read("feature/x-a", ["a1", "m1"]),
  read("feature/x-b", ["b1", "a1", "m1"]),
  read("feature/x-c", ["c1", "b1", "a1", "m1"]),
];

// main <- A <- B
const TWO_LEVELS: FeatureMember[] = THREE_LEVELS.slice(0, 3);

// After a merge commit of C into B, B holds C's head.
const C_MERGED_INTO_B: BranchChangeSetReading[] = THREE_CHANGE_SETS.map((each) =>
  each.branchName === "feature/x-b" ? read("feature/x-b", ["mc", "c1", "b1", "a1", "m1"]) : each,
);

const input = (changes: Partial<StackTreeInput> = {}): StackTreeInput => ({
  featureId: "F-0001",
  repository: REPOSITORY,
  members: THREE_LEVELS,
  pullRequests: [],
  changeSets: THREE_CHANGE_SETS,
  presence: [],
  ...changes,
});

const node = (tree: StackTree, branchName: string) => {
  const found = tree.nodes.find((each) => each.branchName === branchName);
  if (found === undefined) {
    throw new Error(`no node ${branchName}`);
  }
  return found;
};

describe("stackTree: shape", () => {
  it("builds a three-level tree rooted at the main", () => {
    const tree = stackTree(input());
    expect(tree.mainBranches).toEqual([MAIN]);
    expect(tree.problems).toEqual([]);
    expect(
      tree.nodes.map(({ branchName, parentBranch, depth, children }) => ({
        branchName,
        parentBranch,
        depth,
        children,
      })),
    ).toEqual([
      { branchName: "feature/x-a", parentBranch: MAIN, depth: 1, children: ["feature/x-b"] },
      {
        branchName: "feature/x-b",
        parentBranch: "feature/x-a",
        depth: 2,
        children: ["feature/x-c"],
      },
      { branchName: "feature/x-c", parentBranch: "feature/x-b", depth: 3, children: [] },
    ]);
  });

  it("ignores members of other repos and roles other than stack", () => {
    const tree = stackTree(
      input({
        members: [
          ...THREE_LEVELS,
          member("feature/x-dev", { role: "env-copy", forEnvironment: "dev", sourceBranch: MAIN }),
          { ...stack("feature/x-p", MAIN), repositoryId: "portal" },
        ],
      }),
    );
    expect(tree.nodes.map((each) => each.branchName)).toEqual([
      "feature/x-a",
      "feature/x-b",
      "feature/x-c",
    ]);
  });

  it("detaches and reports a node whose parent is neither a main nor a stack node", () => {
    const tree = stackTree(
      input({
        members: [
          ...THREE_LEVELS,
          stack("feature/y", "feature/gone"),
          stack("feature/y2", "feature/y"),
        ],
      }),
    );
    expect(tree.problems).toEqual([
      { kind: "unknown-parent", branchName: "feature/y", parentBranch: "feature/gone" },
    ]);
    expect(node(tree, "feature/y").depth).toBeNull();
    expect(node(tree, "feature/y2").depth).toBeNull();
    expect(tree.nodes.map((each) => each.branchName).slice(-2)).toEqual([
      "feature/y",
      "feature/y2",
    ]);
    expect(tree.mergeOrder).not.toContain("feature/y");
    expect(tree.mergeOrder).not.toContain("feature/y2");
  });

  it("reports an unknown parent when the repo has no main, or the parent is null", () => {
    const tree = stackTree(
      input({ members: [stack("feature/x-a", MAIN), stack("feature/z", null)] }),
    );
    expect(tree.mainBranches).toEqual([]);
    expect(tree.problems).toEqual([
      { kind: "unknown-parent", branchName: "feature/x-a", parentBranch: MAIN },
      { kind: "unknown-parent", branchName: "feature/z", parentBranch: null },
    ]);
  });

  it("detaches and reports a cycle once, with its descendants detached", () => {
    const tree = stackTree(
      input({
        members: [
          member(MAIN),
          stack("feature/p", "feature/q"),
          stack("feature/q", "feature/p"),
          stack("feature/r", "feature/q"),
        ],
      }),
    );
    expect(tree.problems).toEqual([{ kind: "cycle", branches: ["feature/p", "feature/q"] }]);
    expect(tree.nodes.map((each) => [each.branchName, each.depth])).toEqual([
      ["feature/p", null],
      ["feature/q", null],
      ["feature/r", null],
    ]);
    expect(tree.mergeOrder).toEqual([]);
    expect(tree.nextMergeable).toBeNull();
  });

  it("treats a node naming itself as its parent as a cycle", () => {
    const tree = stackTree(input({ members: [member(MAIN), stack("feature/s", "feature/s")] }));
    expect(tree.problems).toEqual([{ kind: "cycle", branches: ["feature/s"] }]);
  });
});

describe("stackTree: per node", () => {
  it("attaches the open PR into the parent branch from the same repo only", () => {
    const intoParent = pull("feature/x-b", "feature/x-a", { mergeableState: "unstable" });
    const tree = stackTree(
      input({
        pullRequests: [
          pull("feature/x-b", "dev"),
          pull("feature/x-b", "feature/x-a", { headRepositoryFullName: "someone/backend" }),
          intoParent,
        ],
      }),
    );
    expect(node(tree, "feature/x-b").pullRequest).toMatchObject({
      number: intoParent.number,
      headRef: "feature/x-b",
      mergeableState: "unstable",
    });
    expect(node(tree, "feature/x-a").pullRequest).toBeNull();
  });

  it("takes no open PR into another base, from a fork or from another repo", () => {
    const tree = stackTree(
      input({
        pullRequests: [
          pull("feature/x-c", "dev"),
          pull("feature/x-b", "feature/x-a", { headRepositoryFullName: "someone/backend" }),
          pull("feature/x-a", MAIN, { repositoryId: "portal" }),
        ],
      }),
    );
    expect(tree.nodes.map((each) => each.pullRequest)).toEqual([null, null, null]);
  });

  it("matches the fork filter to the synced name, ignoring case", () => {
    const tree = stackTree(
      input({
        syncedFullName: "Acme/Backend-Renamed",
        pullRequests: [
          pull("feature/x-c", "feature/x-b"),
          pull("feature/x-b", "feature/x-a", { headRepositoryFullName: "acme/backend-renamed" }),
        ],
      }),
    );
    expect(node(tree, "feature/x-c").pullRequest).toBeNull();
    expect(node(tree, "feature/x-b").pullRequest).not.toBeNull();
  });

  it("finds a node merged into its parent by a merged PR", () => {
    const pr = merged("feature/x-c", "feature/x-b", "merge", { headSha: "c1" });
    const tree = stackTree(
      input({
        changeSets: C_MERGED_INTO_B,
        pullRequests: [pr, merged("feature/x-b", "dev", "merge", { headSha: "b1" })],
      }),
    );
    expect(node(tree, "feature/x-c").merged).toEqual({
      by: "pull-request",
      pullRequestNumber: pr.number,
    });
    expect(node(tree, "feature/x-b").merged).toBeNull();
  });

  it("does not take a merged PR from a fork or into another base as a merge", () => {
    const tree = stackTree(
      input({
        pullRequests: [
          merged("feature/x-c", "feature/x-b", "merge", {
            headSha: "c1",
            headRepositoryFullName: "someone/backend",
          }),
          merged("feature/x-b", "feature/x-c", "merge", { headSha: "b1" }),
        ],
      }),
    );
    expect(node(tree, "feature/x-c").merged).toBeNull();
    expect(node(tree, "feature/x-b").merged).toBeNull();
  });

  it("ignores an old merged PR when the node has a new open PR into its parent (P1)", () => {
    const open = pull("feature/x-c", "feature/x-b", { headSha: "c1" });
    const tree = stackTree(
      input({
        pullRequests: [merged("feature/x-c", "feature/x-b", "merge", { headSha: "c1" }), open],
      }),
    );
    const child = node(tree, "feature/x-c");
    expect(child.merged).toBeNull();
    expect(child.mergeable).toBe(true);
    expect(tree.mergeOrder).toContain("feature/x-c");
    expect(tree.nextMergeable).toBe("feature/x-c");
  });

  it("ignores a merged PR whose head isn't the node's current head", () => {
    const tree = stackTree(
      input({ pullRequests: [merged("feature/x-c", "feature/x-b", "merge", { headSha: "old" })] }),
    );
    expect(node(tree, "feature/x-c").merged).toBeNull();
  });

  it("reads a node with no own commits as not merged by presence, but takes its main answer (P7)", () => {
    const members = [member(MAIN), stack("feature/x-a", MAIN)];
    const changeSets = [read(MAIN, ["m1"]), read("feature/x-a", ["m1"])];
    const tree = stackTree(
      input({ members, changeSets, presence: [answer("feature/x-a", MAIN, "all")] }),
    );
    expect(node(tree, "feature/x-a").ownCommits).toEqual([]);
    expect(node(tree, "feature/x-a").merged).toBeNull();
    expect(node(tree, "feature/x-a").onMain).toBe("present");
    expect(tree.collapse).toBe("complete");
    const byPull = merged("feature/x-a", MAIN, "merge", { headSha: "m1" });
    const mergedTree = stackTree(
      input({
        members,
        changeSets,
        pullRequests: [byPull],
        presence: [answer("feature/x-a", MAIN, "all")],
      }),
    );
    expect(node(mergedTree, "feature/x-a").merged).toEqual({
      by: "pull-request",
      pullRequestNumber: byPull.number,
    });
    expect(node(mergedTree, "feature/x-a").onMain).toBe("present");
    expect(mergedTree.collapse).toBe("complete");
  });

  it("takes an open PR retargeted to an ancestor, nearest first, and lets it merge (Q3)", () => {
    const changeSets = [
      read(MAIN, ["ma", "a1", "m1"]),
      read("feature/x-a", ["a1", "m1"]),
      read("feature/x-b", ["b1", "a1", "m1"]),
    ];
    const retargeted = pull("feature/x-b", MAIN, { headSha: "b1" });
    const tree = stackTree(
      input({
        members: TWO_LEVELS,
        changeSets,
        pullRequests: [merged("feature/x-a", MAIN, "merge", { headSha: "a1" }), retargeted],
        presence: [
          answer("feature/x-a", MAIN, "all"),
          answer("feature/x-b", MAIN, "some"),
          answer("feature/x-b", "feature/x-a", "some"),
        ],
      }),
    );
    const child = node(tree, "feature/x-b");
    expect(child.pullRequest?.number).toBe(retargeted.number);
    expect(child.merged).toBeNull();
    expect(child.mergeable).toBe(true);
    expect(tree.mergeOrder).toEqual(["feature/x-b"]);
    expect(tree.nextMergeable).toBe("feature/x-b");
    const intoParent = pull("feature/x-b", "feature/x-a", { headSha: "b1" });
    const both = stackTree(
      input({ members: TWO_LEVELS, changeSets, pullRequests: [retargeted, intoParent] }),
    );
    expect(node(both, "feature/x-b").pullRequest?.number).toBe(intoParent.number);
  });

  it("takes a merge-commit PR as merged only while its base still holds the head (Q11)", () => {
    const pullRequests = [
      merged("feature/x-b", "feature/x-a", "merge", { headSha: "b1" }),
      merged("feature/x-a", MAIN, "merge", { headSha: "a1" }),
    ];
    const presence = [
      answer("feature/x-a", MAIN, "all"),
      answer("feature/x-b", MAIN, "some"),
      answer("feature/x-b", "feature/x-a", "some"),
    ];
    const dropped = stackTree(
      input({
        members: TWO_LEVELS,
        changeSets: [
          read(MAIN, ["a1", "m1"]),
          read("feature/x-a", ["a1", "m1"]),
          read("feature/x-b", ["b1", "a1", "m1"]),
        ],
        pullRequests,
        presence,
      }),
    );
    expect(node(dropped, "feature/x-b").merged).toBeNull();
    expect(node(dropped, "feature/x-b").onMain).toBe("not-present");
    expect(dropped.collapse).toBe("incomplete");
    const kept = stackTree(
      input({
        members: TWO_LEVELS,
        changeSets: [
          read(MAIN, ["a1", "m1"]),
          read("feature/x-a", ["mb", "b1", "a1", "m1"]),
          read("feature/x-b", ["b1", "a1", "m1"]),
        ],
        pullRequests,
        presence,
      }),
    );
    expect(node(kept, "feature/x-b").merged).toEqual({
      by: "pull-request",
      pullRequestNumber: pullRequests[0]?.number,
    });
  });

  it("makes no merge or main claim from a no-commits presence answer", () => {
    const tree = stackTree(
      input({
        presence: [
          answer("feature/x-c", "feature/x-b", "no-commits"),
          answer("feature/x-c", MAIN, "no-commits"),
        ],
      }),
    );
    expect(node(tree, "feature/x-c").merged).toBeNull();
    expect(node(tree, "feature/x-c").onMain).toBe("unknown");
  });

  it("never calls a node merged by presence mergeable, even with an open PR", () => {
    const tree = stackTree(
      input({
        presence: [answer("feature/x-c", "feature/x-b", "all")],
        pullRequests: [pull("feature/x-c", "feature/x-b")],
      }),
    );
    const child = node(tree, "feature/x-c");
    expect(child.merged).toEqual({ by: "presence" });
    expect(child.pullRequest).not.toBeNull();
    expect(child.mergeable).toBe(false);
  });

  it("finds a node merged into its parent by patch presence, and not on a partial answer", () => {
    const tree = stackTree(
      input({
        presence: [
          answer("feature/x-c", "feature/x-b", "all"),
          answer("feature/x-b", "feature/x-a", "some"),
          answer("feature/x-a", "dev", "all"),
        ],
      }),
    );
    expect(node(tree, "feature/x-c").merged).toEqual({ by: "presence" });
    expect(node(tree, "feature/x-b").merged).toBeNull();
    expect(node(tree, "feature/x-a").merged).toBeNull();
  });

  it("flags the child for rebase after a squash merge of the bottom node", () => {
    const squash = merged("feature/x-a", MAIN, "squash-or-rebase", { headSha: "a1" });
    const tree = stackTree(input({ pullRequests: [squash] }));
    expect(node(tree, "feature/x-a").merged).toEqual({
      by: "pull-request",
      pullRequestNumber: squash.number,
    });
    expect(node(tree, "feature/x-b").needsRebase).toEqual({
      reason: "parent-squashed",
      pullRequestNumber: squash.number,
    });
    expect(node(tree, "feature/x-c").needsRebase).toBeNull();
  });

  it("does not flag a rebase once the child dropped the squashed commits, or after a merge commit", () => {
    const squash = merged("feature/x-a", MAIN, "squash-or-rebase", { headSha: "a1" });
    const rebased = stackTree(
      input({
        pullRequests: [squash],
        changeSets: [
          ...THREE_CHANGE_SETS.filter((each) => each.branchName !== "feature/x-b"),
          read("feature/x-b", ["b9", "sq", "m1"]),
        ],
      }),
    );
    expect(node(rebased, "feature/x-b").needsRebase).toBeNull();
    const mergeCommit = stackTree(
      input({ pullRequests: [merged("feature/x-a", MAIN, "merge", { headSha: "a1" })] }),
    );
    expect(node(mergeCommit, "feature/x-b").needsRebase).toBeNull();
  });

  it("lists new parent commits as parent ahead without flagging a rebase (P5)", () => {
    const tree = stackTree(
      input({
        changeSets: [
          read(MAIN, ["m2", "m1"]),
          read("feature/x-a", ["a2", "a1", "m1"]),
          read("feature/x-b", ["b1", "a1", "m1"]),
          read("feature/x-c", ["c1", "b1", "a1", "m1"]),
        ],
      }),
    );
    expect(node(tree, "feature/x-a").needsRebase).toBeNull();
    expect(node(tree, "feature/x-a").parentAhead).toEqual([
      { sha: "m2", subject: "subject m2", branchName: MAIN },
    ]);
    expect(node(tree, "feature/x-b").needsRebase).toBeNull();
    expect(node(tree, "feature/x-b").parentAhead).toEqual([
      { sha: "a2", subject: "subject a2", branchName: "feature/x-a" },
    ]);
    expect(node(tree, "feature/x-c").parentAhead).toEqual([]);
  });

  it("flags parent-moved when the parent was rewritten under the child", () => {
    // A was amended: a1 became a1b with the same change; B still holds a1.
    const rewritten = commit("a1b", { patchId: "p-a1" });
    const tree = stackTree(
      input({
        changeSets: [
          read(MAIN, ["m1"]),
          read("feature/x-a", [rewritten, "m1"]),
          read("feature/x-b", ["b1", "a1", "m1"]),
          read("feature/x-c", ["c1", "b1", "a1", "m1"]),
        ],
      }),
    );
    expect(node(tree, "feature/x-b").needsRebase).toEqual({
      reason: "parent-moved",
      missingParentCommits: [{ sha: "a1b", subject: "subject a1b", branchName: "feature/x-a" }],
    });
    expect(node(tree, "feature/x-b").parentAhead.map((each) => each.sha)).toEqual(["a1b"]);
    expect(node(tree, "feature/x-a").needsRebase).toBeNull();
    expect(node(tree, "feature/x-c").needsRebase).toBeNull();
  });

  it("does not take a shared null patch-id as a rewrite", () => {
    const tree = stackTree(
      input({
        members: [member(MAIN), stack("feature/x-a", MAIN), stack("feature/x-b", "feature/x-a")],
        changeSets: [
          read(MAIN, ["m1"]),
          read("feature/x-a", [commit("e2", { patchId: null }), "a1", "m1"]),
          read("feature/x-b", ["b1", commit("e1", { patchId: null }), "a1", "m1"]),
        ],
      }),
    );
    expect(node(tree, "feature/x-b").needsRebase).toBeNull();
    expect(node(tree, "feature/x-b").parentAhead.map((each) => each.sha)).toEqual(["e2"]);
  });

  it("runs no rebase check on a detached node", () => {
    const rewritten = commit("g1b", { patchId: "p-g1" });
    const tree = stackTree(
      input({
        members: [member(MAIN), stack("feature/y", "feature/gone")],
        changeSets: [
          read(MAIN, ["m1"]),
          read("feature/gone", [rewritten]),
          read("feature/y", ["y1", "g1"]),
        ],
      }),
    );
    expect(node(tree, "feature/y").depth).toBeNull();
    expect(node(tree, "feature/y").needsRebase).toBeNull();
    expect(node(tree, "feature/y").parentAhead).toEqual([]);
  });

  it("makes no rebase claim on an unreadable change set and says which", () => {
    const tree = stackTree(
      input({
        changeSets: [
          read(MAIN, ["m1"]),
          {
            repositoryId: "backend",
            branchName: "feature/x-a",
            state: "unreadable",
            detail: "head-missing",
          },
          read("feature/x-b", ["b1", "a1", "m1"]),
          read("feature/x-c", ["c1", "b1", "a1", "m1"]),
        ],
      }),
    );
    const child = node(tree, "feature/x-b");
    expect(child.needsRebase).toBeNull();
    expect(child.ownCommits).toBeNull();
    expect(child.unreadable).toEqual({ branchName: "feature/x-a", detail: "head-missing" });
  });

  it("flags a conflict from a dirty PR, which is never mergeable", () => {
    const tree = stackTree(
      input({ pullRequests: [pull("feature/x-c", "feature/x-b", { mergeableState: "dirty" })] }),
    );
    expect(node(tree, "feature/x-c").conflict).toBe(true);
    expect(node(tree, "feature/x-c").mergeable).toBe(false);
    expect(node(tree, "feature/x-b").conflict).toBe(false);
  });

  it("lists each node's own commits without its parent's", () => {
    const tree = stackTree(input());
    expect(node(tree, "feature/x-a").ownCommits?.map((each) => each.sha)).toEqual(["a1"]);
    expect(node(tree, "feature/x-c").ownCommits).toEqual([
      { sha: "c1", subject: "subject c1", branchName: "feature/x-c" },
    ]);
  });
});

describe("stackTree: merge order", () => {
  it("orders unmerged nodes bottom-up and picks the deepest mergeable one with merged children", () => {
    const tree = stackTree(
      input({
        pullRequests: [
          pull("feature/x-a", MAIN),
          pull("feature/x-b", "feature/x-a"),
          pull("feature/x-c", "feature/x-b"),
        ],
      }),
    );
    expect(tree.mergeOrder).toEqual(["feature/x-c", "feature/x-b", "feature/x-a"]);
    expect(tree.nextMergeable).toBe("feature/x-c");
  });

  it("moves on to the parent once the child is merged", () => {
    const tree = stackTree(
      input({
        changeSets: C_MERGED_INTO_B,
        pullRequests: [
          pull("feature/x-a", MAIN),
          pull("feature/x-b", "feature/x-a", { mergeableState: "has_hooks" }),
          merged("feature/x-c", "feature/x-b", "merge", { headSha: "c1" }),
        ],
      }),
    );
    expect(tree.mergeOrder).toEqual(["feature/x-b", "feature/x-a"]);
    expect(tree.nextMergeable).toBe("feature/x-b");
  });

  it.each(["blocked", "behind", "dirty", "unknown", "draft"] as const)(
    "has no next mergeable when the deepest PR is %s",
    (mergeableState) => {
      const tree = stackTree(
        input({
          pullRequests: [
            pull("feature/x-a", MAIN),
            pull("feature/x-b", "feature/x-a"),
            pull("feature/x-c", "feature/x-b", { mergeableState }),
          ],
        }),
      );
      expect(node(tree, "feature/x-c").mergeable).toBe(false);
      expect(tree.nextMergeable).toBeNull();
    },
  );

  it("never takes a draft PR or a node with no open PR", () => {
    const draft = stackTree(
      input({ pullRequests: [pull("feature/x-c", "feature/x-b", { draft: true })] }),
    );
    expect(draft.nextMergeable).toBeNull();
    expect(stackTree(input()).nextMergeable).toBeNull();
  });

  it("skips a node that needs a rebase or whose parent is merged (P9)", () => {
    const members = [member(MAIN), stack("feature/x-a", MAIN), stack("feature/x-b", "feature/x-a")];
    const changeSets = THREE_CHANGE_SETS.slice(0, 3);
    const squashed = stackTree(
      input({
        members,
        changeSets,
        pullRequests: [
          merged("feature/x-a", MAIN, "squash-or-rebase", { headSha: "a1" }),
          pull("feature/x-b", "feature/x-a"),
        ],
      }),
    );
    expect(node(squashed, "feature/x-b").needsRebase).toMatchObject({ reason: "parent-squashed" });
    expect(node(squashed, "feature/x-b").mergeable).toBe(true);
    expect(squashed.nextMergeable).toBeNull();
    const mergeCommit = stackTree(
      input({
        members,
        changeSets: [read(MAIN, ["a1", "m1"]), ...changeSets.slice(1)],
        pullRequests: [
          merged("feature/x-a", MAIN, "merge", { headSha: "a1" }),
          pull("feature/x-b", "feature/x-a"),
        ],
      }),
    );
    expect(node(mergeCommit, "feature/x-b").needsRebase).toBeNull();
    expect(mergeCommit.nextMergeable).toBeNull();
  });

  it("skips a node with a rewritten parent", () => {
    const tree = stackTree(
      input({
        changeSets: [
          read(MAIN, ["m1"]),
          read("feature/x-a", ["a1", "m1"]),
          read("feature/x-b", [commit("b1b", { patchId: "p-b1" }), "a1", "m1"]),
          read("feature/x-c", ["c1", "b1", "a1", "m1"]),
        ],
        pullRequests: [pull("feature/x-c", "feature/x-b")],
      }),
    );
    expect(node(tree, "feature/x-c").needsRebase).toMatchObject({ reason: "parent-moved" });
    expect(tree.nextMergeable).toBeNull();
  });

  it("breaks ties between siblings by name", () => {
    const tree = stackTree(
      input({
        members: [member(MAIN), stack("feature/x-z", MAIN), stack("feature/x-y", MAIN)],
        pullRequests: [pull("feature/x-z", MAIN), pull("feature/x-y", MAIN)],
      }),
    );
    expect(tree.mergeOrder).toEqual(["feature/x-y", "feature/x-z"]);
    expect(tree.nextMergeable).toBe("feature/x-y");
  });
});

describe("stackTree: collapse and warnings", () => {
  const allOnMain = (overall: BranchPresenceOverall = "all"): BranchPresenceAnswer[] => [
    answer("feature/x-a", MAIN, "all"),
    answer("feature/x-b", MAIN, "all"),
    answer("feature/x-c", MAIN, overall),
  ];

  it("is complete only when every node is present on the main", () => {
    const complete = stackTree(input({ presence: allOnMain() }));
    expect(complete.collapse).toBe("complete");
    expect(complete.nodes.every((each) => each.onMain === "present")).toBe(true);
    const incomplete = stackTree(input({ presence: allOnMain("some") }));
    expect(incomplete.collapse).toBe("incomplete");
    expect(node(incomplete, "feature/x-c").onMain).toBe("not-present");
  });

  it("is unknown when an answer is missing or unreadable and none says not present", () => {
    const missingAnswer = stackTree(input({ presence: allOnMain().slice(0, 2) }));
    expect(missingAnswer.collapse).toBe("unknown");
    const unreadable = stackTree(
      input({
        presence: [
          ...allOnMain().slice(0, 2),
          {
            repositoryId: "backend",
            branchName: "feature/x-c",
            againstBranch: MAIN,
            state: "unreadable",
            detail: "no-boundary",
          },
        ],
      }),
    );
    expect(unreadable.collapse).toBe("unknown");
    expect(node(unreadable, "feature/x-c").onMain).toBe("unknown");
  });

  it("counts detached nodes too, and an empty stack is complete", () => {
    const detached = stackTree(
      input({
        members: [...THREE_LEVELS, stack("feature/y", "feature/gone")],
        presence: [...allOnMain(), answer("feature/y", MAIN, "none")],
      }),
    );
    expect(detached.collapse).toBe("incomplete");
    expect(stackTree(input({ members: [member(MAIN)] })).collapse).toBe("complete");
  });

  it("counts a node merged into a parent that is on main as on main (P3)", () => {
    const tree = stackTree(
      input({
        pullRequests: [
          merged("feature/x-c", "feature/x-b", "squash-or-rebase", { headSha: "c1" }),
          merged("feature/x-b", "feature/x-a", "merge", { headSha: "b1" }),
          merged("feature/x-a", MAIN, "merge", { headSha: "a1" }),
          pull(MAIN, "dev"),
        ],
        presence: [
          answer("feature/x-a", MAIN, "all"),
          answer("feature/x-b", MAIN, "all"),
          answer("feature/x-c", MAIN, "some"),
        ],
      }),
    );
    expect(node(tree, "feature/x-c").onMain).toBe("present");
    expect(tree.collapse).toBe("complete");
    expect(tree.warnings).toEqual([]);
  });

  it("follows the chain through merges by PR or presence, and stops at a gap", () => {
    const chain = stackTree(
      input({
        changeSets: [read(MAIN, ["a1", "m1"]), ...THREE_CHANGE_SETS.slice(1)],
        pullRequests: [merged("feature/x-a", MAIN, "merge", { headSha: "a1" })],
        presence: [
          answer("feature/x-c", "feature/x-b", "all"),
          answer("feature/x-b", "feature/x-a", "all"),
          answer("feature/x-c", MAIN, "none"),
          answer("feature/x-b", MAIN, "none"),
          answer("feature/x-a", MAIN, "none"),
        ],
      }),
    );
    expect(chain.nodes.map((each) => each.onMain)).toEqual(["present", "present", "present"]);
    expect(chain.collapse).toBe("complete");
    const gap = stackTree(
      input({
        presence: [
          answer("feature/x-c", "feature/x-b", "all"),
          answer("feature/x-c", MAIN, "none"),
          answer("feature/x-b", MAIN, "none"),
          answer("feature/x-a", MAIN, "all"),
        ],
      }),
    );
    expect(gap.nodes.map((each) => each.onMain)).toEqual(["present", "not-present", "not-present"]);
    expect(gap.collapse).toBe("incomplete");
    const unknownParent = stackTree(
      input({
        presence: [
          answer("feature/x-c", "feature/x-b", "all"),
          answer("feature/x-c", MAIN, "none"),
          answer("feature/x-a", MAIN, "all"),
        ],
      }),
    );
    // A parent that isn't known present lifts nothing: the node keeps its own answer.
    expect(node(unknownParent, "feature/x-c").onMain).toBe("not-present");
    expect(unknownParent.collapse).toBe("incomplete");
  });

  it("reads a merged chain of deleted, unreadable nodes as unknown, which blocks nothing (P4)", () => {
    const tree = stackTree(
      input({
        pullRequests: [
          merged("feature/x-c", "feature/x-b"),
          merged("feature/x-b", "feature/x-a"),
          merged("feature/x-a", MAIN),
        ],
        changeSets: [read(MAIN, ["m1"])],
      }),
    );
    expect(tree.collapse).toBe("unknown");
    expect(blockedByStack([tree], [REPOSITORY])).toEqual([]);
  });

  it("checks a deleted, unreadable node against its stored head, never a live one", () => {
    const pullRequests = [
      merged("feature/x-c", "feature/x-b"),
      merged("feature/x-b", "feature/x-a"),
      merged("feature/x-a", MAIN),
    ];
    const changeSets = [read(MAIN, ["head-feature/x-a", "m1"])];
    const gone = stackTree(
      input({
        pullRequests,
        changeSets,
        branches: [deleted("feature/x-a"), deleted("feature/x-b"), deleted("feature/x-c")],
      }),
    );
    expect(gone.nodes.map((each) => each.merged?.by ?? null)).toEqual([
      "pull-request",
      "pull-request",
      "pull-request",
    ]);
    expect(gone.collapse).toBe("complete");
    const live = stackTree(
      input({
        pullRequests,
        changeSets,
        branches: [
          { ...deleted("feature/x-a"), deletedAt: null },
          deleted("feature/x-b"),
          deleted("feature/x-c"),
        ],
      }),
    );
    expect(node(live, "feature/x-a").merged).toBeNull();
    expect(live.collapse).toBe("unknown");
  });

  it("does not use a stored head that isn't the merged PR's head (Q6)", () => {
    const tree = stackTree(
      input({
        members: TWO_LEVELS,
        changeSets: [
          read(MAIN, ["ma", "a1", "m1"]),
          {
            repositoryId: "backend",
            branchName: "feature/x-a",
            state: "unreadable",
            detail: "gone",
          },
          read("feature/x-b", ["b1", "a1", "m1"]),
        ],
        pullRequests: [
          merged("feature/x-a", MAIN, "merge", { headSha: "a1" }),
          merged("feature/x-b", "feature/x-a", "merge", { headSha: "b1" }),
        ],
        branches: [{ ...deleted("feature/x-a"), headSha: "mb" }],
        presence: [answer("feature/x-b", MAIN, "some")],
      }),
    );
    expect(node(tree, "feature/x-a").merged).toBeNull();
    expect(node(tree, "feature/x-a").onMain).toBe("unknown");
  });

  it("counts a node squash-merged into main through a retargeted PR as on main (Q4)", () => {
    const squash = merged("feature/x-b", MAIN, "squash-or-rebase", { headSha: "b2" });
    const tree = stackTree(
      input({
        members: TWO_LEVELS,
        changeSets: [
          read(MAIN, ["sq", "ma", "a1", "m1"]),
          read("feature/x-a", ["a1", "m1"]),
          read("feature/x-b", ["b2", "b1", "a1", "m1"]),
        ],
        pullRequests: [merged("feature/x-a", MAIN, "merge", { headSha: "a1" }), squash],
        presence: [
          answer("feature/x-a", MAIN, "all"),
          answer("feature/x-b", MAIN, "some"),
          answer("feature/x-b", "feature/x-a", "some"),
        ],
      }),
    );
    expect(node(tree, "feature/x-b").merged).toEqual({
      by: "pull-request",
      pullRequestNumber: squash.number,
    });
    expect(node(tree, "feature/x-b").onMain).toBe("present");
    expect(tree.collapse).toBe("complete");
  });

  it("takes an all answer on main for a node with no own commits (Q12)", () => {
    const tree = stackTree(
      input({
        members: TWO_LEVELS,
        changeSets: [
          read(MAIN, ["mb", "b1", "a1", "m1"]),
          read("feature/x-a", ["mb", "b1", "a1", "m1"]),
          read("feature/x-b", ["b1", "a1", "m1"]),
        ],
        pullRequests: [merged("feature/x-a", MAIN, "merge", { headSha: "mb" }), pull(MAIN, "dev")],
        presence: [
          answer("feature/x-a", MAIN, "all"),
          answer("feature/x-b", MAIN, "all"),
          answer("feature/x-b", "feature/x-a", "all"),
        ],
      }),
    );
    expect(node(tree, "feature/x-b").ownCommits).toEqual([]);
    expect(node(tree, "feature/x-b").onMain).toBe("present");
    expect(tree.collapse).toBe("complete");
    expect(tree.warnings).toEqual([]);
  });

  it("keeps a merged node's own answer when its parent is abandoned (Q1)", () => {
    const tree = stackTree(
      input({
        changeSets: [
          read(MAIN, ["a1", "m1"]),
          read("feature/x-a", ["a1", "m1"]),
          {
            repositoryId: "backend",
            branchName: "feature/x-b",
            state: "unreadable",
            detail: "gone",
          },
          read("feature/x-c", ["c1", "b1", "a1", "m1"]),
        ],
        pullRequests: [
          merged("feature/x-c", "feature/x-b", "merge", { headSha: "c1" }),
          pull("feature/x-b", "feature/x-a", { state: "closed", closedAt: "2026-11-02T00:00:00Z" }),
          merged("feature/x-a", MAIN, "merge", { headSha: "a1" }),
        ],
        branches: [{ ...deleted("feature/x-b"), headSha: "b1" }],
        presence: [answer("feature/x-a", MAIN, "all"), answer("feature/x-c", MAIN, "none")],
      }),
    );
    expect(node(tree, "feature/x-b").abandoned).toBe(true);
    expect(node(tree, "feature/x-c").merged).not.toBeNull();
    expect(node(tree, "feature/x-c").onMain).toBe("not-present");
    expect(tree.collapse).toBe("incomplete");
    expect(blockedByStack([tree], [REPOSITORY])).toHaveLength(3);
  });

  it("shows an abandoned node but leaves it out of collapse, merge order and blocking", () => {
    const abandonedTree = (presence: BranchPresenceAnswer[]): StackTree =>
      stackTree(
        input({
          members: [
            member(MAIN),
            stack("feature/x-a", MAIN),
            stack("feature/x-b", MAIN),
            stack("feature/x-c", "feature/x-a"),
          ],
          changeSets: [
            read(MAIN, ["m1"]),
            read("feature/x-a", ["a1", "m1"]),
            read("feature/x-b", ["b1", "m1"]),
            read("feature/x-c", ["c1", "a1", "m1"]),
          ],
          branches: [deleted("feature/x-b"), deleted("feature/x-c")],
          pullRequests: [
            pull("feature/x-b", MAIN, { state: "closed", closedAt: "2026-11-02T00:00:00Z" }),
            pull("feature/x-a", MAIN),
          ],
          presence,
        }),
      );
    const open = abandonedTree([answer("feature/x-b", MAIN, "none")]);
    expect(open.nodes.map((each) => [each.branchName, each.abandoned])).toEqual([
      ["feature/x-a", false],
      ["feature/x-c", true],
      ["feature/x-b", true],
    ]);
    expect(open.mergeOrder).toEqual(["feature/x-a"]);
    expect(open.nextMergeable).toBe("feature/x-a");
    expect(open.collapse).toBe("unknown");
    // Once A is on main (and so merged into it), the abandoned B and C don't hold the stack back.
    const landed = abandonedTree([
      answer("feature/x-a", MAIN, "all"),
      answer("feature/x-b", MAIN, "none"),
    ]);
    expect(landed.collapse).toBe("complete");
    expect(blockedByStack([landed], [REPOSITORY])).toEqual([]);
  });

  it("does not abandon a live branch, or a deleted one with an open or merged PR", () => {
    const tree = stackTree(
      input({
        branches: [deleted("feature/x-b"), deleted("feature/x-c"), deleted("feature/elsewhere")],
        pullRequests: [
          pull("feature/x-a", MAIN, { state: "closed" }),
          pull("feature/x-b", "feature/x-a", { state: "closed" }),
          merged("feature/x-b", "feature/x-a"),
          pull("feature/x-c", "feature/x-b"),
        ],
      }),
    );
    expect(tree.nodes.map((each) => each.abandoned)).toEqual([false, false, false]);
  });

  it("warns when main has an environment PR open or merged while the stack is incomplete", () => {
    const open = pull(MAIN, "dev");
    const done = merged(MAIN, "uat");
    const tree = stackTree(
      input({
        presence: allOnMain("none"),
        pullRequests: [
          open,
          done,
          pull(MAIN, "master", { state: "closed" }),
          pull("feature/x-a", "dev"),
        ],
      }),
    );
    expect(tree.warnings).toEqual([
      {
        environment: "dev",
        environmentBranch: "dev",
        pullRequestNumber: open.number,
        state: "open",
        headRef: MAIN,
      },
      {
        environment: "uat",
        environmentBranch: "uat",
        pullRequestNumber: done.number,
        state: "merged",
        headRef: MAIN,
      },
    ]);
  });

  it("does not warn once the stack is complete", () => {
    const tree = stackTree(input({ presence: allOnMain(), pullRequests: [pull(MAIN, "dev")] }));
    expect(tree.warnings).toEqual([]);
  });
});

describe("blockedByStack", () => {
  it("names every environment of a repo whose stack is not complete", () => {
    const incomplete = stackTree(input({ presence: [answer("feature/x-a", MAIN, "none")] }));
    expect(incomplete.collapse).toBe("incomplete");
    const complete = stackTree(
      input({
        repository: { ...REPOSITORY, id: "portal" },
        members: THREE_LEVELS.map((each) => ({ ...each, repositoryId: "portal" })),
      }),
    );
    expect(
      blockedByStack([incomplete, { ...complete, collapse: "complete" }], [REPOSITORY]),
    ).toEqual([
      { repositoryId: "backend", environment: "dev" },
      { repositoryId: "backend", environment: "uat" },
      { repositoryId: "backend", environment: "master" },
    ]);
  });

  it("names nothing for an unknown collapse", () => {
    const tree = stackTree(input());
    expect(tree.collapse).toBe("unknown");
    expect(blockedByStack([tree], [REPOSITORY])).toEqual([]);
  });

  it("names nothing for a repo with no stack nodes or no known repo", () => {
    expect(blockedByStack([stackTree(input({ members: [member(MAIN)] }))], [REPOSITORY])).toEqual(
      [],
    );
    expect(blockedByStack([stackTree(input())], [])).toEqual([]);
  });
});

describe("subtractParentCommits", () => {
  it("removes the parent's commits by SHA and keeps order", () => {
    const own = subtractParentCommits(
      [commit("c2"), commit("p1"), commit("c1"), commit("p2")],
      [commit("p2"), commit("p1")],
    );
    expect(own.map((each) => each.sha)).toEqual(["c2", "c1"]);
  });
});

describe("determinism", () => {
  it("gives the same tree whatever the input order", () => {
    const pullRequests = [
      pull("feature/x-a", MAIN),
      pull("feature/x-b", "feature/x-a"),
      pull("feature/x-c", "feature/x-b"),
      pull(MAIN, "dev"),
    ];
    const members = [
      ...THREE_LEVELS,
      stack("feature/y", "feature/gone"),
      stack("feature/x-a2", MAIN),
    ];
    const forward = stackTree(input({ members, pullRequests }));
    const backward = stackTree(
      input({
        members: [...members].reverse(),
        pullRequests: [...pullRequests].reverse(),
        changeSets: [...THREE_CHANGE_SETS].reverse(),
      }),
    );
    expect(backward).toEqual(forward);
  });
});
