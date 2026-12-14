import type { Migration } from "../migration-runner.js";

const roles = "'main', 'env-copy', 'stack'";
const sources = "'auto', 'manual'";
const confidences = "'strong', 'medium', 'weak'";
const ruleKinds = `'cherry-pick-trailer', 'tracker-copy', 'pr-base', 'patch-id-overlap', 'env-suffix-name',
  'same-pr-title', 'pr-mention', 'forked-from-feature-branch', 'same-author-files', 'cross-repo-pr-link',
  'cross-repo-branch-name', 'cross-repo-pr-title', 'cross-repo-author-time'`;

// Shared by members and suggestions, so a suggestion always describes a member that could be written.
const roleFieldChecks = `
  CHECK (role = 'env-copy' OR (for_environment IS NULL AND source_branch IS NULL)),
  CHECK ((role = 'stack') = (parent_branch IS NOT NULL)),
  CHECK (source_branch IS NOT branch_name AND parent_branch IS NOT branch_name)`;

/**
 * Features, their member branches and why each was linked (docs/03, docs/04 §3). Members aren't a
 * foreign key to `tracked_branches`: they outlive a branch row as history. The store refuses a
 * member for a branch it doesn't track, and a repo rename wipes both together.
 */
export const featuresMigration: Migration = {
  version: 6,
  name: "features",
  up: (database) => {
    database.exec(`
      -- One row; a deleted or merged feature's number is never handed out again.
      CREATE TABLE feature_id_counter (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        last_number INTEGER NOT NULL CHECK (last_number >= 0)
      ) STRICT;

      INSERT INTO feature_id_counter (id, last_number) VALUES (1, 0);

      CREATE TABLE features (
        id TEXT PRIMARY KEY
          CHECK (id GLOB 'F-[0-9][0-9][0-9][0-9]*' AND substr(id, 3) NOT GLOB '*[^0-9]*'),
        title TEXT NOT NULL CHECK (title <> ''),
        title_manual INTEGER NOT NULL CHECK (title_manual IN (0, 1)),
        kind TEXT NOT NULL CHECK (kind IN ('feature', 'bug', 'hotfix')),
        kind_manual INTEGER NOT NULL CHECK (kind_manual IN (0, 1)),
        kind_guessed INTEGER NOT NULL CHECK (kind_guessed IN (0, 1)),
        origin_base TEXT CHECK (origin_base <> ''),
        notes TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL CHECK (state IN ('active', 'done', 'archived')),
        -- Off: only the feature_target_environments rows, so none left means none targeted.
        targets_all_environments INTEGER NOT NULL DEFAULT 1
          CHECK (targets_all_environments IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        -- A merged-away feature keeps its row so its id still resolves; chains are flattened on merge.
        merged_into TEXT REFERENCES features (id) ON DELETE RESTRICT,
        CHECK (NOT (kind_manual = 1 AND kind_guessed = 1)),
        CHECK (merged_into IS NOT id)
      ) STRICT;

      CREATE INDEX features_merged_into ON features (merged_into);

      -- Read only while the feature's targets_all_environments is off.
      CREATE TABLE feature_target_environments (
        feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
        environment TEXT NOT NULL
          REFERENCES environments (name) ON UPDATE CASCADE ON DELETE CASCADE,
        PRIMARY KEY (feature_id, environment)
      ) STRICT;

      CREATE TABLE feature_holds (
        feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
        environment TEXT NOT NULL
          REFERENCES environments (name) ON UPDATE CASCADE ON DELETE CASCADE,
        note TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (feature_id, environment)
      ) STRICT;

      CREATE INDEX feature_target_environments_environment ON feature_target_environments (environment);
      CREATE INDEX feature_holds_environment ON feature_holds (environment);

      CREATE TABLE feature_extra_repositories (
        feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        PRIMARY KEY (feature_id, repository_id)
      ) STRICT;

      CREATE INDEX feature_extra_repositories_repository ON feature_extra_repositories (repository_id);

      -- A copy outlives its environment's removal; it just no longer knows which one it was for.
      CREATE TABLE feature_members (
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        branch_name TEXT NOT NULL CHECK (branch_name <> ''),
        feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN (${roles})),
        for_environment TEXT
          REFERENCES environments (name) ON UPDATE CASCADE ON DELETE SET NULL,
        source_branch TEXT CHECK (source_branch <> ''),
        parent_branch TEXT CHECK (parent_branch <> ''),
        source TEXT NOT NULL CHECK (source IN (${sources})),
        linked_at TEXT NOT NULL,
        ${roleFieldChecks},
        PRIMARY KEY (repository_id, branch_name)
      ) STRICT;

      CREATE INDEX feature_members_feature ON feature_members (feature_id);
      CREATE INDEX feature_members_for_environment ON feature_members (for_environment);

      -- An accepted suggestion is manual evidence of its rule's kind; only the user writes 'manual'.
      CREATE TABLE link_evidence (
        id INTEGER PRIMARY KEY,
        feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        branch_name TEXT NOT NULL CHECK (branch_name <> ''),
        source TEXT NOT NULL CHECK (source IN (${sources})),
        kind TEXT NOT NULL CHECK (kind IN (${ruleKinds}, 'manual')),
        confidence TEXT NOT NULL CHECK (confidence IN (${confidences})),
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL,
        CHECK (kind <> 'manual' OR source = 'manual')
      ) STRICT;

      CREATE INDEX link_evidence_feature ON link_evidence (feature_id);
      CREATE INDEX link_evidence_branch ON link_evidence (repository_id, branch_name);

      -- AUTOINCREMENT so an id an agent saw never names a different suggestion later.
      CREATE TABLE grouping_suggestions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        branch_name TEXT NOT NULL CHECK (branch_name <> ''),
        target_feature_id TEXT REFERENCES features (id) ON DELETE CASCADE,
        target_repository_id TEXT REFERENCES repositories (id) ON DELETE CASCADE,
        target_branch_name TEXT CHECK (target_branch_name <> ''),
        role TEXT NOT NULL CHECK (role IN (${roles})),
        for_environment TEXT
          REFERENCES environments (name) ON UPDATE CASCADE ON DELETE SET NULL,
        source_branch TEXT CHECK (source_branch <> ''),
        parent_branch TEXT CHECK (parent_branch <> ''),
        kind TEXT NOT NULL CHECK (kind IN (${ruleKinds})),
        confidence TEXT NOT NULL CHECK (confidence IN (${confidences})),
        detail TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('open', 'accepted', 'dismissed')),
        created_at TEXT NOT NULL,
        decided_at TEXT,
        ${roleFieldChecks},
        CHECK ((state = 'open') = (decided_at IS NULL)),
        CHECK ((target_feature_id IS NULL) <> (target_repository_id IS NULL)),
        CHECK ((target_repository_id IS NULL) = (target_branch_name IS NULL)),
        CHECK (target_repository_id IS NOT repository_id OR target_branch_name IS NOT branch_name)
      ) STRICT;

      -- One row per branch, target and kind in any state: that row is the dismissal memory.
      CREATE UNIQUE INDEX grouping_suggestions_identity ON grouping_suggestions (
        repository_id, branch_name, ifnull(target_feature_id, ''), ifnull(target_repository_id, ''),
        ifnull(target_branch_name, ''), kind
      );

      CREATE INDEX grouping_suggestions_target_feature ON grouping_suggestions (target_feature_id);
      CREATE INDEX grouping_suggestions_target_branch
        ON grouping_suggestions (target_repository_id, target_branch_name);
      CREATE INDEX grouping_suggestions_for_environment ON grouping_suggestions (for_environment);

      CREATE TABLE manual_unlinks (
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        branch_name TEXT NOT NULL CHECK (branch_name <> ''),
        feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (repository_id, branch_name, feature_id)
      ) STRICT;

      CREATE INDEX manual_unlinks_feature ON manual_unlinks (feature_id);
    `);
  },
};
