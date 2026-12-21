import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import type {
  Action,
  ActionApprover,
  ActionKind,
  ActionOutcome,
  ActionPlan,
  ActionPlanState,
  ActionPrePushSha,
  ActionRequester,
  ActionState,
  ActionStep,
  ActivityEntry,
} from "@jarvis/core/tracker";

import {
  assertTransition,
  IllegalActionTransitionError,
  INITIAL_ACTION_STATES,
} from "@jarvis/core/tracker";

import { inTransaction } from "./transaction.js";

/** The plan fields kept as one JSON document. */
type PlanBody = Pick<
  ActionPlan,
  | "steps"
  | "accounts"
  | "expectedConflicts"
  | "guard"
  | "refused"
  | "needsGuardOverride"
  | "preconditions"
  | "executorData"
>;

const parseJson = <Value>(text: unknown, fallback: Value): Value => {
  if (typeof text !== "string") {
    return fallback;
  }
  try {
    return JSON.parse(text) as Value;
  } catch {
    return fallback;
  }
};

const optionalText = (value: unknown): string | null => (typeof value === "string" ? value : null);

const toPlan = (row: Record<string, unknown>): ActionPlan => {
  const body = parseJson<PlanBody>(row.body, {
    steps: [],
    accounts: [],
    expectedConflicts: [],
    guard: [],
    refused: true,
    needsGuardOverride: false,
    preconditions: [],
  });
  return {
    planId: String(row.id),
    kind: String(row.kind) as ActionKind,
    target: parseJson(row.target, {}),
    state: String(row.state) as ActionPlanState,
    steps: body.steps,
    accounts: body.accounts,
    expectedConflicts: body.expectedConflicts,
    guard: body.guard,
    refused: body.refused,
    needsGuardOverride: body.needsGuardOverride,
    preconditions: body.preconditions,
    ...(body.executorData === undefined ? {} : { executorData: body.executorData }),
    requestedBy: parseJson<ActionRequester>(row.requested_by, { type: "user" }),
    createdAt: String(row.created_at),
    expiresAt: String(row.expires_at),
  };
};

const toAction = (row: Record<string, unknown>): Action => ({
  actionId: String(row.id),
  planId: String(row.plan_id),
  kind: String(row.kind) as ActionKind,
  state: String(row.state) as ActionState,
  requestedBy: parseJson<ActionRequester>(row.requested_by, { type: "user" }),
  confirmedBy: parseJson<ActionRequester>(row.confirmed_by, { type: "user" }),
  approvedBy: optionalText(row.approved_by) as ActionApprover | null,
  needsGuardOverride: row.needs_guard_override === 1,
  guardOverriddenAt: optionalText(row.guard_overridden_at),
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
  approvalExpiresAt: optionalText(row.approval_expires_at),
  decidedAt: optionalText(row.decided_at),
  startedAt: optionalText(row.started_at),
  finishedAt: optionalText(row.finished_at),
  outcome: parseJson<ActionOutcome | null>(row.outcome, null),
  prePushShas: parseJson<ActionPrePushSha[]>(row.pre_push_shas, []),
  error: optionalText(row.error),
});

const toActivity = (row: Record<string, unknown>): ActivityEntry => ({
  id: Number(row.id),
  actionId: String(row.action_id),
  planId: String(row.plan_id),
  kind: String(row.kind) as ActionKind,
  at: String(row.at),
  fromState: optionalText(row.from_state) as ActionState | null,
  toState: String(row.to_state) as ActionState,
  requestedBy: parseJson<ActionRequester>(row.requested_by, { type: "user" }),
  confirmedBy: parseJson<ActionRequester>(row.confirmed_by, { type: "user" }),
  approvedBy: optionalText(row.approved_by) as ActionApprover | null,
  steps: parseJson<Partial<PlanBody>>(row.body, {}).steps ?? ([] as ActionStep[]),
  outcome: parseJson<ActionOutcome | null>(row.outcome, null),
  prePushShas: parseJson<ActionPrePushSha[]>(row.pre_push_shas, []),
  error: optionalText(row.error),
});

