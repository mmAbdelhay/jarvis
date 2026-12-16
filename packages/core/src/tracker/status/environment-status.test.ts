import { describe, expect, it } from "vitest";

import type {
  BranchPresence,
  BranchPresenceOverall,
  ChangeSet,
  ChangeSetCommit,
  CommitPresence,
  CommitPresent,
  CopyDrift,
  FeatureHold,
  FeatureMember,
  PullRequest,
  Repository,
} from "../model.js";

import {
  type CarriedReading,
  findHold,
  isTargeted,
  type MemberReading,
  pullRequestStatus,
  relevantMembers,
  repositoryEnvironmentStatus,
  type RepositoryEnvironmentInput,
} from "./environment-status.js";

const REPOSITORY: Repository = {
  id: "backend",
  workspaceId: "workspace-1",
  owner: "acme",
  name: "backend",
  label: "BE",
  accountProfileId: "work",
  environments: [
    { environment: "dev", branch: "dev" },
    { environment: "uat", branch: "uat" },
    { environment: "master", branch: "master" },
  ],
  enabled: true,
};

const member = (branchName: string, changes: Partial<FeatureMember> = {}): FeatureMember => ({
  featureId: "F-0001",
  repositoryId: "backend",
  branchName,
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  source: "auto",
  linkedAt: "2026-11-01T00:00:00Z",
  ...changes,
});

const copy = (branchName: string, forEnvironment: string | null): FeatureMember =>
  member(branchName, { role: "env-copy", forEnvironment, sourceBranch: "feature/x" });

interface CommitSpec {
  sha: string;
  state: CommitPresence["state"];
  patchId?: string | null;
  origin?: ChangeSetCommit["origin"];
  cherryPickedFrom?: string[];
  /** How a present commit matched; `sha` by default. */
  match?: Pick<CommitPresent, "matchedBy" | "environmentSha" | "pullRequestNumber">;
}

const picked = (spec: CommitSpec, from: string): CommitSpec => ({
  ...spec,
  cherryPickedFrom: [from],
});

const present = (sha: string, patchId: string | null = `p-${sha}`): CommitSpec => ({
  sha,
  state: "present",
  patchId,
});
const missing = (sha: string, patchId: string | null = `p-${sha}`): CommitSpec => ({
  sha,
  state: "missing",
  patchId,
});
const unknownCommit = (sha: string): CommitSpec => ({ sha, state: "unknown", patchId: null });

const overallOf = (commits: readonly CommitSpec[]): BranchPresenceOverall => {
  if (commits.length === 0) {
    return "no-commits";
  }
  const presentCount = commits.filter((commit) => commit.state === "present").length;
  if (presentCount === commits.length) {
    return "all";
  }
  return presentCount === 0 ? "none" : "some";
};

const reading = (
  branchName: string,
  commits: readonly CommitSpec[],
  environment = "dev",
): MemberReading => ({
  repositoryId: "backend",
  branchName,
  environment,
  state: "read",
  changeSet: {
    repositoryId: "backend",
    branch: branchName,
    headSha: commits.at(-1)?.sha ?? "fork",
    forkPointSha: "fork",
    commits: commits.map((commit) => ({
      sha: commit.sha,
      subject: `subject ${commit.sha}`,
      patchId: commit.patchId === undefined ? `p-${commit.sha}` : commit.patchId,
      cherryPickedFrom: commit.cherryPickedFrom ?? [],
      origin: commit.origin ?? "commit",
      authoredAt: "2026-11-01T00:00:00Z",
    })),
  },
  presence: {
    repositoryId: "backend",
    branch: branchName,
    environment,
    environmentBranch: environment,
    overall: overallOf(commits),
    commits: commits.map((commit): CommitPresence => {
      if (commit.state === "present") {
        return { sha: commit.sha, state: "present", matchedBy: "sha", ...commit.match };
      }
      if (commit.state === "missing") {
        return { sha: commit.sha, state: "missing" };
      }
      return { sha: commit.sha, state: "unknown", reason: "empty-commit" };
    }),
  },
});

const unreadable = (branchName: string, detail = "no-boundary"): MemberReading => ({
  repositoryId: "backend",
  branchName,
  environment: "dev",
  state: "unreadable",
  detail,
});

const pull = (number: number, changes: Partial<PullRequest> = {}): PullRequest => ({
  repositoryId: "backend",
  number,
  title: `PR ${number}`,
  body: null,
  authorLogin: "someone",
  headRef: "feature/x",
  headSha: "head",
  headRepositoryFullName: "acme/backend",
  baseRef: "dev",
  state: "open",
  draft: false,
  mergeableState: "clean",
  checksState: "passing",
  reviewState: "approved",
  mergeCommitSha: null,
  mergeMethodGuess: null,
  url: `https://github.com/acme/backend/pull/${number}`,
  labels: [],
  links: [],
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  ...changes,
});

const HOLD: FeatureHold = { environment: "dev", note: "after the freeze", createdAt: "2026-11-02" };

const input = (changes: Partial<RepositoryEnvironmentInput> = {}): RepositoryEnvironmentInput => ({
  repository: REPOSITORY,
  environment: "dev",
  targetEnvironments: "all",
  holds: [],
  members: [member("feature/x")],
  readings: [reading("feature/x", [missing("a1")])],
  pullRequests: [],
  blockedByStack: false,
  ...changes,
});

