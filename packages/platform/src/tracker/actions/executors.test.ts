import { describe, expect, it } from "vitest";

import type { ActionPlan, Repository } from "@jarvis/core/tracker";

import type { ActionTools } from "./action-tools.js";
import { productionActionExecutors, testNoopExecutor } from "./executors.js";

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

const now = new Date("2026-11-10T09:00:00Z");

// The test kind never reaches for the service, so nothing here may be called.
const tools = new Proxy({} as ActionTools, {
  get: (_target, name) => () => {
    throw new Error(`test-noop called tools.${String(name)}`);
  },
});

describe("action executors", () => {
  // The test kind is injected by tests only.
  it("registers the real kinds in production, never test-noop", () => {
    expect([...productionActionExecutors().keys()]).toEqual([
      "send-to-environment",
      "continue-conflict",
      "sync-copy",
      "merge-stack-next",
      "rebase-stack-child",
      "delete-branches",
      "restore-branch",
    ]);
  });

  it("plans test-noop as note steps that change nothing", async () => {
    const draft = await testNoopExecutor.plan({ target: {}, repository: undefined, now, tools });

    expect(draft).toEqual({
      steps: [{ kind: "note", detail: "A test action: nothing will change." }],
      repositoryIds: [],
      expectedConflicts: [],
      dependsOn: [],
      rewrites: [],
    });
  });

  it("makes test-noop depend on a target branch, so freshness can be tried, without rewriting it", async () => {
    const draft = await testNoopExecutor.plan({
      target: { repositoryId: repository.id, branch: "feature/login" },
      repository,
      now,
      tools,
    });

    expect(draft.steps.map(({ kind }) => kind)).toEqual(["note", "note"]);
    expect(draft.repositoryIds).toEqual(["repo-1"]);
    expect(draft.dependsOn).toEqual([{ repositoryId: "repo-1", branch: "feature/login" }]);
    expect(draft.rewrites).toEqual([]);
  });

  it("runs test-noop by reporting success", async () => {
    const outcome = await testNoopExecutor.execute({} as ActionPlan, {
      now: () => now,
      actionId: "action-1",
      tools,
    });

    expect(outcome).toEqual({ summary: "The test action ran; nothing was changed.", details: [] });
  });
});
