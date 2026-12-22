import { describe, expect, it } from "vitest";

import type {
  CommitPresence,
  EnvironmentStatus,
  FeatureMember,
  FeatureStatus,
  PullRequest,
  Repository,
  TrackedBranch,
} from "../model.js";

import type { BranchActivity } from "./activity.js";
import { branchKey, cleanupItems, type CleanupInput, staleBranchKeys } from "./cleanup.js";
import type { MemberReading } from "./environment-status.js";

const NOW = new Date("2026-11-03T12:00:00Z");
const ENVIRONMENTS = ["dev", "uat", "master"] as const;

const repository = (id: string, order?: number): Repository => ({
  id,
  workspaceId: "workspace-1",
  owner: "acme",
  name: id,
  label: id.toUpperCase(),
  accountProfileId: "work",
  environments: ENVIRONMENTS.map((environment) => ({ environment, branch: environment })),
  ...(order === undefined ? {} : { order }),
  enabled: true,
});

const BACKEND = repository("backend");
const PORTAL = repository("portal");

const daysAgo = (days: number): string =>
  new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

const tracked = (name: string, changes: Partial<TrackedBranch> = {}): TrackedBranch => ({
  repositoryId: "backend",
  name,
  headSha: `${name}-head`,
  forkPointSha: "fork",
  forkedFrom: "dev",
  firstSeenAt: daysAgo(100),
  lastSeenAt: daysAgo(0),
  deletedAt: null,
  ...changes,
});

const activity = (
  branchName: string,
  lastCommitAt: string | null,
  changes: Partial<BranchActivity> = {},
): BranchActivity => ({ repositoryId: "backend", branchName, lastCommitAt, ...changes });

type CommitState = "present" | "missing" | "unknown";

/** The branch's commits `<branch>-<i>` in `environment`. */
const reading = (
  branchName: string,
  environment: string,
  states: readonly CommitState[],
  changes: { repositoryId?: string; environmentBranch?: string } = {},
): MemberReading => {
  const repositoryId = changes.repositoryId ?? "backend";
  const present = states.filter((state) => state === "present").length;
  return {
    repositoryId,
    branchName,
    environment,
    state: "read",
    changeSet: {
      repositoryId,
      branch: branchName,
      headSha: `${branchName}-head`,
      forkPointSha: "fork",
      commits: states.map((_, i) => ({
        sha: `${branchName}-${i}`,
        subject: `commit ${i}`,
        patchId: `p-${branchName}-${i}`,
        cherryPickedFrom: [],
        origin: "commit",
        authoredAt: daysAgo(50),
      })),
    },
    presence: {
      repositoryId,
      branch: branchName,
      environment,
      environmentBranch: changes.environmentBranch ?? environment,
      overall:
        states.length === 0
          ? "no-commits"
          : present === states.length
            ? "all"
            : present === 0
              ? "none"
              : "some",
      commits: states.map((state, i): CommitPresence => {
        const sha = `${branchName}-${i}`;
        return state === "present"
          ? { sha, state, matchedBy: "sha" }
          : state === "unknown"
            ? { sha, state, reason: "empty-commit" }
            : { sha, state };
      }),
    },
  };
};

/** The same commit states in every environment. */
const everywhere = (branchName: string, states: readonly CommitState[]): MemberReading[] =>
  ENVIRONMENTS.map((environment) => reading(branchName, environment, states));

