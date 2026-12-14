import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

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

  // Replaced by PT's full case in P2, through settings/features.ts: raw SQL until that is ported.
  it("refuses a done_at on a feature that is not done, and keeps one on a done feature", async () => {
    const root = await mkdtemp(join(tmpdir(), "tracker-migration-"));
    const database = openDatabase(root);
    try {
      runMigrations(
        database,
        trackerMigrations.filter(({ version }) => version <= 7),
      );
      const insert = database.prepare(
        `INSERT INTO features (id, title, title_manual, kind, kind_manual, kind_guessed, state,
            created_at, updated_at, done_at)
          VALUES (?, ?, 0, 'feature', 0, 0, ?, ?, ?, ?)`,
      );

      expect(() => insert.run("F-0001", "Login", "active", at, at, at)).toThrow(
        /CHECK constraint failed/u,
      );
      insert.run("F-0002", "Wallet", "done", at, at, at);
      expect(() => {
        database.prepare("UPDATE features SET state = 'active' WHERE id = 'F-0002'").run();
      }).toThrow(/CHECK constraint failed/u);

      expect(database.prepare("SELECT id, state, done_at FROM features").all()).toEqual([
        { id: "F-0002", state: "done", done_at: at },
      ]);
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
