import type { DatabaseSync } from "node:sqlite";

import { z } from "zod";

import type {
  AccessCheckPart,
  AccessCheckParts,
  RepositoryAccessCheck,
} from "@jarvis/core/tracker";

import type { AccessCheckResult } from "../accounts/access-check.js";

import { setRepositoryEnabled } from "./repositories.js";
import { inTransaction } from "./transaction.js";

interface AccessCheckRow {
  repository_id: string;
  checked_at: string;
  passed: number;
  api_login: string | null;
  ssh_login: string | null;
  can_push: number | null;
  parts: string;
  message: string;
}

const partSchema = z.object({
  passed: z.boolean(),
  message: z.string(),
  reason: z.string().optional(),
});

const partsSchema = z.object({ api: partSchema, ssh: partSchema, remote: partSchema });

const unreadablePart: AccessCheckPart = {
  passed: false,
  reason: "unreadable",
  message: "Stored result is unreadable; run the check again",
};

// A hand-edited or older database must not crash every read of the repo.
const parseParts = (stored: string): AccessCheckParts => {
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    value = undefined;
  }
  const parsed = partsSchema.safeParse(value);
  if (!parsed.success) {
    return { api: unreadablePart, ssh: unreadablePart, remote: unreadablePart };
  }
  const toPart = (part: z.infer<typeof partSchema>): AccessCheckPart => ({
    passed: part.passed,
    message: part.message,
    ...(part.reason === undefined ? {} : { reason: part.reason }),
  });
  return {
    api: toPart(parsed.data.api),
    ssh: toPart(parsed.data.ssh),
    remote: toPart(parsed.data.remote),
  };
};

const toAccessCheck = (row: AccessCheckRow): RepositoryAccessCheck => ({
  repositoryId: row.repository_id,
  checkedAt: row.checked_at,
  passed: row.passed === 1,
  parts: parseParts(row.parts),
  ...(row.api_login === null ? {} : { apiLogin: row.api_login }),
  ...(row.ssh_login === null ? {} : { sshLogin: row.ssh_login }),
  ...(row.can_push === null ? {} : { canPush: row.can_push === 1 }),
  message: row.message,
});

export const getAccessCheck = (
  database: DatabaseSync,
  repositoryId: string,
): RepositoryAccessCheck | undefined => {
  const row = database
    .prepare(
      `SELECT repository_id, checked_at, passed, api_login, ssh_login, can_push, parts, message
        FROM repository_access_checks WHERE repository_id = ?`,
    )
    .get(repositoryId);
  return row === undefined ? undefined : toAccessCheck(row as unknown as AccessCheckRow);
};

/**
 * Replaces the repo's stored result and sets enabled = passed in the same transaction (owner
 * decision 2). Undefined if the repo doesn't exist.
 */
export const recordAccessCheck = (
  database: DatabaseSync,
  repositoryId: string,
  result: AccessCheckResult,
  checkedAt: Date = new Date(),
): RepositoryAccessCheck | undefined =>
  inTransaction(database, () => {
    if (!setRepositoryEnabled(database, repositoryId, result.passed)) {
      return undefined;
    }
    database
      .prepare(
        `INSERT INTO repository_access_checks
          (repository_id, checked_at, passed, api_login, ssh_login, can_push, parts, message)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (repository_id) DO UPDATE SET
            checked_at = excluded.checked_at, passed = excluded.passed,
            api_login = excluded.api_login, ssh_login = excluded.ssh_login,
            can_push = excluded.can_push, parts = excluded.parts, message = excluded.message`,
      )
      .run(
        repositoryId,
        checkedAt.toISOString(),
        result.passed ? 1 : 0,
        result.apiLogin ?? null,
        result.sshLogin ?? null,
        result.canPush === undefined ? null : result.canPush ? 1 : 0,
        JSON.stringify(result.parts),
        result.message,
      );
    return getAccessCheck(database, repositoryId);
  });
