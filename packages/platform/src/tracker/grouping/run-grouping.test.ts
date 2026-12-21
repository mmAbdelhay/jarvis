import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { GroupPlan, SuggestionPlan } from "@jarvis/core/tracker";

import { type FeatureStoreSeed, seedFeatureStore } from "../__fixtures__/feature-store.js";
import { createTestDatabase, type TestDatabase } from "../__fixtures__/test-database.js";
import { getMember, setAutomaticMember } from "../settings/feature-members.js";
import { createFeature, getFeature } from "../settings/features.js";
import { listSuggestions } from "../settings/grouping-suggestions.js";
import { insertRepository, listRepositories } from "../settings/repositories.js";
import { insertWorkspace } from "../settings/workspaces.js";

import { applyPlan } from "./run-grouping.js";

const AT = new Date("2026-11-02T10:00:00.000Z");

const emptyPlan = (): GroupPlan => ({
  removals: [],
  reusedManualMembers: [],
  newFeatures: [],
  merges: [],
  placements: [],
  refreshes: [],
  suggestions: [],
  withdrawals: [],
});

// Plans are made per workspace, so only a hand-made plan reaches the cross-workspace safety net.
describe("applyPlan across workspaces", () => {
  let store: TestDatabase;
  let seed: FeatureStoreSeed;
  let appId: string;

  beforeEach(async () => {
    store = await createTestDatabase();
    seed = seedFeatureStore(store.database);
    const mobile = insertWorkspace(store.database, "Mobile");
    const [backend] = listRepositories(store.database);
    appId = insertRepository(store.database, {
      owner: "acme",
      name: "app",
      label: "app",
      accountProfileId: backend?.accountProfileId ?? "",
      workspaceId: mobile.id,
    }).id;
    seed.track(seed.repositoryId, "a", "c", "x");
    seed.track(appId, "b");
  });

  afterEach(async () => {
    await store.close();
  });

  /** An automatic feature with one automatic main member. */
  const featureWithMain = (repositoryId: string, branchName: string): string => {
    const workspaceId = String(
      store.database.prepare("SELECT workspace_id FROM repositories WHERE id = ?").get(repositoryId)
        ?.workspace_id,
    );
    const feature = createFeature(
      store.database,
      { source: "auto", title: branchName, kind: "feature", workspaceId },
      AT,
    );
    setAutomaticMember(
      store.database,
      { repositoryId, branchName, featureId: feature.id, role: "main" },
      AT,
    );
    return feature.id;
  };

  const suggestion = (target: SuggestionPlan["target"]): SuggestionPlan => ({
    repositoryId: seed.repositoryId,
    branchName: "x",
    role: "main",
    forEnvironment: null,
    sourceBranch: null,
    parentBranch: null,
    target,
    kind: "same-pr-title",
    confidence: "medium",
    detail: "Same PR title",
  });

  it("refuses and counts a merge of two workspaces’ features, and merges within one", () => {
    const web = featureWithMain(seed.repositoryId, "a");
    const app = featureWithMain(appId, "b");
    const sameWorkspace = featureWithMain(seed.repositoryId, "c");

    const counts = applyPlan(
      store.database,
      {
        ...emptyPlan(),
        merges: [
          { survivorId: web, mergedId: app, branch: { repositoryId: appId, branchName: "b" } },
          {
            survivorId: web,
            mergedId: sameWorkspace,
            branch: { repositoryId: seed.repositoryId, branchName: "c" },
          },
        ],
      },
      AT,
    );

    expect(counts).toMatchObject({ merged: 1, refused: 1 });
    expect(getMember(store.database, appId, "b")?.featureId).toBe(app);
    expect(getFeature(store.database, app)?.id).toBe(app);
    expect(getFeature(store.database, sameWorkspace)?.id).toBe(web);
  });

  it("stores no suggestion into another workspace’s feature or branch, but one within it", () => {
    const app = featureWithMain(appId, "b");
    const web = featureWithMain(seed.repositoryId, "a");

    const counts = applyPlan(
      store.database,
      {
        ...emptyPlan(),
        suggestions: [
          suggestion({ type: "feature", featureId: app }),
          suggestion({ type: "branch", repositoryId: appId, branchName: "b" }),
          suggestion({ type: "feature", featureId: web }),
        ],
      },
      AT,
    );

    expect(counts.suggested).toBe(1);
    expect(listSuggestions(store.database).map(({ target }) => target)).toEqual([
      { type: "feature", featureId: web },
    ]);
  });
});
