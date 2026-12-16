import type { Migration } from "../migration-runner.js";

/**
 * Which branches the tracker follows, and a cache of each commit's patch-id. `missing` is no `kind`:
 * it's a transient answer. `scheme` keys the cache because a patch-id can change with git's version.
 */
export const changeIdentityMigration: Migration = {
  version: 5,
  name: "change-identity",
  up: (database) => {
    database.exec(`
      CREATE TABLE tracked_branches (
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (name <> ''),
        head_sha TEXT NOT NULL CHECK (head_sha <> ''),
        fork_point_sha TEXT CHECK (fork_point_sha <> ''),
        forked_from TEXT CHECK (forked_from <> ''),
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        deleted_at TEXT,
        CHECK (forked_from IS NULL OR fork_point_sha IS NOT NULL),
        PRIMARY KEY (repository_id, name)
      ) STRICT;

      CREATE INDEX tracked_branches_active
        ON tracked_branches (repository_id, name) WHERE deleted_at IS NULL;

      CREATE TABLE commit_patch_ids (
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        sha TEXT NOT NULL CHECK (sha <> ''),
        scheme TEXT NOT NULL CHECK (scheme <> ''),
        patch_id TEXT CHECK (patch_id <> ''),
        kind TEXT NOT NULL CHECK (kind IN ('patch', 'empty', 'merge')),
        computed_at TEXT NOT NULL,
        CHECK ((kind = 'patch') = (patch_id IS NOT NULL)),
        PRIMARY KEY (repository_id, sha, scheme)
      ) STRICT;

      CREATE INDEX commit_patch_ids_by_patch_id
        ON commit_patch_ids (repository_id, scheme, patch_id);
    `);
  },
};