describe("isTargeted", () => {
  it("targets everything with all, nothing with an empty list, and the listed ones otherwise", () => {
    expect(isTargeted("all", "dev")).toBe(true);
    expect(isTargeted([], "dev")).toBe(false);
    expect(isTargeted(["dev", "uat"], "uat")).toBe(true);
    expect(isTargeted(["dev", "uat"], "master")).toBe(false);
  });

  it("compares environment names ignoring case, as they are unique that way", () => {
    expect(isTargeted(["DEV"], "dev")).toBe(true);
  });
});

describe("findHold", () => {
  it("finds the hold for the environment only", () => {
    expect(findHold([HOLD], "dev")).toBe(HOLD);
    expect(findHold([HOLD], "uat")).toBeUndefined();
    expect(findHold([], "dev")).toBeUndefined();
  });
});

describe("relevantMembers", () => {
  it("takes the main and the env-copy for this environment", () => {
    const main = member("feature/x");
    const devCopy = copy("feature/x--dev", "dev");
    expect(relevantMembers([main, devCopy], "backend", "dev")).toEqual({
      mains: [main],
      copies: [devCopy],
    });
  });

  it("ignores a copy for another environment, a copy for no known environment, and stacks", () => {
    const main = member("feature/x");
    const members = [
      main,
      copy("feature/x--uat", "uat"),
      copy("feature/x--lost", null),
      member("feature/x-part-2", { role: "stack", parentBranch: "feature/x" }),
    ];
    expect(relevantMembers(members, "backend", "dev")).toEqual({ mains: [main], copies: [] });
  });

  it("keeps to the one repo", () => {
    const other = member("feature/x", { repositoryId: "portal" });
    expect(relevantMembers([other], "backend", "dev")).toEqual({ mains: [], copies: [] });
  });

  it("keeps every main and copy it finds, in branch name order", () => {
    const members = [
      member("b-main"),
      member("a-main"),
      copy("z--dev", "dev"),
      copy("y--dev", "DEV"),
    ];
    const relevant = relevantMembers(members, "backend", "dev");
    expect(relevant.mains.map((each) => each.branchName)).toEqual(["a-main", "b-main"]);
    expect(relevant.copies.map((each) => each.branchName)).toEqual(["y--dev", "z--dev"]);
  });
});

describe("pullRequestStatus", () => {
  it("has no flags for a clean, passing, approved, ready PR", () => {
    expect(pullRequestStatus(pull(7))).toEqual({
      number: 7,
      title: "PR 7",
      url: "https://github.com/acme/backend/pull/7",
      headRef: "feature/x",
      flags: [],
    });
  });

  it.each([
    ["conflict", { mergeableState: "dirty" }],
    ["checks-failing", { checksState: "failing" }],
    ["draft", { draft: true }],
  ] as const)("flags %s", (flag, changes) => {
    expect(pullRequestStatus(pull(7, changes)).flags).toEqual([flag]);
  });

  it.each(["pending", "changes-requested"] as const)(
    "flags review-pending for %s and says which",
    (reviewState) => {
      const status = pullRequestStatus(pull(7, { reviewState }));
      expect(status.flags).toEqual(["review-pending"]);
      expect(status.reviewPending).toBe(reviewState);
    },
  );

  it("does not flag pending checks or other mergeable states", () => {
    for (const mergeableState of ["behind", "blocked", "unstable", "unknown"] as const) {
      expect(pullRequestStatus(pull(7, { mergeableState, checksState: "pending" })).flags).toEqual(
        [],
      );
    }
  });

  it("lists every flag in a fixed order", () => {
    const status = pullRequestStatus(
      pull(7, {
        draft: true,
        reviewState: "pending",
        checksState: "failing",
        mergeableState: "dirty",
      }),
    );
    expect(status.flags).toEqual(["conflict", "checks-failing", "review-pending", "draft"]);
  });
});

