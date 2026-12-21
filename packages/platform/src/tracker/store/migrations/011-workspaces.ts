import { randomUUID } from "node:crypto";

import type { Migration } from "../migration-runner.js";

const roles = "'main', 'env-copy', 'stack'";
const sources = "'auto', 'manual'";
const confidences = "'strong', 'medium', 'weak'";
const ruleKinds = `'cherry-pick-trailer', 'tracker-copy', 'pr-base', 'patch-id-overlap', 'env-suffix-name',
  'same-pr-title', 'pr-mention', 'forked-from-feature-branch', 'same-author-files', 'cross-repo-pr-link',
  'cross-repo-branch-name', 'cross-repo-pr-title', 'cross-repo-author-time'`;

// As in 006: a suggestion always describes a member that could be written.
const roleFieldChecks = `
  CHECK (role = 'env-copy' OR (for_environment IS NULL AND source_branch IS NULL)),
  CHECK ((role = 'stack') = (parent_branch IS NOT NULL)),
  CHECK (source_branch IS NOT branch_name AND parent_branch IS NOT branch_name)`;

const repositoryColumns = `id, owner, name, label, account_profile_id, remote_url, enabled, position,
  created_at, updated_at`;
const memberColumns = `repository_id, branch_name, feature_id, role, for_environment, source_branch,
  parent_branch, source, linked_at`;
const suggestionColumns = `id, repository_id, branch_name, target_feature_id, target_repository_id,
  target_branch_name, role, for_environment, source_branch, parent_branch, kind, confidence, detail,
  state, created_at, decided_at`;
const featureColumns = `id, title, title_manual, kind, kind_manual, kind_guessed, origin_base, notes,
  state, targets_all_environments, created_at, updated_at, merged_into, done_at`;

/**
 * Workspaces (spec 025): every repo and every feature belongs to one, and environments are
 * defined per workspace. Existing data goes to "Default". SQLite can't add a NOT NULL foreign key
 * or change a key in place, so the tables are rebuilt with foreign keys off (a DROP would
 * otherwise cascade). Holds, targets and `for_environment` lose their foreign key to an
 * environment name: a name is now only unique within a workspace, so the store keeps them in
 * step in code.
 */
