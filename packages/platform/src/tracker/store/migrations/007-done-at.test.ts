import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { getFeature } from "../../settings/features.js";
import { openDatabase } from "../database.js";
import { runMigrations } from "../migration-runner.js";

import { trackerMigrations } from "./index.js";

const at = "2026-11-03T10:00:00.000Z";

describe("done-at migration on an existing database", () => {
  it("adds an empty done_at to a version 6 database that holds features, keeping them", async () => {
    const root = await mkdtemp(join(tmpdir(), "tracker-migration-"));
    const database = openDatabase(root);
    try {
      runMigrations(
        database,
        trackerMigrations.filter(({ version }) => version <= 6),
      );
      const insert = database.prepare(
        `INSERT INTO features (id, title, title_manual, kind, kind_manual, kind_guessed, state,
            created_at, updated_at)
          VALUES (?, ?, 0, 'feature', 0, 0, ?, ?, ?)`,
      );
      insert.run("F-0001", "Login", "active", at, at);
      insert.run("F-0002", "Wallet", "done", at, at);
      insert.run("F-0003", "Old", "archived", at, at);

      expect(
        runMigrations(
          database,
          trackerMigrations.filter(({ version }) => version <= 7),
        ),
      ).toEqual([7]);

      // Raw rows: today's readers expect the version 11 schema.
      expect(
        database.prepare("SELECT id, title, state, done_at FROM features ORDER BY id").all(),
      ).toEqual([
        { id: "F-0001", title: "Login", state: "active", done_at: null },
        { id: "F-0002", title: "Wallet", state: "done", done_at: null },
        { id: "F-0003", title: "Old", state: "archived", done_at: null },
      ]);
      expect(
        runMigrations(
          database,
          trackerMigrations.filter(({ version }) => version <= 7),
        ),
      ).toEqual([]);
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses a done_at on a feature that is not done", async () => {
    const root = await mkdtemp(join(tmpdir(), "tracker-migration-"));
    const database = openDatabase(root);
    try {
      runMigrations(database, trackerMigrations);
      database
        .prepare(
          `INSERT INTO features (id, workspace_id, title, title_manual, kind, kind_manual,
              kind_guessed, state, created_at, updated_at, done_at)
            VALUES ('F-0001', (SELECT id FROM workspaces), 'Login', 0, 'feature', 0, 0, 'done', ?,
              ?, ?)`,
        )
        .run(at, at, at);

      expect(getFeature(database, "F-0001")?.doneAt).toBe(at);
      expect(() =>
        database.prepare(`UPDATE features SET state = 'active' WHERE id = 'F-0001'`).run(),
      ).toThrow(/CHECK/u);
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
