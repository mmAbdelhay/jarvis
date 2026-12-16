import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import { z } from "zod";

import type { RepositorySyncStatus } from "@jarvis/core/tracker";

import { deleteHttpCacheEntries } from "./http-cache.js";
import { optionalField } from "./mirrors.js";
import { deletePullRequests } from "./pull-requests.js";
import { inTransaction } from "./transaction.js";

export interface RepositorySyncSettings {
  /** The `owner/name` about to be read; store it before any PR so a later rename is noticed. */
  fullName: string;
  firstSyncWindowDays: number;
  defaultBranch: string;
  /** Undefined when GitHub leaves it out: stored as unknown. */
  allowMergeCommit: boolean | undefined;
  allowSquashMerge: boolean | undefined;
  allowRebaseMerge: boolean | undefined;
  deleteBranchOnMerge: boolean | undefined;
}

export interface RepositorySyncSuccess {
  at: Date;
  /** Latest `updatedAt` seen, as GitHub wrote it. Undefined when nothing new came back (a 304). */
  watermark?: string | undefined;
}

export interface RepositorySyncFailureInput {
  at: Date;
  kind: string;
  message: string;
}

const timestampSchema = z.iso.datetime({ offset: true });
const nonEmptySchema = z.string().min(1);
const flagSchema = z.union([z.literal(0), z.literal(1)]);
const windowDaysSchema = z.number().int().positive();

const selectColumns = `repository_id, full_name, default_branch, allow_merge_commit,
  allow_squash_merge, allow_rebase_merge, delete_branch_on_merge, first_sync_window_days,
  updated_at_watermark, last_attempt_at, last_success_at, last_error_kind, last_error_message,
  rate_limit_reset_at`;

const optionalFlag = (value: unknown): boolean | undefined => {
  const flag = optionalField(flagSchema, value);
  return flag === undefined ? undefined : flag === 1;
};

const toFlagColumn = (value: boolean | undefined): number | null =>
  value === undefined ? null : value ? 1 : 0;

// A hand-edited or older database must not crash every read: a bad field reads as absent.
const toSyncStatus = (row: Record<string, unknown>): RepositorySyncStatus | undefined => {
  const repositoryId = optionalField(nonEmptySchema, row.repository_id);
  if (repositoryId === undefined) {
    return undefined;
  }
  const fullName = optionalField(nonEmptySchema, row.full_name);
  const defaultBranch = optionalField(nonEmptySchema, row.default_branch);
  const allowMergeCommit = optionalFlag(row.allow_merge_commit);
  const allowSquashMerge = optionalFlag(row.allow_squash_merge);
  const allowRebaseMerge = optionalFlag(row.allow_rebase_merge);
  const deleteBranchOnMerge = optionalFlag(row.delete_branch_on_merge);
  const firstSyncWindowDays = optionalField(windowDaysSchema, row.first_sync_window_days);
  const updatedAtWatermark = optionalField(timestampSchema, row.updated_at_watermark);
  const lastAttemptAt = optionalField(timestampSchema, row.last_attempt_at);
  const lastSuccessAt = optionalField(timestampSchema, row.last_success_at);
  const errorKind = optionalField(nonEmptySchema, row.last_error_kind);
  const errorMessage = optionalField(z.string(), row.last_error_message);
  const rateLimitResetAt = optionalField(timestampSchema, row.rate_limit_reset_at);
  return {
    repositoryId,
    ...(fullName === undefined ? {} : { fullName }),
    ...(defaultBranch === undefined ? {} : { defaultBranch }),
    ...(allowMergeCommit === undefined ? {} : { allowMergeCommit }),
    ...(allowSquashMerge === undefined ? {} : { allowSquashMerge }),
    ...(allowRebaseMerge === undefined ? {} : { allowRebaseMerge }),
    ...(deleteBranchOnMerge === undefined ? {} : { deleteBranchOnMerge }),
    ...(firstSyncWindowDays === undefined ? {} : { firstSyncWindowDays }),
    ...(updatedAtWatermark === undefined ? {} : { updatedAtWatermark }),
    ...(lastAttemptAt === undefined ? {} : { lastAttemptAt }),
    ...(lastSuccessAt === undefined ? {} : { lastSuccessAt }),
    ...(errorKind === undefined || errorMessage === undefined
      ? {}
      : { lastError: { kind: errorKind, message: errorMessage } }),
    ...(rateLimitResetAt === undefined ? {} : { rateLimitResetAt }),
  };
};

/** Undefined until something has been recorded for the repo. */
export const getRepositorySyncStatus = (
  database: DatabaseSync,
  repositoryId: string,
): RepositorySyncStatus | undefined => {
  const row = database
    .prepare(`SELECT ${selectColumns} FROM repository_sync WHERE repository_id = ?`)
    .get(repositoryId);
  return row === undefined ? undefined : toSyncStatus(row);
};

// The row has no creation step of its own: whichever record comes first makes it.
const updateCreatingRow = (
  database: DatabaseSync,
  repositoryId: string,
  assignments: string,
  values: SQLInputValue[],
): RepositorySyncStatus | undefined =>
  inTransaction(database, () => {
    database
      .prepare(
        `INSERT INTO repository_sync (repository_id) SELECT id FROM repositories WHERE id = ?
          ON CONFLICT (repository_id) DO NOTHING`,
      )
      .run(repositoryId);
    const result = database
      .prepare(`UPDATE repository_sync SET ${assignments} WHERE repository_id = ?`)
      .run(...values, repositoryId);
    return result.changes === 0 ? undefined : getRepositorySyncStatus(database, repositoryId);
  });