export const workspacesMigration: Migration = {
  version: 11,
  name: "workspaces",
  foreignKeysOff: true,
  up: (database) => {
    const sequence = database
      .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'grouping_suggestions'")
      .get()?.seq;

    database.exec(`
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY CHECK (id <> ''),
        name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (name <> '' AND name = trim(name)),
        position INTEGER NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      ) STRICT;

      -- The default workspace is the first; it holds the data from before workspaces, so it stays.
      CREATE TRIGGER workspaces_default_kept BEFORE DELETE ON workspaces
        WHEN NOT EXISTS (SELECT 1 FROM workspaces WHERE position < OLD.position)
        BEGIN SELECT RAISE(ABORT, 'the default workspace is kept'); END;
      CREATE TRIGGER workspaces_position_unchanged BEFORE UPDATE OF position ON workspaces
        WHEN NEW.position IS NOT OLD.position
        BEGIN SELECT RAISE(ABORT, 'a workspace keeps its place in the list'); END;

      -- As in 006 and 007; a feature's workspace is set when it is made and never changes.
      CREATE TABLE features_next (
        id TEXT PRIMARY KEY
          CHECK (id GLOB 'F-[0-9][0-9][0-9][0-9]*' AND substr(id, 3) NOT GLOB '*[^0-9]*'),
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE RESTRICT,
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
        done_at TEXT CHECK (done_at IS NULL OR state = 'done'),
        CHECK (NOT (kind_manual = 1 AND kind_guessed = 1)),
        CHECK (merged_into IS NOT id)
      ) STRICT;

      -- NOCASE because GitHub owner/repo names are case-insensitive, and labels should not look duplicated.
      CREATE TABLE repositories_next (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE RESTRICT,
        owner TEXT NOT NULL COLLATE NOCASE,
        name TEXT NOT NULL COLLATE NOCASE,
        label TEXT NOT NULL COLLATE NOCASE UNIQUE,
        account_profile_id TEXT NOT NULL REFERENCES account_profiles (id) ON DELETE RESTRICT,
        remote_url TEXT,
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        position INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (owner, name),
        -- The target of the mappings' composite key, which keeps a mapping in the repo's workspace.
        UNIQUE (id, workspace_id)
      ) STRICT;

      CREATE TABLE environments_next (
        workspace_id TEXT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (name <> ''),
        position INTEGER NOT NULL,
        color TEXT,
        PRIMARY KEY (workspace_id, name),
        UNIQUE (workspace_id, position)
      ) STRICT;

      -- Both keys carry the workspace, so a repo can only map an environment of its own workspace.
      CREATE TABLE repository_environments_next (
        repository_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        environment TEXT NOT NULL,
        branch TEXT NOT NULL CHECK (branch <> ''),
        PRIMARY KEY (repository_id, environment),
        FOREIGN KEY (repository_id, workspace_id)
          REFERENCES repositories (id, workspace_id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, environment)
          REFERENCES environments (workspace_id, name) ON UPDATE CASCADE ON DELETE CASCADE
      ) STRICT;

      CREATE TABLE feature_target_environments_next (
        feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
        environment TEXT NOT NULL CHECK (environment <> ''),
        PRIMARY KEY (feature_id, environment)
      ) STRICT;

      CREATE TABLE feature_holds_next (
        feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
        environment TEXT NOT NULL CHECK (environment <> ''),
        note TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (feature_id, environment)
      ) STRICT;

      -- A copy outlives its environment's removal; it just no longer knows which one it was for.
      CREATE TABLE feature_members_next (
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        branch_name TEXT NOT NULL CHECK (branch_name <> ''),
        feature_id TEXT NOT NULL REFERENCES features (id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN (${roles})),
        for_environment TEXT CHECK (for_environment <> ''),
        source_branch TEXT CHECK (source_branch <> ''),
        parent_branch TEXT CHECK (parent_branch <> ''),
        source TEXT NOT NULL CHECK (source IN (${sources})),
        linked_at TEXT NOT NULL,
        ${roleFieldChecks},
        PRIMARY KEY (repository_id, branch_name)
      ) STRICT;

      -- AUTOINCREMENT so an id an agent saw never names a different suggestion later.
      CREATE TABLE grouping_suggestions_next (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repository_id TEXT NOT NULL REFERENCES repositories (id) ON DELETE CASCADE,
        branch_name TEXT NOT NULL CHECK (branch_name <> ''),
        target_feature_id TEXT REFERENCES features (id) ON DELETE CASCADE,
        target_repository_id TEXT REFERENCES repositories (id) ON DELETE CASCADE,
        target_branch_name TEXT CHECK (target_branch_name <> ''),
        role TEXT NOT NULL CHECK (role IN (${roles})),
        for_environment TEXT CHECK (for_environment <> ''),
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
    `);

    const defaultWorkspaceId = randomUUID();
    database
      .prepare(
        "INSERT INTO workspaces (id, name, position, created_at) VALUES (?, 'Default', 1, ?)",
      )
      .run(defaultWorkspaceId, new Date().toISOString());
    database
      .prepare(
        `INSERT INTO repositories_next (workspace_id, ${repositoryColumns})
          SELECT ?, ${repositoryColumns} FROM repositories`,
      )
      .run(defaultWorkspaceId);
    database
      .prepare(
        `INSERT INTO environments_next (workspace_id, name, position, color)
          SELECT ?, name, position, color FROM environments`,
      )
      .run(defaultWorkspaceId);
    database
      .prepare(
        `INSERT INTO repository_environments_next (repository_id, workspace_id, environment, branch)
          SELECT repository_id, ?, environment, branch FROM repository_environments`,
      )
      .run(defaultWorkspaceId);
    // The first member repo's workspace, else Default: today that is Default for every feature.
    database
      .prepare(
        `INSERT INTO features_next (workspace_id, ${featureColumns})
          SELECT ifnull((SELECT repositories_next.workspace_id FROM feature_members
              JOIN repositories_next ON repositories_next.id = feature_members.repository_id
              WHERE feature_members.feature_id = features.id
              ORDER BY repositories_next.position IS NULL, repositories_next.position,
                repositories_next.label, repositories_next.id LIMIT 1), ?),
            ${featureColumns}
          FROM features`,
      )
      .run(defaultWorkspaceId);

    database.exec(`
      INSERT INTO feature_target_environments_next (feature_id, environment)
        SELECT feature_id, environment FROM feature_target_environments;
      INSERT INTO feature_holds_next (feature_id, environment, note, created_at)
        SELECT feature_id, environment, note, created_at FROM feature_holds;
      INSERT INTO feature_members_next (${memberColumns})
        SELECT ${memberColumns} FROM feature_members;
      INSERT INTO grouping_suggestions_next (${suggestionColumns})
        SELECT ${suggestionColumns} FROM grouping_suggestions ORDER BY id;

      -- Children first; with foreign keys off nothing cascades, and the renames bring every
      -- reference by name (mirrors, pull requests, members...) back to a live table.
      DROP TABLE grouping_suggestions;
      DROP TABLE feature_members;
      DROP TABLE feature_holds;
      DROP TABLE feature_target_environments;
      DROP TABLE repository_environments;
      DROP TABLE environments;
      DROP TABLE repositories;
      DROP TABLE features;

      ALTER TABLE features_next RENAME TO features;
      ALTER TABLE repositories_next RENAME TO repositories;
      ALTER TABLE environments_next RENAME TO environments;
      ALTER TABLE repository_environments_next RENAME TO repository_environments;
      ALTER TABLE feature_target_environments_next RENAME TO feature_target_environments;
      ALTER TABLE feature_holds_next RENAME TO feature_holds;
      ALTER TABLE feature_members_next RENAME TO feature_members;
      ALTER TABLE grouping_suggestions_next RENAME TO grouping_suggestions;

      CREATE INDEX features_merged_into ON features (merged_into);
      CREATE INDEX features_workspace_id ON features (workspace_id);
      CREATE INDEX repositories_account_profile_id ON repositories (account_profile_id);
      CREATE INDEX repositories_workspace_id ON repositories (workspace_id);
      CREATE INDEX repository_environments_environment
        ON repository_environments (workspace_id, environment);
      CREATE INDEX feature_target_environments_environment ON feature_target_environments (environment);
      CREATE INDEX feature_holds_environment ON feature_holds (environment);
      CREATE INDEX feature_members_feature ON feature_members (feature_id);
      CREATE INDEX feature_members_for_environment ON feature_members (for_environment);

      -- One row per branch, target and kind in any state: that row is the dismissal memory.
      CREATE UNIQUE INDEX grouping_suggestions_identity ON grouping_suggestions (
        repository_id, branch_name, ifnull(target_feature_id, ''), ifnull(target_repository_id, ''),
        ifnull(target_branch_name, ''), kind
      );

      CREATE INDEX grouping_suggestions_target_feature ON grouping_suggestions (target_feature_id);
      CREATE INDEX grouping_suggestions_target_branch
        ON grouping_suggestions (target_repository_id, target_branch_name);
      CREATE INDEX grouping_suggestions_for_environment ON grouping_suggestions (for_environment);
    `);

    // The copy resets AUTOINCREMENT to the highest kept id; a deleted suggestion's id stays used.
    if (sequence !== undefined) {
      database
        .prepare("UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = 'grouping_suggestions'")
        .run(sequence);
      database
        .prepare(
          `INSERT INTO sqlite_sequence (name, seq) SELECT 'grouping_suggestions', ?
            WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'grouping_suggestions')`,
        )
        .run(sequence);
    }
  },
};
