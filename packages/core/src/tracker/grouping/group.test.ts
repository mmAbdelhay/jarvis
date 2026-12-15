import { describe, expect, it } from "vitest";

import type {
  Feature,
  FeatureMember,
  GroupingSuggestion,
  PullRequest,
  Repository,
  SuggestionKind,
  SuggestionTarget,
} from "../model.js";

import type { EvidenceBranch, EvidenceCommit, EvidenceFinding } from "./evidence.js";
import { branchKey, group, type GroupInput, type GroupPlan, isReusedName } from "./group.js";
import type { KindSettings } from "./kind.js";

const BACKEND = "repo-backend";
const PORTAL = "repo-portal";
const T0 = "2026-10-01T00:00:00.000Z";
const T1 = "2026-10-02T00:00:00.000Z";
const T2 = "2026-10-03T00:00:00.000Z";
const T3 = "2026-10-04T00:00:00.000Z";

const repository = (id: string, name: string, production = "master"): Repository => ({
  id,
  workspaceId: "workspace-1",
  owner: "acme",
  name,
  label: name,
  accountProfileId: "profile",
  environments: [
    { environment: "dev", branch: "dev" },
    { environment: "uat", branch: "uat" },
    { environment: "master", branch: production },
  ],
  enabled: true,
});

const SETTINGS: KindSettings = {
  kindLabelMap: { bug: "bug", hotfix: "hotfix" },
  kindBranchPrefixes: {
    feature: ["feature/", "feat/"],
    bug: ["fix/", "bug/"],
    hotfix: ["hotfix/"],
  },
};

const sha = (label: string): string =>
  Buffer.from(label).toString("hex").padEnd(40, "0").slice(0, 40);

const commit = (label: string): EvidenceCommit => ({
  sha: sha(label),
  subject: label,
  patchId: `p-${label}`,
  cherryPickedFrom: [],
  origin: "commit",
  authoredAt: T0,
});

const branch = (name: string, changes: Partial<EvidenceBranch> = {}): EvidenceBranch => ({
  repositoryId: BACKEND,
  name,
  headSha: sha(`head-${name}`),
  forkPointSha: sha("fork"),
  forkedFrom: "dev",
  firstSeenAt: T0,
  lastSeenAt: T2,
  deletedAt: null,
  commits: [commit(`${name}-1`), commit(`${name}-2`), commit(`${name}-3`), commit(`${name}-4`)],
  ...changes,
});

const pullRequest = (
  number: number,
  headRef: string,
  changes: Partial<PullRequest> = {},
): PullRequest => ({
  repositoryId: BACKEND,
  number,
  title: `Pull request ${number}`,
  body: null,
  authorLogin: null,
  headRef,
  headSha: sha(`pr-${number}`),
  headRepositoryFullName: changes.repositoryId === PORTAL ? "acme/portal" : "acme/backend",
  baseRef: "dev",
  state: "open",
  draft: false,
  mergeableState: "clean",
  checksState: "none",
  reviewState: "pending",
  mergeCommitSha: null,
  mergeMethodGuess: null,
  url: "",
  labels: [],
  links: [],
  createdAt: T0,
  updatedAt: T0,
  mergedAt: null,
  closedAt: null,
  ...changes,
});

const feature = (id: string, changes: Partial<Feature> = {}): Feature => ({
  id,
  workspaceId: "workspace-default",
  title: `Title of ${id}`,
  titleManual: false,
  kind: "feature",
  kindManual: false,
  kindGuessed: false,
  originBase: null,
  extraRepositoryIds: [],
  targetEnvironments: "all",
  holds: [],
  state: "active",
  notes: "",
  createdAt: T0,
  updatedAt: T0,
  doneAt: null,
  ...changes,
});

const member = (
  featureId: string,
  branchName: string,
  changes: Partial<FeatureMember> = {},
): FeatureMember => ({
  featureId,
  repositoryId: BACKEND,
  branchName,
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  source: "auto",
  linkedAt: T1,
  ...changes,
});

const onBranch = (branchName: string, repositoryId = BACKEND): SuggestionTarget => ({
  type: "branch",
  repositoryId,
  branchName,
});

const onFeature = (featureId: string): SuggestionTarget => ({ type: "feature", featureId });

interface FindingOptions {
  repositoryId?: string;
  role?: "env-copy" | "stack" | null;
  forEnvironment?: string | null;
  detail?: string;
}

const ROLE_OF: Partial<Record<SuggestionKind, "env-copy" | "stack">> = {
  "cherry-pick-trailer": "env-copy",
  "patch-id-overlap": "env-copy",
  "env-suffix-name": "env-copy",
  "pr-base": "stack",
  "forked-from-feature-branch": "stack",
};

const finding = (
  branchName: string,
  target: SuggestionTarget,
  kind: SuggestionKind,
  confidence: EvidenceFinding["confidence"],
  options: FindingOptions = {},
): EvidenceFinding => {
  const role = options.role === undefined ? (ROLE_OF[kind] ?? null) : options.role;
  const targetName = target.type === "branch" ? target.branchName : null;
  return {
    branch: { repositoryId: options.repositoryId ?? BACKEND, branchName },
    target,
    kind,
    confidence,
    role,
    forEnvironment: role === "env-copy" ? (options.forEnvironment ?? null) : null,
    sourceBranch: role === "env-copy" ? targetName : null,
    parentBranch: role === "stack" ? targetName : null,
    detail: options.detail ?? `${kind} from ${branchName}`,
  };
};

const suggestion = (
  id: number,
  branchName: string,
  target: SuggestionTarget,
  kind: SuggestionKind,
  state: GroupingSuggestion["state"] = "open",
  repositoryId = BACKEND,
): GroupingSuggestion => ({
  id,
  repositoryId,
  branchName,
  target,
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  kind,
  confidence: "medium",
  detail: "old detail",
  state,
  createdAt: T0,
  decidedAt: state === "open" ? null : T1,
});

const input = (changes: Partial<GroupInput> = {}): GroupInput => ({
  repositories: [repository(BACKEND, "backend"), repository(PORTAL, "portal")],
  branches: [],
  pullRequests: [],
  features: [],
  members: [],
  unlinks: [],
  suggestions: [],
  findings: [],
  unreadBranches: [],
  trackerCopies: [],
  settings: SETTINGS,
  ...changes,
});

const newKey = (branchName: string, repositoryId = BACKEND) => ({
  type: "new" as const,
  key: branchKey(repositoryId, branchName),
});
const existing = (featureId: string) => ({ type: "existing" as const, featureId });

const placementOf = (plan: GroupPlan, branchName: string) =>
  plan.placements.find((placement) => placement.branchName === branchName);

const suggestionTargets = (plan: GroupPlan, branchName: string) =>
  plan.suggestions
    .filter((planned) => planned.branchName === branchName)
    .map(({ target, kind }) => ({ target, kind }));

