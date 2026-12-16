import { describe, expect, it } from "vitest";

import type {
  ChangeSet,
  CleanupItem,
  CopyDrift,
  EnvironmentStatus,
  EnvironmentStatusPullRequest,
  FeatureMember,
  FeatureStatus,
  GroupingSuggestion,
  NeedsAttentionItem,
  PullRequest,
  Repository,
  RepositoryEnvironmentStatus,
  StackTree,
  TrackedBranch,
} from "../model.js";

import { NEEDS_ATTENTION_RANK, needsAttention, type NeedsAttentionInput } from "./attention.js";
import { rollUpEnvironment } from "./roll-up.js";

const NOW = new Date("2026-11-03T12:00:00Z");
const ENVIRONMENTS = ["dev", "uat", "master"];

const daysAgo = (days: number): string =>
  new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

const repository = (id: string, label: string, order?: number): Repository => ({
  id,
  workspaceId: "workspace-1",
  owner: "acme",
  name: id,
  label,
  accountProfileId: "work",
  environments: ENVIRONMENTS.map((environment) => ({ environment, branch: environment })),
  ...(order === undefined ? {} : { order }),
  enabled: true,
});

const BACKEND = repository("backend", "Backend", 1);
const PORTAL = repository("portal", "Portal", 2);

const main = (
  branchName = "feature/x",
  repositoryId = "backend",
  featureId = "F-0001",
): FeatureMember => ({
  featureId,
  repositoryId,
  branchName,
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  source: "auto",
  linkedAt: daysAgo(90),
});

const commit = (sha: string, branchName = "feature/x") => ({
  sha,
  subject: `subject ${sha}`,
  branchName,
});

const cell = (
  environment: string,
  status: EnvironmentStatus,
  changes: Partial<RepositoryEnvironmentStatus> = {},
): RepositoryEnvironmentStatus => ({
  repositoryId: "backend",
  environment,
  environmentBranch: environment,
  status,
  flags: [],
  pullRequests: [],
  members: [main("feature/x", changes.repositoryId ?? "backend")],
  presentCommits: [],
  missingCommits: [],
  unknownCommits: [],
  copyDrift: [],
  ...changes,
});

/** The cells grouped by environment in the global order, rolled up like `featureStatus` does. */
const statusOf = (
  featureId: string,
  cells: readonly RepositoryEnvironmentStatus[],
): FeatureStatus => ({
  featureId,
  repositoryIds: [...new Set(cells.map((each) => each.repositoryId))],
  environments: ENVIRONMENTS.filter((environment) =>
    cells.some((each) => each.environment === environment),
  ).map((environment) =>
    rollUpEnvironment(
      environment,
      cells.filter((each) => each.environment === environment),
      "not-targeted",
    ),
  ),
});

