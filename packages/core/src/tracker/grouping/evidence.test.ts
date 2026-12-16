import { describe, expect, it } from "vitest";

import type { PullRequest, Repository, SuggestionTarget } from "../model.js";

import {
  buildEvidenceContext,
  cherryPickTrailerEvidence,
  CREATED_CLOSE_TOGETHER_MS,
  crossRepoAuthorTimeEvidence,
  crossRepoBranchNameEvidence,
  crossRepoPullRequestLinkEvidence,
  crossRepoPullRequestTitleEvidence,
  environmentNameEvidence,
  type EvidenceBranch,
  type EvidenceCommit,
  type EvidenceFeature,
  type EvidenceSettings,
  evidenceFor,
  forkedFromFeatureBranchEvidence,
  MIN_PATCH_ID_COMMITS,
  patchIdOverlapEvidence,
  pullRequestBaseEvidence,
  pullRequestMentionEvidence,
  sameAuthorFilesEvidence,
  samePullRequestTitleEvidence,
} from "./evidence.js";

const BACKEND = "repo-backend";
const PORTAL = "repo-portal";
const T0 = "2026-10-01T00:00:00.000Z";
const T1 = "2026-10-02T00:00:00.000Z";
const T2 = "2026-10-03T00:00:00.000Z";
const DAY = 24 * 60 * 60 * 1000;

const ENVIRONMENTS = [
  { environment: "dev", branch: "dev" },
  { environment: "uat", branch: "uat" },
  { environment: "master", branch: "master" },
];

const repository = (id: string, name: string): Repository => ({
  id,
  workspaceId: "workspace-1",
  owner: "acme",
  name,
  label: name,
  accountProfileId: "profile",
  environments: ENVIRONMENTS,
  enabled: true,
});

const REPOSITORIES = [repository(BACKEND, "backend"), repository(PORTAL, "portal")];

const SETTINGS: EvidenceSettings = {
  kindBranchPrefixes: {
    feature: ["feature/", "feat/"],
    bug: ["fix/", "bug/"],
    hotfix: ["hotfix/"],
  },
  copyBranchPattern: "{branch}--{env}",
  patchIdOverlapThreshold: 0.8,
};

// A readable label as a full-length hex SHA, so trailers pass the SHA check.
const sha = (label: string): string =>
  Buffer.from(label).toString("hex").padEnd(40, "0").slice(0, 40);
const short = (label: string): string => sha(label).slice(0, 7);

const commit = (label: string, changes: Partial<EvidenceCommit> = {}): EvidenceCommit => ({
  sha: sha(label),
  subject: label,
  patchId: `p-${label}`,
  cherryPickedFrom: [],
  origin: "commit",
  authoredAt: T0,
  ...changes,
});

// A copy of `label`: another SHA, the same patch-id.
const copyOf = (label: string, changes: Partial<EvidenceCommit> = {}): EvidenceCommit =>
  commit(`copy-${label}`, { patchId: `p-${label}`, ...changes });

const branch = (
  name: string,
  commits: EvidenceCommit[] | null,
  changes: Partial<EvidenceBranch> = {},
): EvidenceBranch => ({
  repositoryId: BACKEND,
  name,
  headSha: commits?.[0]?.sha ?? sha(`head-${name}`),
  forkPointSha: sha("fork"),
  forkedFrom: "dev",
  firstSeenAt: T0,
  lastSeenAt: T2,
  deletedAt: null,
  commits,
  ...changes,
});

const pullRequest = (
  number: number,
  headRef: string,
  changes: Partial<PullRequest> = {},
): PullRequest => ({
  repositoryId: BACKEND,
  number,
  title: `Pull request number ${number}`,
  body: null,
  authorLogin: null,
  headRef,
  headSha: sha(`pr-${number}`),
  headRepositoryFullName: changes.repositoryId === PORTAL ? "acme/portal" : "acme/backend",
  baseRef: "dev",
  state: "open",
  draft: false,
  mergeableState: "clean",
  checksState: "none",
  reviewState: "pending",
  mergeCommitSha: null,
  mergeMethodGuess: null,
  url: "",
  labels: [],
  links: [],
  createdAt: T0,
  updatedAt: T0,
  mergedAt: null,
  closedAt: null,
  ...changes,
});

const context = (
  branches: EvidenceBranch[],
  pullRequests: PullRequest[] = [],
  features: EvidenceFeature[] = [],
  settings: EvidenceSettings = SETTINGS,
) =>
  buildEvidenceContext({ repositories: REPOSITORIES, branches, pullRequests, features, settings });

const onBranch = (branchName: string, repositoryId = BACKEND): SuggestionTarget => ({
  type: "branch",
  repositoryId,
  branchName,
});

const find = (branches: EvidenceBranch[], name: string): EvidenceBranch => {
  const found = branches.find((candidate) => candidate.name === name);
  if (found === undefined) {
    throw new Error(`no branch ${name}`);
  }
  return found;
};

