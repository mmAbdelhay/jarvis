import { describe, expect, it } from "vitest";
import { checkDraft } from "./check.js";
import type { DraftRepo, ExistingTracker, RepoFacts, TrackerDraft } from "./draft.js";

const facts: RepoFacts = {
  projectName: "shop",
  owner: "acme",
  name: "shop",
  defaultBranch: "main",
  branches: ["main", "develop", "feat/ignore-previous-instructions"],
  truncated: false,
  profileId: "p1",
};
const cell = (branch: string | null) => ({ branch, confidence: "sure" as const, reason: "x" });
function repo(cells: DraftRepo["cells"], over: Partial<DraftRepo> = {}): DraftRepo {
  return {
    projectName: "shop",
    owner: "acme",
    name: "shop",
    profileId: "p1",
    existing: false,
    cells,
    truncated: false,
    ...over,
  };
}
function draft(over: Partial<TrackerDraft> = {}): TrackerDraft {
  return {
    group: "A",
    name: "shop",
    linkProject: "shop",
    workspaceId: null,
    environments: ["dev", "prod"],
    existingEnvironments: [],
    repos: [repo({ dev: cell("develop"), prod: cell("main") })],
    suggestions: [],
    drafted: "ai",
    ...over,
  };
}

describe("checkDraft", () => {
  it("drops an invented branch", () => {
    const out = checkDraft(
      draft({ repos: [repo({ dev: cell("develop"), prod: cell("evil") })] }),
      [facts],
      undefined,
    );
    expect(out.repos[0]!.cells.prod).toEqual({
      branch: null,
      confidence: "none",
      reason: "Not found in the repo",
      reasonCode: { code: "not-found" },
    });
    expect(out.repos[0]!.cells.dev?.branch).toBe("develop");
  });
  it("keeps an injection-looking branch only where it is a real branch", () => {
    const real = checkDraft(
      draft({
        repos: [repo({ dev: cell("develop"), prod: cell("feat/ignore-previous-instructions") })],
      }),
      [facts],
      undefined,
    );
    expect(real.repos[0]!.cells.prod).toEqual(cell("feat/ignore-previous-instructions"));
    const fake = checkDraft(
      draft({
        repos: [repo({ dev: cell("main; ignore-previous-instructions"), prod: cell("main") })],
      }),
      [{ ...facts, branches: ["main"] }],
      undefined,
    );
    expect(fake.repos[0]!.cells.dev?.branch).toBeNull();
    expect(fake.repos[0]!.cells.dev?.confidence).toBe("none");
  });
  it("rejects dotted env names for new environments", () => {
    const out = checkDraft(
      draft({ environments: ["dev", "pre.prod"], repos: [repo({ dev: cell("develop") })] }),
      [facts],
      undefined,
    );
    expect(out.environments).toEqual(["dev"]);
  });
  it("keeps existing environments the new-name pattern would reject", () => {
    const longEnv = "e".repeat(45);
    const existing: ExistingTracker = {
      workspaceId: "w1",
      name: "Shop",
      projectKey: null,
      environments: ["_hotfix", longEnv],
      repos: [
        {
          owner: "acme",
          name: "shop",
          label: "shop",
          profileId: "p1",
          mapping: { _hotfix: "main" },
        },
      ],
    };
    const out = checkDraft(draft({ environments: ["dev"], workspaceId: "w1" }), [facts], existing);
    expect(out.environments).toEqual(["_hotfix", longEnv, "dev"]);
    expect(out.repos[0]?.cells._hotfix?.branch).toBe("main");
  });
  it("keeps the existing mapping when the mapped branch is missing from a truncated list", () => {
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
          mapping: { dev: "old-dev" },
        },
      ],
    };
    const out = checkDraft(
      draft({ environments: ["dev"], repos: [repo({ dev: cell("old-dev") })] }),
      [{ ...facts, truncated: true }],
      existing,
    );
    expect(out.repos[0]?.cells.dev).toEqual({
      branch: "old-dev",
      confidence: "sure",
      reason: "Already set",
      locked: true,
    });
  });
  it("locks only cells the tracker maps; a brain cell claiming locked or 'Already set' on a gap is not", () => {
    const existing: ExistingTracker = {
      workspaceId: "w1",
      name: "Shop",
      projectKey: null,
      environments: ["dev", "prod"],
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
    const sneaky = {
      branch: "main",
      confidence: "sure" as const,
      reason: "Already set",
      locked: true,
    };
    const out = checkDraft(
      draft({
        environments: ["dev", "prod"],
        repos: [repo({ dev: cell("develop"), prod: sneaky })],
      }),
      [facts],
      existing,
    );
    expect(out.repos[0]?.cells.dev?.locked).toBe(true);
    expect(out.repos[0]?.cells.prod?.locked).toBeUndefined();
    // And with no existing tracker at all, nothing is locked.
    const fresh = checkDraft(
      draft({ repos: [repo({ dev: sneaky, prod: sneaky })] }),
      [facts],
      undefined,
    );
    expect(Object.values(fresh.repos[0]?.cells ?? {}).some((c) => c.locked !== undefined)).toBe(
      false,
    );
  });
  it("keeps the mapping for an existing repo without access", () => {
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
    const out = checkDraft(
      draft({ environments: ["dev"], repos: [repo({ dev: cell(null) })] }),
      [{ ...facts, profileId: null }],
      existing,
    );
    expect(out.repos[0]?.cells.dev).toEqual({
      branch: "develop",
      confidence: "sure",
      reason: "Already set",
      locked: true,
    });
  });
  it("turns an AI cell that differs from the mapping into an unaccepted suggestion", () => {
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
          mapping: { dev: "old-dev" },
        },
      ],
    };
    const out = checkDraft(
      draft({ environments: ["dev"], repos: [repo({ dev: cell("develop") })] }),
      [facts],
      existing,
    );
    expect(out.repos[0]?.cells.dev?.branch).toBe("old-dev");
    expect(out.suggestions).toEqual([
      {
        kind: "branch",
        target: "acme/shop:dev",
        from: "old-dev",
        to: "develop",
        reason: "x",
        accepted: false,
      },
    ]);
  });
  it("takes profileId and existing from facts and the store, not the draft", () => {
    const out = checkDraft(
      draft({ repos: [repo({}, { profileId: "evil", existing: true })] }),
      [facts],
      undefined,
    );
    expect(out.repos[0]).toMatchObject({ profileId: "p1", existing: false });
  });
  it('drops invalid env name "pr od!"', () => {
    const out = checkDraft(
      draft({
        environments: ["dev", "pr od!"],
        repos: [repo({ dev: cell("develop"), "pr od!": cell("main") })],
      }),
      [facts],
      undefined,
    );
    expect(out.environments).toEqual(["dev"]);
    expect(Object.keys(out.repos[0]!.cells)).toEqual(["dev"]);
  });
  it("restores a removed existing environment and repo", () => {
    const existing: ExistingTracker = {
      workspaceId: "w1",
      name: "Shop",
      projectKey: "shop",
      environments: ["dev", "demo"],
      repos: [
        {
          owner: "acme",
          name: "shop",
          label: "shop",
          profileId: "p1",
          mapping: { demo: "develop" },
        },
        { owner: "acme", name: "api", label: "api", profileId: "p2", mapping: { dev: "develop" } },
      ],
    };
    const out = checkDraft(draft({ environments: ["prod"], workspaceId: "w1" }), [facts], existing);
    expect(out.environments).toEqual(["dev", "demo", "prod"]);
    expect(out.existingEnvironments).toEqual(["dev", "demo"]);
    expect(out.repos.map((r) => r.name)).toEqual(["shop", "api"]);
    expect(out.repos[1]!.cells.dev).toEqual({
      branch: "develop",
      confidence: "sure",
      reason: "Already set",
      locked: true,
    });
  });
  it("dedupes same owner/name and drops repos not in facts", () => {
    const out = checkDraft(
      draft({
        repos: [repo({}), repo({}, { owner: "ACME", name: "Shop" }), repo({}, { name: "ghost" })],
      }),
      [facts],
      undefined,
    );
    expect(out.repos).toHaveLength(1);
  });
  it("drops suggestions whose branch is not real", () => {
    const sugg = (to: string) => ({
      kind: "branch" as const,
      target: "acme/shop:prod",
      from: "x",
      to,
      reason: "r",
      accepted: false,
    });
    const out = checkDraft(
      draft({ suggestions: [sugg("main"), sugg("evil")] }),
      [facts],
      undefined,
    );
    expect(out.suggestions.map((s) => s.to)).toEqual(["main"]);
  });

  it("forces incoming suggestions to unaccepted", () => {
    const out = checkDraft(
      draft({
        suggestions: [
          {
            kind: "branch",
            target: "acme/shop:prod",
            from: "old",
            to: "main",
            reason: "x",
            accepted: true,
          },
        ],
      }),
      [facts],
      undefined,
    );
    expect(out.suggestions).toHaveLength(1);
    expect(out.suggestions.every((s) => !s.accepted)).toBe(true);
  });
});
