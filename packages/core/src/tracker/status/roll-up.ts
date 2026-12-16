// The feature-level cell per environment (docs/03 "Environment status"), on plain data.
import type {
  CopyDrift,
  EnvironmentStatus,
  Feature,
  FeatureEnvironmentStatus,
  FeatureMember,
  FeatureStatus,
  PullRequest,
  Repository,
  RepositoryEnvironmentStatus,
} from "../model.js";

import {
  type CarriedReading,
  findHold,
  isTargeted,
  type MemberReading,
  repositoryEnvironmentStatus,
  sameEnvironment,
  sortFlags,
} from "./environment-status.js";

/**
 * Worst first. `unknown` tops it so a guess never hides behind `in`; `held` sits below every
 * open gap but above `in`, so a cell reads `in` only when every repo is.
 */
export const STATUS_SEVERITY: readonly EnvironmentStatus[] = [
  "unknown",
  "blocked-by-stack",
  "partial",
  "pr-open",
  "missing",
  "held",
  "in",
  "not-targeted",
];

export const worstStatus = (
  statuses: Iterable<EnvironmentStatus>,
): EnvironmentStatus | undefined => {
  let worst: EnvironmentStatus | undefined;
  for (const status of statuses) {
    if (worst === undefined || STATUS_SEVERITY.indexOf(status) < STATUS_SEVERITY.indexOf(worst)) {
      worst = status;
    }
  }
  return worst;
};

/** Repos with a member plus extra repos, in the repo list's order; unknown ids are left out. */
export const featureRepositoryIds = (
  feature: Pick<Feature, "extraRepositoryIds">,
  members: readonly FeatureMember[],
  repositories: readonly Repository[],
): string[] => {
  const touched = new Set([
    ...members.map((each) => each.repositoryId),
    ...feature.extraRepositoryIds,
  ]);
  return repositories.filter((each) => touched.has(each.id)).map((each) => each.id);
};

/** `whenEmpty` is the cell's status when no repo counts for this environment. */
export const rollUpEnvironment = (
  environment: string,
  repositories: readonly RepositoryEnvironmentStatus[],
  whenEmpty: EnvironmentStatus,
): FeatureEnvironmentStatus => ({
  environment,
  status: worstStatus(repositories.map((each) => each.status)) ?? whenEmpty,
  // A PR left open after its change landed shouldn't flag the cell.
  flags: sortFlags(
    repositories.filter((each) => each.status !== "in").flatMap((each) => each.flags),
  ),
  copyDrift: repositories.some((each) => each.copyDrift.some((drift) => drift.behind.length > 0)),
  repositories: [...repositories],
});

export interface RepositoryEnvironmentKey {
  repositoryId: string;
  environment: string;
}

export interface FeatureStatusInput {
  feature: Pick<Feature, "id" | "targetEnvironments" | "holds" | "extraRepositoryIds">;
  /** Members of other features are ignored. */
  members: readonly FeatureMember[];
  /** Every repo, in the repo list's order. */
  repositories: readonly Repository[];
  /** The global environments, in promotion order. */
  environments: readonly string[];
  readings: readonly MemberReading[];
  carriedCommits?: readonly CarriedReading[];
  pullRequests: readonly PullRequest[];
  /** Where the stack check (docs/04 §6) found `main` with unmerged stack children. */
  blockedByStack?: readonly RepositoryEnvironmentKey[];
  copyDrift?: readonly CopyDrift[];
  /** Repo id to the `owner/name` its last sync read, where known. */
  syncedFullNames?: Readonly<Record<string, string>>;
}

/**
 * Every environment: each touched repo that has it, rolled up to the worst. A cell with no such
 * repo follows targets and holds, then reads `missing` for a feature touching no repo at all
 * (nothing done anywhere) and `not-targeted` when its repos just lack the environment.
 */
export const featureStatus = (input: FeatureStatusInput): FeatureStatus => {
  const { feature } = input;
  const members = input.members.filter((each) => each.featureId === feature.id);
  const repositoryIds = featureRepositoryIds(feature, members, input.repositories);
  const touched = input.repositories.filter((each) => repositoryIds.includes(each.id));

  const environments = input.environments.map((environment) => {
    const cells = touched
      .filter((repository) =>
        repository.environments.some((each) => sameEnvironment(each.environment, environment)),
      )
      .map((repository) => {
        const syncedFullName = input.syncedFullNames?.[repository.id];
        return repositoryEnvironmentStatus({
          repository,
          environment,
          targetEnvironments: feature.targetEnvironments,
          holds: feature.holds,
          members,
          readings: input.readings,
          ...(input.carriedCommits === undefined ? {} : { carriedCommits: input.carriedCommits }),
          pullRequests: input.pullRequests,
          blockedByStack: (input.blockedByStack ?? []).some(
            (key) =>
              key.repositoryId === repository.id && sameEnvironment(key.environment, environment),
          ),
          ...(input.copyDrift === undefined ? {} : { copyDrift: input.copyDrift }),
          ...(syncedFullName === undefined ? {} : { syncedFullName }),
        });
      });
    const whenEmpty: EnvironmentStatus = !isTargeted(feature.targetEnvironments, environment)
      ? "not-targeted"
      : findHold(feature.holds, environment) !== undefined
        ? "held"
        : touched.length === 0
          ? "missing"
          : "not-targeted";
    return rollUpEnvironment(environment, cells, whenEmpty);
  });

  return { featureId: feature.id, repositoryIds, environments };
};
