import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openDatabase } from "./database.js";
import {
  DatabaseTooNewError,
  type Migration,
  MigrationHistoryError,
  runMigrations,
} from "./migration-runner.js";

const createTable = (version: number, table: string): Migration => ({
  version,
  name: `create ${table}`,
  up: (database) => {
    database.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY)`);
  },
});

const tableExists = (database: DatabaseSync, table: string): boolean =>
  database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
  undefined;

const recordedVersions = (database: DatabaseSync): number[] =>
  database
    .prepare("SELECT version FROM schema_migrations ORDER BY version")
    .all()
    .map((row) => Number(row.version));

describe("runMigrations", () => {
  let root: string;
  let database: DatabaseSync;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tracker-store-"));
    database = openDatabase(root);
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

  it("applies every migration in order on a fresh database and records it", () => {
    const order: number[] = [];
    const migrations: Migration[] = [1, 2, 3].map((version) => ({
      version,
      name: `step ${version}`,
      up: () => {
        order.push(version);
      },
    }));

    expect(runMigrations(database, migrations)).toEqual([1, 2, 3]);
    expect(order).toEqual([1, 2, 3]);
    const rows = database.prepare("SELECT version, name, applied_at FROM schema_migrations").all();
    expect(rows.map((row) => [row.version, row.name])).toEqual([
      [1, "step 1"],
      [2, "step 2"],
      [3, "step 3"],
    ]);
    for (const row of rows) {
      expect(Number.isNaN(Date.parse(String(row.applied_at)))).toBe(false);
    }
  });

  it("is a no-op when run again", () => {
    const migrations = [createTable(1, "first"), createTable(2, "second")];
    runMigrations(database, migrations);

    expect(runMigrations(database, migrations)).toEqual([]);
    expect(recordedVersions(database)).toEqual([1, 2]);
  });

  it("applies only the pending migrations after an upgrade", () => {
    runMigrations(database, [createTable(1, "first")]);

    expect(runMigrations(database, [createTable(1, "first"), createTable(2, "second")])).toEqual([
      2,
    ]);
    expect(tableExists(database, "second")).toBe(true);
  });

  it("rolls back a failing migration and keeps the earlier ones", () => {
    const failing: Migration = {
      version: 2,
      name: "half done",
      up: (target) => {
        target.exec("CREATE TABLE half_done (id INTEGER PRIMARY KEY)");
        throw new Error("boom");
      },
    };

    expect(() =>
      runMigrations(database, [createTable(1, "first"), failing, createTable(3, "third")]),
    ).toThrow("boom");
    expect(tableExists(database, "first")).toBe(true);
    expect(tableExists(database, "half_done")).toBe(false);
    expect(tableExists(database, "third")).toBe(false);
    expect(recordedVersions(database)).toEqual([1]);
    expect(database.isTransaction).toBe(false);
  });

  it.each([
    ["unsorted", [createTable(2, "second"), createTable(1, "first")]],
    ["duplicate", [createTable(1, "first"), createTable(1, "again")]],
    ["non-positive", [createTable(0, "zero")]],
  ])("throws on %s versions without touching the database", (_label, migrations) => {
    expect(() => runMigrations(database, migrations)).toThrow(/ascending order/u);
    expect(tableExists(database, "schema_migrations")).toBe(false);
  });

  it("refuses a database created by a newer version and applies nothing", () => {
    runMigrations(database, [createTable(5, "fifth")]);

    const older = [createTable(1, "first"), createTable(2, "second")];
    expect(() => runMigrations(database, older)).toThrow(DatabaseTooNewError);
    expect(() => runMigrations(database, older)).toThrow(
      /newer version of Jarvis \(schema version 5, this version knows up to 2\)\. Update Jarvis to open it\./u,
    );
    expect(tableExists(database, "first")).toBe(false);
    expect(tableExists(database, "second")).toBe(false);
    expect(recordedVersions(database)).toEqual([5]);
  });

  it("refuses a newer database even before any migration is known", () => {
    runMigrations(database, [createTable(1, "first")]);

    expect(() => runMigrations(database, [])).toThrow(DatabaseTooNewError);
  });

  it("applies each migration once when two connections migrate the same file", () => {
    const second = openDatabase(root);
    try {
      const migrations = [
        createTable(1, "first"),
        createTable(2, "second"),
        createTable(3, "third"),
      ];

      expect(runMigrations(database, migrations)).toEqual([1, 2, 3]);
      expect(runMigrations(second, migrations)).toEqual([]);
      expect(recordedVersions(database)).toEqual([1, 2, 3]);
      expect(recordedVersions(second)).toEqual([1, 2, 3]);
    } finally {
      second.close();
    }
  });

  it("stops when a newer version is recorded after the up-front check", () => {
    // Stands in for a newer app that migrates between this run's up-front check and its next lock.
    const newerAppMigrates: Migration = {
      version: 1,
      name: "first",
      up: (target) => {
        target.exec("CREATE TABLE first (id INTEGER PRIMARY KEY)");
        target
          .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
          .run(4, "from a newer app", new Date().toISOString());
      },
    };

    expect(() =>
      runMigrations(database, [
        newerAppMigrates,
        createTable(2, "second"),
        createTable(3, "third"),
      ]),
    ).toThrow(DatabaseTooNewError);
    expect(tableExists(database, "second")).toBe(false);
    expect(tableExists(database, "third")).toBe(false);
    expect(recordedVersions(database)).toEqual([1, 4]);
    expect(database.isTransaction).toBe(false);
  });

  it("refuses a history with a gap and applies nothing", () => {
    runMigrations(database, [createTable(1, "first"), createTable(3, "third")]);

    const migrations = [createTable(1, "first"), createTable(2, "second"), createTable(3, "third")];
    expect(() => runMigrations(database, migrations)).toThrow(MigrationHistoryError);
    expect(() => runMigrations(database, migrations)).toThrow(/schema version 2 .* is missing/u);
    expect(() => runMigrations(database, migrations)).toThrow(
      /doesn't match this version of Jarvis:/u,
    );
    expect(tableExists(database, "second")).toBe(false);
    expect(recordedVersions(database)).toEqual([1, 3]);
  });

  it("refuses a history with a version the code does not know and applies nothing", () => {
    runMigrations(database, [createTable(1, "first"), createTable(2, "other")]);

    const migrations = [createTable(1, "first"), createTable(3, "third")];
    expect(() => runMigrations(database, migrations)).toThrow(MigrationHistoryError);
    expect(() => runMigrations(database, migrations)).toThrow(/schema version 2, which/u);
    expect(tableExists(database, "third")).toBe(false);
    expect(recordedVersions(database)).toEqual([1, 2]);
  });

  it("refuses a gap that appears after the up-front check", () => {
    const otherProcessSkips: Migration = {
      version: 1,
      name: "first",
      up: (target) => {
        target
          .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
          .run(3, "third", new Date().toISOString());
      },
    };

    expect(() =>
      runMigrations(database, [
        otherProcessSkips,
        createTable(2, "second"),
        createTable(3, "third"),
      ]),
    ).toThrow(MigrationHistoryError);
    expect(tableExists(database, "second")).toBe(false);
    expect(recordedVersions(database)).toEqual([1, 3]);
  });

  describe("a migration with foreign keys off", () => {
    const foreignKeysOn = (): boolean =>
      Number(database.prepare("PRAGMA foreign_keys").get()?.foreign_keys) === 1;

    const parentAndChild: Migration = {
      version: 1,
      name: "parent and child",
      up: (target) => {
        target.exec(`
          CREATE TABLE parent (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
          CREATE TABLE child (id INTEGER PRIMARY KEY,
            parent_id INTEGER NOT NULL REFERENCES parent (id) ON DELETE CASCADE);
          INSERT INTO parent VALUES (1, 'one'), (2, 'two');
          INSERT INTO child VALUES (10, 1), (20, 2);
        `);
      },
    };

    // The documented SQLite rebuild: with foreign keys on, the DROP would cascade into child.
    const rebuildParent = (extra = ""): Migration => ({
      version: 2,
      name: "rebuild parent",
      foreignKeysOff: true,
      up: (target) => {
        target.exec(`
          CREATE TABLE parent_next (id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT);
          INSERT INTO parent_next (id, name) SELECT id, name FROM parent;
          DROP TABLE parent;
          ALTER TABLE parent_next RENAME TO parent;
          ${extra}
        `);
      },
    });

    const rows = (): unknown[] => [
      ...database.prepare("SELECT id, name FROM parent ORDER BY id").all(),
      ...database.prepare("SELECT id, parent_id FROM child ORDER BY id").all(),
    ];

    it("rebuilds a referenced table without cascading, then turns foreign keys back on", () => {
      runMigrations(database, [parentAndChild]);
      const before = rows();

      expect(runMigrations(database, [parentAndChild, rebuildParent()])).toEqual([2]);

      expect(rows()).toEqual(before);
      expect(foreignKeysOn()).toBe(true);
      expect(() => {
        database.exec("INSERT INTO child VALUES (30, 99)");
      }).toThrow(/FOREIGN KEY constraint failed/u);
    });

    it("rolls back a migration that breaks a reference, keeping every row and the old version", () => {
      runMigrations(database, [parentAndChild]);
      const before = rows();

      expect(() =>
        runMigrations(database, [
          parentAndChild,
          rebuildParent("DELETE FROM parent WHERE id = 2;"),
        ]),
      ).toThrow(/would break references in child → parent \(1\); nothing was changed/u);

      expect(recordedVersions(database)).toEqual([1]);
      expect(rows()).toEqual(before);
      expect(
        database.prepare("SELECT sql FROM sqlite_master WHERE name = 'parent'").get()?.sql,
      ).not.toMatch(/note/u);
      expect(foreignKeysOn()).toBe(true);
      expect(database.isTransaction).toBe(false);
    });

    it("rolls back a migration that throws, keeping every row and turning foreign keys back on", () => {
      runMigrations(database, [parentAndChild]);
      const before = rows();
      const failing: Migration = {
        ...rebuildParent(),
        up: (target) => {
          rebuildParent().up(target);
          throw new Error("disk full");
        },
      };

      expect(() => runMigrations(database, [parentAndChild, failing])).toThrow(/disk full/u);

      expect(recordedVersions(database)).toEqual([1]);
      expect(rows()).toEqual(before);
      expect(foreignKeysOn()).toBe(true);
    });

    it("migrates a store with a reference broken before, reporting it rather than refusing", () => {
      runMigrations(database, [parentAndChild]);
      database.exec("PRAGMA foreign_keys = OFF");
      database.exec("INSERT INTO child VALUES (30, 99)");
      database.exec("PRAGMA foreign_keys = ON");
      const warnings: string[] = [];

      expect(
        runMigrations(database, [parentAndChild, rebuildParent()], {
          onWarning: (message) => warnings.push(message),
        }),
      ).toEqual([2]);

      expect(warnings).toEqual([
        "Migration 2 (rebuild parent) kept references that were already broken: child → parent (1).",
      ]);
      expect(database.prepare("SELECT id FROM child WHERE id = 30").get()).toEqual({ id: 30 });
      expect(foreignKeysOn()).toBe(true);
    });

    it("still refuses a new broken reference beside one broken before, naming only the new", () => {
      runMigrations(database, [parentAndChild]);
      database.exec("PRAGMA foreign_keys = OFF");
      database.exec("INSERT INTO child VALUES (30, 99)");
      database.exec("PRAGMA foreign_keys = ON");

      expect(() =>
        runMigrations(
          database,
          [parentAndChild, rebuildParent("DELETE FROM parent WHERE id = 2;")],
          { onWarning: () => undefined },
        ),
      ).toThrow(/would break references in child → parent \(1\); nothing was changed/u);
      expect(recordedVersions(database)).toEqual([1]);
      expect(database.prepare("SELECT count(*) AS count FROM parent").get()).toEqual({ count: 2 });
    });

    it("leaves foreign keys off when they were off before", () => {
      database.exec("PRAGMA foreign_keys = OFF");

      runMigrations(database, [parentAndChild, rebuildParent()]);

      expect(foreignKeysOn()).toBe(false);
    });
  });
});
