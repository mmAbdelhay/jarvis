import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openDatabase } from "../database.js";
import { runMigrations } from "../migration-runner.js";

import { trackerMigrations } from "./index.js";

const at = "2026-11-16T10:00:00.000Z";
const sha = "a".repeat(40);
const throughTen = trackerMigrations.filter(({ version }) => version <= 10);
const throughEleven = trackerMigrations.filter(({ version }) => version <= 11);

// The tables 011 rebuilds; every other table, index and trigger must come through untouched.
const rebuilt = [
  "features",
  "repositories",
  "environments",
  "repository_environments",
  "feature_target_environments",
  "feature_holds",
  "feature_members",
  "grouping_suggestions",
];

interface SchemaEntry {
  type: string;
  name: string;
  table: string;
  sql: string;
}

const readSchema = (database: DatabaseSync): SchemaEntry[] =>
  database
    .prepare(
      `SELECT type, name, tbl_name AS "table", ifnull(sql, '') AS sql FROM sqlite_master
        WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`,
    )
    .all() as unknown as SchemaEntry[];

const userTables = (database: DatabaseSync): string[] =>
  readSchema(database)
    .filter(({ type, name }) => type === "table" && name !== "schema_migrations")
    .map(({ name }) => name);

const columnsOf = (database: DatabaseSync, table: string): string[] =>
  database
    .prepare("SELECT name FROM pragma_table_info(?)")
    .all(table)
    .map((row) => String(row.name));

/** Every row of every table, by the columns it had at version 10, in a stable order. */
const readAllRows = (
  database: DatabaseSync,
  tables: readonly string[],
  columns: Map<string, string[]>,
): Record<string, unknown[]> =>
  Object.fromEntries(
    tables.map((table) => {
      const names = columns.get(table) ?? [];
      const order = names.map((_, i) => i + 1).join(", ");
      const list = names.map((name) => `"${name}"`).join(", ");
      return [table, database.prepare(`SELECT ${list} FROM "${table}" ORDER BY ${order}`).all()];
    }),
  );

const normalise = (sql: string): string => sql.replace(/\s+/gu, " ").trim();

/** Each `CHECK (...)` in a CREATE TABLE, with balanced parentheses. */
const checksOf = (sql: string): string[] => {
  const text = normalise(sql);
  const found: string[] = [];
  let start = text.indexOf("CHECK (");
  while (start !== -1) {
    let depth = 0;
    let end = start + "CHECK ".length;
    for (; end < text.length; end += 1) {
      depth += text[end] === "(" ? 1 : text[end] === ")" ? -1 : 0;
      if (depth === 0) {
        break;
      }
    }
    found.push(text.slice(start, end + 1));
    start = text.indexOf("CHECK (", end);
  }
  return found;
};

const foreignKeysOn = (database: DatabaseSync): boolean =>
  Number(database.prepare("PRAGMA foreign_keys").get()?.foreign_keys) === 1;