describe("group: a branch without strong evidence", () => {
  it("becomes its own feature as main, titled after its branch, kind by default", () => {
    const plan = group(input({ branches: [branch("wallet-limits")] }));

    expect(plan.newFeatures).toEqual([
      {
        key: branchKey(BACKEND, "wallet-limits"),
        main: { repositoryId: BACKEND, branchName: "wallet-limits" },
        title: "wallet-limits",
        kind: "feature",
        kindGuessed: false,
        originBase: "dev",
      },
    ]);
    expect(plan.placements).toEqual([]);
    expect(plan.merges).toEqual([]);
  });

  it("takes its title from its open PR first, then the newest", () => {
    const plan = group(
      input({
        branches: [branch("wallet-limits")],
        pullRequests: [
          pullRequest(1, "wallet-limits", { title: "Old closed", state: "closed", createdAt: T3 }),
          pullRequest(2, "wallet-limits", { title: "Older open", createdAt: T1 }),
          pullRequest(3, "wallet-limits", { title: "Newest open", createdAt: T2 }),
        ],
      }),
    );

    expect(plan.newFeatures[0]?.title).toBe("Newest open");
  });

  it("ignores a fork's PR with the same branch name", () => {
    const plan = group(
      input({
        branches: [branch("wallet-limits")],
        pullRequests: [
          pullRequest(1, "wallet-limits", {
            title: "From a fork",
            headRepositoryFullName: "someone/backend",
          }),
        ],
      }),
    );

    expect(plan.newFeatures[0]?.title).toBe("wallet-limits");
  });

  it("guesses the kind from PR labels, then the branch prefix", () => {
    const plan = group(
      input({
        branches: [branch("feature/labelled"), branch("hotfix/prefixed")],
        pullRequests: [pullRequest(1, "feature/labelled", { labels: ["bug"] })],
      }),
    );

    expect(plan.newFeatures.map(({ title, kind }) => [title, kind])).toEqual([
      ["Pull request 1", "bug"],
      ["hotfix/prefixed", "hotfix"],
    ]);
  });

  it("looks a label up without reading the object prototype", () => {
    const labelMap = JSON.parse('{"__proto__": "hotfix", "bug": "bug"}') as Record<
      string,
      "hotfix" | "bug"
    >;
    const plan = group(
      input({
        branches: [branch("a-proto"), branch("b-constructor")],
        pullRequests: [
          pullRequest(1, "a-proto", { labels: ["__proto__"] }),
          pullRequest(2, "b-constructor", { labels: ["constructor", "toString"] }),
        ],
        settings: { ...SETTINGS, kindLabelMap: labelMap },
      }),
    );

    expect(plan.newFeatures.map(({ kind }) => kind)).toEqual(["hotfix", "feature"]);
  });

  it("uses the repo's branch for the last environment as production for the base heuristic", () => {
    const plan = group(
      input({
        repositories: [repository(BACKEND, "backend", "main")],
        branches: [
          branch("quick-one", { forkedFrom: "main", commits: [commit("q1")] }),
          branch("quick-two", { forkedFrom: "master", commits: [commit("q2")] }),
        ],
        pullRequests: [
          pullRequest(1, "quick-one", { baseRef: "main" }),
          pullRequest(2, "quick-two", { baseRef: "master" }),
        ],
      }),
    );

    expect(plan.newFeatures.map(({ kind, kindGuessed }) => [kind, kindGuessed])).toEqual([
      ["hotfix", true],
      ["feature", false],
    ]);
  });

  it("gets suggestions for medium and weak findings, never a link", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("b", { firstSeenAt: T1 })],
        findings: [
          finding("b", onBranch("a"), "env-suffix-name", "medium", { forEnvironment: "dev" }),
          finding("b", onBranch("a"), "same-author-files", "weak"),
        ],
      }),
    );

    expect(plan.newFeatures.map(({ title }) => title)).toEqual(["a", "b"]);
    expect(plan.placements).toEqual([]);
    expect(plan.suggestions).toEqual([
      {
        repositoryId: BACKEND,
        branchName: "b",
        target: onBranch("a"),
        kind: "env-suffix-name",
        confidence: "medium",
        role: "env-copy",
        forEnvironment: "dev",
        sourceBranch: "a",
        parentBranch: null,
        detail: "env-suffix-name from b",
      },
      {
        repositoryId: BACKEND,
        branchName: "b",
        target: onBranch("a"),
        kind: "same-author-files",
        confidence: "weak",
        role: "main",
        forEnvironment: null,
        sourceBranch: null,
        parentBranch: null,
        detail: "same-author-files from b",
      },
    ]);
  });

  it("suggests a pair from a symmetric rule once, from the newer branch to the older", () => {
    const plan = group(
      input({
        branches: [branch("a", { firstSeenAt: T1 }), branch("b")],
        findings: [
          finding("a", onBranch("b"), "same-pr-title", "medium"),
          finding("b", onBranch("a"), "same-pr-title", "medium"),
        ],
      }),
    );

    expect(plan.suggestions.map(({ branchName, target }) => [branchName, target])).toEqual([
      ["a", onBranch("b")],
    ]);
  });
});