describe("cherry-pick-trailer", () => {
  const original = branch("feature/x", [commit("c2"), commit("c1")]);

  it("links a copy whose trailers name commits of another tracked branch", () => {
    const copy = branch("x-dev", [
      copyOf("c2", { cherryPickedFrom: [sha("c2")] }),
      copyOf("c1", { cherryPickedFrom: [sha("c1")] }),
    ]);
    expect(cherryPickTrailerEvidence(copy, context([original, copy]))).toEqual([
      {
        branch: { repositoryId: BACKEND, branchName: "x-dev" },
        target: onBranch("feature/x"),
        kind: "cherry-pick-trailer",
        confidence: "strong",
        role: "env-copy",
        forEnvironment: "dev",
        sourceBranch: "feature/x",
        parentBranch: null,
        detail: `commit ${short("copy-c2")} is cherry-pick -x of ${short("c2")} on feature/x (and 1 more)`,
      },
    ]);
  });

  it("takes the copy environment from its PR base before its name", () => {
    const copy = branch("copy-one", [copyOf("c1", { cherryPickedFrom: [sha("c1")] })]);
    const pulls = [pullRequest(9, "copy-one", { baseRef: "uat" })];
    const [finding] = cherryPickTrailerEvidence(copy, context([original, copy], pulls));
    expect(finding?.forEnvironment).toBe("uat");
    expect(
      cherryPickTrailerEvidence(copy, context([original, copy]))[0]?.forEnvironment,
    ).toBeNull();
  });

  it("accepts an upper-case trailer SHA", () => {
    const copy = branch("x-dev", [copyOf("c1", { cherryPickedFrom: [sha("c1").toUpperCase()] })]);
    expect(cherryPickTrailerEvidence(copy, context([original, copy]))).toHaveLength(1);
  });

  it.each([
    ["an unknown SHA", sha("nowhere")],
    ["an abbreviated SHA", sha("c1").slice(0, 12)],
    ["text that is not a SHA", `${sha("c1").slice(0, 39)}z`],
  ])("ignores %s", (__name, trailer) => {
    const copy = branch("x-dev", [copyOf("c1", { cherryPickedFrom: [trailer] })]);
    expect(cherryPickTrailerEvidence(copy, context([original, copy]))).toEqual([]);
  });

  it("ignores a trailer naming its own commit or a commit in another repo", () => {
    const self = branch("x-dev", [commit("d2", { cherryPickedFrom: [sha("d1")] }), commit("d1")]);
    expect(cherryPickTrailerEvidence(self, context([self]))).toEqual([]);
    const elsewhere = branch("feature/x", [commit("c1")], { repositoryId: PORTAL });
    const copy = branch("x-dev", [copyOf("c1", { cherryPickedFrom: [sha("c1")] })]);
    expect(cherryPickTrailerEvidence(copy, context([elsewhere, copy]))).toEqual([]);
  });

  it("ignores trailers naming commits of environment branches", () => {
    const formerEnvironment = branch("uat", [commit("c1")], { deletedAt: T1 });
    const copy = branch("x-dev", [copyOf("c1", { cherryPickedFrom: [sha("c1")] })]);
    expect(cherryPickTrailerEvidence(copy, context([formerEnvironment, copy]))).toEqual([]);
  });

  it("links to a deleted branch as strong, whenever it was deleted", () => {
    const copy = branch("x-dev", [copyOf("c1", { cherryPickedFrom: [sha("c1")] })], {
      firstSeenAt: T1,
    });
    const deletedLater = { ...original, deletedAt: T2 };
    expect(cherryPickTrailerEvidence(copy, context([deletedLater, copy]))[0]?.confidence).toBe(
      "strong",
    );
    const deletedBefore = { ...original, deletedAt: T0 };
    const [finding] = cherryPickTrailerEvidence(copy, context([deletedBefore, copy]));
    expect(finding?.confidence).toBe("strong");
    expect(finding?.detail).not.toContain("deleted");
  });

  it("links a copy made after the original was merged and deleted (strong)", () => {
    const merged = branch("feature/x", [commit("a"), commit("b")], { deletedAt: T1 });
    const copy = branch(
      "feature/x--uat",
      [
        copyOf("a", { cherryPickedFrom: [sha("a")], patchId: "conflicted-a" }),
        copyOf("b", { cherryPickedFrom: [sha("b")], patchId: "conflicted-b" }),
      ],
      { firstSeenAt: T2, forkedFrom: "uat" },
    );
    expect(cherryPickTrailerEvidence(copy, context([merged, copy]))).toEqual([
      expect.objectContaining({ target: onBranch("feature/x"), confidence: "strong" }),
    ]);
  });

  it("attributes a trailer to the branch that authored the commit, not stacks or merges of it", () => {
    const parent = branch("feature/x", [commit("a"), commit("b")]);
    const child = branch("feature/x-child", [commit("k"), commit("a"), commit("b")]);
    const merger = branch("feature/other", [commit("o"), commit("a"), commit("b")]);
    const copy = branch("feature/copy", [
      copyOf("a", { cherryPickedFrom: [sha("a")] }),
      copyOf("b", { cherryPickedFrom: [sha("b")] }),
    ]);
    expect(cherryPickTrailerEvidence(copy, context([parent, child, merger, copy]))).toEqual([
      expect.objectContaining({ target: onBranch("feature/x"), confidence: "strong" }),
    ]);
    const big = branch("feature/big", [
      commit("z1"),
      commit("z2"),
      commit("z3"),
      copyOf("a", { cherryPickedFrom: [sha("a")] }),
    ]);
    expect(cherryPickTrailerEvidence(big, context([parent, child, merger, big]))).toEqual([
      expect.objectContaining({ target: onBranch("feature/x"), confidence: "medium" }),
    ]);
  });

  it("gives medium to each owner when the authoring branch is ambiguous", () => {
    const first = branch("feature/x", [commit("b"), commit("a")]);
    const second = branch("feature/z", [commit("c"), commit("a")]);
    const copy = branch("x-dev", [copyOf("a", { cherryPickedFrom: [sha("a")] })]);
    const found = cherryPickTrailerEvidence(copy, context([first, second, copy]));
    expect(found.map(({ target, confidence }) => [target, confidence])).toEqual([
      [onBranch("feature/x"), "medium"],
      [onBranch("feature/z"), "medium"],
    ]);
  });

  it("is strong only when trailer commits reach the overlap threshold of its own commits", () => {
    const source = branch(
      "feature/x",
      ["c4", "c3", "c2", "c1"].map((label) => commit(label)),
    );
    const picks = ["c4", "c3", "c2", "c1"].map((label) =>
      copyOf(label, { cherryPickedFrom: [sha(label)] }),
    );
    const enough = branch("x-dev", [commit("own"), ...picks]);
    expect(cherryPickTrailerEvidence(enough, context([source, enough]))[0]?.confidence).toBe(
      "strong",
    );
    const short = branch("x-dev", [commit("own1"), commit("own2"), ...picks.slice(1)]);
    expect(cherryPickTrailerEvidence(short, context([source, short]))[0]?.confidence).toBe(
      "medium",
    );
    const onePick = branch("feature/y", [
      ...[..."mnopqrst"].map((label) => commit(label)),
      copyOf("c1", { cherryPickedFrom: [sha("c1")] }),
    ]);
    expect(cherryPickTrailerEvidence(onePick, context([source, onePick]))).toEqual([
      expect.objectContaining({ target: onBranch("feature/x"), confidence: "medium" }),
    ]);
  });

  it("ignores a pick it only inherited from another tracked branch", () => {
    const source = branch("feature/x", [commit("a"), commit("b")]);
    const picker = branch("feature/w", [
      commit("w1"),
      copyOf("a", { cherryPickedFrom: [sha("a")] }),
    ]);
    const inheritor = branch("feature/y", [
      commit("y1"),
      commit("w1"),
      copyOf("a", { cherryPickedFrom: [sha("a")] }),
    ]);
    expect(cherryPickTrailerEvidence(inheritor, context([source, picker, inheritor]))).toEqual([]);
  });

  it("keeps the evidence of the branch that made the pick when another branch merged it", () => {
    const source = branch("feature/x", [commit("a"), commit("b")]);
    const pick = copyOf("a", { cherryPickedFrom: [sha("a")] });
    const picker = branch("feature/w", [commit("w1"), pick]);
    const inheritor = branch("feature/y", [commit("y1"), commit("w1"), pick]);
    const all = context([source, picker, inheritor]);
    expect(cherryPickTrailerEvidence(picker, all)).toEqual([
      expect.objectContaining({ target: onBranch("feature/x"), confidence: "medium" }),
    ]);
    expect(cherryPickTrailerEvidence(inheritor, all)).toEqual([]);
    const onlyPick = branch("feature/w", [pick]);
    const merger = branch("feature/y", [commit("y1"), pick]);
    expect(cherryPickTrailerEvidence(onlyPick, context([source, onlyPick, merger]))).toEqual([
      expect.objectContaining({ target: onBranch("feature/x"), confidence: "strong" }),
    ]);
  });

  it("never takes a deleted branch as the source", () => {
    const copy = branch("x-dev", [copyOf("c1", { cherryPickedFrom: [sha("c1")] })], {
      deletedAt: T2,
    });
    expect(cherryPickTrailerEvidence(copy, context([original, copy]))).toEqual([]);
  });
});

