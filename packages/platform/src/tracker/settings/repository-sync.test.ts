import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PullRequest } from "@jarvis/core/tracker";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import { insertAccountProfile } from "./account-profiles.js";
import { getHttpCacheEntry, setHttpCacheEntry } from "./http-cache.js";
import { getPullRequest, listPullRequests, upsertPullRequest } from "./pull-requests.js";
import { deleteRepository, insertRepository } from "./repositories.js";
import {
  clearErrorForOldRepositoryName,
  clearRateLimitReset,
  getRepositorySyncStatus,
  recordRateLimitReset,
  recordRepositorySettings,
  recordSyncAttempt,
  recordSyncFailure,
  recordSyncSuccess,
  type RepositorySyncSettings,
  wipeRepositoryPullRequestData,
} from "./repository-sync.js";
import { inTransaction } from "./transaction.js";

const firstRun = new Date("2026-10-28T10:00:00.000Z");
const secondRun = new Date("2026-10-28T11:00:00.000Z");
const resetAt = new Date("2026-10-28T12:00:00.000Z");

const settings: RepositorySyncSettings = {
  fullName: "acme/backend",
  firstSyncWindowDays: 90,
  defaultBranch: "master",
  allowMergeCommit: true,
  allowSquashMerge: false,
  allowRebaseMerge: true,
  deleteBranchOnMerge: false,
};

