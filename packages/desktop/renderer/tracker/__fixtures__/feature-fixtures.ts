// Test builders for the feature screen: PT renderer testing/feature-fixtures.ts, same data. A
// feature detail and status report that use every field the screen shows. Types only.
import type {
  FeatureDetail,
  FeatureDetailMember,
  FeatureMember,
  FeatureStatusReport,
  PullRequest,
  StackNode,
  StackTree,
} from "@jarvis/core/tracker";

import {
  commit,
  environmentCell,
  featureMember,
  featureSummary,
  repository,
  repositoryStatus,
} from "./fake-tracker.js";

export { commit };

export const PORTAL = repository({ id: "repo-portal", name: "portal", label: "portal" });
export const MOBILE = repository({ id: "repo-mobile", name: "mobile", label: "mobile" });

export const member = (overrides: Partial<FeatureMember> = {}): FeatureMember =>
  featureMember(overrides);

export const detailMember = (
  overrides: Partial<FeatureDetailMember> = {},
): FeatureDetailMember => ({
  ...member(),
  headSha: "1234567890abcdef1234567890abcdef12345678",
  deletedAt: null,
  ...overrides,
});

export const pullRequest = (overrides: Partial<PullRequest> = {}): PullRequest => ({
  repositoryId: "repo-backend",
  number: 12,
  title: "Login page",
  body: null,
  authorLogin: "someone",
  headRef: "feature/login",
  headSha: "abcdef0123456789",
  headRepositoryFullName: "acme/backend",
  baseRef: "dev",
  state: "open",
  draft: false,
  mergeableState: "clean",
  checksState: "passing",
  reviewState: "approved",
  mergeCommitSha: null,
  mergeMethodGuess: null,
  url: "https://github.com/acme/backend/pull/12",
  labels: [],
  links: [],
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
  mergedAt: null,
  closedAt: null,
  ...overrides,
});