describe("pr-base", () => {
  const parent = branch("feature/x", [commit("c1")]);
  const child = branch("feature/y", [commit("y1"), commit("c1")]);

  it("links a PR based on another tracked branch as its stack child", () => {
    const pulls = [pullRequest(5, "feature/y", { baseRef: "feature/x" })];
    expect(pullRequestBaseEvidence(child, context([parent, child], pulls))).toEqual([
      {
        branch: { repositoryId: BACKEND, branchName: "feature/y" },
        target: onBranch("feature/x"),
        kind: "pr-base",
        confidence: "strong",
        role: "stack",
        forEnvironment: null,
        sourceBranch: null,
        parentBranch: "feature/x",
        detail: "PR #5 targets feature/x",
      },
    ]);
  });

  it("counts a merged PR from this branch", () => {
    const pulls = [
      pullRequest(5, "feature/y", { baseRef: "feature/x", state: "merged", headSha: sha("c1") }),
    ];
    expect(pullRequestBaseEvidence(child, context([parent, child], pulls))).toHaveLength(1);
  });

  it("counts a merged PR whose head is the branch head, a merge commit outside its change set", () => {
    const mergeHead = branch("feature/y", [commit("y1"), commit("c1")], {
      headSha: sha("merge-y"),
    });
    const pulls = [
      pullRequest(5, "feature/y", {
        baseRef: "feature/x",
        state: "merged",
        headSha: sha("merge-y"),
        mergedAt: T1,
      }),
    ];
    expect(pullRequestBaseEvidence(mergeHead, context([parent, mergeHead], pulls))).toHaveLength(1);
  });

  it("ignores a merged PR into an older branch whose name a newer branch reused", () => {
    const oldChild = branch("feature/child", [commit("k1")]);
    const newParent = branch("feature/parent", [commit("n1")], { firstSeenAt: T2 });
    const pulls = [
      pullRequest(5, "feature/child", {
        state: "merged",
        baseRef: "feature/parent",
        headSha: sha("k1"),
        mergedAt: T0,
      }),
    ];
    expect(pullRequestBaseEvidence(oldChild, context([oldChild, newParent], pulls))).toEqual([]);
  });

  it("counts a merged PR when its base holds the head or was seen by the time it merged", () => {
    const oldChild = branch("feature/child", [commit("k1")]);
    const merged = (mergedAt: string) => [
      pullRequest(5, "feature/child", {
        state: "merged",
        baseRef: "feature/parent",
        headSha: sha("k1"),
        mergedAt,
      }),
    ];
    const holding = branch("feature/parent", [commit("n1"), commit("k1")], { firstSeenAt: T2 });
    expect(
      pullRequestBaseEvidence(oldChild, context([oldChild, holding], merged(T0))),
    ).toHaveLength(1);
    const seen = branch("feature/parent", [commit("n1")], { firstSeenAt: T1 });
    expect(pullRequestBaseEvidence(oldChild, context([oldChild, seen], merged(T1)))).toHaveLength(
      1,
    );
    expect(pullRequestBaseEvidence(oldChild, context([oldChild, seen], merged(T0)))).toEqual([]);
  });

  it.each([
    ["an environment base", { baseRef: "dev" }],
    ["an untracked base", { baseRef: "someone-else" }],
    ["its own name as base", { baseRef: "feature/y" }],
    [
      "a closed, unmerged PR",
      { baseRef: "feature/x", state: "closed" as const, headSha: sha("y1") },
    ],
    ["a PR from a fork", { baseRef: "feature/x", headRepositoryFullName: "stranger/backend" }],
    ["a deleted fork", { baseRef: "feature/x", headRepositoryFullName: null }],
    [
      "a merged PR from an earlier branch of this name",
      { baseRef: "feature/x", state: "merged" as const },
    ],
  ])("ignores %s", (__name, changes) => {
    const pulls = [pullRequest(5, "feature/y", changes)];
    expect(pullRequestBaseEvidence(child, context([parent, child], pulls))).toEqual([]);
  });
});

