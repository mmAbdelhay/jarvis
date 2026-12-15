import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import type { TrackedBranch } from "@jarvis/core/tracker";
import { objectIdSchema } from "@jarvis/core/tracker";

import { deleteCommitPatchIds } from "./commit-patch-ids.js";
import { optionalField } from "./mirrors.js";
import { inTransaction } from "./transaction.js";

/** Leaves the stored fork point and source as they are. On a new branch, none is recorded. */
export interface KeepForkPoint {
  action: "keep";
}

/**
 * `set` writes the pair (the same SHA is how a missing source gets filled); `restart` also starts
 * first seen again, since a reused name is new work. A null SHA records none, so a failed
 * re-derive never leaves a stale fork point beside a moved head.
 */
export interface WriteForkPoint {
  action: "set" | "restart";
  sha: string | null;
  /** Refused without a SHA. */
  forkedFrom: string | null;
}

/** The fork-point rule's verdict for one sighting; the rule itself lives outside the store. */
export type ForkPointDecision = KeepForkPoint | WriteForkPoint;

/** One branch as a sync found it. */
export interface TrackedBranchSighting {
  name: string;
  headSha: string;
  /** Written in the same statement as the head, so the two never disagree. */
  forkPoint: ForkPointDecision;
  /**
   * The stored head the decision was made from, as `getForkPointState` read it: null for a branch
   * with no row (or an unreadable head). When given, the write is skipped if the row has moved on
   * since, so a concurrent app and CLI can't overwrite a fresher decision. Omitted: always written.
   */
  expectedHeadSha?: string | null;
}

/** What the fork-point rule needs from a stored row; each field read on its own. */
export interface TrackedBranchForkState {
  /** Null when unreadable. */
  headSha: string | null;
  /** Null when none is recorded, or it's unreadable. */
  forkPointSha: string | null;
  /** Null without a fork point. */
  forkedFrom: string | null;
  deleted: boolean;
}

export interface TrackedBranchWriteResult {
  written: number;
  /** Sightings whose `expectedHeadSha` no longer matched the stored row. */
  skippedStale: number;
}

export interface TrackedBranchListOptions {
  /** Also list branches gone from the remote. */
  includeDeleted?: boolean;
}

const timestampSchema = z.iso.datetime();
const nonEmptySchema = z.string().min(1);

const requiredFieldsSchema = z.object({
  repository_id: nonEmptySchema,
  name: nonEmptySchema,
  head_sha: objectIdSchema,
  last_seen_at: timestampSchema,
  // In the required set because the active list filters on it in SQL: read as active, the row would show in one list only.
  deleted_at: timestampSchema.nullable(),
});

const forkPointSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("keep") }),
  z
    .object({
      action: z.enum(["set", "restart"]),
      sha: objectIdSchema.nullable(),
      forked_from: nonEmptySchema.nullable(),
    })
    .refine((forkPoint) => forkPoint.forked_from === null || forkPoint.sha !== null, {
      path: ["forked_from"],
    }),
]);

const sightingSchema = z.object({
  name: nonEmptySchema,
  head_sha: objectIdSchema,
  fork_point: forkPointSchema,
  expected_head_sha: objectIdSchema.nullable().optional(),
});

// The stored head as `getForkPointState` reads it, so a damaged one compares as null, not as itself.
const readableStoredHead = `CASE WHEN length(tracked_branches.head_sha) IN (40, 64)
    AND tracked_branches.head_sha NOT GLOB '*[^0-9a-f]*' THEN tracked_branches.head_sha END`;

const selectColumns = `repository_id, name, head_sha, fork_point_sha, forked_from, first_seen_at,
  last_seen_at, deleted_at`;

// On `keep`, a damaged '' is written back as NULL: rewriting it would fail the CHECK and the whole batch.
// With a check, an expected head means the row must still exist with it; null means none or unreadable.
const upsertStatement = `INSERT INTO tracked_branches
    (repository_id, name, head_sha, fork_point_sha, forked_from, first_seen_at, last_seen_at)
  SELECT id, :name, :head_sha, :fork_point_sha, :forked_from, :seen_at, :seen_at
    FROM repositories WHERE id = :repository_id
      AND (:check_head = 0 OR :expected_head IS NULL OR EXISTS (SELECT 1 FROM tracked_branches
        WHERE repository_id = :repository_id AND name = :name))
  ON CONFLICT (repository_id, name) DO UPDATE SET
    head_sha = excluded.head_sha,
    last_seen_at = excluded.last_seen_at,
    deleted_at = NULL,
    first_seen_at = CASE WHEN :action = 'restart'
      THEN excluded.first_seen_at ELSE tracked_branches.first_seen_at END,
    fork_point_sha = CASE WHEN :action = 'keep'
      THEN NULLIF(tracked_branches.fork_point_sha, '') ELSE excluded.fork_point_sha END,
    forked_from = CASE
      WHEN :action <> 'keep' THEN excluded.forked_from
      WHEN NULLIF(tracked_branches.fork_point_sha, '') IS NULL THEN NULL
      ELSE NULLIF(tracked_branches.forked_from, '') END
    WHERE :check_head = 0 OR ${readableStoredHead} IS :expected_head`;

