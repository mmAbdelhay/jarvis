import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Action, ActionPlan } from "@jarvis/core/tracker";

import { createTestDatabase, type TestDatabase } from "../__fixtures__/test-database.js";
import { ConflictError } from "@jarvis/core/tracker";

import {
  abortedOutcome,
  closeActionConflict,
  getActionConflict,
  insertActionConflict,
  KEPT_TO_CONTINUE,
  listActionConflicts,
  listKeptWorktreeNames,
  listOpenActionConflicts,
  settleConflictedAction,
  type NewActionConflict,
} from "./action-conflicts.js";
import { insertAction, insertPlan, transitionAction } from "./actions.js";

const at = "2026-11-11T09:00:00.000Z";
const later = "2026-11-11T09:05:00.000Z";

const planFor = (id: string): ActionPlan => ({
  planId: `plan-${id}`,
  kind: "send-to-environment",
  target: { featureId: "F-0001", environment: "dev" },
  state: "confirmed",
  steps: [],
  accounts: [],
  expectedConflicts: [],
  guard: [],
  refused: false,
  needsGuardOverride: false,
  preconditions: [],
  requestedBy: { type: "user" },
  createdAt: at,
  expiresAt: later,
});

const approved = (id: string): Action => ({
  actionId: id,
  planId: `plan-${id}`,
  kind: "send-to-environment",
  state: "approved",
  requestedBy: { type: "user" },
  confirmedBy: { type: "user" },
  approvedBy: "user",
  needsGuardOverride: false,
  guardOverriddenAt: null,
  createdAt: at,
  updatedAt: at,
  approvalExpiresAt: null,
  decidedAt: at,
  startedAt: null,
  finishedAt: null,
  outcome: null,
  prePushShas: [],
  error: null,
});

const conflict = (
  actionId: string,
  changes: Partial<NewActionConflict> = {},
): NewActionConflict => ({
  actionId,
  repositoryId: "repo-1",
  featureId: "F-0001",
  environment: "dev",
  environmentBranch: "dev",
  environmentSha: "a".repeat(40),
  copyBranch: "fix-x--dev",
  copySha: null,
  sourceBranch: "fix-x",
  conflictSha: "b".repeat(40),
  conflictingFiles: ["shared.txt", "docs/notes.md"],
  remainingPicks: [{ sha: "c".repeat(40), subject: "Second fix" }],
  details: { title: "Fix the x bug → dev", body: "Sends F-0001." },
  worktreePath: `/data/worktrees/${actionId}-repo-1`,
  worktreeHead: "d".repeat(40),
  worktreeFingerprint: "e".repeat(64),
  createdAt: at,
  ...changes,
});

