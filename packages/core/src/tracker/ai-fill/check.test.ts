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
});
