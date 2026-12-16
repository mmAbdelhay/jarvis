import { describe, expect, it } from "vitest";

import type { ActionPlan, CleanupItem, Repository } from "@jarvis/core/tracker";

import type { ActionConflict } from "../settings/action-conflicts.js";

import { ActionFailedWithOutcome } from "./action-failure.js";
import type { ActionTools } from "./action-tools.js";
import {
  deleteBranchesExecutor,
  type DeletionFacts,
  judgeDeletion,
  localRefusal,
} from "./delete-branches.js";

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

const repository: Repository = {
  id: "repo-backend",
  workspaceId: "workspace-1",
  owner: "acme",
  name: "backend",
  label: "backend",
  accountProfileId: "work",
  environments: [
    { environment: "dev", branch: "dev" },
    { environment: "master", branch: "master" },
  ],
  enabled: true,
};

const item = (branchName: string): CleanupItem => ({
  repositoryId: repository.id,
  branchName,
  headSha: SHA,
  reasons: ["merged-everywhere"],
  lastCommitAt: null,
  idleDays: 40,
  lastAuthor: "Jane Doe",
  featureId: null,
  unmergedCommits: 0,
  openPullRequestNumbers: [],
  openPullRequestsInto: [],
  detail: "merged into every environment",
});

const facts = (changes: Partial<DeletionFacts> = {}): DeletionFacts => ({
  repository,
  cleanup: [item("old")],
  defaultBranch: "master",
  conflicts: [],
  features: new Map(),
  tips: new Map([["old", SHA]]),
  ...changes,
});

describe("judgeDeletion", () => {
  it("plans a cleanup branch still at its listed head, leased there", () => {
    expect(judgeDeletion(facts(), "old")).toMatchObject({
      deletable: true,
      deletion: { branch: "old", leaseSha: SHA, activeFeatureMark: null },
    });
  });

  it("refuses a branch that moved since the cleanup list was read", () => {
    expect(judgeDeletion(facts({ tips: new Map([["old", OTHER]]) }), "old")).toEqual({
      deletable: false,
      refusal: "it moved since the cleanup list was read; sync, then plan again",
    });
  });

  it("refuses a branch whose tip is missing from the mirror", () => {
    expect(judgeDeletion(facts({ tips: new Map([["old", null]]) }), "old")).toEqual({
      deletable: false,
      refusal: "it isn't in the mirror any more; sync, then plan again",
    });
  });

  it("refuses every branch while the default branch is unknown, as the guard does", () => {
    expect(judgeDeletion(facts({ defaultBranch: undefined }), "old")).toMatchObject({
      deletable: false,
    });
  });
});

describe("a run stopped before any delete", () => {
  it("fails with an empty branch list, saying nothing was deleted", async () => {
    const plan: ActionPlan = {
      planId: "plan-1",
      kind: "delete-branches",
      target: { repositoryId: repository.id, branches: ["old"] },
      state: "confirmed",
      steps: [
        {
          kind: "delete-branch",
          repositoryId: repository.id,
          branch: "old",
          leaseSha: SHA,
          detail: "",
        },
      ],
      accounts: [],
      expectedConflicts: [],
      guard: [],
      refused: false,
      needsGuardOverride: false,
      preconditions: [],
      requestedBy: { type: "user" },
      createdAt: "2026-11-11T10:00:00.000Z",
      expiresAt: "2026-11-11T10:30:00.000Z",
      executorData: {
        repositoryId: repository.id,
        expectedCount: 1,
        branches: [
          {
            branch: "old",
            leaseSha: SHA,
            reasons: ["merged-everywhere"],
            lastAuthor: null,
            idleDays: null,
            unmergedCommits: 0,
            featureId: null,
            activeFeatureMark: null,
          },
        ],
      },
    };
    // Only what runs before the loop; the cleanup read fails.
    const tools = {
      getRepository: () => Promise.resolve(repository),
      listCleanup: () => Promise.reject(new Error("store locked")),
      describeFailure: (error: unknown) => (error instanceof Error ? error.message : String(error)),
    } as unknown as ActionTools;

    const running = deleteBranchesExecutor.execute(plan, {
      now: () => new Date(),
      actionId: "action-1",
      tools,
    });

    await expect(running).rejects.toBeInstanceOf(ActionFailedWithOutcome);
    await expect(running).rejects.toMatchObject({
      outcome: {
        summary:
          "backend: the branches couldn't be checked again before deleting (store locked); nothing was deleted.",
        details: [],
        branches: [],
      },
    });
  });
});

describe("localRefusal", () => {
  it("passes a branch the guard and conflicts allow", () => {
    expect(localRefusal(facts(), "old")).toBeUndefined();
  });

  it("refuses an environment branch and the default branch", () => {
    const moved = facts({
      repository: {
        ...repository,
        environments: [...repository.environments, { environment: "uat", branch: "old" }],
      },
    });
    expect(localRefusal(moved, "old")).toBe("it is an environment branch");
    expect(localRefusal(facts({ defaultBranch: "old" }), "old")).toBe("it is a protected branch");
  });

  it("refuses a branch with a kept conflict", () => {
    const conflict = { actionId: "action-1", copyBranch: "old--uat", sourceBranch: "old" };
    expect(localRefusal(facts({ conflicts: [conflict as ActionConflict] }), "old")).toBe(
      "it has a kept conflict of action action-1; continue or abort it first",
    );
  });
});
