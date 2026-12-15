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
import { getTrackedBranch, upsertTrackedBranches } from "../../settings/tracked-branches.js";
import { openDatabase } from "../database.js";
import { runMigrations } from "../migration-runner.js";

import { trackerMigrations } from "./index.js";

type Columns = Record<string, string | number | null>;

const tables = [
  "feature_id_counter",
  "features",
  "feature_target_environments",
  "feature_holds",
  "feature_extra_repositories",
  "feature_members",
  "link_evidence",
  "grouping_suggestions",
  "manual_unlinks",
];
const at = "2026-11-03T10:00:00.000Z";
const head = "a".repeat(40);

describe("features migration on an existing database", () => {
  it("adds its tables to a version 5 database that holds data, keeping the data", async () => {
    const root = await mkdtemp(join(tmpdir(), "tracker-migration-"));
    const database = openDatabase(root);
    try {
      runMigrations(
        database,
        trackerMigrations.filter(({ version }) => version <= 5),
      );
      const profile = insertAccountProfile(database, workProfile);
      const repository = {
        id: insertRepositoryBeforeWorkspaces(database, profile.id, "backend"),
      };
      const before = readRepositoryRows(database, repository.id);
      upsertTrackedBranches(
        database,
        repository.id,
        [{ name: "feature/login", headSha: head, forkPoint: { action: "keep" } }],
        new Date(at),
      );
      const tableCount = (): number =>
        Number(
          database
            .prepare(
              `SELECT count(*) AS total FROM sqlite_master WHERE type = 'table'
                AND name IN (SELECT value FROM json_each(?))`,
            )
            .get(JSON.stringify(tables))?.total,
        );
      expect(tableCount()).toBe(0);

      const throughSix = trackerMigrations.filter(({ version }) => version <= 6);
      expect(runMigrations(database, throughSix)).toEqual([6]);

      expect(tableCount()).toBe(tables.length);
      expect(readRepositoryRows(database, repository.id)).toEqual(before);
      expect(getTrackedBranch(database, repository.id, "feature/login")?.headSha).toBe(head);
      expect(database.prepare("SELECT last_number FROM feature_id_counter").all()).toEqual([
        { last_number: 0 },
      ]);
      expect(runMigrations(database, throughSix)).toEqual([]);
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("features migration", () => {
  let store: TestDatabase;
  let repositoryId: string;
  let otherRepositoryId: string;

  beforeEach(async () => {
    store = await createTestDatabase();
    const profile = insertAccountProfile(store.database, workProfile);
    const addRepository = (name: string): string =>
      insertRepository(store.database, {
        owner: "acme",
        name,
        label: name,
        accountProfileId: profile.id,
      }).id;
    repositoryId = addRepository("backend");
    otherRepositoryId = addRepository("portal");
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

  const insertFeature = (columns: Columns = {}): void => {
    insert("features", {
      id: "F-0001",
      // Since 011 a feature stores its workspace.
      workspace_id: String(store.database.prepare("SELECT id FROM workspaces").get()?.id),
      title: "Login",
      title_manual: 0,
      kind: "feature",
      kind_manual: 0,
      kind_guessed: 0,
      state: "active",
      created_at: at,
      updated_at: at,
      ...columns,
    });
  };

  const insertMember = (columns: Columns = {}): void => {
    insert("feature_members", {
      repository_id: repositoryId,
      branch_name: "feature/login",
      feature_id: "F-0001",
      role: "main",
      source: "auto",
      linked_at: at,
      ...columns,
    });
  };

  const insertEvidence = (columns: Columns = {}): void => {
    insert("link_evidence", {
      feature_id: "F-0001",
      repository_id: repositoryId,
      branch_name: "feature/login",
      source: "auto",
      kind: "pr-base",
      confidence: "strong",
      detail: "PR #7 targets feature/base",
      created_at: at,
      ...columns,
    });
  };

  const insertSuggestion = (columns: Columns = {}): void => {
    insert("grouping_suggestions", {
      repository_id: repositoryId,
      branch_name: "feature/login-dev",
      target_feature_id: "F-0001",
      role: "env-copy",
      kind: "env-suffix-name",
      confidence: "medium",
      detail: "name is feature/login plus -dev",
      state: "open",
      created_at: at,
      ...columns,
    });
  };

  const rowCount = (table: string): number =>
    Number(store.database.prepare(`SELECT count(*) AS total FROM ${table}`).get()?.total);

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

  describe("feature_id_counter", () => {
    it("holds exactly one row", () => {
      expect(() => {
        insert("feature_id_counter", { id: 2, last_number: 0 });
      }).toThrow(/CHECK constraint/u);
      expect(rowCount("feature_id_counter")).toBe(1);
    });
  });

  describe("features", () => {
    it("leaves the origin base and merge pointer empty, and the notes blank", () => {
      insertFeature();
      expect(
        store.database.prepare("SELECT origin_base, merged_into, notes FROM features").get(),
      ).toEqual({ origin_base: null, merged_into: null, notes: "" });
    });

    it.each([
      "id",
      "title",
      "title_manual",
      "kind",
      "kind_manual",
      "kind_guessed",
      "state",
      "created_at",
      "updated_at",
    ])("requires %s", (column) => {
      expect(() => {
        insertFeature({ [column]: null });
      }).toThrow(/NOT NULL constraint/u);
    });

    it.each([
      ["an id not shaped F-0001", { id: "feature-1" }],
      ["a short id", { id: "F-1" }],
      ["an empty title", { title: "" }],
      ["an unknown kind", { kind: "chore" }],
      ["an unknown state", { state: "merged" }],
      ["a flag other than 0 or 1", { title_manual: 2 }],
      ["a manual kind marked as a guess", { kind_manual: 1, kind_guessed: 1 }],
      ["an empty origin base", { origin_base: "" }],
      ["a feature merged into itself", { merged_into: "F-0001" }],
    ])("rejects %s", (_label, columns) => {
      expect(() => {
        insertFeature(columns);
      }).toThrow(/CHECK constraint/u);
    });

    it("accepts ids past four digits", () => {
      insertFeature({ id: "F-12345" });
      expect(rowCount("features")).toBe(1);
    });

    it("points a merged feature at an existing survivor", () => {
      insertFeature();
      insertFeature({ id: "F-0002", merged_into: "F-0001" });
      expect(() => {
        insertFeature({ id: "F-0003", merged_into: "F-0099" });
      }).toThrow(/FOREIGN KEY constraint failed/u);
    });

    it("refuses to delete a survivor while a merged feature points at it", () => {
      insertFeature();
      insertFeature({ id: "F-0002", merged_into: "F-0001" });
      expect(() => {
        store.database.exec("DELETE FROM features WHERE id = 'F-0001'");
      }).toThrow(/FOREIGN KEY constraint failed/u);
    });
  });

  describe("feature_target_environments and feature_holds", () => {
    beforeEach(() => {
      insertFeature();
    });

    // Since 011 an environment name is unique only per workspace, so the store code keeps holds
    // and targets in step with a rename or removal (settings/environments.test.ts).
    it("names an environment by a non-empty name", () => {
      insert("feature_target_environments", { feature_id: "F-0001", environment: "uat" });
      insert("feature_holds", {
        feature_id: "F-0001",
        environment: "uat",
        note: "after QA",
        created_at: at,
      });
      expect(() => {
        insert("feature_target_environments", { feature_id: "F-0001", environment: "" });
      }).toThrow(/CHECK constraint failed/u);
      expect(() => {
        insert("feature_holds", {
          feature_id: "F-0001",
          environment: "",
          note: "",
          created_at: at,
        });
      }).toThrow(/CHECK constraint failed/u);
    });

    it("targets every environment unless the flag is turned off, and the flag is 0 or 1", () => {
      expect(
        store.database.prepare("SELECT targets_all_environments AS flag FROM features").get(),
      ).toEqual({ flag: 1 });
      expect(() => {
        insertFeature({ id: "F-0002", targets_all_environments: 2 });
      }).toThrow(/CHECK constraint failed/u);
    });

    it("keeps one hold and one target row per environment", () => {
      insert("feature_target_environments", { feature_id: "F-0001", environment: "dev" });
      insert("feature_holds", {
        feature_id: "F-0001",
        environment: "dev",
        note: "",
        created_at: at,
      });
      expect(() => {
        insert("feature_target_environments", { feature_id: "F-0001", environment: "dev" });
      }).toThrow(/UNIQUE constraint/u);
      expect(() => {
        insert("feature_holds", {
          feature_id: "F-0001",
          environment: "dev",
          note: "",
          created_at: at,
        });
      }).toThrow(/UNIQUE constraint/u);
    });
  });

  describe("feature_members", () => {
    beforeEach(() => {
      insertFeature();
    });

    it("leaves the role fields empty for a main member", () => {
      insertMember();
      expect(
        store.database
          .prepare("SELECT for_environment, source_branch, parent_branch FROM feature_members")
          .get(),
      ).toEqual({ for_environment: null, source_branch: null, parent_branch: null });
    });

    it.each(["repository_id", "branch_name", "feature_id", "role", "source", "linked_at"])(
      "requires %s",
      (column) => {
        expect(() => {
          insertMember({ [column]: null });
        }).toThrow(/NOT NULL constraint/u);
      },
    );

    it.each([
      ["an empty branch name", { branch_name: "" }],
      ["an unknown role", { role: "copy" }],
      ["an unknown source", { source: "agent" }],
      ["a stack member without a parent", { role: "stack" }],
      ["a main member with a parent", { parent_branch: "feature/base" }],
      ["a main member with an environment", { for_environment: "dev" }],
      [
        "a stack member with a source branch",
        { role: "stack", parent_branch: "a", source_branch: "b" },
      ],
      ["a member that is its own parent", { role: "stack", parent_branch: "feature/login" }],
      ["a copy of itself", { role: "env-copy", source_branch: "feature/login" }],
    ])("rejects %s", (_label, columns) => {
      expect(() => {
        insertMember(columns);
      }).toThrow(/CHECK constraint/u);
    });

    it("accepts an env copy with or without its environment and source", () => {
      insertMember({ role: "env-copy", for_environment: "dev", source_branch: "feature/x" });
      insertMember({ branch_name: "feature/login-uat", role: "env-copy" });
      expect(rowCount("feature_members")).toBe(2);
    });

    it("puts a branch in one feature only", () => {
      insertFeature({ id: "F-0002" });
      insertMember();
      expect(() => {
        insertMember({ feature_id: "F-0002" });
      }).toThrow(/UNIQUE constraint/u);
      insertMember({ repository_id: otherRepositoryId, feature_id: "F-0002" });
      expect(rowCount("feature_members")).toBe(2);
    });

    // Removing the environment clears it in the store code since 011 (settings/environments.test.ts).
    it("refuses an empty copy environment, which would read as one that's known", () => {
      expect(() => {
        insertMember({ role: "env-copy", for_environment: "" });
      }).toThrow(/CHECK constraint failed/u);
    });

    it("enforces the feature and repository foreign keys", () => {
      expect(() => {
        insertMember({ feature_id: "F-0099" });
      }).toThrow(/FOREIGN KEY constraint failed/u);
      expect(() => {
        insertMember({ repository_id: "no-such-repo" });
      }).toThrow(/FOREIGN KEY constraint failed/u);
    });
  });

  describe("link_evidence", () => {
    beforeEach(() => {
      insertFeature();
    });

    it.each([
      ["an unknown kind", { kind: "same-ticket" }],
      ["an unknown confidence", { confidence: "high" }],
      ["a manual kind from automatic grouping", { kind: "manual" }],
      ["an empty branch name", { branch_name: "" }],
    ])("rejects %s", (_label, columns) => {
      expect(() => {
        insertEvidence(columns);
      }).toThrow(/CHECK constraint/u);
    });

    it("accepts a manual link and an accepted suggestion as manual evidence", () => {
      insertEvidence({ source: "manual", kind: "manual" });
      insertEvidence({ source: "manual", kind: "env-suffix-name", confidence: "medium" });
      expect(rowCount("link_evidence")).toBe(2);
    });
  });

  describe("grouping_suggestions", () => {
    beforeEach(() => {
      insertFeature();
    });

    it.each([
      ["a manual kind", { kind: "manual" }],
      ["an unknown state", { state: "snoozed" }],
      ["an open suggestion with a decision time", { decided_at: at }],
      ["a decided suggestion without one", { state: "dismissed" }],
      ["no target", { target_feature_id: null }],
      ["a target branch without its repo", { target_feature_id: null, target_branch_name: "x" }],
      ["a stack suggestion without a parent", { role: "stack" }],
    ])("rejects %s", (_label, columns) => {
      expect(() => {
        insertSuggestion(columns);
      }).toThrow(/CHECK constraint/u);
    });

    it("rejects both a feature and a branch target", () => {
      expect(() => {
        insertSuggestion({ target_repository_id: repositoryId, target_branch_name: "x" });
      }).toThrow(/CHECK constraint/u);
    });

    it("rejects the branch as its own target", () => {
      expect(() => {
        insertSuggestion({
          target_feature_id: null,
          target_repository_id: repositoryId,
          target_branch_name: "feature/login-dev",
        });
      }).toThrow(/CHECK constraint/u);
    });

    it("accepts a branch in another repo as the target", () => {
      insertSuggestion({
        target_feature_id: null,
        target_repository_id: otherRepositoryId,
        target_branch_name: "feature/login",
        role: "main",
        kind: "cross-repo-branch-name",
      });
      expect(rowCount("grouping_suggestions")).toBe(1);
    });

    it("keeps one suggestion per branch, target and kind, whatever its state", () => {
      insertSuggestion({ state: "dismissed", decided_at: at });
      expect(() => {
        insertSuggestion();
      }).toThrow(/UNIQUE constraint/u);
      insertSuggestion({ kind: "same-pr-title" });
      expect(rowCount("grouping_suggestions")).toBe(2);
    });

    it("never reuses an id after a deletion", () => {
      insertSuggestion();
      store.database.exec("DELETE FROM grouping_suggestions");
      insertSuggestion();
      expect(store.database.prepare("SELECT id FROM grouping_suggestions").get()).toEqual({
        id: 2,
      });
    });
  });

  describe("manual_unlinks", () => {
    it("remembers each branch and feature once", () => {
      insertFeature();
      const unlink = { repository_id: repositoryId, branch_name: "x", feature_id: "F-0001" };
      insert("manual_unlinks", { ...unlink, created_at: at });
      expect(() => {
        insert("manual_unlinks", { ...unlink, created_at: at });
      }).toThrow(/UNIQUE constraint/u);
    });
  });

  it("deletes members, evidence, suggestions, unlinks and extra repos with the repo, keeping the feature", () => {
    insertFeature();
    insertMember();
    insertEvidence();
    insertSuggestion();
    insertSuggestion({
      repository_id: otherRepositoryId,
      branch_name: "feature/login",
      target_feature_id: null,
      target_repository_id: repositoryId,
      target_branch_name: "feature/login",
      role: "main",
      kind: "cross-repo-branch-name",
    });
    insert("manual_unlinks", {
      repository_id: repositoryId,
      branch_name: "x",
      feature_id: "F-0001",
      created_at: at,
    });
    insert("feature_extra_repositories", { feature_id: "F-0001", repository_id: repositoryId });

    deleteRepository(store.database, repositoryId);

    expect(
      [
        "feature_members",
        "link_evidence",
        "grouping_suggestions",
        "manual_unlinks",
        "feature_extra_repositories",
      ].map(rowCount),
    ).toEqual([0, 0, 0, 0, 0]);
    expect(rowCount("features")).toBe(1);
  });

  it("deletes everything that hangs off a feature with it", () => {
    insertFeature();
    insertMember();
    insertEvidence();
    insertSuggestion();
    insert("feature_target_environments", { feature_id: "F-0001", environment: "dev" });
    insert("feature_holds", { feature_id: "F-0001", environment: "dev", note: "", created_at: at });
    insert("feature_extra_repositories", { feature_id: "F-0001", repository_id: repositoryId });
    insert("manual_unlinks", {
      repository_id: repositoryId,
      branch_name: "x",
      feature_id: "F-0001",
      created_at: at,
    });

    store.database.exec("DELETE FROM features WHERE id = 'F-0001'");

    expect(tables.slice(2).map(rowCount)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});
