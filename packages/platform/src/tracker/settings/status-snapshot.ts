import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import type { FeatureStatus } from "@jarvis/core/tracker";

/** Bump when `FeatureStatus` changes shape, so a snapshot an older build wrote reads as missing. */
export const STATUS_SNAPSHOT_FORMAT = 1;

/** What the matrix needs from one status run, as it was when the run read the store. */
export interface StatusSnapshot {
  /** ISO 8601: when the run read the store and the mirrors. */
  computedAt: string;
  statuses: FeatureStatus[];
  lastActivityAt: Record<string, string | null>;
}

const rowSchema = z.object({
  format: z.literal(STATUS_SNAPSHOT_FORMAT),
  computed_at: z.iso.datetime(),
  statuses: z.string(),
  last_activity: z.string(),
});

// Only the outline: the rows came from a status run of this format, so the details are trusted.
const statusesSchema = z.array(
  z.looseObject({ featureId: z.string(), environments: z.array(z.looseObject({})) }),
);
const lastActivitySchema = z.record(z.string(), z.string().nullable());

/** An unreadable or older-format snapshot reads as missing: the next status run writes a new one. */
export const readStatusSnapshot = (database: DatabaseSync): StatusSnapshot | undefined => {
  const row = rowSchema.safeParse(
    database
      .prepare(
        "SELECT format, computed_at, statuses, last_activity FROM status_snapshot WHERE id = 1",
      )
      .get(),
  );
  if (!row.success) {
    return undefined;
  }
  try {
    const statuses = statusesSchema.safeParse(JSON.parse(row.data.statuses));
    const lastActivityAt = lastActivitySchema.safeParse(JSON.parse(row.data.last_activity));
    return statuses.success && lastActivityAt.success
      ? {
          computedAt: row.data.computed_at,
          statuses: statuses.data as unknown as FeatureStatus[],
          lastActivityAt: lastActivityAt.data,
        }
      : undefined;
  } catch {
    return undefined;
  }
};

/** Replaces the one snapshot. */
export const writeStatusSnapshot = (database: DatabaseSync, snapshot: StatusSnapshot): void => {
  database
    .prepare(
      `INSERT INTO status_snapshot (id, format, computed_at, statuses, last_activity)
        VALUES (1, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET format = excluded.format,
          computed_at = excluded.computed_at, statuses = excluded.statuses,
          last_activity = excluded.last_activity`,
    )
    .run(
      STATUS_SNAPSHOT_FORMAT,
      snapshot.computedAt,
      JSON.stringify(snapshot.statuses),
      JSON.stringify(snapshot.lastActivityAt),
    );
};