describe("group: strong evidence", () => {
  it("places a copy in the target's feature as env-copy, with its evidence", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("a--uat", { firstSeenAt: T1 })],
        features: [feature("F-0001")],
        members: [member("F-0001", "a")],
        findings: [
          finding("a--uat", onBranch("a"), "cherry-pick-trailer", "strong", {
            forEnvironment: "uat",
            detail: "commit abc is cherry-pick -x of def on a",
          }),
        ],
      }),
    );

    expect(plan.newFeatures).toEqual([]);
    expect(plan.placements).toEqual([
      {
        repositoryId: BACKEND,
        branchName: "a--uat",
        feature: existing("F-0001"),
        role: "env-copy",
        forEnvironment: "uat",
        sourceBranch: "a",
        parentBranch: null,
        evidence: {
          kind: "cherry-pick-trailer",
          confidence: "strong",
          detail: "commit abc is cherry-pick -x of def on a",
        },
        mergedFrom: null,
      },
    ]);
  });

  it("places a patch-id copy found against a feature into that feature", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("a-copy", { firstSeenAt: T1 })],
        features: [feature("F-0001")],
        members: [member("F-0001", "a")],
        findings: [
          {
            ...finding("a-copy", onFeature("F-0001"), "patch-id-overlap", "strong"),
            sourceBranch: "a",
          },
        ],
      }),
    );

    expect(placementOf(plan, "a-copy")).toMatchObject({
      feature: existing("F-0001"),
      role: "env-copy",
      sourceBranch: "a",
    });
  });

  it("places a PR into another feature branch as a stack child with its parent", () => {
    const plan = group(
      input({
        branches: [branch("parent"), branch("child", { firstSeenAt: T1 })],
        features: [feature("F-0001")],
        members: [member("F-0001", "parent")],
        findings: [finding("child", onBranch("parent"), "pr-base", "strong")],
      }),
    );

    expect(placementOf(plan, "child")).toMatchObject({
      feature: existing("F-0001"),
      role: "stack",
      parentBranch: "parent",
      sourceBranch: null,
      forEnvironment: null,
    });
  });

  it("creates the target's feature first when the target is in none, then places the source", () => {
    const plan = group(
      input({
        branches: [branch("parent"), branch("child", { firstSeenAt: T1 })],
        findings: [finding("child", onBranch("parent"), "pr-base", "strong")],
      }),
    );

    expect(plan.newFeatures.map(({ key, title }) => [key, title])).toEqual([
      [branchKey(BACKEND, "parent"), "parent"],
    ]);
    expect(placementOf(plan, "child")).toMatchObject({
      feature: newKey("parent"),
      role: "stack",
      parentBranch: "parent",
    });
  });

  it("follows a chain of unplaced branches to one new feature", () => {
    const plan = group(
      input({
        branches: [
          branch("a"),
          branch("b", { firstSeenAt: T1 }),
          branch("b--dev", { firstSeenAt: T2 }),
        ],
        findings: [
          finding("b", onBranch("a"), "pr-base", "strong"),
          finding("b--dev", onBranch("b"), "cherry-pick-trailer", "strong", {
            forEnvironment: "dev",
          }),
        ],
      }),
    );

    expect(plan.newFeatures.map(({ title }) => title)).toEqual(["a"]);
    expect(
      plan.placements.map(({ branchName, feature: ref, role }) => [branchName, ref, role]),
    ).toEqual([
      ["b", newKey("a"), "stack"],
      ["b--dev", newKey("a"), "env-copy"],
    ]);
  });

  it("links a cross-repo pair that link each other into one feature, both as main", () => {
    const plan = group(
      input({
        branches: [
          branch("wallet", { firstSeenAt: T0 }),
          branch("wallet-ui", { repositoryId: PORTAL, firstSeenAt: T1 }),
        ],
        findings: [
          finding("wallet", onBranch("wallet-ui", PORTAL), "cross-repo-pr-link", "strong"),
          finding("wallet-ui", onBranch("wallet"), "cross-repo-pr-link", "strong", {
            repositoryId: PORTAL,
          }),
        ],
      }),
    );

    expect(plan.newFeatures.map(({ main }) => main)).toEqual([
      { repositoryId: BACKEND, branchName: "wallet" },
    ]);
    expect(plan.placements).toEqual([
      expect.objectContaining({
        repositoryId: PORTAL,
        branchName: "wallet-ui",
        feature: newKey("wallet"),
        role: "main",
      }),
    ]);
    expect(plan.suggestions).toEqual([]);
  });

  it("places a branch once when several strong findings point into one feature, PR base first", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("a-dev"), branch("child", { firstSeenAt: T1 })],
        features: [feature("F-0001")],
        members: [member("F-0001", "a"), member("F-0001", "a-dev", { role: "env-copy" })],
        findings: [
          finding("child", onBranch("a-dev"), "cherry-pick-trailer", "strong"),
          finding("child", onBranch("a"), "pr-base", "strong"),
          finding("child", onFeature("F-0001"), "patch-id-overlap", "strong"),
        ],
      }),
    );

    expect(plan.placements).toEqual([
      expect.objectContaining({
        branchName: "child",
        feature: existing("F-0001"),
        role: "stack",
        parentBranch: "a",
        evidence: expect.objectContaining({ kind: "pr-base" }) as unknown,
      }),
    ]);
    expect(plan.suggestions).toEqual([]);
  });

  it("lets a PR base beat copy evidence into another feature, which becomes a suggestion", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("b"), branch("child", { firstSeenAt: T1 })],
        features: [feature("F-0001"), feature("F-0002")],
        members: [member("F-0001", "a"), member("F-0002", "b")],
        findings: [
          finding("child", onBranch("a"), "cherry-pick-trailer", "strong"),
          finding("child", onBranch("b"), "pr-base", "strong"),
        ],
      }),
    );

    expect(placementOf(plan, "child")).toMatchObject({
      feature: existing("F-0002"),
      role: "stack",
      parentBranch: "b",
    });
    expect(plan.suggestions).toEqual([
      expect.objectContaining({
        branchName: "child",
        target: onBranch("a"),
        kind: "cherry-pick-trailer",
        confidence: "strong",
        role: "env-copy",
      }),
    ]);
  });

  it("leaves an unplaced branch on its own when copy evidence points at two features", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("b"), branch("copy", { firstSeenAt: T1 })],
        features: [feature("F-0001"), feature("F-0002")],
        members: [member("F-0001", "a"), member("F-0002", "b")],
        findings: [
          finding("copy", onBranch("a"), "cherry-pick-trailer", "strong"),
          finding("copy", onBranch("b"), "patch-id-overlap", "strong"),
        ],
      }),
    );

    expect(plan.newFeatures.map(({ title }) => title)).toEqual(["copy"]);
    expect(plan.placements).toEqual([]);
    expect(suggestionTargets(plan, "copy")).toEqual([
      { target: onBranch("a"), kind: "cherry-pick-trailer" },
      { target: onBranch("b"), kind: "patch-id-overlap" },
    ]);
  });

  it("keeps a placed branch where it is when two PR bases point at two other features", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("b"), branch("child", { firstSeenAt: T1 })],
        features: [feature("F-0001"), feature("F-0002"), feature("F-0003")],
        members: [
          member("F-0001", "a"),
          member("F-0002", "b"),
          member("F-0003", "child", { role: "env-copy" }),
        ],
        findings: [
          finding("child", onBranch("a"), "pr-base", "strong"),
          finding("child", onBranch("b"), "pr-base", "strong"),
        ],
      }),
    );

    expect(plan.placements).toEqual([]);
    expect(plan.merges).toEqual([]);
    expect(suggestionTargets(plan, "child")).toEqual([
      { target: onBranch("a"), kind: "pr-base" },
      { target: onBranch("b"), kind: "pr-base" },
    ]);
  });

  it("suggests rather than links into an archived feature", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("copy", { firstSeenAt: T1 })],
        features: [feature("F-0001", { state: "archived" })],
        members: [member("F-0001", "a")],
        findings: [finding("copy", onBranch("a"), "cherry-pick-trailer", "strong")],
      }),
    );

    expect(plan.newFeatures.map(({ title }) => title)).toEqual(["copy"]);
    expect(plan.placements).toEqual([]);
    expect(suggestionTargets(plan, "copy")).toEqual([
      { target: onBranch("a"), kind: "cherry-pick-trailer" },
    ]);
  });

  it("never reaches an archived feature through a chain of unplaced branches", () => {
    const plan = group(
      input({
        branches: [
          branch("a"),
          branch("mid", { firstSeenAt: T1 }),
          branch("tip", { firstSeenAt: T2 }),
        ],
        features: [feature("F-0001", { state: "archived" })],
        members: [member("F-0001", "a")],
        findings: [
          finding("mid", onBranch("a"), "pr-base", "strong"),
          finding("tip", onBranch("mid"), "cherry-pick-trailer", "strong"),
        ],
      }),
    );

    expect(plan.newFeatures.map(({ title }) => title)).toEqual(["mid"]);
    expect(plan.placements.map(({ branchName, feature: ref }) => [branchName, ref])).toEqual([
      ["tip", newKey("mid")],
    ]);
    expect(suggestionTargets(plan, "mid")).toEqual([{ target: onBranch("a"), kind: "pr-base" }]);
  });

  it("reaches an archived feature through an automatic member of it only by suggestion", () => {
    const plan = group(
      input({
        branches: [
          branch("a"),
          branch("mid", { firstSeenAt: T1 }),
          branch("tip", { firstSeenAt: T2 }),
        ],
        features: [feature("F-0001", { state: "archived" })],
        members: [member("F-0001", "a"), member("F-0001", "mid", { role: "env-copy" })],
        findings: [
          finding("mid", onBranch("a"), "cherry-pick-trailer", "strong"),
          finding("tip", onBranch("mid"), "cherry-pick-trailer", "strong"),
        ],
      }),
    );

    expect(plan.newFeatures.map(({ title }) => title)).toEqual(["tip"]);
    expect(plan.placements.filter(({ branchName }) => branchName === "tip")).toEqual([]);
    expect(suggestionTargets(plan, "tip")).toEqual([
      { target: onBranch("mid"), kind: "cherry-pick-trailer" },
    ]);
  });
});

describe("group: manual decisions always win", () => {
  it("never moves a manual member, and raises no suggestion for it", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("mine", { firstSeenAt: T0 })],
        features: [feature("F-0001"), feature("F-0002")],
        members: [member("F-0001", "a"), member("F-0002", "mine", { source: "manual" })],
        findings: [
          finding("mine", onBranch("a"), "pr-base", "strong"),
          finding("mine", onBranch("a"), "same-pr-title", "medium"),
        ],
      }),
    );

    expect(plan.placements).toEqual([]);
    expect(plan.merges).toEqual([]);
    expect(plan.suggestions).toEqual([]);
  });

  it("never places a branch into a feature it was unlinked from, nor suggests it", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("copy", { firstSeenAt: T1 })],
        features: [feature("F-0001")],
        members: [member("F-0001", "a")],
        unlinks: [
          { repositoryId: BACKEND, branchName: "copy", featureId: "F-0001", createdAt: T3 },
        ],
        findings: [
          finding("copy", onBranch("a"), "cherry-pick-trailer", "strong"),
          finding("copy", onBranch("a"), "same-pr-title", "medium"),
        ],
      }),
    );

    expect(plan.placements).toEqual([]);
    expect(plan.newFeatures).toEqual([]);
    expect(plan.suggestions).toEqual([]);
  });

  it("never places a branch into an unlinked feature through a chain of unplaced branches", () => {
    const plan = group(
      input({
        branches: [
          branch("a"),
          branch("mid", { firstSeenAt: T1 }),
          branch("tip", { firstSeenAt: T2 }),
        ],
        features: [feature("F-0001")],
        members: [member("F-0001", "a")],
        unlinks: [{ repositoryId: BACKEND, branchName: "tip", featureId: "F-0001", createdAt: T3 }],
        findings: [
          finding("mid", onBranch("a"), "pr-base", "strong"),
          finding("tip", onBranch("mid"), "pr-base", "strong"),
        ],
      }),
    );

    expect(placementOf(plan, "mid")).toMatchObject({ feature: existing("F-0001") });
    expect(placementOf(plan, "tip")).toBeUndefined();
    expect(plan.newFeatures).toEqual([]);
  });

  it("never re-opens a dismissed or accepted suggestion, in either direction of a symmetric pair", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("b", { firstSeenAt: T1 }), branch("c", { firstSeenAt: T1 })],
        suggestions: [
          suggestion(1, "b", onBranch("a"), "env-suffix-name", "dismissed"),
          suggestion(2, "a", onBranch("c"), "same-pr-title", "dismissed"),
        ],
        findings: [
          finding("b", onBranch("a"), "env-suffix-name", "medium"),
          finding("c", onBranch("a"), "same-pr-title", "medium"),
          finding("a", onBranch("c"), "same-pr-title", "medium"),
        ],
      }),
    );

    expect(plan.suggestions).toEqual([]);
    expect(plan.withdrawals).toEqual([]);
  });
});

