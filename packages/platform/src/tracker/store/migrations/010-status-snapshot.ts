import type { Migration } from "../migration-runner.js";

/**
 * The last status run's per-feature status and activity (spec 023), so a relaunch shows the matrix
 * before status runs again over the mirrors. One row; `format` lets a later shape be ignored.
 */
export const statusSnapshotMigration: Migration = {
  version: 10,
  name: "status-snapshot",
  up: (database) => {
    database.exec(`
      CREATE TABLE status_snapshot (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        format INTEGER NOT NULL,
        computed_at TEXT NOT NULL,
        statuses TEXT NOT NULL CHECK (json_valid(statuses)),
        last_activity TEXT NOT NULL CHECK (json_valid(last_activity))
      ) STRICT;
    `);
  },
};