describe("repositoryEnvironmentStatus", () => {
  describe("each status", () => {
    it("is in when every commit is present", () => {
      const status = repositoryEnvironmentStatus(
        input({ readings: [reading("feature/x", [present("a1"), present("a2")])] }),
      );
      expect(status.status).toBe("in");
      expect(status.presentCommits.map((commit) => commit.sha)).toEqual(["a1", "a2"]);
      expect(status.missingCommits).toEqual([]);
    });

    it("is partial when some are present, and lists which are missing", () => {
      const status = repositoryEnvironmentStatus(
        input({ readings: [reading("feature/x", [present("a1"), missing("a2")])] }),
      );
      expect(status.status).toBe("partial");
      expect(status.missingCommits).toEqual([
        { sha: "a2", subject: "subject a2", branchName: "feature/x" },
      ]);
      expect(status.presentCommits).toEqual([
        { sha: "a1", subject: "subject a1", branchName: "feature/x", matchedBy: "sha" },
      ]);
    });

    it("keeps how each present commit matched", () => {
      const status = repositoryEnvironmentStatus(
        input({
          readings: [
            reading("feature/x", [
              { ...present("a1"), match: { matchedBy: "patch-id", environmentSha: "e1" } },
              {
                ...present("a2"),
                match: { matchedBy: "pull-request", environmentSha: "e2", pullRequestNumber: 7 },
              },
            ]),
          ],
        }),
      );
      expect(status.presentCommits).toEqual([
        {
          sha: "a1",
          subject: "subject a1",
          branchName: "feature/x",
          matchedBy: "patch-id",
          environmentSha: "e1",
        },
        {
          sha: "a2",
          subject: "subject a2",
          branchName: "feature/x",
          matchedBy: "pull-request",
          environmentSha: "e2",
          pullRequestNumber: 7,
        },
      ]);
    });

    it("is missing when nothing is present and no PR is open", () => {
      const status = repositoryEnvironmentStatus(input());
      expect(status.status).toBe("missing");
      expect(status.flags).toEqual([]);
      expect(status.pullRequests).toEqual([]);
    });

    it("is pr-open when a PR from the main targets the environment branch", () => {
      const status = repositoryEnvironmentStatus(
        input({ pullRequests: [pull(7, { mergeableState: "dirty" })] }),
      );
      expect(status.status).toBe("pr-open");
      expect(status.flags).toEqual(["conflict"]);
      expect(status.pullRequests.map((each) => each.number)).toEqual([7]);
    });

    it("is held when held, with the hold", () => {
      const status = repositoryEnvironmentStatus(input({ holds: [HOLD] }));
      expect(status.status).toBe("held");
      expect(status.hold).toBe(HOLD);
    });

    it("is not-targeted when the environment is not in the targets", () => {
      expect(repositoryEnvironmentStatus(input({ targetEnvironments: ["uat"] })).status).toBe(
        "not-targeted",
      );
      expect(repositoryEnvironmentStatus(input({ targetEnvironments: [] })).status).toBe(
        "not-targeted",
      );
      expect(repositoryEnvironmentStatus(input({ targetEnvironments: ["dev"] })).status).toBe(
        "missing",
      );
    });

    it("is blocked-by-stack when the stack says so and it is not in", () => {
      expect(repositoryEnvironmentStatus(input({ blockedByStack: true })).status).toBe(
        "blocked-by-stack",
      );
    });

    it("records the environment branch and the members checked", () => {
      const status = repositoryEnvironmentStatus(input({ environment: "uat", readings: [] }));
      expect(status.repositoryId).toBe("backend");
      expect(status.environment).toBe("uat");
      expect(status.environmentBranch).toBe("uat");
      expect(status.members.map((each) => each.branchName)).toEqual(["feature/x"]);
    });
  });

  describe("check order", () => {
    it("puts not-targeted before held", () => {
      const status = repositoryEnvironmentStatus(input({ targetEnvironments: [], holds: [HOLD] }));
      expect(status.status).toBe("not-targeted");
      expect(status.hold).toBeUndefined();
    });

    it("puts in before held: a hold only explains a gap", () => {
      const status = repositoryEnvironmentStatus(
        input({ holds: [HOLD], readings: [reading("feature/x", [present("a1")])] }),
      );
      expect(status.status).toBe("in");
      expect(status.hold).toBeUndefined();
    });

    it.each([
      ["missing", [missing("a1")]],
      ["partial", [present("a1"), missing("a2")]],
    ] as const)("puts held before %s", (_name, commits) => {
      const status = repositoryEnvironmentStatus(
        input({
          holds: [HOLD],
          blockedByStack: true,
          pullRequests: [pull(7)],
          readings: [reading("feature/x", [...commits])],
        }),
      );
      expect(status.status).toBe("held");
      expect(status.hold).toBe(HOLD);
    });

    it("puts held before unknown", () => {
      expect(
        repositoryEnvironmentStatus(input({ holds: [HOLD], readings: [unreadable("feature/x")] }))
          .status,
      ).toBe("held");
    });

    it("puts in before blocked-by-stack", () => {
      const status = repositoryEnvironmentStatus(
        input({ blockedByStack: true, readings: [reading("feature/x", [present("a1")])] }),
      );
      expect(status.status).toBe("in");
    });

    it("puts unknown before blocked-by-stack", () => {
      const status = repositoryEnvironmentStatus(
        input({ blockedByStack: true, readings: [unreadable("feature/x")] }),
      );
      expect(status.status).toBe("unknown");
    });

    it("puts blocked-by-stack before partial and pr-open", () => {
      const status = repositoryEnvironmentStatus(
        input({
          blockedByStack: true,
          readings: [reading("feature/x", [present("a1"), missing("a2")])],
          pullRequests: [pull(7)],
        }),
      );
      expect(status.status).toBe("blocked-by-stack");
      expect(status.pullRequests.map((each) => each.number)).toEqual([7]);
      expect(status.missingCommits.map((commit) => commit.sha)).toEqual(["a2"]);
    });

    it("puts partial before pr-open and keeps the PR flags on it", () => {
      const status = repositoryEnvironmentStatus(
        input({
          readings: [reading("feature/x", [present("a1"), missing("a2")])],
          pullRequests: [pull(7, { checksState: "failing" })],
        }),
      );
      expect(status.status).toBe("partial");
      expect(status.flags).toEqual(["checks-failing"]);
      expect(status.pullRequests.map((each) => each.number)).toEqual([7]);
    });

    it("puts pr-open before missing", () => {
      expect(repositoryEnvironmentStatus(input({ pullRequests: [pull(7)] })).status).toBe(
        "pr-open",
      );
    });

    it("keeps an open PR on an in status, as a fact", () => {
      const status = repositoryEnvironmentStatus(
        input({
          readings: [reading("feature/x", [present("a1")])],
          pullRequests: [pull(7, { draft: true })],
        }),
      );
      expect(status.status).toBe("in");
      expect(status.flags).toEqual(["draft"]);
    });
  });

  describe("which PRs count", () => {
    it("takes only open PRs from a relevant member into this environment branch, from this repo", () => {
      const status = repositoryEnvironmentStatus(
        input({
          pullRequests: [
            pull(1, { state: "merged" }),
            pull(2, { state: "closed" }),
            pull(3, { baseRef: "uat" }),
            pull(4, { headRef: "other-work" }),
            pull(5, { headRepositoryFullName: "someone/backend" }),
            pull(6, { headRepositoryFullName: null }),
            pull(7, { repositoryId: "portal" }),
          ],
        }),
      );
      expect(status.status).toBe("missing");
      expect(status.pullRequests).toEqual([]);
    });

    it("matches the head repo ignoring case, and takes PRs from the env-copy too", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [member("feature/x"), copy("feature/x--dev", "dev")],
          readings: [reading("feature/x", [missing("a1")]), reading("feature/x--dev", [])],
          pullRequests: [
            pull(9, { headRef: "feature/x--dev", headRepositoryFullName: "ACME/Backend" }),
            pull(8, { reviewState: "changes-requested" }),
          ],
        }),
      );
      expect(status.status).toBe("pr-open");
      expect(status.pullRequests.map((each) => each.number)).toEqual([8, 9]);
      expect(status.pullRequests[0]?.reviewPending).toBe("changes-requested");
      expect(status.flags).toEqual(["review-pending"]);
    });

    it("compares the head repo with the synced name when the repo was renamed on GitHub", () => {
      const status = repositoryEnvironmentStatus(
        input({
          syncedFullName: "acme/api",
          pullRequests: [
            pull(1, { headRepositoryFullName: "acme/api" }),
            pull(2, { headRepositoryFullName: "acme/backend" }),
          ],
        }),
      );
      expect(status.status).toBe("pr-open");
      expect(status.pullRequests.map((each) => each.number)).toEqual([1]);
    });

    it("unions the flags of several PRs in a fixed order", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [member("feature/x"), copy("feature/x--dev", "dev")],
          readings: [reading("feature/x", [missing("a1")]), reading("feature/x--dev", [])],
          pullRequests: [
            pull(1, { draft: true }),
            pull(2, { headRef: "feature/x--dev", mergeableState: "dirty", draft: true }),
          ],
        }),
      );
      expect(status.flags).toEqual(["conflict", "draft"]);
    });
  });

  describe("unknown, never in", () => {
    it("is unknown when the main change set could not be read, with the reason", () => {
      const status = repositoryEnvironmentStatus(input({ readings: [unreadable("feature/x")] }));
      expect(status.status).toBe("unknown");
      expect(status.unknown).toEqual({
        reason: "unreadable",
        branchName: "feature/x",
        detail: "no-boundary",
      });
    });

    it("is unknown when a relevant member has no reading at all", () => {
      const status = repositoryEnvironmentStatus(input({ readings: [] }));
      expect(status.status).toBe("unknown");
      expect(status.unknown?.reason).toBe("unreadable");
      expect(status.unknown?.branchName).toBe("feature/x");
    });

    it("ignores a reading for another environment", () => {
      const status = repositoryEnvironmentStatus(
        input({ readings: [reading("feature/x", [present("a1")], "uat")] }),
      );
      expect(status.status).toBe("unknown");
    });

    it("is unknown when the copy could not be read, though the main is all in", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [member("feature/x"), copy("feature/x--dev", "dev")],
          readings: [
            reading("feature/x", [present("a1")]),
            unreadable("feature/x--dev", "head-missing"),
          ],
        }),
      );
      expect(status.status).toBe("unknown");
      expect(status.unknown).toEqual({
        reason: "unreadable",
        branchName: "feature/x--dev",
        detail: "head-missing",
      });
    });

    it("is unknown with no-commits for an empty main change set", () => {
      const status = repositoryEnvironmentStatus(input({ readings: [reading("feature/x", [])] }));
      expect(status.status).toBe("unknown");
      expect(status.unknown).toEqual({ reason: "no-commits", branchName: "feature/x" });
    });

    it("is unknown with no-commits for an empty main even when its copy has commits in", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [member("feature/x"), copy("feature/x--dev", "dev")],
          readings: [reading("feature/x", []), reading("feature/x--dev", [present("c1")])],
        }),
      );
      expect(status.status).toBe("unknown");
      expect(status.unknown?.reason).toBe("no-commits");
    });

    it("is unknown when a commit is unknown and the rest are present", () => {
      const status = repositoryEnvironmentStatus(
        input({ readings: [reading("feature/x", [present("a1"), unknownCommit("e1")])] }),
      );
      expect(status.status).toBe("unknown");
      expect(status.unknown).toEqual({ reason: "unknown-commits", branchName: "feature/x" });
      expect(status.unknownCommits).toEqual([
        { sha: "e1", subject: "subject e1", branchName: "feature/x", reason: "empty-commit" },
      ]);
      expect(status.presentCommits.map((commit) => commit.sha)).toEqual(["a1"]);
    });

    it("is missing, not unknown, when a commit is unknown and nothing is present", () => {
      const status = repositoryEnvironmentStatus(
        input({ readings: [reading("feature/x", [missing("a1"), unknownCommit("e1")])] }),
      );
      expect(status.status).toBe("missing");
      expect(status.unknown).toBeUndefined();
      expect(status.missingCommits.map((commit) => commit.sha)).toEqual(["a1"]);
      expect(status.unknownCommits.map((commit) => commit.sha)).toEqual(["e1"]);
    });

    it("is pr-open when nothing is present, a commit is unknown and a PR is open", () => {
      const status = repositoryEnvironmentStatus(
        input({
          readings: [reading("feature/x", [missing("a1"), unknownCommit("e1")])],
          pullRequests: [pull(7)],
        }),
      );
      expect(status.status).toBe("pr-open");
      expect(status.unknownCommits.map((commit) => commit.sha)).toEqual(["e1"]);
    });

    it("is blocked-by-stack when nothing is present, a commit is unknown and the stack blocks", () => {
      const status = repositoryEnvironmentStatus(
        input({
          readings: [reading("feature/x", [missing("a1"), unknownCommit("e1")])],
          blockedByStack: true,
        }),
      );
      expect(status.status).toBe("blocked-by-stack");
    });

    it("is missing, never in, when every commit is unknown", () => {
      const status = repositoryEnvironmentStatus(
        input({ readings: [reading("feature/x", [unknownCommit("e1")])] }),
      );
      expect(status.status).toBe("missing");
    });

    it("is unknown when only the copy has an unknown commit", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [member("feature/x"), copy("feature/x--dev", "dev")],
          readings: [
            reading("feature/x", [present("a1")]),
            reading("feature/x--dev", [unknownCommit("m1")]),
          ],
        }),
      );
      expect(status.status).toBe("unknown");
      expect(status.unknown).toEqual({ reason: "unknown-commits", branchName: "feature/x--dev" });
    });

    it("is unknown when the presence answer leaves out a change-set commit", () => {
      const read = reading("feature/x", [present("a1"), present("a2")]);
      if (read.state !== "read") {
        throw new Error("expected a read");
      }
      const short = {
        ...read,
        presence: { ...read.presence, commits: read.presence.commits.slice(0, 1) },
      };
      const status = repositoryEnvironmentStatus(input({ readings: [short] }));
      expect(status.status).toBe("unknown");
      expect(status.unknown?.reason).toBe("unreadable");
    });

    describe("a reading whose change set or presence is labelled for something else", () => {
      const relabel = (
        changes: { changeSet?: Partial<ChangeSet>; presence?: Partial<BranchPresence> },
        environment = "dev",
      ): MemberReading => {
        const read = reading("feature/x", [present("a1")], environment);
        if (read.state !== "read") {
          throw new Error("expected a read");
        }
        return {
          ...read,
          changeSet: { ...read.changeSet, ...changes.changeSet },
          presence: { ...read.presence, ...changes.presence },
        };
      };

      it.each([
        ["presence for another environment", { presence: { environment: "uat" } }],
        ["presence for another environment branch", { presence: { environmentBranch: "uat" } }],
        [
          "presence for an environment branch in another case",
          { presence: { environmentBranch: "DEV" } },
        ],
        ["presence for another branch", { presence: { branch: "feature/y" } }],
        ["change set for another branch", { changeSet: { branch: "feature/y" } }],
        ["presence for another repo", { presence: { repositoryId: "portal" } }],
        ["change set for another repo", { changeSet: { repositoryId: "portal" } }],
      ] as const)("is unknown and unreadable for a %s", (_label, changes) => {
        const status = repositoryEnvironmentStatus(input({ readings: [relabel(changes)] }));
        expect(status.status).toBe("unknown");
        expect(status.unknown?.reason).toBe("unreadable");
        expect(status.unknown?.branchName).toBe("feature/x");
        expect(status.unknown?.detail).toEqual(expect.any(String));
      });

      it("is unknown for a reading from another repo, even when the inside agrees", () => {
        const status = repositoryEnvironmentStatus(
          input({
            readings: [
              {
                ...relabel({
                  changeSet: { repositoryId: "portal" },
                  presence: { repositoryId: "portal" },
                }),
                repositoryId: "portal",
              },
            ],
          }),
        );
        expect(status.status).toBe("unknown");
        expect(status.unknown?.reason).toBe("unreadable");
      });

      it("accepts presence for the environment written in another case", () => {
        const status = repositoryEnvironmentStatus(
          input({ readings: [relabel({ presence: { environment: "DEV" } })] }),
        );
        expect(status.status).toBe("in");
      });
    });

    it("names an unreadable copy before an empty main", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [member("feature/x"), copy("feature/x--dev", "dev")],
          readings: [reading("feature/x", []), unreadable("feature/x--dev")],
        }),
      );
      expect(status.unknown?.reason).toBe("unreadable");
    });

    it("keeps PR facts on an unknown status", () => {
      const status = repositoryEnvironmentStatus(
        input({ readings: [unreadable("feature/x")], pullRequests: [pull(7)] }),
      );
      expect(status.status).toBe("unknown");
      expect(status.pullRequests.map((each) => each.number)).toEqual([7]);
    });
  });

  describe("a repo where the feature has no branch yet", () => {
    it("is missing, with no members checked", () => {
      const status = repositoryEnvironmentStatus(input({ members: [], readings: [] }));
      expect(status.status).toBe("missing");
      expect(status.members).toEqual([]);
      expect(status.unknown).toBeUndefined();
    });

    it("is missing when the only member there is a copy for another environment", () => {
      const status = repositoryEnvironmentStatus(
        input({ members: [copy("feature/x--uat", "uat")], readings: [] }),
      );
      expect(status.status).toBe("missing");
    });

    it("still follows targets and holds", () => {
      expect(
        repositoryEnvironmentStatus(input({ members: [], targetEnvironments: [] })).status,
      ).toBe("not-targeted");
      expect(repositoryEnvironmentStatus(input({ members: [], holds: [HOLD] })).status).toBe(
        "held",
      );
    });
  });

  describe("the change set with an env-copy", () => {
    const members = [member("feature/x"), copy("feature/x--dev", "dev")];

    it("matches cherry-picks through the main: in once the main commits are present", () => {
      // c1 is a cherry-pick of a1 (same patch-id); the copy adds nothing of its own.
      const status = repositoryEnvironmentStatus(
        input({
          members,
          readings: [
            reading("feature/x", [present("a1")]),
            reading("feature/x--dev", [missing("c1", "p-a1")]),
          ],
        }),
      );
      expect(status.status).toBe("in");
      expect(status.members.map((each) => each.branchName)).toEqual([
        "feature/x",
        "feature/x--dev",
      ]);
    });

    it("needs the copy own extra commits present for in", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members,
          readings: [
            reading("feature/x", [present("a1")]),
            reading("feature/x--dev", [present("c1", "p-a1"), missing("fix1")]),
          ],
        }),
      );
      expect(status.status).toBe("partial");
      expect(status.missingCommits).toEqual([
        { sha: "fix1", subject: "subject fix1", branchName: "feature/x--dev" },
      ]);
    });

    it("is in when the main commits and the copy extra commits are all present", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members,
          readings: [
            reading("feature/x", [present("a1")]),
            reading("feature/x--dev", [present("c1", "p-a1"), present("fix1")]),
          ],
        }),
      );
      expect(status.status).toBe("in");
      expect(status.presentCommits.map((commit) => commit.sha)).toEqual(["a1", "fix1"]);
    });

    it("does not count a present cherry-pick for its original: the main commit decides", () => {
      // The copy's c1 reached dev by SHA but the main's a1 reads missing: never in.
      const status = repositoryEnvironmentStatus(
        input({
          members,
          readings: [
            reading("feature/x", [missing("a1")]),
            reading("feature/x--dev", [present("c1", "p-a1")]),
          ],
        }),
      );
      expect(status.status).toBe("missing");
    });

    it("treats a copy commit with a main SHA as the main commit", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members,
          readings: [
            reading("feature/x", [present("a1", null)]),
            reading("feature/x--dev", [missing("a1", null)]),
          ],
        }),
      );
      expect(status.status).toBe("in");
    });

    it("counts a copy commit without a patch-id and another SHA as its own", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members,
          readings: [
            reading("feature/x", [present("a1")]),
            reading("feature/x--dev", [missing("r1", null)]),
          ],
        }),
      );
      expect(status.status).toBe("partial");
      expect(status.missingCommits.map((commit) => commit.sha)).toEqual(["r1"]);
    });

    it("never pairs a main and a copy commit through two null patch-ids", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members,
          readings: [
            reading("feature/x", [present("a1", null)]),
            reading("feature/x--dev", [missing("r1", null)]),
          ],
        }),
      );
      expect(status.status).toBe("partial");
      expect(status.missingCommits.map((commit) => commit.sha)).toEqual(["r1"]);
    });

    describe("a conflicted cherry-pick, paired through its trailer", () => {
      it("is in once the copy is in, though the conflicted pick has another patch-id", () => {
        // Acceptance A: X' is a clean pick of X; Y'' had conflicts, so only its trailer names Y.
        const status = repositoryEnvironmentStatus(
          input({
            members,
            readings: [
              reading("feature/x", [present("x1"), missing("y1")]),
              reading("feature/x--dev", [
                present("x2", "p-x1"),
                picked(present("y2", "p-y2-resolved"), "y1"),
              ]),
            ],
          }),
        );
        expect(status.status).toBe("in");
        expect(status.presentCommits.map((commit) => commit.sha)).toEqual(["x1", "y1"]);
        expect(status.presentCommits[1]?.environmentSha).toBe("y2");
        expect(status.missingCommits).toEqual([]);
      });

      it("is partial, listing the main commit, when the copy has no pick of it", () => {
        const status = repositoryEnvironmentStatus(
          input({
            members,
            readings: [
              reading("feature/x", [present("x1"), missing("y1")]),
              reading("feature/x--dev", [present("x2", "p-x1")]),
            ],
          }),
        );
        expect(status.status).toBe("partial");
        expect(status.missingCommits).toEqual([
          { sha: "y1", subject: "subject y1", branchName: "feature/x" },
        ]);
      });

      it("does not pair through a trailer naming a commit outside the main change set", () => {
        const status = repositoryEnvironmentStatus(
          input({
            members,
            readings: [
              reading("feature/x", [present("x1"), missing("y1")]),
              reading("feature/x--dev", [
                present("x2", "p-x1"),
                picked(present("z2", "p-z2"), "elsewhere"),
              ]),
            ],
          }),
        );
        expect(status.status).toBe("partial");
        expect(status.missingCommits.map((commit) => commit.sha)).toEqual(["y1"]);
        expect(status.presentCommits.map((commit) => commit.sha)).toEqual(["x1", "z2"]);
      });

      it("reads the main commit missing when the paired copy commit is missing too", () => {
        const status = repositoryEnvironmentStatus(
          input({
            members,
            readings: [
              reading("feature/x", [present("x1"), missing("y1")]),
              reading("feature/x--dev", [
                present("x2", "p-x1"),
                picked(missing("y2", "p-y2-resolved"), "y1"),
              ]),
            ],
          }),
        );
        expect(status.status).toBe("partial");
        expect(status.missingCommits).toEqual([
          { sha: "y1", subject: "subject y1", branchName: "feature/x" },
        ]);
      });

      it("keeps the main commit present when it is present itself and its pick is not", () => {
        const status = repositoryEnvironmentStatus(
          input({
            members,
            readings: [
              reading("feature/x", [present("x1"), present("y1")]),
              reading("feature/x--dev", [picked(missing("y2", "p-y2-resolved"), "y1")]),
            ],
          }),
        );
        expect(status.status).toBe("in");
        expect(status.presentCommits.map((commit) => commit.sha)).toEqual(["x1", "y1"]);
        expect(status.presentCommits[1]?.pairedThrough).toBeUndefined();
      });

      it("marks a main commit present only through its pick with the pick SHA", () => {
        const status = repositoryEnvironmentStatus(
          input({
            members,
            readings: [
              reading("feature/x", [present("x1"), missing("y1")]),
              reading("feature/x--dev", [picked(present("y2", "p-y2-resolved"), "y1")]),
            ],
          }),
        );
        expect(status.status).toBe("in");
        expect(status.presentCommits[0]?.pairedThrough).toBeUndefined();
        expect(status.presentCommits[1]).toMatchObject({ sha: "y1", pairedThrough: "y2" });
      });

      it.each([
        ["present pick first", ["y2", "y3"]],
        ["missing pick first", ["y3", "y2"]],
      ] as const)(
        "reads the main commit missing when one of two picks is missing (%s)",
        (_label, order) => {
          const picks = {
            y2: picked(present("y2", "p-y2-resolved"), "y1"),
            y3: picked(missing("y3", "p-y3-resolved"), "y1"),
          };
          const status = repositoryEnvironmentStatus(
            input({
              members,
              readings: [
                reading("feature/x", [present("x1"), missing("y1")]),
                reading(
                  "feature/x--dev",
                  order.map((sha) => picks[sha]),
                ),
              ],
            }),
          );
          expect(status.status).toBe("partial");
          expect(status.missingCommits).toEqual([
            { sha: "y1", subject: "subject y1", branchName: "feature/x" },
            { sha: "y3", subject: "subject y3", branchName: "feature/x--dev" },
          ]);
          expect(status.presentCommits.map((commit) => commit.sha)).toEqual(["x1"]);
        },
      );

      it("reads the main commit unknown when one pick is present and another unknown", () => {
        const status = repositoryEnvironmentStatus(
          input({
            members,
            readings: [
              reading("feature/x", [present("x1"), missing("y1")]),
              reading("feature/x--dev", [
                picked(present("y2", "p-y2-resolved"), "y1"),
                picked(unknownCommit("y3"), "y1"),
              ]),
            ],
          }),
        );
        expect(status.status).toBe("unknown");
        expect(status.unknownCommits.map((commit) => commit.sha)).toEqual(["y1"]);
        expect(status.missingCommits).toEqual([]);
      });

      it("does not pair a pick with a main merge resolution", () => {
        const status = repositoryEnvironmentStatus(
          input({
            members,
            readings: [
              reading("feature/x", [
                present("x1"),
                { ...unknownCommit("r1"), origin: "merge-resolution" },
              ]),
              reading("feature/x--dev", [picked(present("r2", "p-r2"), "r1")]),
            ],
          }),
        );
        expect(status.status).toBe("unknown");
        expect(status.unknownCommits.map((commit) => commit.sha)).toEqual(["r1"]);
        expect(status.presentCommits.map((commit) => commit.sha)).toEqual(["x1", "r2"]);
      });
    });

    it("takes every commit of a copy when the repo has no main", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [copy("feature/x--dev", "dev")],
          readings: [reading("feature/x--dev", [present("c1"), missing("c2")])],
        }),
      );
      expect(status.status).toBe("partial");
    });

    it("is unknown with no-commits for a lone empty copy", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [copy("feature/x--dev", "dev")],
          readings: [reading("feature/x--dev", [])],
        }),
      );
      expect(status.status).toBe("unknown");
      expect(status.unknown).toEqual({ reason: "no-commits", branchName: "feature/x--dev" });
    });

    it("ignores a copy for another environment", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [member("feature/x"), copy("feature/x--uat", "uat")],
          readings: [
            reading("feature/x", [present("a1")]),
            reading("feature/x--uat", [missing("u1")]),
          ],
        }),
      );
      expect(status.status).toBe("in");
      expect(status.members.map((each) => each.branchName)).toEqual(["feature/x"]);
    });

    it("lists a commit shared by two mains once", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [member("feature/x"), member("feature/y")],
          readings: [
            reading("feature/x", [present("a1")]),
            reading("feature/y", [present("a1"), missing("b1")]),
          ],
        }),
      );
      expect(status.status).toBe("partial");
      expect(status.presentCommits.map((commit) => commit.sha)).toEqual(["a1"]);
      expect(status.missingCommits.map((commit) => commit.sha)).toEqual(["b1"]);
    });
  });

  describe("copy drift", () => {
    const drift: CopyDrift = {
      repositoryId: "backend",
      environment: "dev",
      copyBranch: "feature/x--dev",
      sourceBranch: "feature/x",
      behind: [{ sha: "a2", subject: "subject a2", branchName: "feature/x" }],
      onlyOnCopy: [{ sha: "c9", subject: "subject c9", branchName: "feature/x--dev" }],
      unknownCommits: [],
    };

    it("is empty until step 2 fills it", () => {
      expect(repositoryEnvironmentStatus(input()).copyDrift).toEqual([]);
    });

    it("passes through the drift for this repo and environment only", () => {
      const other = { ...drift, environment: "uat" };
      const elsewhere = { ...drift, repositoryId: "portal" };
      const status = repositoryEnvironmentStatus(input({ copyDrift: [drift, other, elsewhere] }));
      expect(status.copyDrift).toEqual([drift]);
    });
  });

  describe("carried commits", () => {
    const carried = (
      branchName: string,
      shas: readonly string[],
      changes: Partial<CarriedReading> = {},
    ): CarriedReading => ({
      repositoryId: "backend",
      branchName,
      environment: "dev",
      commits: shas.map((sha) => ({ sha, subject: `subject ${sha}`, branchName })),
      ...changes,
    });

    it("are absent when none was read for the cell", () => {
      expect(repositoryEnvironmentStatus(input()).carriedCommits).toBeUndefined();
    });

    it("lists the relevant mains' commits for this repo and environment, once each", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [member("feature/x"), member("feature/y")],
          readings: [reading("feature/x", [missing("a1")]), reading("feature/y", [missing("b1")])],
          carriedCommits: [
            carried("feature/x", ["d1", "d2"]),
            carried("feature/y", ["d2", "d3"]),
            carried("feature/x", ["u1"], { environment: "uat" }),
            carried("feature/x", ["p1"], { repositoryId: "portal" }),
            carried("feature/other", ["o1"]),
          ],
        }),
      );
      expect(status.status).toBe("missing");
      expect(status.carriedCommits?.map((commit) => commit.sha)).toEqual(["d1", "d2", "d3"]);
    });

    it("leave out commits in another relevant main's or env-copy's change set", () => {
      const status = repositoryEnvironmentStatus(
        input({
          members: [member("feature/x"), member("feature/y"), copy("feature/x-dev", "dev")],
          readings: [
            reading("feature/x", [missing("a1")]),
            reading("feature/y", [missing("b1")]),
            reading("feature/x-dev", [missing("c1")]),
          ],
          carriedCommits: [
            carried("feature/x", ["b1", "d1"]),
            carried("feature/y", ["a1", "c1", "d2"]),
          ],
        }),
      );
      expect(status.carriedCommits?.map((commit) => commit.sha)).toEqual(["d1", "d2"]);
    });

    it("stay on a held or unknown cell, and leave an in or not-targeted one", () => {
      const carriedCommits = [carried("feature/x", ["d1"])];
      const held = repositoryEnvironmentStatus(input({ carriedCommits, holds: [HOLD] }));
      expect(held.status).toBe("held");
      expect(held.carriedCommits).toHaveLength(1);
      const unknown = repositoryEnvironmentStatus(
        input({ carriedCommits, readings: [unreadable("feature/x")] }),
      );
      expect(unknown.status).toBe("unknown");
      expect(unknown.carriedCommits).toHaveLength(1);
      const landed = repositoryEnvironmentStatus(
        input({ carriedCommits, readings: [reading("feature/x", [present("a1")])] }),
      );
      expect(landed.status).toBe("in");
      expect(landed.carriedCommits).toBeUndefined();
      const untargeted = repositoryEnvironmentStatus(
        input({ carriedCommits, targetEnvironments: ["uat"] }),
      );
      expect(untargeted.status).toBe("not-targeted");
      expect(untargeted.carriedCommits).toBeUndefined();
    });
  });

  it("refuses an environment the repo does not have", () => {
    expect(() => repositoryEnvironmentStatus(input({ environment: "staging" }))).toThrow(/staging/);
  });
});
