import { describe, expect, it } from "vitest";
import type { ExistingTracker, RepoFacts } from "./draft.js";
import { checkDraft } from "./check.js";
import { draftHeuristic } from "./heuristic.js";

const group = { group: "A", projects: ["shop"], workspaceId: null };
function facts(branches: string[], defaultBranch: string | null = "main"): RepoFacts {
  return {
    projectName: "shop",
    owner: "acme",
    name: "shop",
    defaultBranch,
    branches,
    truncated: false,
    profileId: "p1",
  };
}

describe("draftHeuristic", () => {
  it("maps develop/staging/main to dev/uat/prod", () => {
    const d = draftHeuristic(group, [facts(["develop", "staging", "main"])], undefined);
    expect(d.environments).toEqual(["dev", "uat", "prod"]);
    const cells = d.repos[0]!.cells;
    // develop is only a usual name for dev (I5): a guess, not a sure.
    expect(cells.dev).toMatchObject({ branch: "develop", confidence: "guess" });
    expect(cells.uat).toMatchObject({
      branch: "staging",
      confidence: "guess",
      reason: "staging is a usual UAT branch",
    });
    expect(cells.prod).toMatchObject({
      branch: "main",
      confidence: "sure",
      reason: "Default branch on GitHub",
    });
    expect(d.drafted).toBe("heuristic");
  });
  it("qa counts as uat", () => {
    const d = draftHeuristic(group, [facts(["qa", "main"])], undefined);
    expect(d.repos[0]!.cells.uat).toMatchObject({ branch: "qa", confidence: "guess" });
  });
  it("matches case-insensitively and names exact branches", () => {
    const d = draftHeuristic(group, [facts(["DEV", "uat", "release/uat"])], undefined);
    expect(d.repos[0]!.cells.dev).toMatchObject({
      branch: "DEV",
      confidence: "sure",
      reason: "Branch named DEV",
    });
    expect(d.repos[0]!.cells.uat).toMatchObject({ branch: "uat", confidence: "sure" });
  });
  it("master is prod when it is the default branch", () => {
    const d = draftHeuristic(group, [facts(["master", "main"], "master")], undefined);
    expect(d.repos[0]!.cells.prod).toMatchObject({ branch: "master", confidence: "sure" });
  });
  it("no branches → all none", () => {
    const d = draftHeuristic(group, [facts([], null)], undefined);
    for (const env of ["dev", "uat", "prod"]) {
      expect(d.repos[0]!.cells[env]).toEqual({
        branch: null,
        confidence: "none",
        reason: `No ${env.toUpperCase()}-like branch found`,
        reasonCode: { code: "no-like-branch", params: { env: env.toUpperCase() } },
      });
    }
  });
  it("defaultBranch null and no main/master → prod none", () => {
    const d = draftHeuristic(group, [facts(["develop", "trunk"], null)], undefined);
    expect(d.repos[0]!.cells.prod?.branch).toBeNull();
    expect(d.repos[0]!.cells.prod?.confidence).toBe("none");
  });
  it("no access repo gets none cells", () => {
    const d = draftHeuristic(group, [{ ...facts(["main"]), profileId: null }], undefined);
    expect(d.repos[0]!.cells.prod).toEqual({
      branch: null,
      confidence: "none",
      reason: "No access to this repo",
      reasonCode: { code: "no-access" },
    });
  });
  it("existing tracker: mapped cells kept, differing guess becomes an unaccepted suggestion, no environment removed", () => {
    const existing: ExistingTracker = {
      workspaceId: "w1",
      name: "Shop",
      projectKey: "shop",
      environments: ["prod", "demo"],
      repos: [
        {
          owner: "Acme",
          name: "Shop",
          label: "shop",
          profileId: "p1",
          mapping: { prod: "release", dev: "develop" },
        },
      ],
    };
    const d = draftHeuristic(
      { group: "existing:w1", projects: ["shop"], workspaceId: "w1" },
      [facts(["develop", "uat", "main", "release"])],
      existing,
    );
    // R20: an existing tracker keeps exactly its own environments; none are appended.
    expect(d.environments).toEqual(["prod", "demo"]);
    expect(d.existingEnvironments).toEqual(["prod", "demo"]);
    expect(d.workspaceId).toBe("w1");
    const repo = d.repos[0]!;
    expect(repo.existing).toBe(true);
    expect(repo.cells.prod).toEqual({
      branch: "release",
      confidence: "sure",
      reason: "Already set",
    });
    expect(d.suggestions).toEqual([
      {
        kind: "branch",
        target: "acme/shop:prod",
        from: "release",
        to: "main",
        reason: "Default branch on GitHub",
        reasonCode: { code: "default-branch" },
        accepted: false,
      },
    ]);
  });
  it("names the draft from the common prefix of several projects", () => {
    const d = draftHeuristic(
      { group: "A", projects: ["shop-web", "shop-api"], workspaceId: null },
      [],
      undefined,
    );
    expect(d.name).toBe("shop");
    expect(d.linkProject).toBe("shop-web");
    const e = draftHeuristic(
      { group: "A", projects: ["web", "api"], workspaceId: null },
      [],
      undefined,
    );
    expect(e.name).toBe("web");
  });
  it("defaultBranch outside a truncated branch list still maps prod and survives checkDraft", () => {
    const f = { ...facts(["develop"], "trunk"), truncated: true };
    const d = draftHeuristic(group, [f], undefined);
    expect(d.repos[0]?.cells.prod).toMatchObject({ branch: "trunk", confidence: "sure" });
    expect(checkDraft(d, [f], undefined).repos[0]?.cells.prod?.branch).toBe("trunk");
  });
  it("existing mapped cell is kept even without access", () => {
    const existing: ExistingTracker = {
      workspaceId: "w1",
      name: "Shop",
      projectKey: null,
      environments: ["dev"],
      repos: [
        {
          owner: "acme",
          name: "shop",
          label: "shop",
          profileId: "p1",
          mapping: { dev: "develop" },
        },
      ],
    };
    const d = draftHeuristic(
      { group: "existing:w1", projects: ["shop"], workspaceId: "w1" },
      [{ ...facts(["main"]), profileId: null }],
      existing,
    );
    expect(d.repos[0]?.cells.dev).toEqual({
      branch: "develop",
      confidence: "sure",
      reason: "Already set",
    });
    expect(Object.keys(d.repos[0]?.cells ?? {})).toEqual(["dev"]);
    expect(d.suggestions).toEqual([]);
  });
});
