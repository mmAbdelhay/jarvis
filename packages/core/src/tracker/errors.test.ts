import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  ChangeSetUnavailableError,
  ConflictError,
  EnvironmentBranchUnreadableError,
  ProjectTrackerExistsError,
  RepositoryTrackedError,
  SettingsValidationError,
  StoreNotFoundError,
  toConflictError,
} from "./errors.js";

const sqliteErrorFrom = (statement: string): unknown => {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE parent (id TEXT PRIMARY KEY, label TEXT UNIQUE);
    CREATE TABLE child (parent_id TEXT REFERENCES parent (id) ON DELETE RESTRICT);
    INSERT INTO parent VALUES ('p1', 'one');
    INSERT INTO child VALUES ('p1');
  `);
  try {
    database.exec(statement);
  } catch (error) {
    return error;
  } finally {
    database.close();
  }
  throw new Error(`Expected "${statement}" to fail`);
};

const messages = { exists: "already exists", inUse: "in use" };

describe("toConflictError", () => {
  it.each([
    ["a unique violation", "INSERT INTO parent VALUES ('p2', 'one')", "already exists"],
    ["a primary-key violation", "INSERT INTO parent VALUES ('p1', 'two')", "already exists"],
    ["an ON DELETE RESTRICT violation", "DELETE FROM parent", "in use"],
    ["a dangling reference", "INSERT INTO child VALUES ('nope')", "in use"],
  ])("maps %s by its SQLite error code", (_case, statement, message) => {
    const mapped = toConflictError(sqliteErrorFrom(statement), messages);
    expect(mapped).toBeInstanceOf(ConflictError);
    expect((mapped as Error).message).toBe(message);
  });

  it("leaves other errors and unmapped kinds unchanged", () => {
    const syntax = sqliteErrorFrom("SELEC 1");
    expect(toConflictError(syntax, messages)).toBe(syntax);
    const unique = sqliteErrorFrom("INSERT INTO parent VALUES ('p2', 'one')");
    expect(toConflictError(unique, { inUse: "in use" })).toBe(unique);
    const plain = new Error("boom");
    expect(toConflictError(plain, messages)).toBe(plain);
  });
});

describe("SettingsValidationError", () => {
  it("names the field in the message", () => {
    const error = new SettingsValidationError("environments.0.branch", "Enter a branch name");
    expect(error.field).toBe("environments.0.branch");
    expect(error.message).toBe("environments.0.branch: Enter a branch name");
  });
});

describe("EnvironmentBranchUnreadableError", () => {
  it("names the branch in the message without raw control characters", () => {
    const name = "de\u0007v\n\u007f\u009b[31m";
    const error = new EnvironmentBranchUnreadableError("repo-1", name);
    expect(error).toMatchObject({
      name: "EnvironmentBranchUnreadableError",
      repositoryId: "repo-1",
      branch: name,
    });
    expect(error.message).not.toMatch(/\p{Cc}/u);
    expect(error.message).toContain(String.raw`"de\u0007v\n\u007f\u009b[31m"`);
  });

  it("is about a tip that is not a commit unless told the branch is not in the mirror", () => {
    const unreadable = new EnvironmentBranchUnreadableError("repo-1", "dev");
    expect(unreadable.reason).toBe("not-a-commit");
    expect(unreadable.message).toBe(
      'Environment branch "dev" does not point to a readable commit.',
    );

    const absent = new EnvironmentBranchUnreadableError("repo-1", "dev\u009b", {
      reason: "not-in-mirror",
    });
    expect(absent.reason).toBe("not-in-mirror");
    expect(absent.message).toBe(
      String.raw`Environment branch "dev\u009b" is not in the mirror; check the repo's environment mapping.`,
    );
  });
});

describe("ChangeSetUnavailableError", () => {
  it("names the branch in the message without raw control characters, DEL and C1 included", () => {
    const name = "feature/\u007fx\u009b[2J";
    const error = new ChangeSetUnavailableError("no-boundary", "repo-1", name);
    expect(error.branch).toBe(name);
    expect(error.message).not.toMatch(/\p{Cc}/u);
    expect(error.message).toBe(
      String.raw`No change set for branch "feature/\u007fx\u009b[2J": no-boundary.`,
    );
  });
});

describe("StoreNotFoundError", () => {
  it("names the missing store's path", () => {
    const error = new StoreNotFoundError("/data/tracker.db");
    expect(error.message).toBe("No tracker store at /data/tracker.db.");
    expect(error.path).toBe("/data/tracker.db");
  });
});

describe("RepositoryTrackedError", () => {
  it("is a conflict that names the workspace holding the repo", () => {
    const error = new RepositoryTrackedError("acme", "api", "ws-2", "Shop");
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.workspaceId).toBe("ws-2");
    expect(error.message).toBe('Repository acme/api is already tracked in "Shop".');
  });
});

describe("ProjectTrackerExistsError", () => {
  it("is a conflict that names the project's tracker", () => {
    const error = new ProjectTrackerExistsError("github.com/acme/api", "ws-2", "Shop");
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.workspaceId).toBe("ws-2");
    expect(error.message).toBe('Project "github.com/acme/api" already has a tracker: "Shop".');
  });
});