export const stackNode = (overrides: Partial<StackNode> = {}): StackNode => ({
  branchName: "feature/login-api",
  parentBranch: "feature/login",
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

const MEMBERS: FeatureDetailMember[] = [
  detailMember(),
  detailMember({
    branchName: "feature/login-uat",
    role: "env-copy",
    forEnvironment: "uat",
    sourceBranch: "feature/login",
    source: "manual",
  }),
  detailMember({
    branchName: "feature/login-api",
    role: "stack",
    parentBranch: "feature/login",
    headSha: "fedcba9876543210fedcba9876543210fedcba98",
    deletedAt: "2026-11-03T08:00:00.000Z",
  }),
  detailMember({ repositoryId: "repo-portal", headSha: null }),
];

export const richDetail = (overrides: Partial<FeatureDetail> = {}): FeatureDetail => ({
  ...featureSummary({
    id: "F-0001",
    title: "Login page",
    kind: "bug",
    kindGuessed: true,
    state: "done",
    doneAt: "2026-11-03T10:00:00.000Z",
    originBase: "dev",
    targetEnvironments: ["dev", "uat", "staging", "master"],
    holds: [
      {
        environment: "master",
        note: "Waiting for QA sign-off",
        createdAt: "2026-11-02T09:00:00.000Z",
      },
    ],
    notes: "Ship with the mobile part.",
    members: MEMBERS,
    repositoryIds: ["repo-backend", "repo-portal", "repo-mobile"],
    extraRepositoryIds: ["repo-mobile"],
  }),
  members: MEMBERS,
  evidence: [
    {
      id: 1,
      featureId: "F-0001",
      repositoryId: "repo-backend",
      branchName: "feature/login-uat",
      source: "auto",
      kind: "env-suffix-name",
      confidence: "strong",
      detail: "feature/login-uat is feature/login with the uat suffix",
      createdAt: "2026-11-01T11:00:00.000Z",
    },
    {
      id: 2,
      featureId: "F-0001",
      repositoryId: "repo-backend",
      branchName: "feature/login-uat",
      source: "manual",
      kind: "manual",
      confidence: "strong",
      detail: "Linked by hand",
      createdAt: "2026-11-01T12:00:00.000Z",
    },
  ],
  suggestions: [
    {
      id: 7,
      repositoryId: "repo-portal",
      branchName: "feature/login-copy",
      target: { type: "feature", featureId: "F-0001" },
      role: "main",
      forEnvironment: null,
      sourceBranch: null,
      parentBranch: null,
      kind: "cross-repo-pr-title",
      confidence: "medium",
      detail: "Same PR title as backend #12",
      state: "open",
      createdAt: "2026-11-02T10:00:00.000Z",
      decidedAt: null,
      targetFeatureId: "F-0001",
    },
    {
      id: 8,
      repositoryId: "repo-backend",
      branchName: "feature/login-api",
      target: { type: "feature", featureId: "F-0009" },
      role: "main",
      forEnvironment: null,
      sourceBranch: null,
      parentBranch: null,
      kind: "same-author-files",
      confidence: "weak",
      detail: "Same author and files as F-0009",
      state: "open",
      createdAt: "2026-11-02T11:00:00.000Z",
      decidedAt: null,
      targetFeatureId: "F-0009",
    },
  ],
  pullRequests: [
    pullRequest({
      draft: true,
      mergeableState: "dirty",
      checksState: "failing",
      reviewState: "changes-requested",
    }),
    pullRequest({
      number: 13,
      title: "Login to master",
      baseRef: "master",
      state: "merged",
      headSha: "9999999000000",
      url: "https://github.com/acme/backend/pull/13",
    }),
    pullRequest({
      repositoryId: "repo-portal",
      number: 14,
      title: "Portal login",
      url: "https://github.com/acme/portal/pull/14",
    }),
  ],
  ...overrides,
});

const MISSING = [1, 2, 3, 4, 5, 6].map((index) => commit(`m${index}00000000`, `Missing ${index}`));

const BACKEND_STACK: StackTree = {
  featureId: "F-0001",
  repositoryId: "repo-backend",
  mainBranches: ["feature/login"],
  nodes: [
    stackNode({
      children: ["feature/login-ui"],
      merged: { by: "presence" },
      onMain: "present",
      pullRequest: {
        number: 20,
        title: "API part",
        url: "https://github.com/acme/backend/pull/20",
        headRef: "feature/login-api",
        flags: [],
        mergeableState: "clean",
      },
    }),
    stackNode({
      branchName: "feature/login-ui",
      parentBranch: "feature/login-api",
      depth: 2,
      conflict: true,
      needsRebase: { reason: "parent-squashed", pullRequestNumber: 20 },
      pullRequest: {
        number: 21,
        title: "UI part",
        url: "https://github.com/acme/backend/pull/21",
        headRef: "feature/login-ui",
        flags: ["conflict"],
        mergeableState: "dirty",
      },
      parentAhead: [commit("pa000000", "Parent fix", "feature/login-api")],
      ownCommits: [commit("own00000", "UI change", "feature/login-ui")],
    }),
    stackNode({
      branchName: "feature/login-ok",
      mergeable: true,
      merged: { by: "pull-request", pullRequestNumber: 22 },
      onMain: "present",
    }),
    stackNode({
      branchName: "feature/login-old",
      parentBranch: "feature/gone",
      depth: null,
      abandoned: true,
      onMain: "unknown",
      needsRebase: {
        reason: "parent-moved",
        missingParentCommits: [commit("mp000000", "Moved", "feature/gone")],
      },
      ownCommits: null,
      unreadable: { branchName: "feature/login-old", detail: "no-boundary" },
    }),
  ],
  mergeOrder: ["feature/login-ui", "feature/login-ok"],
  nextMergeable: "feature/login-ok",
  collapse: "incomplete",
  problems: [
    { kind: "unknown-parent", branchName: "feature/login-old", parentBranch: "feature/gone" },
    { kind: "cycle", branches: ["feature/a", "feature/b"] },
  ],
  warnings: [
    {
      environment: "uat",
      environmentBranch: "uat",
      pullRequestNumber: 12,
      state: "open",
      headRef: "feature/login",
    },
  ],
};

export const richReport = (overrides: Partial<FeatureStatusReport> = {}): FeatureStatusReport => {
  const feature = richDetail();
  const drift = {
    repositoryId: "repo-backend",
    environment: "uat",
    copyBranch: "feature/login-uat",
    sourceBranch: "feature/login",
    behind: [commit("b1000000", "Behind change")],
    onlyOnCopy: [commit("c1000000", "Copy-only fix", "feature/login-uat")],
    unknownCommits: [{ ...commit("u2000000", "Empty on source"), reason: "empty-commit" as const }],
  };
  return {
    feature,
    status: {
      featureId: "F-0001",
      repositoryIds: feature.repositoryIds,
      environments: [
        environmentCell("dev", "partial", {
          flags: ["draft"],
          repositories: [
            repositoryStatus({
              environment: "dev",
              status: "partial",
              flags: ["draft", "conflict"],
              pullRequests: [
                {
                  number: 12,
                  title: "Login page",
                  url: "https://github.com/acme/backend/pull/12",
                  headRef: "feature/login",
                  flags: ["draft", "conflict", "review-pending"],
                  reviewPending: "changes-requested",
                },
              ],
              members: [member()],
              presentCommits: [
                { ...commit("p1000000", "Exact"), matchedBy: "sha" },
                {
                  ...commit("p2000000", "Picked"),
                  matchedBy: "patch-id",
                  environmentSha: "e2000000",
                },
                {
                  ...commit("p3000000", "Squashed"),
                  matchedBy: "pull-request",
                  pullRequestNumber: 12,
                },
                {
                  ...commit("p4000000", "Combined"),
                  matchedBy: "combined-diff",
                  environmentSha: "e4000000",
                },
                {
                  ...commit("p5000000", "Paired"),
                  matchedBy: "patch-id",
                  environmentSha: "e5000000",
                  pairedThrough: "f5000000",
                },
              ],
              missingCommits: MISSING,
              unknownCommits: [
                { ...commit("u1000000", "Merge fix"), reason: "unmatched-merge-resolution" },
              ],
              carriedCommits: [commit("k1000000", "Unrelated dev work", "dev")],
            }),
            repositoryStatus({ repositoryId: "repo-portal", environment: "dev", status: "in" }),
          ],
        }),
        environmentCell("uat", "unknown", {
          copyDrift: true,
          repositories: [
            repositoryStatus({
              environment: "uat",
              environmentBranch: "uat",
              status: "pr-open",
              copyDrift: [drift],
            }),
            repositoryStatus({
              repositoryId: "repo-portal",
              environment: "uat",
              environmentBranch: "uat",
              status: "unknown",
              unknown: { reason: "unreadable", branchName: "feature/login", detail: "no-boundary" },
            }),
          ],
        }),
        environmentCell("staging", "missing", {
          repositories: [
            repositoryStatus({
              environment: "staging",
              environmentBranch: "staging",
              status: "missing",
            }),
            repositoryStatus({
              repositoryId: "repo-portal",
              environment: "staging",
              environmentBranch: "staging",
              status: "not-targeted",
            }),
          ],
        }),
        environmentCell("master", "blocked-by-stack", {
          repositories: [
            repositoryStatus({
              environment: "master",
              environmentBranch: "main",
              status: "blocked-by-stack",
            }),
            repositoryStatus({
              repositoryId: "repo-portal",
              environment: "master",
              environmentBranch: "master",
              status: "held",
              hold: feature.holds[0],
            }),
          ],
        }),
        environmentCell("sandbox", "not-targeted", { repositories: [] }),
      ],
    },
    stackTrees: [BACKEND_STACK],
    copyDrift: [drift],
    ...overrides,
  };
};
