import type { Migration } from "../migration-runner.js";

/** One local mirror per repo; its path comes from the data dir + id at runtime, so moving the data dir keeps working. */
export const mirrorsMigration: Migration = {
  version: 3,
  name: "mirrors",
  up: (database) => {
    database.exec(`
      CREATE TABLE repository_mirrors (
        repository_id TEXT PRIMARY KEY REFERENCES repositories (id) ON DELETE CASCADE,
        remote_url TEXT NOT NULL,
        ref_format TEXT NOT NULL CHECK (ref_format IN ('files', 'reftable')),
        created_at TEXT NOT NULL,
        last_attempt_at TEXT,
        last_success_at TEXT,
        branch_count INTEGER CHECK (branch_count >= 0),
        last_error_kind TEXT,
        last_error_message TEXT
      ) STRICT;
    `);
  },
};