const toForkPointFields = (forkPoint: ForkPointDecision) =>
  forkPoint.action === "keep"
    ? { action: forkPoint.action }
    : { action: forkPoint.action, sha: forkPoint.sha, forked_from: forkPoint.forkedFrom };

// A hand-edited or older database must not crash every read: a bad optional field reads as absent.
const toTrackedBranch = (row: Record<string, unknown>): TrackedBranch | undefined => {
  const required = requiredFieldsSchema.safeParse(row);
  // Hidden until the next sighting writes these fields again; the fork point waits in the row.
  if (!required.success) {
    return undefined;
  }
  const forkPointSha = optionalField(objectIdSchema, row.fork_point_sha) ?? null;
  return {
    repositoryId: required.data.repository_id,
    name: required.data.name,
    headSha: required.data.head_sha,
    forkPointSha,
    forkedFrom:
      forkPointSha === null ? null : (optionalField(nonEmptySchema, row.forked_from) ?? null),
    // Only a restart rewrites first seen, so a bad one mustn't hide the row until then.
    firstSeenAt: optionalField(timestampSchema, row.first_seen_at) ?? required.data.last_seen_at,
    lastSeenAt: required.data.last_seen_at,
    deletedAt: required.data.deleted_at,
  };
};

/** Deleted branches too. */
export const getTrackedBranch = (
  database: DatabaseSync,
  repositoryId: string,
  name: string,
): TrackedBranch | undefined => {
  const row = database
    .prepare(`SELECT ${selectColumns} FROM tracked_branches WHERE repository_id = ? AND name = ?`)
    .get(repositoryId, name);
  return row === undefined ? undefined : toTrackedBranch(row);
};

// Every field on its own: a damaged timestamp mustn't hide the head and force a needless re-derive.
const toForkState = (row: Record<string, unknown>): TrackedBranchForkState => {
  const forkPointSha = optionalField(objectIdSchema, row.fork_point_sha) ?? null;
  return {
    headSha: optionalField(objectIdSchema, row.head_sha) ?? null,
    forkPointSha,
    forkedFrom:
      forkPointSha === null ? null : (optionalField(nonEmptySchema, row.forked_from) ?? null),
    // The same test as the active list's SQL filter, so the two never disagree.
    deleted: row.deleted_at !== null,
  };
};

const forkStateColumns = "name, head_sha, fork_point_sha, forked_from, deleted_at";

/** Whenever the row exists, deleted or not, even when `getTrackedBranch` can't read it. */
export const getForkPointState = (
  database: DatabaseSync,
  repositoryId: string,
  name: string,
): TrackedBranchForkState | undefined => {
  const row = database
    .prepare(
      `SELECT ${forkStateColumns} FROM tracked_branches WHERE repository_id = ? AND name = ?`,
    )
    .get(repositoryId, name);
  return row === undefined ? undefined : toForkState(row);
};

/** `getForkPointState` for every row of a repo in one query, by name. */
export const listForkPointStates = (
  database: DatabaseSync,
  repositoryId: string,
): Map<string, TrackedBranchForkState> =>
  new Map(
    database
      .prepare(`SELECT ${forkStateColumns} FROM tracked_branches WHERE repository_id = ?`)
      .all(repositoryId)
      .flatMap((row) => (typeof row.name === "string" ? [[row.name, toForkState(row)]] : [])),
  );

/** By name. Active branches only, unless asked otherwise. */
export const listTrackedBranches = (
  database: DatabaseSync,
  repositoryId: string,
  options: TrackedBranchListOptions = {},
): TrackedBranch[] => {
  const active = options.includeDeleted === true ? "" : "AND deleted_at IS NULL";
  return database
    .prepare(
      `SELECT ${selectColumns} FROM tracked_branches WHERE repository_id = ? ${active} ORDER BY name`,
    )
    .all(repositoryId)
    .flatMap((row) => toTrackedBranch(row) ?? []);
};

// A row these fields can't read back from would vanish on read, so it must not be written.
const assertWritable = (sightings: readonly TrackedBranchSighting[]): void => {
  const fields = new Set<string>();
  for (const sighting of sightings) {
    const parsed = sightingSchema.safeParse({
      name: sighting.name,
      head_sha: sighting.headSha,
      fork_point: toForkPointFields(sighting.forkPoint),
      expected_head_sha: sighting.expectedHeadSha,
    });
    for (const issue of parsed.error?.issues ?? []) {
      fields.add(issue.path.join("."));
    }
  }
  if (fields.size > 0) {
    throw new Error(
      `Refusing to store a tracked branch with invalid fields: ${[...fields].join(", ")}`,
    );
  }
};

