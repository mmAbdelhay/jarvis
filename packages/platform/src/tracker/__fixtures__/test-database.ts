import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { AccountProfileInput } from "@jarvis/core/tracker";

import { openDatabase } from "../store/database.js";
import { runMigrations } from "../store/migration-runner.js";
import { trackerMigrations } from "../store/migrations/index.js";

export interface TestDatabase {
  database: DatabaseSync;
  close: () => Promise<void>;
}

/** Test-only: a migrated tracker database in a fresh temp directory. */
export const createTestDatabase = async (): Promise<TestDatabase> => {
  const root = await mkdtemp(join(tmpdir(), "tracker-settings-"));
  const database = openDatabase(root);
  // A throwaway store needs no crash safety; an fsync per commit made tests time out under load.
  database.exec("PRAGMA synchronous = OFF");
  runMigrations(database, trackerMigrations);
  return {
    database,
    close: async () => {
      if (database.isOpen) {
        database.close();
      }
      await rm(root, { recursive: true, force: true });
    },
  };
};

/**
 * Test-only: adds a repo to a store from before migration 11 (no workspaces), with raw SQL as the
 * store code of today no longer fits that schema. Maps every environment to the same-named branch.
 */
export const insertRepositoryBeforeWorkspaces = (
  database: DatabaseSync,
  accountProfileId: string,
  name: string,
): string => {
  const id = `repository-${name}`;
  const at = "2026-11-01T10:00:00.000Z";
  database
    .prepare(
      `INSERT INTO repositories (id, owner, name, label, account_profile_id, created_at, updated_at)
        VALUES (?, 'acme', ?, ?, ?, ?, ?)`,
    )
    .run(id, name, name, accountProfileId, at, at);
  database
    .prepare(
      `INSERT INTO repository_environments (repository_id, environment, branch)
        SELECT ?, name, name FROM environments`,
    )
    .run(id);
  return id;
};

/** Test-only: a repo's raw row and mapping, readable on a store of any version. */
export const readRepositoryRows = (database: DatabaseSync, id: string): unknown[] => [
  database.prepare("SELECT * FROM repositories WHERE id = ?").get(id),
  database
    .prepare("SELECT * FROM repository_environments WHERE repository_id = ? ORDER BY environment")
    .all(id),
];

export const workProfile: AccountProfileInput = {
  label: "work",
  githubLogin: "jane-work",
  tokenSource: "gh",
  sshHost: "github-work",
  commitName: "Jane Doe",
  commitEmail: "jane@company.example",
  myIdentities: ["jane-work", "jane@company.example"],
};
