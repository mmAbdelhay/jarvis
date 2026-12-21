import type { DatabaseSync } from "node:sqlite";

export interface Migration {
  version: number;
  name: string;
  up: (database: DatabaseSync) => void;
  /**
   * Runs with foreign keys off, so a table can be rebuilt without its DROP cascading into the
   * tables that reference it. The whole database must then pass `foreign_key_check` before COMMIT.
   */
  foreignKeysOff?: boolean;
}

export class DatabaseTooNewError extends Error {
  readonly databaseVersion: number;
  readonly knownVersion: number;

  constructor(databaseVersion: number, knownVersion: number) {
    super(
      `The database was created by a newer version of Jarvis (schema version ${databaseVersion}, this version knows up to ${knownVersion}). Update Jarvis to open it.`,
    );
    this.name = "DatabaseTooNewError";
    this.databaseVersion = databaseVersion;
    this.knownVersion = knownVersion;
  }
}

export class MigrationHistoryError extends Error {
  constructor(detail: string) {
    super(
      `The database's migration history doesn't match this version of Jarvis: ${detail} Refusing to migrate it.`,
    );
    this.name = "MigrationHistoryError";
  }
}

const validateMigrations = (migrations: readonly Migration[]): void => {
  let previous = 0;
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version <= previous) {
      throw new Error(
        `Migration versions must be positive integers in strictly ascending order: ${migration.version} (${migration.name}) follows ${previous}.`,
      );
    }
    previous = migration.version;
  }
};

const appliedVersions = (database: DatabaseSync): Set<number> => {
  const rows = database.prepare("SELECT version FROM schema_migrations").all();
  return new Set(rows.map((row) => Number(row.version)));
};

/** Refuses a database that is newer than the code, records unknown versions, or skips one. */
const checkHistory = (recorded: ReadonlySet<number>, migrations: readonly Migration[]): void => {
  const knownVersion = migrations.at(-1)?.version ?? 0;
  const databaseVersion = Math.max(0, ...recorded);
  if (databaseVersion > knownVersion) {
    throw new DatabaseTooNewError(databaseVersion, knownVersion);
  }
  const knownVersions = new Set(migrations.map((migration) => migration.version));
  for (const version of [...recorded].sort((left, right) => left - right)) {
    if (!knownVersions.has(version)) {
      throw new MigrationHistoryError(
        `it records schema version ${version}, which this version doesn't know.`,
      );
    }
  }
  const skipped = migrations.find(
    (migration) => migration.version < databaseVersion && !recorded.has(migration.version),
  );
  if (skipped !== undefined) {
    throw new MigrationHistoryError(
      `schema version ${skipped.version} (${skipped.name}) is missing although version ${databaseVersion} is recorded.`,
    );
  }
};

const foreignKeysEnabled = (database: DatabaseSync): boolean =>
  Number(database.prepare("PRAGMA foreign_keys").get()?.foreign_keys) === 1;

export interface MigrationOptions {
  /** Told about broken references a migration found and left as they were. Defaults to console.warn. */
  onWarning?: (message: string) => void;
}

/**
 * Broken references by `child → parent`. Counted rather than listed by rowid, as a rebuilt table
 * may give its rows new rowids.
 */
const brokenReferences = (database: DatabaseSync): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const row of database.prepare("PRAGMA foreign_key_check").all()) {
    const key = `${String(row.table)} → ${String(row.parent)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
};

const describeReferences = (counts: ReadonlyMap<string, number>): string =>
  [...counts].map(([key, count]) => `${key} (${count})`).join(", ");

/** Refuses references the migration broke; ones already broken before it are only reported. */
const checkReferences = (
  database: DatabaseSync,
  migration: Migration,
  before: ReadonlyMap<string, number>,
  onWarning: (message: string) => void,
): void => {
  const after = brokenReferences(database);
  const added = new Map(
    [...after]
      .map(([key, count]): [string, number] => [key, count - (before.get(key) ?? 0)])
      .filter(([, count]) => count > 0),
  );
  if (added.size > 0) {
    throw new Error(
      `Migration ${migration.version} (${migration.name}) would break references in ${describeReferences(added)}; nothing was changed.`,
    );
  }
  if (after.size > 0) {
    onWarning(
      `Migration ${migration.version} (${migration.name}) kept references that were already broken: ${describeReferences(after)}.`,
    );
  }
};

/** Applies one migration in its own transaction. False when it is already recorded. */
const applyMigration = (
  database: DatabaseSync,
  migration: Migration,
  migrations: readonly Migration[],
  onWarning: (message: string) => void,
): boolean => {
  const switchForeignKeys = migration.foreignKeysOff === true && foreignKeysEnabled(database);
  // SQLite ignores this pragma inside a transaction, so it is switched before BEGIN.
  if (switchForeignKeys) {
    database.exec("PRAGMA foreign_keys = OFF");
  }
  try {
    // IMMEDIATE takes the write lock up front, so the app and the CLI can't both apply one migration.
    database.exec("BEGIN IMMEDIATE");
    try {
      // Re-checked under the lock: another process may have migrated since the last check.
      const recorded = appliedVersions(database);
      checkHistory(recorded, migrations);
      if (recorded.has(migration.version)) {
        database.exec("COMMIT");
        return false;
      }
      // Taken first, so a store that already had a broken reference can still be migrated.
      const before = migration.foreignKeysOff === true ? brokenReferences(database) : undefined;
      migration.up(database);
      if (before !== undefined) {
        checkReferences(database, migration, before, onWarning);
      }
      database
        .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
        .run(migration.version, migration.name, new Date().toISOString());
      database.exec("COMMIT");
      return true;
    } catch (error) {
      // SQLite may already have rolled back (e.g. on SQLITE_FULL); a second ROLLBACK would hide the cause.
      if (database.isTransaction) {
        database.exec("ROLLBACK");
      }
      throw error;
    }
  } finally {
    if (switchForeignKeys) {
      database.exec("PRAGMA foreign_keys = ON");
    }
  }
};

/** Applies pending migrations in order, each in its own transaction. Returns the versions applied. */
export const runMigrations = (
  database: DatabaseSync,
  migrations: readonly Migration[],
  {
    onWarning = (message) => {
      console.warn(message);
    },
  }: MigrationOptions = {},
): number[] => {
  validateMigrations(migrations);
  database.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
  );

  // Up-front check so an empty migration list still refuses a newer database.
  checkHistory(appliedVersions(database), migrations);

  const applied: number[] = [];
  for (const migration of migrations) {
    if (applyMigration(database, migration, migrations, onWarning)) {
      applied.push(migration.version);
    }
  }
  return applied;
};
