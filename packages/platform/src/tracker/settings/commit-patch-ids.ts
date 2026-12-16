import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import { objectIdSchema } from "@jarvis/core/tracker";

import type { PatchIdResult } from "../mirror/commit-reads.js";

import { inTransaction } from "./transaction.js";

/** What the cache can answer; `missing` is transient, so it's never stored. */
export type StoredPatchId = Exclude<PatchIdResult, { kind: "missing" }>;

/** SQLite's limit can be as low as 999 in some builds; this stays clear of it, with room for the fixed values. */
const SHA_BATCH_SIZE = 500;

const rowSchema = z.discriminatedUnion("kind", [
  z.object({ sha: objectIdSchema, kind: z.literal("patch"), patch_id: objectIdSchema }),
  z.object({ sha: objectIdSchema, kind: z.literal("empty") }),
  z.object({ sha: objectIdSchema, kind: z.literal("merge") }),
]);

/** Rows per write transaction, so caching a huge environment doesn't hold the database in one go. */
export const PATCH_ID_WRITE_CHUNK_SIZE = 1000;

/**
 * The cache key: `computePatchIds` runs `--verbatim`, and git's version can change the ids. A sync
 * reads git's version once and uses this one scheme for the whole run, so reads and writes never
 * mix schemes. Merge resolution ids don't belong under it: their conflict labels name parents, so
 * they aren't cached.
 */
export const patchIdScheme = (gitVersion: string): string => {
  if (gitVersion === "") {
    throw new Error("Refusing to make a patch-id scheme with no git version");
  }
  return `verbatim@git-${gitVersion}`;
};

const toStoredPatchId = (
  row: Record<string, unknown>,
): { sha: string; stored: StoredPatchId } | undefined => {
  const parsed = rowSchema.safeParse(row);
  // An unreadable entry reads as not cached: the worst outcome is computing it again.
  if (!parsed.success) {
    return undefined;
  }
  const { data } = parsed;
  return {
    sha: data.sha,
    stored: data.kind === "patch" ? { kind: "patch", patchId: data.patch_id } : { kind: data.kind },
  };
};

/** The ones it has, under this scheme only. A SHA left out of the answer isn't cached. */
export const getCommitPatchIds = (
  database: DatabaseSync,
  repositoryId: string,
  scheme: string,
  shas: readonly string[],
): Map<string, StoredPatchId> => {
  const unique = [...new Set(shas)];
  const found = new Map<string, StoredPatchId>();
  for (let start = 0; start < unique.length; start += SHA_BATCH_SIZE) {
    const batch = unique.slice(start, start + SHA_BATCH_SIZE);
    const rows = database
      .prepare(
        `SELECT sha, patch_id, kind FROM commit_patch_ids
          WHERE repository_id = ? AND scheme = ? AND sha IN (${batch.map(() => "?").join(", ")})`,
      )
      .all(repositoryId, scheme, ...batch);
    for (const row of rows) {
      const entry = toStoredPatchId(row);
      if (entry !== undefined) {
        found.set(entry.sha, entry.stored);
      }
    }
  }
  return found;
};

// A row these fields can't read back from would be computed again every time, so it must not be written.
const assertWritable = (scheme: string, results: ReadonlyMap<string, PatchIdResult>): void => {
  const fields = new Set<string>();
  if (scheme === "") {
    fields.add("scheme");
  }
  for (const [sha, result] of results) {
    if (!objectIdSchema.safeParse(sha).success) {
      fields.add("sha");
    }
    if (result.kind === "patch" && !objectIdSchema.safeParse(result.patchId).success) {
      fields.add("patch_id");
    }
  }
  if (fields.size > 0) {
    throw new Error(
      `Refusing to store a commit patch id with invalid fields: ${[...fields].join(", ")}`,
    );
  }
};

/**
 * Takes `computePatchIds`' answer as it comes: a `missing` is skipped and leaves any stored entry
 * alone; the rest replaces what's stored. Inside the caller's transaction it's all or nothing with
 * that transaction. Otherwise each `PATCH_ID_WRITE_CHUNK_SIZE` rows commit on their own, so a
 * failure keeps the chunks before it: harmless for a cache, which computes the rest again. Fields
 * are checked first, so invalid ones write nothing. How many were written; 0 for an unknown repo.
 */
export const setCommitPatchIds = (
  database: DatabaseSync,
  repositoryId: string,
  scheme: string,
  results: ReadonlyMap<string, PatchIdResult>,
  at: Date,
): number => {
  assertWritable(scheme, results);
  const statement = database.prepare(
    `INSERT INTO commit_patch_ids (repository_id, sha, scheme, patch_id, kind, computed_at)
      SELECT id, ?, ?, ?, ?, ? FROM repositories WHERE id = ?
      ON CONFLICT (repository_id, sha, scheme) DO UPDATE SET
        patch_id = excluded.patch_id, kind = excluded.kind, computed_at = excluded.computed_at`,
  );
  const computedAt = at.toISOString();
  const entries = [...results].flatMap(([sha, result]) =>
    result.kind === "missing" ? [] : [{ sha, result }],
  );
  const writeRows = (rows: typeof entries): number =>
    rows.reduce((total, { sha, result }) => {
      const patchId = result.kind === "patch" ? result.patchId : null;
      return (
        total +
        Number(statement.run(sha, scheme, patchId, result.kind, computedAt, repositoryId).changes)
      );
    }, 0);
  if (database.isTransaction) {
    return inTransaction(database, () => writeRows(entries));
  }
  let written = 0;
  for (let start = 0; start < entries.length; start += PATCH_ID_WRITE_CHUNK_SIZE) {
    const chunk = entries.slice(start, start + PATCH_ID_WRITE_CHUNK_SIZE);
    written += inTransaction(database, () => writeRows(chunk));
  }
  return written;
};

/**
 * Every commit with this patch-id under this scheme, by SHA, across the whole repo. A hit isn't
 * presence: the caller works out the environment's reachable commits first and keeps only the hits
 * inside that set, or a copy on some other branch would read as present.
 */
export const listShasByPatchId = (
  database: DatabaseSync,
  repositoryId: string,
  scheme: string,
  patchId: string,
): string[] =>
  database
    .prepare(
      `SELECT sha FROM commit_patch_ids
        WHERE repository_id = ? AND scheme = ? AND patch_id = ? AND kind = 'patch' ORDER BY sha`,
    )
    .all(repositoryId, scheme, patchId)
    .flatMap((row) => {
      const sha = objectIdSchema.safeParse(row.sha);
      return sha.success ? [sha.data] : [];
    });

/**
 * Drops what other git versions computed. Pruned with a run's final writes, in their transaction;
 * reads never see other schemes anyway, since every lookup filters on its own. How many were deleted.
 */
export const deleteCommitPatchIdsOfOtherSchemes = (
  database: DatabaseSync,
  repositoryId: string,
  keptScheme: string,
): number =>
  Number(
    database
      .prepare("DELETE FROM commit_patch_ids WHERE repository_id = ? AND scheme <> ?")
      .run(repositoryId, keptScheme).changes,
  );

/** How many were deleted. Sync code goes through `wipeRepositoryChangeIdentity`, not this. */
export const deleteCommitPatchIds = (database: DatabaseSync, repositoryId: string): number =>
  Number(
    database.prepare("DELETE FROM commit_patch_ids WHERE repository_id = ?").run(repositoryId)
      .changes,
  );
