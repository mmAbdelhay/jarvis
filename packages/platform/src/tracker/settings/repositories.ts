import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type {
  FeatureLinksWiped,
  RepoEnvironmentBranch,
  Repository,
  RepositoryInput,
  RepositoryUpdate,
  RepositoryUpdateResult,
} from "@jarvis/core/tracker";

import { wipeRepositoryFeatureLinks } from "./feature-members.js";
import {
  clearErrorForOldRepositoryName,
  clearRateLimitReset,
  wipeRepositoryPullRequestData,
} from "./repository-sync.js";
import { wipeRepositoryChangeIdentity } from "./tracked-branches.js";
import { inTransaction } from "./transaction.js";
import { defaultWorkspaceId } from "./workspaces.js";

interface RepositoryRow {
  id: string;
  workspace_id: string;
  owner: string;
  name: string;
  label: string;
  account_profile_id: string;
  remote_url: string | null;
  enabled: number;
  position: number | null;
}

interface RepositoryEnvironmentRow {
  repository_id: string;
  environment: string;
  branch: string;
}

const SELECT_REPOSITORY = `SELECT id, workspace_id, owner, name, label, account_profile_id, remote_url, enabled, position
  FROM repositories`;

// Mappings follow the workspace's promotion order, so every reader sees dev, uat, master in that order.
const SELECT_MAPPING = `SELECT mapping.repository_id, mapping.environment, mapping.branch
  FROM repository_environments AS mapping
  JOIN environments ON environments.workspace_id = mapping.workspace_id
    AND environments.name = mapping.environment`;

const toRepository = (row: RepositoryRow, environments: RepoEnvironmentBranch[]): Repository => ({
  id: row.id,
  workspaceId: row.workspace_id,
  owner: row.owner,
  name: row.name,
  label: row.label,
  accountProfileId: row.account_profile_id,
  ...(row.remote_url === null ? {} : { remoteUrl: row.remote_url }),
  environments,
  ...(row.position === null ? {} : { order: row.position }),
  enabled: row.enabled === 1,
});

const toMapping = (row: RepositoryEnvironmentRow): RepoEnvironmentBranch => ({
  environment: row.environment,
  branch: row.branch,
});

/** Repos with a cross-repo order come first, in that order; the rest follow by label. */
export const listRepositories = (database: DatabaseSync): Repository[] => {
  const mappings = new Map<string, RepoEnvironmentBranch[]>();
  const mappingRows = database
    .prepare(`${SELECT_MAPPING} ORDER BY environments.position`)
    .all() as unknown as RepositoryEnvironmentRow[];
  for (const row of mappingRows) {
    const list = mappings.get(row.repository_id) ?? [];
    list.push(toMapping(row));
    mappings.set(row.repository_id, list);
  }
  return database
    .prepare(`${SELECT_REPOSITORY} ORDER BY position IS NULL, position, label`)
    .all()
    .map((row) => {
      const repository = row as unknown as RepositoryRow;
      return toRepository(repository, mappings.get(repository.id) ?? []);
    });
};

const readMapping = (database: DatabaseSync, repositoryId: string): RepoEnvironmentBranch[] =>
  (
    database
      .prepare(`${SELECT_MAPPING} WHERE mapping.repository_id = ? ORDER BY environments.position`)
      .all(repositoryId) as unknown as RepositoryEnvironmentRow[]
  ).map(toMapping);

export const getRepository = (database: DatabaseSync, id: string): Repository | undefined => {
  const row = database.prepare(`${SELECT_REPOSITORY} WHERE id = ?`).get(id);
  return row === undefined
    ? undefined
    : toRepository(row as unknown as RepositoryRow, readMapping(database, id));
};

const toFoundRepository = (database: DatabaseSync, row: unknown): Repository | undefined => {
  if (row === undefined) {
    return undefined;
  }
  const repository = row as RepositoryRow;
  return toRepository(repository, readMapping(database, repository.id));
};

/** Compares with the columns' NOCASE collation, like the UNIQUE constraints: only ASCII letters fold. */
export const findRepositoryByOwnerAndName = (
  database: DatabaseSync,
  owner: string,
  name: string,
): Repository | undefined =>
  toFoundRepository(
    database,
    database.prepare(`${SELECT_REPOSITORY} WHERE owner = ? AND name = ?`).get(owner, name),
  );

/** Compares with the column's NOCASE collation, like the UNIQUE constraint: only ASCII letters fold. */
export const findRepositoryByLabel = (
  database: DatabaseSync,
  label: string,
): Repository | undefined =>
  toFoundRepository(database, database.prepare(`${SELECT_REPOSITORY} WHERE label = ?`).get(label));

/**
 * Finds a repo by `owner/name` or label with the columns' NOCASE collation, like the UNIQUE
 * constraints: only ASCII letters fold. Labels may contain `/`, so an `owner/name` match wins.
 */
export const findRepository = (
  database: DatabaseSync,
  reference: string,
): Repository | undefined => {
  const slash = reference.indexOf("/");
  const byOwnerAndName =
    slash === -1
      ? undefined
      : findRepositoryByOwnerAndName(
          database,
          reference.slice(0, slash),
          reference.slice(slash + 1),
        );
  return byOwnerAndName ?? findRepositoryByLabel(database, reference);
};

