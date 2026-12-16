import { chmodSync, existsSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const TRACKER_DATABASE_FILE = "tracker.db";

const BUSY_TIMEOUT_MILLISECONDS = 5000;
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;

/** Exported for tests; `openDatabase` is the entry point. Throws if SQLite won't switch to WAL. */
export const configureConnection = (database: DatabaseSync): void => {
  const result = database.prepare("PRAGMA journal_mode = WAL").get();
  const journalMode = String(result?.journal_mode).toLowerCase();
  if (journalMode !== "wal") {
    throw new Error(
      `Could not switch the database to WAL mode (SQLite reported "${journalMode}"). Jarvis needs WAL so the app and the background daemon can share the file.`,
    );
  }
  database.exec("PRAGMA foreign_keys = ON");
};

const isPermissionError = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "EPERM" || code === "EACCES";
};

/** Exported for tests, which inject `changeMode`. Skips missing files and symlinks. */
export const restrictFileMode = (path: string, changeMode = chmodSync): void => {
  // A symlink could point anywhere, so never follow it to change another file's mode.
  if (lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true) {
    return;
  }
  try {
    changeMode(path, PRIVATE_FILE_MODE);
  } catch (error) {
    // Another user's store can still be read (the CLI only reads), just not tightened.
    if (!isPermissionError(error)) {
      throw error;
    }
  }
};

/** WAL and a busy timeout let the desktop app and the CLI have the file open together. */
export const openDatabase = (directory: string): DatabaseSync => {
  // The store holds account details, so only the user may read it; an existing directory keeps its mode.
  if (!existsSync(directory)) {
    mkdirSync(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  }
  const databasePath = join(directory, TRACKER_DATABASE_FILE);
  // The timeout is set at open so even the first WAL switch waits for another process's lock.
  const database = new DatabaseSync(databasePath, {
    timeout: BUSY_TIMEOUT_MILLISECONDS,
  });
  try {
    // Before WAL: SQLite creates `-wal` and `-shm` with the main file's permissions.
    restrictFileMode(databasePath);
    // Side files left by an unclean exit keep their old mode; SQLite only sets it on creation.
    restrictFileMode(`${databasePath}-wal`);
    restrictFileMode(`${databasePath}-shm`);
    configureConnection(database);
  } catch (error) {
    database.close();
    throw error;
  }
  return database;
};
