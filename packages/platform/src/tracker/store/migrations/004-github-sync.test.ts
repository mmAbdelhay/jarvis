import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDatabase,
  insertRepositoryBeforeWorkspaces,
  readRepositoryRows,
  type TestDatabase,
  workProfile,
} from "../../__fixtures__/test-database.js";
import { insertAccountProfile } from "../../settings/account-profiles.js";
import { deleteRepository, insertRepository } from "../../settings/repositories.js";
import { recordSyncAttempt } from "../../settings/repository-sync.js";
import { openDatabase } from "../database.js";
import { runMigrations } from "../migration-runner.js";

import { trackerMigrations } from "./index.js";

type Columns = Record<string, string | number | null>;

describe("github sync migration on an existing database", () => {
  it("adds its tables to a version 3 database that holds data, keeping the data", async () => {
    const root = await mkdtemp(join(tmpdir(), "tracker-migration-"));
    const database = openDatabase(root);
    try {
      runMigrations(
        database,
        trackerMigrations.filter(({ version }) => version <= 3),
      );
      const profile = insertAccountProfile(database, workProfile);
      const repository = {
        id: insertRepositoryBeforeWorkspaces(database, profile.id, "backend"),
      };
      const before = readRepositoryRows(database, repository.id);
      database
        .prepare(
          `INSERT INTO repository_mirrors (repository_id, remote_url, ref_format, created_at)
            VALUES (?, 'git@github-work:acme/backend.git', 'files', '2026-10-28T10:00:00.000Z')`,
        )
        .run(repository.id);
      const tableCount = (): number =>
        Number(
          database
            .prepare(
              `SELECT count(*) AS total FROM sqlite_master WHERE type = 'table'
                AND name IN ('pull_requests', 'repository_sync', 'github_http_cache')`,
            )
            .get()?.total,
        );
      expect(tableCount()).toBe(0);

      const throughFour = trackerMigrations.filter(({ version }) => version <= 4);
      expect(runMigrations(database, throughFour)).toEqual([4]);

      expect(tableCount()).toBe(3);
      expect(readRepositoryRows(database, repository.id)).toEqual(before);
      expect(
        database.prepare("SELECT repository_id FROM repository_mirrors").all().map(Object.values),
      ).toEqual([[repository.id]]);
      expect(
        recordSyncAttempt(database, repository.id, new Date("2026-10-28T11:00:00.000Z")),
      ).toBeDefined();
      expect(runMigrations(database, throughFour)).toEqual([]);
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("github sync migration", () => {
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

  const insert = (table: string, columns: Columns): void => {
    const names = Object.keys(columns);
    store.database
      .prepare(
        `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
      )
      .run(...Object.values(columns));
  };

  const insertPullRequest = (columns: Columns = {}): void => {
    insert("pull_requests", {
      repository_id: repositoryId,
      number: 1,
      title: "Add login",
      head_ref: "feature/login",
      head_sha: "abc123",
      base_ref: "dev",
      state: "open",
      draft: 0,
      mergeable_state: "unknown",
      checks_state: "none",
      review_state: "pending",
      url: "https://github.com/acme/backend/pull/1",
      labels: "[]",
      links: "[]",
      created_at: "2026-10-28T10:00:00Z",
      updated_at: "2026-10-28T10:00:00Z",
      ...columns,
    });
  };

  const insertCacheEntry = (columns: Columns = {}): void => {
    insert("github_http_cache", {
      repository_id: repositoryId,
      resource: "pulls:all",
      etag: 'W/"1"',
      updated_at: "2026-10-28T10:00:00.000Z",
      ...columns,
    });
  };

  const rowCount = (table: string): number =>
    Number(store.database.prepare(`SELECT count(*) AS total FROM ${table}`).get()?.total);

  const queryPlan = (query: string, ...values: string[]): string =>
    store.database
      .prepare(`EXPLAIN QUERY PLAN ${query}`)
      .all(...values)
      .map((row) => String(row.detail))
      .join("\n");

  const tables = ["pull_requests", "repository_sync", "github_http_cache"];

  it.each(tables)("creates %s as STRICT", (table) => {
    const row = store.database
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);

    expect(String(row?.sql)).toMatch(/\) STRICT$/u);
  });

  it.each(tables)("has no token column in %s", (table) => {
    const columns = store.database
      .prepare("SELECT name FROM pragma_table_info(?)")
      .all(table)
      .map((column) => String(column.name));

    expect(columns.length).toBeGreaterThan(0);
    expect(columns.filter((column) => /token|secret/iu.test(column))).toEqual([]);
  });

  it.each([
    ["state", "draft"],
    ["draft", 2],
    ["checks_state", "unknown"],
    ["review_state", "none"],
    ["merge_method_guess", "rebase"],
    ["number", 0],
  ])("rejects %s = %s", (column, value) => {
    expect(() => {
      insertPullRequest({ [column]: value });
    }).toThrow(/CHECK constraint/u);
  });

  it("accepts a mergeable state GitHub adds later", () => {
    insertPullRequest({ mergeable_state: "brand_new" });
    expect(rowCount("pull_requests")).toBe(1);
  });

  it.each([
    "title",
    "head_ref",
    "head_sha",
    "base_ref",
    "url",
    "labels",
    "links",
    "created_at",
    "updated_at",
  ])("requires %s", (column) => {
    expect(() => {
      insertPullRequest({ [column]: null });
    }).toThrow(/NOT NULL constraint/u);
  });

  it("keeps one row per repo and number", () => {
    insertPullRequest();
    expect(() => {
      insertPullRequest();
    }).toThrow(/UNIQUE constraint/u);
  });

  it("enforces the repository foreign key on all three tables", () => {
    expect(() => {
      insertPullRequest({ repository_id: "no-such-repo" });
    }).toThrow(/FOREIGN KEY constraint failed/u);
    expect(() => {
      insert("repository_sync", { repository_id: "no-such-repo" });
    }).toThrow(/FOREIGN KEY constraint failed/u);
    expect(() => {
      insertCacheEntry({ repository_id: "no-such-repo" });
    }).toThrow(/FOREIGN KEY constraint failed/u);
  });

  it.each([
    "allow_merge_commit",
    "allow_squash_merge",
    "allow_rebase_merge",
    "delete_branch_on_merge",
  ])("keeps %s to 0, 1 or unknown", (column) => {
    insert("repository_sync", { repository_id: repositoryId, [column]: null });
    expect(() => {
      store.database.prepare(`UPDATE repository_sync SET ${column} = 2`).run();
    }).toThrow(/CHECK constraint/u);
  });

  it("rejects a first sync window of zero days", () => {
    expect(() => {
      insert("repository_sync", { repository_id: repositoryId, first_sync_window_days: 0 });
    }).toThrow(/CHECK constraint/u);
  });

  it("rejects an empty ETag", () => {
    expect(() => {
      insertCacheEntry({ etag: "" });
    }).toThrow(/CHECK constraint/u);
  });

  it("rejects an empty cache resource", () => {
    expect(() => {
      insertCacheEntry({ resource: "" });
    }).toThrow(/CHECK constraint/u);
  });

  it("deletes all three tables with the repo", () => {
    insertPullRequest();
    insert("repository_sync", { repository_id: repositoryId });
    insertCacheEntry();

    deleteRepository(store.database, repositoryId);

    expect(tables.map(rowCount)).toEqual([0, 0, 0]);
  });

  it("serves a repo list by updated time from an index, without sorting", () => {
    const plan = queryPlan(
      "SELECT number, title FROM pull_requests WHERE repository_id = ? ORDER BY updated_at DESC, number DESC",
      repositoryId,
    );

    expect(plan).toContain("pull_requests_by_updated");
    expect(plan).not.toContain("TEMP B-TREE");
  });

  it("serves open PRs by updated time from an index, without sorting", () => {
    const plan = queryPlan(
      "SELECT number, title FROM pull_requests WHERE repository_id = ? AND state = 'open' ORDER BY updated_at DESC, number DESC",
      repositoryId,
    );

    expect(plan).toContain("pull_requests_by_state_updated");
    expect(plan).not.toContain("TEMP B-TREE");
  });
});