describe("group: merging features (decision 2)", () => {
  const merging = (changes: Partial<GroupInput> = {}) =>
    input({
      branches: [branch("a"), branch("b", { firstSeenAt: T1 })],
      features: [feature("F-0001"), feature("F-0002")],
      members: [member("F-0001", "a"), member("F-0002", "b")],
      findings: [finding("b", onBranch("a"), "pr-base", "strong")],
      ...changes,
    });

  it("merges a branch's own automatic feature into the one its strong evidence names, older id kept", () => {
    const plan = group(merging());

    expect(plan.merges).toEqual([
      {
        survivorId: "F-0001",
        mergedId: "F-0002",
        branch: { repositoryId: BACKEND, branchName: "b" },
      },
    ]);
    expect(placementOf(plan, "b")).toMatchObject({
      feature: existing("F-0001"),
      role: "stack",
      parentBranch: "a",
      mergedFrom: "F-0002",
    });
    expect(plan.suggestions).toEqual([]);
  });

  it("keeps the older id when the evidence points at the newer feature", () => {
    const plan = group(
      merging({
        members: [member("F-0002", "a"), member("F-0001", "b")],
      }),
    );

    expect(plan.merges).toEqual([
      {
        survivorId: "F-0001",
        mergedId: "F-0002",
        branch: { repositoryId: BACKEND, branchName: "b" },
      },
    ]);
    expect(placementOf(plan, "b")).toMatchObject({ feature: existing("F-0002"), role: "stack" });
  });

  it("merges when only the older feature has a manual title", () => {
    const plan = group(
      merging({ features: [feature("F-0001", { titleManual: true }), feature("F-0002")] }),
    );

    expect(plan.merges).toHaveLength(1);
  });

  it.each([
    ["the newer has a manual title", [feature("F-0001"), feature("F-0002", { titleManual: true })]],
    ["the newer has a manual kind", [feature("F-0001"), feature("F-0002", { kindManual: true })]],
    ["the newer has notes", [feature("F-0001"), feature("F-0002", { notes: "keep apart" })]],
    [
      "the newer targets only some environments",
      [feature("F-0001"), feature("F-0002", { targetEnvironments: ["dev"] })],
    ],
    [
      "the newer targets no environment",
      [feature("F-0001"), feature("F-0002", { targetEnvironments: [] })],
    ],
    ["the survivor is archived", [feature("F-0001", { state: "archived" }), feature("F-0002")]],
    [
      "the newer has a hold",
      [
        feature("F-0001"),
        feature("F-0002", { holds: [{ environment: "uat", note: "wait", createdAt: T0 }] }),
      ],
    ],
  ])("suggests instead when %s", (_, features) => {
    const plan = group(merging({ features }));

    expect(plan.merges).toEqual([]);
    expect(plan.placements).toEqual([]);
    expect(plan.newFeatures).toEqual([]);
    expect(suggestionTargets(plan, "b")).toEqual([{ target: onBranch("a"), kind: "pr-base" }]);
  });

  it("suggests instead when both features have a manual member", () => {
    const plan = group(
      merging({
        branches: [branch("a"), branch("b", { firstSeenAt: T1 }), branch("x"), branch("y")],
        members: [
          member("F-0001", "a"),
          member("F-0001", "x", { source: "manual", role: "env-copy" }),
          member("F-0002", "b"),
          member("F-0002", "y", { source: "manual", role: "env-copy" }),
        ],
      }),
    );

    expect(plan.merges).toEqual([]);
    expect(suggestionTargets(plan, "b")).toEqual([{ target: onBranch("a"), kind: "pr-base" }]);
  });

  it("counts a repo it doesn't cover for the manual members, without touching them", () => {
    const plan = group(
      merging({
        repositories: [repository(BACKEND, "backend")],
        branches: [branch("a"), branch("b", { firstSeenAt: T1 }), branch("x")],
        members: [
          member("F-0001", "a"),
          member("F-0001", "x", { source: "manual", role: "env-copy" }),
          member("F-0002", "b"),
          member("F-0002", "p", { source: "manual", repositoryId: PORTAL }),
        ],
      }),
    );

    expect(plan.merges).toEqual([]);
    expect(plan.placements).toEqual([]);
    expect(suggestionTargets(plan, "b")).toEqual([{ target: onBranch("a"), kind: "pr-base" }]);
  });

  it.each([
    [
      "a manual member of the newer feature is unlinked from the older",
      member("F-0002", "m", { source: "manual", role: "env-copy" }),
      "F-0001",
    ],
    [
      "an automatic member of the older feature is unlinked from the newer",
      member("F-0001", "m", { role: "env-copy" }),
      "F-0002",
    ],
  ])("suggests instead when %s", (_, unlinkedMember, unlinkedFrom) => {
    const plan = group(
      merging({
        branches: [branch("a"), branch("b", { firstSeenAt: T1 }), branch("m", { firstSeenAt: T1 })],
        members: [member("F-0001", "a"), member("F-0002", "b"), unlinkedMember],
        unlinks: [
          { repositoryId: BACKEND, branchName: "m", featureId: unlinkedFrom, createdAt: T3 },
        ],
      }),
    );

    expect(plan.merges).toEqual([]);
    expect(plan.placements).toEqual([]);
    expect(suggestionTargets(plan, "b")).toEqual([{ target: onBranch("a"), kind: "pr-base" }]);
  });

  it("keeps followers with a branch whose merge was refused", () => {
    const plan = group(
      merging({
        branches: [
          branch("a"),
          branch("b", { firstSeenAt: T1 }),
          branch("b--dev", { firstSeenAt: T2 }),
        ],
        features: [feature("F-0001"), feature("F-0002", { titleManual: true })],
        findings: [
          finding("b", onBranch("a"), "pr-base", "strong"),
          finding("b--dev", onBranch("b"), "cherry-pick-trailer", "strong"),
        ],
      }),
    );

    expect(plan.merges).toEqual([]);
    expect(placementOf(plan, "b--dev")).toMatchObject({
      feature: existing("F-0002"),
      role: "env-copy",
      sourceBranch: "b",
    });
  });

  it("puts an unplaced target into the follower's own feature instead of making a new one", () => {
    const plan = group(
      input({
        branches: [branch("parent", { firstSeenAt: T1 }), branch("child")],
        features: [feature("F-0004")],
        members: [member("F-0004", "child")],
        findings: [finding("child", onBranch("parent"), "pr-base", "strong")],
      }),
    );

    expect(plan.newFeatures).toEqual([]);
    expect(plan.merges).toEqual([]);
    expect(plan.placements).toEqual([
      expect.objectContaining({
        branchName: "child",
        feature: existing("F-0004"),
        role: "stack",
        parentBranch: "parent",
      }),
      expect.objectContaining({
        branchName: "parent",
        feature: existing("F-0004"),
        role: "main",
        evidence: null,
      }),
    ]);
  });

  it.each([
    [
      "the follower's feature is archived",
      { features: [feature("F-0004", { state: "archived" })] },
    ],
    [
      "another follower is unlinked from it",
      {
        unlinks: [
          { repositoryId: BACKEND, branchName: "other", featureId: "F-0004", createdAt: T3 },
        ],
      },
    ],
  ])("gives an unplaced target a new feature when %s", (_, changes) => {
    const plan = group(
      input({
        branches: [
          branch("parent", { firstSeenAt: T1 }),
          branch("child"),
          branch("other", { firstSeenAt: T2 }),
        ],
        features: [feature("F-0004")],
        members: [member("F-0004", "child")],
        findings: [
          finding("child", onBranch("parent"), "pr-base", "strong"),
          finding("other", onBranch("parent"), "pr-base", "strong"),
        ],
        ...changes,
      }),
    );

    expect(plan.newFeatures.map(({ title }) => title)).toEqual(["parent"]);
    expect(plan.merges).toEqual([]);
    expect(plan.placements.map(({ branchName, feature: ref }) => [branchName, ref])).toEqual([
      ["other", newKey("parent")],
    ]);
    expect(suggestionTargets(plan, "child")).toEqual([
      { target: onBranch("parent"), kind: "pr-base" },
    ]);
  });

  it("leaves an unplaced target unlinked from the follower's feature unassigned, with its followers", () => {
    const plan = group(
      input({
        branches: [
          branch("parent", { firstSeenAt: T1 }),
          branch("child"),
          branch("other", { firstSeenAt: T2 }),
        ],
        features: [feature("F-0004")],
        members: [member("F-0004", "child")],
        unlinks: [
          { repositoryId: BACKEND, branchName: "parent", featureId: "F-0004", createdAt: T3 },
        ],
        findings: [
          finding("child", onBranch("parent"), "pr-base", "strong"),
          finding("other", onBranch("parent"), "pr-base", "strong"),
        ],
      }),
    );

    expect(plan.newFeatures).toEqual([]);
    expect(plan.merges).toEqual([]);
    expect(plan.placements).toEqual([]);
    expect(plan.removals).toEqual([]);
    expect(plan.suggestions).toEqual([]);
  });
});

