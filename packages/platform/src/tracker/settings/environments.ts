import type { DatabaseSync } from "node:sqlite";

import type { Environment } from "@jarvis/core/tracker";

import { inTransaction } from "./transaction.js";
import { defaultWorkspaceId, featureWorkspaceSql } from "./workspaces.js";

interface EnvironmentRow {
  workspace_id: string;
  name: string;
  position: number;
  color: string | null;
}

const toEnvironment = (row: EnvironmentRow): Environment => ({
  workspaceId: row.workspace_id,
  name: row.name,
  order: row.position,
  ...(row.color === null ? {} : { color: row.color }),
});

// Holds and targets are their feature's; copies and suggestions are their repo's, the same one.
const inFeatureWorkspace = (table: string): string =>
  `${featureWorkspaceSql(`${table}.feature_id`)} = :workspace`;
const inRepositoryWorkspace =
  "repository_id IN (SELECT id FROM repositories WHERE workspace_id = :workspace)";

/** One workspace's environments in promotion order; the default workspace's without one. */
export const listEnvironments = (database: DatabaseSync, workspaceId?: string): Environment[] =>
  database
    .prepare(
      `SELECT workspace_id, name, position, color FROM environments
        WHERE workspace_id = ? ORDER BY position`,
    )
    .all(workspaceId ?? defaultWorkspaceId(database))
    .map((row) => toEnvironment(row as unknown as EnvironmentRow));

/**
 * Holds, targets, copies' `for_environment` and suggestions name an environment without a foreign
 * key (a name is unique only within a workspace), so a removal is applied to them here.
 */
const forgetEnvironments = (
  database: DatabaseSync,
  workspace: string,
  names: readonly string[],
): void => {
  const parameters = { workspace, names: JSON.stringify(names) };
  const named = "IN (SELECT value FROM json_each(:names))";
  database
    .prepare(
      `DELETE FROM feature_holds
        WHERE environment ${named} AND ${inFeatureWorkspace("feature_holds")}`,
    )
    .run(parameters);
  // A narrowed target list stays narrowed: losing its last name targets none, never all.
  database
    .prepare(
      `DELETE FROM feature_target_environments
        WHERE environment ${named} AND ${inFeatureWorkspace("feature_target_environments")}`,
    )
    .run(parameters);
  for (const table of ["feature_members", "grouping_suggestions"]) {
    database
      .prepare(
        `UPDATE ${table} SET for_environment = NULL
          WHERE for_environment ${named} AND ${inRepositoryWorkspace}`,
      )
      .run(parameters);
  }
};

/**
 * Replaces one workspace's whole set. The array order is the promotion order (`order` and
 * `workspaceId` are ignored); environments left out are deleted along with every repo mapping,
 * hold and target naming them.
 */
export const replaceEnvironments = (
  database: DatabaseSync,
  environments: readonly Environment[],
  workspaceId?: string,
): Environment[] => {
  const names = environments.map((environment) => environment.name);
  // A repeated name would hit the upsert's ON CONFLICT and silently drop the rest of the set.
  const duplicate = names.find((name, i) => names.indexOf(name) !== i);
  if (duplicate !== undefined) {
    throw new Error(`Environment "${duplicate}" is listed more than once`);
  }
  return inTransaction(database, () => {
    const workspace = workspaceId ?? defaultWorkspaceId(database);
    const removed = listEnvironments(database, workspace)
      .map(({ name }) => name)
      .filter((name) => !names.includes(name));
    // Any new path that removes an environment must call forgetEnvironments in the same transaction.
    forgetEnvironments(database, workspace, removed);
    database
      .prepare(
        `DELETE FROM environments
          WHERE workspace_id = ? AND name IN (SELECT value FROM json_each(?))`,
      )
      .run(workspace, JSON.stringify(removed));
    // Moves kept rows out of the way first, so the UNIQUE position check can't trip on a reorder.
    database
      .prepare("UPDATE environments SET position = -position WHERE workspace_id = ?")
      .run(workspace);
    const upsert = database.prepare(
      `INSERT INTO environments (workspace_id, name, position, color) VALUES (?, ?, ?, ?)
       ON CONFLICT (workspace_id, name) DO UPDATE
         SET position = excluded.position, color = excluded.color`,
    );
    environments.forEach((environment, i) => {
      upsert.run(workspace, environment.name, i + 1, environment.color ?? null);
    });
    return listEnvironments(database, workspace);
  });
};

/**
 * Renames in place within one workspace: repo mappings follow through ON UPDATE CASCADE; holds,
 * targets, `for_environment` and suggestions of that workspace are updated here. Returns false if
 * `from` doesn't exist there.
 */
export const renameEnvironment = (
  database: DatabaseSync,
  from: string,
  to: string,
  workspaceId?: string,
): boolean =>
  inTransaction(database, () => {
    const workspace = workspaceId ?? defaultWorkspaceId(database);
    // Any new path that renames an environment must update these same four tables with it.
    const renamed =
      database
        .prepare("UPDATE environments SET name = ? WHERE workspace_id = ? AND name = ?")
        .run(to, workspace, from).changes > 0;
    if (!renamed) {
      return false;
    }
    const parameters = { workspace, from, to };
    for (const table of ["feature_holds", "feature_target_environments"]) {
      database
        .prepare(
          `UPDATE ${table} SET environment = :to
            WHERE environment = :from AND ${inFeatureWorkspace(table)}`,
        )
        .run(parameters);
    }
    for (const table of ["feature_members", "grouping_suggestions"]) {
      database
        .prepare(
          `UPDATE ${table} SET for_environment = :to
            WHERE for_environment = :from AND ${inRepositoryWorkspace}`,
        )
        .run(parameters);
    }
    return true;
  });
