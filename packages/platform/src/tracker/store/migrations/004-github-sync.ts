import type { Migration } from "../migration-runner.js";

/**
 * The local copy of each repo's PRs and how its sync went. `mergeable_state` has no CHECK: GitHub
 * owns that list and SQLite can't widen a CHECK without rebuilding the table; reads map strangers to `unknown`.
 */
export const githubSyncMigration: Migration = {
  version: 4,
  name: "github-sync",
  up: (database) => {
    database.exec(`
      CREATE TABLE pull_requests (
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        number INTEGER NOT NULL CHECK (number > 0),
        title TEXT NOT NULL,
        body TEXT,
        author_login TEXT,
        head_ref TEXT NOT NULL,
        head_sha TEXT NOT NULL,
        head_repository_full_name TEXT,
        base_ref TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('open', 'closed', 'merged')),
        draft INTEGER NOT NULL CHECK (draft IN (0, 1)),
        mergeable_state TEXT NOT NULL,
        checks_state TEXT NOT NULL CHECK (checks_state IN ('failing', 'pending', 'passing', 'none')),
        review_state TEXT NOT NULL CHECK (review_state IN ('changes-requested', 'approved', 'pending')),
        merge_commit_sha TEXT,
        merge_method_guess TEXT CHECK (merge_method_guess IN ('merge', 'squash-or-rebase')),
        url TEXT NOT NULL,
        labels TEXT NOT NULL,
        links TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        merged_at TEXT,
        closed_at TEXT,
        missing_since TEXT,
        PRIMARY KEY (repository_id, number)
      ) STRICT;

      CREATE INDEX pull_requests_by_updated
        ON pull_requests (repository_id, updated_at DESC, number DESC);

      CREATE INDEX pull_requests_by_state_updated
        ON pull_requests (repository_id, state, updated_at DESC, number DESC);

      CREATE TABLE repository_sync (
        repository_id TEXT PRIMARY KEY REFERENCES repositories (id) ON DELETE CASCADE,
        full_name TEXT,
        default_branch TEXT,
        allow_merge_commit INTEGER CHECK (allow_merge_commit IN (0, 1)),
        allow_squash_merge INTEGER CHECK (allow_squash_merge IN (0, 1)),
        allow_rebase_merge INTEGER CHECK (allow_rebase_merge IN (0, 1)),
        delete_branch_on_merge INTEGER CHECK (delete_branch_on_merge IN (0, 1)),
        first_sync_window_days INTEGER CHECK (first_sync_window_days > 0),
        updated_at_watermark TEXT,
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_error_kind TEXT,
        last_error_message TEXT,
        rate_limit_reset_at TEXT
      ) STRICT;

      CREATE TABLE github_http_cache (
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        resource TEXT NOT NULL CHECK (resource <> ''),
        etag TEXT NOT NULL CHECK (etag <> ''),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (repository_id, resource)
      ) STRICT;
    `);
  },
};