describe("group: a branch unlinked by hand (spec 012 decision 1)", () => {
  const unlinkedFrom = (featureId: string, branchName = "b", createdAt = T3) => ({
    repositoryId: BACKEND,
    branchName,
    featureId,
    createdAt,
  });

  it("stays unassigned without other evidence: no new feature", () => {
    const plan = group(
      input({
        branches: [branch("b")],
        features: [feature("F-0010")],
        unlinks: [unlinkedFrom("F-0010")],
      }),
    );

    expect(plan).toEqual({
      removals: [],
      reusedManualMembers: [],
      newFeatures: [],
      merges: [],
      placements: [],
      refreshes: [],
      suggestions: [],
      withdrawals: [],
    });
  });

  it("keeps its open suggestions, and a second run changes nothing", () => {
    const first = input({
      branches: [branch("g"), branch("b", { firstSeenAt: T1 })],
      features: [feature("F-0002", { title: "g" }), feature("F-0010")],
      members: [member("F-0002", "g")],
      unlinks: [unlinkedFrom("F-0010")],
      findings: [finding("b", onBranch("g"), "env-suffix-name", "medium")],
    });
    const planned = group(first);

    expect(planned.newFeatures).toEqual([]);
    expect(planned.placements).toEqual([]);
    expect(suggestionTargets(planned, "b")).toEqual([
      { target: onBranch("g"), kind: "env-suffix-name" },
    ]);

    const again = group({
      ...first,
      suggestions: [suggestion(1, "b", onBranch("g"), "env-suffix-name")],
    });

    expect(again.newFeatures).toEqual([]);
    expect(again.placements).toEqual([]);
    expect(again.merges).toEqual([]);
    expect(again.refreshes).toEqual([]);
    expect(again.withdrawals).toEqual([]);
    expect(suggestionTargets(again, "b")).toEqual([
      { target: onBranch("g"), kind: "env-suffix-name" },
    ]);
  });

  it("still joins a feature it was not unlinked from on strong evidence", () => {
    const plan = group(
      input({
        branches: [branch("g"), branch("b", { firstSeenAt: T1 })],
        features: [feature("F-0002"), feature("F-0010")],
        members: [member("F-0002", "g")],
        unlinks: [unlinkedFrom("F-0010")],
        findings: [finding("b", onBranch("g"), "cherry-pick-trailer", "strong")],
      }),
    );

    expect(plan.newFeatures).toEqual([]);
    expect(placementOf(plan, "b")).toMatchObject({
      feature: existing("F-0002"),
      role: "env-copy",
      sourceBranch: "g",
    });
  });

  // Scenario 3: the follower stays unassigned too, rather than pulling the branch into a new feature.
  it("keeps a branch whose only strong link points at it unassigned too", () => {
    const plan = group(
      input({
        branches: [branch("b"), branch("c", { firstSeenAt: T1 })],
        features: [feature("F-0010")],
        unlinks: [unlinkedFrom("F-0010")],
        findings: [finding("c", onBranch("b"), "pr-base", "strong")],
      }),
    );

    expect(plan.newFeatures).toEqual([]);
    expect(plan.placements).toEqual([]);
    expect(plan.suggestions).toEqual([]);
  });

  it("lets that follower join once the user places the branch", () => {
    const plan = group(
      input({
        branches: [branch("b"), branch("c", { firstSeenAt: T1 })],
        features: [feature("F-0002"), feature("F-0010")],
        members: [member("F-0002", "b", { source: "manual" })],
        unlinks: [unlinkedFrom("F-0010")],
        findings: [finding("c", onBranch("b"), "pr-base", "strong")],
      }),
    );

    expect(plan.newFeatures).toEqual([]);
    expect(placementOf(plan, "c")).toMatchObject({
      feature: existing("F-0002"),
      role: "stack",
      parentBranch: "b",
    });
  });

  it("stays put in a loop of links, so the loop makes no new feature", () => {
    const plan = group(
      input({
        branches: [branch("c"), branch("b", { firstSeenAt: T1 })],
        features: [feature("F-0010")],
        unlinks: [unlinkedFrom("F-0010")],
        findings: [
          finding("b", onBranch("c"), "pr-base", "strong"),
          finding("c", onBranch("b"), "pr-base", "strong"),
        ],
      }),
    );

    expect(plan.newFeatures).toEqual([]);
    expect(plan.placements).toEqual([]);
  });

  const followedByMain = (unlinkedFromId: string) =>
    input({
      branches: [branch("c"), branch("b", { firstSeenAt: T1 })],
      features: [feature("F-0003"), feature("F-0010")],
      members: [member("F-0003", "c")],
      unlinks: [unlinkedFrom(unlinkedFromId)],
      findings: [finding("c", onBranch("b"), "pr-base", "strong")],
    });

  it("is adopted, as before, into the feature of an automatic main that follows it", () => {
    const plan = group(followedByMain("F-0010"));

    expect(plan.newFeatures).toEqual([]);
    expect(placementOf(plan, "b")).toMatchObject({
      feature: existing("F-0003"),
      role: "main",
      evidence: null,
    });
  });

  it("is not adopted into a feature it was unlinked from, and stays unassigned", () => {
    const plan = group(followedByMain("F-0003"));

    expect(plan.newFeatures).toEqual([]);
    expect(plan.placements).toEqual([]);
    expect(plan.suggestions).toEqual([]);
  });

  it("ignores an unlink of an earlier branch of the same name", () => {
    const plan = group(
      input({
        branches: [branch("b", { firstSeenAt: T2 })],
        features: [feature("F-0010")],
        unlinks: [unlinkedFrom("F-0010", "b", T1)],
      }),
    );

    expect(plan.newFeatures.map(({ key }) => key)).toEqual([branchKey(BACKEND, "b")]);
  });

  it("leaves the root of a loop inside one feature as it was, whatever its unlinks elsewhere", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("b", { firstSeenAt: T1 })],
        features: [feature("F-0001"), feature("F-0009")],
        members: [
          member("F-0001", "a"),
          member("F-0001", "b", { role: "stack", parentBranch: "a" }),
        ],
        unlinks: [unlinkedFrom("F-0009")],
        findings: [
          finding("a", onBranch("b"), "pr-base", "strong"),
          finding("b", onBranch("a"), "pr-base", "strong"),
        ],
      }),
    );

    expect(plan.placements).toEqual([]);
    expect(plan.newFeatures).toEqual([]);
  });
});

