import { describe, expect, it } from "vitest";

import type {
  EnvironmentStatus,
  FeatureMember,
  FeatureState,
  FeatureStatus,
  PullRequest,
  Repository,
  StackTree,
} from "../model.js";

import { type BranchActivity, featureLastActivity } from "./activity.js";
import { type AutoDoneInput, featureStateChanges } from "./done.js";

const NOW = new Date("2026-11-03T12:00:00Z");

const daysAgo = (days: number): string =>
  new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

const BACKEND: Repository = {
  id: "backend",
  workspaceId: "workspace-1",
  owner: "acme",
  name: "backend",
  label: "Backend",
  accountProfileId: "work",
  environments: [
    { environment: "dev", branch: "dev" },
    { environment: "uat", branch: "uat" },
    { environment: "master", branch: "master" },
  ],
  enabled: true,
};

const status = (
  featureId: string,
  cells: readonly EnvironmentStatus[],
  environments: readonly string[] = ["dev", "uat", "master"],
): FeatureStatus => ({
  featureId,
  repositoryIds: ["backend"],
  environments: cells.map((cell, i) => ({
    environment: environments[i] ?? `env-${i}`,
    status: cell,
    flags: [],
    copyDrift: false,
    repositories: [],
  })),
});

const member = (branchName: string, featureId = "F-0001"): FeatureMember => ({
  featureId,
  repositoryId: "backend",
  branchName,
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  source: "auto",
  linkedAt: daysAgo(90),
});

const activity = (branchName: string, lastCommitAt: string | null): BranchActivity => ({
  repositoryId: "backend",
  branchName,
  lastCommitAt,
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
  state: "merged",
  draft: false,
  mergeableState: "clean",
  checksState: "passing",
  reviewState: "approved",
  mergeCommitSha: "merge",
  mergeMethodGuess: "merge",
  url: `https://github.com/acme/backend/pull/${number}`,
  labels: [],
  links: [],
  createdAt: daysAgo(60),
  updatedAt: daysAgo(1),
  mergedAt: daysAgo(50),
  closedAt: daysAgo(50),
  ...changes,
});

const ALL_IN: EnvironmentStatus[] = ["in", "in", "in"];

const stackTree = (featureId: string, collapse: StackTree["collapse"]): StackTree => ({
  featureId,
  repositoryId: "backend",
  mainBranches: ["feature/x"],
  nodes: [],
  mergeOrder: [],
  nextMergeable: null,
  collapse,
  problems: [],
  warnings: [],
});

const openPull = (number: number, changes: Partial<PullRequest> = {}): PullRequest =>
  pull(number, { state: "open", mergedAt: null, closedAt: null, ...changes });

const input = (
  state: FeatureState,
  cells: readonly EnvironmentStatus[],
  changes: Partial<AutoDoneInput> = {},
): AutoDoneInput => ({
  // A done feature became done 10 days ago.
  features: [{ id: "F-0001", state, doneAt: daysAgo(10) }],
  statuses: [status("F-0001", cells)],
  members: [member("feature/x")],
  activity: [activity("feature/x", daysAgo(20))],
  pullRequests: [],
  stackTrees: [],
  repositories: [BACKEND],
  now: NOW,
  doneAfterDays: 14,
  ...changes,
});