describe("patch-id-overlap", () => {
  const original = branch(
    "feature/x",
    ["c5", "c4", "c3", "c2", "c1"].map((label) => commit(label)),
  );

  it(`links a copy when at least the threshold of its commits share patch-ids`, () => {
    const copy = branch(
      "x-dev",
      [commit("own"), copyOf("c4"), copyOf("c3"), copyOf("c2"), copyOf("c1")],
      { firstSeenAt: T1 },
    );
    expect(patchIdOverlapEvidence(copy, context([original, copy]))).toEqual([
      {
        branch: { repositoryId: BACKEND, branchName: "x-dev" },
        target: onBranch("feature/x"),
        kind: "patch-id-overlap",
        confidence: "strong",
        role: "env-copy",
        forEnvironment: "dev",
        sourceBranch: "feature/x",
        parentBranch: null,
        detail: "4 of 5 commits share patch-ids with feature/x (80%)",
      },
    ]);
  });

  it("stays below the threshold, and follows the configured one", () => {
    const copy = branch(
      "x-dev",
      [commit("a"), commit("b"), copyOf("c3"), copyOf("c2"), copyOf("c1")],
      { firstSeenAt: T1 },
    );
    expect(patchIdOverlapEvidence(copy, context([original, copy]))).toEqual([]);
    const lower = { ...SETTINGS, patchIdOverlapThreshold: 0.6 };
    expect(patchIdOverlapEvidence(copy, context([original, copy], [], [], lower))).toHaveLength(1);
  });

  it(`needs at least ${MIN_PATCH_ID_COMMITS} commits with patch-ids`, () => {
    const one = branch("x-dev", [copyOf("c1")], { firstSeenAt: T1 });
    expect(patchIdOverlapEvidence(one, context([original, one]))).toEqual([]);
    const two = branch("x-dev", [copyOf("c2"), copyOf("c1")], { firstSeenAt: T1 });
    expect(patchIdOverlapEvidence(two, context([original, two]))).toHaveLength(1);
  });

  it("counts only ordinary commits with patch-ids", () => {
    const copy = branch(
      "x-dev",
      [
        commit("empty", { patchId: null }),
        commit("resolution", { origin: "merge-resolution", patchId: "p-other" }),
        copyOf("c2"),
        copyOf("c1"),
      ],
      { firstSeenAt: T1 },
    );
    expect(patchIdOverlapEvidence(copy, context([original, copy]))[0]?.detail).toBe(
      "2 of 2 commits share patch-ids with feature/x (100%)",
    );
  });

  it("never counts commits shared by SHA, so a stack child is not a copy", () => {
    const child = branch("feature/y", [commit("y1"), ...(original.commits ?? [])], {
      firstSeenAt: T1,
    });
    expect(patchIdOverlapEvidence(child, context([original, child]))).toEqual([]);
  });

  it("compares with all of a feature in the repo and names the closest member", () => {
    const uatCopy = branch(
      "x-uat",
      [commit("uat-c5", { patchId: "p-c5" }), commit("uat-c4", { patchId: "p-c4" })],
      { firstSeenAt: T1 },
    );
    const portalTwin = branch("feature/x", [commit("c3"), commit("c2")], { repositoryId: PORTAL });
    const copy = branch("x-dev", [copyOf("c5"), copyOf("c4"), copyOf("c1")], { firstSeenAt: T2 });
    const feature: EvidenceFeature = {
      id: "F-0001",
      members: [
        { repositoryId: BACKEND, branchName: "feature/x" },
        { repositoryId: BACKEND, branchName: "x-uat" },
        { repositoryId: PORTAL, branchName: "feature/x" },
      ],
    };
    const found = patchIdOverlapEvidence(
      copy,
      context([original, uatCopy, portalTwin, copy], [], [feature]),
    );
    expect(found).toEqual([
      expect.objectContaining({
        target: { type: "feature", featureId: "F-0001" },
        sourceBranch: "feature/x",
        detail: "3 of 3 commits share patch-ids with feature F-0001 (100%)",
      }),
    ]);
  });

  it("points from the copy to the original, never back", () => {
    const copy = branch("x-dev", [copyOf("c2"), copyOf("c1")], { firstSeenAt: T1 });
    const small = branch("feature/x", [commit("c2"), commit("c1")]);
    expect(patchIdOverlapEvidence(small, context([small, copy]))).toEqual([]);
    // Seen in the same sync: the environment-named one is the copy.
    const sameTime = { ...copy, name: "dev/x", firstSeenAt: T0 };
    expect(patchIdOverlapEvidence(small, context([small, sameTime]))).toEqual([]);
    expect(patchIdOverlapEvidence(sameTime, context([small, sameTime]))).toHaveLength(1);
  });

  it("computes the share over every member of a feature, not only the closest", () => {
    const first = branch("feature/x", [commit("a2"), commit("a1")]);
    const second = branch("x-uat", [commit("b2"), commit("b1")]);
    const copy = branch("x-dev", [copyOf("a2"), copyOf("a1"), copyOf("b2"), copyOf("b1")], {
      firstSeenAt: T1,
    });
    const feature: EvidenceFeature = {
      id: "F-0001",
      members: [
        { repositoryId: BACKEND, branchName: "feature/x" },
        { repositoryId: BACKEND, branchName: "x-uat" },
      ],
    };
    expect(patchIdOverlapEvidence(copy, context([first, second, copy], [], [feature]))).toEqual([
      expect.objectContaining({
        confidence: "strong",
        sourceBranch: "feature/x",
        detail: "4 of 4 commits share patch-ids with feature F-0001 (100%)",
      }),
    ]);
  });

  it("is medium when the matched commits are only a small part of the target", () => {
    const big = branch(
      "feature/big",
      [..."abcdefghij"].map((label) => commit(label)).concat([copyOf("h1"), copyOf("h2")]),
    );
    const hotfix = branch("hotfix/login", [commit("h1"), commit("h2")], {
      firstSeenAt: T1,
      forkedFrom: "master",
    });
    expect(patchIdOverlapEvidence(hotfix, context([big, hotfix]))).toEqual([
      expect.objectContaining({ target: onBranch("feature/big"), confidence: "medium" }),
    ]);
  });

  it("leaves out commits it shares by SHA with any other tracked branch", () => {
    const parent = branch(
      "feature/x",
      ["a", "b", "c", "d"].map((label) => commit(label)),
    );
    const parentCopy = branch(
      "feature/x--uat",
      ["a", "b", "c", "d"].map((label) => copyOf(label)),
      { firstSeenAt: T1, forkedFrom: "uat" },
    );
    const child = branch("feature/y", [commit("y1"), ...(parent.commits ?? [])], {
      firstSeenAt: T2,
    });
    const feature: EvidenceFeature = {
      id: "F-0001",
      members: [{ repositoryId: BACKEND, branchName: "feature/x" }],
    };
    expect(
      patchIdOverlapEvidence(child, context([parent, parentCopy, child], [], [feature])),
    ).toEqual([]);
  });

  it("keeps a copy linked when a tracked stack child holds its commits", () => {
    const copy = branch("x-dev", [copyOf("c4"), copyOf("c3"), copyOf("c2"), copyOf("c1")], {
      firstSeenAt: T1,
    });
    const child = branch("feature/x-dev-child", [commit("k1"), ...(copy.commits ?? [])], {
      firstSeenAt: T2,
    });
    const all = context([original, copy, child]);
    expect(patchIdOverlapEvidence(copy, all)).toEqual([
      expect.objectContaining({
        target: onBranch("feature/x"),
        detail: "4 of 4 commits share patch-ids with feature/x (100%)",
      }),
    ]);
    expect(patchIdOverlapEvidence(child, all)).toEqual([]);
  });

  describe("a branch that merged another, which moved on since", () => {
    const labels = ["e", "d", "c", "b", "a"];
    const strongOf = (branches: EvidenceBranch[], pulls: PullRequest[]) =>
      evidenceFor(find(branches, "feature/y"), context(branches, pulls)).filter(
        (found) => found.confidence === "strong",
      );

    it("is no strong copy of the moved-on branch or its copies", () => {
      const branches = [
        branch(
          "feature/x",
          labels.map((label) => commit(label)),
        ),
        branch(
          "feature/x--uat",
          labels.map((label) => copyOf(label)),
          { firstSeenAt: T1, forkedFrom: "uat" },
        ),
        branch("feature/y", [commit("y1"), ...labels.slice(1).map((label) => commit(label))], {
          firstSeenAt: T2,
        }),
      ];
      const pulls = [
        pullRequest(1, "feature/x--uat", { baseRef: "uat" }),
        pullRequest(2, "feature/y"),
      ];
      expect(strongOf(branches, pulls)).toEqual([]);
    });

    it("is no strong copy when all were first seen in the same sync", () => {
      const branches = [
        branch(
          "feature/x",
          labels.map((label) => commit(label)),
        ),
        branch(
          "feature/x--uat",
          labels.map((label) => copyOf(label)),
          { forkedFrom: "uat" },
        ),
        branch("feature/y", [commit("y1"), ...labels.slice(1).map((label) => commit(label))]),
      ];
      const pulls = [
        pullRequest(1, "feature/x--uat", { baseRef: "uat", createdAt: T0 }),
        pullRequest(2, "feature/y", { createdAt: T1 }),
      ];
      expect(strongOf(branches, pulls)).toEqual([]);
    });
  });

  describe("a copy of a branch that has a stack child", () => {
    const labels = ["d", "c", "b", "a"];
    const parent = branch(
      "feature/x",
      labels.map((label) => commit(label)),
    );
    const child = branch("feature/x-child", [commit("k"), ...labels.map((label) => commit(label))]);

    it("is strong to the parent and medium to the child", () => {
      const copy = branch(
        "feature/x--uat",
        labels.map((label) => copyOf(label, { cherryPickedFrom: [sha(label)] })),
        { firstSeenAt: T1, forkedFrom: "uat" },
      );
      const pulls = [
        pullRequest(1, "feature/x-child", { baseRef: "feature/x" }),
        pullRequest(2, "feature/x--uat", { baseRef: "uat", createdAt: T1 }),
      ];
      const shared = context([parent, child, copy], pulls);
      expect(patchIdOverlapEvidence(copy, shared)).toEqual([
        expect.objectContaining({ target: onBranch("feature/x"), confidence: "strong" }),
        expect.objectContaining({ target: onBranch("feature/x-child"), confidence: "medium" }),
      ]);
      expect(cherryPickTrailerEvidence(copy, shared)).toEqual([
        expect.objectContaining({ target: onBranch("feature/x"), confidence: "strong" }),
      ]);
    });

    it("is medium to the feature holding only the child", () => {
      const copy = branch(
        "feature/x--uat",
        labels.map((label) => copyOf(label)),
        { firstSeenAt: T1, forkedFrom: "uat" },
      );
      const features: EvidenceFeature[] = [
        { id: "F-X", members: [{ repositoryId: BACKEND, branchName: "feature/x" }] },
        { id: "F-C", members: [{ repositoryId: BACKEND, branchName: "feature/x-child" }] },
      ];
      expect(patchIdOverlapEvidence(copy, context([parent, child, copy], [], features))).toEqual([
        expect.objectContaining({
          target: { type: "feature", featureId: "F-C" },
          confidence: "medium",
        }),
        expect.objectContaining({
          target: { type: "feature", featureId: "F-X" },
          confidence: "strong",
        }),
      ]);
    });
  });

  describe("when both were first seen in the same sync and names do not tell", () => {
    const first = branch("feature/payments", [commit("a"), commit("b"), commit("c")]);
    const second = branch("abc-release-payments", [copyOf("a"), copyOf("b"), copyOf("c")], {
      forkedFrom: "uat",
    });
    const confidences = (pulls: PullRequest[]) => {
      const shared = context([first, second], pulls);
      return [
        patchIdOverlapEvidence(first, shared).map((found) => found.confidence),
        patchIdOverlapEvidence(second, shared).map((found) => found.confidence),
      ];
    };

    it("is medium both ways without PRs that settle it", () => {
      expect(confidences([])).toEqual([["medium"], ["medium"]]);
      const sameDay = [
        pullRequest(1, "feature/payments", { createdAt: T1 }),
        pullRequest(2, "abc-release-payments", { createdAt: T1 }),
      ];
      expect(confidences(sameDay)).toEqual([["medium"], ["medium"]]);
    });

    it("takes the branch with the later PR as the copy", () => {
      const pulls = [
        pullRequest(1, "feature/payments", { createdAt: T0 }),
        pullRequest(2, "abc-release-payments", { createdAt: T1 }),
      ];
      expect(confidences(pulls)).toEqual([[], ["strong"]]);
      const reversed = [
        pullRequest(1, "feature/payments", { createdAt: T1 }),
        pullRequest(2, "abc-release-payments", { createdAt: T0 }),
      ];
      expect(confidences(reversed)).toEqual([["strong"], []]);
    });

    it("takes the branch with a PR into an environment as the copy", () => {
      const pulls = [
        pullRequest(1, "feature/payments", { createdAt: T1, baseRef: "feature/root" }),
        pullRequest(2, "abc-release-payments", { createdAt: T1, baseRef: "uat" }),
      ];
      expect(confidences(pulls)).toEqual([[], ["strong"]]);
      expect(confidences([pullRequest(2, "abc-release-payments", { baseRef: "uat" })])).toEqual([
        [],
        ["strong"],
      ]);
    });
  });
});

