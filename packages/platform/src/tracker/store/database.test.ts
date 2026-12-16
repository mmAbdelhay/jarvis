import { chmodSync, existsSync, mkdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  configureConnection,
  openDatabase,
  restrictFileMode,
  TRACKER_DATABASE_FILE,
} from "./database.js";

describe("openDatabase", () => {
  let root: string;
  let database: DatabaseSync | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tracker-store-"));
  });

  afterEach(async () => {
    // rm runs even when beforeEach failed before the database opened.
    try {
      if (database?.isOpen === true) {
        database.close();
      }
      database = undefined;
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("creates the directory and tracker.db", () => {
    const directory = join(root, "nested", "pr-tracker");
    database = openDatabase(directory);
    expect(existsSync(join(directory, TRACKER_DATABASE_FILE))).toBe(true);
  });

  it("turns on WAL, foreign keys and a busy timeout", () => {
    database = openDatabase(root);
    expect(database.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(database.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    expect(database.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
  });

  it("re-opens an existing file and keeps its data", () => {
    database = openDatabase(root);
    database.exec("CREATE TABLE kept (value TEXT)");
    database.exec("INSERT INTO kept VALUES ('still here')");
    database.close();

    database = openDatabase(root);
    expect(database.prepare("SELECT value FROM kept").all()).toEqual([{ value: "still here" }]);
    expect(database.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  });

  it("configures a second connection to the same file the same way", () => {
    database = openDatabase(root);
    const second = openDatabase(root);
    try {
      expect(second.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
      expect(second.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      expect(second.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    } finally {
      second.close();
    }
  });
});

describe.skipIf(process.platform === "win32")("openDatabase permissions", () => {
  let root: string;
  let database: DatabaseSync | undefined;

  const modeOf = (path: string): number => statSync(path).mode & 0o777;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tracker-store-mode-"));
  });

  afterEach(async () => {
    // rm runs even when beforeEach failed before the database opened.
    try {
      if (database?.isOpen === true) {
        database.close();
      }
      database = undefined;
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("creates a new data directory as 0700", () => {
    const directory = join(root, "pr-tracker");
    database = openDatabase(directory);
    expect(modeOf(directory)).toBe(0o700);
  });

  it("creates tracker.db and its WAL file as 0600", () => {
    database = openDatabase(root);
    database.exec("CREATE TABLE written (value TEXT)");
    database.exec("INSERT INTO written VALUES ('x')");
    expect(modeOf(join(root, TRACKER_DATABASE_FILE))).toBe(0o600);
    expect(modeOf(join(root, `${TRACKER_DATABASE_FILE}-wal`))).toBe(0o600);
  });

  it("tightens an existing 0644 tracker.db to 0600", () => {
    const file = join(root, TRACKER_DATABASE_FILE);
    writeFileSync(file, "");
    chmodSync(file, 0o644);
    database = openDatabase(root);
    expect(modeOf(file)).toBe(0o600);
  });

  it("tightens pre-existing 0644 -wal and -shm files to 0600", () => {
    const file = join(root, TRACKER_DATABASE_FILE);
    // An open raw WAL connection keeps both side files on disk, like a process that never closed.
    const raw = new DatabaseSync(file);
    try {
      raw.exec("PRAGMA journal_mode = WAL");
      raw.exec("CREATE TABLE written (value TEXT)");
      raw.exec("INSERT INTO written VALUES ('x')");
      for (const suffix of ["-wal", "-shm"]) {
        chmodSync(`${file}${suffix}`, 0o644);
      }
      database = openDatabase(root);
      expect(modeOf(`${file}-wal`)).toBe(0o600);
      expect(modeOf(`${file}-shm`)).toBe(0o600);
    } finally {
      raw.close();
    }
  });

  it("does not change the mode of a symlinked tracker.db target", () => {
    const target = join(root, "elsewhere.db");
    writeFileSync(target, "");
    chmodSync(target, 0o644);
    const directory = join(root, "store");
    mkdirSync(directory);
    symlinkSync(target, join(directory, TRACKER_DATABASE_FILE));
    database = openDatabase(directory);
    expect(modeOf(target)).toBe(0o644);
  });

  it("leaves the mode of an existing directory alone", () => {
    chmodSync(root, 0o755);
    database = openDatabase(root);
    expect(modeOf(root)).toBe(0o755);
  });
});

describe("restrictFileMode", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tracker-store-restrict-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const failingWith = (code: string) => (): void => {
    throw Object.assign(new Error(`chmod failed: ${code}`), { code });
  };

  it.each([["EPERM"], ["EACCES"]])("ignores %s from chmod", (code) => {
    const file = join(root, TRACKER_DATABASE_FILE);
    writeFileSync(file, "");
    expect(() => {
      restrictFileMode(file, failingWith(code));
    }).not.toThrow();
  });

  it("rethrows any other chmod error", () => {
    const file = join(root, TRACKER_DATABASE_FILE);
    writeFileSync(file, "");
    expect(() => {
      restrictFileMode(file, failingWith("EIO"));
    }).toThrow(/chmod failed: EIO/u);
  });

  it("skips a missing file", () => {
    const changeMode = vi.fn();
    restrictFileMode(join(root, "absent.db"), changeMode);
    expect(changeMode).not.toHaveBeenCalled();
  });
});

describe("configureConnection", () => {
  it("throws when SQLite refuses WAL mode", () => {
    // An in-memory database can't use WAL; SQLite answers "memory" instead.
    const memory = new DatabaseSync(":memory:");
    try {
      expect(() => {
        configureConnection(memory);
      }).toThrow(/WAL mode \(SQLite reported "memory"\)/u);
      expect(() => {
        configureConnection(memory);
      }).toThrow(/Jarvis needs WAL so the app and the background daemon can share the file\./u);
    } finally {
      memory.close();
    }
  });
});