/**
 * Records what a sync saw, all or nothing: the head and last seen move, a returning branch stops
 * being deleted, and each fork point follows its decision in the same statement as the head. The
 * store doesn't judge the decision: the fork-point rule (when to keep, re-derive or restart) belongs
 * to the caller. A batch naming a branch twice applies them in order. A sighting with an
 * `expectedHeadSha` that no longer matches is skipped and counted. Nothing written or skipped for
 * an unknown repo. Throws on invalid fields.
 */
export const writeTrackedBranchSightings = (
  database: DatabaseSync,
  repositoryId: string,
  sightings: readonly TrackedBranchSighting[],
  at: Date,
): TrackedBranchWriteResult => {
  assertWritable(sightings);
  return inTransaction(database, () => {
    const statement = database.prepare(upsertStatement);
    const repositoryExists =
      database.prepare("SELECT 1 FROM repositories WHERE id = ?").get(repositoryId) !== undefined;
    const seenAt = at.toISOString();
    const result: TrackedBranchWriteResult = { written: 0, skippedStale: 0 };
    for (const { name, headSha, forkPoint, expectedHeadSha } of sightings) {
      const newForkPoint = forkPoint.action === "keep" ? undefined : forkPoint;
      const changes = Number(
        statement.run({
          name,
          head_sha: headSha,
          action: forkPoint.action,
          fork_point_sha: newForkPoint?.sha ?? null,
          forked_from: newForkPoint?.forkedFrom ?? null,
          seen_at: seenAt,
          repository_id: repositoryId,
          check_head: expectedHeadSha === undefined ? 0 : 1,
          expected_head: expectedHeadSha ?? null,
        }).changes,
      );
      result.written += changes;
      if (changes === 0 && repositoryExists && expectedHeadSha !== undefined) {
        result.skippedStale += 1;
      }
    }
    return result;
  });
};

/** `writeTrackedBranchSightings`, counting only what was written. */
export const upsertTrackedBranches = (
  database: DatabaseSync,
  repositoryId: string,
  sightings: readonly TrackedBranchSighting[],
  at: Date,
): number => writeTrackedBranchSightings(database, repositoryId, sightings, at).written;

/** A branch to mark gone, only while its stored head is still the one the caller read. */
export interface TrackedBranchDeletion {
  name: string;
  /** As `getForkPointState` read it: null for an unreadable head. */
  expectedHeadSha: string | null;
}

/**
 * Takes names rather than what's left on the remote, so an empty listing can't mark a whole repo
 * gone. Keeps the first time each was found gone. A `TrackedBranchDeletion` is skipped when the
 * row's head has moved since it was read, so a concurrent newer sighting isn't marked gone; a
 * plain name is always marked. How many were newly marked.
 */
export const markTrackedBranchesDeleted = (
  database: DatabaseSync,
  repositoryId: string,
  branches: ReadonlyArray<string | TrackedBranchDeletion>,
  at: Date,
): number =>
  inTransaction(database, () => {
    const statement = database.prepare(
      `UPDATE tracked_branches SET deleted_at = :deleted_at
        WHERE repository_id = :repository_id AND name = :name AND deleted_at IS NULL
          AND (:check_head = 0 OR ${readableStoredHead} IS :expected_head)`,
    );
    const deletedAt = at.toISOString();
    return branches.reduce((total, branch) => {
      const { name, expectedHeadSha }: { name: string; expectedHeadSha?: string | null } =
        typeof branch === "string" ? { name: branch } : branch;
      const changes = statement.run({
        deleted_at: deletedAt,
        repository_id: repositoryId,
        name,
        check_head: expectedHeadSha === undefined ? 0 : 1,
        expected_head: expectedHeadSha ?? null,
      }).changes;
      return total + Number(changes);
    }, 0);
  });

/** How many were deleted. Sync code goes through `wipeRepositoryChangeIdentity`, not this. */
export const deleteTrackedBranches = (database: DatabaseSync, repositoryId: string): number =>
  Number(
    database.prepare("DELETE FROM tracked_branches WHERE repository_id = ?").run(repositoryId)
      .changes,
  );

/**
 * Forgets a repo's branches and patch-ids when it has become a different repo, whose commits the
 * fork points don't belong to. Apart from `wipeRepositoryPullRequestData`, which also runs on a
 * changed sync window and a first sync: the repo is the same then, and fork points must survive.
 */
export const wipeRepositoryChangeIdentity = (
  database: DatabaseSync,
  repositoryId: string,
): void => {
  inTransaction(database, () => {
    deleteTrackedBranches(database, repositoryId);
    deleteCommitPatchIds(database, repositoryId);
  });
};
