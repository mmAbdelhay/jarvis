import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../../__fixtures__/test-database.js";
import { insertAccountProfile } from "../../settings/account-profiles.js";
import { deleteRepository, insertRepository } from "../../settings/repositories.js";

describe("mirrors migration", () => {
  let store: TestDatabase;
  let repositoryId: string;

  beforeEach(async () => {
    store = await createTestDatabase();
    const profile = insertAccountProfile(store.database, workProfile);
    repositoryId = insertRepository(store.database, {
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: profile.id,
    }).id;
  });

  afterEach(async () => {
    await store.close();
  });

  const insert = (columns: Record<string, unknown>): void => {
    const row: Record<string, unknown> = {
      repository_id: repositoryId,
      remote_url: "git@github-work:acme/backend.git",
      ref_format: "files",
      created_at: "2026-10-28T10:00:00.000Z",
      ...columns,
    };
    const names = Object.keys(row);
    store.database
      .prepare(
        `INSERT INTO repository_mirrors (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
      )
      .run(...(Object.values(row) as Array<string | number | null>));
  };

  const rowCount = (): number =>
    Number(store.database.prepare("SELECT count(*) AS total FROM repository_mirrors").get()?.total);

  it("creates the repository_mirrors table as STRICT", () => {
    const table = store.database
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'repository_mirrors'")
      .get();

    expect(String(table?.sql)).toMatch(/\) STRICT$/u);
  });

  it("stores no mirror path", () => {
    const columns = store.database
      .prepare("SELECT name FROM pragma_table_info(?)")
      .all("repository_mirrors")
      .map((column) => column.name);

    expect(columns).toEqual([
      "repository_id",
      "remote_url",
      "ref_format",
      "created_at",
      "last_attempt_at",
      "last_success_at",
      "branch_count",
      "last_error_kind",
      "last_error_message",
    ]);
  });

  it("accepts both ref formats", () => {
    insert({ ref_format: "reftable" });
    expect(rowCount()).toBe(1);
  });

  it("rejects an unknown ref format", () => {
    expect(() => {
      insert({ ref_format: "packed" });
    }).toThrow(/CHECK constraint/u);
  });

  it("rejects a negative branch count", () => {
    expect(() => {
      insert({ branch_count: -1 });
    }).toThrow(/CHECK constraint/u);
  });

  it("rejects a branch count that is not an integer", () => {
    expect(() => {
      insert({ branch_count: "many" });
    }).toThrow(/cannot store TEXT value/u);
  });

  it("requires a remote URL", () => {
    expect(() => {
      insert({ remote_url: null });
    }).toThrow(/NOT NULL constraint/u);
  });

  it("enforces the repository foreign key", () => {
    expect(() => {
      insert({ repository_id: "no-such-repo" });
    }).toThrow(/FOREIGN KEY constraint failed/u);
  });

  it("allows one row per repo", () => {
    insert({});
    expect(() => {
      insert({});
    }).toThrow(/UNIQUE constraint/u);
  });

  it("deletes the row with its repo", () => {
    insert({ branch_count: 3 });
    deleteRepository(store.database, repositoryId);
    expect(rowCount()).toBe(0);
  });
});
