import { describe, expect, it } from "vitest";

import type { ActionPlan, ForcePushGuardResult, Repository } from "@jarvis/core/tracker";

import { ActionFailedWithOutcome } from "./action-failure.js";
import type { ActionTools } from "./action-tools.js";
import {
  copyBranchName,
  headUsability,
  orderOldestFirst,
  pullRequestBody,
  pullRequestTitle,
  sendToEnvironmentExecutor,
} from "./send-to-environment.js";

const sha = (character: string) => character.repeat(40);

describe("copyBranchName", () => {
  it("fills the settings pattern", () => {
    expect(copyBranchName("{branch}--{env}", "fix-x", "dev")).toBe("fix-x--dev");
    expect(copyBranchName("{env}/{branch}", "hotfix/y", "uat")).toBe("uat/hotfix/y");
  });
});

describe("orderOldestFirst", () => {
  it("orders by the history, not by the change set's own listing", () => {
    // Topo order, children first: c is a merge's side listed after it in the change set.
    const topo = [sha("d"), sha("m"), sha("c"), sha("b"), sha("a")];

    expect(orderOldestFirst(topo, [sha("d"), sha("c"), sha("a")])).toEqual([
      sha("a"),
      sha("c"),
      sha("d"),
    ]);
  });

  it("refuses a commit the history doesn't hold rather than guess its place", () => {
    expect(() => orderOldestFirst([sha("a")], [sha("a"), sha("b")])).toThrow(
      /order can't be told/u,
    );
  });
});

describe("headUsability", () => {
  const member = { branchName: "hotfix/y", deletedAt: null };

  it("is usable while its branch is there, merged PR or not", () => {
    expect(headUsability(member, sha("a"))).toEqual({ usable: true });
  });

  it("is not usable once its branch is gone", () => {
    expect(headUsability({ ...member, deletedAt: "2026-01-03T00:00:00Z" }, sha("a"))).toEqual({
      usable: false,
      reason: "hotfix/y is gone from the remote",
    });
    expect(headUsability(member, null)).toEqual({
      usable: false,
      reason: "hotfix/y is gone from the remote",
    });
  });
});

describe("PR text", () => {
  it("takes the member PR's latest title, else the feature's", () => {
    expect(
      pullRequestTitle(
        "Fix x",
        [
          { title: "Old title", updatedAt: "2026-01-01T00:00:00Z" },
          { title: "Fix the x bug", updatedAt: "2026-01-02T00:00:00Z" },
        ],
        "dev",
      ),
    ).toBe("Fix the x bug → dev");
    expect(pullRequestTitle("Fix x", [], "uat")).toBe("Fix x → uat");
  });

  it("names the feature and lists the copied commits in the body", () => {
    const body = pullRequestBody({ id: "F-0007", title: "Fix x" }, "dev", "copy", [
      { sha: sha("a"), subject: "First" },
      { sha: sha("b"), subject: "Second" },
    ]);

    expect(body).toContain("Sends F-0007 (Fix x) to dev.");
    expect(body).toContain("cherry-pick -x");
    expect(body).toContain(`- ${sha("a").slice(0, 12)} First\n- ${sha("b").slice(0, 12)} Second`);
  });
});

describe("running a copy", () => {
  const repository: Repository = {
    id: "repo-1",
    workspaceId: "workspace-1",
    owner: "acme",
    name: "backend",
    label: "backend",
    accountProfileId: "profile-1",
    environments: [{ environment: "dev", branch: "dev" }],
    enabled: true,
  };
  // Anything that would touch git or GitHub throws: the check must stop the part before it.
  const tools = new Proxy({} as ActionTools, {
    get: (_target, name) => {
      if (name === "getRepository") {
        return () => Promise.resolve(repository);
      }
      if (name === "sweepOrphanWorktrees") {
        return () => Promise.resolve();
      }
      if (name === "describeFailure") {
        return (error: unknown) => String(error);
      }
      return () => {
        throw new Error(`called tools.${String(name)}`);
      };
    },
  });
  const plan = (guard: ActionPlan["guard"]): ActionPlan => ({
    planId: "plan-1",
    kind: "send-to-environment",
    target: { featureId: "F-0001", environment: "dev" },
    state: "confirmed",
    steps: [],
    accounts: [
      { repositoryId: "repo-1", githubLogin: "jane", commitName: "Jane", commitEmail: "j@x.test" },
    ],
    expectedConflicts: [],
    guard,
    refused: false,
    needsGuardOverride: false,
    preconditions: [
      { repositoryId: "repo-1", branch: "dev", sha: sha("e") },
      { repositoryId: "repo-1", branch: "fix-x", sha: sha("f") },
      { repositoryId: "repo-1", branch: "fix-x--dev", sha: null },
    ],
    requestedBy: { type: "user" },
    createdAt: "2026-11-10T09:00:00.000Z",
    expiresAt: "2026-11-10T09:30:00.000Z",
    executorData: {
      featureId: "F-0001",
      environment: "dev",
      parts: [
        {
          repositoryId: "repo-1",
          route: "copy",
          environmentBranch: "dev",
          environmentSha: sha("e"),
          memberBranch: "fix-x",
          memberSha: sha("f"),
          copyBranch: "fix-x--dev",
          commits: [{ sha: sha("a"), subject: "Fix x" }],
          title: "Fix x → dev",
          body: "Sends F-0001.",
        },
      ],
    },
  });
  const guardFor = (changes: Partial<ForcePushGuardResult>): ForcePushGuardResult => ({
    repositoryId: "repo-1",
    branch: "fix-x--dev",
    verdict: "allowed",
    refusals: [],
    leaseSha: null,
    protectionKnown: false,
    teammateCommits: [],
    teammatePullRequests: [],
    teammateAuthors: [],
    ...changes,
  });

  it.each([
    ["no guard entry", []],
    ["a lease on an existing branch", [guardFor({ leaseSha: sha("b") })]],
    ["a teammate verdict", [guardFor({ verdict: "teammate-branch" })]],
  ])("pushes nothing with %s for the copy branch", async (_case, guard) => {
    const run = sendToEnvironmentExecutor.execute(plan(guard), {
      now: () => new Date("2026-11-10T09:05:00Z"),
      actionId: "action-1",
      tools,
    });

    await expect(run).rejects.toBeInstanceOf(ActionFailedWithOutcome);
    await expect(run).rejects.toThrow(
      "backend: failed: the plan's force-push guard didn't allow the copy branch as a new branch; nothing was pushed.",
    );
  });
});