const unreadable = (branchName: string, environment: string): MemberReading => ({
  repositoryId: "backend",
  branchName,
  environment,
  state: "unreadable",
  detail: "no-boundary",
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
  createdAt: daysAgo(60),
  updatedAt: daysAgo(60),
  mergedAt: null,
  closedAt: null,
  ...changes,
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

const input = (changes: Partial<CleanupInput>): CleanupInput => ({
  repositories: [BACKEND, PORTAL],
  branches: [],
  activity: [],
  readings: [],
  pullRequests: [],
  members: [],
  features: [],
  statuses: [],
  now: NOW,
  staleAfterDays: 30,
  ...changes,
});

/** F-0001 with one environment status per cell, in `ENVIRONMENTS` order. */
const featureStatus = (cells: readonly EnvironmentStatus[]): FeatureStatus => ({
  featureId: "F-0001",
  repositoryIds: ["backend"],
  environments: cells.map((cell, i) => ({
    environment: ENVIRONMENTS[i] ?? `env-${i}`,
    status: cell,
    flags: [],
    copyDrift: false,
    repositories: [],
  })),
});

describe("cleanupItems", () => {
  it("lists a branch merged into every environment, however recent", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("feature/done")],
        activity: [activity("feature/done", daysAgo(1), { lastAuthor: "jane" })],
        readings: everywhere("feature/done", ["present", "present"]),
      }),
    );

    expect(items).toEqual([
      {
        repositoryId: "backend",
        branchName: "feature/done",
        headSha: "feature/done-head",
        reasons: ["merged-everywhere"],
        lastCommitAt: daysAgo(1),
        idleDays: 1,
        lastAuthor: "jane",
        featureId: null,
        unmergedCommits: 0,
        openPullRequestNumbers: [],
        openPullRequestsInto: [],
        detail: "merged into every environment",
      },
    ]);
  });

  it("keeps a recent branch missing from one environment", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("feature/x")],
        activity: [activity("feature/x", daysAgo(2))],
        readings: [
          reading("feature/x", "dev", ["present"]),
          reading("feature/x", "uat", ["present"]),
          reading("feature/x", "master", ["missing"]),
        ],
      }),
    );

    expect(items).toEqual([]);
  });

  it("lists an old branch with no open PR and counts its commits in no environment", () => {
    const [item] = cleanupItems(
      input({
        branches: [tracked("feature/old")],
        activity: [activity("feature/old", daysAgo(45))],
        readings: [
          reading("feature/old", "dev", ["present", "missing", "unknown"]),
          reading("feature/old", "uat", ["missing", "missing", "unknown"]),
          reading("feature/old", "master", ["missing", "missing", "unknown"]),
        ],
        pullRequests: [pull(3, { headRef: "feature/old", state: "closed" })],
      }),
    );

    expect(item).toMatchObject({
      branchName: "feature/old",
      reasons: ["inactive"],
      idleDays: 45,
      lastAuthor: null,
      unmergedCommits: 1,
      detail: "no activity for 45 days, no open PR; 1 commit in no environment",
    });
  });

  it("lists both reasons for an old branch merged everywhere", () => {
    const [item] = cleanupItems(
      input({
        branches: [tracked("feature/both")],
        activity: [activity("feature/both", daysAgo(40))],
        readings: everywhere("feature/both", ["present"]),
      }),
    );

    expect(item?.reasons).toEqual(["merged-everywhere", "inactive"]);
    expect(item?.detail).toBe("merged into every environment; no activity for 40 days");
  });

  it("counts the threshold day itself as stale", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("at-threshold"), tracked("just-under")],
        activity: [activity("at-threshold", daysAgo(30)), activity("just-under", daysAgo(29))],
      }),
    );

    expect(items.map((each) => each.branchName)).toEqual(["at-threshold"]);
  });

  it("keeps an old branch with an open PR from it or into it", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("feature/from"), tracked("feature/into")],
        activity: [activity("feature/from", daysAgo(90)), activity("feature/into", daysAgo(90))],
        pullRequests: [
          pull(1, { headRef: "feature/from" }),
          pull(2, { headRef: "feature/child", baseRef: "feature/into" }),
        ],
      }),
    );

    expect(items).toEqual([]);
  });

  it("doesn't count a fork's open PR with the same branch name", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("feature/x")],
        activity: [activity("feature/x", daysAgo(90))],
        pullRequests: [pull(1, { headRepositoryFullName: "someone/backend" })],
      }),
    );

    expect(items.map((each) => each.branchName)).toEqual(["feature/x"]);
  });

  it("follows the synced owner/name when matching an open PR", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("feature/x")],
        activity: [activity("feature/x", daysAgo(90))],
        pullRequests: [pull(1, { headRepositoryFullName: "acme/backend-renamed" })],
        syncedFullNames: { backend: "acme/backend-renamed" },
      }),
    );

    expect(items).toEqual([]);
  });

  it("names the open PRs of a merged branch, which deleting it would close", () => {
    const [item] = cleanupItems(
      input({
        branches: [tracked("feature/x")],
        activity: [activity("feature/x", daysAgo(1))],
        readings: everywhere("feature/x", ["present"]),
        pullRequests: [pull(9, { baseRef: "master" }), pull(4)],
      }),
    );

    expect(item?.openPullRequestNumbers).toEqual([4, 9]);
  });

  it.each([
    ["the epoch", "1970-01-01T00:00:00.000Z"],
    ["an unreadable date", "not a date"],
    ["no date", null],
  ])("never calls a branch stale by age when its date is %s", (_, lastCommitAt) => {
    const items = cleanupItems(
      input({
        branches: [tracked("feature/x")],
        activity: [activity("feature/x", lastCommitAt)],
      }),
    );

    expect(items).toEqual([]);
  });

  it("never calls a branch missing from the listing stale by age", () => {
    expect(cleanupItems(input({ branches: [tracked("feature/x")] }))).toEqual([]);
  });

  it("shows an epoch date as unknown on a merged branch", () => {
    const [item] = cleanupItems(
      input({
        branches: [tracked("feature/x")],
        activity: [activity("feature/x", "1970-01-01T00:00:00.000Z")],
        readings: everywhere("feature/x", ["present"]),
      }),
    );

    expect(item).toMatchObject({
      lastCommitAt: null,
      idleDays: null,
      reasons: ["merged-everywhere"],
    });
  });

  it("treats an unreadable environment as not merged and unmerged commits as unknown", () => {
    const [item] = cleanupItems(
      input({
        branches: [tracked("feature/x")],
        activity: [activity("feature/x", daysAgo(60))],
        readings: [
          reading("feature/x", "dev", ["present"]),
          reading("feature/x", "uat", ["present"]),
          unreadable("feature/x", "master"),
        ],
      }),
    );

    expect(item).toMatchObject({ reasons: ["inactive"], unmergedCommits: null });
    expect(item?.detail).toBe("no activity for 60 days, no open PR; unmerged commits unknown");
  });

  it("treats a missing environment reading as not merged", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("feature/x")],
        activity: [activity("feature/x", daysAgo(1))],
        readings: [
          reading("feature/x", "dev", ["present"]),
          reading("feature/x", "uat", ["present"]),
        ],
      }),
    );

    expect(items).toEqual([]);
  });

  it("ignores a reading against another branch than the environment maps to", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("feature/x")],
        activity: [activity("feature/x", daysAgo(1))],
        readings: [
          reading("feature/x", "dev", ["present"]),
          reading("feature/x", "uat", ["present"]),
          reading("feature/x", "master", ["present"], { environmentBranch: "main" }),
        ],
      }),
    );

    expect(items).toEqual([]);
  });

  it("doesn't call an empty change set merged", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("feature/empty")],
        activity: [activity("feature/empty", daysAgo(1))],
        readings: everywhere("feature/empty", []),
      }),
    );

    expect(items).toEqual([]);
  });

  it("skips deleted branches", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("feature/gone", { deletedAt: daysAgo(3) })],
        activity: [activity("feature/gone", daysAgo(90))],
      }),
    );

    expect(items).toEqual([]);
  });

  it("names the feature a stale branch is in", () => {
    const [item] = cleanupItems(
      input({
        branches: [tracked("feature/x")],
        activity: [activity("feature/x", daysAgo(90))],
        members: [
          member("feature/x", "F-0007"),
          { ...member("feature/x"), repositoryId: "portal" },
        ],
      }),
    );

    expect(item?.featureId).toBe("F-0007");
  });

  it("orders by repo list, then branch name", () => {
    const items = cleanupItems(
      input({
        branches: [
          tracked("b", { repositoryId: "portal" }),
          tracked("z"),
          tracked("a", { repositoryId: "portal" }),
          tracked("c"),
        ],
        activity: [
          activity("b", daysAgo(90), { repositoryId: "portal" }),
          activity("z", daysAgo(90)),
          activity("a", daysAgo(90), { repositoryId: "portal" }),
          activity("c", daysAgo(90)),
        ],
      }),
    );

    expect(items.map((each) => `${each.repositoryId}:${each.branchName}`)).toEqual([
      "backend:c",
      "backend:z",
      "portal:a",
      "portal:b",
    ]);
  });

  it("counts its own PRs' creation, merge or close as activity, not a later comment", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("merged"), tracked("created"), tracked("closed"), tracked("commented")],
        activity: ["merged", "created", "closed", "commented"].map((name) =>
          activity(name, daysAgo(40)),
        ),
        pullRequests: [
          pull(1, {
            headRef: "merged",
            state: "merged",
            mergedAt: daysAgo(1),
            closedAt: daysAgo(1),
          }),
          pull(2, { headRef: "created", state: "closed", createdAt: daysAgo(3) }),
          pull(3, { headRef: "closed", state: "closed", closedAt: daysAgo(3) }),
          pull(4, { headRef: "commented", state: "closed", updatedAt: daysAgo(0) }),
          pull(5, {
            headRef: "merged",
            state: "merged",
            headRepositoryFullName: "someone/backend",
            mergedAt: daysAgo(90),
          }),
        ],
      }),
    );

    expect(items.map((each) => [each.branchName, each.idleDays, each.detail])).toEqual([
      ["commented", 40, "no activity for 40 days, no open PR; unmerged commits unknown"],
    ]);
  });

  it("never calls a member of an active feature short of a target environment inactive", () => {
    const base = {
      branches: [tracked("feature/x")],
      activity: [activity("feature/x", daysAgo(40))],
      members: [member("feature/x")],
    };
    const shortOfUat = cleanupItems(
      input({
        ...base,
        features: [{ id: "F-0001", state: "active" }],
        statuses: [featureStatus(["in", "missing", "not-targeted"])],
      }),
    );
    const inEverywhere = cleanupItems(
      input({
        ...base,
        features: [{ id: "F-0001", state: "active" }],
        statuses: [featureStatus(["in", "in", "not-targeted"])],
      }),
    );
    const archived = cleanupItems(
      input({
        ...base,
        features: [{ id: "F-0001", state: "archived" }],
        statuses: [featureStatus(["in", "missing", "not-targeted"])],
      }),
    );

    expect(shortOfUat).toEqual([]);
    expect(inEverywhere.map((each) => each.reasons)).toEqual([["inactive"]]);
    expect(archived.map((each) => each.reasons)).toEqual([["inactive"]]);
  });

  it("names the open PRs into a merged branch, such as a stack child", () => {
    const [item] = cleanupItems(
      input({
        branches: [tracked("feature/x")],
        activity: [activity("feature/x", daysAgo(2))],
        readings: everywhere("feature/x", ["present"]),
        pullRequests: [
          pull(9, { headRef: "feature/x-other", baseRef: "feature/x" }),
          pull(7, { headRef: "feature/x-child", baseRef: "feature/x" }),
          pull(8, { headRef: "feature/x-gone", baseRef: "feature/x", state: "closed" }),
          pull(6, { repositoryId: "portal", headRef: "feature/y", baseRef: "feature/x" }),
        ],
      }),
    );

    expect(item).toMatchObject({
      reasons: ["merged-everywhere"],
      openPullRequestNumbers: [],
      openPullRequestsInto: [7, 9],
      detail: "merged into every environment; open PRs into it: #7, #9",
    });
  });

  it("gives the stale set needs attention leaves out of unassigned", () => {
    const items = cleanupItems(
      input({
        branches: [tracked("feature/old"), tracked("feature/new")],
        activity: [activity("feature/old", daysAgo(90)), activity("feature/new", daysAgo(1))],
      }),
    );

    const stale = staleBranchKeys(items);
    expect(stale.has(branchKey("backend", "feature/old"))).toBe(true);
    expect(stale.has(branchKey("backend", "feature/new"))).toBe(false);
    expect(stale.has(branchKey("portal", "feature/old"))).toBe(false);
  });
});
