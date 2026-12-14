import type { Migration } from "../migration-runner.js";

const actionStates = `'awaiting-approval', 'approved', 'running', 'conflict', 'succeeded', 'failed',
  'aborted', 'continued', 'rejected', 'expired'`;
const modes = "'self', 'user'";
// States in which no one has approved the action.
const undecidedStates = "'awaiting-approval', 'rejected', 'expired'";
const actionColumns = `id, plan_id, kind, state, requested_by, confirmed_by, approved_by,
  needs_guard_override, guard_overridden_at, created_at, updated_at, approval_expires_at,
  decided_at, started_at, finished_at, outcome, pre_push_shas, error`;
const activityColumns = `id, action_id, at, from_state, to_state, approved_by, outcome,
  pre_push_shas, error`;

/**
 * The `conflict`, `aborted` and `continued` action states and the per-part conflict record
 * (spec 019). SQLite can't change a CHECK in place, so `actions` and `action_activity` are rebuilt
 * with every 008 constraint and trigger, the state machine trigger gaining the new edges.
 */
export const actionConflictsMigration: Migration = {
  version: 9,
  name: "action-conflicts",
  up: (database) => {
    database.exec(`
      CREATE TABLE actions_next (
        id TEXT PRIMARY KEY CHECK (id <> ''),
        plan_id TEXT NOT NULL UNIQUE REFERENCES action_plans (id) ON DELETE RESTRICT,
        kind TEXT NOT NULL CHECK (kind <> ''),
        state TEXT NOT NULL CHECK (state IN (${actionStates})),
        requested_by TEXT NOT NULL CHECK (json_valid(requested_by)),
        confirmed_by TEXT NOT NULL CHECK (json_valid(confirmed_by)),
        approved_by TEXT CHECK (approved_by IN (${modes})),
        needs_guard_override INTEGER NOT NULL CHECK (needs_guard_override IN (0, 1)),
        guard_overridden_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        approval_expires_at TEXT,
        decided_at TEXT,
        started_at TEXT,
        finished_at TEXT,
        outcome TEXT CHECK (outcome IS NULL OR json_valid(outcome)),
        pre_push_shas TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pre_push_shas)),
        error TEXT,
        -- A teammate branch runs only on the user's override, never on an agent's self-approval.
        CHECK (needs_guard_override = 0 OR approved_by IS NOT 'self'),
        CHECK (guard_overridden_at IS NULL OR needs_guard_override = 1),
        -- Past the decision, a teammate branch needs the override and every action an approver.
        CHECK (needs_guard_override = 0 OR state IN (${undecidedStates})
          OR guard_overridden_at IS NOT NULL),
        CHECK (state IN (${undecidedStates}) OR approved_by IS NOT NULL),
        CHECK ((state = 'awaiting-approval') = (approval_expires_at IS NOT NULL))
      ) STRICT;

      -- Points at actions_next so dropping the old actions leaves no row orphaned; the rename
      -- below rewrites the reference to actions.
      CREATE TABLE action_activity_next (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action_id TEXT NOT NULL REFERENCES actions_next (id) ON DELETE RESTRICT,
        at TEXT NOT NULL,
        from_state TEXT CHECK (from_state IN (${actionStates})),
        to_state TEXT NOT NULL CHECK (to_state IN (${actionStates})),
        approved_by TEXT CHECK (approved_by IN (${modes})),
        outcome TEXT CHECK (outcome IS NULL OR json_valid(outcome)),
        pre_push_shas TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pre_push_shas)),
        error TEXT
      ) STRICT;

      INSERT INTO actions_next (${actionColumns}) SELECT ${actionColumns} FROM actions;
      INSERT INTO action_activity_next (${activityColumns})
        SELECT ${activityColumns} FROM action_activity ORDER BY id;

      -- A dropped table's implicit delete fires no trigger, so the history triggers don't stop it.
      DROP TABLE action_activity;
      DROP TABLE actions;
      ALTER TABLE actions_next RENAME TO actions;
      ALTER TABLE action_activity_next RENAME TO action_activity;

      CREATE INDEX actions_state ON actions (state);
      CREATE INDEX action_activity_action ON action_activity (action_id);
      CREATE INDEX action_activity_at ON action_activity (at);

      -- The log is the user's record of what ran on GitHub, so the store refuses to lose any of it.
      CREATE TRIGGER actions_kept BEFORE DELETE ON actions
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;
      CREATE TRIGGER action_activity_kept BEFORE DELETE ON action_activity
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;
      CREATE TRIGGER action_activity_unchanged BEFORE UPDATE ON action_activity
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;

      -- REPLACE deletes without firing delete triggers, so an insert over an existing row is refused.
      CREATE TRIGGER actions_not_replaced BEFORE INSERT ON actions
        WHEN EXISTS (SELECT 1 FROM actions WHERE id = NEW.id OR plan_id = NEW.plan_id)
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;
      CREATE TRIGGER action_activity_not_replaced BEFORE INSERT ON action_activity
        WHEN EXISTS (SELECT 1 FROM action_activity WHERE id = NEW.id)
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;

      -- What an action is never changes; dropping needs_guard_override would skip the override.
      CREATE TRIGGER actions_identity_unchanged BEFORE UPDATE ON actions
        WHEN NEW.id IS NOT OLD.id OR NEW.plan_id IS NOT OLD.plan_id OR NEW.kind IS NOT OLD.kind
          OR NEW.requested_by IS NOT OLD.requested_by OR NEW.confirmed_by IS NOT OLD.confirmed_by
          OR NEW.needs_guard_override IS NOT OLD.needs_guard_override
          OR NEW.created_at IS NOT OLD.created_at
        BEGIN SELECT RAISE(ABORT, 'an action never changes what it is'); END;
      -- The edges of actions/state-machine.ts, kept here so raw SQL can't skip a step either.
      CREATE TRIGGER actions_state_machine BEFORE UPDATE OF state ON actions
        WHEN NEW.state IS NOT OLD.state AND NOT (
          (OLD.state = 'awaiting-approval' AND NEW.state IN ('approved', 'rejected', 'expired'))
          OR (OLD.state = 'approved' AND NEW.state IN ('running', 'expired'))
          OR (OLD.state = 'running' AND NEW.state IN ('succeeded', 'failed', 'conflict'))
          OR (OLD.state = 'conflict' AND NEW.state IN ('continued', 'aborted', 'failed'))
        )
        BEGIN SELECT RAISE(ABORT, 'an action can''t move between those states'); END;

      -- One repo part of an action stopped on a cherry-pick conflict, with what a continue needs.
      -- worktree_path is local and internal: it never reaches an outcome or an agent as is.
      CREATE TABLE action_conflicts (
        action_id TEXT NOT NULL REFERENCES actions (id) ON DELETE RESTRICT,
        repository_id TEXT NOT NULL CHECK (repository_id <> ''),
        feature_id TEXT NOT NULL CHECK (feature_id <> ''),
        environment TEXT NOT NULL CHECK (environment <> ''),
        environment_branch TEXT NOT NULL CHECK (environment_branch <> ''),
        environment_sha TEXT NOT NULL CHECK (environment_sha <> ''),
        copy_branch TEXT NOT NULL CHECK (copy_branch <> ''),
        -- The copy's tip on the remote when the run started; null when it didn't exist yet.
        copy_sha TEXT CHECK (copy_sha IS NULL OR copy_sha <> ''),
        source_branch TEXT NOT NULL CHECK (source_branch <> ''),
        conflict_sha TEXT NOT NULL CHECK (conflict_sha <> ''),
        conflicting_files TEXT NOT NULL CHECK (json_valid(conflicting_files)),
        remaining_picks TEXT NOT NULL CHECK (json_valid(remaining_picks)),
        details TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details)),
        worktree_path TEXT NOT NULL CHECK (worktree_path <> ''),
        worktree_head TEXT NOT NULL CHECK (worktree_head <> ''),
        worktree_fingerprint TEXT NOT NULL CHECK (worktree_fingerprint <> ''),
        state TEXT NOT NULL CHECK (state IN ('open', 'continued', 'aborted', 'failed')),
        continued_by TEXT REFERENCES actions (id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        closed_at TEXT,
        PRIMARY KEY (action_id, repository_id),
        CHECK ((state = 'open') = (closed_at IS NULL)),
        CHECK ((state = 'continued') = (continued_by IS NOT NULL)),
        CHECK (continued_by IS NOT action_id)
      ) STRICT;

      -- One open conflict per kept worktree: a continue that conflicts again closes the first.
      CREATE UNIQUE INDEX action_conflicts_open_worktree ON action_conflicts (worktree_path)
        WHERE state = 'open';
      CREATE INDEX action_conflicts_state ON action_conflicts (state);

      CREATE TRIGGER action_conflicts_kept BEFORE DELETE ON action_conflicts
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;
      CREATE TRIGGER action_conflicts_not_replaced BEFORE INSERT ON action_conflicts
        WHEN EXISTS (SELECT 1 FROM action_conflicts
          WHERE action_id = NEW.action_id AND repository_id = NEW.repository_id)
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;
      -- Only a run that is stopping on the conflict, or has, records one; and it starts open.
      CREATE TRIGGER action_conflicts_from_a_run BEFORE INSERT ON action_conflicts
        WHEN NEW.state <> 'open' OR NOT EXISTS (SELECT 1 FROM actions
          WHERE id = NEW.action_id AND state IN ('running', 'conflict'))
        BEGIN SELECT RAISE(ABORT, 'a conflict is recorded open, by its running action'); END;
      -- What the conflict was stays as recorded: an abort by an agent compares against it.
      CREATE TRIGGER action_conflicts_unchanged BEFORE UPDATE ON action_conflicts
        WHEN NEW.action_id IS NOT OLD.action_id OR NEW.repository_id IS NOT OLD.repository_id
          OR NEW.feature_id IS NOT OLD.feature_id OR NEW.environment IS NOT OLD.environment
          OR NEW.environment_branch IS NOT OLD.environment_branch
          OR NEW.environment_sha IS NOT OLD.environment_sha
          OR NEW.copy_branch IS NOT OLD.copy_branch OR NEW.copy_sha IS NOT OLD.copy_sha
          OR NEW.source_branch IS NOT OLD.source_branch OR NEW.conflict_sha IS NOT OLD.conflict_sha
          OR NEW.conflicting_files IS NOT OLD.conflicting_files
          OR NEW.remaining_picks IS NOT OLD.remaining_picks OR NEW.details IS NOT OLD.details
          OR NEW.worktree_path IS NOT OLD.worktree_path
          OR NEW.worktree_head IS NOT OLD.worktree_head
          OR NEW.worktree_fingerprint IS NOT OLD.worktree_fingerprint
          OR NEW.created_at IS NOT OLD.created_at
        BEGIN SELECT RAISE(ABORT, 'a conflict record never changes what it was'); END;
      CREATE TRIGGER action_conflicts_closed_once BEFORE UPDATE ON action_conflicts
        WHEN OLD.state <> 'open' AND (NEW.state IS NOT OLD.state
          OR NEW.continued_by IS NOT OLD.continued_by OR NEW.closed_at IS NOT OLD.closed_at)
        BEGIN SELECT RAISE(ABORT, 'a conflict leaves open only once'); END;

      -- A kept worktree belongs to an open record: its action can't end until the record is closed,
      -- earlier in the same transaction or before.
      CREATE TRIGGER actions_open_conflicts_kept BEFORE UPDATE OF state ON actions
        WHEN NEW.state IS NOT OLD.state AND OLD.state IN ('running', 'conflict')
          AND NEW.state IN ('succeeded', 'failed', 'aborted', 'continued')
          AND EXISTS (SELECT 1 FROM action_conflicts
            WHERE action_id = NEW.id AND state = 'open')
        BEGIN SELECT RAISE(ABORT, 'an action with an open conflict can''t end'); END;
      -- How a conflict ends follows its parts: continued if one was, aborted if all were, else failed.
      CREATE TRIGGER actions_conflict_settled BEFORE UPDATE OF state ON actions
        WHEN OLD.state = 'conflict' AND NEW.state IN ('continued', 'aborted', 'failed')
          AND NOT EXISTS (SELECT 1 FROM action_conflicts
            WHERE action_id = NEW.id AND state = 'open')
          AND NOT (
          (NEW.state = 'continued' AND EXISTS (SELECT 1 FROM action_conflicts
            WHERE action_id = NEW.id AND state = 'continued'))
          OR (NEW.state = 'aborted' AND EXISTS (SELECT 1 FROM action_conflicts
              WHERE action_id = NEW.id)
            AND NOT EXISTS (SELECT 1 FROM action_conflicts
              WHERE action_id = NEW.id AND state <> 'aborted'))
          OR (NEW.state = 'failed' AND NOT EXISTS (SELECT 1 FROM action_conflicts
              WHERE action_id = NEW.id AND state = 'continued')
            AND (NOT EXISTS (SELECT 1 FROM action_conflicts WHERE action_id = NEW.id)
              OR EXISTS (SELECT 1 FROM action_conflicts
                WHERE action_id = NEW.id AND state <> 'aborted')))
        )
        BEGIN SELECT RAISE(ABORT, 'a conflict ends as its parts did'); END;
    `);
    // Every action and log row came across; anything else would be a broken history.
    const orphans = [
      ...database.prepare("PRAGMA foreign_key_check(actions)").all(),
      ...database.prepare("PRAGMA foreign_key_check(action_activity)").all(),
    ];
    if (orphans.length > 0) {
      throw new Error(`The action tables lost ${orphans.length} reference(s) while rebuilding.`);
    }
  },
};
