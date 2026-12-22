import { describe, expect, it } from "vitest";

import {
  describeRefusal,
  evaluateForcePush,
  type ForcePushGuardInput,
  noreplyLogin,
} from "./force-push-guard.js";

const lease = "a".repeat(40);

const mine = { sha: "b".repeat(40), authorName: "Jane Doe", authorEmail: "Jane@Company.example" };
const teammate = { sha: "c".repeat(40), authorName: "Sam Roe", authorEmail: "sam@company.example" };

const input = (changes: Partial<ForcePushGuardInput>): ForcePushGuardInput => ({
  repositoryId: "backend",
  branch: "feature/login",
  leaseSha: lease,
  environmentBranches: ["master", "dev", "uat"],
  protectedBranches: undefined,
  defaultBranch: "master",
  myIdentities: ["jane-work", "jane@company.example"],
  commits: [mine],
  openPullRequests: [],
  ...changes,
});

describe("evaluateForcePush", () => {
  it("allows a branch with only the user own commits and PRs, keeping the lease", () => {
    const result = evaluateForcePush(
      input({ openPullRequests: [{ number: 4, authorLogin: "JANE-WORK" }] }),
    );

    expect(result).toEqual({
      repositoryId: "backend",
      branch: "feature/login",
      verdict: "allowed",
      refusals: [],
      leaseSha: lease,
      protectionKnown: false,
      teammateCommits: [],
      teammatePullRequests: [],
      teammateAuthors: [],
    });
  });

  describe("a fast-forward push", () => {
    it("allows a branch with a teammate commit and PR, judging no teammate, and says so", () => {
      const result = evaluateForcePush(
        input({
          fastForward: true,
          commits: [mine, teammate],
          openPullRequests: [{ number: 5, authorLogin: "sam-roe" }],
        }),
      );

      expect(result).toEqual({
        repositoryId: "backend",
        branch: "feature/login",
        verdict: "allowed",
        refusals: [],
        leaseSha: lease,
        protectionKnown: false,
        teammateCommits: [],
        teammatePullRequests: [],
        teammateAuthors: [],
        fastForward: true,
      });
    });

    it("still refuses environment, protected and default-branch-unknown branches", () => {
      expect(evaluateForcePush(input({ fastForward: true, branch: "dev" }))).toMatchObject({
        verdict: "refused",
        refusals: ["environment-branch"],
        fastForward: true,
      });
      expect(
        evaluateForcePush(
          input({ fastForward: true, branch: "release", protectedBranches: ["release"] }),
        ).refusals,
      ).toEqual(["protected-branch"]);
      expect(
        evaluateForcePush(input({ fastForward: true, defaultBranch: undefined })).refusals,
      ).toEqual(["default-branch-unknown"]);
    });

    it("leaves a force-push unmarked, teammate check and all", () => {
      const result = evaluateForcePush(input({ fastForward: false, commits: [teammate] }));
      expect(result.verdict).toBe("teammate-branch");
      expect(result).not.toHaveProperty("fastForward");
    });
  });

  it("refuses an environment branch of the repo, with no override", () => {
    const result = evaluateForcePush(input({ branch: "uat" }));

    expect(result.verdict).toBe("refused");
    expect(result.refusals).toEqual(["environment-branch"]);
  });

  it("refuses an environment branch named in another case", () => {
    expect(evaluateForcePush(input({ branch: "DEV" })).refusals).toEqual(["environment-branch"]);
  });

  it("refuses the default branch as protected while protection is unknown", () => {
    const result = evaluateForcePush(
      input({ branch: "main", environmentBranches: ["dev"], defaultBranch: "main" }),
    );

    expect(result).toMatchObject({
      verdict: "refused",
      refusals: ["protected-branch"],
      protectionKnown: false,
    });
  });

  it("uses known protection instead of the default branch", () => {
    const known = { environmentBranches: ["dev"], defaultBranch: "main" };

    expect(
      evaluateForcePush(input({ ...known, branch: "release", protectedBranches: ["release"] })),
    ).toMatchObject({ verdict: "refused", refusals: ["protected-branch"], protectionKnown: true });
    expect(
      evaluateForcePush(input({ ...known, branch: "main", protectedBranches: ["release"] })),
    ).toMatchObject({ verdict: "allowed", protectionKnown: true });
  });

  it("lists both reasons for a branch that is an environment and protected", () => {
    expect(evaluateForcePush(input({ branch: "master" })).refusals).toEqual([
      "environment-branch",
      "protected-branch",
    ]);
  });

  it("marks a teammate branch by a commit author email that is not the user", () => {
    const result = evaluateForcePush(input({ commits: [mine, teammate] }));

    expect(result).toMatchObject({
      verdict: "teammate-branch",
      refusals: [],
      teammateCommits: [teammate],
      teammatePullRequests: [],
      teammateAuthors: ["sam@company.example"],
    });
  });

  it("counts a noreply commit as its login, so web UI commits by the user pass", () => {
    const web = {
      sha: "d".repeat(40),
      authorName: "Jane",
      authorEmail: "123+Jane-Work@users.noreply.github.com",
    };

    expect(noreplyLogin(web.authorEmail)).toBe("Jane-Work");
    expect(evaluateForcePush(input({ commits: [web] })).verdict).toBe("allowed");
    expect(
      evaluateForcePush(
        input({ commits: [{ ...web, authorEmail: "9+sam@users.noreply.github.com" }] }),
      ).verdict,
    ).toBe("teammate-branch");
  });

  it("marks a teammate branch by an open PR from someone else, even with own commits", () => {
    const result = evaluateForcePush(
      input({
        openPullRequests: [
          { number: 7, authorLogin: "sam" },
          { number: 8, authorLogin: null },
        ],
      }),
    );

    expect(result).toMatchObject({
      verdict: "teammate-branch",
      teammateCommits: [],
      teammatePullRequests: [
        { number: 7, authorLogin: "sam" },
        { number: 8, authorLogin: null },
      ],
      teammateAuthors: ["sam", "a deleted account"],
    });
  });

  it("lists each teammate once, ignoring case", () => {
    const again = { ...teammate, sha: "e".repeat(40), authorEmail: "SAM@company.example" };

    expect(evaluateForcePush(input({ commits: [teammate, again] })).teammateAuthors).toEqual([
      "sam@company.example",
    ]);
  });

  it("refuses before it warns: an environment branch with teammate commits is refused", () => {
    const result = evaluateForcePush(input({ branch: "dev", commits: [teammate] }));

    expect(result.verdict).toBe("refused");
    expect(result.teammateCommits).toEqual([teammate]);
  });

  it("refuses every branch while neither protection nor the default branch is known", () => {
    const result = evaluateForcePush(input({ defaultBranch: undefined }));

    expect(result).toMatchObject({ verdict: "refused", refusals: ["default-branch-unknown"] });
    expect(describeRefusal("default-branch-unknown")).toContain("GitHub sync");
    expect(
      evaluateForcePush(input({ defaultBranch: undefined, protectedBranches: [] })).verdict,
    ).toBe("allowed");
  });

  it("keeps a null lease for a branch that does not exist yet", () => {
    expect(evaluateForcePush(input({ leaseSha: null, commits: [] }))).toMatchObject({
      verdict: "allowed",
      leaseSha: null,
    });
  });
});
