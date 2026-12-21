import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Repository } from "@jarvis/core/tracker";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";
import type { AccessCheckResult } from "../accounts/access-check.js";

import { getAccessCheck, recordAccessCheck } from "./access-checks.js";
import { insertAccountProfile } from "./account-profiles.js";
import { deleteRepository, getRepository, insertRepository } from "./repositories.js";

const passing: AccessCheckResult = {
  passed: true,
  parts: {
    api: { passed: true, message: "API as jane-work ✓, push ✓" },
    ssh: { passed: true, message: "SSH as jane-work ✓" },
    remote: { passed: true, message: "git ls-remote ✓" },
  },
  apiLogin: "jane-work",
  sshLogin: "jane-work",
  userId: 42,
  canPush: true,
  message: "API as jane-work ✓, SSH as jane-work ✓, push ✓",
};

const failing: AccessCheckResult = {
  passed: false,
  parts: {
    api: { passed: false, reason: "bad-credentials", message: "GitHub rejected the token." },
    ssh: { passed: false, reason: "permission-denied", message: "Key refused." },
    remote: { passed: false, reason: "ls-remote-failed", message: "ls-remote failed." },
  },
  message: "API: GitHub rejected the token. SSH: Key refused. Remote: ls-remote failed.",
};

describe("access checks store", () => {
  let store: TestDatabase;
  let repository: Repository;

  beforeEach(async () => {
    store = await createTestDatabase();
    const profile = insertAccountProfile(store.database, workProfile);
    repository = insertRepository(store.database, {
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: profile.id,
    });
  });

  afterEach(async () => {
    await store.close();
  });

  const rowCount = (): number =>
    Number(
      store.database.prepare("SELECT count(*) AS total FROM repository_access_checks").get()?.total,
    );

  it("returns undefined before any check", () => {
    expect(getAccessCheck(store.database, repository.id)).toBeUndefined();
  });

  it("stores a passing result and enables the repo", () => {
    const checkedAt = new Date("2026-10-28T10:00:00.000Z");
    const stored = recordAccessCheck(store.database, repository.id, passing, checkedAt);

    expect(stored).toEqual({
      repositoryId: repository.id,
      checkedAt: "2026-10-28T10:00:00.000Z",
      passed: true,
      parts: passing.parts,
      apiLogin: "jane-work",
      sshLogin: "jane-work",
      canPush: true,
      message: passing.message,
    });
    expect(getAccessCheck(store.database, repository.id)).toEqual(stored);
    expect(getRepository(store.database, repository.id)?.enabled).toBe(true);
  });

  it("stores a failing result and disables the repo", () => {
    recordAccessCheck(store.database, repository.id, passing);
    const stored = recordAccessCheck(store.database, repository.id, failing);

    expect(stored).toMatchObject({ passed: false, message: failing.message });
    expect(stored).not.toHaveProperty("apiLogin");
    expect(stored).not.toHaveProperty("sshLogin");
    expect(stored).not.toHaveProperty("canPush");
    expect(getRepository(store.database, repository.id)?.enabled).toBe(false);
  });

  it("keeps one row per repo, the latest", () => {
    recordAccessCheck(store.database, repository.id, failing, new Date("2026-10-28T10:00:00Z"));
    recordAccessCheck(store.database, repository.id, passing, new Date("2026-10-28T11:00:00Z"));

    expect(rowCount()).toBe(1);
    expect(getAccessCheck(store.database, repository.id)).toMatchObject({
      checkedAt: "2026-10-28T11:00:00.000Z",
      passed: true,
    });
  });

  it("round-trips the parts JSON including failure reasons", () => {
    recordAccessCheck(store.database, repository.id, failing);
    expect(getAccessCheck(store.database, repository.id)?.parts).toEqual(failing.parts);
  });

  it("stores can_push = false distinctly from unknown", () => {
    recordAccessCheck(store.database, repository.id, { ...failing, canPush: false });
    expect(getAccessCheck(store.database, repository.id)?.canPush).toBe(false);
  });

  it("does nothing for an unknown repo", () => {
    expect(recordAccessCheck(store.database, "no-such-repo", passing)).toBeUndefined();
    expect(rowCount()).toBe(0);
  });

  it("deletes the result with its repo", () => {
    recordAccessCheck(store.database, repository.id, passing);
    deleteRepository(store.database, repository.id);
    expect(rowCount()).toBe(0);
  });

  it("rejects parts that are not a JSON object", () => {
    expect(() =>
      store.database
        .prepare(
          `INSERT INTO repository_access_checks (repository_id, checked_at, passed, parts, message)
            VALUES (?, ?, 1, ?, 'x')`,
        )
        .run(repository.id, new Date().toISOString(), "[1"),
    ).toThrow(/CHECK constraint/u);
  });

  it("marks every part unknown when the stored parts are unreadable", () => {
    store.database
      .prepare(
        `INSERT INTO repository_access_checks (repository_id, checked_at, passed, parts, message)
          VALUES (?, ?, 1, ?, 'x')`,
      )
      .run(repository.id, new Date().toISOString(), '{"api":{"passed":"yes"}}');

    const unknownPart = {
      passed: false,
      reason: "unreadable",
      message: "Stored result is unreadable; run the check again",
    };
    expect(getAccessCheck(store.database, repository.id)?.parts).toEqual({
      api: unknownPart,
      ssh: unknownPart,
      remote: unknownPart,
    });
  });

  it("rolls back the enabled flag when storing fails", () => {
    const broken = { ...passing, message: null } as unknown as AccessCheckResult;
    expect(() => recordAccessCheck(store.database, repository.id, broken)).toThrow();
    expect(getRepository(store.database, repository.id)?.enabled).toBe(false);
    expect(rowCount()).toBe(0);
  });
});