/** A version 10 store holding a row in every table, written as that version's schema allows. */
const seedVersionTen = (database: DatabaseSync): void => {
  const run = (sql: string, ...values: Array<string | number | null>): void => {
    database.prepare(sql).run(...values);
  };
  run(
    `INSERT INTO account_profiles (id, label, github_login, token_source, ssh_host, commit_name,
        commit_email, created_at, updated_at)
      VALUES ('profile-1', 'work', 'jane', 'gh', 'github-work', 'Jane', 'jane@example.com', ?, ?)`,
    at,
    at,
  );
  run("INSERT INTO environments (name, position, color) VALUES ('qa', 4, 'teal')");
  for (const [id, name, position] of [
    ["repo-backend", "backend", 2],
    ["repo-portal", "portal", 1],
  ] as const) {
    run(
      `INSERT INTO repositories (id, owner, name, label, account_profile_id, remote_url, enabled,
          position, created_at, updated_at)
        VALUES (?, 'acme', ?, ?, 'profile-1', ?, 1, ?, ?, ?)`,
      id,
      name,
      name,
      `git@github-work:acme/${name}.git`,
      position,
      at,
      at,
    );
    run(
      `INSERT INTO repository_environments (repository_id, environment, branch)
        SELECT ?, name, name FROM environments`,
      id,
    );
    run(
      `INSERT INTO repository_access_checks (repository_id, checked_at, passed, parts, message)
        VALUES (?, ?, 1, '{}', 'ok')`,
      id,
      at,
    );
    run(
      `INSERT INTO repository_mirrors (repository_id, remote_url, ref_format, created_at,
          last_success_at, branch_count)
        VALUES (?, 'git@github-work:acme/x.git', 'files', ?, ?, 4)`,
      id,
      at,
      at,
    );
    run(
      `INSERT INTO pull_requests (repository_id, number, title, head_ref, head_sha, base_ref, state,
          draft, mergeable_state, checks_state, review_state, url, labels, links, created_at,
          updated_at)
        VALUES (?, 7, 'Add login', 'feature/login', ?, 'dev', 'open', 0, 'clean', 'passing',
          'approved', 'https://github.com/acme/x/pull/7', '[]', '[]', ?, ?)`,
      id,
      sha,
      at,
      at,
    );
    run(
      `INSERT INTO repository_sync (repository_id, full_name, default_branch, last_success_at)
        VALUES (?, 'acme/x', 'master', ?)`,
      id,
      at,
    );
    run(
      `INSERT INTO github_http_cache (repository_id, resource, etag, updated_at)
        VALUES (?, 'pulls', 'W/"1"', ?)`,
      id,
      at,
    );
    for (const branch of ["feature/login", "uat/feature/login", "feature/login-ui"]) {
      run(
        `INSERT INTO tracked_branches (repository_id, name, head_sha, fork_point_sha, forked_from,
            first_seen_at, last_seen_at)
          VALUES (?, ?, ?, ?, 'dev', ?, ?)`,
        id,
        branch,
        sha,
        sha,
        at,
        at,
      );
    }
    run(
      `INSERT INTO commit_patch_ids (repository_id, sha, scheme, patch_id, kind, computed_at)
        VALUES (?, ?, 'verbatim', 'p1', 'patch', ?)`,
      id,
      sha,
      at,
    );
    run("INSERT INTO repository_approval_modes (repository_id, mode) VALUES (?, 'user')", id);
  }
  run("UPDATE feature_id_counter SET last_number = 3");
  for (const id of ["F-0001", "F-0002", "F-0003"]) {
    run(
      `INSERT INTO features (id, title, title_manual, kind, kind_manual, kind_guessed, state,
          targets_all_environments, created_at, updated_at)
        VALUES (?, 'Login', 1, 'feature', 0, 1, 'active', 0, ?, ?)`,
      id,
      at,
      at,
    );
  }
  run("UPDATE features SET state = 'done', done_at = ? WHERE id = 'F-0002'", at);
  run("UPDATE features SET merged_into = 'F-0001' WHERE id = 'F-0003'");
  run("INSERT INTO feature_target_environments VALUES ('F-0001', 'uat'), ('F-0001', 'qa')");
  run("INSERT INTO feature_holds VALUES ('F-0001', 'qa', 'after QA', ?)", at);
  run("INSERT INTO feature_extra_repositories VALUES ('F-0001', 'repo-portal')");
  run(
    `INSERT INTO feature_members (repository_id, branch_name, feature_id, role, for_environment,
        source_branch, parent_branch, source, linked_at)
      VALUES ('repo-backend', 'feature/login', 'F-0001', 'main', NULL, NULL, NULL, 'auto', ?),
        ('repo-backend', 'uat/feature/login', 'F-0001', 'env-copy', 'uat', 'feature/login', NULL,
          'manual', ?),
        ('repo-backend', 'feature/login-ui', 'F-0001', 'stack', NULL, NULL, 'feature/login',
          'auto', ?),
        ('repo-portal', 'feature/login', 'F-0002', 'main', NULL, NULL, NULL, 'auto', ?)`,
    at,
    at,
    at,
    at,
  );
  run(
    `INSERT INTO link_evidence (feature_id, repository_id, branch_name, source, kind, confidence,
        detail, created_at)
      VALUES ('F-0001', 'repo-backend', 'feature/login', 'auto', 'pr-base', 'strong', 'base', ?)`,
    at,
  );
  // Three suggestions with the last deleted, so the AUTOINCREMENT high mark is above the kept ids.
  for (const branch of ["uat/feature/login", "feature/login-ui", "feature/other"]) {
    run(
      `INSERT INTO grouping_suggestions (repository_id, branch_name, target_feature_id, role,
          for_environment, source_branch, kind, confidence, detail, state, created_at, decided_at)
        VALUES ('repo-portal', ?, 'F-0002', ?, ?, ?, 'env-suffix-name', 'medium', '', 'dismissed',
          ?, ?)`,
      branch,
      branch.startsWith("uat/") ? "env-copy" : "main",
      branch.startsWith("uat/") ? "uat" : null,
      branch.startsWith("uat/") ? "feature/login" : null,
      at,
      at,
    );
  }
  run("DELETE FROM grouping_suggestions WHERE branch_name = 'feature/other'");
  run(
    `INSERT INTO manual_unlinks (repository_id, branch_name, feature_id, created_at)
      VALUES ('repo-portal', 'feature/login-ui', 'F-0002', ?)`,
    at,
  );
  run(
    `INSERT INTO action_plans (id, kind, target, body, requested_by, state, created_at, expires_at)
      VALUES ('plan-1', 'send-to-environment', '{}', '{}', '{}', 'confirmed', ?, ?)`,
    at,
    at,
  );
  run(
    `INSERT INTO actions (id, plan_id, kind, state, requested_by, confirmed_by, approved_by,
        needs_guard_override, created_at, updated_at)
      VALUES ('action-1', 'plan-1', 'send-to-environment', 'running', '{}', '{}', 'user', 0, ?, ?)`,
    at,
    at,
  );
  run(
    `INSERT INTO action_activity (action_id, at, from_state, to_state, approved_by)
      VALUES ('action-1', ?, 'approved', 'running', 'user')`,
    at,
  );
  run(
    `INSERT INTO action_conflicts (action_id, repository_id, feature_id, environment,
        environment_branch, environment_sha, copy_branch, source_branch, conflict_sha,
        conflicting_files, remaining_picks, worktree_path, worktree_head, worktree_fingerprint,
        state, created_at)
      VALUES ('action-1', 'repo-backend', 'F-0001', 'uat', 'uat', ?, 'uat/feature/login',
        'feature/login', ?, '[]', '[]', '/tmp/worktree', ?, 'fingerprint', 'open', ?)`,
    sha,
    sha,
    sha,
    at,
  );
  run("INSERT INTO action_kind_approval_modes (kind, mode) VALUES ('send-to-environment', 'self')");
  run(
    `INSERT INTO status_snapshot (id, format, computed_at, statuses, last_activity)
      VALUES (1, 1, ?, '[]', '{}')`,
    at,
  );
  run(`INSERT INTO app_settings (key, value) VALUES ('syncIntervalMinutes', '10')`);
};

