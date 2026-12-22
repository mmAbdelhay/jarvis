// Test builders for the Compare and Cleanup screens (P3 T5): PR Tracker's renderer
// `testing/fake-tracker.ts` cleanupItem, comparisonEntry and environmentComparison, same
// defaults. Kept apart from fake-tracker.ts so the screens landing beside these don't share one
// file. Types only from the core, as every renderer module.
import type {
  CleanupItem,
  EnvironmentComparison,
  EnvironmentComparisonEntry,
  EnvironmentStatus,
  FeatureSummary,
} from "@jarvis/core/tracker";
import { environmentCell, featureSummary } from "./fake-tracker.js";

export const cleanupItem = (overrides: Partial<CleanupItem> = {}): CleanupItem => ({
  repositoryId: "repo-backend",
  branchName: "feature/old",
  headSha: "0123456789abcdef0123456789abcdef01234567",
  reasons: ["inactive"],
  lastCommitAt: "2026-09-01T10:00:00.000Z",
  idleDays: 64,
  lastAuthor: "Jane Doe",
  featureId: null,
  unmergedCommits: 2,
  openPullRequestNumbers: [],
  openPullRequestsInto: [],
  detail: "no activity for 64 days, no open PR",
  ...overrides,
});

/** A feature in a comparison, with a one-repo cell of each status on `uat` (A) and `master` (B). */
export const comparisonEntry = (
  feature: Partial<FeatureSummary>,
  statusA: EnvironmentStatus,
  statusB: EnvironmentStatus,
  environments: [string, string] = ["uat", "master"],
): EnvironmentComparisonEntry => ({
  feature: featureSummary(feature),
  cellA: environmentCell(environments[0], statusA),
  cellB: environmentCell(environments[1], statusB),
});

export const environmentComparison = (
  environmentA: string,
  environmentB: string,
  lists: Partial<
    Pick<EnvironmentComparison, "inANotB" | "inBNotA" | "heldOrNotTargeted" | "unknown">
  > = {},
): EnvironmentComparison => ({
  environmentA,
  environmentB,
  inANotB: [],
  inBNotA: [],
  heldOrNotTargeted: [],
  unknown: [],
  ...lists,
});
