// A stored status fitted to today's settings before the matrix shows it (spec 023), on plain data.
import type { EnvironmentStatus, Feature, FeatureStatus } from "../model.js";

import { findHold, isTargeted, sameEnvironment } from "./environment-status.js";
import { rollUpEnvironment } from "./roll-up.js";

/**
 * Keeps only cells of environments that still exist, in today's order, and repo parts of repos
 * still enabled, rolling a cell up again when it lost a part, as `featureStatus` would. What's
 * left stays as of the snapshot.
 */
export const fitSnapshotStatus = (
  status: FeatureStatus,
  feature: Pick<Feature, "targetEnvironments" | "holds">,
  environments: readonly string[],
  enabledRepositoryIds: ReadonlySet<string>,
): FeatureStatus => {
  const repositoryIds = status.repositoryIds.filter((id) => enabledRepositoryIds.has(id));
  return {
    featureId: status.featureId,
    repositoryIds,
    environments: environments.flatMap((environment) => {
      const cell = status.environments.find((each) =>
        sameEnvironment(each.environment, environment),
      );
      if (cell === undefined) {
        return [];
      }
      const parts = cell.repositories.filter((part) => enabledRepositoryIds.has(part.repositoryId));
      if (parts.length === cell.repositories.length) {
        return [{ ...cell, environment }];
      }
      // The same rule as `featureStatus` for a cell no repo counts for.
      const whenEmpty: EnvironmentStatus = !isTargeted(feature.targetEnvironments, environment)
        ? "not-targeted"
        : findHold(feature.holds, environment) !== undefined
          ? "held"
          : repositoryIds.length === 0
            ? "missing"
            : "not-targeted";
      return [rollUpEnvironment(environment, parts, whenEmpty)];
    }),
  };
};