const json = (value: unknown): string | null => (value === null ? null : JSON.stringify(value));

export const insertPlan = (database: DatabaseSync, plan: ActionPlan): void => {
  const body: PlanBody = {
    steps: plan.steps,
    accounts: plan.accounts,
    expectedConflicts: plan.expectedConflicts,
    guard: plan.guard,
    refused: plan.refused,
    needsGuardOverride: plan.needsGuardOverride,
    preconditions: plan.preconditions,
    ...(plan.executorData === undefined ? {} : { executorData: plan.executorData }),
  };
  database
    .prepare(
      `INSERT INTO action_plans (id, kind, target, body, requested_by, state, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      plan.planId,
      plan.kind,
      JSON.stringify(plan.target),
      JSON.stringify(body),
      JSON.stringify(plan.requestedBy),
      plan.state,
      plan.createdAt,
      plan.expiresAt,
    );
};

export const getPlan = (database: DatabaseSync, id: string): ActionPlan | undefined => {
  const row = database.prepare("SELECT * FROM action_plans WHERE id = ?").get(id);
  return row === undefined ? undefined : toPlan(row);
};

/** Moves a plan out of `planned`; false when it already left it. */
export const closePlan = (
  database: DatabaseSync,
  id: string,
  state: Exclude<ActionPlanState, "planned">,
): boolean =>
  database
    .prepare(`UPDATE action_plans SET state = ? WHERE id = ? AND state = 'planned'`)
    .run(state, id).changes === 1;

export const getAction = (database: DatabaseSync, id: string): Action | undefined => {
  const row = database.prepare("SELECT * FROM actions WHERE id = ?").get(id);
  return row === undefined ? undefined : toAction(row);
};

export const getActionForPlan = (database: DatabaseSync, planId: string): Action | undefined => {
  const row = database.prepare("SELECT * FROM actions WHERE plan_id = ?").get(planId);
  return row === undefined ? undefined : toAction(row);
};

/** Newest first. */
export const listActions = (database: DatabaseSync, state?: ActionState): Action[] => {
  const rows =
    state === undefined
      ? database.prepare("SELECT * FROM actions ORDER BY created_at DESC, rowid DESC").all()
      : database
          .prepare("SELECT * FROM actions WHERE state = ? ORDER BY created_at DESC, rowid DESC")
          .all(state);
  return rows.map(toAction);
};

/** Awaiting approval past their expiry at `now`. */
export const listOverdueApprovals = (database: DatabaseSync, now: string): Action[] =>
  database
    .prepare(
      `SELECT * FROM actions WHERE state = 'awaiting-approval' AND approval_expires_at <= ?
        ORDER BY created_at, rowid`,
    )
    .all(now)
    .map(toAction);

const appendActivity = (database: DatabaseSync, from: ActionState | null, action: Action): void => {
  database
    .prepare(
      `INSERT INTO action_activity (action_id, at, from_state, to_state, approved_by, outcome,
          pre_push_shas, error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      action.actionId,
      action.updatedAt,
      from,
      action.state,
      action.approvedBy,
      json(action.outcome),
      JSON.stringify(action.prePushShas),
      action.error,
    );
};

/** Stores a new action in one of its starting states and logs it. */
export const insertAction = (database: DatabaseSync, action: Action): Action =>
  inTransaction(database, () => {
    if (!INITIAL_ACTION_STATES.includes(action.state)) {
      throw new Error(`An action can't start ${action.state}.`);
    }
    database
      .prepare(
        `INSERT INTO actions (id, plan_id, kind, state, requested_by, confirmed_by, approved_by,
            needs_guard_override, guard_overridden_at, created_at, updated_at, approval_expires_at,
            decided_at, started_at, finished_at, outcome, pre_push_shas, error)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        action.actionId,
        action.planId,
        action.kind,
        action.state,
        JSON.stringify(action.requestedBy),
        JSON.stringify(action.confirmedBy),
        action.approvedBy,
        action.needsGuardOverride ? 1 : 0,
        action.guardOverriddenAt,
        action.createdAt,
        action.updatedAt,
        action.approvalExpiresAt,
        action.decidedAt,
        action.startedAt,
        action.finishedAt,
        json(action.outcome),
        JSON.stringify(action.prePushShas),
        action.error,
      );
    appendActivity(database, null, action);
    return action;
  });

/** Fields a state change may set beside the state itself. */
export interface ActionChanges {
  approvedBy?: ActionApprover;
  guardOverriddenAt?: string;
  decidedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  outcome?: ActionOutcome;
  prePushShas?: ActionPrePushSha[];
  error?: string;
}

const COLUMNS: Record<keyof ActionChanges, string> = {
  approvedBy: "approved_by",
  guardOverriddenAt: "guard_overridden_at",
  decidedAt: "decided_at",
  startedAt: "started_at",
  finishedAt: "finished_at",
  outcome: "outcome",
  prePushShas: "pre_push_shas",
  error: "error",
};

/**
 * Moves an action from `from` to `to` and logs it, only if it is still in `from`: two callers racing
 * (an approve and a reject) can't both win. Throws IllegalActionTransitionError otherwise.
 */
export const transitionAction = (
  database: DatabaseSync,
  id: string,
  from: ActionState,
  to: ActionState,
  at: string,
  changes: ActionChanges = {},
): Action =>
  inTransaction(database, () => {
    assertTransition(from, to);
    const assignments = ["state = ?", "updated_at = ?", "approval_expires_at = NULL"];
    const values: SQLInputValue[] = [to, at];
    for (const [key, value] of Object.entries(changes) as Array<[keyof ActionChanges, unknown]>) {
      if (value !== undefined) {
        assignments.push(`${COLUMNS[key]} = ?`);
        values.push(typeof value === "string" ? value : JSON.stringify(value));
      }
    }
    const result = database
      .prepare(`UPDATE actions SET ${assignments.join(", ")} WHERE id = ? AND state = ?`)
      .run(...values, id, from);
    const action = getAction(database, id);
    if (result.changes !== 1 || action === undefined) {
      throw new IllegalActionTransitionError(action?.state ?? from, to);
    }
    appendActivity(database, from, action);
    return action;
  });

/**
 * Logs something that happened to an action without changing its state, e.g. one part's conflict
 * aborted while another is still open: an entry from its state to the same state, with `outcome`.
 */
export const logActionEvent = (
  database: DatabaseSync,
  id: string,
  at: string,
  outcome: ActionOutcome,
): void => {
  const action = getAction(database, id);
  if (action === undefined) {
    throw new Error(`No action ${id} to log.`);
  }
  appendActivity(database, action.state, { ...action, updatedAt: at, outcome });
};

/**
 * Adds a branch a running action just changed to its `prePushShas`, so the entry its run ends
 * with lists it (e.g. each branch a delete removed, with its last SHA). Only while running.
 */
export const appendPrePushSha = (
  database: DatabaseSync,
  id: string,
  entry: ActionPrePushSha,
): Action =>
  inTransaction(database, () => {
    const action = getAction(database, id);
    if (action?.state !== "running") {
      throw new Error(`Action ${id} isn't running, so nothing is added to what it changed.`);
    }
    database
      .prepare(`UPDATE actions SET pre_push_shas = ? WHERE id = ? AND state = 'running'`)
      .run(JSON.stringify([...action.prePushShas, entry]), id);
    return { ...action, prePushShas: [...action.prePushShas, entry] };
  });

/** Oldest first; `since` keeps entries at or after it (ISO 8601). */
export const listActivity = (database: DatabaseSync, since?: string): ActivityEntry[] => {
  const select = `SELECT activity.*, actions.plan_id, actions.kind, actions.requested_by,
      actions.confirmed_by, action_plans.body
    FROM action_activity AS activity
    JOIN actions ON actions.id = activity.action_id
    JOIN action_plans ON action_plans.id = actions.plan_id`;
  const rows =
    since === undefined
      ? database.prepare(`${select} ORDER BY activity.id`).all()
      : database.prepare(`${select} WHERE activity.at >= ? ORDER BY activity.id`).all(since);
  return rows.map(toActivity);
};
