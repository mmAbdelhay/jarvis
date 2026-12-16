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
import { getPullRequest } from "../../settings/pull-requests.js";
import { deleteRepository, insertRepository } from "../../settings/repositories.js";
import { openDatabase } from "../database.js";
import { runMigrations } from "../migration-runner.js";

import { trackerMigrations } from "./index.js";

type Columns = Record<string, string | number | null>;

const tables = ["tracked_branches", "commit_patch_ids"];
const shaOne = "a".repeat(40);
const shaTwo = "b".repeat(40);
const seenAt = "2026-11-03T10:00:00.000Z";

describe("change identity migration on an existing database", () => {
  it("adds its tables to a version 4 database that holds data, keeping the data", async () => {
    const root = await mkdtemp(join(tmpdir(), "tracker-migration-"));
    const database = openDatabase(root);
    try {
      runMigrations(
        database,
        trackerMigrations.filter(({ version }) => version <= 4),
      );
      const profile = insertAccountProfile(database, workProfile);
      const repository = {
        id: insertRepositoryBeforeWorkspaces(database, profile.id, "backend"),
      };
      const before = readRepositoryRows(database, repository.id);
      database
        .prepare(
          `INSERT INTO pull_requests (repository_id, number, title, head_ref, head_sha, base_ref, state,
            draft, mergeable_state, checks_state, review_state, url, labels, links, created_at, updated_at)
            VALUES (?, 7, 'Add login', 'feature/login', 'abc123', 'dev', 'open', 0, 'unknown', 'none',
              'pending', 'https://github.com/acme/backend/pull/7', '[]', '[]',
              '2026-10-28T10:00:00Z', '2026-10-28T10:00:00Z')`,
        )
        .run(repository.id);
      const tableCount = (): number =>
        Number(
          database
            .prepare(
              `SELECT count(*) AS total FROM sqlite_master WHERE type = 'table'
                AND name IN ('tracked_branches', 'commit_patch_ids')`,
            )
            .get()?.total,
        );
      expect(tableCount()).toBe(0);

      const throughFive = trackerMigrations.filter(({ version }) => version <= 5);
      expect(runMigrations(database, throughFive)).toEqual([5]);

      expect(tableCount()).toBe(2);
      expect(readRepositoryRows(database, repository.id)).toEqual(before);
      expect(getPullRequest(database, repository.id, 7)?.title).toBe("Add login");
      expect(runMigrations(database, throughFive)).toEqual([]);
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("change identity migration", () => {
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

  const insertBranch = (columns: Columns = {}): void => {
    insert("tracked_branches", {
      repository_id: repositoryId,
      name: "feature/login",
      head_sha: shaOne,
      first_seen_at: seenAt,
      last_seen_at: seenAt,
      ...columns,
    });
  };

  const insertPatchId = (columns: Columns = {}): void => {
    insert("commit_patch_ids", {
      repository_id: repositoryId,
      sha: shaOne,
      scheme: "verbatim@git-2.56.0",
      patch_id: shaTwo,
      kind: "patch",
      computed_at: seenAt,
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

  it.each(tables)("creates %s as STRICT", (table) => {
    const row = store.database
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);

    expect(String(row?.sql)).toMatch(/\) STRICT$/u);
  });

  it.each(tables)("has no token or secret column in %s", (table) => {
    const columns = store.database
      .prepare("SELECT name FROM pragma_table_info(?)")
      .all(table)
      .map((column) => String(column.name));

    expect(columns.length).toBeGreaterThan(0);
    expect(columns.filter((column) => /token|secret/iu.test(column))).toEqual([]);
  });

  describe("tracked_branches", () => {
    it("leaves the fork point, its source and the deletion empty until known", () => {
      insertBranch();
      expect(
        store.database
          .prepare("SELECT fork_point_sha, forked_from, deleted_at FROM tracked_branches")
          .get(),
      ).toEqual({ fork_point_sha: null, forked_from: null, deleted_at: null });
    });

    it.each(["repository_id", "name", "head_sha", "first_seen_at", "last_seen_at"])(
      "requires %s",
      (column) => {
        expect(() => {
          insertBranch({ [column]: null });
        }).toThrow(/NOT NULL constraint/u);
      },
    );

    it.each(["name", "head_sha", "fork_point_sha"])("rejects an empty %s", (column) => {
      expect(() => {
        insertBranch({ [column]: "" });
      }).toThrow(/CHECK constraint/u);
    });

    it("rejects an empty forked_from", () => {
      expect(() => {
        insertBranch({ fork_point_sha: shaTwo, forked_from: "" });
      }).toThrow(/CHECK constraint/u);
    });

    it("rejects a source branch without a fork point", () => {
      expect(() => {
        insertBranch({ forked_from: "dev" });
      }).toThrow(/CHECK constraint/u);
    });

    it("keeps one row per repo and name", () => {
      insertBranch();
      expect(() => {
        insertBranch();
      }).toThrow(/UNIQUE constraint/u);
    });

    it("enforces the repository foreign key", () => {
      expect(() => {
        insertBranch({ repository_id: "no-such-repo" });
      }).toThrow(/FOREIGN KEY constraint failed/u);
    });

    it("serves a repo active branches from an index, without sorting", () => {
      const plan = queryPlan(
        "SELECT name FROM tracked_branches WHERE repository_id = ? AND deleted_at IS NULL ORDER BY name",
        repositoryId,
      );

      expect(plan).toContain("tracked_branches_active");
      expect(plan).not.toContain("TEMP B-TREE");
    });
  });

  describe("commit_patch_ids", () => {
    it.each(["repository_id", "sha", "scheme", "kind", "computed_at"])("requires %s", (column) => {
      expect(() => {
        insertPatchId({ [column]: null });
      }).toThrow(/NOT NULL constraint/u);
    });

    it("rejects missing as a kind: that answer is never stored", () => {
      expect(() => {
        insertPatchId({ kind: "missing", patch_id: null });
      }).toThrow(/CHECK constraint/u);
    });

    it.each(["patch", "empty", "merge"])("accepts kind %s with the right id", (kind) => {
      insertPatchId({ kind, patch_id: kind === "patch" ? shaTwo : null });
      expect(rowCount("commit_patch_ids")).toBe(1);
    });

    it.each([
      ["a patch without an id", { kind: "patch", patch_id: null }],
      ["an empty commit with an id", { kind: "empty", patch_id: shaTwo }],
      ["a merge with an id", { kind: "merge", patch_id: shaTwo }],
      ["an empty id", { kind: "patch", patch_id: "" }],
      ["an empty SHA", { sha: "" }],
      ["an empty scheme", { scheme: "" }],
    ])("rejects %s", (_label, columns) => {
      expect(() => {
        insertPatchId(columns);
      }).toThrow(/CHECK constraint/u);
    });

    it("keeps one row per repo, SHA and scheme", () => {
      insertPatchId();
      insertPatchId({ scheme: "verbatim@git-2.57.0" });
      expect(() => {
        insertPatchId();
      }).toThrow(/UNIQUE constraint/u);
    });

    it("enforces the repository foreign key", () => {
      expect(() => {
        insertPatchId({ repository_id: "no-such-repo" });
      }).toThrow(/FOREIGN KEY constraint failed/u);
    });

    it("finds commits by patch-id through an index", () => {
      const plan = queryPlan(
        "SELECT sha FROM commit_patch_ids WHERE repository_id = ? AND scheme = ? AND patch_id = ?",
        repositoryId,
        "verbatim@git-2.56.0",
        shaTwo,
      );

      expect(plan).toContain("commit_patch_ids_by_patch_id");
    });
  });

  it("deletes both tables with the repo", () => {
    insertBranch();
    insertPatchId();

    deleteRepository(store.database, repositoryId);

    expect(tables.map(rowCount)).toEqual([0, 0]);
  });
});