// Spec 013: a branch unlinked from F and already an automatic member of G keeps G.
describe("group: an automatic member unlinked from another feature", () => {
  const EMPTY_PLAN: GroupPlan = {
    removals: [],
    reusedManualMembers: [],
    newFeatures: [],
    merges: [],
    placements: [],
    refreshes: [],
    suggestions: [],
    withdrawals: [],
  };
  const unlinkFromF = {
    repositoryId: BACKEND,
    branchName: "b",
    featureId: "F-0010",
    createdAt: T3,
  };

  it("stays the main of its own feature, and a second run changes nothing", () => {
    const first = input({
      branches: [branch("b")],
      features: [feature("F-0010"), feature("F-0035", { title: "b" })],
      members: [member("F-0035", "b")],
      unlinks: [unlinkFromF],
    });

    expect(group(first)).toEqual(EMPTY_PLAN);
    expect(group(first)).toEqual(EMPTY_PLAN);
  });

  it("keeps a follower with it", () => {
    const plan = group(
      input({
        branches: [branch("b"), branch("c", { firstSeenAt: T1 })],
        features: [feature("F-0010"), feature("F-0035", { title: "b" })],
        members: [
          member("F-0035", "b"),
          member("F-0035", "c", { role: "stack", parentBranch: "b" }),
        ],
        unlinks: [unlinkFromF],
        findings: [finding("c", onBranch("b"), "pr-base", "strong")],
      }),
    );

    expect(plan).toEqual(EMPTY_PLAN);
  });

  it("still moves on strong evidence into a feature it was not unlinked from", () => {
    const plan = group(
      input({
        branches: [branch("h"), branch("b", { firstSeenAt: T1 })],
        features: [feature("F-0002"), feature("F-0010"), feature("F-0035", { title: "b" })],
        members: [member("F-0002", "h"), member("F-0035", "b")],
        unlinks: [unlinkFromF],
        findings: [finding("b", onBranch("h"), "cherry-pick-trailer", "strong")],
      }),
    );

    expect(plan.removals).toEqual([]);
    expect(plan.newFeatures).toEqual([]);
    expect(placementOf(plan, "b")).toMatchObject({
      feature: existing("F-0002"),
      role: "env-copy",
      sourceBranch: "h",
      mergedFrom: "F-0035",
    });
  });
});

describe("group: existing members", () => {
  it("keeps an automatic member whose evidence disappeared, changing nothing", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("copy", { firstSeenAt: T1 })],
        features: [feature("F-0001", { title: "a" })],
        members: [
          member("F-0001", "a"),
          member("F-0001", "copy", { role: "env-copy", sourceBranch: "a" }),
        ],
      }),
    );

    expect(plan).toEqual({
      removals: [],
      reusedManualMembers: [],
      newFeatures: [],
      merges: [],
      placements: [],
      refreshes: [],
      suggestions: [],
      withdrawals: [],
    });
  });

  it("moves an automatic copy whose strong evidence now points at another feature", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("b"), branch("copy", { firstSeenAt: T1 })],
        features: [feature("F-0001"), feature("F-0002")],
        members: [
          member("F-0001", "a"),
          member("F-0002", "b"),
          member("F-0001", "copy", { role: "env-copy", sourceBranch: "a" }),
        ],
        findings: [finding("copy", onBranch("b"), "cherry-pick-trailer", "strong")],
      }),
    );

    expect(plan.merges).toEqual([]);
    expect(plan.placements).toEqual([
      expect.objectContaining({
        branchName: "copy",
        feature: existing("F-0002"),
        sourceBranch: "b",
        mergedFrom: null,
      }),
    ]);
  });

  it("leaves a placed member alone when its strong evidence agrees with where it is", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("copy", { firstSeenAt: T1 })],
        features: [feature("F-0001")],
        members: [
          member("F-0001", "a"),
          member("F-0001", "copy", { role: "env-copy", sourceBranch: "a", forEnvironment: "uat" }),
        ],
        findings: [
          finding("copy", onFeature("F-0001"), "patch-id-overlap", "strong", {
            forEnvironment: "uat",
          }),
        ].map((found) => ({ ...found, sourceBranch: "a" })),
      }),
    );

    expect(plan.placements).toEqual([]);
  });

  it("stays a member after its branch is deleted, and a deleted branch is never newly placed", () => {
    const plan = group(
      input({
        branches: [
          branch("a", { deletedAt: T2 }),
          branch("gone", { deletedAt: T2 }),
          branch("copy-of-gone", { firstSeenAt: T1 }),
        ],
        features: [feature("F-0001")],
        members: [member("F-0001", "a")],
        findings: [finding("copy-of-gone", onBranch("gone"), "cherry-pick-trailer", "strong")],
      }),
    );

    expect(plan.removals).toEqual([]);
    expect(plan.newFeatures.map(({ title }) => title)).toEqual(["copy-of-gone"]);
    expect(plan.placements).toEqual([]);
    // Accepting would place it nowhere: a deleted branch in no feature has none to join.
    expect(suggestionTargets(plan, "copy-of-gone")).toEqual([]);
  });

  it("keeps an env-copy's role when a finding that says nothing about roles agrees", () => {
    const plan = group(
      input({
        branches: [
          branch("a"),
          branch("copy", { firstSeenAt: T1 }),
          branch("p", { repositoryId: PORTAL }),
        ],
        features: [feature("F-0001")],
        members: [
          member("F-0001", "a"),
          member("F-0001", "copy", { role: "env-copy", sourceBranch: "a" }),
          member("F-0001", "p", { repositoryId: PORTAL }),
        ],
        findings: [finding("copy", onBranch("p", PORTAL), "cross-repo-pr-link", "strong")],
      }),
    );

    expect(plan.placements).toEqual([]);
  });
});

describe("group: reused branch names", () => {
  it("reads a member linked before its branch was first seen as an earlier branch", () => {
    expect(
      isReusedName(member("F-0001", "a", { linkedAt: T0 }), branch("a", { firstSeenAt: T1 })),
    ).toBe(true);
    expect(
      isReusedName(member("F-0001", "a", { linkedAt: T1 }), branch("a", { firstSeenAt: T1 })),
    ).toBe(false);
  });

  it("never reads an unreadable time as reused", () => {
    expect(
      isReusedName(member("F-0001", "a", { linkedAt: T0 }), branch("a", { firstSeenAt: "never" })),
    ).toBe(false);
    expect(
      isReusedName(member("F-0001", "a", { linkedAt: "never" }), branch("a", { firstSeenAt: T1 })),
    ).toBe(false);
  });

  it("takes an automatic member out and gives the new branch its own feature", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("reused", { firstSeenAt: T2 })],
        features: [feature("F-0001")],
        members: [
          member("F-0001", "a"),
          member("F-0001", "reused", { role: "env-copy", linkedAt: T1 }),
        ],
      }),
    );

    expect(plan.removals).toEqual([{ repositoryId: BACKEND, branchName: "reused" }]);
    expect(plan.newFeatures.map(({ title }) => title)).toEqual(["reused"]);
  });

  it("keeps a manual member and reports it", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("reused", { firstSeenAt: T2 })],
        features: [feature("F-0001")],
        members: [
          member("F-0001", "a"),
          member("F-0001", "reused", { role: "env-copy", linkedAt: T1, source: "manual" }),
        ],
      }),
    );

    expect(plan.removals).toEqual([]);
    expect(plan.newFeatures).toEqual([]);
    expect(plan.reusedManualMembers).toEqual([
      { repositoryId: BACKEND, branchName: "reused", featureId: "F-0001" },
    ]);
  });
});

