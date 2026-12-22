import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { Workspace, WorkspaceContents } from "@jarvis/core/tracker";

import { inTransaction } from "./transaction.js";

interface WorkspaceRow {
  id: string;
  name: string;
  project_key: string | null;
}

/** A new workspace starts with the same environments as a new store. */
const STARTING_ENVIRONMENTS = ["dev", "uat", "master"] as const;

/**
 * The default workspace is the first in the list: it holds the data from before workspaces, and
 * the store refuses to delete it or move it, so there is always one.
 */
export const DEFAULT_WORKSPACE_SQL = "(SELECT id FROM workspaces ORDER BY position LIMIT 1)";

/** SQL for the workspace stored on a feature; `featureColumn` is the SQL naming the feature id. */
export const featureWorkspaceSql = (featureColumn: string): string =>
  `(SELECT workspace_id FROM features WHERE features.id = ${featureColumn})`;

const toWorkspace = (row: WorkspaceRow): Workspace => ({
  id: row.id,
  name: row.name,
  ...(row.project_key === null ? {} : { projectKey: row.project_key }),
});

export const listWorkspaces = (database: DatabaseSync): Workspace[] =>
  database
    .prepare("SELECT id, name, project_key FROM workspaces ORDER BY position")
    .all()
    .map((row) => toWorkspace(row as unknown as WorkspaceRow));

export const getWorkspace = (database: DatabaseSync, id: string): Workspace | undefined => {
  const row = database.prepare("SELECT id, name, project_key FROM workspaces WHERE id = ?").get(id);
  return row === undefined ? undefined : toWorkspace(row as unknown as WorkspaceRow);
};

/** Compares with the column's NOCASE collation, like the UNIQUE constraint. */
export const findWorkspaceByName = (
  database: DatabaseSync,
  name: string,
): Workspace | undefined => {
  const row = database
    .prepare("SELECT id, name, project_key FROM workspaces WHERE name = ?")
    .get(name);
  return row === undefined ? undefined : toWorkspace(row as unknown as WorkspaceRow);
};

export const defaultWorkspaceId = (database: DatabaseSync): string =>
  String(database.prepare(`SELECT ${DEFAULT_WORKSPACE_SQL} AS id`).get()?.id);

/** Added last, with the starting environments. */
export const insertWorkspace = (database: DatabaseSync, name: string): Workspace =>
  inTransaction(database, () => {
    const id = randomUUID();
    database
      .prepare(
        `INSERT INTO workspaces (id, name, position, created_at)
          VALUES (?, ?, (SELECT ifnull(max(position), 0) + 1 FROM workspaces), ?)`,
      )
      .run(id, name, new Date().toISOString());
    const insertEnvironment = database.prepare(
      "INSERT INTO environments (workspace_id, name, position) VALUES (?, ?, ?)",
    );
    STARTING_ENVIRONMENTS.forEach((environment, i) => {
      insertEnvironment.run(id, environment, i + 1);
    });
    return toWorkspace({ id, name, project_key: null });
  });

export const renameWorkspace = (database: DatabaseSync, id: string, name: string): boolean =>
  database.prepare("UPDATE workspaces SET name = ? WHERE id = ?").run(name, id).changes > 0;

/** Its repos, and its features as the screens show them: merged-away ones aren't counted. */
export const countWorkspaceContents = (database: DatabaseSync, id: string): WorkspaceContents => {
  const count = (sql: string): number => Number(database.prepare(sql).get(id)?.count);
  return {
    repositories: count("SELECT count(*) AS count FROM repositories WHERE workspace_id = ?"),
    features: count(
      "SELECT count(*) AS count FROM features WHERE workspace_id = ? AND merged_into IS NULL",
    ),
  };
};

/**
 * How many plans, actions and conflicts still open name one of the workspace's features: a plan's
 * action in `openStates`, a plan with no action yet that hasn't expired, or an open conflict.
 */
export const countOpenActionsOnWorkspace = (
  database: DatabaseSync,
  id: string,
  now: string,
  openStates: readonly string[],
): number => {
  const features = "SELECT id FROM features WHERE workspace_id = ?";
  const states = openStates.map(() => "?").join(", ");
  const plans = database
    .prepare(
      `SELECT count(*) AS count FROM action_plans
        WHERE json_extract(target, '$.featureId') IN (${features})
          AND CASE WHEN EXISTS (SELECT 1 FROM actions WHERE actions.plan_id = action_plans.id)
            THEN EXISTS (SELECT 1 FROM actions WHERE actions.plan_id = action_plans.id
              AND actions.state IN (${states}))
            ELSE state = 'planned' AND expires_at > ? END`,
    )
    .get(id, ...openStates, now);
  const conflicts = database
    .prepare(
      `SELECT count(*) AS count FROM action_conflicts
        WHERE state = 'open' AND feature_id IN (${features})`,
    )
    .get(id);
  return Number(plans?.count) + Number(conflicts?.count);
};

/**
 * Deletes every feature of a workspace; their members, evidence, holds, targets, suggestions,
 * unlinks and extra repos go by cascade. The action history keeps their ids as plain data.
 */
export const deleteWorkspaceFeatures = (database: DatabaseSync, id: string): number =>
  inTransaction(database, () => {
    // A merged-away feature restricts its survivor's delete, so those links go first.
    database
      .prepare(
        "UPDATE features SET merged_into = NULL WHERE workspace_id = ? AND merged_into IS NOT NULL",
      )
      .run(id);
    return Number(database.prepare("DELETE FROM features WHERE workspace_id = ?").run(id).changes);
  });

/**
 * Its environments go with it. The foreign keys refuse a workspace with repos or features, and a
 * trigger refuses the default workspace.
 */
export const deleteWorkspace = (database: DatabaseSync, id: string): boolean =>
  database.prepare("DELETE FROM workspaces WHERE id = ?").run(id).changes > 0;

/** The workspace stored on a feature (or the survivor it was merged into); undefined if unknown. */
export const featureWorkspaceId = (
  database: DatabaseSync,
  featureId: string,
): string | undefined => {
  const row = database.prepare("SELECT workspace_id FROM features WHERE id = ?").get(featureId);
  return row === undefined ? undefined : String(row.workspace_id);
};

/** The workspace a repo belongs to; undefined for an unknown repo. */
export const repositoryWorkspaceId = (
  database: DatabaseSync,
  repositoryId: string,
): string | undefined => {
  const row = database
    .prepare("SELECT workspace_id FROM repositories WHERE id = ?")
    .get(repositoryId);
  return row === undefined ? undefined : String(row.workspace_id);
};