const writeMapping = (
  database: DatabaseSync,
  repositoryId: string,
  environments: readonly RepoEnvironmentBranch[],
): void => {
  database.prepare("DELETE FROM repository_environments WHERE repository_id = ?").run(repositoryId);
  // The repo's own workspace: the composite keys refuse an environment of another one.
  const insert = database.prepare(
    `INSERT INTO repository_environments (repository_id, workspace_id, environment, branch)
      VALUES (?, (SELECT workspace_id FROM repositories WHERE id = ?), ?, ?)`,
  );
  for (const mapping of environments) {
    insert.run(repositoryId, repositoryId, mapping.environment, mapping.branch);
  }
};

/** Stored disabled: the account check (002) is what enables a repo. Without a workspace, in the default one. */
export const insertRepository = (database: DatabaseSync, input: RepositoryInput): Repository =>
  inTransaction(database, () => {
    const id = randomUUID();
    const now = new Date().toISOString();
    database
      .prepare(
        `INSERT INTO repositories
          (id, workspace_id, owner, name, label, account_profile_id, remote_url, enabled, position,
            created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspaceId ?? defaultWorkspaceId(database),
        input.owner,
        input.name,
        input.label,
        input.accountProfileId,
        input.remoteUrl ?? null,
        input.order ?? null,
        now,
        now,
      );
    if (input.environments === undefined) {
      // Default mapping: every environment of its workspace to the branch of the same name.
      database
        .prepare(
          `INSERT INTO repository_environments (repository_id, workspace_id, environment, branch)
            SELECT repositories.id, environments.workspace_id, environments.name, environments.name
            FROM repositories
            JOIN environments ON environments.workspace_id = repositories.workspace_id
            WHERE repositories.id = ?`,
        )
        .run(id);
    } else {
      writeMapping(database, id, input.environments);
    }
    // Read back inside the transaction so the result can't include another process's later edit.
    return getRepository(database, id) as Repository;
  });

/**
 * Updates only the given fields; `null` clears `remoteUrl` or `order`. A rename also says which
 * feature links it wiped. Undefined if the repo doesn't exist.
 */
export const updateRepository = (
  database: DatabaseSync,
  id: string,
  update: RepositoryUpdate,
): RepositoryUpdateResult | undefined =>
  inTransaction(database, () => {
    const current = getRepository(database, id);
    if (current === undefined) {
      return undefined;
    }
    const remoteUrl = update.remoteUrl === undefined ? current.remoteUrl : update.remoteUrl;
    const order = update.order === undefined ? current.order : update.order;
    const owner = update.owner ?? current.owner;
    const name = update.name ?? current.name;
    const accountProfileId = update.accountProfileId ?? current.accountProfileId;
    // Case-only edits name the same GitHub repo.
    const renamed =
      owner.toLowerCase() !== current.owner.toLowerCase() ||
      name.toLowerCase() !== current.name.toLowerCase();
    // A different repo or account must pass the account check again.
    const identityChanged = renamed || accountProfileId !== current.accountProfileId;
    let wipedFeatureLinks: FeatureLinksWiped | undefined;
    if (renamed) {
      // The stored PRs, ETags, fork points and patch-ids belong to the old name, and so do the
      // branch names features were grouped by.
      wipeRepositoryPullRequestData(database, id);
      wipeRepositoryChangeIdentity(database, id);
      wipedFeatureLinks = wipeRepositoryFeatureLinks(database, id);
      clearErrorForOldRepositoryName(database, id);
    }
    if (accountProfileId !== current.accountProfileId) {
      clearRateLimitReset(database, id);
    }
    database
      .prepare(
        `UPDATE repositories
          SET owner = ?, name = ?, label = ?, account_profile_id = ?, remote_url = ?, position = ?,
              enabled = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        owner,
        name,
        update.label ?? current.label,
        accountProfileId,
        remoteUrl ?? null,
        order ?? null,
        current.enabled && !identityChanged ? 1 : 0,
        new Date().toISOString(),
        id,
      );
    const repository = getRepository(database, id);
    if (repository === undefined) {
      return undefined;
    }
    return wipedFeatureLinks === undefined ? { repository } : { repository, wipedFeatureLinks };
  });

export const setRepositoryEnabled = (
  database: DatabaseSync,
  id: string,
  enabled: boolean,
): boolean =>
  database
    .prepare("UPDATE repositories SET enabled = ?, updated_at = ? WHERE id = ?")
    .run(enabled ? 1 : 0, new Date().toISOString(), id).changes > 0;

/** Replaces the whole mapping; environments left out are ones the repo doesn't have. Undefined if the repo doesn't exist. */
export const replaceRepositoryEnvironments = (
  database: DatabaseSync,
  id: string,
  environments: readonly RepoEnvironmentBranch[],
): RepoEnvironmentBranch[] | undefined =>
  inTransaction(database, () => {
    const touched = database
      .prepare("UPDATE repositories SET updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
    if (touched.changes === 0) {
      return undefined;
    }
    writeMapping(database, id, environments);
    return readMapping(database, id);
  });

/** Mapping rows go with it (ON DELETE CASCADE). */
export const deleteRepository = (database: DatabaseSync, id: string): boolean =>
  database.prepare("DELETE FROM repositories WHERE id = ?").run(id).changes > 0;