describe("group: open suggestions", () => {
  it("withdraws one nothing supports, and keeps one that is still found", () => {
    const plan = group(
      input({
        branches: [
          branch("a"),
          branch("b", { firstSeenAt: T1 }),
          branch("gone", { deletedAt: T2 }),
        ],
        features: [feature("F-0001"), feature("F-0002")],
        members: [member("F-0001", "a"), member("F-0002", "b")],
        suggestions: [
          suggestion(1, "b", onBranch("a"), "same-pr-title"),
          suggestion(2, "b", onBranch("a"), "pr-mention"),
          suggestion(3, "gone", onBranch("a"), "same-pr-title"),
          suggestion(4, "b", onBranch("a"), "env-suffix-name", "dismissed"),
        ],
        findings: [finding("b", onBranch("a"), "same-pr-title", "medium")],
      }),
    );

    expect(plan.withdrawals).toEqual([2, 3]);
    expect(suggestionTargets(plan, "b")).toEqual([
      { target: onBranch("a"), kind: "same-pr-title" },
    ]);
  });

  it("withdraws one the branch now fulfils by being in that feature", () => {
    const plan = group(
      input({
        branches: [branch("a"), branch("b", { firstSeenAt: T1 })],
        features: [feature("F-0001")],
        members: [member("F-0001", "a")],
        suggestions: [suggestion(7, "b", onBranch("a"), "same-pr-title")],
        findings: [
          finding("b", onBranch("a"), "pr-base", "strong"),
          finding("b", onBranch("a"), "same-pr-title", "medium"),
        ],
      }),
    );

    expect(placementOf(plan, "b")).toMatchObject({ feature: existing("F-0001") });
    expect(plan.suggestions).toEqual([]);
    expect(plan.withdrawals).toEqual([7]);
  });

  it("keeps the suggestions of a branch whose commits or authors could not be read", () => {
    const plan = group(
      input({
        branches: [
          branch("a"),
          branch("b", { firstSeenAt: T1, commits: null }),
          branch("c", { firstSeenAt: T1 }),
          branch("d", { firstSeenAt: T1 }),
        ],
        features: [feature("F-0001"), feature("F-0002"), feature("F-0003"), feature("F-0004")],
        members: [
          member("F-0001", "a"),
          member("F-0002", "b"),
          member("F-0003", "c"),
          member("F-0004", "d"),
        ],
        suggestions: [
          suggestion(4, "b", onBranch("a"), "forked-from-feature-branch"),
          suggestion(5, "c", onBranch("b"), "same-author-files"),
          suggestion(6, "d", onBranch("a"), "same-author-files"),
        ],
        unreadBranches: [{ repositoryId: BACKEND, branchName: "b" }],
      }),
    );

    expect(plan.withdrawals).toEqual([6]);
  });

  it("withdraws an unread branch's suggestion once its source is gone or manual, or its deleted target is in no feature", () => {
    const unreadNames = ["a", "b", "c", "d", "e", "gone-target", "kept-target"];
    const plan = group(
      input({
        branches: [
          branch("a"),
          branch("b", { firstSeenAt: T1 }),
          branch("c", { firstSeenAt: T1, deletedAt: T2 }),
          branch("d", { firstSeenAt: T1 }),
          branch("e", { firstSeenAt: T1 }),
          branch("gone-target", { deletedAt: T2 }),
          branch("kept-target", { deletedAt: T2 }),
        ],
        features: [feature("F-0001"), feature("F-0002")],
        members: [
          member("F-0001", "a"),
          member("F-0001", "kept-target", { role: "env-copy" }),
          member("F-0002", "d", { source: "manual" }),
        ],
        suggestions: [
          suggestion(1, "c", onBranch("a"), "same-author-files"),
          suggestion(2, "d", onBranch("a"), "same-author-files"),
          suggestion(3, "e", onBranch("gone-target"), "same-author-files"),
          suggestion(4, "e", onBranch("kept-target"), "same-author-files"),
          suggestion(5, "b", onBranch("a"), "same-author-files"),
        ],
        unreadBranches: unreadNames.map((branchName) => ({ repositoryId: BACKEND, branchName })),
      }),
    );

    expect(plan.withdrawals).toEqual([1, 2, 3]);
  });

  it("keeps a suggestion into a feature while the member it came from could not be read", () => {
    const fromMember = (id: number, branchName: string, sourceBranch: string | null) => ({
      ...suggestion(id, branchName, onFeature("F-0001"), "patch-id-overlap"),
      role: "env-copy" as const,
      sourceBranch,
    });
    const plan = group(
      input({
        branches: [
          branch("a"),
          branch("z"),
          branch("b", { firstSeenAt: T1 }),
          branch("c", { firstSeenAt: T1 }),
          branch("d", { firstSeenAt: T1 }),
        ],
        features: [feature("F-0001")],
        members: [member("F-0001", "a"), member("F-0001", "z", { role: "env-copy" })],
        suggestions: [fromMember(1, "b", "a"), fromMember(2, "c", "z"), fromMember(3, "d", null)],
        unreadBranches: [{ repositoryId: BACKEND, branchName: "a" }],
      }),
    );

    expect(plan.withdrawals).toEqual([2]);
  });

  it("leaves suggestions of a repo it doesn't cover alone", () => {
    const plan = group(
      input({
        repositories: [repository(BACKEND, "backend")],
        branches: [branch("a")],
        features: [feature("F-0001")],
        members: [member("F-0001", "a")],
        suggestions: [suggestion(1, "x", onBranch("a"), "cross-repo-branch-name", "open", PORTAL)],
      }),
    );

    expect(plan.withdrawals).toEqual([]);
  });
});

describe("group: a copy the tracker made", () => {
  // fix (F-0001) with its copy fix--dev; portal's ui (F-0002) by the same author, seen in between.
  const COPY = { repositoryId: BACKEND, branchName: "fix--dev" };
  const copyInput = (changes: Partial<GroupInput> = {}): GroupInput =>
    input({
      branches: [
        branch("fix"),
        branch("fix--dev", { firstSeenAt: T2 }),
        branch("ui", { repositoryId: PORTAL, firstSeenAt: T1 }),
      ],
      features: [feature("F-0001"), feature("F-0002")],
      members: [
        member("F-0001", "fix"),
        member("F-0001", "fix--dev", {
          role: "env-copy",
          forEnvironment: "dev",
          sourceBranch: "fix",
          linkedAt: T3,
        }),
        member("F-0002", "ui", { repositoryId: PORTAL }),
      ],
      findings: [
        finding("fix", onBranch("ui", PORTAL), "cross-repo-author-time", "weak"),
        finding("ui", onBranch("fix"), "cross-repo-author-time", "weak", { repositoryId: PORTAL }),
        finding("fix--dev", onBranch("ui", PORTAL), "cross-repo-author-time", "weak"),
        finding("ui", onBranch("fix--dev"), "cross-repo-author-time", "weak", {
          repositoryId: PORTAL,
        }),
        finding("fix--dev", onBranch("ui", PORTAL), "cross-repo-pr-title", "medium"),
        finding("ui", onBranch("fix--dev"), "cross-repo-pr-title", "medium", {
          repositoryId: PORTAL,
        }),
        finding("fix--dev", onBranch("ui", PORTAL), "cross-repo-branch-name", "medium"),
      ],
      ...changes,
    });

  const named = (plan: GroupPlan, branchName: string) =>
    plan.suggestions.filter(
      (planned) =>
        planned.branchName === branchName ||
        (planned.target.type === "branch" && planned.target.branchName === branchName),
    );

  it("neither asks nor is asked by the weak cross-repo rules, while its original still is", () => {
    const plan = group(
      copyInput({
        trackerCopies: [COPY],
        suggestions: [suggestion(1, "fix--dev", onBranch("ui", PORTAL), "cross-repo-author-time")],
      }),
    );

    expect(named(plan, "fix--dev")).toEqual([]);
    expect(suggestionTargets(plan, "ui")).toEqual([
      { target: onBranch("fix"), kind: "cross-repo-author-time" },
    ]);
    // An open one raised before the copy was known as the tracker's is withdrawn.
    expect(plan.withdrawals).toEqual([1]);
  });

  it("still reads the rules that link it to its original", () => {
    const plan = group(
      copyInput({
        trackerCopies: [COPY],
        members: [
          member("F-0001", "fix"),
          member("F-0001", "fix--dev", {
            role: "env-copy",
            sourceBranch: "fix",
            linkedAt: T3,
          }),
          member("F-0002", "ui", { repositoryId: PORTAL }),
        ],
        findings: [
          finding("fix--dev", onBranch("fix"), "cherry-pick-trailer", "strong", {
            forEnvironment: "dev",
          }),
          finding("fix--dev", onBranch("ui", PORTAL), "cross-repo-author-time", "weak"),
        ],
      }),
    );

    expect(placementOf(plan, "fix--dev")).toMatchObject({
      feature: existing("F-0001"),
      role: "env-copy",
      forEnvironment: "dev",
    });
    expect(placementOf(plan, "fix--dev")?.evidence?.kind).toBe("cherry-pick-trailer");
    expect(plan.suggestions).toEqual([]);
  });

  it("leaves a copy made by hand paired as before", () => {
    const plan = group(copyInput());

    expect(named(plan, "fix--dev").map(({ branchName, kind }) => [branchName, kind])).toEqual([
      ["fix--dev", "cross-repo-branch-name"],
      ["fix--dev", "cross-repo-pr-title"],
      ["fix--dev", "cross-repo-author-time"],
    ]);
  });

  it("counts a listed branch only while it is an env-copy member", () => {
    const plan = group(
      copyInput({
        trackerCopies: [COPY],
        members: [member("F-0001", "fix"), member("F-0002", "ui", { repositoryId: PORTAL })],
        findings: [finding("fix--dev", onBranch("ui", PORTAL), "cross-repo-author-time", "weak")],
      }),
    );

    expect(suggestionTargets(plan, "fix--dev")).toEqual([
      { target: onBranch("ui", PORTAL), kind: "cross-repo-author-time" },
    ]);
  });
});

