import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import type {
  PullRequest,
  PullRequestFilter,
  PullRequestLink,
  PullRequestMergeableState,
} from "@jarvis/core/tracker";

import { optionalField } from "./mirrors.js";
import { inTransaction } from "./transaction.js";

/** In UTF-16 code units, what `String.length` counts. */
export const PULL_REQUEST_BODY_MAX_CHARACTERS = 20_000;

// GitHub's times are stored as written; an offset is unusual but must not make the PR vanish.
const timestampSchema = z.iso.datetime({ offset: true });

const requiredFieldsSchema = z.object({
  repository_id: z.string().min(1),
  number: z.number().int().positive(),
  title: z.string(),
  head_ref: z.string().min(1),
  head_sha: z.string().min(1),
  base_ref: z.string().min(1),
  state: z.enum(["open", "closed", "merged"]),
  url: z.string().min(1),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});

const mergeableStateSchema = z.enum([
  "behind",
  "blocked",
  "clean",
  "dirty",
  "draft",
  "has_hooks",
  "unknown",
  "unstable",
]);
const checksStateSchema = z.enum(["failing", "pending", "passing", "none"]);
const reviewStateSchema = z.enum(["changes-requested", "approved", "pending"]);
const mergeMethodGuessSchema = z.enum(["merge", "squash-or-rebase"]);
const labelsSchema = z.array(z.string());
const linksSchema: z.ZodType<PullRequestLink[]> = z.array(
  z.object({
    owner: z.string().min(1),
    repo: z.string().min(1),
    number: z.number().int().positive(),
  }),
);

const selectColumns = `repository_id, number, title, body, author_login, head_ref, head_sha,
  head_repository_full_name, base_ref, state, draft, mergeable_state, checks_state, review_state,
  merge_commit_sha, merge_method_guess, url, labels, links, created_at, updated_at, merged_at,
  closed_at`;

// Every column an upsert replaces; order matches the values in `upsertPullRequest`.
const updatableColumns = [
  "title",
  "body",
  "author_login",
  "head_ref",
  "head_sha",
  "head_repository_full_name",
  "base_ref",
  "state",
  "draft",
  "mergeable_state",
  "checks_state",
  "review_state",
  "merge_commit_sha",
  "merge_method_guess",
  "url",
  "labels",
  "links",
  "created_at",
  "updated_at",
  "merged_at",
  "closed_at",
];

const upsertStatement = `INSERT INTO pull_requests (repository_id, number, ${updatableColumns.join(", ")})
  SELECT id, ?, ${updatableColumns.map(() => "?").join(", ")} FROM repositories WHERE id = ?
  ON CONFLICT (repository_id, number) DO UPDATE SET
    ${updatableColumns.map((column) => `${column} = excluded.${column}`).join(", ")},
    missing_since = NULL`;

const parseJsonList = <Item>(schema: z.ZodType<Item[]>, stored: unknown): Item[] => {
  let value: unknown;
  try {
    value = JSON.parse(String(stored));
  } catch {
    return [];
  }
  return optionalField(schema, value) ?? [];
};

/** GitHub's value if we know it, else `unknown`; GitHub may add states this version hasn't heard of. */
export const toPullRequestMergeableState = (value: unknown): PullRequestMergeableState =>
  optionalField(mergeableStateSchema, value) ?? "unknown";

// A hand-edited or older database must not crash every read: a bad optional field reads as absent.
const toPullRequest = (row: Record<string, unknown>): PullRequest | undefined => {
  const required = requiredFieldsSchema.safeParse(row);
  // Without these there's no PR to show; it stays hidden until GitHub next updates that PR or it's refetched.
  if (!required.success) {
    return undefined;
  }
  return {
    repositoryId: required.data.repository_id,
    number: required.data.number,
    title: required.data.title,
    body: optionalField(z.string(), row.body) ?? null,
    authorLogin: optionalField(z.string().min(1), row.author_login) ?? null,
    headRef: required.data.head_ref,
    headSha: required.data.head_sha,
    headRepositoryFullName: optionalField(z.string().min(1), row.head_repository_full_name) ?? null,
    baseRef: required.data.base_ref,
    state: required.data.state,
    draft: row.draft === 1,
    mergeableState: toPullRequestMergeableState(row.mergeable_state),
    checksState: optionalField(checksStateSchema, row.checks_state) ?? "none",
    reviewState: optionalField(reviewStateSchema, row.review_state) ?? "pending",
    mergeCommitSha: optionalField(z.string().min(1), row.merge_commit_sha) ?? null,
    mergeMethodGuess: optionalField(mergeMethodGuessSchema, row.merge_method_guess) ?? null,
    url: required.data.url,
    labels: parseJsonList(labelsSchema, row.labels),
    links: parseJsonList(linksSchema, row.links),
    createdAt: required.data.created_at,
    updatedAt: required.data.updated_at,
    mergedAt: optionalField(timestampSchema, row.merged_at) ?? null,
    closedAt: optionalField(timestampSchema, row.closed_at) ?? null,
  };
};

// Cutting right after a high surrogate would leave half a character, which UTF-8 can't store.
const capBody = (body: string): string => {
  if (body.length <= PULL_REQUEST_BODY_MAX_CHARACTERS) {
    return body;
  }
  const lastUnit = body.charCodeAt(PULL_REQUEST_BODY_MAX_CHARACTERS - 1);
  const splitsPair = lastUnit >= 0xd800 && lastUnit <= 0xdbff;
  return body.slice(0, PULL_REQUEST_BODY_MAX_CHARACTERS - (splitsPair ? 1 : 0));
};

