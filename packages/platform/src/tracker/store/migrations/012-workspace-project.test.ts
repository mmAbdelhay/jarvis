import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openDatabase } from "../database.js";
import { runMigrations } from "../migration-runner.js";

import { trackerMigrations } from "./index.js";

const at = "2026-11-16T10:00:00.000Z";
const throughEleven = trackerMigrations.filter(({ version }) => version <= 11);
const throughTwelve = trackerMigrations.filter(({ version }) => version <= 12);

describe("migration 012 (workspace project key)", () => {
  let directory: string;
  let database: DatabaseSync;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "tracker-012-"));
    database = openDatabase(join(directory, "tracker.db"));
  });

  afterEach(async () => {
    try {
      database?.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  const insert = (id: string, position: number, key: string | null): void => {
    database
      .prepare(
        "INSERT INTO workspaces (id, name, position, created_at, project_key) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, `Name ${id}`, position, at, key);
  };

  it("adds a NULL project_key to every workspace and keeps every row", () => {
    runMigrations(database, throughEleven);
    database
      .prepare("INSERT INTO workspaces (id, name, position, created_at) VALUES ('ws-2','Shop',2,?)")
      .run(at);
    const before = database
      .prepare("SELECT id, name, position FROM workspaces ORDER BY position")
      .all();
    expect(runMigrations(database, throughTwelve)).toEqual([12]);
    expect(
      database.prepare("SELECT id, name, position FROM workspaces ORDER BY position").all(),
    ).toEqual(before);
    expect(database.prepare("SELECT DISTINCT project_key FROM workspaces").all()).toEqual([
      { project_key: null },
    ]);
  });

  it("allows many unlinked workspaces but one per key", () => {
    runMigrations(database, throughTwelve);
    insert("a", 10, null);
    insert("b", 11, null);
    insert("c", 12, "github.com/acme/api");
    expect(() => {
      insert("d", 13, "github.com/acme/api");
    }).toThrow(expect.objectContaining({ errcode: 2067 }));
  });

  it("refuses an empty or uppercase key", () => {
    runMigrations(database, throughTwelve);
    expect(() => {
      insert("a", 10, "");
    }).toThrow();
    expect(() => {
      insert("b", 11, "GitHub.com/a/b");
    }).toThrow();
  });

  it("is a no-op when run again", () => {
    runMigrations(database, trackerMigrations);
    expect(runMigrations(database, trackerMigrations)).toEqual([]);
  });

  it("a new store reaches 12 with Default unlinked", () => {
    expect(runMigrations(database, trackerMigrations)).toContain(12);
    expect(database.prepare("SELECT project_key FROM workspaces").all()).toEqual([
      { project_key: null },
    ]);
  });
});
