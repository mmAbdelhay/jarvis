// PT lib/feature/member-display.test.ts, with the Arabic beside PT's English.
import { describe, expect, it } from "vitest";
import type { FeatureMember, LinkEvidence, PullRequest } from "@jarvis/core/tracker";

import {
  describeRole,
  evidenceOf,
  groupMembersByRepository,
  pullRequestFlags,
  pullRequestStateLabel,
  pullRequestsOf,
  sourceLabel,
} from "./member-display.js";

const member = (overrides: Partial<FeatureMember> = {}): FeatureMember => ({
  featureId: "F-0001",
  repositoryId: "repo-backend",
  branchName: "feature/login",
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  source: "auto",
  linkedAt: "2026-11-01T10:00:00.000Z",
  ...overrides,
});

const pullRequest = (overrides: Partial<PullRequest> = {}): PullRequest => ({
  repositoryId: "repo-backend",
  number: 12,
  title: "Login",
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

describe("describeRole", () => {
  it("words each role with what it records", () => {
    expect(describeRole(member(), "en")).toBe("Main");
    expect(
      describeRole(
        member({ role: "env-copy", forEnvironment: "uat", sourceBranch: "feature/login" }),
        "en",
      ),
    ).toBe("Copy for uat of feature/login");
    expect(describeRole(member({ role: "env-copy" }), "en")).toBe(
      "Copy for an unknown environment of an unknown branch",
    );
    expect(describeRole(member({ role: "stack", parentBranch: "feature/base" }), "en")).toBe(
      "Stack on feature/base",
    );
    expect(describeRole(member({ role: "stack" }), "en")).toBe("Stack on an unknown parent");
  });

  it("words each role in Arabic, keeping the branch names", () => {
    expect(describeRole(member(), "ar")).not.toBe("Main");
    const copy = describeRole(
      member({ role: "env-copy", forEnvironment: "uat", sourceBranch: "feature/login" }),
      "ar",
    );
    expect(copy).toContain("uat");
    expect(copy).toContain("feature/login");
    expect(copy).not.toContain("Copy for");
    expect(describeRole(member({ role: "stack" }), "ar")).not.toContain("unknown");
  });
});

describe("source and state labels", () => {
  it("words them as PT does, and differently in Arabic", () => {
    expect([sourceLabel("auto", "en"), sourceLabel("manual", "en")]).toEqual(["Auto", "Manual"]);
    expect(
      (["open", "closed", "merged"] as const).map((state) => pullRequestStateLabel(state, "en")),
    ).toEqual(["Open", "Closed", "Merged"]);
    expect(sourceLabel("auto", "ar")).not.toBe("Auto");
    expect(pullRequestStateLabel("merged", "ar")).not.toBe("Merged");
  });
});

describe("groupMembersByRepository", () => {
  it("follows the repo order, keeps repos with no branch yet, and adds unlisted repos last", () => {
    const backend = member();
    const copy = member({ branchName: "feature/login-uat", role: "env-copy" });
    const stray = member({ repositoryId: "repo-other", branchName: "x" });

    expect(
      groupMembersByRepository([stray, backend, copy], ["repo-portal", "repo-backend"]),
    ).toEqual([
      { repositoryId: "repo-portal", members: [] },
      { repositoryId: "repo-backend", members: [backend, copy] },
      { repositoryId: "repo-other", members: [stray] },
    ]);
  });
});

describe("pullRequestsOf and evidenceOf", () => {
  it("picks a member’s PRs by repo and head branch", () => {
    const own = pullRequest();
    const otherRepo = pullRequest({ repositoryId: "repo-portal" });
    const otherBranch = pullRequest({ headRef: "feature/other" });

    expect(pullRequestsOf(member(), [own, otherRepo, otherBranch])).toEqual([own]);
  });

  it("picks a member’s evidence by repo and branch", () => {
    const evidence: LinkEvidence = {
      id: 1,
      featureId: "F-0001",
      repositoryId: "repo-backend",
      branchName: "feature/login",
      source: "auto",
      kind: "pr-base",
      confidence: "strong",
      detail: "PR #3 targets feature/login",
      createdAt: "2026-11-01T10:00:00.000Z",
    };

    expect(evidenceOf(member(), [evidence, { ...evidence, id: 2, branchName: "x" }])).toEqual([
      evidence,
    ]);
  });
});

describe("pullRequestFlags", () => {
  it("words the problems of an open PR", () => {
    expect(pullRequestFlags(pullRequest(), "en")).toEqual([]);
    expect(
      pullRequestFlags(
        pullRequest({
          draft: true,
          mergeableState: "dirty",
          checksState: "failing",
          reviewState: "changes-requested",
        }),
        "en",
      ),
    ).toEqual(["draft", "conflict", "checks failing", "changes requested"]);
    expect(
      pullRequestFlags(pullRequest({ checksState: "pending", reviewState: "pending" }), "en"),
    ).toEqual(["checks pending", "review pending"]);
  });

  it("has no flags for a merged or closed PR", () => {
    expect(
      pullRequestFlags(pullRequest({ state: "merged", mergeableState: "dirty" }), "en"),
    ).toEqual([]);
    expect(pullRequestFlags(pullRequest({ state: "closed", draft: true }), "en")).toEqual([]);
  });

  it("words every flag in Arabic", () => {
    const flags = pullRequestFlags(
      pullRequest({
        draft: true,
        mergeableState: "dirty",
        checksState: "pending",
        reviewState: "changes-requested",
      }),
      "ar",
    );
    expect(flags).toHaveLength(4);
    for (const flag of flags) expect(flag).not.toMatch(/[a-z]/);
  });
});
