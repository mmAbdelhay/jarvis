import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

export interface HttpCacheEntry {
  resource: string;
  etag: string;
  /** ISO 8601. */
  updatedAt: string;
}

export interface HttpCacheEntryInput {
  repositoryId: string;
  /** Names the request, e.g. `pulls:all`. An ETag only answers for the request it came from. */
  resource: string;
  etag: string;
  at: Date;
}

const rowSchema = z.object({
  resource: z.string().min(1),
  etag: z.string().min(1),
  updated_at: z.iso.datetime(),
});

/** An unreadable entry reads as missing: the worst outcome is one full request. */
export const getHttpCacheEntry = (
  database: DatabaseSync,
  repositoryId: string,
  resource: string,
): HttpCacheEntry | undefined => {
  const parsed = rowSchema.safeParse(
    database
      .prepare(
        "SELECT resource, etag, updated_at FROM github_http_cache WHERE repository_id = ? AND resource = ?",
      )
      .get(repositoryId, resource),
  );
  return parsed.success
    ? {
        resource: parsed.data.resource,
        etag: parsed.data.etag,
        updatedAt: parsed.data.updated_at,
      }
    : undefined;
};

/** False if the repo doesn't exist. */
export const setHttpCacheEntry = (database: DatabaseSync, input: HttpCacheEntryInput): boolean =>
  database
    .prepare(
      `INSERT INTO github_http_cache (repository_id, resource, etag, updated_at)
        SELECT id, ?, ?, ? FROM repositories WHERE id = ?
        ON CONFLICT (repository_id, resource) DO UPDATE SET
          etag = excluded.etag, updated_at = excluded.updated_at`,
    )
    .run(input.resource, input.etag, input.at.toISOString(), input.repositoryId).changes !== 0;

/** False if there was no entry. */
export const deleteHttpCacheEntry = (
  database: DatabaseSync,
  repositoryId: string,
  resource: string,
): boolean =>
  database
    .prepare("DELETE FROM github_http_cache WHERE repository_id = ? AND resource = ?")
    .run(repositoryId, resource).changes !== 0;

/** How many were deleted. */
export const deleteHttpCacheEntries = (database: DatabaseSync, repositoryId: string): number =>
  Number(
    database.prepare("DELETE FROM github_http_cache WHERE repository_id = ?").run(repositoryId)
      .changes,
  );
