import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../__fixtures__/test-database.js";

describe("settings migration", () => {
  let store: TestDatabase;

  beforeEach(async () => {
    store = await createTestDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  it("creates the five settings tables", () => {
    const tables = store.database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => row.name);

    expect(tables).toEqual(
      expect.arrayContaining([
        "account_profiles",
        "app_settings",
        "environments",
        "repositories",
        "repository_environments",
      ]),
    );
  });

  it("seeds dev, uat and master in promotion order", () => {
    const rows = store.database
      .prepare("SELECT name, position, color FROM environments ORDER BY position")
      .all();

    expect(rows.map((row) => [row.name, row.position, row.color])).toEqual([
      ["dev", 1, null],
      ["uat", 2, null],
      ["master", 3, null],
    ]);
  });

  it("enforces foreign keys", () => {
    const now = new Date().toISOString();

    expect(() =>
      store.database
        .prepare(
          `INSERT INTO repositories
              (id, workspace_id, owner, name, label, account_profile_id, created_at, updated_at)
            VALUES ('r1', (SELECT id FROM workspaces), 'acme', 'backend', 'backend', 'no-such-profile', ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/FOREIGN KEY constraint failed/u);
  });

  it("rejects an unknown token source", () => {
    const now = new Date().toISOString();

    expect(() =>
      store.database
        .prepare(
          `INSERT INTO account_profiles
            (id, label, github_login, token_source, ssh_host, commit_name, commit_email, created_at, updated_at)
            VALUES ('p1', 'work', 'jane', 'plaintext', 'github.com', 'Jane', 'jane@example.com', ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/CHECK constraint failed/u);
  });
});
