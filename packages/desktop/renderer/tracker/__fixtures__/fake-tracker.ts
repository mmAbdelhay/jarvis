// Test builders for the Tracker screens: the parts of PR Tracker's renderer
// `testing/fake-tracker.ts` and `testing/feature-fixtures.ts` the ported tests use, same defaults.
// Types only from the core, as every renderer module.
import type {
  EnvironmentStatus,
  EnvironmentStatusCommit,
  FeatureEnvironmentStatus,
  FeatureMember,
  FeatureSummary,
  MatrixRow,
  NeedsAttentionItem,
  OpenSuggestion,
  Repository,
  RepositoryEnvironmentStatus,
  TrackedBranch,
  UnassignedBranch,
} from "@jarvis/core/tracker";

export const repository = (overrides: Partial<Repository> = {}): Repository => ({
  id: "repo-backend",
  workspaceId: "workspace-default",
  owner: "acme",
  name: "backend",
  label: "backend",
  accountProfileId: "profile-work",
  environments: [
    { environment: "dev", branch: "dev" },
    { environment: "uat", branch: "uat" },
    { environment: "master", branch: "master" },
  ],
  enabled: true,
  ...overrides,
});

export const featureSummary = (overrides: Partial<FeatureSummary> = {}): FeatureSummary => ({
  id: "F-0001",
  workspaceId: "workspace-default",
  title: "Login page",
  titleManual: false,
  kind: "feature",
  kindManual: false,
  kindGuessed: false,
  originBase: "dev",
  extraRepositoryIds: [],
  targetEnvironments: "all",
  holds: [],
  state: "active",
  notes: "",
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-02T10:00:00.000Z",
  doneAt: null,
  members: [],
  repositoryIds: ["repo-backend"],
  ...overrides,
});

export const matrixRow = (
  feature: Partial<FeatureSummary> = {},
  lastActivityAt: string | null = null,
): MatrixRow => ({
  feature: featureSummary(feature),
  status: null,
  lastActivityAt,
});

/** One repo's part of a cell; `in` on backend's `dev` unless overridden. */
export const repositoryStatus = (
  overrides: Partial<RepositoryEnvironmentStatus> = {},
): RepositoryEnvironmentStatus => ({
  repositoryId: "repo-backend",
  environment: "dev",
  environmentBranch: "dev",
  status: "in",
  flags: [],
  pullRequests: [],
  members: [],
  presentCommits: [],
  missingCommits: [],
  unknownCommits: [],
  copyDrift: [],
  ...overrides,
});

/** A feature cell with one backend part of the same status, unless `repositories` is given. */
export const environmentCell = (
  environment: string,
  status: EnvironmentStatus,
  overrides: Partial<FeatureEnvironmentStatus> = {},
): FeatureEnvironmentStatus => ({
  environment,
  status,
  flags: [],
  copyDrift: false,
  repositories: [repositoryStatus({ environment, environmentBranch: environment, status })],
  ...overrides,
});

export const featureMember = (overrides: Partial<FeatureMember> = {}): FeatureMember => ({
  featureId: "F-0001",
  repositoryId: "repo-backend",
  branchName: "feature/login",
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  source: "auto",
  linkedAt: "2026-11-01T10:00:00.000Z",
  ...overrides,
});

export const trackedBranch = (overrides: Partial<TrackedBranch> = {}): TrackedBranch => ({
  repositoryId: "repo-backend",
  name: "feature/orphan",
  headSha: "abcdef1234567890abcdef1234567890abcdef12",
  forkPointSha: null,
  forkedFrom: null,
  firstSeenAt: "2026-11-01T10:00:00.000Z",
  lastSeenAt: "2026-11-02T10:00:00.000Z",
  deletedAt: null,
  ...overrides,
});

export const unassignedBranch = (
  branch: Partial<TrackedBranch> = {},
  suggestions: OpenSuggestion[] = [],
): UnassignedBranch => ({ branch: trackedBranch(branch), suggestions });

/** An open suggestion linking backend's `feature/orphan` into F-0001, unless overridden. */
export const suggestion = (overrides: Partial<OpenSuggestion> = {}): OpenSuggestion => ({
  id: 1,
  repositoryId: "repo-backend",
  branchName: "feature/orphan",
  target: { type: "feature", featureId: "F-0001" },
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  kind: "same-pr-title",
  confidence: "medium",
  detail: "Same PR title as feature/login",
  state: "open",
  createdAt: "2026-11-02T10:00:00.000Z",
  decidedAt: null,
  targetFeatureId: "F-0001",
  ...overrides,
});

export const attentionItem = (detail: string): NeedsAttentionItem => ({
  kind: "reused-manual-member",
  rank: 8,
  featureId: "F-0001",
  repositoryId: "repo-backend",
  environment: null,
  branchName: "feature/login",
  detail,
});

/** A rank 8 item for a feature left with no members: only the feature is set. */
export const emptyFeatureAttention = (featureId = "F-0010"): NeedsAttentionItem => ({
  kind: "empty-feature",
  rank: 8,
  featureId,
  repositoryId: null,
  environment: null,
  branchName: null,
  detail: `${featureId} has no members: link a branch or archive it`,
});

export const commit = (
  sha: string,
  subject: string,
  branchName = "feature/login",
): EnvironmentStatusCommit => ({ sha, subject, branchName });
