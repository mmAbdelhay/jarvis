import type { DatabaseSync } from "node:sqlite";

import {
  type AccountProfile,
  githubOwnerSchema,
  githubRepositoryNameSchema,
  LABEL_MAX_LENGTH,
  ProjectTrackerExistsError,
  type ProjectTrackerSetUp,
  type ProjectTrackerSetUpInput,
  RepositoryTrackedError,
  SettingsValidationError,
  type Workspace,
} from "@jarvis/core/tracker";

import { listAccountProfiles } from "./account-profiles.js";
import {
  findRepositoryByLabel,
  findRepositoryByOwnerAndName,
  insertRepository,
} from "./repositories.js";
import { inTransaction } from "./transaction.js";
import { findWorkspaceByName, insertWorkspace } from "./workspaces.js";

/** Links a workspace to a Jarvis project, or with null clears the link. False for an unknown id. */
export const setWorkspaceProject = (
  database: DatabaseSync,
  workspaceId: string,
  projectKey: string | null,
): boolean =>
  database
    .prepare("UPDATE workspaces SET project_key = ? WHERE id = ?")
    .run(projectKey, workspaceId).changes > 0;

export const findWorkspaceByProject = (
  database: DatabaseSync,
  projectKey: string,
): Workspace | undefined => {
  const row = database
    .prepare("SELECT id, name, project_key FROM workspaces WHERE project_key = ?")
    .get(projectKey);
  return row === undefined
    ? undefined
    : {
        id: String(row.id),
        name: String(row.name),
        ...(row.project_key === null ? {} : { projectKey: String(row.project_key) }),
      };
};

/** Exactly three segments; anything else (GitLab subgroups, no owner) is undefined. */
export const splitProjectKey = (
  projectKey: string,
): { host: string; owner: string; name: string } | undefined => {
  const parts = projectKey.split("/");
  const [host, owner, name] = parts;
  if (parts.length !== 3 || !host || !owner || !name) {
    return undefined;
  }
  return { host, owner, name };
};

/**
 * `base` trimmed and cut to fit, else `base (2)`, `(3)`… with the base cut (then re-trimmed: a
 * name is CHECKed to equal its trim) so the whole stays within `max`.
 */
export const freeName = (
  base: string,
  taken: (candidate: string) => boolean,
  max: number = LABEL_MAX_LENGTH,
): string => {
  const trimmed = base.trim();
  const plain = trimmed.slice(0, max).trim();
  if (!taken(plain)) {
    return plain;
  }
  for (let n = 2; ; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${trimmed.slice(0, max - suffix.length).trim()}${suffix}`;
    if (!taken(candidate)) {
      return candidate;
    }
  }
};

const GITHUB_HOST = "github.com";

const sameText = (left: string, right: string): boolean =>
  left.toLowerCase() === right.toLowerCase();

const parsePart = (schema: typeof githubOwnerSchema, value: string): string => {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new SettingsValidationError(
      "projectKey",
      result.error.issues[0]?.message ?? "Invalid value",
    );
  }
  return result.data;
};

/**
 * Makes a workspace named after the project, linked to it, holding the project's repo (disabled,
 * with no branches mapped yet). The caller has parsed `input`; run it in a transaction wrapped
 * in the conflict translation, so a lost race on the unique index still reads as a conflict.
 */
export const setUpProjectTracker = (
  database: DatabaseSync,
  input: ProjectTrackerSetUpInput,
  requireProfile: (id: string) => AccountProfile,
): ProjectTrackerSetUp =>
  inTransaction(database, () => {
    const { projectKey, projectName } = input;
    const linked = findWorkspaceByProject(database, projectKey);
    if (linked !== undefined) {
      throw new ProjectTrackerExistsError(projectKey, linked.id, linked.name);
    }
    const parts = splitProjectKey(projectKey);
    if (parts === undefined) {
      throw new SettingsValidationError(
        "projectKey",
        "Only a GitHub origin (host/owner/name) can get a tracker",
      );
    }
    const profiles = listAccountProfiles(database);
    const aliasProfile = profiles.find(({ sshHost }) => sameText(sshHost, parts.host));
    if (!sameText(parts.host, GITHUB_HOST) && aliasProfile === undefined) {
      throw new SettingsValidationError(
        "projectKey",
        `${parts.host} isn't github.com or a profile's SSH host`,
      );
    }
    const owner = parsePart(githubOwnerSchema, parts.owner);
    const name = parsePart(githubRepositoryNameSchema, parts.name);

    let profile: AccountProfile | undefined;
    if (input.profileId !== undefined) {
      profile = requireProfile(input.profileId);
    } else if (!sameText(parts.host, GITHUB_HOST)) {
      profile = aliasProfile;
    } else if (profiles.length === 1) {
      profile = profiles[0];
    }
    if (profile === undefined) {
      throw new SettingsValidationError(
        "profileId",
        profiles.length === 0 ? "Add a profile first" : "Pick a profile",
      );
    }

    const holder = findRepositoryByOwnerAndName(database, owner, name);
    if (holder !== undefined) {
      const holderWorkspace = database
        .prepare("SELECT id, name FROM workspaces WHERE id = ?")
        .get(holder.workspaceId);
      throw new RepositoryTrackedError(
        owner,
        name,
        String(holderWorkspace?.id ?? holder.workspaceId),
        String(holderWorkspace?.name ?? ""),
      );
    }

    const workspaceName = freeName(
      projectName,
      (candidate) => findWorkspaceByName(database, candidate) !== undefined,
    );
    const labelTaken = (candidate: string): boolean =>
      findRepositoryByLabel(database, candidate) !== undefined;
    const full = `${owner}/${name}`;
    // A taken label falls back to owner/name before it takes a suffix.
    let label = freeName(projectName, () => false);
    if (labelTaken(label)) {
      label =
        full.length <= LABEL_MAX_LENGTH && !labelTaken(full)
          ? full
          : freeName(projectName, labelTaken);
    }

    const workspace = insertWorkspace(database, workspaceName);
    setWorkspaceProject(database, workspace.id, projectKey);
    const repository = insertRepository(database, {
      owner,
      name,
      label,
      accountProfileId: profile.id,
      workspaceId: workspace.id,
      environments: [],
    });
    return { workspace: { ...workspace, projectKey }, repository };
  });
