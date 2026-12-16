import type { Migration } from "../migration-runner.js";

/** The latest account check per repo (docs/05 "Account check"); older results aren't kept. */
export const accessChecksMigration: Migration = {
  version: 2,
  name: "access-checks",
  up: (database) => {
    database.exec(`
      CREATE TABLE repository_access_checks (
        repository_id TEXT PRIMARY KEY REFERENCES repositories (id) ON DELETE CASCADE,
        checked_at TEXT NOT NULL,
        passed INTEGER NOT NULL CHECK (passed IN (0, 1)),
        api_login TEXT,
        ssh_login TEXT,
        can_push INTEGER CHECK (can_push IN (0, 1)),
        parts TEXT NOT NULL CHECK (json_valid(parts) AND json_type(parts) = 'object'),
        message TEXT NOT NULL
      ) STRICT;
    `);
  },
};
