// Environment compare (docs/07 §4) on the rolled-up feature cells (spec 009 decision 1), on plain data.
import type {
  EnvironmentComparison,
  EnvironmentComparisonEntry,
  EnvironmentComparisonSide,
  EnvironmentStatus,
  FeatureEnvironmentStatus,
  FeatureStatus,
  FeatureSummary,
} from "../model.js";

export interface EnvironmentComparisonInput {
  environmentA: string;
  environmentB: string;
  /** In the order the answer lists them; archived ones are left out. */
  features: readonly FeatureSummary[];
  statuses: readonly FeatureStatus[];
}

const SET_ASIDE: ReadonlySet<EnvironmentStatus> = new Set(["held", "not-targeted"]);

/** Which side matches, if any. */
const sideOf = (
  cellA: FeatureEnvironmentStatus,
  cellB: FeatureEnvironmentStatus,
  matches: (status: EnvironmentStatus) => boolean,
): EnvironmentComparisonSide | undefined => {
  const onA = matches(cellA.status);
  const onB = matches(cellB.status);
  if (onA && onB) {
    return "both";
  }
  if (onA) {
    return "a";
  }
  return onB ? "b" : undefined;
};

/**
 * A feature counts only when exactly one side is `in`: a gap, or set aside when the other side is
 * unknown, held or not-targeted. In neither, it is listed as unknown only when a side is unknown
 * and neither is not-targeted; in both, or otherwise in neither, it is dropped.
 */
export const compareEnvironments = ({
  environmentA,
  environmentB,
  features,
  statuses,
}: EnvironmentComparisonInput): EnvironmentComparison => {
  const result: EnvironmentComparison = {
    environmentA,
    environmentB,
    inANotB: [],
    inBNotA: [],
    heldOrNotTargeted: [],
    unknown: [],
  };
  const byFeature = new Map(statuses.map((status) => [status.featureId, status]));
  for (const feature of features) {
    const cells = byFeature.get(feature.id)?.environments;
    const cellA = cells?.find(({ environment }) => environment === environmentA);
    const cellB = cells?.find(({ environment }) => environment === environmentB);
    // No cell: archived, or gone since the features were read; a status has a cell per environment.
    if (feature.state === "archived" || cellA === undefined || cellB === undefined) {
      continue;
    }
    const entry: EnvironmentComparisonEntry = { feature, cellA, cellB };
    const inA = cellA.status === "in";
    const inB = cellB.status === "in";
    if (inA !== inB) {
      // Exactly one side is in: a gap unless the other side is unknown, held or not-targeted.
      const [other, side, gaps] = inA
        ? ([cellB, "b", result.inANotB] as const)
        : ([cellA, "a", result.inBNotA] as const);
      if (other.status === "unknown") {
        result.unknown.push({ ...entry, side });
      } else if (SET_ASIDE.has(other.status)) {
        result.heldOrNotTargeted.push({ ...entry, side });
      } else {
        gaps.push(entry);
      }
      continue;
    }
    // In neither: an unknown side might be in and hide a gap, unless a side isn't targeted at all.
    const unknown = sideOf(cellA, cellB, (status) => status === "unknown");
    const notTargeted = cellA.status === "not-targeted" || cellB.status === "not-targeted";
    if (!inA && unknown !== undefined && !notTargeted) {
      result.unknown.push({ ...entry, side: unknown });
    }
  }
  return result;
};
