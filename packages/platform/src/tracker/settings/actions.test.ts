import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Action, ActionPlan } from "@jarvis/core/tracker";

import { createTestDatabase, type TestDatabase } from "../__fixtures__/test-database.js";
import { IllegalActionTransitionError } from "@jarvis/core/tracker";

import {
  closePlan,
  getAction,
  getActionForPlan,
  getPlan,
  insertAction,
  insertPlan,
  listActions,
  listActivity,
  listOverdueApprovals,
  transitionAction,
} from "./actions.js";

const at = "2026-11-10T09:00:00.000Z";
const later = "2026-11-10T09:05:00.000Z";

const plan: ActionPlan = {
  planId: "plan-1",
  kind: "test-noop",
  target: { repositoryId: "repo-1", branch: "feature/login" },
  state: "planned",
  steps: [{ kind: "note", detail: "A test action: nothing will change." }],
  accounts: [
    {
      repositoryId: "repo-1",
      githubLogin: "jane-work",
      commitName: "Jane Doe",
      commitEmail: "jane@company.example",
    },
  ],
  expectedConflicts: [],
  guard: [],
  refused: false,
  needsGuardOverride: false,
  preconditions: [{ repositoryId: "repo-1", branch: "feature/login", sha: "1".repeat(40) }],
  requestedBy: { type: "agent", name: "claude" },
  createdAt: at,
  expiresAt: "2026-11-10T09:30:00.000Z",
};

const action = (changes: Partial<Action> = {}): Action => ({
  actionId: "action-1",
  planId: "plan-1",
  kind: "test-noop",
  state: "awaiting-approval",
  requestedBy: { type: "agent", name: "claude" },
  confirmedBy: { type: "agent", name: "claude" },
  approvedBy: null,
  needsGuardOverride: false,
  guardOverriddenAt: null,
  createdAt: at,
  updatedAt: at,
  approvalExpiresAt: "2026-11-11T09:00:00.000Z",
  decidedAt: null,
  startedAt: null,
  finishedAt: null,
  outcome: null,
  prePushShas: [],
  error: null,
  ...changes,
});

describe("action store", () => {
  let store: TestDatabase;

  beforeEach(async () => {
    store = await createTestDatabase();
    insertPlan(store.database, plan);
  });

  afterEach(async () => {
    await store.close();
  });

  it("keeps a plan as it was made", () => {
    expect(getPlan(store.database, "plan-1")).toEqual(plan);
    expect(getPlan(store.database, "missing")).toBeUndefined();
  });

  it("closes a plan once", () => {
    expect(closePlan(store.database, "plan-1", "confirmed")).toBe(true);
    expect(closePlan(store.database, "plan-1", "expired")).toBe(false);
    expect(getPlan(store.database, "plan-1")?.state).toBe("confirmed");
  });

  it("stores an action and logs its creation", () => {
    insertAction(store.database, action());

    expect(getAction(store.database, "action-1")).toEqual(action());
    expect(getActionForPlan(store.database, "plan-1")?.actionId).toBe("action-1");
    expect(listActivity(store.database)).toEqual([
      {
        id: 1,
        actionId: "action-1",
        planId: "plan-1",
        kind: "test-noop",
        at,
        fromState: null,
        toState: "awaiting-approval",
        requestedBy: { type: "agent", name: "claude" },
        confirmedBy: { type: "agent", name: "claude" },
        approvedBy: null,
        steps: plan.steps,
        outcome: null,
        prePushShas: [],
        error: null,
      },
    ]);
  });

  it("refuses to start an action in a later state", () => {
    expect(() => insertAction(store.database, action({ state: "running" }))).toThrow(
      "An action can't start running.",
    );
  });

  it("moves an action through its states and logs each change with what it then was", () => {
    insertAction(store.database, action());
    transitionAction(store.database, "action-1", "awaiting-approval", "approved", later, {
      approvedBy: "user",
      decidedAt: later,
    });
    transitionAction(store.database, "action-1", "approved", "running", later, {
      startedAt: later,
      prePushShas: [{ repositoryId: "repo-1", branch: "feature/login", sha: "1".repeat(40) }],
    });
    const finished = transitionAction(store.database, "action-1", "running", "succeeded", later, {
      finishedAt: later,
      outcome: { summary: "Done.", details: ["one"] },
    });

    expect(finished).toMatchObject({
      state: "succeeded",
      approvedBy: "user",
      approvalExpiresAt: null,
      decidedAt: later,
      startedAt: later,
      finishedAt: later,
      updatedAt: later,
      outcome: { summary: "Done.", details: ["one"] },
      prePushShas: [{ repositoryId: "repo-1", branch: "feature/login", sha: "1".repeat(40) }],
    });
    expect(
      listActivity(store.database).map(({ fromState, toState, approvedBy, outcome }) => ({
        fromState,
        toState,
        approvedBy,
        outcome,
      })),
    ).toEqual([
      { fromState: null, toState: "awaiting-approval", approvedBy: null, outcome: null },
      { fromState: "awaiting-approval", toState: "approved", approvedBy: "user", outcome: null },
      { fromState: "approved", toState: "running", approvedBy: "user", outcome: null },
      {
        fromState: "running",
        toState: "succeeded",
        approvedBy: "user",
        outcome: { summary: "Done.", details: ["one"] },
      },
    ]);
  });

  it("refuses an illegal transition and one from a state the action is no longer in", () => {
    insertAction(store.database, action());

    expect(() =>
      transitionAction(store.database, "action-1", "awaiting-approval", "running", later),
    ).toThrow(IllegalActionTransitionError);
    transitionAction(store.database, "action-1", "awaiting-approval", "rejected", later);
    // A late approve after a reject loses: the action is no longer awaiting approval.
    expect(() =>
      transitionAction(store.database, "action-1", "awaiting-approval", "approved", later),
    ).toThrow("An action that is rejected can't become approved.");
    expect(getAction(store.database, "action-1")?.state).toBe("rejected");
    expect(listActivity(store.database)).toHaveLength(2);
  });

  it("lists actions newest first, by state, and the overdue approval requests", () => {
    insertPlan(store.database, { ...plan, planId: "plan-2" });
    insertAction(store.database, action());
    insertAction(
      store.database,
      action({
        actionId: "action-2",
        planId: "plan-2",
        state: "approved",
        approvedBy: "self",
        createdAt: later,
        updatedAt: later,
        approvalExpiresAt: null,
      }),
    );

    expect(listActions(store.database).map(({ actionId }) => actionId)).toEqual([
      "action-2",
      "action-1",
    ]);
    expect(listActions(store.database, "approved").map(({ actionId }) => actionId)).toEqual([
      "action-2",
    ]);
    expect(listOverdueApprovals(store.database, "2026-11-11T08:59:59.999Z")).toEqual([]);
    expect(
      listOverdueApprovals(store.database, "2026-11-11T09:00:00.000Z").map(
        ({ actionId }) => actionId,
      ),
    ).toEqual(["action-1"]);
  });

  it("filters the activity log from a time on", () => {
    insertAction(store.database, action());
    transitionAction(store.database, "action-1", "awaiting-approval", "expired", later, {
      error: "Too late.",
    });

    expect(listActivity(store.database, later)).toMatchObject([
      { fromState: "awaiting-approval", toState: "expired", error: "Too late." },
    ]);
  });
});
