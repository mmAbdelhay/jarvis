import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import type { MirrorRefFormat, RepositoryMirrorStatus } from "@jarvis/core/tracker";

import { inTransaction } from "./transaction.js";

export interface MirrorCreatedInput {
  repositoryId: string;
  remoteUrl: string;
  refFormat: MirrorRefFormat;
  createdAt: Date;
}

export interface MirrorFetchSuccess {
  at: Date;
  branchCount: number;
}

export interface MirrorFetchFailure {
  at: Date;
  kind: string;
  message: string;
}

const timestampSchema = z.iso.datetime();

const requiredFieldsSchema = z.object({
  repository_id: z.string().min(1),
  remote_url: z.string().min(1),
  ref_format: z.enum(["files", "reftable"]),
  created_at: timestampSchema,
});

const branchCountSchema = z.number().int().nonnegative();
const errorKindSchema = z.string().min(1);

const selectColumns = `repository_id, remote_url, ref_format, created_at, last_attempt_at,
  last_success_at, branch_count, last_error_kind, last_error_message`;

export const optionalField = <Value>(
  schema: z.ZodType<Value>,
  value: unknown,
): Value | undefined => {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

// A hand-edited or older database must not crash every read: a bad optional field reads as absent.
const toMirrorStatus = (row: Record<string, unknown>): RepositoryMirrorStatus | undefined => {
  const required = requiredFieldsSchema.safeParse(row);
  // Without where it came from or its format the mirror can't be trusted; reading it as missing forces a fresh clone.
  if (!required.success) {
    return undefined;
  }
  const lastAttemptAt = optionalField(timestampSchema, row.last_attempt_at);
  const lastSuccessAt = optionalField(timestampSchema, row.last_success_at);
  const branchCount = optionalField(branchCountSchema, row.branch_count);
  const errorKind = optionalField(errorKindSchema, row.last_error_kind);
  const errorMessage = optionalField(z.string(), row.last_error_message);
  return {
    repositoryId: required.data.repository_id,
    remoteUrl: required.data.remote_url,
    refFormat: required.data.ref_format,
    createdAt: required.data.created_at,
    ...(lastAttemptAt === undefined ? {} : { lastAttemptAt }),
    ...(lastSuccessAt === undefined ? {} : { lastSuccessAt }),
    ...(branchCount === undefined ? {} : { branchCount }),
    ...(errorKind === undefined || errorMessage === undefined
      ? {}
      : { lastError: { kind: errorKind, message: errorMessage } }),
  };
};

export const getMirrorState = (
  database: DatabaseSync,
  repositoryId: string,
): RepositoryMirrorStatus | undefined => {
  const row = database
    .prepare(`SELECT ${selectColumns} FROM repository_mirrors WHERE repository_id = ?`)
    .get(repositoryId);
  return row === undefined ? undefined : toMirrorStatus(row);
};

/** Stores a freshly cloned mirror, replacing any previous row: a re-clone starts fresh. Undefined if the repo doesn't exist. */
export const recordMirrorCreated = (
  database: DatabaseSync,
  input: MirrorCreatedInput,
): RepositoryMirrorStatus | undefined =>
  inTransaction(database, () => {
    const result = database
      .prepare(
        `INSERT INTO repository_mirrors (repository_id, remote_url, ref_format, created_at)
          SELECT id, ?, ?, ? FROM repositories WHERE id = ?
          ON CONFLICT (repository_id) DO UPDATE SET
            remote_url = excluded.remote_url, ref_format = excluded.ref_format,
            created_at = excluded.created_at, last_attempt_at = NULL, last_success_at = NULL,
            branch_count = NULL, last_error_kind = NULL, last_error_message = NULL`,
      )
      .run(input.remoteUrl, input.refFormat, input.createdAt.toISOString(), input.repositoryId);
    return result.changes === 0 ? undefined : getMirrorState(database, input.repositoryId);
  });

/** Records a successful fetch and clears the last error. Undefined if the repo has no mirror row. */
export const recordMirrorFetchSuccess = (
  database: DatabaseSync,
  repositoryId: string,
  success: MirrorFetchSuccess,
): RepositoryMirrorStatus | undefined =>
  inTransaction(database, () => {
    const at = success.at.toISOString();
    const result = database
      .prepare(
        `UPDATE repository_mirrors SET last_attempt_at = ?, last_success_at = ?, branch_count = ?,
          last_error_kind = NULL, last_error_message = NULL
          WHERE repository_id = ?`,
      )
      .run(at, at, success.branchCount, repositoryId);
    return result.changes === 0 ? undefined : getMirrorState(database, repositoryId);
  });

/** Records a failed fetch; the last success and branch count stay so the UI can show how stale the mirror is. */
export const recordMirrorFetchFailure = (
  database: DatabaseSync,
  repositoryId: string,
  failure: MirrorFetchFailure,
): RepositoryMirrorStatus | undefined =>
  inTransaction(database, () => {
    const result = database
      .prepare(
        `UPDATE repository_mirrors SET last_attempt_at = ?, last_error_kind = ?, last_error_message = ?
          WHERE repository_id = ?`,
      )
      .run(failure.at.toISOString(), failure.kind, failure.message, repositoryId);
    return result.changes === 0 ? undefined : getMirrorState(database, repositoryId);
  });

/** False if there was no row. */
export const deleteMirrorState = (database: DatabaseSync, repositoryId: string): boolean =>
  database.prepare("DELETE FROM repository_mirrors WHERE repository_id = ?").run(repositoryId)
    .changes > 0;