describe("featureStateChanges", () => {
  it("moves an active feature in every target environment and idle to done", () => {
    expect(featureStateChanges(input("active", ALL_IN))).toEqual([
      {
        featureId: "F-0001",
        from: "active",
        to: "done",
        reason: "in-everywhere-and-idle",
        lastActivityAt: daysAgo(20),
      },
    ]);
  });

  it("counts the threshold day itself as idle", () => {
    const changes = featureStateChanges(
      input("active", ALL_IN, { activity: [activity("feature/x", daysAgo(14))] }),
    );

    expect(changes.map((each) => each.to)).toEqual(["done"]);
  });

  it("leaves an active feature with recent activity active", () => {
    expect(
      featureStateChanges(
        input("active", ALL_IN, { activity: [activity("feature/x", daysAgo(5))] }),
      ),
    ).toEqual([]);
  });

  it("takes the latest activity of any member, and only its own members", () => {
    const changes = featureStateChanges(
      input("active", ALL_IN, {
        members: [member("feature/x"), member("feature/x--dev"), member("feature/other", "F-0002")],
        activity: [
          activity("feature/x", daysAgo(40)),
          activity("feature/x--dev", daysAgo(3)),
          activity("feature/other", daysAgo(1)),
        ],
      }),
    );

    expect(changes).toEqual([]);
  });

  it("counts a member PR's creation, merge or close as activity, not a later comment", () => {
    const merged = featureStateChanges(
      input("active", ALL_IN, { pullRequests: [pull(1, { mergedAt: daysAgo(3) })] }),
    );
    const commented = featureStateChanges(
      input("active", ALL_IN, { pullRequests: [pull(1, { updatedAt: daysAgo(0) })] }),
    );

    expect(merged).toEqual([]);
    expect(commented.map((each) => each.to)).toEqual(["done"]);
  });

  it("counts a PR's creation, and a closed-unmerged PR's close, as activity", () => {
    const created = featureStateChanges(
      input("active", ALL_IN, {
        pullRequests: [
          pull(1, { state: "closed", createdAt: daysAgo(3), mergedAt: null, closedAt: null }),
        ],
      }),
    );
    const closed = featureStateChanges(
      input("active", ALL_IN, {
        pullRequests: [pull(1, { state: "closed", mergedAt: null, closedAt: daysAgo(3) })],
      }),
    );

    expect(created).toEqual([]);
    expect(closed).toEqual([]);
  });

  it("ignores another repo's PR and another feature's PR", () => {
    const changes = featureStateChanges(
      input("active", ALL_IN, {
        members: [member("feature/x"), member("feature/other", "F-0002")],
        activity: [activity("feature/x", daysAgo(20)), activity("feature/other", daysAgo(20))],
        pullRequests: [
          pull(1, {
            repositoryId: "portal",
            headRepositoryFullName: "acme/portal",
            mergedAt: daysAgo(1),
          }),
          pull(2, { headRef: "feature/other", mergedAt: daysAgo(1) }),
        ],
        repositories: [BACKEND, { ...BACKEND, id: "portal", name: "portal" }],
      }),
    );

    expect(changes.map((each) => [each.featureId, each.to])).toEqual([["F-0001", "done"]]);
  });

  it("never moves a feature with an open PR from a member to done", () => {
    const stackChild: FeatureMember = {
      ...member("feature/x-child"),
      role: "stack",
      parentBranch: "feature/x",
    };
    const fromChild = featureStateChanges(
      input("active", ALL_IN, {
        members: [member("feature/x"), stackChild],
        activity: [activity("feature/x", daysAgo(30)), activity("feature/x-child", daysAgo(20))],
        pullRequests: [
          openPull(8, { headRef: "feature/x-child", baseRef: "feature/x", createdAt: daysAgo(20) }),
        ],
      }),
    );
    const fromMain = featureStateChanges(
      input("active", ALL_IN, { pullRequests: [openPull(3, { baseRef: "master" })] }),
    );
    const fromFork = featureStateChanges(
      input("active", ALL_IN, {
        pullRequests: [openPull(3, { headRepositoryFullName: "someone/backend" })],
      }),
    );

    expect(fromChild).toEqual([]);
    expect(fromMain).toEqual([]);
    expect(fromFork.map((each) => each.to)).toEqual(["done"]);
  });

  it.each<StackTree["collapse"]>(["incomplete", "unknown"])(
    "never moves a feature whose stack collapse is %s to done",
    (collapse) => {
      const changes = featureStateChanges(
        input("active", ALL_IN, {
          stackTrees: [stackTree("F-0001", "complete"), stackTree("F-0001", collapse)],
        }),
      );

      expect(changes).toEqual([]);
    },
  );

  it("moves a feature with complete stacks to done, whatever another feature's stack says", () => {
    const changes = featureStateChanges(
      input("active", ALL_IN, {
        stackTrees: [stackTree("F-0001", "complete"), stackTree("F-0002", "incomplete")],
      }),
    );

    expect(changes.map((each) => each.to)).toEqual(["done"]);
  });

  it("ignores a fork's PR with a member's branch name", () => {
    const changes = featureStateChanges(
      input("active", ALL_IN, {
        pullRequests: [
          pull(1, { mergedAt: daysAgo(1), headRepositoryFullName: "someone/backend" }),
        ],
      }),
    );

    expect(changes.map((each) => each.to)).toEqual(["done"]);
  });

  it("ignores untargeted environments but needs at least one in", () => {
    expect(featureStateChanges(input("active", ["in", "not-targeted", "in"]))).toHaveLength(1);
    expect(
      featureStateChanges(input("active", ["not-targeted", "not-targeted", "not-targeted"])),
    ).toEqual([]);
  });

  it.each<EnvironmentStatus>([
    "unknown",
    "held",
    "missing",
    "partial",
    "pr-open",
    "blocked-by-stack",
  ])("never moves a feature with a %s cell to done", (cell) => {
    expect(featureStateChanges(input("active", ["in", cell, "in"]))).toEqual([]);
  });

  it("leaves the state alone when no activity time is known", () => {
    const unknownTimes = {
      activity: [activity("feature/x", "1970-01-01T00:00:00.000Z")],
    };

    expect(featureStateChanges(input("active", ALL_IN, unknownTimes))).toEqual([]);
    expect(featureStateChanges(input("done", ALL_IN, unknownTimes))).toEqual([]);
    expect(featureStateChanges(input("active", ALL_IN, { activity: [] }))).toEqual([]);
  });

  it("reopens a done feature with new activity", () => {
    expect(
      featureStateChanges(input("done", ALL_IN, { activity: [activity("feature/x", daysAgo(2))] })),
    ).toEqual([
      {
        featureId: "F-0001",
        from: "done",
        to: "active",
        reason: "new-activity",
        lastActivityAt: daysAgo(2),
      },
    ]);
  });

  it("reopens only on activity newer than when the feature became done", () => {
    const raisedThreshold = featureStateChanges(input("done", ALL_IN, { doneAfterDays: 30 }));
    const afterDone = featureStateChanges(
      input("done", ALL_IN, { doneAfterDays: 30, activity: [activity("feature/x", daysAgo(9))] }),
    );

    expect(raisedThreshold).toEqual([]);
    expect(afterDone.map((each) => each.reason)).toEqual(["new-activity"]);
  });

  it("reopens on activity after doneAt, however recently updatedAt moved", () => {
    const mergedYesterday = [pull(4, { mergedAt: daysAgo(1), closedAt: daysAgo(1) })];
    // Grouping's title refresh in the same sync, and a notes edit after the merge.
    const refreshed = {
      id: "F-0001",
      state: "done" as const,
      doneAt: daysAgo(20),
      updatedAt: NOW.toISOString(),
    };
    const notesEdited = { ...refreshed, updatedAt: daysAgo(0.5) };

    for (const feature of [refreshed, notesEdited]) {
      const changes = featureStateChanges(
        input("done", ALL_IN, {
          features: [feature],
          pullRequests: mergedYesterday,
          activity: [activity("feature/x", daysAgo(40))],
        }),
      );
      expect(changes.map((each) => each.reason)).toEqual(["new-activity"]);
    }
  });

  it("without a known doneAt, reopens on activity within doneAfterDays", () => {
    const withoutDoneAt = [{ id: "F-0001", state: "done" as const }];
    const nullDoneAt = [{ id: "F-0001", state: "done" as const, doneAt: null }];
    const unreadableDoneAt = [{ id: "F-0001", state: "done" as const, doneAt: "nonsense" }];

    for (const features of [withoutDoneAt, nullDoneAt, unreadableDoneAt]) {
      const recent = featureStateChanges(
        input("done", ALL_IN, { features, activity: [activity("feature/x", daysAgo(5))] }),
      );
      const old = featureStateChanges(input("done", ALL_IN, { features }));
      expect(recent.map((each) => each.reason)).toEqual(["new-activity"]);
      expect(old).toEqual([]);
    }
  });

  it("reopens a done feature with work in flight", () => {
    const openFromMember = featureStateChanges(
      input("done", ALL_IN, {
        pullRequests: [openPull(3, { baseRef: "master", createdAt: daysAgo(30) })],
      }),
    );
    const incompleteStack = featureStateChanges(
      input("done", ALL_IN, { stackTrees: [stackTree("F-0001", "incomplete")] }),
    );
    const otherFeatureStack = featureStateChanges(
      input("done", ALL_IN, { stackTrees: [stackTree("F-0002", "incomplete")] }),
    );

    expect(openFromMember).toEqual([
      {
        featureId: "F-0001",
        from: "done",
        to: "active",
        reason: "in-flight",
        lastActivityAt: daysAgo(20),
      },
    ]);
    expect(incompleteStack.map((each) => each.reason)).toEqual(["in-flight"]);
    expect(otherFeatureStack).toEqual([]);
  });

  it("counts an open own-repo PR into a member branch as in flight", () => {
    const intoMain = { headRef: "fix/y", baseRef: "feature/x", createdAt: daysAgo(30) };
    const active = featureStateChanges(
      input("active", ALL_IN, { pullRequests: [openPull(5, intoMain)] }),
    );
    const done = featureStateChanges(
      input("done", ALL_IN, { pullRequests: [openPull(5, intoMain)] }),
    );
    const fromFork = featureStateChanges(
      input("active", ALL_IN, {
        pullRequests: [openPull(5, { ...intoMain, headRepositoryFullName: "someone/backend" })],
      }),
    );
    const otherRepo = featureStateChanges(
      input("active", ALL_IN, {
        pullRequests: [openPull(5, { ...intoMain, repositoryId: "portal" })],
      }),
    );
    const merged = featureStateChanges(
      input("active", ALL_IN, { pullRequests: [pull(5, { ...intoMain, mergedAt: daysAgo(30) })] }),
    );

    expect(active).toEqual([]);
    expect(done.map((each) => each.reason)).toEqual(["in-flight"]);
    expect(fromFork.map((each) => each.to)).toEqual(["done"]);
    expect(otherRepo.map((each) => each.to)).toEqual(["done"]);
    expect(merged.map((each) => each.to)).toEqual(["done"]);
  });

  it("reopens a done feature no longer in every target environment", () => {
    expect(featureStateChanges(input("done", ["in", "missing", "in"]))).toEqual([
      {
        featureId: "F-0001",
        from: "done",
        to: "active",
        reason: "no-longer-in",
        lastActivityAt: daysAgo(20),
      },
    ]);
  });

  it("keeps a done feature done when a cell can't be told", () => {
    expect(featureStateChanges(input("done", ["in", "unknown", "in"]))).toEqual([]);
  });

  it("keeps an idle done feature done", () => {
    expect(featureStateChanges(input("done", ALL_IN))).toEqual([]);
  });

  it("never touches an archived feature", () => {
    expect(featureStateChanges(input("archived", ALL_IN))).toEqual([]);
    expect(
      featureStateChanges(
        input("archived", ["missing"], { activity: [activity("feature/x", daysAgo(1))] }),
      ),
    ).toEqual([]);
  });

  it("skips a feature without a status", () => {
    expect(featureStateChanges(input("active", ALL_IN, { statuses: [] }))).toEqual([]);
  });
});

describe("featureLastActivity", () => {
  const base = {
    featureId: "F-0001",
    members: [member("feature/x"), member("feature/y"), member("feature/other", "F-0002")],
    repositories: [BACKEND],
    pullRequests: [] as PullRequest[],
  };

  it("takes the latest across the feature’s members, ignoring other features", () => {
    expect(
      featureLastActivity({
        ...base,
        activity: [
          activity("feature/x", daysAgo(20)),
          activity("feature/y", daysAgo(5)),
          activity("feature/other", daysAgo(1)),
        ],
      }),
    ).toBe(new Date(daysAgo(5)).getTime());
  });

  it("counts an own PR’s create, merge and close, not its update", () => {
    expect(
      featureLastActivity({
        ...base,
        activity: [activity("feature/x", daysAgo(20))],
        pullRequests: [
          pull(1, { mergedAt: daysAgo(3), closedAt: daysAgo(3), updatedAt: daysAgo(1) }),
        ],
      }),
    ).toBe(new Date(daysAgo(3)).getTime());
  });

  it("is null when nothing is known", () => {
    expect(featureLastActivity({ ...base, activity: [activity("feature/x", null)] })).toBeNull();
  });
});