describe("env-suffix-name", () => {
  it.each(["x-dev", "x_dev", "dev/x", "x--dev", "feature/x-dev", "dev/feature/x"])(
    "suggests %s as a dev copy of feature/x",
    (name) => {
      const original = branch("feature/x", null);
      const copy = branch(name, null);
      expect(environmentNameEvidence(copy, context([original, copy]))).toEqual([
        {
          branch: { repositoryId: BACKEND, branchName: name },
          target: onBranch("feature/x"),
          kind: "env-suffix-name",
          confidence: "medium",
          role: "env-copy",
          forEnvironment: "dev",
          sourceBranch: "feature/x",
          parentBranch: null,
          detail: `${name} is feature/x plus environment dev`,
        },
      ]);
    },
  );

  it("finds nothing for the original, a lone suffixed name, or another repo", () => {
    const original = branch("feature/x", null);
    const copy = branch("x-dev", null);
    expect(environmentNameEvidence(original, context([original, copy]))).toEqual([]);
    expect(environmentNameEvidence(copy, context([copy]))).toEqual([]);
    const elsewhere = { ...original, repositoryId: PORTAL };
    expect(environmentNameEvidence(copy, context([elsewhere, copy]))).toEqual([]);
  });
});

describe("same-pr-title", () => {
  const first = branch("feature/x", null);
  const second = branch("x-dev", null);

  it("suggests branches whose PRs share a title", () => {
    const pulls = [
      pullRequest(1, "feature/x", { title: "Wallet limits for merchants" }),
      pullRequest(2, "x-dev", { title: "[WIP] wallet limits for merchants!" }),
    ];
    expect(samePullRequestTitleEvidence(second, context([first, second], pulls))).toEqual([
      {
        branch: { repositoryId: BACKEND, branchName: "x-dev" },
        target: onBranch("feature/x"),
        kind: "same-pr-title",
        confidence: "medium",
        role: null,
        forEnvironment: null,
        sourceBranch: null,
        parentBranch: null,
        detail: "PR #2 has the same title as #1 on feature/x",
      },
    ]);
  });

  it("ignores short, different and merely similar titles", () => {
    const check = (firstTitle: string, secondTitle: string) =>
      samePullRequestTitleEvidence(
        second,
        context(
          [first, second],
          [
            pullRequest(1, "feature/x", { title: firstTitle }),
            pullRequest(2, "x-dev", { title: secondTitle }),
          ],
        ),
      );
    expect(check("Fix", "Fix")).toEqual([]);
    expect(check("Wallet limits", "Login page redesign")).toEqual([]);
    expect(check("Wallet limits for merchants", "Wallet limit for merchants")).toEqual([]);
  });

  it("ignores the same title under different ticket keys, and matches shared or missing ones", () => {
    const check = (firstTitle: string, secondTitle: string) =>
      samePullRequestTitleEvidence(
        second,
        context(
          [first, second],
          [
            pullRequest(1, "feature/x", { title: firstTitle }),
            pullRequest(2, "x-dev", { title: secondTitle }),
          ],
        ),
      );
    expect(check("ABC-123 Update translations", "XYZ-9 Update translations")).toEqual([]);
    expect(check("ABC-123 Update translations", "Update translations")).toHaveLength(1);
    expect(check("ABC-1 ABC-2 Update translations", "[ABC-2] Update translations")).toHaveLength(1);
  });
});