const environmentPull = (
  number: number,
  flags: EnvironmentStatusPullRequest["flags"],
): EnvironmentStatusPullRequest => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/acme/backend/pull/${number}`,
  headRef: "feature/x",
  flags,
});

const pull = (number: number, changes: Partial<PullRequest> = {}): PullRequest => ({
  repositoryId: "backend",
  number,
  title: `PR ${number}`,
  body: null,
  authorLogin: "jane",
  headRef: "feature/x",
  headSha: "sha",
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
  createdAt: daysAgo(10),
  updatedAt: daysAgo(10),
  mergedAt: null,
  closedAt: null,
  ...changes,
});

const tracked = (name: string, changes: Partial<TrackedBranch> = {}): TrackedBranch => ({
  repositoryId: "backend",
  name,
  headSha: `${name}-head`,
  forkPointSha: "fork",
  forkedFrom: "dev",
  firstSeenAt: daysAgo(5),
  lastSeenAt: daysAgo(0),
  deletedAt: null,
  ...changes,
});

const drift = (behind: string[], environment = "dev"): CopyDrift => ({
  repositoryId: "backend",
  environment,
  copyBranch: `feature/x--${environment}`,
  sourceBranch: "feature/x",
  behind: behind.map((sha) => commit(sha)),
  onlyOnCopy: [],
  unknownCommits: [],
});

const tree = (changes: Partial<StackTree> = {}): StackTree => ({
  featureId: "F-0001",
  repositoryId: "backend",
  mainBranches: ["feature/x"],
  nodes: [],
  mergeOrder: ["feature/x-2", "feature/x-1"],
  nextMergeable: null,
  collapse: "incomplete",
  problems: [],
  warnings: [
    {
      environment: "dev",
      environmentBranch: "dev",
      pullRequestNumber: 7,
      state: "open",
      headRef: "feature/x",
    },
  ],
  ...changes,
});

const suggestion = (
  id: number,
  branchName: string,
  changes: Partial<GroupingSuggestion> = {},
): GroupingSuggestion => ({
  id,
  repositoryId: "backend",
  branchName,
  target: { type: "feature", featureId: "F-0001" },
  role: "env-copy",
  forEnvironment: "dev",
  sourceBranch: "feature/x",
  parentBranch: null,
  kind: "env-suffix-name",
  confidence: "medium",
  detail: "named like a copy of feature/x",
  state: "open",
  createdAt: daysAgo(1),
  decidedAt: null,
  ...changes,
});

const cleanupItem = (branchName: string): CleanupItem => ({
  repositoryId: "backend",
  branchName,
  headSha: "head",
  reasons: ["inactive"],
  lastCommitAt: daysAgo(90),
  idleDays: 90,
  lastAuthor: null,
  featureId: null,
  unmergedCommits: 0,
  openPullRequestNumbers: [],
  openPullRequestsInto: [],
  detail: "no activity for 90 days, no open PR",
});

const input = (changes: Partial<NeedsAttentionInput> = {}): NeedsAttentionInput => ({
  features: (changes.statuses ?? []).map((each) => ({ id: each.featureId, state: "active" })),
  statuses: [],
  repositories: [BACKEND, PORTAL],
  promotionOrder: ENVIRONMENTS,
  branches: [],
  pullRequests: [],
  now: NOW,
  staleAfterDays: 30,
  ...changes,
});

const kinds = (items: readonly NeedsAttentionItem[]): string[] =>
  items.map(
    (each) => `${each.rank} ${each.kind} ${each.featureId ?? "-"} ${each.environment ?? "-"}`,
  );

describe("needsAttention", () => {
  describe("rank 1: partial", () => {
    it("lists a partial repo and environment with its missing commits", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "partial", {
                presentCommits: [{ ...commit("a"), matchedBy: "sha" }],
                missingCommits: [commit("b")],
              }),
            ]),
          ],
        }),
      );

      expect(items).toEqual([
        {
          kind: "partial",
          rank: 1,
          featureId: "F-0001",
          repositoryId: "backend",
          environment: "dev",
          branchName: null,
          detail: "1 of 2 commits missing from dev in Backend",
          missingCommits: [commit("b")],
          presentCount: 1,
        },
      ]);
    });
  });

  describe("rank 2: environment PR with a conflict or failing checks", () => {
    it("lists each such PR on a repo that is not in", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "pr-open", {
                pullRequests: [
                  environmentPull(4, ["conflict", "checks-failing"]),
                  environmentPull(5, ["review-pending", "draft"]),
                ],
              }),
              cell("uat", "pr-open", { pullRequests: [environmentPull(6, ["checks-failing"])] }),
              cell("master", "in", { pullRequests: [environmentPull(8, ["conflict"])] }),
            ]),
          ],
        }),
      );

      const problems = items.filter((each) => each.kind === "pull-request-problem");
      expect(problems.map((each) => [each.kind, each.rank, each.environment, each.detail])).toEqual(
        [
          ["pull-request-problem", 2, "dev", "PR #4 into dev has a conflict and failing checks"],
          ["pull-request-problem", 2, "uat", "PR #6 into uat has failing checks"],
        ],
      );
      expect(problems[0]).toMatchObject({ branchName: "feature/x", pullRequest: { number: 4 } });
    });
  });

  describe("rank 3: blocked by stack with an environment PR", () => {
    it("lists each warning of an incomplete stack", () => {
      const merged = {
        environment: "master",
        environmentBranch: "master",
        pullRequestNumber: 9,
        state: "merged" as const,
        headRef: "feature/x",
      };
      const base = tree();
      const items = needsAttention(
        input({
          statuses: [statusOf("F-0001", [cell("dev", "blocked-by-stack")])],
          stackTrees: [tree({ warnings: [...base.warnings, merged] })],
        }),
      );

      expect(items.map((each) => [each.kind, each.rank, each.environment, each.detail])).toEqual([
        [
          "blocked-by-stack",
          3,
          "dev",
          "PR #7 from feature/x into dev is open while its stack isn't merged",
        ],
        [
          "blocked-by-stack",
          3,
          "master",
          "PR #9 from feature/x into master was merged while its stack isn't merged",
        ],
      ]);
      expect(items[0]).toMatchObject({ mergeOrder: ["feature/x-2", "feature/x-1"] });
    });

    it("doesn't list a complete stack, or one whose collapse is unknown, as blocked", () => {
      const items = needsAttention(
        input({
          statuses: [statusOf("F-0001", [cell("dev", "missing")])],
          stackTrees: [tree({ collapse: "complete" }), tree({ collapse: "unknown" })],
        }),
      );

      expect(items.filter((each) => each.kind === "blocked-by-stack")).toEqual([]);
    });
  });

  describe("rank 4: copy drift", () => {
    it("lists a copy behind its source, but not one caught up or untargeted", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "in", { copyDrift: [drift(["a", "b"])] }),
              cell("uat", "in", { copyDrift: [drift([], "uat")] }),
              cell("master", "not-targeted", { copyDrift: [drift(["c"], "master")] }),
            ]),
          ],
        }),
      );

      expect(items).toEqual([
        expect.objectContaining({
          kind: "copy-drift",
          rank: 4,
          environment: "dev",
          branchName: "feature/x--dev",
          detail: "feature/x--dev is 2 commits behind feature/x",
          drift: drift(["a", "b"]),
        }),
      ]);
    });
  });

  describe("multi-repo out of step (rank 10, or 5 when it breaks the repo order)", () => {
    it("moves up to just below copy drift when a later repo is in before an earlier one", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "missing"),
              cell("dev", "in", { repositoryId: "portal" }),
            ]),
          ],
        }),
      );

      expect(items).toEqual([
        expect.objectContaining({
          kind: "repo-order",
          rank: 5,
          environment: "dev",
          repositoryId: null,
          inRepositoryIds: ["portal"],
          behindRepositoryIds: ["backend"],
          detail: "In dev in Portal but not in Backend, which goes first",
        }),
      ]);
      expect(NEEDS_ATTENTION_RANK["repo-order"]).toBe(NEEDS_ATTENTION_RANK["copy-drift"] + 1);
    });

    it("stays at rank 10 when the earlier repo leads", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "in"),
              cell("dev", "partial", { repositoryId: "portal" }),
            ]),
          ],
        }),
      );

      expect(items.find((each) => each.kind === "out-of-step")).toMatchObject({
        rank: 10,
        inRepositoryIds: ["backend"],
        behindRepositoryIds: ["portal"],
        detail: "In dev in Backend but not in Portal",
      });
      expect(items.some((each) => each.kind === "repo-order")).toBe(false);
    });

    it("stays at rank 10 when the repos have no configured order", () => {
      const items = needsAttention(
        input({
          repositories: [repository("backend", "Backend"), repository("portal", "Portal")],
          statuses: [
            statusOf("F-0001", [
              cell("dev", "missing"),
              cell("dev", "in", { repositoryId: "portal" }),
            ]),
          ],
        }),
      );

      expect(kinds(items)).toEqual(["10 out-of-step F-0001 dev"]);
    });

    it("stays at rank 10 when the repos share an order", () => {
      const items = needsAttention(
        input({
          repositories: [repository("backend", "Backend", 1), repository("portal", "Portal", 1)],
          statuses: [
            statusOf("F-0001", [
              cell("dev", "missing"),
              cell("dev", "in", { repositoryId: "portal" }),
            ]),
          ],
        }),
      );

      expect(kinds(items)).toEqual(["10 out-of-step F-0001 dev"]);
    });

    it("ignores held, untargeted and unknown repos when comparing", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "held"),
              cell("dev", "in", { repositoryId: "portal" }),
              cell("uat", "unknown"),
              cell("uat", "in", { repositoryId: "portal" }),
            ]),
          ],
        }),
      );

      expect(
        items.filter((each) => each.kind === "out-of-step" || each.kind === "repo-order"),
      ).toEqual([]);
    });
  });

  describe("rank 6: unknown", () => {
    it("lists every unknown repo and environment, never hiding it", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "unknown", {
                unknown: { reason: "unreadable", branchName: "feature/x", detail: "no-boundary" },
              }),
            ]),
          ],
        }),
      );

      expect(items).toEqual([
        expect.objectContaining({
          kind: "unknown",
          rank: 6,
          environment: "dev",
          branchName: "feature/x",
          detail: "Can't tell whether it's in dev in Backend (unreadable)",
          unknown: { reason: "unreadable", branchName: "feature/x", detail: "no-boundary" },
        }),
      ]);
    });

    it("lists a copy whose drift can't be told, unless untargeted", () => {
      const unknownDrift = (environment: string): CopyDrift => ({
        ...drift([], environment),
        sourceBranch: null,
        unknown: { reason: "unreadable", branchName: "feature/x", detail: "no-boundary" },
      });
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "in", { copyDrift: [unknownDrift("dev")] }),
              cell("master", "not-targeted", { copyDrift: [unknownDrift("master")] }),
            ]),
          ],
        }),
      );

      expect(items).toEqual([
        {
          kind: "unknown",
          rank: 6,
          about: "copy-drift",
          featureId: "F-0001",
          repositoryId: "backend",
          environment: "dev",
          branchName: "feature/x--dev",
          detail:
            "Can't tell whether feature/x--dev is behind its source in dev in Backend (unreadable)",
          unknown: { reason: "unreadable", branchName: "feature/x", detail: "no-boundary" },
          drift: unknownDrift("dev"),
        },
      ]);
    });

    it("lists each environment PR of a stack whose collapse is unknown", () => {
      const items = needsAttention(
        input({
          features: [
            { id: "F-0001", state: "active" },
            { id: "F-0002", state: "archived" },
          ],
          stackTrees: [
            tree({ collapse: "unknown" }),
            tree({ collapse: "unknown", warnings: [], repositoryId: "portal" }),
            tree({ collapse: "unknown", featureId: "F-0002" }),
          ],
        }),
      );

      expect(items).toEqual([
        {
          kind: "unknown",
          rank: 6,
          about: "stack",
          featureId: "F-0001",
          repositoryId: "backend",
          environment: "dev",
          branchName: "feature/x",
          detail:
            "Can't tell whether the stack is merged while PR #7 from feature/x into dev is open",
          unknown: null,
          warning: tree().warnings[0],
        },
      ]);
    });

    it("lists each stack problem, whatever the collapse, but not for an archived feature", () => {
      const unknownParent = {
        kind: "unknown-parent" as const,
        branchName: "feature/x-1",
        parentBranch: "feature/gone",
      };
      const cycle = { kind: "cycle" as const, branches: ["feature/x-2", "feature/x-3"] };
      const items = needsAttention(
        input({
          features: [
            { id: "F-0001", state: "active" },
            { id: "F-0002", state: "archived" },
          ],
          stackTrees: [
            tree({ collapse: "complete", warnings: [], problems: [unknownParent, cycle] }),
            tree({ featureId: "F-0002", warnings: [], problems: [cycle] }),
          ],
        }),
      );

      expect(items).toEqual([
        {
          kind: "unknown",
          rank: 6,
          about: "stack",
          featureId: "F-0001",
          repositoryId: "backend",
          environment: null,
          branchName: "feature/x-1",
          detail: "feature/x-1's stack parent feature/gone isn't a member in Backend",
          unknown: null,
          problem: unknownParent,
        },
        {
          kind: "unknown",
          rank: 6,
          about: "stack",
          featureId: "F-0001",
          repositoryId: "backend",
          environment: null,
          branchName: "feature/x-2",
          detail: "Stack parents form a cycle in Backend: feature/x-2, feature/x-3",
          unknown: null,
          problem: cycle,
        },
      ]);
    });

    it("marks a status unknown as about the status", () => {
      const items = needsAttention(
        input({ statuses: [statusOf("F-0001", [cell("dev", "unknown")])] }),
      );

      expect(items).toEqual([expect.objectContaining({ kind: "unknown", about: "status" })]);
    });
  });

  describe("rank 7: in a later environment but missing from an earlier one", () => {
    it("flags a hotfix in master as missing from dev and uat (scenario D)", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "missing"),
              cell("uat", "missing"),
              cell("master", "in"),
            ]),
          ],
        }),
      );

      expect(items).toEqual([
        expect.objectContaining({
          kind: "promotion-gap",
          rank: 7,
          environment: "dev",
          repositoryId: "backend",
          status: "missing",
          inEnvironments: ["master"],
          detail: "In master but not in dev in Backend",
        }),
        expect.objectContaining({
          kind: "promotion-gap",
          environment: "uat",
          inEnvironments: ["master"],
        }),
      ]);
    });

    it("flags a UAT fix as missing from dev only (scenario H)", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "pr-open"),
              cell("uat", "in"),
              cell("master", "missing"),
            ]),
          ],
        }),
      );

      expect(kinds(items)).toEqual(["7 promotion-gap F-0001 dev"]);
      expect(items[0]).toMatchObject({ status: "pr-open", inEnvironments: ["uat"] });
    });

    it("leaves held, untargeted and unknown earlier environments alone", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "held"),
              cell("uat", "not-targeted"),
              cell("master", "in"),
            ]),
            statusOf("F-0002", [cell("dev", "unknown"), cell("master", "in")]),
          ],
        }),
      );

      expect(items.filter((each) => each.kind === "promotion-gap")).toEqual([]);
    });

    it("follows the configured promotion order, and none when it is cleared", () => {
      const statuses = [statusOf("F-0001", [cell("dev", "in"), cell("uat", "missing")])];

      expect(kinds(needsAttention(input({ statuses, promotionOrder: ["uat", "dev"] })))).toEqual([
        "7 promotion-gap F-0001 uat",
      ]);
      expect(needsAttention(input({ statuses, promotionOrder: [] }))).toEqual([]);
    });

    it("compares environments within each repo", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "in"),
              cell("master", "missing"),
              cell("dev", "missing", { repositoryId: "portal" }),
              cell("master", "in", { repositoryId: "portal" }),
            ]),
          ],
        }),
      );

      expect(items.filter((each) => each.kind === "promotion-gap")).toEqual([
        expect.objectContaining({ repositoryId: "portal", environment: "dev" }),
      ]);
    });
  });

  describe("rank 8: suggestions, unassigned branches and reused manual members", () => {
    it("lists open suggestions and unassigned branches, leaving stale ones to cleanup", () => {
      const items = needsAttention(
        input({
          suggestions: [
            suggestion(1, "feature/x--dev"),
            suggestion(2, "feature/y"),
            suggestion(3, "feature/z", { state: "dismissed", decidedAt: daysAgo(1) }),
            suggestion(4, "feature/stale", {
              target: { type: "branch", repositoryId: "backend", branchName: "feature/base" },
              role: "stack",
            }),
          ],
          unassigned: [
            tracked("feature/y"),
            tracked("feature/lonely"),
            tracked("feature/stale"),
            tracked("feature/gone", { deletedAt: daysAgo(1) }),
          ],
          cleanup: [cleanupItem("feature/stale")],
        }),
      );

      const rankEight = items.filter((each) => each.rank === 8);
      expect(rankEight.map((each) => [each.kind, each.branchName, each.detail])).toEqual([
        [
          "suggestion",
          "feature/x--dev",
          "Suggested for feature/x--dev: named like a copy of feature/x",
        ],
        ["unassigned", "feature/lonely", "feature/lonely is in no feature"],
        ["unassigned", "feature/y", "feature/y is in no feature (1 suggestion)"],
      ]);
      expect(rankEight[2]).toMatchObject({ suggestions: [suggestion(2, "feature/y")] });
      expect(items.at(-1)).toMatchObject({ kind: "cleanup", rank: 11 });
    });

    it("keeps a feature-target suggestion on a stale branch, hiding only branch targets", () => {
      const items = needsAttention(
        input({
          suggestions: [
            suggestion(5, "feature/stale"),
            suggestion(6, "feature/stale", {
              target: { type: "branch", repositoryId: "backend", branchName: "feature/base" },
              role: "stack",
            }),
          ],
          unassigned: [tracked("feature/stale")],
          cleanup: [cleanupItem("feature/stale")],
        }),
      );

      expect(
        items.map((each) => [
          each.kind,
          each.featureId,
          each.kind === "suggestion" ? each.suggestion.id : null,
        ]),
      ).toEqual([
        ["suggestion", "F-0001", 5],
        ["cleanup", null, null],
      ]);
    });

    it("lists reused manual members passed in from grouping", () => {
      const items = needsAttention(
        input({
          reusedManualMembers: [
            { repositoryId: "backend", branchName: "feature/x", featureId: "F-0003" },
          ],
        }),
      );

      expect(items).toEqual([
        expect.objectContaining({
          kind: "reused-manual-member",
          rank: 8,
          featureId: "F-0003",
          repositoryId: "backend",
          branchName: "feature/x",
          detail: "Manual member feature/x may now name newer work",
        }),
      ]);
    });

    describe("a feature with no members (spec 012 decision 2)", () => {
      const features: NeedsAttentionInput["features"] = [
        { id: "F-0002", state: "active" },
        { id: "F-0010", state: "done" },
        { id: "F-0011", state: "archived" },
      ];

      it("lists an active or done feature with no members at rank 8, by feature number", () => {
        const items = needsAttention(input({ features, memberFeatureIds: [] }));

        expect(items).toEqual([
          {
            kind: "empty-feature",
            rank: 8,
            featureId: "F-0002",
            repositoryId: null,
            environment: null,
            branchName: null,
            detail: "F-0002 has no members: link a branch or archive it",
          },
          expect.objectContaining({
            kind: "empty-feature",
            featureId: "F-0010",
            detail: "F-0010 has no members: link a branch or archive it",
          }),
        ]);
      });

      it("leaves out an archived feature", () => {
        const items = needsAttention(input({ features, memberFeatureIds: ["F-0002", "F-0010"] }));

        expect(items).toEqual([]);
      });

      it("leaves out a feature whose only members are deleted branches", () => {
        const items = needsAttention(
          input({
            features: [{ id: "F-0010", state: "active" }],
            branches: [tracked("feature/x", { deletedAt: daysAgo(3) })],
            memberFeatureIds: ["F-0010"],
          }),
        );

        expect(items).toEqual([]);
      });

      it("sorts after the other rank 8 kinds", () => {
        const items = needsAttention(
          input({
            features: [{ id: "F-0001", state: "active" }],
            memberFeatureIds: [],
            reusedManualMembers: [
              { repositoryId: "backend", branchName: "feature/x", featureId: "F-0003" },
            ],
          }),
        );

        expect(kinds(items)).toEqual([
          "8 reused-manual-member F-0003 -",
          "8 empty-feature F-0001 -",
        ]);
      });

      it("names no feature when member ids are left out", () => {
        expect(needsAttention(input({ features }))).toEqual([]);
      });
    });
  });

  describe("rank 9: missing from a target environment for too long", () => {
    const missingDev = (changes: Partial<RepositoryEnvironmentStatus> = {}): FeatureStatus =>
      statusOf("F-0001", [cell("dev", "missing", changes)]);

    it("counts from the main's first sighting", () => {
      const items = needsAttention(
        input({
          statuses: [missingDev()],
          branches: [tracked("feature/x", { firstSeenAt: daysAgo(45) })],
        }),
      );

      expect(items).toEqual([
        expect.objectContaining({
          kind: "missing-too-long",
          rank: 9,
          environment: "dev",
          repositoryId: "backend",
          since: daysAgo(45),
          days: 45,
          detail: "Missing from dev in Backend for 45 days",
        }),
      ]);
    });

    it("counts from its first PR when that is earlier, ignoring forks", () => {
      const items = needsAttention(
        input({
          statuses: [missingDev()],
          branches: [tracked("feature/x", { firstSeenAt: daysAgo(2) })],
          pullRequests: [
            pull(1, { createdAt: daysAgo(40), baseRef: "uat", state: "closed" }),
            pull(2, { createdAt: daysAgo(80), headRepositoryFullName: "someone/backend" }),
          ],
        }),
      );

      expect(items).toEqual([expect.objectContaining({ since: daysAgo(40), days: 40 })]);
    });

    it("counts from the main change set's earliest authored commit when that is earlier", () => {
      const changeSet = (branch: string, authored: ReadonlyArray<string | null>): ChangeSet => ({
        repositoryId: "backend",
        branch,
        headSha: `${branch}-head`,
        forkPointSha: "fork",
        commits: authored.map((authoredAt, i) => ({
          sha: `${branch}-${i}`,
          subject: `commit ${i}`,
          patchId: null,
          cherryPickedFrom: [],
          origin: "commit",
          authoredAt,
        })),
      });
      const items = needsAttention(
        input({
          statuses: [missingDev()],
          branches: [tracked("feature/x", { firstSeenAt: daysAgo(2) })],
          changeSets: [
            changeSet("feature/x", [daysAgo(40), null, daysAgo(50), "1970-01-01T00:00:00.000Z"]),
            changeSet("feature/other", [daysAgo(90)]),
            { ...changeSet("feature/x", [daysAgo(95)]), repositoryId: "portal" },
          ],
        }),
      );

      expect(items).toEqual([expect.objectContaining({ since: daysAgo(50), days: 50 })]);
    });

    it("ignores a non-main member's earlier times", () => {
      const copy: FeatureMember = {
        ...main("feature/x--dev"),
        role: "env-copy",
        forEnvironment: "dev",
        sourceBranch: "feature/x",
      };
      const items = needsAttention(
        input({
          statuses: [missingDev({ members: [main(), copy] })],
          branches: [
            tracked("feature/x", { firstSeenAt: daysAgo(2) }),
            tracked("feature/x--dev", { firstSeenAt: daysAgo(90) }),
          ],
          pullRequests: [pull(1, { headRef: "feature/x--dev", createdAt: daysAgo(80) })],
        }),
      );

      expect(items).toEqual([]);
    });

    it("needs longer than the threshold", () => {
      const items = needsAttention(
        input({
          statuses: [missingDev()],
          branches: [tracked("feature/x", { firstSeenAt: daysAgo(30) })],
        }),
      );

      expect(items).toEqual([]);
    });

    it("treats unknown times as not old", () => {
      const epoch = needsAttention(
        input({
          statuses: [missingDev()],
          branches: [tracked("feature/x", { firstSeenAt: "1970-01-01T00:00:00.000Z" })],
          pullRequests: [pull(1, { createdAt: "garbage" })],
        }),
      );
      const noBranch = needsAttention(input({ statuses: [missingDev()] }));
      const noMember = needsAttention(
        input({
          statuses: [missingDev({ members: [] })],
          branches: [tracked("feature/x", { firstSeenAt: daysAgo(90) })],
        }),
      );

      expect([epoch, noBranch, noMember]).toEqual([[], [], []]);
    });

    it("only counts `missing`, and not a gap already listed as a promotion gap", () => {
      const items = needsAttention(
        input({
          statuses: [
            statusOf("F-0001", [
              cell("dev", "missing"),
              cell("uat", "pr-open"),
              cell("master", "in"),
            ]),
          ],
          branches: [tracked("feature/x", { firstSeenAt: daysAgo(90) })],
        }),
      );

      expect(kinds(items)).toEqual(["7 promotion-gap F-0001 dev", "7 promotion-gap F-0001 uat"]);
    });
  });

  describe("rank 11: cleanup", () => {
    it("collapses stale branches into one item", () => {
      const items = needsAttention(input({ cleanup: [cleanupItem("a"), cleanupItem("b")] }));

      expect(items).toEqual([
        {
          kind: "cleanup",
          rank: 11,
          featureId: null,
          repositoryId: null,
          environment: null,
          branchName: null,
          detail: "2 stale branches ready for cleanup",
          branches: [cleanupItem("a"), cleanupItem("b")],
        },
      ]);
    });
  });

  it("ranks every kind in the docs/04 §7 order", () => {
    const items = needsAttention(
      input({
        features: [
          { id: "F-0001", state: "active" },
          { id: "F-0002", state: "active" },
          { id: "F-0003", state: "done" },
          { id: "F-0004", state: "active" },
        ],
        statuses: [
          statusOf("F-0001", [
            cell("dev", "partial", { missingCommits: [commit("a")] }),
            cell("uat", "pr-open", { pullRequests: [environmentPull(4, ["conflict"])] }),
            cell("master", "missing", { copyDrift: [drift(["b"], "master")] }),
          ]),
          statusOf("F-0002", [
            cell("dev", "missing", { members: [main("feature/y")] }),
            cell("dev", "in", { repositoryId: "portal", members: [main("feature/y", "portal")] }),
            cell("uat", "unknown", { members: [main("feature/y")] }),
            cell("master", "missing", { members: [main("feature/y")] }),
          ]),
          statusOf("F-0003", [
            cell("dev", "missing", { members: [main("feature/z")] }),
            cell("dev", "in", { repositoryId: "portal", members: [main("feature/z", "portal")] }),
            cell("master", "in", { members: [main("feature/z")] }),
          ]),
          statusOf("F-0004", [
            cell("dev", "in", { members: [main("feature/w")] }),
            cell("dev", "missing", {
              repositoryId: "portal",
              members: [main("feature/w", "portal")],
            }),
          ]),
        ],
        branches: [tracked("feature/y", { firstSeenAt: daysAgo(60) })],
        stackTrees: [
          tree({
            warnings: [{ ...tree().warnings[0]!, environment: "uat", environmentBranch: "uat" }],
          }),
        ],
        suggestions: [suggestion(1, "feature/x--dev")],
        cleanup: [cleanupItem("old")],
        repositories: [repository("backend", "Backend", 2), repository("portal", "Portal", 1)],
      }),
    );

    expect(kinds(items)).toEqual([
      "1 partial F-0001 dev",
      "2 pull-request-problem F-0001 uat",
      "3 blocked-by-stack F-0001 uat",
      "4 copy-drift F-0001 master",
      "5 repo-order F-0004 dev",
      "6 unknown F-0002 uat",
      "7 promotion-gap F-0003 dev",
      "8 suggestion F-0001 -",
      "9 missing-too-long F-0002 dev",
      "9 missing-too-long F-0002 master",
      "10 out-of-step F-0002 dev",
      "10 out-of-step F-0003 dev",
      "11 cleanup - -",
    ]);
  });

  it("leaves archived features out", () => {
    const items = needsAttention(
      input({
        features: [{ id: "F-0001", state: "archived" }],
        statuses: [statusOf("F-0001", [cell("dev", "partial", { missingCommits: [commit("a")] })])],
        stackTrees: [tree()],
        reusedManualMembers: [
          { repositoryId: "backend", branchName: "feature/x", featureId: "F-0001" },
        ],
      }),
    );

    expect(items).toEqual([]);
  });

  it("orders within a rank by feature number, repo order and environment order, whatever the input order", () => {
    const partial = (repositoryId: string, environment: string) =>
      cell(environment, "partial", { repositoryId, missingCommits: [commit("a")] });
    const statuses = [
      statusOf("F-10000", [partial("backend", "dev")]),
      statusOf("F-0010", [
        partial("portal", "dev"),
        partial("backend", "master"),
        partial("backend", "dev"),
      ]),
      statusOf("F-0002", [partial("backend", "uat")]),
      statusOf("F-9999", [partial("backend", "dev")]),
    ];

    const forward = needsAttention(input({ statuses }));
    const backward = needsAttention(input({ statuses: [...statuses].reverse() }));

    const labels = forward.map(
      (each) => `${each.featureId} ${each.repositoryId} ${each.environment}`,
    );
    expect(labels).toEqual([
      "F-0002 backend uat",
      "F-0010 backend dev",
      "F-0010 backend master",
      "F-0010 portal dev",
      "F-9999 backend dev",
      "F-10000 backend dev",
    ]);
    expect(backward).toEqual(forward);
  });
});
