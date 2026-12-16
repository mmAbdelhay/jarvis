import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { workProfile } from "../../__fixtures__/test-database.js";
import { insertAccountProfile } from "../../settings/account-profiles.js";
import { deleteRepository, insertRepository } from "../../settings/repositories.js";
import { openDatabase } from "../database.js";
import { runMigrations } from "../migration-runner.js";

import { trackerMigrations } from "./index.js";

const at = "2026-11-10T09:00:00.000Z";

const tables = (database: DatabaseSync): string[] =>
  database
    .prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name`)
    .all()
    .map((row) => String(row.name));

describe("actions migration", () => {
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

  const insertPlan = (id = "plan-1") =>
    database
      .prepare(
        `INSERT INTO action_plans (id, kind, target, body, requested_by, state, created_at, expires_at)
          VALUES (?, 'test-noop', '{}', '{}', '{"type":"user"}', 'planned', ?, ?)`,
      )
      .run(id, at, at);

  const insertAction = (
    columns: Record<string, string | number | null> = {},
    id = "action-1",
    planId = "plan-1",
  ) => {
    const values = {
      id,
      plan_id: planId,
      kind: "test-noop",
      state: "approved",
      requested_by: '{"type":"agent"}',
      confirmed_by: '{"type":"agent"}',
      approved_by: "self",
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

  it("adds the action tables to a version 7 database, keeping its data", () => {
    runMigrations(
      database,
      trackerMigrations.filter(({ version }) => version <= 7),
    );
    database
      .prepare(
        `INSERT INTO features (id, title, title_manual, kind, kind_manual, kind_guessed, state,
            created_at, updated_at)
          VALUES ('F-0001', 'Login', 0, 'feature', 0, 0, 'active', ?, ?)`,
      )
      .run(at, at);

    const throughEight = trackerMigrations.filter(({ version }) => version <= 8);
    expect(runMigrations(database, throughEight)).toEqual([8]);

    expect(tables(database)).toEqual(
      expect.arrayContaining([
        "action_plans",
        "actions",
        "action_activity",
        "repository_approval_modes",
        "action_kind_approval_modes",
      ]),
    );
    // Raw rows: today's readers expect the version 11 schema.
    expect(database.prepare("SELECT id FROM features").all()).toEqual([{ id: "F-0001" }]);
    expect(runMigrations(database, throughEight)).toEqual([]);
  });

  it("makes every new table STRICT", () => {
    runMigrations(database, trackerMigrations);
    const strict = database.prepare("PRAGMA table_list").all();
    for (const name of [
      "action_plans",
      "actions",
      "action_activity",
      "repository_approval_modes",
      "action_kind_approval_modes",
    ]) {
      expect(strict.find((row) => row.name === name)?.strict, name).toBe(1);
    }
  });

  it("allows one action per plan", () => {
    runMigrations(database, trackerMigrations);
    insertPlan();
    insertAction();

    expect(() => {
      insertAction({}, "action-2");
    }).toThrow(/history is kept/u);
  });

  it("never lets an agent self-approve a teammate branch", () => {
    runMigrations(database, trackerMigrations);
    insertPlan();

    expect(() => {
      insertAction({ needs_guard_override: 1, approved_by: "self" });
    }).toThrow(/CHECK/u);
    insertAction({ needs_guard_override: 1, approved_by: "user", guard_overridden_at: at });
  });

  it("keeps an approval expiry exactly while an action awaits approval", () => {
    runMigrations(database, trackerMigrations);
    insertPlan();

    expect(() => {
      insertAction({ state: "awaiting-approval", approved_by: null });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertAction({ approval_expires_at: at });
    }).toThrow(/CHECK/u);
    insertAction({ state: "awaiting-approval", approved_by: null, approval_expires_at: at });
  });

  it("refuses to delete history or to edit the activity log", () => {
    runMigrations(database, trackerMigrations);
    insertPlan();
    insertAction();
    database
      .prepare(
        `INSERT INTO action_activity (action_id, at, from_state, to_state) VALUES ('action-1', ?, NULL, 'approved')`,
      )
      .run(at);

    expect(() => {
      database.exec("DELETE FROM action_activity");
    }).toThrow(/history is kept/u);
    expect(() => {
      database.exec(`UPDATE action_activity SET error = 'x'`);
    }).toThrow(/history is kept/u);
    expect(() => {
      database.exec("DELETE FROM actions");
    }).toThrow(/history is kept/u);
    expect(() => {
      database.exec("DELETE FROM action_plans");
    }).toThrow(/history is kept/u);
  });

  it("never lets raw SQL run a teammate branch without the override", () => {
    runMigrations(database, trackerMigrations);
    insertPlan();
    insertAction({
      state: "awaiting-approval",
      approved_by: null,
      needs_guard_override: 1,
      approval_expires_at: at,
    });

    expect(() => {
      database.exec(
        `UPDATE actions SET state = 'approved', approved_by = 'user', approval_expires_at = NULL`,
      );
    }).toThrow(/CHECK/u);
    expect(() => {
      database.exec(
        `UPDATE actions SET state = 'approved', approved_by = 'user', approval_expires_at = NULL,
          needs_guard_override = 0`,
      );
    }).toThrow(/never changes what it is/u);
    insertPlan("plan-2");
    expect(() => {
      insertAction(
        { state: "running", approved_by: "user", needs_guard_override: 1 },
        "action-2",
        "plan-2",
      );
    }).toThrow(/CHECK/u);
    expect(() => {
      insertAction({ state: "running", approved_by: null }, "action-2", "plan-2");
    }).toThrow(/CHECK/u);
  });

  it("moves an action only along the state machine edges", () => {
    runMigrations(database, trackerMigrations);
    insertPlan();
    insertAction({ state: "running", approved_by: "user" });
    database.exec(`UPDATE actions SET state = 'succeeded'`);

    expect(() => {
      database.exec(`UPDATE actions SET state = 'running'`);
    }).toThrow(/can't move between those states/u);
    expect(() => {
      database.exec(`UPDATE actions SET state = 'failed'`);
    }).toThrow(/can't move between those states/u);
  });

  it("refuses to replace any history row, which would skip the delete triggers", () => {
    runMigrations(database, trackerMigrations);
    insertPlan();
    insertAction();
    database
      .prepare(
        `INSERT INTO action_activity (action_id, at, from_state, to_state) VALUES ('action-1', ?, NULL, 'approved')`,
      )
      .run(at);
    const [entry] = database.prepare("SELECT id FROM action_activity").all();

    expect(() => {
      database
        .prepare(
          `INSERT OR REPLACE INTO action_activity (id, action_id, at, from_state, to_state)
            VALUES (?, 'action-1', ?, NULL, 'expired')`,
        )
        .run(Number(entry?.id), at);
    }).toThrow(/history is kept/u);
    expect(() => {
      database
        .prepare(
          `INSERT OR REPLACE INTO action_plans (id, kind, target, body, requested_by, state,
              created_at, expires_at)
            VALUES ('plan-1', 'test-noop', '{}', '{}', '{"type":"user"}', 'planned', ?, ?)`,
        )
        .run(at, at);
    }).toThrow(/history is kept/u);
    expect(database.prepare("SELECT to_state FROM action_activity").all()).toEqual([
      { to_state: "approved" },
    ]);
  });

  it("keeps a plan as it was made, and closes it only once", () => {
    runMigrations(database, trackerMigrations);
    insertPlan();

    for (const assignment of [
      `body = '{"steps":[]}'`,
      `target = '{"branch":"master"}'`,
      `kind = 'other'`,
      `created_at = '2026-01-01T00:00:00.000Z'`,
      `expires_at = '2027-01-01T00:00:00.000Z'`,
      `requested_by = '{"type":"agent"}'`,
    ]) {
      expect(() => {
        database.exec(`UPDATE action_plans SET ${assignment}`);
      }, assignment).toThrow(/a plan never changes once made/u);
    }
    database.exec(`UPDATE action_plans SET state = 'confirmed'`);
    expect(() => {
      database.exec(`UPDATE action_plans SET state = 'planned'`);
    }).toThrow(/leaves planned only once/u);
    expect(() => {
      database.exec(`UPDATE action_plans SET state = 'expired'`);
    }).toThrow(/leaves planned only once/u);
  });

  it("drops a repo approval override with its repo, and checks the modes", () => {
    runMigrations(database, trackerMigrations);
    const profile = insertAccountProfile(database, workProfile);
    const repository = insertRepository(database, {
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: profile.id,
    });
    database
      .prepare(`INSERT INTO repository_approval_modes (repository_id, mode) VALUES (?, 'self')`)
      .run(repository.id);

    expect(() =>
      database
        .prepare(
          `INSERT INTO action_kind_approval_modes (kind, mode) VALUES ('test-noop', 'sometimes')`,
        )
        .run(),
    ).toThrow(/CHECK/u);
    deleteRepository(database, repository.id);
    expect(database.prepare("SELECT * FROM repository_approval_modes").all()).toEqual([]);
  });
});
