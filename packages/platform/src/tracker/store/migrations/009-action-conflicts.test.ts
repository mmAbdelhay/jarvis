import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getAction, listActivity } from "../../settings/actions.js";
import { openDatabase } from "../database.js";
import { runMigrations } from "../migration-runner.js";

import { trackerMigrations } from "./index.js";

const at = "2026-11-11T09:00:00.000Z";
const later = "2026-11-11T09:05:00.000Z";
const throughEight = trackerMigrations.filter(({ version }) => version <= 8);
const throughNine = trackerMigrations.filter(({ version }) => version <= 9);

const ACTION_TRIGGERS = [
  "action_activity_kept",
  "action_activity_not_replaced",
  "action_activity_unchanged",
  "actions_identity_unchanged",
  "actions_kept",
  "actions_not_replaced",
  "actions_state_machine",
];

const objectsOf = (database: DatabaseSync, type: string, table: string): string[] =>
  database
    .prepare(`SELECT name FROM sqlite_schema WHERE type = ? AND tbl_name = ? ORDER BY name`)
    .all(type, table)
    .map((row) => String(row.name));

describe("action-conflicts migration", () => {
  let root: string;
  let database: DatabaseSync;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tracker-migration-"));
    database = openDatabase(root);
  });

  afterEach(async () => {
    // rm runs even when beforeEach failed before the database opened.
    try {
      database?.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  const insertPlan = (id: string) =>
    database
      .prepare(
        `INSERT INTO action_plans (id, kind, target, body, requested_by, state, created_at, expires_at)
          VALUES (?, 'test-noop', '{}', '{"steps":[]}', '{"type":"user"}', 'confirmed', ?, ?)`,
      )
      .run(id, at, at);

  const insertAction = (
    id: string,
    columns: Record<string, string | number | null> = {},
    planId = `plan-${id}`,
  ) => {
    const values = {
      id,
      plan_id: planId,
      kind: "test-noop",
      state: "running",
      requested_by: '{"type":"agent"}',
      confirmed_by: '{"type":"agent"}',
      approved_by: "user",
      needs_guard_override: 0,
      created_at: at,
      updated_at: at,
      approval_expires_at: null,
      ...columns,
    };
    const names = Object.keys(values);
    database
      .prepare(
        `INSERT INTO actions (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
      )
      .run(...Object.values(values));
  };

  const insertActivity = (actionId: string, from: string | null, to: string) =>
    database
      .prepare(
        `INSERT INTO action_activity (action_id, at, from_state, to_state, approved_by, outcome,
            pre_push_shas, error)
          VALUES (?, ?, ?, ?, 'user', '{"summary":"s","details":["d"]}', '[{"repositoryId":"r","branch":"b","sha":null}]', 'e')`,
      )
      .run(actionId, at, from, to);

  // A version 8 store with history in several states: what users have before 019.
  const seedVersionEight = () => {
    runMigrations(database, throughEight);
    for (const id of ["done", "running", "waiting", "teammate"]) {
      insertPlan(`plan-${id}`);
    }
    insertAction("done", {
      state: "succeeded",
      started_at: at,
      finished_at: later,
      outcome: '{"summary":"ok","details":[]}',
      pre_push_shas: '[{"repositoryId":"r","branch":"b","sha":null}]',
    });
    insertAction("running");
    insertAction("waiting", {
      state: "awaiting-approval",
      approved_by: null,
      approval_expires_at: later,
    });
    insertAction("teammate", {
      state: "succeeded",
      approved_by: "user",
      needs_guard_override: 1,
      guard_overridden_at: at,
    });
    insertActivity("done", null, "approved");
    insertActivity("done", "approved", "running");
    insertActivity("done", "running", "succeeded");
    insertActivity("running", null, "running");
  };

  const conflictValues = (actionId: string, overrides: Record<string, string | null> = {}) => ({
    action_id: actionId,
    repository_id: "repo-1",
    feature_id: "F-0001",
    environment: "dev",
    environment_branch: "dev",
    environment_sha: "a".repeat(40),
    copy_branch: "fix-x--dev",
    copy_sha: null,
    source_branch: "fix-x",
    conflict_sha: "b".repeat(40),
    conflicting_files: '["shared.txt"]',
    remaining_picks: "[]",
    worktree_path: `/data/worktrees/${actionId}-repo-1`,
    worktree_head: "c".repeat(40),
    worktree_fingerprint: "f".repeat(64),
    state: "open",
    created_at: at,
    ...overrides,
  });

  const insertConflict = (actionId: string, overrides: Record<string, string | null> = {}) => {
    const values = conflictValues(actionId, overrides);
    const names = Object.keys(values);
    database
      .prepare(
        `INSERT INTO action_conflicts (${names.join(", ")})
          VALUES (${names.map(() => "?").join(", ")})`,
      )
      .run(...Object.values(values));
  };

  it("keeps every action, log row and plan of a version 8 store, as it was", () => {
    seedVersionEight();
    const actionsBefore = database.prepare("SELECT * FROM actions ORDER BY id").all();
    const activityBefore = database.prepare("SELECT * FROM action_activity ORDER BY id").all();
    const plansBefore = database.prepare("SELECT * FROM action_plans ORDER BY id").all();

    expect(runMigrations(database, throughNine)).toEqual([9]);

    expect(database.prepare("SELECT * FROM actions ORDER BY id").all()).toEqual(actionsBefore);
    expect(database.prepare("SELECT * FROM action_activity ORDER BY id").all()).toEqual(
      activityBefore,
    );
    expect(database.prepare("SELECT * FROM action_plans ORDER BY id").all()).toEqual(plansBefore);
    expect(getAction(database, "done")).toMatchObject({
      state: "succeeded",
      outcome: { summary: "ok", details: [] },
      prePushShas: [{ repositoryId: "r", branch: "b", sha: null }],
    });
    expect(listActivity(database).map(({ toState }) => toState)).toEqual([
      "approved",
      "running",
      "succeeded",
      "running",
    ]);
    // The log goes on numbering after its last row, never reusing an id.
    insertActivity("running", "running", "conflict");
    expect(database.prepare("SELECT max(id) AS id FROM action_activity").get()?.id).toBeGreaterThan(
      Math.max(...activityBefore.map(({ id }) => Number(id))),
    );
    expect(runMigrations(database, throughNine)).toEqual([]);
  });

  it("keeps the tables STRICT, their indexes and every 017 trigger", () => {
    runMigrations(database, trackerMigrations);
    const strict = database.prepare("PRAGMA table_list").all();
    for (const name of ["actions", "action_activity", "action_conflicts"]) {
      expect(strict.find((row) => row.name === name)?.strict, name).toBe(1);
    }
    expect([
      ...objectsOf(database, "trigger", "actions"),
      ...objectsOf(database, "trigger", "action_activity"),
    ]).toEqual(expect.arrayContaining(ACTION_TRIGGERS));
    expect(objectsOf(database, "index", "actions")).toContain("actions_state");
    expect(objectsOf(database, "index", "action_activity")).toEqual(
      expect.arrayContaining(["action_activity_action", "action_activity_at"]),
    );
    expect(objectsOf(database, "trigger", "action_plans")).toEqual([
      "action_plans_closed_once",
      "action_plans_kept",
      "action_plans_not_replaced",
      "action_plans_unchanged",
    ]);
    // No leftover of the rebuild.
    expect(
      database.prepare(`SELECT name FROM sqlite_schema WHERE name LIKE '%_next'`).all(),
    ).toEqual([]);
  });

  it("recreates every 017 trigger with its 008 SQL, the state machine gaining only the new edges", () => {
    const triggerSql = () =>
      new Map(
        database
          .prepare(
            `SELECT name, sql FROM sqlite_schema WHERE type = 'trigger'
              AND tbl_name IN ('actions', 'action_activity')`,
          )
          .all()
          .map((row) => [String(row.name), String(row.sql).replaceAll(/\s+/gu, " ")]),
      );
    runMigrations(database, throughEight);
    const before = triggerSql();
    runMigrations(database, trackerMigrations);
    const after = triggerSql();

    for (const name of ACTION_TRIGGERS.filter((each) => each !== "actions_state_machine")) {
      expect(after.get(name), name).toBe(before.get(name));
    }
    const edges = (from: string, to: string) => `(OLD.state = '${from}' AND NEW.state IN (${to}))`;
    expect(after.get("actions_state_machine")).toBe(
      [
        "CREATE TRIGGER actions_state_machine BEFORE UPDATE OF state ON actions",
        "WHEN NEW.state IS NOT OLD.state AND NOT (",
        edges("awaiting-approval", "'approved', 'rejected', 'expired'"),
        `OR ${edges("approved", "'running', 'expired'")}`,
        `OR ${edges("running", "'succeeded', 'failed', 'conflict'")}`,
        `OR ${edges("conflict", "'continued', 'aborted', 'failed'")}`,
        ") BEGIN SELECT RAISE(ABORT, 'an action can''t move between those states'); END",
      ].join(" "),
    );
    expect([...after.keys()].toSorted()).toEqual(
      [...ACTION_TRIGGERS, "actions_conflict_settled", "actions_open_conflicts_kept"].toSorted(),
    );
  });

  it("still ties the log to its actions and actions to their plans", () => {
    seedVersionEight();
    runMigrations(database, trackerMigrations);

    expect(() => insertActivity("nobody", null, "approved")).toThrow(/FOREIGN KEY/u);
    expect(() => {
      insertAction("lost", {}, "no-such-plan");
    }).toThrow(/FOREIGN KEY/u);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("still refuses to lose, replace or rewrite history", () => {
    seedVersionEight();
    runMigrations(database, trackerMigrations);

    expect(() => {
      database.exec(`DELETE FROM actions WHERE id = 'done'`);
    }).toThrow(/history is kept/u);
    expect(() => {
      database.exec("DELETE FROM action_activity");
    }).toThrow(/history is kept/u);
    expect(() => {
      database.exec(`UPDATE action_activity SET error = 'x'`);
    }).toThrow(/history is kept/u);
    expect(() => {
      insertAction("done");
    }).toThrow(/history is kept/u);
    expect(() => {
      insertAction("other", {}, "plan-done");
    }).toThrow(/history is kept/u);
    const [entry] = database.prepare("SELECT id FROM action_activity ORDER BY id").all();
    expect(() =>
      database
        .prepare(
          `INSERT OR REPLACE INTO action_activity (id, action_id, at, from_state, to_state)
            VALUES (?, 'done', ?, NULL, 'expired')`,
        )
        .run(Number(entry?.id), at),
    ).toThrow(/history is kept/u);
    expect(() => {
      database.exec(`UPDATE actions SET kind = 'other', state = 'succeeded' WHERE id = 'done'`);
    }).toThrow(/never changes what it is/u);
    expect(() => {
      database.exec(`UPDATE actions SET needs_guard_override = 0 WHERE id = 'teammate'`);
    }).toThrow(/never changes what it is/u);
  });

  it("still holds the approval and guard-override CHECKs, now for the new states too", () => {
    runMigrations(database, trackerMigrations);
    insertPlan("plan-a");
    insertPlan("plan-b");
    insertPlan("plan-c");

    expect(() => {
      insertAction("a", { state: "conflict", approved_by: null });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertAction("a", { state: "aborted", needs_guard_override: 1, approved_by: "user" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertAction("a", { state: "conflict", needs_guard_override: 1, approved_by: "self" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertAction("a", { state: "paused" });
    }).toThrow(/CHECK/u);
    insertAction("a", { state: "conflict" });
    insertAction("b", {
      state: "conflict",
      needs_guard_override: 1,
      approved_by: "user",
      guard_overridden_at: at,
    });
    expect(() =>
      database
        .prepare(
          `INSERT INTO action_activity (action_id, at, from_state, to_state) VALUES ('a', ?, 'running', 'stuck')`,
        )
        .run(at),
    ).toThrow(/CHECK/u);
    insertActivity("a", "running", "conflict");
    insertActivity("a", "conflict", "aborted");
  });

  it("moves an action along the old edges and the new conflict ones, never others", () => {
    runMigrations(database, trackerMigrations);
    for (const id of ["a", "b", "c", "d"]) {
      insertPlan(`plan-${id}`);
    }
    insertAction("a");
    insertAction("b");
    insertAction("c", { state: "approved" });
    insertAction("d", { state: "awaiting-approval", approved_by: null, approval_expires_at: at });
    const move = (id: string, state: string) =>
      database.prepare("UPDATE actions SET state = ? WHERE id = ?").run(state, id);
    const refused = /can't move between those states/u;

    move("a", "conflict");
    expect(() => move("a", "running")).toThrow(refused);
    expect(() => move("a", "succeeded")).toThrow(refused);
    // With no part recorded, nothing was aborted or continued: it can only have failed.
    expect(() => move("a", "aborted")).toThrow(/ends as its parts did/u);
    expect(() => move("a", "continued")).toThrow(/ends as its parts did/u);
    move("a", "failed");
    expect(() => move("a", "conflict")).toThrow(refused);
    expect(() => move("a", "aborted")).toThrow(refused);

    move("b", "conflict");
    move("b", "failed");
    expect(() => move("b", "conflict")).toThrow(refused);

    expect(() => move("c", "conflict")).toThrow(refused);
    expect(() => move("c", "aborted")).toThrow(refused);
    move("c", "running");
    move("c", "succeeded");
    expect(() => move("c", "conflict")).toThrow(refused);

    expect(() => move("d", "running")).toThrow(refused);
    database.exec(
      `UPDATE actions SET state = 'rejected', approval_expires_at = NULL WHERE id = 'd'`,
    );
  });

  describe("action_conflicts", () => {
    beforeEach(() => {
      runMigrations(database, trackerMigrations);
      for (const id of ["a", "b", "c"]) {
        insertPlan(`plan-${id}`);
      }
      insertAction("a");
      insertAction("b");
      insertAction("c", { state: "succeeded" });
    });

    it("is recorded open, only by an action that is running or in conflict", () => {
      insertConflict("a");
      expect(() => {
        insertConflict("c");
      }).toThrow(/recorded open, by its running action/u);
      expect(() => {
        insertConflict("b", { state: "aborted", closed_at: at });
      }).toThrow(/recorded open/u);
      expect(() => {
        insertConflict("nobody");
      }).toThrow(/recorded open/u);
    });

    it("never deletes, replaces or rewrites what the conflict was", () => {
      insertConflict("a");

      expect(() => {
        database.exec("DELETE FROM action_conflicts");
      }).toThrow(/history is kept/u);
      expect(() => {
        insertConflict("a");
      }).toThrow(/history is kept/u);
      for (const assignment of [
        `conflicting_files = '[]'`,
        `remaining_picks = '["x"]'`,
        `worktree_path = '/elsewhere'`,
        `worktree_fingerprint = 'other'`,
        `copy_sha = '${"d".repeat(40)}'`,
        `details = '{"title":"x"}'`,
      ]) {
        expect(() => {
          database.exec(`UPDATE action_conflicts SET ${assignment}`);
        }, assignment).toThrow(/never changes what it was/u);
      }
    });

    it("leaves open only once, with a close time, and names who continued it", () => {
      insertConflict("a");
      insertConflict("b", { worktree_path: "/data/worktrees/b" });

      expect(() => {
        database.exec(`UPDATE action_conflicts SET state = 'aborted'`);
      }).toThrow(/CHECK/u);
      expect(() => {
        database.exec(
          `UPDATE action_conflicts SET state = 'continued', closed_at = '${at}' WHERE action_id = 'a'`,
        );
      }).toThrow(/CHECK/u);
      expect(() => {
        database.exec(
          `UPDATE action_conflicts SET state = 'continued', closed_at = '${at}', continued_by = 'a'
            WHERE action_id = 'a'`,
        );
      }).toThrow(/CHECK/u);
      database.exec(
        `UPDATE action_conflicts SET state = 'continued', closed_at = '${at}', continued_by = 'b'
          WHERE action_id = 'a'`,
      );
      expect(() => {
        database.exec(
          `UPDATE action_conflicts SET state = 'open', closed_at = NULL, continued_by = NULL
            WHERE action_id = 'a'`,
        );
      }).toThrow(/leaves open only once/u);
      expect(() => {
        database.exec(`UPDATE action_conflicts SET closed_at = '${later}' WHERE action_id = 'a'`);
      }).toThrow(/leaves open only once/u);
    });

    it("keeps one open conflict per worktree", () => {
      insertConflict("a", { worktree_path: "/data/worktrees/shared" });
      expect(() => {
        insertConflict("b", { worktree_path: "/data/worktrees/shared" });
      }).toThrow(/UNIQUE/u);
      database.exec(
        `UPDATE action_conflicts SET state = 'continued', closed_at = '${at}', continued_by = 'b'`,
      );
      insertConflict("b", { worktree_path: "/data/worktrees/shared" });
    });

    const move = (id: string, state: string) =>
      database.prepare("UPDATE actions SET state = ? WHERE id = ?").run(state, id);
    const close = (id: string, repositoryId: string, state: string, continuedBy: string | null) =>
      database
        .prepare(
          `UPDATE action_conflicts SET state = ?, closed_at = ?, continued_by = ?
            WHERE action_id = ? AND repository_id = ?`,
        )
        .run(state, at, continuedBy, id, repositoryId);
    const part = (id: string, repositoryId: string) => {
      insertConflict(id, {
        repository_id: repositoryId,
        worktree_path: `/data/worktrees/${id}-${repositoryId}`,
      });
    };

    it("keeps an action with an open conflict from ending until the record closes, in the same transaction or before", () => {
      part("a", "repo-1");
      const blocked = /an action with an open conflict can't end/u;

      expect(() => move("a", "succeeded")).toThrow(blocked);
      expect(() => move("a", "failed")).toThrow(blocked);
      move("a", "conflict");
      expect(() => move("a", "aborted")).toThrow(blocked);

      database.exec("BEGIN");
      close("a", "repo-1", "aborted", null);
      move("a", "aborted");
      database.exec("COMMIT");
      expect(database.prepare(`SELECT state FROM actions WHERE id = 'a'`).get()?.state).toBe(
        "aborted",
      );
    });

    it("ends a conflict as its parts did: continued if one was, aborted if all were, else failed", () => {
      for (const id of ["d", "e"]) {
        insertPlan(`plan-${id}`);
        insertAction(id);
      }
      const parts = (id: string) => {
        part(id, "repo-1");
        part(id, "repo-2");
        move(id, "conflict");
      };
      const wrong = /ends as its parts did/u;

      // One part aborted, the other continued by b.
      parts("a");
      close("a", "repo-1", "aborted", null);
      close("a", "repo-2", "continued", "b");
      expect(() => move("a", "aborted")).toThrow(wrong);
      expect(() => move("a", "failed")).toThrow(wrong);
      move("a", "continued");

      // Every part aborted.
      parts("d");
      close("d", "repo-1", "aborted", null);
      close("d", "repo-2", "aborted", null);
      expect(() => move("d", "continued")).toThrow(wrong);
      expect(() => move("d", "failed")).toThrow(wrong);
      move("d", "aborted");

      // One aborted, one whose worktree was lost.
      parts("e");
      close("e", "repo-1", "aborted", null);
      close("e", "repo-2", "failed", null);
      expect(() => move("e", "aborted")).toThrow(wrong);
      expect(() => move("e", "continued")).toThrow(wrong);
      move("e", "failed");
    });
  });
});