describe("repository sync store", () => {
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

  const status = () => getRepositorySyncStatus(store.database, repositoryId);

  const succeed = (watermark?: string, at: Date = firstRun) =>
    recordSyncSuccess(store.database, repositoryId, { at, watermark });

  const fail = (at: Date = secondRun) =>
    recordSyncFailure(store.database, repositoryId, { at, kind: "timeout", message: "Timed out" });

  it("returns undefined before anything is recorded", () => {
    expect(status()).toBeUndefined();
  });

  it("round-trips the repo settings", () => {
    expect(recordRepositorySettings(store.database, repositoryId, settings)).toEqual({
      repositoryId,
      ...settings,
    });
    expect(status()).toEqual({ repositoryId, ...settings });
  });

  it("stores missing merge settings as unknown, overwriting known ones", () => {
    recordRepositorySettings(store.database, repositoryId, settings);

    const updated = recordRepositorySettings(store.database, repositoryId, {
      ...settings,
      allowMergeCommit: undefined,
      allowSquashMerge: undefined,
      allowRebaseMerge: undefined,
      deleteBranchOnMerge: undefined,
    });

    expect(updated).toEqual({
      repositoryId,
      fullName: "acme/backend",
      firstSyncWindowDays: 90,
      defaultBranch: "master",
    });
  });

  it("keeps sync history when settings change", () => {
    succeed("2026-10-28T09:00:00Z");
    recordRepositorySettings(store.database, repositoryId, settings);
    expect(status()).toMatchObject({
      lastSuccessAt: firstRun.toISOString(),
      updatedAtWatermark: "2026-10-28T09:00:00Z",
    });
  });

  it("records an attempt, keeping everything else", () => {
    recordRepositorySettings(store.database, repositoryId, settings);
    expect(recordSyncAttempt(store.database, repositoryId, firstRun)).toEqual({
      repositoryId,
      ...settings,
      lastAttemptAt: firstRun.toISOString(),
    });
  });

  it("tracks success, then failure, then success", () => {
    expect(succeed("2026-10-28T09:00:00Z")).toEqual({
      repositoryId,
      updatedAtWatermark: "2026-10-28T09:00:00Z",
      lastAttemptAt: firstRun.toISOString(),
      lastSuccessAt: firstRun.toISOString(),
    });

    expect(fail()).toEqual({
      repositoryId,
      updatedAtWatermark: "2026-10-28T09:00:00Z",
      lastAttemptAt: secondRun.toISOString(),
      lastSuccessAt: firstRun.toISOString(),
      lastError: { kind: "timeout", message: "Timed out" },
    });

    const recovered = succeed("2026-10-28T10:30:00Z", secondRun);
    expect(recovered).toMatchObject({
      updatedAtWatermark: "2026-10-28T10:30:00Z",
      lastSuccessAt: secondRun.toISOString(),
    });
    expect(recovered).not.toHaveProperty("lastError");
  });

  it("records a failure before any success", () => {
    const failed = fail();
    expect(failed).toMatchObject({ lastError: { kind: "timeout", message: "Timed out" } });
    expect(failed).not.toHaveProperty("lastSuccessAt");
    expect(failed).not.toHaveProperty("updatedAtWatermark");
  });

  it("keeps a rate-limit reset through a failure and clears it on success", () => {
    expect(recordRateLimitReset(store.database, repositoryId, resetAt)).toEqual({
      repositoryId,
      rateLimitResetAt: resetAt.toISOString(),
    });
    expect(fail()?.rateLimitResetAt).toBe(resetAt.toISOString());
    expect(succeed()).not.toHaveProperty("rateLimitResetAt");
  });

  describe("clearRateLimitReset", () => {
    it("clears only the reset, of only that repo", () => {
      for (const id of [repositoryId, otherRepositoryId]) {
        recordSyncFailure(store.database, id, {
          at: firstRun,
          kind: "rate-limited",
          message: "limited",
        });
        recordRateLimitReset(store.database, id, resetAt);
      }

      clearRateLimitReset(store.database, repositoryId);

      const status = getRepositorySyncStatus(store.database, repositoryId);
      expect(status).not.toHaveProperty("rateLimitResetAt");
      expect(status?.lastError).toEqual({ kind: "rate-limited", message: "limited" });
      expect(status?.lastAttemptAt).toBe(firstRun.toISOString());
      expect(getRepositorySyncStatus(store.database, otherRepositoryId)?.rateLimitResetAt).toBe(
        resetAt.toISOString(),
      );
    });

    it("creates no row for a repo with no sync state", () => {
      clearRateLimitReset(store.database, repositoryId);
      expect(getRepositorySyncStatus(store.database, repositoryId)).toBeUndefined();
    });
  });

  describe("clearErrorForOldRepositoryName", () => {
    it("clears only the error, of only that repo", () => {
      for (const id of [repositoryId, otherRepositoryId]) {
        recordSyncFailure(store.database, id, {
          at: firstRun,
          kind: "account-problem",
          message: "denied",
        });
      }

      clearErrorForOldRepositoryName(store.database, repositoryId);

      const status = getRepositorySyncStatus(store.database, repositoryId);
      expect(status).not.toHaveProperty("lastError");
      expect(status?.lastAttemptAt).toBe(firstRun.toISOString());
      expect(getRepositorySyncStatus(store.database, otherRepositoryId)?.lastError).toEqual({
        kind: "account-problem",
        message: "denied",
      });
    });

    it("keeps a rate-limited error, since the wait depends on its kind", () => {
      recordSyncFailure(store.database, repositoryId, {
        at: firstRun,
        kind: "rate-limited",
        message: "limited",
      });
      recordRateLimitReset(store.database, repositoryId, resetAt);

      clearErrorForOldRepositoryName(store.database, repositoryId);

      const status = getRepositorySyncStatus(store.database, repositoryId);
      expect(status?.lastError).toEqual({ kind: "rate-limited", message: "limited" });
      expect(status?.rateLimitResetAt).toBe(resetAt.toISOString());
    });

    it("creates no row for a repo with no sync state", () => {
      clearErrorForOldRepositoryName(store.database, repositoryId);
      expect(getRepositorySyncStatus(store.database, repositoryId)).toBeUndefined();
    });
  });

  describe("watermark", () => {
    it("moves forward", () => {
      succeed("2026-10-28T09:00:00Z");
      expect(succeed("2026-10-28T09:00:01Z")?.updatedAtWatermark).toBe("2026-10-28T09:00:01Z");
    });

    it("does not move backwards", () => {
      succeed("2026-10-28T09:00:00Z");
      expect(succeed("2026-10-28T08:59:59Z")?.updatedAtWatermark).toBe("2026-10-28T09:00:00Z");
    });

    it("compares instants, not text", () => {
      // As text `…:00Z` sorts after `…:00.500Z`, so a text comparison would refuse this move.
      succeed("2026-10-28T09:00:00Z");
      expect(succeed("2026-10-28T09:00:00.500Z")?.updatedAtWatermark).toBe(
        "2026-10-28T09:00:00.500Z",
      );
    });

    it("stays when a success brings no watermark", () => {
      succeed("2026-10-28T09:00:00Z");
      expect(succeed(undefined, secondRun)).toMatchObject({
        updatedAtWatermark: "2026-10-28T09:00:00Z",
        lastSuccessAt: secondRun.toISOString(),
      });
    });

    it("ignores an unreadable watermark", () => {
      succeed("2026-10-28T09:00:00Z");
      expect(succeed("soon")?.updatedAtWatermark).toBe("2026-10-28T09:00:00Z");
    });

    it("replaces an unreadable stored watermark", () => {
      succeed("2026-10-28T09:00:00Z");
      store.database.prepare("UPDATE repository_sync SET updated_at_watermark = 'garbage'").run();
      expect(succeed("2026-10-01T00:00:00Z")?.updatedAtWatermark).toBe("2026-10-01T00:00:00Z");
    });

    it("can move back after a wipe", () => {
      succeed("2026-10-28T09:00:00Z");
      wipeRepositoryPullRequestData(store.database, repositoryId);
      expect(status()).not.toHaveProperty("updatedAtWatermark");
      expect(succeed("2026-10-01T00:00:00Z")?.updatedAtWatermark).toBe("2026-10-01T00:00:00Z");
    });
  });

  it("undoes the cache entry and the success together when an outer step fails", () => {
    setHttpCacheEntry(store.database, {
      repositoryId,
      resource: "pulls:all",
      etag: '"old"',
      at: firstRun,
    });
    const before = succeed("2026-10-28T09:00:00Z");

    expect(() => {
      inTransaction(store.database, () => {
        setHttpCacheEntry(store.database, {
          repositoryId,
          resource: "pulls:all",
          etag: '"new"',
          at: secondRun,
        });
        recordSyncSuccess(store.database, repositoryId, {
          at: secondRun,
          watermark: "2026-10-28T10:30:00Z",
        });
        throw new Error("boom");
      });
    }).toThrow("boom");

    expect(getHttpCacheEntry(store.database, repositoryId, "pulls:all")).toEqual({
      resource: "pulls:all",
      etag: '"old"',
      updatedAt: firstRun.toISOString(),
    });
    expect(status()).toEqual(before);
  });

  it("reads unreadable fields as absent", () => {
    recordRepositorySettings(store.database, repositoryId, settings);
    succeed("2026-10-28T09:00:00Z");
    store.database.exec("PRAGMA ignore_check_constraints = ON");
    store.database
      .prepare(
        `UPDATE repository_sync SET full_name = '', default_branch = '', allow_merge_commit = 7,
          first_sync_window_days = -1, updated_at_watermark = 'x', last_attempt_at = 'x',
          last_success_at = 'x', last_error_kind = '', last_error_message = 'lost its kind',
          rate_limit_reset_at = 'x'`,
      )
      .run();
    store.database.exec("PRAGMA ignore_check_constraints = OFF");

    expect(status()).toEqual({
      repositoryId,
      allowSquashMerge: false,
      allowRebaseMerge: true,
      deleteBranchOnMerge: false,
    });
  });

  it("does nothing for an unknown repo", () => {
    const id = "no-such-repo";
    expect(recordRepositorySettings(store.database, id, settings)).toBeUndefined();
    expect(recordSyncAttempt(store.database, id, firstRun)).toBeUndefined();
    expect(recordSyncSuccess(store.database, id, { at: firstRun })).toBeUndefined();
    expect(
      recordSyncFailure(store.database, id, { at: firstRun, kind: "x", message: "y" }),
    ).toBeUndefined();
    expect(recordRateLimitReset(store.database, id, resetAt)).toBeUndefined();
    expect(getRepositorySyncStatus(store.database, id)).toBeUndefined();
  });

  it("keeps repos apart", () => {
    succeed("2026-10-28T09:00:00Z");
    fail();
    recordRepositorySettings(store.database, otherRepositoryId, {
      ...settings,
      fullName: "acme/portal",
    });

    expect(getRepositorySyncStatus(store.database, otherRepositoryId)).toEqual({
      repositoryId: otherRepositoryId,
      ...settings,
      fullName: "acme/portal",
    });
    expect(status()).not.toHaveProperty("fullName");
  });

  it("deletes the row with its repo", () => {
    succeed();
    deleteRepository(store.database, repositoryId);
    expect(status()).toBeUndefined();
  });

  describe("wipeRepositoryPullRequestData", () => {
    const putPullRequest = (id: string): void => {
      const pullRequest: PullRequest = {
        repositoryId: id,
        number: 1,
        title: "Add login",
        body: null,
        authorLogin: null,
        headRef: "feature/login",
        headSha: "abc123",
        headRepositoryFullName: null,
        baseRef: "dev",
        state: "open",
        draft: false,
        mergeableState: "unknown",
        checksState: "none",
        reviewState: "pending",
        mergeCommitSha: null,
        mergeMethodGuess: null,
        url: "https://github.com/acme/backend/pull/1",
        labels: [],
        links: [],
        createdAt: "2026-10-28T10:00:00Z",
        updatedAt: "2026-10-28T11:00:00Z",
        mergedAt: null,
        closedAt: null,
      };
      upsertPullRequest(store.database, pullRequest);
      setHttpCacheEntry(store.database, {
        repositoryId: id,
        resource: "pulls:all",
        etag: '"x"',
        at: firstRun,
      });
    };

    it("removes PRs, ETags, the watermark, repo settings and the success time", () => {
      putPullRequest(repositoryId);
      recordRepositorySettings(store.database, repositoryId, settings);
      succeed("2026-10-28T09:00:00Z");
      fail();

      wipeRepositoryPullRequestData(store.database, repositoryId);

      expect(listPullRequests(store.database, repositoryId)).toEqual([]);
      expect(getHttpCacheEntry(store.database, repositoryId, "pulls:all")).toBeUndefined();
      expect(status()).toEqual({
        repositoryId,
        fullName: settings.fullName,
        firstSyncWindowDays: settings.firstSyncWindowDays,
        lastAttemptAt: secondRun.toISOString(),
        lastError: { kind: "timeout", message: "Timed out" },
      });
    });

    it("leaves other repos alone", () => {
      putPullRequest(repositoryId);
      putPullRequest(otherRepositoryId);
      recordSyncSuccess(store.database, otherRepositoryId, {
        at: firstRun,
        watermark: "2026-10-28T09:00:00Z",
      });

      wipeRepositoryPullRequestData(store.database, repositoryId);

      expect(getPullRequest(store.database, otherRepositoryId, 1)).toBeDefined();
      expect(getHttpCacheEntry(store.database, otherRepositoryId, "pulls:all")).toBeDefined();
      expect(getRepositorySyncStatus(store.database, otherRepositoryId)?.updatedAtWatermark).toBe(
        "2026-10-28T09:00:00Z",
      );
    });

    it("works on a repo with no sync row", () => {
      putPullRequest(repositoryId);
      wipeRepositoryPullRequestData(store.database, repositoryId);
      expect(listPullRequests(store.database, repositoryId)).toEqual([]);
      expect(status()).toBeUndefined();
    });

    it("undoes everything when the surrounding transaction fails", () => {
      putPullRequest(repositoryId);
      succeed("2026-10-28T09:00:00Z");

      expect(() => {
        inTransaction(store.database, () => {
          wipeRepositoryPullRequestData(store.database, repositoryId);
          throw new Error("boom");
        });
      }).toThrow("boom");

      expect(getPullRequest(store.database, repositoryId, 1)).toBeDefined();
      expect(getHttpCacheEntry(store.database, repositoryId, "pulls:all")).toBeDefined();
      expect(status()).toMatchObject({
        updatedAtWatermark: "2026-10-28T09:00:00Z",
        lastSuccessAt: firstRun.toISOString(),
      });
    });
  });
});
