import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { RepositoryMirrorStatus } from "@jarvis/core/tracker";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import { insertAccountProfile } from "./account-profiles.js";
import {
  deleteMirrorState,
  getMirrorState,
  recordMirrorCreated,
  recordMirrorFetchFailure,
  recordMirrorFetchSuccess,
} from "./mirrors.js";
import { deleteRepository, insertRepository } from "./repositories.js";

const remoteUrl = "git@github-work:acme/backend.git";
const createdAt = new Date("2026-10-28T10:00:00.000Z");
const firstFetch = new Date("2026-10-28T10:05:00.000Z");
const secondFetch = new Date("2026-10-28T11:00:00.000Z");
const thirdFetch = new Date("2026-10-28T12:00:00.000Z");

describe("mirror state store", () => {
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

  const rowCount = (): number =>
    Number(store.database.prepare("SELECT count(*) AS total FROM repository_mirrors").get()?.total);

  const create = (
    refFormat: "files" | "reftable" = "reftable",
  ): RepositoryMirrorStatus | undefined =>
    recordMirrorCreated(store.database, { repositoryId, remoteUrl, refFormat, createdAt });

  // Writes raw values the schema's CHECK constraints would reject, as a hand-edited database might hold.
  const writeUnchecked = (assignments: string, ...values: Array<string | number | null>): void => {
    store.database.exec("PRAGMA ignore_check_constraints = ON");
    try {
      store.database
        .prepare(`UPDATE repository_mirrors SET ${assignments} WHERE repository_id = ?`)
        .run(...values, repositoryId);
    } finally {
      store.database.exec("PRAGMA ignore_check_constraints = OFF");
    }
  };

  it("returns undefined before a mirror is created", () => {
    expect(getMirrorState(store.database, repositoryId)).toBeUndefined();
  });

  it("stores a new mirror with no fetch history", () => {
    expect(create()).toEqual({
      repositoryId,
      remoteUrl,
      refFormat: "reftable",
      createdAt: "2026-10-28T10:00:00.000Z",
    });
    expect(getMirrorState(store.database, repositoryId)).toEqual(create());
  });

  it("tracks success, then failure, then success", () => {
    create();

    expect(
      recordMirrorFetchSuccess(store.database, repositoryId, { at: firstFetch, branchCount: 12 }),
    ).toEqual({
      repositoryId,
      remoteUrl,
      refFormat: "reftable",
      createdAt: "2026-10-28T10:00:00.000Z",
      lastAttemptAt: "2026-10-28T10:05:00.000Z",
      lastSuccessAt: "2026-10-28T10:05:00.000Z",
      branchCount: 12,
    });

    const failed = recordMirrorFetchFailure(store.database, repositoryId, {
      at: secondFetch,
      kind: "timeout",
      message: "git fetch timed out after 10 minutes",
    });
    expect(failed).toMatchObject({
      lastAttemptAt: "2026-10-28T11:00:00.000Z",
      lastSuccessAt: "2026-10-28T10:05:00.000Z",
      branchCount: 12,
      lastError: { kind: "timeout", message: "git fetch timed out after 10 minutes" },
    });

    const recovered = recordMirrorFetchSuccess(store.database, repositoryId, {
      at: thirdFetch,
      branchCount: 13,
    });
    expect(recovered).toMatchObject({
      lastAttemptAt: "2026-10-28T12:00:00.000Z",
      lastSuccessAt: "2026-10-28T12:00:00.000Z",
      branchCount: 13,
    });
    expect(recovered).not.toHaveProperty("lastError");
  });

  it("records a failure before any success", () => {
    create();
    const failed = recordMirrorFetchFailure(store.database, repositoryId, {
      at: firstFetch,
      kind: "case-collision",
      message: "Update git to 2.45+",
    });

    expect(failed).toMatchObject({
      lastAttemptAt: "2026-10-28T10:05:00.000Z",
      lastError: { kind: "case-collision", message: "Update git to 2.45+" },
    });
    expect(failed).not.toHaveProperty("lastSuccessAt");
    expect(failed).not.toHaveProperty("branchCount");
  });

  it("replaces the previous row when the mirror is created again", () => {
    create("reftable");
    recordMirrorFetchSuccess(store.database, repositoryId, { at: firstFetch, branchCount: 12 });
    recordMirrorFetchFailure(store.database, repositoryId, {
      at: secondFetch,
      kind: "failed",
      message: "boom",
    });

    const recreated = recordMirrorCreated(store.database, {
      repositoryId,
      remoteUrl: "git@github-work:acme/backend-renamed.git",
      refFormat: "files",
      createdAt: thirdFetch,
    });

    expect(recreated).toEqual({
      repositoryId,
      remoteUrl: "git@github-work:acme/backend-renamed.git",
      refFormat: "files",
      createdAt: "2026-10-28T12:00:00.000Z",
    });
    expect(rowCount()).toBe(1);
  });

  it("deletes the state", () => {
    create();
    expect(deleteMirrorState(store.database, repositoryId)).toBe(true);
    expect(getMirrorState(store.database, repositoryId)).toBeUndefined();
    expect(deleteMirrorState(store.database, repositoryId)).toBe(false);
  });

  it("deletes the state with its repo", () => {
    create();
    deleteRepository(store.database, repositoryId);
    expect(rowCount()).toBe(0);
  });

  it("does nothing for an unknown repo", () => {
    expect(
      recordMirrorCreated(store.database, {
        repositoryId: "no-such-repo",
        remoteUrl,
        refFormat: "files",
        createdAt,
      }),
    ).toBeUndefined();
    expect(
      recordMirrorFetchSuccess(store.database, "no-such-repo", { at: firstFetch, branchCount: 1 }),
    ).toBeUndefined();
    expect(
      recordMirrorFetchFailure(store.database, "no-such-repo", {
        at: firstFetch,
        kind: "failed",
        message: "x",
      }),
    ).toBeUndefined();
    expect(getMirrorState(store.database, "no-such-repo")).toBeUndefined();
    expect(deleteMirrorState(store.database, "no-such-repo")).toBe(false);
    expect(rowCount()).toBe(0);
  });

  it("does not record a fetch for a repo without a mirror", () => {
    expect(
      recordMirrorFetchSuccess(store.database, repositoryId, { at: firstFetch, branchCount: 1 }),
    ).toBeUndefined();
    expect(rowCount()).toBe(0);
  });

  it("reads unreadable optional fields as absent", () => {
    create();
    recordMirrorFetchSuccess(store.database, repositoryId, { at: firstFetch, branchCount: 12 });
    writeUnchecked(
      "last_attempt_at = ?, last_success_at = ?, branch_count = ?, last_error_kind = ?, last_error_message = ?",
      "yesterday",
      "",
      -4,
      "",
      "lost its kind",
    );

    expect(getMirrorState(store.database, repositoryId)).toEqual({
      repositoryId,
      remoteUrl,
      refFormat: "reftable",
      createdAt: "2026-10-28T10:00:00.000Z",
    });
  });

  it("drops an error that has a kind but no message", () => {
    create();
    writeUnchecked("last_error_kind = ?", "timeout");
    expect(getMirrorState(store.database, repositoryId)).not.toHaveProperty("lastError");
  });

  it("reads a row with an unknown ref format as no mirror, so the next sync clones afresh", () => {
    create();
    writeUnchecked("ref_format = ?", "packed");
    expect(getMirrorState(store.database, repositoryId)).toBeUndefined();
  });

  it("reads a row with an unreadable creation time as no mirror", () => {
    create();
    writeUnchecked("created_at = ?", "not a date");
    expect(getMirrorState(store.database, repositoryId)).toBeUndefined();
  });
});
