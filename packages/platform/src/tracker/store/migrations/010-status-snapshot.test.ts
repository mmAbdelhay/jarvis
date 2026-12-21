import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readStatusSnapshot } from "../../settings/status-snapshot.js";
import { openDatabase } from "../database.js";
import { runMigrations } from "../migration-runner.js";

import { trackerMigrations } from "./index.js";

const at = "2026-11-16T10:00:00.000Z";
const throughTen = trackerMigrations.filter(({ version }) => version <= 10);

describe("status-snapshot migration on an existing database", () => {
  it("adds an empty snapshot to a version 9 store that holds features, keeping them", async () => {
    const root = await mkdtemp(join(tmpdir(), "tracker-migration-"));
    const database = openDatabase(root);
    try {
      runMigrations(
        database,
        trackerMigrations.filter(({ version }) => version <= 9),
      );
      database
        .prepare(
          `INSERT INTO features (id, title, title_manual, kind, kind_manual, kind_guessed, state,
              created_at, updated_at)
            VALUES ('F-0001', 'Login', 0, 'feature', 0, 0, 'active', ?, ?)`,
        )
        .run(at, at);
      // Raw rows: today's readers expect the version 11 schema.
      const readFeatures = (): unknown[] =>
        database.prepare("SELECT * FROM features ORDER BY id").all();
      const before = readFeatures();

      expect(runMigrations(database, throughTen)).toEqual([10]);

      expect(readFeatures()).toEqual(before);
      // A store from before has no snapshot: its first launch waits for a status run, as before.
      expect(readStatusSnapshot(database)).toBeUndefined();
      expect(runMigrations(database, throughTen)).toEqual([]);
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