/** Undefined if the repo doesn't exist. Replaces every setting, so call it only with a fresh answer, not after a 304. */
export const recordRepositorySettings = (
  database: DatabaseSync,
  repositoryId: string,
  settings: RepositorySyncSettings,
): RepositorySyncStatus | undefined =>
  updateCreatingRow(
    database,
    repositoryId,
    `full_name = ?, first_sync_window_days = ?, default_branch = ?, allow_merge_commit = ?,
      allow_squash_merge = ?, allow_rebase_merge = ?, delete_branch_on_merge = ?`,
    [
      settings.fullName,
      settings.firstSyncWindowDays,
      settings.defaultBranch,
      toFlagColumn(settings.allowMergeCommit),
      toFlagColumn(settings.allowSquashMerge),
      toFlagColumn(settings.allowRebaseMerge),
      toFlagColumn(settings.deleteBranchOnMerge),
    ],
  );

/** Undefined if the repo doesn't exist. */
export const recordSyncAttempt = (
  database: DatabaseSync,
  repositoryId: string,
  at: Date,
): RepositorySyncStatus | undefined =>
  updateCreatingRow(database, repositoryId, "last_attempt_at = ?", [at.toISOString()]);

// By instant, not text: `…:00Z` sorts after `…:00.000Z` although they're the same moment.
const laterWatermark = (
  stored: string | undefined,
  candidate: string | undefined,
): string | undefined => {
  // An unreadable candidate would read back as no watermark and cost a full first sync.
  if (candidate === undefined || !timestampSchema.safeParse(candidate).success) {
    return stored;
  }
  return stored === undefined || Date.parse(candidate) > Date.parse(stored) ? candidate : stored;
};

/** Clears the last error and rate-limit reset. The watermark only moves forward. Undefined if the repo doesn't exist. */
export const recordSyncSuccess = (
  database: DatabaseSync,
  repositoryId: string,
  success: RepositorySyncSuccess,
): RepositorySyncStatus | undefined =>
  inTransaction(database, () => {
    const at = success.at.toISOString();
    const stored = getRepositorySyncStatus(database, repositoryId)?.updatedAtWatermark;
    return updateCreatingRow(
      database,
      repositoryId,
      `last_attempt_at = ?, last_success_at = ?, updated_at_watermark = ?, last_error_kind = NULL,
        last_error_message = NULL, rate_limit_reset_at = NULL`,
      [at, at, laterWatermark(stored, success.watermark) ?? null],
    );
  });

/** The last success and watermark stay: the data is still good and the next run resumes from it. Undefined if the repo doesn't exist. */
export const recordSyncFailure = (
  database: DatabaseSync,
  repositoryId: string,
  failure: RepositorySyncFailureInput,
): RepositorySyncStatus | undefined =>
  updateCreatingRow(
    database,
    repositoryId,
    "last_attempt_at = ?, last_error_kind = ?, last_error_message = ?",
    [failure.at.toISOString(), failure.kind, failure.message],
  );

/** Undefined if the repo doesn't exist. */
export const recordRateLimitReset = (
  database: DatabaseSync,
  repositoryId: string,
  resetAt: Date,
): RepositorySyncStatus | undefined =>
  updateCreatingRow(database, repositoryId, "rate_limit_reset_at = ?", [resetAt.toISOString()]);

/** The wait belonged to the old token or account. Only the reset goes, and no row is created. */
export const clearRateLimitReset = (database: DatabaseSync, repositoryId: string): void => {
  database
    .prepare("UPDATE repository_sync SET rate_limit_reset_at = NULL WHERE repository_id = ?")
    .run(repositoryId);
};

/**
 * A rename drops the error, which was about the old name. A rate-limited one stays: the wait needs
 * its kind. Not part of the wipe, because the engine runs that too.
 */
export const clearErrorForOldRepositoryName = (
  database: DatabaseSync,
  repositoryId: string,
): void => {
  database
    .prepare(
      `UPDATE repository_sync SET last_error_kind = NULL, last_error_message = NULL
        WHERE repository_id = ? AND last_error_kind <> 'rate-limited'`,
    )
    .run(repositoryId);
};

/**
 * Forgets a repo's PR data when its name or window changes, so a renamed repo can't show another
 * repo's PRs, send a stale ETag, keep its merge settings or look freshly synced. The only way the
 * watermark moves back. The last attempt and error stay. So do the stored name and window: if the
 * sync dies before writing new ones, the next run sees the mismatch and wipes again.
 */
export const wipeRepositoryPullRequestData = (
  database: DatabaseSync,
  repositoryId: string,
): void => {
  inTransaction(database, () => {
    deletePullRequests(database, repositoryId);
    deleteHttpCacheEntries(database, repositoryId);
    database
      .prepare(
        `UPDATE repository_sync SET updated_at_watermark = NULL, default_branch = NULL,
          allow_merge_commit = NULL, allow_squash_merge = NULL, allow_rebase_merge = NULL,
          delete_branch_on_merge = NULL, last_success_at = NULL
          WHERE repository_id = ?`,
      )
      .run(repositoryId);
  });
};