export const getPullRequest = (
  database: DatabaseSync,
  repositoryId: string,
  number: number,
): PullRequest | undefined => {
  const row = database
    .prepare(`SELECT ${selectColumns} FROM pull_requests WHERE repository_id = ? AND number = ?`)
    .get(repositoryId, number);
  return row === undefined ? undefined : toPullRequest(row);
};

// A row these fields can't read back from would vanish on read, so it must not be written.
const assertWritable = (pullRequest: PullRequest): void => {
  const parsed = requiredFieldsSchema.safeParse({
    repository_id: pullRequest.repositoryId,
    number: pullRequest.number,
    title: pullRequest.title,
    head_ref: pullRequest.headRef,
    head_sha: pullRequest.headSha,
    base_ref: pullRequest.baseRef,
    state: pullRequest.state,
    url: pullRequest.url,
    created_at: pullRequest.createdAt,
    updated_at: pullRequest.updatedAt,
  });
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new Error(`Refusing to store a pull request with invalid fields: ${fields}`);
  }
};

/**
 * Inserts or replaces the whole PR, capping its body. An older `updatedAt` than the stored one
 * (by instant) changes nothing and returns the stored PR; an equal one overwrites, since checks and
 * mergeability change without it moving. A write clears the missing mark. Undefined if the repo
 * doesn't exist. Throws on invalid required fields.
 */
export const upsertPullRequest = (
  database: DatabaseSync,
  pullRequest: PullRequest,
): PullRequest | undefined =>
  inTransaction(database, () => {
    assertWritable(pullRequest);
    // A row that doesn't read back (unparseable time included) has nothing worth keeping.
    const stored = getPullRequest(database, pullRequest.repositoryId, pullRequest.number);
    if (stored !== undefined && Date.parse(pullRequest.updatedAt) < Date.parse(stored.updatedAt)) {
      return stored;
    }
    const result = database
      .prepare(upsertStatement)
      .run(
        pullRequest.number,
        pullRequest.title,
        pullRequest.body === null ? null : capBody(pullRequest.body),
        pullRequest.authorLogin,
        pullRequest.headRef,
        pullRequest.headSha,
        pullRequest.headRepositoryFullName,
        pullRequest.baseRef,
        pullRequest.state,
        pullRequest.draft ? 1 : 0,
        pullRequest.mergeableState,
        pullRequest.checksState,
        pullRequest.reviewState,
        pullRequest.mergeCommitSha,
        pullRequest.mergeMethodGuess,
        pullRequest.url,
        JSON.stringify(pullRequest.labels),
        JSON.stringify(pullRequest.links),
        pullRequest.createdAt,
        pullRequest.updatedAt,
        pullRequest.mergedAt,
        pullRequest.closedAt,
        pullRequest.repositoryId,
      );
    return result.changes === 0
      ? undefined
      : getPullRequest(database, pullRequest.repositoryId, pullRequest.number);
  });

/** Most recently updated first; among equal times, the higher number first. */
export const listPullRequests = (
  database: DatabaseSync,
  repositoryId: string,
  filter: PullRequestFilter = {},
): PullRequest[] => {
  const order = "ORDER BY updated_at DESC, number DESC";
  const rows =
    filter.state === undefined
      ? database
          .prepare(`SELECT ${selectColumns} FROM pull_requests WHERE repository_id = ? ${order}`)
          .all(repositoryId)
      : database
          .prepare(
            `SELECT ${selectColumns} FROM pull_requests WHERE repository_id = ? AND state = ? ${order}`,
          )
          .all(repositoryId, filter.state);
  return rows.flatMap((row) => toPullRequest(row) ?? []);
};

/** Ascending. Reads only the columns it needs, so a row too damaged to list still gets refreshed. */
export const listOpenPullRequestNumbers = (
  database: DatabaseSync,
  repositoryId: string,
): number[] =>
  database
    .prepare(
      `SELECT number FROM pull_requests WHERE repository_id = ? AND state = 'open' ORDER BY number`,
    )
    .all(repositoryId)
    .map((row) => Number(row.number));

/** When GitHub first answered 404 for this stored PR. A bad value reads as no mark. */
export const getPullRequestMissingSince = (
  database: DatabaseSync,
  repositoryId: string,
  number: number,
): string | undefined =>
  optionalField(
    timestampSchema,
    database
      .prepare("SELECT missing_since FROM pull_requests WHERE repository_id = ? AND number = ?")
      .get(repositoryId, number)?.missing_since,
  );

/** The PR stays stored and listed. False if there was no such PR. Works on a damaged row too. */
export const markPullRequestMissing = (
  database: DatabaseSync,
  repositoryId: string,
  number: number,
  at: Date,
): boolean =>
  database
    .prepare("UPDATE pull_requests SET missing_since = ? WHERE repository_id = ? AND number = ?")
    .run(at.toISOString(), repositoryId, number).changes !== 0;

/** False if there was no such PR. */
export const clearPullRequestMissing = (
  database: DatabaseSync,
  repositoryId: string,
  number: number,
): boolean =>
  database
    .prepare("UPDATE pull_requests SET missing_since = NULL WHERE repository_id = ? AND number = ?")
    .run(repositoryId, number).changes !== 0;

/** False if there was no such PR. Works on a damaged row too. */
export const deletePullRequest = (
  database: DatabaseSync,
  repositoryId: string,
  number: number,
): boolean =>
  database
    .prepare("DELETE FROM pull_requests WHERE repository_id = ? AND number = ?")
    .run(repositoryId, number).changes !== 0;

/** How many were deleted. Sync code goes through `wipeRepositoryPullRequestData`, not this. */
export const deletePullRequests = (database: DatabaseSync, repositoryId: string): number =>
  Number(
    database.prepare("DELETE FROM pull_requests WHERE repository_id = ?").run(repositoryId).changes,
  );