describe("pr-mention", () => {
  const first = branch("feature/x", null);
  const second = branch("x-dev", null);
  const firstPull = pullRequest(1, "feature/x");

  it("suggests the branch of a stored PR this PR links to", () => {
    const pulls = [
      firstPull,
      pullRequest(2, "x-dev", { links: [{ owner: "ACME", repo: "Backend", number: 1 }] }),
    ];
    expect(pullRequestMentionEvidence(second, context([first, second], pulls))).toEqual([
      {
        branch: { repositoryId: BACKEND, branchName: "x-dev" },
        target: onBranch("feature/x"),
        kind: "pr-mention",
        confidence: "medium",
        role: null,
        forEnvironment: null,
        sourceBranch: null,
        parentBranch: null,
        detail: "PR #2 mentions #1 on feature/x",
      },
    ]);
  });

  it.each([
    ["a PR that is not in the store (#123456)", 123456],
    ["its own PR", 2],
    ["a stored PR whose branch is not tracked", 3],
  ])("ignores a link to %s", (__name, number) => {
    const pulls = [
      firstPull,
      pullRequest(3, "untracked"),
      pullRequest(2, "x-dev", { links: [{ owner: "acme", repo: "backend", number }] }),
    ];
    expect(pullRequestMentionEvidence(second, context([first, second], pulls))).toEqual([]);
  });

  it("suggests a tracked branch named in the body", () => {
    const pulls = [
      pullRequest(2, "x-dev", { body: "Copy of `feature/x`, for dev. See feature/x." }),
    ];
    expect(pullRequestMentionEvidence(second, context([first, second], pulls))).toEqual([
      expect.objectContaining({
        target: onBranch("feature/x"),
        detail: "PR #2 mentions branch feature/x",
      }),
    ]);
  });

  it("ignores single-word branch names, its own name and untracked names in the body", () => {
    const word = branch("payments", null);
    const pulls = [pullRequest(2, "x-dev", { body: "payments x-dev feature/unknown" })];
    expect(pullRequestMentionEvidence(second, context([word, second], pulls))).toEqual([]);
  });

  it("reads a huge body in linear time", () => {
    const body = `${"feature/".repeat(200_000)} ${"a-".repeat(100_000)}feature/x`;
    const pulls = [pullRequest(2, "x-dev", { body })];
    const started = performance.now();
    expect(pullRequestMentionEvidence(second, context([first, second], pulls))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("forked-from-feature-branch", () => {
  const parent = branch("feature/x", [commit("c2"), commit("c1")]);
  const child = branch("feature/y", [commit("y1"), commit("c2"), commit("c1")]);

  it("suggests a branch without a PR that holds all of another branch as its stack child", () => {
    expect(forkedFromFeatureBranchEvidence(child, context([parent, child]))).toEqual([
      {
        branch: { repositoryId: BACKEND, branchName: "feature/y" },
        target: onBranch("feature/x"),
        kind: "forked-from-feature-branch",
        confidence: "medium",
        role: "stack",
        forEnvironment: null,
        sourceBranch: null,
        parentBranch: "feature/x",
        detail: "holds all 2 commits of feature/x and adds 1",
      },
    ]);
  });

  it("picks the closest of a chain and ignores a sibling", () => {
    const grandparent = branch("feature/w", [commit("c1")]);
    const sibling = branch("feature/z", [commit("z1"), commit("c2"), commit("c1")]);
    const found = forkedFromFeatureBranchEvidence(
      child,
      context([grandparent, parent, sibling, child]),
    );
    expect(found.map((finding) => finding.parentBranch)).toEqual(["feature/x"]);
  });

  it("finds nothing with a PR, without own commits, or without a change set", () => {
    expect(
      forkedFromFeatureBranchEvidence(
        child,
        context([parent, child], [pullRequest(5, "feature/y")]),
      ),
    ).toEqual([]);
    const same = branch("feature/y", [commit("c2"), commit("c1")]);
    expect(forkedFromFeatureBranchEvidence(same, context([parent, same]))).toEqual([]);
    const unknown = branch("feature/y", null);
    expect(forkedFromFeatureBranchEvidence(unknown, context([parent, unknown]))).toEqual([]);
  });

  it("suggests a parent that moved on after the child was cut from it", () => {
    const movedOn = branch("feature/x", [commit("c3"), commit("c2"), commit("c1")]);
    expect(forkedFromFeatureBranchEvidence(child, context([movedOn, child]))).toEqual([
      expect.objectContaining({
        target: onBranch("feature/x"),
        confidence: "medium",
        parentBranch: "feature/x",
        detail: "holds the first 2 of 3 commits of feature/x and adds 1",
      }),
    ]);
  });

  it("finds nothing when it holds a later part of another branch but not its start", () => {
    const later = branch("feature/x", [commit("c3"), commit("c2"), commit("c1")]);
    const holdsLater = branch("feature/y", [commit("y1"), commit("c3"), commit("c2")]);
    expect(forkedFromFeatureBranchEvidence(holdsLater, context([later, holdsLater]))).toEqual([]);
  });

  it("finds nothing for a branch that merged another in after its own first commits", () => {
    // A merge lists what it brought in right after it, above the branch's older own commits.
    const merger = branch("feature/m", [commit("m2"), commit("c2"), commit("c1"), commit("m1")]);
    expect(forkedFromFeatureBranchEvidence(merger, context([parent, merger]))).toEqual([]);
  });
});

describe("same-author-files", () => {
  const authored = (label: string, email: string, files: string[] | undefined, authoredAt = T0) =>
    commit(label, {
      authorEmail: email,
      authoredAt,
      ...(files === undefined ? {} : { changedFiles: files }),
    });

  it("suggests branches by one author touching the same files close together", () => {
    const first = branch("feature/x", [
      authored("c1", "Alice@Example.com", ["src/a.ts", "src/b.ts"]),
    ]);
    const second = branch("feature/y", [authored("y1", "alice@example.com", ["src/b.ts"], T2)]);
    expect(sameAuthorFilesEvidence(second, context([first, second]))).toEqual([
      {
        branch: { repositoryId: BACKEND, branchName: "feature/y" },
        target: onBranch("feature/x"),
        kind: "same-author-files",
        confidence: "weak",
        role: null,
        forEnvironment: null,
        sourceBranch: null,
        parentBranch: null,
        detail: "same author, 1 shared file, started 2 days apart from feature/x",
      },
    ]);
  });

  it("matches PR authors by login", () => {
    const first = branch("feature/x", [commit("c1", { changedFiles: ["a.ts"] })]);
    const second = branch("feature/y", [commit("y1", { changedFiles: ["a.ts"] })]);
    const pulls = [
      pullRequest(1, "feature/x", { authorLogin: "Alice" }),
      pullRequest(2, "feature/y", { authorLogin: "alice" }),
    ];
    expect(sameAuthorFilesEvidence(second, context([first, second], pulls))).toHaveLength(1);
  });

  it.each([
    ["another author", "bob@example.com", ["src/b.ts"], T2],
    ["no shared file", "alice@example.com", ["src/c.ts"], T2],
    ["no file list", "alice@example.com", undefined, T2],
    [
      "too far apart",
      "alice@example.com",
      ["src/b.ts"],
      new Date(Date.parse(T0) + CREATED_CLOSE_TOGETHER_MS + DAY).toISOString(),
    ],
  ])("finds nothing with %s", (__name, email, files, authoredAt) => {
    const first = branch("feature/x", [
      authored("c1", "alice@example.com", ["src/a.ts", "src/b.ts"]),
    ]);
    const second = branch("feature/y", [authored("y1", email, files, authoredAt)]);
    expect(sameAuthorFilesEvidence(second, context([first, second]))).toEqual([]);
  });
});

describe("cross-repo evidence", () => {
  const backend = branch("feature/wallet-limits", [
    commit("c1", { authorEmail: "alice@example.com" }),
  ]);
  const portal = branch(
    "wallet-limits",
    [commit("p1", { authorEmail: "alice@example.com", authoredAt: T1 })],
    {
      repositoryId: PORTAL,
    },
  );
  const portalPull = pullRequest(7, "wallet-limits", {
    repositoryId: PORTAL,
    title: "Wallet limits screen",
  });

  it("links a branch whose PR links a stored PR in another tracked repo (strong)", () => {
    const pulls = [
      portalPull,
      pullRequest(1, "feature/wallet-limits", {
        links: [{ owner: "acme", repo: "portal", number: 7 }],
      }),
    ];
    expect(crossRepoPullRequestLinkEvidence(backend, context([backend, portal], pulls))).toEqual([
      {
        branch: { repositoryId: BACKEND, branchName: "feature/wallet-limits" },
        target: onBranch("wallet-limits", PORTAL),
        kind: "cross-repo-pr-link",
        confidence: "strong",
        role: null,
        forEnvironment: null,
        sourceBranch: null,
        parentBranch: null,
        detail: "PR #1 links acme/portal#7 on wallet-limits",
      },
    ]);
    expect(pullRequestMentionEvidence(backend, context([backend, portal], pulls))).toEqual([]);
  });

  it.each([
    ["a PR not in the store", { owner: "acme", repo: "portal", number: 99 }],
    ["an untracked repo", { owner: "acme", repo: "mobile", number: 7 }],
    ["a stored PR whose branch is not tracked", { owner: "acme", repo: "portal", number: 8 }],
  ])("ignores a link to %s", (__name, link) => {
    const pulls = [
      portalPull,
      pullRequest(8, "untracked", { repositoryId: PORTAL }),
      pullRequest(1, "feature/wallet-limits", { links: [link] }),
    ];
    expect(crossRepoPullRequestLinkEvidence(backend, context([backend, portal], pulls))).toEqual(
      [],
    );
  });

  it("suggests the same name ignoring kind prefixes (medium)", () => {
    expect(crossRepoBranchNameEvidence(backend, context([backend, portal]))).toEqual([
      expect.objectContaining({
        target: onBranch("wallet-limits", PORTAL),
        kind: "cross-repo-branch-name",
        confidence: "medium",
        detail: "portal has wallet-limits, the same name ignoring kind prefixes",
      }),
    ]);
  });

  it("ignores short names and same-repo names", () => {
    const shortBackend = branch("feature/ui", null);
    const shortPortal = branch("ui", null, { repositoryId: PORTAL });
    expect(crossRepoBranchNameEvidence(shortBackend, context([shortBackend, shortPortal]))).toEqual(
      [],
    );
    const sameRepo = { ...portal, repositoryId: BACKEND };
    expect(crossRepoBranchNameEvidence(backend, context([backend, sameRepo]))).toEqual([]);
  });

  it("suggests a very similar PR title in another repo (medium)", () => {
    const pulls = [
      portalPull,
      pullRequest(1, "feature/wallet-limits", { title: "[WIP] Wallet limit screen" }),
    ];
    expect(crossRepoPullRequestTitleEvidence(backend, context([backend, portal], pulls))).toEqual([
      expect.objectContaining({
        target: onBranch("wallet-limits", PORTAL),
        kind: "cross-repo-pr-title",
        confidence: "medium",
        detail: "PR #1 has a title like portal#7 on wallet-limits",
      }),
    ]);
    const unlike = [
      portalPull,
      pullRequest(1, "feature/wallet-limits", { title: "Payments retry job" }),
    ];
    expect(crossRepoPullRequestTitleEvidence(backend, context([backend, portal], unlike))).toEqual(
      [],
    );
    const otherTickets = [
      pullRequest(7, "wallet-limits", {
        repositoryId: PORTAL,
        title: "PAY-1 Wallet limits screen",
      }),
      pullRequest(1, "feature/wallet-limits", { title: "PAY-2 Wallet limits screen" }),
    ];
    expect(
      crossRepoPullRequestTitleEvidence(backend, context([backend, portal], otherTickets)),
    ).toEqual([]);
  });

  it("suggests the same author starting close together in another repo (weak)", () => {
    expect(crossRepoAuthorTimeEvidence(backend, context([backend, portal]))).toEqual([
      expect.objectContaining({
        target: onBranch("wallet-limits", PORTAL),
        kind: "cross-repo-author-time",
        confidence: "weak",
        detail: "same author in portal, started 1 day apart on wallet-limits",
      }),
    ]);
    const later = {
      ...portal,
      commits: [
        commit("p1", { authorEmail: "alice@example.com", authoredAt: "2026-12-01T00:00:00.000Z" }),
      ],
    };
    expect(crossRepoAuthorTimeEvidence(backend, context([backend, later]))).toEqual([]);
  });
});

describe("evidenceFor", () => {
  const original = branch("feature/x", [commit("c2"), commit("c1")]);
  const copy = branch("x-dev", [copyOf("c2", { cherryPickedFrom: [sha("c2")] }), copyOf("c1")], {
    firstSeenAt: T1,
  });
  const pulls = [
    pullRequest(1, "feature/x", { title: "Wallet limits for merchants" }),
    pullRequest(2, "x-dev", { title: "Wallet limits for merchants", baseRef: "dev" }),
  ];

  it("runs every rule and orders the findings by rule, then target", () => {
    const found = evidenceFor(copy, context([original, copy], pulls));
    expect(found.map((finding) => finding.kind)).toEqual([
      "cherry-pick-trailer",
      "patch-id-overlap",
      "env-suffix-name",
      "same-pr-title",
    ]);
    expect(
      found.every(
        (finding) => finding.target.type !== "branch" || finding.target.branchName !== "x-dev",
      ),
    ).toBe(true);
  });

  it("gives the same answer whatever the input order", () => {
    const forward = evidenceFor(copy, context([original, copy], pulls));
    const backward = evidenceFor(copy, context([copy, original], [...pulls].reverse()));
    expect(backward).toEqual(forward);
  });

  it("finds nothing for an environment branch or an unknown repo", () => {
    const environment = branch("dev", [copyOf("c1", { cherryPickedFrom: [sha("c1")] })]);
    expect(evidenceFor(environment, context([original, environment]))).toEqual([]);
    const stranger = { ...copy, repositoryId: "repo-unknown" };
    expect(evidenceFor(stranger, context([original, stranger]))).toEqual([]);
  });

  it("gives the original only the symmetric title suggestion", () => {
    const shared = context([original, copy], pulls);
    expect(
      evidenceFor(find([original, copy], "feature/x"), shared).map((finding) => finding.kind),
    ).toEqual(["same-pr-title"]);
  });

  it("runs every rule over very long unicode names quickly", () => {
    const base = `feature/${"💸-حد-".repeat(20_000)}x`;
    const long = branch(base, [commit("c1")]);
    const longCopy = branch(`${base}--dev`, [copyOf("c1", { cherryPickedFrom: [sha("c1")] })], {
      firstSeenAt: T1,
    });
    const portalTwin = branch(base, null, { repositoryId: PORTAL });
    const started = performance.now();
    const found = evidenceFor(longCopy, context([long, longCopy, portalTwin]));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(found.map((finding) => finding.kind)).toEqual([
      "cherry-pick-trailer",
      "env-suffix-name",
    ]);
  });

  describe("over many branches sharing commits", () => {
    const BRANCH_COUNT = 100;
    const SHARED_COUNT = 49;
    // Every shared commit is a `-x` pick of the next one, so each trailer has many owners.
    const shared = Array.from({ length: SHARED_COUNT }, (_, i) =>
      commit(`s${i}`, { cherryPickedFrom: [sha(`s${(i + 1) % SHARED_COUNT}`)] }),
    );
    const elapsed = (branches: EvidenceBranch[]): number => {
      const started = performance.now();
      const all = context(branches);
      for (const each of branches) {
        evidenceFor(each, all);
      }
      return performance.now() - started;
    };

    it("runs every rule quickly when they all merged the same picked commits", () => {
      const branches = Array.from({ length: BRANCH_COUNT }, (_, i) =>
        branch(`feature/b${i}`, [commit(`own${i}`), ...shared]),
      );
      expect(elapsed(branches)).toBeLessThan(3000);
    }, 60_000);

    it("runs every rule quickly over stacks on one branch of picked commits", () => {
      const parent = branch("feature/parent", shared);
      const children = Array.from({ length: BRANCH_COUNT }, (_, i) =>
        branch(`feature/child${i}`, [commit(`own${i}`), ...shared]),
      );
      expect(elapsed([parent, ...children])).toBeLessThan(3000);
    }, 60_000);

    it("runs every rule quickly over a chain of stacks and over unrelated branches", () => {
      const chained = Array.from({ length: BRANCH_COUNT }, (_, i) =>
        commit(`c${i}`, { cherryPickedFrom: [sha(`c${(i + 1) % BRANCH_COUNT}`)] }),
      );
      const chain = Array.from({ length: BRANCH_COUNT }, (_, i) =>
        branch(`feature/chain${String(i).padStart(3, "0")}`, chained.slice(0, i + 1).toReversed()),
      );
      expect(elapsed(chain)).toBeLessThan(3000);
      const unrelated = Array.from({ length: BRANCH_COUNT }, (_, i) =>
        branch(
          `feature/b${i}`,
          Array.from({ length: 50 }, (_, j) =>
            commit(
              `b${i}-${j}`,
              j % 2 === 1 ? { cherryPickedFrom: [sha(`b${(i + 1) % BRANCH_COUNT}-${j}`)] } : {},
            ),
          ),
        ),
      );
      expect(elapsed(unrelated)).toBeLessThan(3000);
    }, 60_000);
  });
});