describe("group: feature refresh", () => {
  it("retitles an automatic feature once its main branch has a PR, and re-guesses its kind", () => {
    const plan = group(
      input({
        branches: [branch("a")],
        features: [feature("F-0001", { title: "a" })],
        members: [member("F-0001", "a")],
        pullRequests: [pullRequest(5, "a", { title: "Wallet limits", labels: ["hotfix"] })],
      }),
    );

    expect(plan.refreshes).toEqual([
      { featureId: "F-0001", title: "Wallet limits", kind: "hotfix", kindGuessed: false },
    ]);
  });

  it("keeps the title of whichever of two mains linked together it came from", () => {
    const plan = group(
      input({
        branches: [branch("wallet"), branch("wallet", { repositoryId: PORTAL })],
        features: [feature("F-0001", { title: "Wallet UI" })],
        members: [member("F-0001", "wallet"), member("F-0001", "wallet", { repositoryId: PORTAL })],
        pullRequests: [
          pullRequest(1, "wallet", { title: "Wallet" }),
          pullRequest(2, "wallet", { title: "Wallet UI", repositoryId: PORTAL }),
        ],
      }),
    );

    expect(plan.refreshes).toEqual([]);
  });

  it("keeps the title of the main's PR once it is closed and the head has moved past it", () => {
    const plan = group(
      input({
        branches: [branch("wallet")],
        features: [feature("F-0001", { title: "Wallet limits" })],
        members: [member("F-0001", "wallet")],
        pullRequests: [pullRequest(5, "wallet", { title: "Wallet limits", state: "closed" })],
      }),
    );

    expect(plan.refreshes).toEqual([]);
  });

  it("falls back to the newest PR for the head ref when none is its own any more", () => {
    const plan = group(
      input({
        branches: [branch("wallet")],
        features: [feature("F-0001", { title: "wallet" })],
        members: [member("F-0001", "wallet")],
        pullRequests: [
          pullRequest(4, "wallet", { title: "First try", state: "closed", createdAt: T0 }),
          pullRequest(5, "wallet", { title: "Wallet limits", state: "closed", createdAt: T1 }),
          pullRequest(6, "wallet", {
            title: "From a fork",
            state: "closed",
            createdAt: T2,
            headRepositoryFullName: "someone/backend",
          }),
        ],
      }),
    );

    expect(plan.refreshes).toEqual([{ featureId: "F-0001", title: "Wallet limits" }]);
  });

  it("names a new feature after the last PR as a refresh would, so the next plan keeps it", () => {
    const pullRequests = [
      pullRequest(5, "wallet", { title: "Wallet limits", state: "closed", createdAt: T1 }),
    ];
    const created = group(input({ branches: [branch("wallet")], pullRequests }));
    const refreshed = group(
      input({
        branches: [branch("wallet")],
        pullRequests,
        features: [feature("F-0001", { title: "Wallet limits" })],
        members: [member("F-0001", "wallet")],
      }),
    );

    expect(created.newFeatures.map(({ title }) => title)).toEqual(["Wallet limits"]);
    expect(refreshed.refreshes).toEqual([]);
  });

  it("never takes the title of a PR opened before a reused name's branch was first seen", () => {
    const pullRequests = [
      pullRequest(5, "wallet", { title: "Earlier work", state: "closed", createdAt: T1 }),
    ];
    const reused = branch("wallet", { firstSeenAt: T2 });
    const created = group(input({ branches: [reused], pullRequests }));
    const refreshed = group(
      input({
        branches: [reused],
        pullRequests,
        features: [feature("F-0001", { title: "wallet" })],
        members: [member("F-0001", "wallet", { linkedAt: T2 })],
      }),
    );

    expect(created.newFeatures.map(({ title }) => title)).toEqual(["wallet"]);
    expect(refreshed.refreshes).toEqual([]);
  });

  it("never replaces a title from a PR with the bare branch name", () => {
    const plan = group(
      input({
        branches: [branch("wallet")],
        features: [feature("F-0001", { title: "Wallet limits" })],
        members: [member("F-0001", "wallet")],
      }),
    );

    expect(plan.refreshes).toEqual([]);
  });

  it("re-guesses no kind when the main's change set couldn't be read", () => {
    const plan = group(
      input({
        branches: [branch("a", { commits: null })],
        features: [feature("F-0001", { title: "Wallet limits" })],
        members: [member("F-0001", "a")],
        pullRequests: [pullRequest(5, "a", { title: "Wallet limits", labels: ["hotfix"] })],
      }),
    );

    expect(plan.refreshes).toEqual([]);
  });

  it("leaves a manual title and kind alone", () => {
    const plan = group(
      input({
        branches: [branch("a")],
        features: [feature("F-0001", { title: "Mine", titleManual: true, kindManual: true })],
        members: [member("F-0001", "a")],
        pullRequests: [pullRequest(5, "a", { title: "Wallet limits", labels: ["hotfix"] })],
      }),
    );

    expect(plan.refreshes).toEqual([]);
  });
});

describe("group: determinism", () => {
  it("gives the same plan whatever order the input comes in", () => {
    const branches = [
      branch("a"),
      branch("b", { firstSeenAt: T1 }),
      branch("c", { firstSeenAt: T2 }),
      branch("d"),
      branch("e", { firstSeenAt: T1 }),
      branch("w", { repositoryId: PORTAL }),
    ];
    const findings = [
      finding("b", onBranch("a"), "pr-base", "strong"),
      finding("c", onBranch("b"), "cherry-pick-trailer", "strong"),
      finding("e", onBranch("d"), "same-pr-title", "medium"),
      finding("d", onBranch("e"), "same-pr-title", "medium"),
      finding("w", onBranch("d"), "cross-repo-branch-name", "medium", { repositoryId: PORTAL }),
      finding("c", onBranch("d"), "env-suffix-name", "medium"),
    ];
    const features = [feature("F-0001"), feature("F-0002")];
    const members = [member("F-0001", "a"), member("F-0002", "e")];
    const suggestions = [suggestion(1, "e", onBranch("a"), "pr-mention")];
    const forward = group(input({ branches, findings, features, members, suggestions }));
    const backward = group(
      input({
        branches: branches.toReversed(),
        findings: findings.toReversed(),
        features: features.toReversed(),
        members: members.toReversed(),
        suggestions,
      }),
    );

    expect(backward).toEqual(forward);
    expect(forward.placements.length + forward.newFeatures.length).toBeGreaterThan(0);
  });
});