describe("workspaces migration on a version 10 store", () => {
  let root: string;
  let database: DatabaseSync;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tracker-migration-"));
    database = openDatabase(root);
    runMigrations(database, throughTen);
    seedVersionTen(database);
  });

  afterEach(async () => {
    // rm runs even when beforeEach failed before the database opened.
    try {
      if (database?.isOpen === true) {
        database.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps every row of every table", () => {
    const tables = userTables(database);
    const columns = new Map(tables.map((table) => [table, columnsOf(database, table)]));
    const before = readAllRows(database, tables, columns);
    // Every table holds data, so a lost table or row can't pass unnoticed.
    expect(Object.entries(before).filter(([, rows]) => rows.length === 0)).toEqual([]);

    expect(runMigrations(database, throughEleven)).toEqual([11]);

    expect(readAllRows(database, tables, columns)).toEqual(before);
    expect(userTables(database)).toEqual([...tables, "workspaces"].sort());
  });

  it("puts every repo and environment in one Default workspace", () => {
    runMigrations(database, throughEleven);

    const workspaces = database.prepare("SELECT id, name, position FROM workspaces").all();
    const id = workspaces[0]?.id;
    expect(typeof id).toBe("string");
    expect(workspaces).toEqual([{ id, name: "Default", position: 1 }]);
    for (const table of ["features", "repositories", "environments", "repository_environments"]) {
      expect(database.prepare(`SELECT DISTINCT workspace_id FROM ${table}`).all(), table).toEqual([
        { workspace_id: id },
      ]);
    }
  });

  it("keeps every other table, index and trigger as it was, and every CHECK of the rebuilt ones", () => {
    const before = readSchema(database);

    runMigrations(database, throughEleven);

    const after = readSchema(database);
    const untouched = (entries: SchemaEntry[]) =>
      entries.filter(({ table }) => !rebuilt.includes(table) && table !== "workspaces");
    expect(untouched(after)).toEqual(untouched(before));
    // The 017-021 history triggers in particular.
    const historyTriggers = (entries: SchemaEntry[]) =>
      entries.filter(({ type, table }) => type === "trigger" && table !== "workspaces");
    expect(historyTriggers(after).length).toBeGreaterThanOrEqual(14);
    expect(historyTriggers(after)).toEqual(historyTriggers(before));
    expect(
      after
        .filter(({ type, table }) => type === "trigger" && table === "workspaces")
        .map(({ name }) => name),
    ).toEqual(["workspaces_default_kept", "workspaces_position_unchanged"]);
    let checkCount = 0;
    for (const table of rebuilt) {
      const sqlOf = (entries: SchemaEntry[]) =>
        normalise(entries.find(({ type, name }) => type === "table" && name === table)?.sql ?? "");
      const kept = sqlOf(after);
      for (const check of checksOf(sqlOf(before))) {
        checkCount += 1;
        expect(kept, `${table}: ${check}`).toContain(check);
      }
    }
    // So the comparison can't pass by finding nothing to compare.
    expect(checkCount).toBe(38);
    // Every index comes back under its old name.
    const indexNames = (entries: SchemaEntry[]) =>
      entries.filter(({ type, name }) => type === "index" && !name.startsWith("sqlite_"));
    expect(indexNames(after).map(({ name }) => name)).toEqual(
      expect.arrayContaining(indexNames(before).map(({ name }) => name)),
    );
  });

  it("leaves no broken reference, foreign keys on, and the suggestion ids never reused", () => {
    runMigrations(database, throughEleven);

    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(foreignKeysOn(database)).toBe(true);
    expect(
      database.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'grouping_suggestions'").get(),
    ).toEqual({ seq: 3 });
    expect(
      database
        .prepare(
          `INSERT INTO grouping_suggestions (repository_id, branch_name, target_feature_id, role,
              kind, confidence, detail, state, created_at)
            VALUES ('repo-portal', 'feature/new', 'F-0002', 'main', 'pr-base', 'weak', '', 'open', ?)
            RETURNING id`,
        )
        .get(at),
    ).toEqual({ id: 4 });
  });

  it("migrates a store with a reference already broken, and reports it", () => {
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO repository_mirrors (repository_id, remote_url, ref_format, created_at)
          VALUES ('repo-gone', 'git@github-work:acme/gone.git', 'files', ?)`,
      )
      .run(at);
    database.exec("PRAGMA foreign_keys = ON");
    const warnings: string[] = [];

    expect(
      runMigrations(database, throughEleven, { onWarning: (message) => warnings.push(message) }),
    ).toEqual([11]);

    expect(warnings).toEqual([
      "Migration 11 (workspaces) kept references that were already broken: repository_mirrors → repositories (1).",
    ]);
    expect(
      database
        .prepare("SELECT repository_id FROM repository_mirrors WHERE repository_id = 'repo-gone'")
        .get(),
    ).toEqual({ repository_id: "repo-gone" });
    expect(foreignKeysOn(database)).toBe(true);
  });

  it("is a no-op when run again", () => {
    runMigrations(database, throughEleven);
    const schema = readSchema(database);
    const tables = userTables(database);
    const columns = new Map(tables.map((table) => [table, columnsOf(database, table)]));
    const rows = readAllRows(database, tables, columns);

    expect(runMigrations(database, throughEleven)).toEqual([]);

    expect(readSchema(database)).toEqual(schema);
    expect(readAllRows(database, tables, columns)).toEqual(rows);
  });

  describe("after the migration", () => {
    let defaultId: string;
    let otherId: string;

    beforeEach(() => {
      runMigrations(database, throughEleven);
      defaultId = String(database.prepare("SELECT id FROM workspaces").get()?.id);
      otherId = "workspace-mobile";
      database
        .prepare(
          "INSERT INTO workspaces (id, name, position, created_at) VALUES (?, 'Mobile', 2, ?)",
        )
        .run(otherId, at);
      database
        .prepare(
          `INSERT INTO environments (workspace_id, name, position)
            VALUES (?, 'dev', 1), (?, 'beta', 2)`,
        )
        .run(otherId, otherId);
    });

    it("allows the same environment name in two workspaces, but not twice in one", () => {
      expect(
        database.prepare("SELECT count(*) AS count FROM environments WHERE name = ?").get("dev"),
      ).toEqual({ count: 2 });
      expect(() =>
        database
          .prepare("INSERT INTO environments (workspace_id, name, position) VALUES (?, 'dev', 9)")
          .run(otherId),
      ).toThrow(/UNIQUE constraint failed/u);
    });

    it("refuses a mapping to another workspace's environment at the store level", () => {
      // The right workspace with the other one's environment name.
      expect(() =>
        database
          .prepare(
            `INSERT INTO repository_environments (repository_id, workspace_id, environment, branch)
              VALUES ('repo-backend', ?, 'beta', 'beta')`,
          )
          .run(defaultId),
      ).toThrow(/FOREIGN KEY constraint failed/u);
      // The other workspace's id, to reach its environment: the repo isn't in that workspace.
      expect(() =>
        database
          .prepare(
            `INSERT INTO repository_environments (repository_id, workspace_id, environment, branch)
              VALUES ('repo-backend', ?, 'beta', 'beta')`,
          )
          .run(otherId),
      ).toThrow(/FOREIGN KEY constraint failed/u);
      // Moving a mapped repo to another workspace would strand its mappings.
      expect(() =>
        database
          .prepare("UPDATE repositories SET workspace_id = ? WHERE id = 'repo-backend'")
          .run(otherId),
      ).toThrow(/FOREIGN KEY constraint failed/u);
    });

    it("refuses a repo without a workspace or in an unknown one, and a workspace with repos going", () => {
      const insert = (workspaceId: string | null) => () =>
        database
          .prepare(
            `INSERT INTO repositories (id, workspace_id, owner, name, label, account_profile_id,
                created_at, updated_at)
              VALUES ('repo-new', ?, 'acme', 'new', 'new', 'profile-1', ?, ?)`,
          )
          .run(workspaceId, at, at);
      expect(insert(null)).toThrow(/NOT NULL constraint failed/u);
      expect(insert("missing")).toThrow(/FOREIGN KEY constraint failed/u);
      expect(() => database.prepare("DELETE FROM workspaces WHERE id = ?").run(defaultId)).toThrow(
        /the default workspace is kept/u,
      );
      database
        .prepare(
          "INSERT INTO workspaces (id, name, position, created_at) VALUES ('web', 'Web', 3, ?)",
        )
        .run(at);
      expect(insert("web")).not.toThrow();
      expect(() => database.prepare("DELETE FROM workspaces WHERE id = 'web'").run()).toThrow(
        /FOREIGN KEY constraint failed/u,
      );
      // An empty workspace goes, with its environments.
      database.prepare("DELETE FROM workspaces WHERE id = ?").run(otherId);
      expect(
        database
          .prepare("SELECT count(*) AS count FROM environments WHERE workspace_id = ?")
          .get(otherId),
      ).toEqual({ count: 0 });
    });

    it("refuses a feature without a workspace or in an unknown one, and keeps a workspace with features", () => {
      const insert = (id: string, workspaceId: string | null) => () =>
        database
          .prepare(
            `INSERT INTO features (id, workspace_id, title, title_manual, kind, kind_manual,
                kind_guessed, state, created_at, updated_at)
              VALUES (?, ?, 'Login', 0, 'feature', 0, 0, 'active', ?, ?)`,
          )
          .run(id, workspaceId, at, at);
      expect(insert("F-0010", null)).toThrow(/NOT NULL constraint failed/u);
      expect(insert("F-0010", "missing")).toThrow(/FOREIGN KEY constraint failed/u);
      expect(insert("F-0010", otherId)).not.toThrow();
      expect(() => database.prepare("DELETE FROM workspaces WHERE id = ?").run(otherId)).toThrow(
        /FOREIGN KEY constraint failed/u,
      );
    });

    it("renames an environment with its repo mappings through the composite key", () => {
      database
        .prepare("UPDATE environments SET name = 'staging' WHERE workspace_id = ? AND name = 'uat'")
        .run(defaultId);

      expect(
        database
          .prepare(
            "SELECT environment, branch FROM repository_environments WHERE branch = 'uat' ORDER BY 1",
          )
          .all(),
      ).toEqual([
        { environment: "staging", branch: "uat" },
        { environment: "staging", branch: "uat" },
      ]);
    });
  });
});

describe("workspaces migration on a new store", () => {
  it("creates Default with dev, uat and master", async () => {
    const root = await mkdtemp(join(tmpdir(), "tracker-migration-"));
    const database = openDatabase(root);
    try {
      expect(runMigrations(database, trackerMigrations)).toContain(11);
      expect(database.prepare("SELECT name FROM workspaces").all()).toEqual([{ name: "Default" }]);
      expect(database.prepare("SELECT name FROM environments ORDER BY position").all()).toEqual([
        { name: "dev" },
        { name: "uat" },
        { name: "master" },
      ]);
      expect(foreignKeysOn(database)).toBe(true);
    } finally {
      database.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