describe("action conflict store", () => {
  let store: TestDatabase;

  // An action that ran and stopped on a conflict, as a send's run leaves it.
  const runAction = (id: string) => {
    insertPlan(store.database, planFor(id));
    insertAction(store.database, approved(id));
    transitionAction(store.database, id, "approved", "running", at, { startedAt: at });
  };

  beforeEach(async () => {
    store = await createTestDatabase();
    runAction("action-1");
    runAction("action-2");
  });

  afterEach(async () => {
    await store.close();
  });

  it("stores a conflict open, with every field a continue needs, and reads it back", () => {
    const stored = insertActionConflict(store.database, conflict("action-1"));

    expect(stored).toEqual({
      ...conflict("action-1"),
      state: "open",
      continuedBy: null,
      closedAt: null,
    });
    expect(getActionConflict(store.database, "action-1", "repo-1")).toEqual(stored);
    expect(getActionConflict(store.database, "action-1", "repo-2")).toBeUndefined();
  });

  it("keeps one record per repo part, and lists the parts of an action oldest first", () => {
    insertActionConflict(store.database, conflict("action-1", { createdAt: later }));
    transitionAction(store.database, "action-1", "running", "conflict", later);
    // A later part of the same run conflicts too: its action is already in `conflict`.
    insertActionConflict(
      store.database,
      conflict("action-1", {
        repositoryId: "repo-0",
        worktreePath: "/data/worktrees/action-1-repo-0",
        createdAt: at,
      }),
    );

    expect(
      listActionConflicts(store.database, "action-1").map((each) => each.repositoryId),
    ).toEqual(["repo-0", "repo-1"]);
    expect(() => insertActionConflict(store.database, conflict("action-1"))).toThrow(
      /history is kept/u,
    );
  });

  it("refuses a conflict for an action that is not running or in conflict", () => {
    insertPlan(store.database, planFor("action-3"));
    insertAction(store.database, approved("action-3"));
    transitionAction(store.database, "action-2", "running", "succeeded", later);

    for (const actionId of ["action-2", "action-3", "missing"]) {
      expect(() => insertActionConflict(store.database, conflict(actionId)), actionId).toThrow(
        /recorded open, by its running action/u,
      );
    }
  });

  it("closes a conflict once, whoever comes second loses", () => {
    insertActionConflict(store.database, conflict("action-1"));

    const aborted = closeActionConflict(store.database, "action-1", "repo-1", {
      state: "aborted",
      at: later,
    });

    expect(aborted).toMatchObject({ state: "aborted", closedAt: later, continuedBy: null });
    expect(() =>
      closeActionConflict(store.database, "action-1", "repo-1", {
        state: "continued",
        at: later,
        continuedBy: "action-2",
      }),
    ).toThrow(new ConflictError("That conflict of action action-1 is already aborted."));
    expect(() =>
      closeActionConflict(store.database, "action-1", "repo-9", { state: "failed", at: later }),
    ).toThrow(ConflictError);
  });

  it("records which action continued a conflict", () => {
    insertActionConflict(store.database, conflict("action-1"));

    expect(
      closeActionConflict(store.database, "action-1", "repo-1", {
        state: "continued",
        at: later,
        continuedBy: "action-2",
      }),
    ).toMatchObject({ state: "continued", continuedBy: "action-2", closedAt: later });
  });

  it("lists only open conflicts, and the worktrees they keep", () => {
    insertActionConflict(store.database, conflict("action-1"));
    insertActionConflict(
      store.database,
      conflict("action-2", { worktreePath: "/data/worktrees/action-2-repo-1" }),
    );
    closeActionConflict(store.database, "action-2", "repo-1", { state: "aborted", at: later });

    expect(listOpenActionConflicts(store.database).map(({ actionId }) => actionId)).toEqual([
      "action-1",
    ]);
    expect(listKeptWorktreeNames(store.database)).toEqual(["action-1-repo-1"]);
  });

  it("lets a continue that conflicts again keep the same worktree once the first is closed", () => {
    insertActionConflict(store.database, conflict("action-1"));
    const shared = conflict("action-2", { worktreePath: "/data/worktrees/action-1-repo-1" });

    expect(() => insertActionConflict(store.database, shared)).toThrow(/UNIQUE/u);
    closeActionConflict(store.database, "action-1", "repo-1", {
      state: "continued",
      at: later,
      continuedBy: "action-2",
    });
    insertActionConflict(store.database, shared);
    expect(listKeptWorktreeNames(store.database)).toEqual(["action-1-repo-1"]);
  });

  it("names kept worktrees by their name, whatever directory spelling the record has", () => {
    insertActionConflict(
      store.database,
      conflict("action-1", { worktreePath: "/real/data/worktrees/action-1-repo-1" }),
    );
    expect(listKeptWorktreeNames(store.database)).toEqual(["action-1-repo-1"]);
  });

  describe("settleConflictedAction", () => {
    const twoParts = (actionId: string) => {
      insertActionConflict(store.database, conflict(actionId));
      insertActionConflict(
        store.database,
        conflict(actionId, {
          repositoryId: "repo-2",
          worktreePath: `/data/worktrees/${actionId}-repo-2`,
        }),
      );
      transitionAction(store.database, actionId, "running", "conflict", at);
    };

    it("refuses while a part is open, and the store refuses ending the action around it", () => {
      twoParts("action-1");
      closeActionConflict(store.database, "action-1", "repo-1", { state: "aborted", at });

      expect(() => settleConflictedAction(store.database, "action-1", later)).toThrow(
        new ConflictError("Action action-1 still has a conflict to continue or abort."),
      );
      expect(() =>
        transitionAction(store.database, "action-1", "conflict", "aborted", later),
      ).toThrow(/an action with an open conflict can't end/u);
    });

    it("ends continued when a part was continued, with the end time", () => {
      twoParts("action-1");
      closeActionConflict(store.database, "action-1", "repo-1", { state: "aborted", at });
      closeActionConflict(store.database, "action-1", "repo-2", {
        state: "continued",
        at,
        continuedBy: "action-2",
      });

      expect(settleConflictedAction(store.database, "action-1", later)).toMatchObject({
        state: "continued",
        finishedAt: later,
      });
    });

    it("ends aborted when every part was aborted, failed otherwise", () => {
      twoParts("action-1");
      twoParts("action-2");
      for (const repositoryId of ["repo-1", "repo-2"]) {
        closeActionConflict(store.database, "action-1", repositoryId, { state: "aborted", at });
      }
      closeActionConflict(store.database, "action-2", "repo-1", { state: "aborted", at });
      closeActionConflict(store.database, "action-2", "repo-2", { state: "failed", at });

      expect(settleConflictedAction(store.database, "action-1", later).state).toBe("aborted");
      expect(settleConflictedAction(store.database, "action-2", later).state).toBe("failed");
    });
  });

  describe("abortedOutcome", () => {
    const details = ["backend: conflict: cherry-picking …"];

    it("rewords a summary that still offers to continue, keeping the details", () => {
      expect(
        abortedOutcome({
          outcome: {
            summary: `Sending F-0001 to dev: 1 of 2 repos stopped on a conflict${KEPT_TO_CONTINUE}`,
            details,
          },
        }),
      ).toEqual({
        summary:
          "Sending F-0001 to dev: 1 of 2 repos stopped on a conflict; aborted, nothing of it was pushed.",
        details,
      });
    });

    it("adds the abort to any other summary, and stands in for a missing outcome", () => {
      expect(abortedOutcome({ outcome: { summary: "Stopped.", details } }).summary).toBe(
        "Stopped. The conflict was aborted; nothing of it was pushed.",
      );
      expect(abortedOutcome({ outcome: null })).toEqual({
        summary: "Stopped on a conflict. The conflict was aborted; nothing of it was pushed.",
        details: [],
      });
    });
  });
});
