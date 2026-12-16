// PT took SortingState from TanStack Table; Jarvis's table builder (../../table.ts) has the same shape.
import type { SortingState } from "../../table.js";

const ENVIRONMENT_COLUMN_PREFIX = "env:";

export const environmentColumnId = (environment: string): string =>
  `${ENVIRONMENT_COLUMN_PREFIX}${environment}`;

/** The environment an `env:` column shows; null for any other column. */
export const environmentOfColumn = (columnId: string): string | null =>
  columnId.startsWith(ENVIRONMENT_COLUMN_PREFIX)
    ? columnId.slice(ENVIRONMENT_COLUMN_PREFIX.length)
    : null;

/** Drops sorts on environment columns that no longer exist; the same list when none is dropped. */
export const withoutUnknownEnvironmentSorts = (
  sorting: SortingState,
  environmentNames: readonly string[],
): SortingState => {
  const known = new Set(environmentNames);
  const kept = sorting.filter(({ id }) => {
    const environment = environmentOfColumn(id);
    return environment === null || known.has(environment);
  });
  return kept.length === sorting.length ? sorting : kept;
};
