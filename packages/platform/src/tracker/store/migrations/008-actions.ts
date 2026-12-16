import type { Migration } from "../migration-runner.js";

const actionStates = `'awaiting-approval', 'approved', 'running', 'succeeded', 'failed', 'rejected',
  'expired'`;
const modes = "'self', 'user'";
// States in which no one has approved the action.
const undecidedStates = "'awaiting-approval', 'rejected', 'expired'";

/**
 * Write actions: plans, the actions confirmed from them, the activity log, and the approval-mode
 * overrides (docs/05 "Confirmation model", spec 017). Kinds aren't checked here, so a new kind needs
 * no migration. Plans, actions and activity are history: nothing deletes them, and they keep plain
 * repo ids rather than foreign keys so removing a repo keeps its log.
 */
export const actionsMigration: Migration = {
  version: 8,
  name: "actions",
  up: (database) => {
    database.exec(`
      -- Steps, accounts, conflicts, guard results and preconditions as one JSON document.
      CREATE TABLE action_plans (
        id TEXT PRIMARY KEY CHECK (id <> ''),
        kind TEXT NOT NULL CHECK (kind <> ''),
        target TEXT NOT NULL CHECK (json_valid(target)),
        body TEXT NOT NULL CHECK (json_valid(body)),
        requested_by TEXT NOT NULL CHECK (json_valid(requested_by)),
        state TEXT NOT NULL CHECK (state IN ('planned', 'confirmed', 'expired')),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      ) STRICT;

      -- One action per plan: a plan is confirmed once.
      CREATE TABLE actions (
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

      CREATE INDEX actions_state ON actions (state);

      -- Append-only: one row per state change, with what the action was at that moment.
      CREATE TABLE action_activity (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action_id TEXT NOT NULL REFERENCES actions (id) ON DELETE RESTRICT,
        at TEXT NOT NULL,
        from_state TEXT CHECK (from_state IN (${actionStates})),
        to_state TEXT NOT NULL CHECK (to_state IN (${actionStates})),
        approved_by TEXT CHECK (approved_by IN (${modes})),
        outcome TEXT CHECK (outcome IS NULL OR json_valid(outcome)),
        pre_push_shas TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pre_push_shas)),
        error TEXT
      ) STRICT;

      CREATE INDEX action_activity_action ON action_activity (action_id);
      CREATE INDEX action_activity_at ON action_activity (at);

      -- The log is the user's record of what ran on GitHub, so the store refuses to lose any of it.
      CREATE TRIGGER action_plans_kept BEFORE DELETE ON action_plans
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;
      CREATE TRIGGER actions_kept BEFORE DELETE ON actions
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;
      CREATE TRIGGER action_activity_kept BEFORE DELETE ON action_activity
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;
      CREATE TRIGGER action_activity_unchanged BEFORE UPDATE ON action_activity
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;

      -- REPLACE deletes without firing delete triggers, so an insert over an existing row is refused.
      CREATE TRIGGER action_plans_not_replaced BEFORE INSERT ON action_plans
        WHEN EXISTS (SELECT 1 FROM action_plans WHERE id = NEW.id)
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;
      CREATE TRIGGER actions_not_replaced BEFORE INSERT ON actions
        WHEN EXISTS (SELECT 1 FROM actions WHERE id = NEW.id OR plan_id = NEW.plan_id)
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;
      CREATE TRIGGER action_activity_not_replaced BEFORE INSERT ON action_activity
        WHEN EXISTS (SELECT 1 FROM action_activity WHERE id = NEW.id)
        BEGIN SELECT RAISE(ABORT, 'action history is kept'); END;

      -- A plan is what the user saw before confirming: only its state changes, and only once.
      CREATE TRIGGER action_plans_unchanged BEFORE UPDATE ON action_plans
        WHEN NEW.id IS NOT OLD.id OR NEW.kind IS NOT OLD.kind OR NEW.target IS NOT OLD.target
          OR NEW.body IS NOT OLD.body OR NEW.requested_by IS NOT OLD.requested_by
          OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at
        BEGIN SELECT RAISE(ABORT, 'a plan never changes once made'); END;
      CREATE TRIGGER action_plans_closed_once BEFORE UPDATE OF state ON action_plans
        WHEN NEW.state IS NOT OLD.state AND OLD.state <> 'planned'
        BEGIN SELECT RAISE(ABORT, 'a plan leaves planned only once'); END;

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
          OR (OLD.state = 'running' AND NEW.state IN ('succeeded', 'failed'))
        )
        BEGIN SELECT RAISE(ABORT, 'an action can''t move between those states'); END;

      CREATE TABLE repository_approval_modes (
        repository_id TEXT PRIMARY KEY REFERENCES repositories (id) ON DELETE CASCADE,
        mode TEXT NOT NULL CHECK (mode IN (${modes}))
      ) STRICT;

      CREATE TABLE action_kind_approval_modes (
        kind TEXT PRIMARY KEY CHECK (kind <> ''),
        mode TEXT NOT NULL CHECK (mode IN (${modes}))
      ) STRICT;
    `);
  },
};
