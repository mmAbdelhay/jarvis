import type { DatabaseSync } from "node:sqlite";

import type {
  ActionKind,
  ApprovalMode,
  ApprovalOverrides,
  ApprovalOverridesUpdate,
} from "@jarvis/core/tracker";

import { inTransaction } from "./transaction.js";

const isMode = (value: unknown): value is ApprovalMode => value === "self" || value === "user";

/** Overrides of `agentWriteApproval`; an override for a kind this version doesn't know is skipped. */
export const readApprovalOverrides = (
  database: DatabaseSync,
  knownKinds: readonly string[],
): ApprovalOverrides => {
  const byRepository: Record<string, ApprovalMode> = {};
  for (const row of database
    .prepare("SELECT repository_id, mode FROM repository_approval_modes ORDER BY repository_id")
    .all()) {
    if (isMode(row.mode)) {
      byRepository[String(row.repository_id)] = row.mode;
    }
  }
  const byKind: Partial<Record<ActionKind, ApprovalMode>> = {};
  for (const row of database
    .prepare("SELECT kind, mode FROM action_kind_approval_modes ORDER BY kind")
    .all()) {
    const kind = String(row.kind);
    if (isMode(row.mode) && knownKinds.includes(kind)) {
      byKind[kind as ActionKind] = row.mode;
    }
  }
  return { byRepository, byKind };
};

/** Sets or, with null, clears each listed override. Repo ids must exist (a foreign key). */
export const writeApprovalOverrides = (
  database: DatabaseSync,
  update: ApprovalOverridesUpdate,
): void => {
  inTransaction(database, () => {
    for (const [repositoryId, mode] of Object.entries(update.byRepository ?? {})) {
      if (mode === null) {
        database
          .prepare("DELETE FROM repository_approval_modes WHERE repository_id = ?")
          .run(repositoryId);
      } else {
        database
          .prepare(
            `INSERT INTO repository_approval_modes (repository_id, mode) VALUES (?, ?)
              ON CONFLICT (repository_id) DO UPDATE SET mode = excluded.mode`,
          )
          .run(repositoryId, mode);
      }
    }
    for (const [kind, mode] of Object.entries(update.byKind ?? {})) {
      if (mode === null) {
        database.prepare("DELETE FROM action_kind_approval_modes WHERE kind = ?").run(kind);
      } else if (mode !== undefined) {
        database
          .prepare(
            `INSERT INTO action_kind_approval_modes (kind, mode) VALUES (?, ?)
              ON CONFLICT (kind) DO UPDATE SET mode = excluded.mode`,
          )
          .run(kind, mode);
      }
    }
  });
};
