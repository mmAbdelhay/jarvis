import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { z } from "zod";

import type {
  AccessCheckPart,
  AccountProfile,
  AccountProfileInput,
  AccountProfileUpdate,
  ActionState,
  AppSettings,
  BranchTrackingResult,
  ConflictMessages,
  Environment,
  GhAccount,
  MirrorSyncResult,
  PullRequest,
  PullRequestFilter,
  RepoEnvironmentBranch,
  Repository,
  RepositoryAccessCheck,
  RepositoryBranch,
  RepositoryInput,
  RepositoryMirrorStatus,
  RepositorySyncOverview,
  RepositorySyncResult,
  RepositorySyncRun,
  RepositorySyncStatus,
  RepositoryUpdate,
  RepositoryUpdateResult,
  SyncRunOptions,
  Workspace,
  WorkspaceContents,
  WorkspaceReadScope,
  WorkspaceScope,
} from "@jarvis/core/tracker";

import {
  accountProfileInputSchema,
  accountProfileUpdateSchema,
  appSettingsUpdateSchema,
  ConflictError,
  entityIdSchema,
  environmentListSchema,
  environmentNameSchema,
  GhError,
  labelSchema,
  NotFoundError,
  profileTokenSchema,
  pullRequestFilterSchema,
  quoteForMessage,
  repositoryEnvironmentListSchema,
  repositoryInputSchema,
  repositoryReferenceSchema,
  repositoryUpdateSchema,
  ServiceClosedError,
  SettingsValidationError,
  StoreNotFoundError,
  TokenUnavailableError,
  toConflictError,
  workspaceNameSchema,
  workspaceReadScopeSchema,
  workspaceReferenceSchema,
  workspaceScopeSchema,
} from "@jarvis/core/tracker";

import { repositoryRemoteUrl, runAccessCheck } from "./accounts/access-check.js";
import type { AccessCheckResult, RemoteOutcome } from "./accounts/access-check.js";
import { createFileSecretStore } from "./accounts/file-secret-store.js";
import { listGhAccounts as readGhAccounts } from "./accounts/gh.js";
import { profileTokenKey } from "./accounts/secret-store.js";
import type { SecretStore } from "./accounts/secret-store.js";
import { resolveProfileToken } from "./accounts/token.js";
import { gitSupportsReftable } from "./git/installation.js";
import { GitError } from "./git/run.js";
import { createGitHubClient } from "./github/client.js";
import type { GitHubClient } from "./github/client.js";
import {
  activeRateLimitReset,
  cancelledSyncResult,
  emptySyncCounts,
  PULL_REQUEST_HEAD_FETCH_TIMEOUT_MILLISECONDS,
  syncRepositoryPullRequests,
} from "./github/sync.js";
import { MirrorError } from "./mirror/mirror-errors.js";
import {
  assertMirrorRemote,
  createMirror,
  mirrorRefFormat,
  deleteMirror,
  FETCH_TIMEOUT_MILLISECONDS,
  fetchMirror,
  fetchMirrorPullRequestHead,
  getMirrorRemote,
  INITIAL_FETCH_TIMEOUT_MILLISECONDS,
  isMirrorHealthy,
  listMirrorBranches,
  MirrorRemoteMismatchError,
  mirrorPath,
  updateMirrorCommitter,
  withHookCheckScope,
} from "./mirror/mirror-git.js";
import { CommandError, runCommand } from "./process/run-command.js";
import type { CommandRunner } from "./process/run-command.js";
import { getAccessCheck, recordAccessCheck } from "./settings/access-checks.js";
import * as accountProfiles from "./settings/account-profiles.js";
import { readAppSettings, writeAppSettings } from "./settings/app-settings.js";
import * as environments from "./settings/environments.js";
import {
  deleteMirrorState,
  getMirrorState,
  recordMirrorCreated,
  recordMirrorFetchFailure,
  recordMirrorFetchSuccess,
} from "./settings/mirrors.js";
import { listPullRequests as readStoredPullRequests } from "./settings/pull-requests.js";
import * as repositories from "./settings/repositories.js";
import { clearRateLimitReset, getRepositorySyncStatus } from "./settings/repository-sync.js";
import { inTransaction } from "./settings/transaction.js";
import * as workspaces from "./settings/workspaces.js";
import { openDatabase, TRACKER_DATABASE_FILE } from "./store/database.js";
import { trackerDataDirectory } from "./store/data-directory.js";
import { runMigrations } from "./store/migration-runner.js";
import { trackerMigrations } from "./store/migrations/index.js";

export interface TrackerServiceOptions {
  /**
   * The host OS, from the entry point. Passed to every git, `gh` and `ssh` run and to the secret
   * store, which stop a timed-out process and tighten file modes by it.
   */
  platform: NodeJS.Platform;
  /** Defaults to `~/.config/jarvis/tracker` (`trackerDataDirectory(homedir())`). */
  dataDirectory?: string;
  /** `false` rejects with StoreNotFoundError instead of creating a missing store. Default `true`. */
  createIfMissing?: boolean;
  /** Holds pasted tokens. Defaults to `<dataDirectory>/secrets.json` (0600). */
  secretStore?: SecretStore;
  /** Runs `gh` and `ssh`. Defaults to the real `runCommand`. */
  commandRunner?: CommandRunner;
  /** For GitHub API calls. Defaults to the global `fetch`. */
  fetch?: typeof globalThis.fetch;
  /** GitHub API base URL. Defaults to https://api.github.com. */
  githubBaseUrl?: string;
  /** Environment `gh`, `ssh` and git start from. Defaults to process.env. */
  baseEnvironment?: NodeJS.ProcessEnv;
  // P2: PT's `keepStatusSnapshot` (status snapshot, PT tracker-service.ts:347-351) comes with status.
  // P4: PT's `recoverInterruptedActions` and `testing.actionExecutors` (l.341-346, 360-361) come with actions.
  /** For tests only; never set these in the app. */
  testing?: {
    /** Replaces the account check's real `git ls-remote`. */
    listRemote?: (remoteUrl: string) => Promise<RemoteOutcome>;
    /** Replaces a repo's effective remote for mirror syncs, so tests can clone local bare repos. */
    mirrorRemoteUrl?: (repository: Repository) => string;
    /** The clock GitHub syncs and rate-limit waits read. */
    now?: () => Date;
  };
}

export interface SyncAllOptions extends SyncRunOptions {
  /**
   * Only this workspace's repos (an id or name).
   * P2: PT's grouping and status after the syncs, which still cover every workspace, come with those steps.
   */
  workspace?: string | undefined;
}

interface ServiceDependencies {
  platform: NodeJS.Platform;
  secretStore: SecretStore;
  commandRunner: CommandRunner;
  fetch: typeof globalThis.fetch | undefined;
  githubBaseUrl: string | undefined;
  baseEnvironment: NodeJS.ProcessEnv;
  listRemote: ((remoteUrl: string) => Promise<RemoteOutcome>) | undefined;
  mirrorRemoteUrl: ((repository: Repository) => string) | undefined;
  now: () => Date;
  /** `<dataDirectory>/mirrors`: every mirror lives directly inside it. */
  mirrorsRoot: string;
}

/** What a mirror sync works from, read from the store before any git runs. */
interface MirrorSyncPlan {
  repository: Repository;
  profile: AccountProfile;
  remoteUrl: string;
  path: string;
  state: RepositoryMirrorStatus | undefined;
}

/** What a read from a repo's mirror needs, taken from the store before any git runs. */
interface MirrorReadPlan {
  repository: Repository;
  remoteUrl: string;
  path: string;
  state: RepositoryMirrorStatus | undefined;
}

const MIRRORS_DIRECTORY = "mirrors";

/** The pasted-token file inside the data directory (D4). */
const SECRETS_FILE = "secrets.json";

// P4: PT imports this from actions/state-machine.ts (every state an action can still leave). Until
// actions are ported, the same four states, so a workspace delete already refuses open actions.
const OPEN_ACTION_STATES: readonly ActionState[] = [
  "awaiting-approval",
  "approved",
  "running",
  "conflict",
];

// P2: PT records branches after the mirror fetch (#trackBranches, tracker-service.ts:3789-3858). Until
// change identity is ported, a fetched mirror's branches are not tracked.
const TRACKING_NOT_PORTED = "Branches were not tracked: branch tracking is not available yet.";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** What an account check depended on; a change to any of these while it ran makes its result stale. */
interface CheckSnapshot {
  repository: Repository;
  profile: AccountProfile;
  tokenVersion: number;
  disableVersion: number;
}

/** The store is synchronous; this keeps the API async and turns every throw into a rejection. */
const run = <Result>(work: () => Result): Promise<Result> =>
  new Promise((resolve) => {
    resolve(work());
  });

/** Parses `value` or throws a SettingsValidationError for the first issue; `root` prefixes the field path. */
const parseInput = <Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  root = "",
): z.output<Schema> => {
  const result = schema.safeParse(value);
  if (result.success) {
    return result.data;
  }
  const [issue] = result.error.issues;
  const path = (issue?.path ?? []).map(String);
  // An unknown key is reported on its parent; name the key itself so typos point at the right field.
  if (issue?.code === "unrecognized_keys" && issue.keys[0] !== undefined) {
    path.push(issue.keys[0]);
  }
  const field = [root, ...path].filter((part) => part !== "").join(".");
  throw new SettingsValidationError(field, issue?.message ?? "Invalid value");
};

/** Runs store work and turns SQLite constraint failures into ConflictErrors. */
const withConflicts = <Result>(messages: ConflictMessages, work: () => Result): Result => {
  try {
    return work();
  } catch (error) {
    throw toConflictError(error, messages);
  }
};

const profileLabelTaken = (label: string): string =>
  `An account profile labelled "${label}" already exists.`;

const repositoryTaken = "A repository with this owner/name or label already exists.";

const workspaceNameTaken = (name: string): string => `A workspace named "${name}" already exists.`;

/** "1 repository", "3 repositories"; undefined for none. */
const countOf = (count: number, one: string, many: string): string | undefined =>
  count === 0 ? undefined : `${count} ${count === 1 ? one : many}`;

const sameText = (left: string, right: string): boolean =>
  left.toLowerCase() === right.toLowerCase();

/** Keeps the first spelling of each value, comparing case-insensitively. */
const uniqueIgnoringCase = (values: readonly string[]): string[] =>
  values.filter((value, i) => values.findIndex((earlier) => sameText(earlier, value)) === i);

const noreplyAddress = (userId: number, login: string): string =>
  `${userId}+${login}@users.noreply.github.com`;

const notRunPart: AccessCheckPart = {
  passed: false,
  reason: "not-run",
  message: "Not checked: the profile has no usable token. Run the check again once it has one.",
};

/** A failed check for a token that couldn't be read; undefined for errors that aren't about the token. */
const tokenFailure = (error: unknown): AccessCheckResult | undefined => {
  let api: AccessCheckPart | undefined;
  if (error instanceof TokenUnavailableError) {
    api = { passed: false, reason: "token-unavailable", message: error.message };
  } else if (error instanceof GhError) {
    api = { passed: false, reason: `gh-${error.kind}`, message: error.message };
  } else if (error instanceof CommandError) {
    // CommandError messages leave the arguments out, so they can't carry the token.
    api = {
      passed: false,
      reason: `gh-${error.kind}`,
      message: `gh could not run: ${error.message}`,
    };
  }
  if (api === undefined) {
    return undefined;
  }
  return {
    passed: false,
    parts: { api, ssh: notRunPart, remote: notRunPart },
    message: `API: ${api.message}`,
  };
};

const sameCheckInputs = (before: CheckSnapshot, after: CheckSnapshot): boolean =>
  before.repository.accountProfileId === after.repository.accountProfileId &&
  before.repository.owner === after.repository.owner &&
  before.repository.name === after.repository.name &&
  before.repository.remoteUrl === after.repository.remoteUrl &&
  before.profile.githubLogin === after.profile.githubLogin &&
  before.profile.sshHost === after.profile.sshHost &&
  before.profile.tokenSource === after.profile.tokenSource &&
  before.tokenVersion === after.tokenVersion &&
  before.disableVersion === after.disableVersion;

const withoutRepositoryName = (status: RepositorySyncStatus): RepositorySyncStatus => {
  const current = { ...status };
  delete current.fullName;
  return current;
};

// A function, so TypeScript doesn't carry a false result across an `await` where it can change.
const isAborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

/**
 * A good GitHub sync over a failed mirror fetch isn't a full success; everything else is GitHub's
 * outcome. Branch tracking reports beside them and never changes the outcome.
 */
const toSyncRun = (
  repositoryId: string,
  mirror: MirrorSyncResult,
  tracking: BranchTrackingResult,
  github: RepositorySyncResult,
): RepositorySyncRun => {
  const mirrorFailed = mirror.outcome === "failed";
  const message =
    github.outcome === "synced"
      ? mirrorFailed
        ? `The mirror fetch failed: ${mirror.message ?? "unknown error"}`
        : undefined
      : github.message;
  return {
    repositoryId,
    outcome: github.outcome === "synced" && mirrorFailed ? "partial" : github.outcome,
    mirror,
    tracking,
    github,
    ...(message === undefined ? {} : { message }),
  };
};

/**
 * The one facade for IPC handlers and MCP tools, so they can't behave differently. P1 surface:
 * settings, profiles and tokens, the account check, repositories, environments, workspaces, mirrors,
 * GitHub sync and stored PRs. P2 adds tracking, features, grouping and status; P4 actions.
 */
export class TrackerService {
  readonly #database: DatabaseSync;
  readonly #dependencies: ServiceDependencies;
  // Bumped on every token change, so a check that read the old token can't record its result.
  readonly #tokenVersions = new Map<string, number>();
  // Bumped by each manual switch-off, so a check in flight can't switch the repo back on.
  readonly #disableVersions = new Map<string, number>();
  // Tail of each repo's queue of mirror syncs; a new sync waits for the one before it.
  readonly #mirrorLocks = new Map<string, Promise<void>>();
  // Repos whose mirror is being deleted and cloned again, so listing its branches would see a half-made mirror.
  readonly #recloningMirrors = new Set<string>();
  // P2: PT's tracking, grouping and status state (tracker-service.ts:876-892) comes with those steps.
  #closed = false;

  private constructor(database: DatabaseSync, dependencies: ServiceDependencies) {
    this.#database = database;
    this.#dependencies = dependencies;
  }

  /** Opens (creating it unless `createIfMissing` is false) and migrates the store; any failure rejects. */
  static open({
    platform,
    dataDirectory: givenDataDirectory,
    createIfMissing = true,
    secretStore: givenSecretStore,
    commandRunner = runCommand,
    fetch,
    githubBaseUrl,
    baseEnvironment = process.env,
    testing,
  }: TrackerServiceOptions): Promise<TrackerService> {
    return run(() => {
      // Resolved in here, not as parameter defaults, so a throwing homedir() rejects.
      const dataDirectory = givenDataDirectory ?? trackerDataDirectory(homedir());
      const secretStore =
        givenSecretStore ?? createFileSecretStore(join(dataDirectory, SECRETS_FILE), { platform });
      const databasePath = join(dataDirectory, TRACKER_DATABASE_FILE);
      if (!createIfMissing && !existsSync(databasePath)) {
        throw new StoreNotFoundError(databasePath);
      }
      const database = openDatabase(dataDirectory);
      try {
        runMigrations(database, trackerMigrations);
      } catch (error) {
        database.close();
        throw error;
      }
      return new TrackerService(database, {
        platform,
        secretStore,
        commandRunner,
        fetch,
        githubBaseUrl,
        baseEnvironment,
        listRemote: testing?.listRemote,
        mirrorRemoteUrl: testing?.mirrorRemoteUrl,
        now: testing?.now ?? (() => new Date()),
        mirrorsRoot: join(dataDirectory, MIRRORS_DIRECTORY),
      });
    });
  }

  /** Idempotent; every method rejects with ServiceClosedError afterwards. */
  close(): void {
    this.#closed = true;
    if (this.#database.isOpen) {
      this.#database.close();
    }
  }

  getSettings(): Promise<AppSettings> {
    return this.#run(() => readAppSettings(this.#database));
  }

  updateSettings(partial: Partial<AppSettings>): Promise<AppSettings> {
    return this.#run(() => {
      const changes = parseInput(appSettingsUpdateSchema, partial);
      return writeAppSettings(this.#database, changes);
    });
  }

  listAccountProfiles(): Promise<AccountProfile[]> {
    return this.#run(() => accountProfiles.listAccountProfiles(this.#database));
  }

  /** Matches the way the label's UNIQUE constraint does: case-insensitive for ASCII letters only. */
  findAccountProfile(label: string): Promise<AccountProfile> {
    return this.#run(() => {
      const wanted = parseInput(labelSchema, label, "label");
      const profile = accountProfiles.findAccountProfileByLabel(this.#database, wanted);
      if (profile === undefined) {
        throw new NotFoundError(
          "account profile",
          wanted,
          `No account profile labelled "${wanted}".`,
        );
      }
      return profile;
    });
  }

  /** Without `myIdentities` (or with an empty list) the login and commit email count as "me". */
  addAccountProfile(input: AccountProfileInput): Promise<AccountProfile> {
    return this.#run(() => {
      const parsed = parseInput(accountProfileInputSchema, input);
      const profile: AccountProfileInput = {
        ...parsed,
        myIdentities:
          parsed.myIdentities.length > 0
            ? parsed.myIdentities
            : uniqueIgnoringCase([parsed.githubLogin, parsed.commitEmail]),
      };
      return inTransaction(this.#database, () => {
        this.#assertProfileLabelFree(profile.label);
        return withConflicts({ exists: profileLabelTaken(profile.label) }, () =>
          accountProfiles.insertAccountProfile(this.#database, profile),
        );
      });
    });
  }

  /**
   * A new login, SSH host or token source disables the profile's repos until a check passes.
   * Switching from keychain to gh also deletes the pasted token, best effort.
   */
  async updateAccountProfile(id: string, changes: AccountProfileUpdate): Promise<AccountProfile> {
    const { previous, updated } = await this.#run(() => {
      const profileId = parseInput(entityIdSchema, id, "id");
      const update = parseInput(accountProfileUpdateSchema, changes);
      return inTransaction(this.#database, () => {
        const current = this.#requireProfile(profileId);
        const label = update.label ?? current.label;
        this.#assertProfileLabelFree(label, profileId);
        const stored =
          withConflicts({ exists: profileLabelTaken(label) }, () =>
            accountProfiles.updateAccountProfile(this.#database, profileId, update),
          ) ?? this.#requireProfile(profileId);
        // Case-only edits name the same account and host, as with a repo's owner/name.
        const identityChanged =
          !sameText(stored.githubLogin, current.githubLogin) ||
          !sameText(stored.sshHost, current.sshHost) ||
          stored.tokenSource !== current.tokenSource;
        if (identityChanged) {
          this.#disableProfileRepositories(profileId);
        }
        if (!sameText(stored.githubLogin, current.githubLogin)) {
          this.#clearProfileRateLimits(profileId);
        }
        return { previous: current, updated: stored };
      });
    });
    if (previous.tokenSource === "keychain" && updated.tokenSource === "gh") {
      // The profile no longer uses the pasted token; the update already happened, so a failure here mustn't report it as failed.
      await this.#dependencies.secretStore
        .delete(profileTokenKey(updated.id))
        .catch(() => undefined);
    }
    return updated;
  }

  /** Also deletes the profile's pasted token, best effort: the profile is gone even if that fails. */
  async removeAccountProfile(id: string): Promise<void> {
    const profileId = await this.#run(() => {
      const profileId = parseInput(entityIdSchema, id, "id");
      inTransaction(this.#database, () => {
        const profile = this.#requireProfile(profileId);
        const users = repositories
          .listRepositories(this.#database)
          .filter((repository) => repository.accountProfileId === profileId);
        if (users.length > 0) {
          const labels = users.map((repository) => repository.label).join(", ");
          throw new ConflictError(
            `Account profile "${profile.label}" is in use by ${labels}; move those repositories to another profile first.`,
          );
        }
        withConflicts(
          { inUse: `Account profile "${profile.label}" is in use by a repository.` },
          () => accountProfiles.deleteAccountProfile(this.#database, profileId),
        );
      });
      return profileId;
    });
    this.#tokenVersions.delete(profileId);
    // Profile ids are never reused, so a leftover secret is unreachable; failing here would report a removal that happened as failed.
    await this.#dependencies.secretStore.delete(profileTokenKey(profileId)).catch(() => undefined);
  }

  // PT's static `listGhAccounts` (no store) was for the CLI, which Jarvis drops (D11).

  /** github.com accounts `gh` is logged in to. Never reads a token. */
  async listGhAccounts(): Promise<GhAccount[]> {
    await this.#run(() => undefined);
    const { commandRunner, baseEnvironment, platform } = this.#dependencies;
    return readGhAccounts(commandRunner, { baseEnvironment, platform });
  }

  /** Stores a pasted token for a keychain profile; gh profiles get theirs from gh. */
  async setProfileToken(id: string, token: string): Promise<void> {
    const { profileId, value } = await this.#run(() => {
      const profileId = parseInput(entityIdSchema, id, "id");
      const value = parseInput(profileTokenSchema, token, "token");
      const profile = this.#requireProfile(profileId);
      if (profile.tokenSource !== "keychain") {
        throw new SettingsValidationError(
          "tokenSource",
          `Profile "${profile.label}" gets its token from gh (gh auth login); switch it to keychain to paste a token`,
        );
      }
      return { profileId, value };
    });
    const { secretStore } = this.#dependencies;
    const key = profileTokenKey(profileId);
    await secretStore.set(key, value);
    this.#bumpTokenVersion(profileId);
    const exists = await this.#run(() =>
      inTransaction(this.#database, () => {
        if (accountProfiles.getAccountProfile(this.#database, profileId) === undefined) {
          return false;
        }
        // A passed check and a rate limit were for the old token.
        this.#disableProfileRepositories(profileId);
        this.#clearProfileRateLimits(profileId);
        return true;
      }),
    );
    // Removed while the store was writing: don't leave a token behind for a profile that's gone.
    if (!exists) {
      await secretStore.delete(key).catch(() => undefined);
      throw new NotFoundError("account profile", profileId);
    }
  }

  /** Deletes a profile's pasted token. Allowed for any token source, so a leftover can always be cleared. */
  async clearProfileToken(id: string): Promise<void> {
    const profileId = await this.#run(() => {
      const profileId = parseInput(entityIdSchema, id, "id");
      this.#requireProfile(profileId);
      return profileId;
    });
    await this.#dependencies.secretStore.delete(profileTokenKey(profileId));
    this.#bumpTokenVersion(profileId);
    // A gh profile doesn't use the pasted token, so clearing a leftover changes nothing for its repos.
    await this.#run(() => {
      inTransaction(this.#database, () => {
        if (
          accountProfiles.getAccountProfile(this.#database, profileId)?.tokenSource === "keychain"
        ) {
          this.#disableProfileRepositories(profileId);
          this.#clearProfileRateLimits(profileId);
        }
      });
    });
  }

  /** Whether a pasted token is stored for the profile, of any token source. Answers true or false only. */
  async hasProfileToken(id: string): Promise<boolean> {
    const profileId = await this.#run(() => {
      const profileId = parseInput(entityIdSchema, id, "id");
      this.#requireProfile(profileId);
      return profileId;
    });
    let token: string | undefined;
    try {
      token = await this.#dependencies.secretStore.get(profileTokenKey(profileId));
    } catch {
      // The store's own error is dropped: it could quote the secret it failed to decrypt.
      throw new TokenUnavailableError(
        "unreadable",
        profileId,
        "The stored token couldn't be read. Paste it again in the profile settings.",
      );
    }
    return token !== undefined && token !== "";
  }

  /**
   * Runs the account check (docs/05) and stores its result: a pass enables the repo, a fail
   * disables it. Rejects with ConflictError, recording nothing, if what the check depended on
   * changed while it ran.
   */
  async checkRepositoryAccess(id: string): Promise<RepositoryAccessCheck> {
    const before = await this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      const repository = this.#requireRepository(repositoryId);
      return this.#checkSnapshot(repository, this.#requireProfile(repository.accountProfileId));
    });
    const result = await this.#runCheck(before);
    return this.#run(() =>
      inTransaction(this.#database, () => {
        const repository = repositories.getRepository(this.#database, before.repository.id);
        const profile =
          repository === undefined
            ? undefined
            : accountProfiles.getAccountProfile(this.#database, repository.accountProfileId);
        if (before.disableVersion !== this.#disableVersion(before.repository.id)) {
          throw new ConflictError(
            "The repository was switched off while it was being checked; nothing was recorded.",
          );
        }
        const unchanged =
          repository !== undefined &&
          profile !== undefined &&
          sameCheckInputs(before, this.#checkSnapshot(repository, profile));
        const recorded = unchanged
          ? recordAccessCheck(this.#database, before.repository.id, result)
          : undefined;
        if (recorded === undefined) {
          throw new ConflictError(
            `${before.repository.label} or its account profile changed during the check; run it again.`,
          );
        }
        if (result.passed && result.userId !== undefined && result.apiLogin !== undefined) {
          this.#addIdentity(before.profile.id, noreplyAddress(result.userId, result.apiLogin));
        }
        return recorded;
      }),
    );
  }

  /** The repo's last stored account check, if it has had one. */
  getRepositoryAccessCheck(id: string): Promise<RepositoryAccessCheck | undefined> {
    return this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      this.#requireRepository(repositoryId);
      return getAccessCheck(this.#database, repositoryId);
    });
  }

  /**
   * Switches a repo off by hand; its stored check stays. There's no enable: switching it on is
   * `checkRepositoryAccess`, which enables on a pass (spec 010 decision 2).
   */
  disableRepository(id: string): Promise<Repository> {
    return this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      return inTransaction(this.#database, () => {
        const repository = this.#requireRepository(repositoryId);
        // Already off: no write, so a kept status stays current.
        if (!repository.enabled) {
          return repository;
        }
        repositories.setRepositoryEnabled(this.#database, repositoryId, false);
        this.#disableVersions.set(repositoryId, this.#disableVersion(repositoryId) + 1);
        return this.#requireRepository(repositoryId);
      });
    });
  }

  /** Every repo, or with `workspace` (an id or name) only that workspace's. */
  listRepositories(workspace?: string): Promise<Repository[]> {
    return this.#run(() => {
      const list = repositories.listRepositories(this.#database);
      if (workspace === undefined) {
        return list;
      }
      const { id } = this.#requireWorkspaceReference(
        parseInput(workspaceReferenceSchema, workspace, "workspace"),
      );
      return list.filter((repository) => repository.workspaceId === id);
    });
  }

  /**
   * Finds a repo by `owner/name` or label (docs/06), case-insensitive for ASCII letters only, as
   * the UNIQUE constraints compare. Labels may contain `/`; an exact `owner/name` match wins.
   */
  findRepository(reference: string): Promise<Repository> {
    return this.#run(() => {
      const wanted = parseInput(repositoryReferenceSchema, reference, "reference");
      const repository = repositories.findRepository(this.#database, wanted);
      if (repository === undefined) {
        throw new NotFoundError(
          "repository",
          wanted,
          `No repository labelled or named "${wanted}".`,
        );
      }
      return repository;
    });
  }

  /**
   * Stored disabled, in the given workspace or the default one; without `environments` every
   * environment of that workspace maps to the same-named branch.
   */
  addRepository(input: RepositoryInput): Promise<Repository> {
    return this.#run(() => {
      const repository = parseInput(repositoryInputSchema, input);
      return inTransaction(this.#database, () => {
        this.#requireProfile(repository.accountProfileId);
        const workspaceId = this.#workspaceOrDefault(repository.workspaceId);
        if (repository.environments !== undefined) {
          this.#assertEnvironmentsExist(repository.environments, workspaceId);
        }
        this.#assertRepositoryFree(repository.owner, repository.name, repository.label);
        return withConflicts({ exists: repositoryTaken }, () =>
          repositories.insertRepository(this.#database, { ...repository, workspaceId }),
        );
      });
    });
  }

  /** A rename also reports the feature links it wiped (`wipedFeatureLinks`), so the user can be told. */
  updateRepository(id: string, changes: RepositoryUpdate): Promise<RepositoryUpdateResult> {
    return this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      const update = parseInput(repositoryUpdateSchema, changes);
      return inTransaction(this.#database, () => {
        const current = this.#requireRepository(repositoryId);
        if (update.accountProfileId !== undefined) {
          this.#requireProfile(update.accountProfileId);
        }
        this.#assertRepositoryFree(
          update.owner ?? current.owner,
          update.name ?? current.name,
          update.label ?? current.label,
          repositoryId,
        );
        const updated = withConflicts({ exists: repositoryTaken }, () =>
          repositories.updateRepository(this.#database, repositoryId, update),
        );
        return updated ?? { repository: this.#requireRepository(repositoryId) };
      });
    });
  }

  /** Replaces the repo's whole mapping; environments left out are ones the repo doesn't have. */
  setRepositoryEnvironments(id: string, mapping: RepoEnvironmentBranch[]): Promise<Repository> {
    return this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      const environmentMapping = parseInput(
        repositoryEnvironmentListSchema,
        mapping,
        "environments",
      );
      return inTransaction(this.#database, () => {
        const repository = this.#requireRepository(repositoryId);
        this.#assertEnvironmentsExist(environmentMapping, repository.workspaceId);
        repositories.replaceRepositoryEnvironments(
          this.#database,
          repositoryId,
          environmentMapping,
        );
        return this.#requireRepository(repositoryId);
      });
    });
  }

  /** Its environment mapping and mirror go with it; deleting the mirror directory is best effort. */
  async removeRepository(id: string): Promise<void> {
    const repositoryId = await this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      if (!repositories.deleteRepository(this.#database, repositoryId)) {
        throw new NotFoundError("repository", repositoryId);
      }
      return repositoryId;
    });
    // P2: PT drops the repo's in-memory tracking problem here (tracker-service.ts:1377).
    // A sync still running for it removes what it wrote once it finds the repo gone.
    await this.#deleteMirrorDirectory(repositoryId);
  }

  /**
   * Brings the repo's local mirror up to date (docs/05 "Local git mirror"): clones it when it
   * is missing, broken or from another remote, else fetches. Disabled repos are skipped. A
   * git failure is a `failed` result that keeps the previous mirror; a second call for the
   * same repo waits for the running one, then syncs again.
   */
  async syncRepositoryMirror(id: string): Promise<MirrorSyncResult> {
    const repositoryId = await this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      this.#requireRepository(repositoryId);
      return repositoryId;
    });
    return this.#withMirrorLock(repositoryId, () => this.#syncMirror(repositoryId));
  }

  /** Syncs every repo one after another; one repo's failure is its result, never a rejection. */
  async syncAllMirrors(): Promise<MirrorSyncResult[]> {
    const list = await this.listRepositories();
    const results: MirrorSyncResult[] = [];
    for (const repository of list) {
      try {
        // One at a time: parallel clones of every repo would saturate the network and disk.
        results.push(await this.syncRepositoryMirror(repository.id));
      } catch (error) {
        if (this.#closed) {
          throw new ServiceClosedError();
        }
        // Removed while the others synced: there's nothing left to report on.
        if (error instanceof NotFoundError && error.entity === "repository") {
          continue;
        }
        results.push({
          repositoryId: repository.id,
          outcome: "failed",
          message: errorMessage(error),
        });
      }
    }
    return results;
  }

  /** The repo's stored mirror state, or undefined if it has never been cloned. */
  getMirrorStatus(id: string): Promise<RepositoryMirrorStatus | undefined> {
    return this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      this.#requireRepository(repositoryId);
      return getMirrorState(this.#database, repositoryId);
    });
  }

  /** Branches in the repo's mirror; rejects with a `mirror` NotFoundError until a sync has succeeded. */
  async listRepositoryBranches(id: string): Promise<RepositoryBranch[]> {
    const plan = await this.#run(() =>
      this.#mirrorReadPlan(this.#requireRepository(parseInput(entityIdSchema, id, "id"))),
    );
    return this.#readFromMirror(plan, () => listMirrorBranches(plan.path));
  }

  // P2: listTrackedBranches, getChangeSet, getBranchPresence, getChangeSetWithPresence
  // (PT tracker-service.ts:1441-1512) come with change identity.

  /**
   * One sync of a repo (docs/05 "Refresh"): its mirror, then its GitHub data, which reads commits
   * from the mirror. Holds the mirror lock throughout, so a second call waits, then syncs again. A
   * mirror failure doesn't stop the GitHub part. Disabled repos are skipped with their PRs kept. The
   * GitHub part doesn't run while a rate limit is in force, a manual call included (GitHub penalises
   * retries); the mirror still fetches then.
   */
  async syncRepository(id: string, options: SyncRunOptions = {}): Promise<RepositorySyncRun> {
    // P2: PT then groups every enabled repo and computes status once (`#groupAfterSync`,
    // tracker-service.ts:1525-1526), adding `grouping` and `status` to the run.
    return this.#syncOneRepository(id, options);
  }

  /**
   * Every repo, one after another; one repo's failure is its result, never a rejection. Disabled ones
   * report `skipped`. With `workspace`, only that workspace's repos sync; an unknown one rejects with
   * a NotFoundError.
   */
  async syncAllRepositories(options: SyncAllOptions = {}): Promise<RepositorySyncRun[]> {
    const list = await this.listRepositories(options.workspace);
    const results: RepositorySyncRun[] = [];
    for (const repository of list) {
      try {
        // One at a time: fetches and API calls in parallel would saturate the network and invite secondary rate limits.
        results.push(await this.#syncOneRepository(repository.id, options));
      } catch (error) {
        if (this.#closed) {
          throw new ServiceClosedError();
        }
        // Removed while the others synced: there's nothing left to report on.
        if (error instanceof NotFoundError && error.entity === "repository") {
          continue;
        }
        const message = errorMessage(error);
        results.push({
          repositoryId: repository.id,
          outcome: "failed",
          mirror: { repositoryId: repository.id, outcome: "failed", message },
          tracking: { outcome: "failed", message },
          github: { outcome: "failed", kind: "unexpected", message, counts: emptySyncCounts() },
          message,
        });
      }
    }
    // P2: PT groups and computes status once after them all and adds both to every run
    // (`#groupAfterSync`, tracker-service.ts:1561-1565).
    return results;
  }

  /** One repo's sync state. */
  getSyncStatus(id: string): Promise<RepositorySyncOverview>;
  /** The sync state of every repo in one workspace, the default one without `scope`. */
  getSyncStatus(scope?: WorkspaceScope): Promise<RepositorySyncOverview[]>;
  getSyncStatus(
    id?: string | WorkspaceScope,
  ): Promise<RepositorySyncOverview | RepositorySyncOverview[]> {
    return this.#run(() => {
      if (id === undefined || typeof id === "object") {
        const { workspaceId } = this.#readScope(
          parseInput(workspaceScopeSchema, id ?? {}, "scope"),
        );
        return repositories
          .listRepositories(this.#database)
          .filter((repository) => repository.workspaceId === workspaceId)
          .map((repository) => this.#syncOverview(repository));
      }
      const repositoryId = parseInput(entityIdSchema, id, "id");
      return this.#syncOverview(this.#requireRepository(repositoryId));
    });
  }

  /**
   * The sync state of every repo in every workspace, workspace by workspace in list order (spec
   * 025 scenario 5): for the top bar, which covers them all.
   */
  getAllSyncStatus(): Promise<RepositorySyncOverview[]> {
    return this.#run(() => {
      const order = workspaces.listWorkspaces(this.#database).map(({ id }) => id);
      const list = repositories.listRepositories(this.#database);
      return order.flatMap((workspaceId) =>
        list
          .filter((repository) => repository.workspaceId === workspaceId)
          .map((repository) => this.#syncOverview(repository)),
      );
    });
  }

  /** The stored PRs, most recently updated first. Empty until a sync has stored them under the repo's current name. */
  listPullRequests(id: string, filter: PullRequestFilter = {}): Promise<PullRequest[]> {
    return this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      const parsedFilter = parseInput(pullRequestFilterSchema, filter, "filter");
      return this.#storedPullRequests(this.#requireRepository(repositoryId), parsedFilter);
    });
  }

  // P2: features, suggestions and grouping (PT tracker-service.ts:1613-1968) come with grouping.

  /** Every workspace, in list order; the first is the default (docs/03 "Workspace"). */
  listWorkspaces(): Promise<Workspace[]> {
    return this.#run(() => workspaces.listWorkspaces(this.#database));
  }

  /** Where repos, environments and features go when no workspace is named. */
  getDefaultWorkspaceId(): Promise<string> {
    return this.#run(() => workspaces.defaultWorkspaceId(this.#database));
  }

  /** Added last, with dev, uat and master as its environments. Names are unique ignoring case. */
  createWorkspace(name: string): Promise<Workspace> {
    return this.#run(() => {
      const wanted = parseInput(workspaceNameSchema, name, "name");
      return inTransaction(this.#database, () => {
        this.#assertWorkspaceNameFree(wanted);
        return withConflicts({ exists: workspaceNameTaken(wanted) }, () =>
          workspaces.insertWorkspace(this.#database, wanted),
        );
      });
    });
  }

  renameWorkspace(id: string, name: string): Promise<Workspace> {
    return this.#run(() => {
      const workspaceId = parseInput(entityIdSchema, id, "id");
      const wanted = parseInput(workspaceNameSchema, name, "name");
      return inTransaction(this.#database, () => {
        this.#requireWorkspace(workspaceId);
        this.#assertWorkspaceNameFree(wanted, workspaceId);
        withConflicts({ exists: workspaceNameTaken(wanted) }, () =>
          workspaces.renameWorkspace(this.#database, workspaceId, wanted),
        );
        return this.#requireWorkspace(workspaceId);
      });
    });
  }

  /** What a workspace holds, for the delete dialog; merged-away features aren't counted. */
  getWorkspaceContents(id: string): Promise<WorkspaceContents> {
    return this.#run(() => {
      const workspaceId = parseInput(entityIdSchema, id, "id");
      this.#requireWorkspace(workspaceId);
      return workspaces.countWorkspaceContents(this.#database, workspaceId);
    });
  }

  /**
   * Only a workspace with no repos, and never the default one (which holds the data from before
   * workspaces). Its features go with it, with their members, evidence, holds, targets,
   * suggestions and unlinks, and so do its environments, in one transaction. The action history
   * stays: it names features by id only as data. Local only: GitHub isn't touched.
   */
  deleteWorkspace(id: string): Promise<void> {
    return this.#run(() => {
      const workspaceId = parseInput(entityIdSchema, id, "id");
      inTransaction(this.#database, () => {
        const workspace = this.#requireWorkspace(workspaceId);
        if (workspaceId === workspaces.defaultWorkspaceId(this.#database)) {
          throw new ConflictError(
            `Workspace "${workspace.name}" is the default workspace; it can be renamed but not deleted.`,
          );
        }
        const { repositories: repositoryCount } = workspaces.countWorkspaceContents(
          this.#database,
          workspaceId,
        );
        const held = countOf(repositoryCount, "repository", "repositories");
        if (held !== undefined) {
          throw new ConflictError(
            `Workspace "${workspace.name}" still has ${held}; remove them first, then delete the workspace.`,
          );
        }
        // An action still open would run, or wait, against a feature that's gone.
        const inUse = workspaces.countOpenActionsOnWorkspace(
          this.#database,
          workspaceId,
          this.#dependencies.now().toISOString(),
          OPEN_ACTION_STATES,
        );
        if (inUse > 0) {
          throw new ConflictError(
            `Workspace "${workspace.name}" has features named by ${countOf(inUse, "plan, action or conflict", "plans, actions or conflicts")} still open; finish, reject or abort them first.`,
          );
        }
        workspaces.deleteWorkspaceFeatures(this.#database, workspaceId);
        workspaces.deleteWorkspace(this.#database, workspaceId);
      });
    });
  }

  /**
   * The workspace a read with this scope covers (`workspace` an id or name): the one named, else
   * the named repo's, else the default one. A repo of another workspace than the one named is
   * refused with a SettingsValidationError; an unknown workspace or repo is a NotFoundError.
   */
  resolveWorkspace(scope: WorkspaceReadScope = {}): Promise<Workspace> {
    return this.#run(() => {
      const { workspaceId } = this.#readScope(parseInput(workspaceReadScopeSchema, scope, "scope"));
      return this.#requireWorkspace(workspaceId);
    });
  }

  // P2: getFeatureWorkspace (PT tracker-service.ts:2073-2080) comes with features.

  /** One workspace's environments in promotion order; the default workspace's without one. */
  listEnvironments(workspaceId?: string): Promise<Environment[]> {
    return this.#run(() =>
      environments.listEnvironments(this.#database, this.#workspaceOrDefault(workspaceId)),
    );
  }

  /**
   * Replaces one workspace's environments (the default's without one). The list order is the
   * promotion order; environments left out are removed from every repo mapping, hold and target.
   */
  updateEnvironments(list: Environment[], workspaceId?: string): Promise<Environment[]> {
    return this.#run(() => {
      const next = parseInput(environmentListSchema, list, "environments");
      return inTransaction(this.#database, () => {
        const workspace = this.#workspaceOrDefault(workspaceId);
        const current = environments.listEnvironments(this.#database, workspace);
        next.forEach((environment, i) => {
          // A re-cased name here would drop the old row and its mappings; a rename keeps them.
          const recased = current.find(
            ({ name }) => name !== environment.name && sameText(name, environment.name),
          );
          if (recased !== undefined) {
            throw new SettingsValidationError(
              `environments.${i}.name`,
              `"${environment.name}" only differs in case from "${recased.name}"; use renameEnvironment to change it`,
            );
          }
        });
        return environments.replaceEnvironments(this.#database, next, workspace);
      });
    });
  }

  /**
   * Renames in place within one workspace (the default without one), so its repo mappings, holds,
   * targets and copies follow; a case-only change of the same name is allowed.
   */
  renameEnvironment(from: string, to: string, workspaceId?: string): Promise<Environment[]> {
    return this.#run(() => {
      const oldName = parseInput(entityIdSchema, from, "from");
      const newName = parseInput(environmentNameSchema, to, "to");
      return inTransaction(this.#database, () => {
        const workspace = this.#workspaceOrDefault(workspaceId);
        const current = environments.listEnvironments(this.#database, workspace);
        if (!current.some(({ name }) => name === oldName)) {
          throw new NotFoundError("environment", oldName);
        }
        const clash = current.find(({ name }) => name !== oldName && sameText(name, newName));
        if (clash !== undefined) {
          throw new ConflictError(`An environment named "${clash.name}" already exists.`);
        }
        withConflicts({ exists: `An environment named "${newName}" already exists.` }, () =>
          environments.renameEnvironment(this.#database, oldName, newName, workspace),
        );
        return environments.listEnvironments(this.#database, workspace);
      });
    });
  }

  // P2: matrix, status, attention, cleanup and compare (PT tracker-service.ts:2142-2444); P2/P4:
  // holds (2445-2487); P4: approvals, plans, actions, conflicts and their events (2488-2974).

  #run<Result>(work: () => Result): Promise<Result> {
    // P2: PT also drops the kept status when the work changed rows (tracker-service.ts:2980-2987).
    return run(() => {
      if (this.#closed) {
        throw new ServiceClosedError();
      }
      return work();
    });
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new ServiceClosedError();
    }
  }

  /** Runs `work` after every earlier sync of the same repo has settled. */
  async #withMirrorLock<Result>(
    repositoryId: string,
    work: () => Promise<Result>,
  ): Promise<Result> {
    const previous = this.#mirrorLocks.get(repositoryId) ?? Promise.resolve();
    // The mirror's config-hook check runs once per lock section, never across two.
    const current = previous.then(() => withHookCheckScope(work));
    const tail = current.then(
      () => undefined,
      () => undefined,
    );
    this.#mirrorLocks.set(repositoryId, tail);
    try {
      return await current;
    } finally {
      // P2: PT drops the kept status here first (tracker-service.ts:3221-3222).
      if (this.#mirrorLocks.get(repositoryId) === tail) {
        this.#mirrorLocks.delete(repositoryId);
      }
    }
  }

  /** `syncRepository` without grouping, so a run of all repos groups once at the end. */
  async #syncOneRepository(id: string, options: SyncRunOptions): Promise<RepositorySyncRun> {
    const repositoryId = await this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      this.#requireRepository(repositoryId);
      return repositoryId;
    });
    return this.#withMirrorLock(repositoryId, () =>
      this.#syncRepository(repositoryId, options.signal),
    );
  }

  /** The stored PRs, if they were stored under the repo's current name. Needs an open store. */
  #storedPullRequests(repository: Repository, filter: PullRequestFilter = {}): PullRequest[] {
    const storedName = getRepositorySyncStatus(this.#database, repository.id)?.fullName;
    // Rows from an older owner/name would be another repo's PRs.
    if (
      storedName === undefined ||
      !sameText(storedName, `${repository.owner}/${repository.name}`)
    ) {
      return [];
    }
    return readStoredPullRequests(this.#database, repository.id, filter);
  }

  /** Needs an open store. */
  #requireRepositoryReference(reference: string): Repository {
    const repository = repositories.findRepository(this.#database, reference);
    if (repository === undefined) {
      throw new NotFoundError(
        "repository",
        reference,
        `No repository labelled or named ${quoteForMessage(reference)}.`,
      );
    }
    return repository;
  }

  /** Needs the repo's mirror lock. */
  async #syncRepository(
    repositoryId: string,
    signal: AbortSignal | undefined,
  ): Promise<RepositorySyncRun> {
    if (isAborted(signal)) {
      return this.#syncRunWithoutMirror(repositoryId, cancelledSyncResult());
    }
    const mirror = await this.#syncMirror(repositoryId);
    const tracking: BranchTrackingResult = isAborted(signal)
      ? { outcome: "skipped", message: cancelledSyncResult().message }
      : this.#trackBranches(mirror);
    const github = isAborted(signal)
      ? cancelledSyncResult()
      : await this.#syncGitHub(repositoryId, signal);
    return toSyncRun(repositoryId, mirror, tracking, github);
  }

  /**
   * What branch tracking reports after the mirror fetch. PT's reasons for a failed or skipped
   * mirror are kept; a fetched mirror isn't tracked yet.
   */
  #trackBranches(mirror: MirrorSyncResult): BranchTrackingResult {
    if (mirror.outcome === "failed") {
      return { outcome: "skipped", message: "Branches were not tracked: the mirror fetch failed." };
    }
    if (mirror.outcome === "skipped") {
      return {
        outcome: "skipped",
        message: `Branches were not tracked: ${mirror.message ?? "the mirror was not fetched."}`,
      };
    }
    // P2: PT tracks the branches here (tracker-service.ts:3789-3858: `trackRepositoryBranches`, the
    // remote/rename re-check inside its write, and the in-memory tracking problem).
    return { outcome: "skipped", message: TRACKING_NOT_PORTED };
  }

  /** Needs an open store. */
  #mirrorReadPlan(repository: Repository): MirrorReadPlan {
    return {
      repository,
      remoteUrl: this.#mirrorRemoteUrl(repository),
      path: mirrorPath(this.#dependencies.mirrorsRoot, repository.id),
      state: getMirrorState(this.#database, repository.id),
    };
  }

  #mirrorOutOfDate(repository: Repository): NotFoundError {
    return new NotFoundError(
      "mirror",
      repository.id,
      `The mirror of ${repository.label} is out of date for this repo; run a mirror sync.`,
    );
  }

  /**
   * Runs `read` once the mirror has synced and was cloned from the repo's current remote; else
   * rejects with a `mirror` NotFoundError, as it does when a sync deletes or re-clones it mid-read.
   */
  async #readFromMirror<Result>(
    { repository, remoteUrl, path, state }: MirrorReadPlan,
    read: () => Promise<Result>,
  ): Promise<Result> {
    if (state?.lastSuccessAt === undefined) {
      this.#assertOpen();
      throw new NotFoundError(
        "mirror",
        repository.id,
        `${repository.label} has no synced mirror yet; run a mirror sync first.`,
      );
    }
    const isCurrent = () => this.#mirrorIsCurrent({ repository, remoteUrl, path, state });
    try {
      const ready = await isCurrent();
      this.#assertOpen();
      if (!ready) {
        throw this.#mirrorOutOfDate(repository);
      }
      const result = await read();
      this.#assertOpen();
      return result;
    } catch (error) {
      // A sync can delete or re-clone the mirror between the readiness check and the read.
      if (error instanceof GitError) {
        this.#assertOpen();
        throw this.#mirrorOutOfDate(repository);
      }
      // P2: PT also maps a CommitReadError from a mirror no longer current (tracker-service.ts:4048-4051).
      throw error;
    }
  }

  // A mirror cloned from an older owner/name, profile or remote would answer for another repo.
  async #mirrorIsCurrent({ repository, remoteUrl, path, state }: MirrorReadPlan): Promise<boolean> {
    return (
      state?.remoteUrl === remoteUrl &&
      !this.#recloningMirrors.has(repository.id) &&
      (await isMirrorHealthy(path)) &&
      (await getMirrorRemote(path)) === remoteUrl
    );
  }

  async #syncGitHub(
    repositoryId: string,
    signal: AbortSignal | undefined,
  ): Promise<RepositorySyncResult> {
    const plan = await this.#run(() => {
      const repository = this.#requireRepository(repositoryId);
      const profile = this.#requireProfile(repository.accountProfileId);
      return {
        repository,
        remoteUrl: this.#mirrorRemoteUrl(repository, profile),
        resetAt: activeRateLimitReset(
          getRepositorySyncStatus(this.#database, repositoryId),
          this.#dependencies.now(),
        ),
        firstSyncWindowDays: readAppSettings(this.#database).firstSyncWindowDays,
      };
    });
    // A disabled repo goes on to the engine, which reports that as the reason.
    // PT's skip for a keychain profile without a secret store was the CLI's (D11): there is always one.
    if (plan.repository.enabled && plan.resetAt !== undefined) {
      return {
        outcome: "rate-limited",
        message: `GitHub's rate limit applies until ${plan.resetAt}; this repo syncs again after that.`,
        resetAt: plan.resetAt,
        counts: emptySyncCounts(),
      };
    }
    const { baseEnvironment, mirrorsRoot, now, platform } = this.#dependencies;
    const path = mirrorPath(mirrorsRoot, repositoryId);
    let github: RepositorySyncResult;
    try {
      github = await syncRepositoryPullRequests({
        database: this.#database,
        repository: plan.repository,
        firstSyncWindowDays: plan.firstSyncWindowDays,
        mirrorPath: path,
        now,
        signal,
        baseEnvironment,
        platform,
        getClient: () => this.#githubClient(repositoryId),
        fetchPullRequestHead: (number) =>
          fetchMirrorPullRequestHead({
            path,
            number,
            timeoutMilliseconds: PULL_REQUEST_HEAD_FETCH_TIMEOUT_MILLISECONDS,
            baseEnvironment,
            remoteUrl: plan.remoteUrl,
            platform,
          }),
      });
    } catch (error) {
      // The engine can't record anything once the store is closed; say so the way every method does.
      this.#assertOpen();
      throw error;
    }
    const exists = await this.#run(
      () => repositories.getRepository(this.#database, repositoryId) !== undefined,
    );
    if (!exists) {
      throw await this.#mirrorRepositoryGone(repositoryId);
    }
    return github;
  }

  /** A client on the repo's own profile token, never whichever `gh` account is active. */
  async #githubClient(repositoryId: string): Promise<GitHubClient> {
    const profile = await this.#run(() =>
      this.#requireProfile(this.#requireRepository(repositoryId).accountProfileId),
    );
    const { secretStore, commandRunner, baseEnvironment, fetch, githubBaseUrl, platform } =
      this.#dependencies;
    try {
      const token = await resolveProfileToken(profile, {
        runner: commandRunner,
        baseEnvironment,
        platform,
        secretStore,
      });
      return createGitHubClient({ token, baseUrl: githubBaseUrl, fetch });
    } catch (error) {
      // gh not running is one more way of having no token (docs/05 "account problem").
      if (error instanceof CommandError) {
        // CommandError messages leave the arguments out, so they can't carry the token.
        throw new GhError("failed", `gh could not run: ${error.message}`);
      }
      throw error;
    }
  }

  /** A run that stopped before its mirror fetch: the mirror half reports the same reason. */
  async #syncRunWithoutMirror(
    repositoryId: string,
    github: Extract<RepositorySyncResult, { outcome: "cancelled" }>,
  ): Promise<RepositorySyncRun> {
    const status = await this.#run(() => getMirrorState(this.#database, repositoryId));
    return toSyncRun(
      repositoryId,
      {
        repositoryId,
        outcome: "skipped",
        ...(status === undefined ? {} : { status }),
        message: github.message,
      },
      { outcome: "skipped", message: github.message },
      github,
    );
  }

  #syncOverview(repository: Repository): RepositorySyncOverview {
    const stored = getRepositorySyncStatus(this.#database, repository.id);
    const rateLimitedUntil = activeRateLimitReset(stored, this.#dependencies.now());
    // Only a good settings read updates the name, so after a rename it can stay old for many runs.
    const status =
      stored?.fullName !== undefined &&
      !sameText(stored.fullName, `${repository.owner}/${repository.name}`)
        ? withoutRepositoryName(stored)
        : stored;
    const mirror = getMirrorState(this.#database, repository.id);
    // A missing profile has no remote to compare with, and must not stop the whole overview.
    const profile =
      mirror?.lastError === undefined
        ? undefined
        : accountProfiles.getAccountProfile(this.#database, repository.accountProfileId);
    // A different remote gets a fresh mirror next sync, so this error was about the old one.
    const mirrorProblem =
      profile !== undefined && mirror?.remoteUrl === this.#mirrorRemoteUrl(repository, profile)
        ? mirror.lastError
        : undefined;
    const accountProblem =
      status?.lastError?.kind === "account-problem"
        ? status.lastError.message
        : mirrorProblem?.kind === "ssh-denied"
          ? mirrorProblem.message
          : undefined;
    // P2: PT adds the tracking, grouping and status problems here (tracker-service.ts:4215-4237).
    return {
      repositoryId: repository.id,
      label: repository.label,
      owner: repository.owner,
      name: repository.name,
      enabled: repository.enabled,
      ...(status === undefined ? {} : { status }),
      ...(accountProblem === undefined ? {} : { accountProblem: { message: accountProblem } }),
      ...(mirrorProblem === undefined ? {} : { mirrorProblem }),
      ...(rateLimitedUntil === undefined ? {} : { rateLimitedUntil }),
    };
  }

  async #syncMirror(repositoryId: string): Promise<MirrorSyncResult> {
    const plan = await this.#run((): MirrorSyncPlan => {
      const repository = this.#requireRepository(repositoryId);
      const profile = this.#requireProfile(repository.accountProfileId);
      return {
        repository,
        profile,
        remoteUrl: this.#mirrorRemoteUrl(repository, profile),
        path: mirrorPath(this.#dependencies.mirrorsRoot, repository.id),
        state: getMirrorState(this.#database, repository.id),
      };
    });
    if (!plan.repository.enabled) {
      return {
        repositoryId,
        outcome: "skipped",
        ...(plan.state === undefined ? {} : { status: plan.state }),
        message: `${plan.repository.label} is disabled until its account check passes; run the account check first.`,
      };
    }
    try {
      const initial = await this.#prepareMirror(plan);
      const { branchCount } = await fetchMirror({
        path: plan.path,
        timeoutMilliseconds: initial
          ? INITIAL_FETCH_TIMEOUT_MILLISECONDS
          : FETCH_TIMEOUT_MILLISECONDS,
        baseEnvironment: this.#dependencies.baseEnvironment,
        remoteUrl: plan.remoteUrl,
        platform: this.#dependencies.platform,
      });
      const status = await this.#run(() =>
        recordMirrorFetchSuccess(this.#database, repositoryId, { at: new Date(), branchCount }),
      );
      if (status === undefined) {
        throw await this.#mirrorRepositoryGone(repositoryId);
      }
      return { repositoryId, outcome: "synced", status };
    } catch (error) {
      // Nothing is recorded after close; the caller gets the same error every other method gives.
      if (this.#closed) {
        throw new ServiceClosedError();
      }
      if (error instanceof NotFoundError) {
        throw error;
      }
      return this.#recordMirrorFailure(repositoryId, error);
    }
  }

  /** Makes sure a usable mirror exists at `plan.path`. True when the next fetch is its first successful one. */
  async #prepareMirror({
    repository,
    profile,
    remoteUrl,
    path,
    state,
  }: MirrorSyncPlan): Promise<boolean> {
    const reusable =
      state?.remoteUrl === remoteUrl &&
      (await isMirrorHealthy(path)) &&
      (await getMirrorRemote(path)) === remoteUrl &&
      // A second URL would make every fetch refuse, so the mirror is cloned again instead.
      (await assertMirrorRemote(path, remoteUrl).then(
        () => true,
        (error: unknown) => {
          if (error instanceof MirrorRemoteMismatchError) {
            return false;
          }
          throw error;
        },
      ));
    this.#assertOpen();
    if (reusable) {
      // Worktrees made from the mirror later commit as the profile's current identity.
      await updateMirrorCommitter(path, profile.commitName, profile.commitEmail);
      this.#assertOpen();
      return state.lastSuccessAt === undefined;
    }
    this.#recloningMirrors.add(repository.id);
    try {
      await deleteMirror(this.#dependencies.mirrorsRoot, path);
      // The old mirror is gone, so its last success and branch count no longer describe anything.
      await this.#run(() => deleteMirrorState(this.#database, repository.id));
      const refFormat = mirrorRefFormat(this.#dependencies.platform, await gitSupportsReftable());
      await createMirror({
        path,
        remoteUrl,
        committerName: profile.commitName,
        committerEmail: profile.commitEmail,
        refFormat,
      });
      const created = await this.#run(() =>
        recordMirrorCreated(this.#database, {
          repositoryId: repository.id,
          remoteUrl,
          refFormat,
          createdAt: new Date(),
        }),
      );
      if (created === undefined) {
        throw await this.#mirrorRepositoryGone(repository.id);
      }
      return true;
    } finally {
      this.#recloningMirrors.delete(repository.id);
    }
  }

  /** The remote the repo's mirror should be cloned from right now. Needs an open store. */
  #mirrorRemoteUrl(
    repository: Repository,
    profile = this.#requireProfile(repository.accountProfileId),
  ): string {
    return (
      this.#dependencies.mirrorRemoteUrl?.(repository) ?? repositoryRemoteUrl(profile, repository)
    );
  }

  /** Stores a failed sync and returns it as a result; the previous mirror and last success stay. */
  async #recordMirrorFailure(repositoryId: string, error: unknown): Promise<MirrorSyncResult> {
    const kind = error instanceof MirrorError ? error.kind : "failed";
    const message = errorMessage(error);
    const recorded = await this.#run(() => {
      if (repositories.getRepository(this.#database, repositoryId) === undefined) {
        return { gone: true as const };
      }
      const status = recordMirrorFetchFailure(this.#database, repositoryId, {
        at: new Date(),
        kind,
        message,
      });
      return { gone: false as const, status };
    });
    if (recorded.gone) {
      throw await this.#mirrorRepositoryGone(repositoryId);
    }
    return {
      repositoryId,
      outcome: "failed",
      ...(recorded.status === undefined ? {} : { status: recorded.status }),
      message,
    };
  }

  /** The repo was removed mid-sync: drop what the sync wrote and report it missing. */
  async #mirrorRepositoryGone(repositoryId: string): Promise<NotFoundError> {
    await this.#deleteMirrorDirectory(repositoryId);
    return new NotFoundError("repository", repositoryId);
  }

  /** Best effort: deleteMirror never leaves the mirrors root, and a leftover is harmless. */
  async #deleteMirrorDirectory(repositoryId: string): Promise<void> {
    try {
      const { mirrorsRoot } = this.#dependencies;
      await deleteMirror(mirrorsRoot, mirrorPath(mirrorsRoot, repositoryId));
    } catch {
      // A leftover directory is only disk space; the repo's row is already gone.
    }
  }

  /** Its repos must pass the account check again before they're used. */
  #disableProfileRepositories(profileId: string): void {
    for (const repository of repositories.listRepositories(this.#database)) {
      if (repository.accountProfileId === profileId && repository.enabled) {
        repositories.setRepositoryEnabled(this.#database, repository.id, false);
      }
    }
  }

  #clearProfileRateLimits(profileId: string): void {
    for (const repository of repositories.listRepositories(this.#database)) {
      if (repository.accountProfileId === profileId) {
        clearRateLimitReset(this.#database, repository.id);
      }
    }
  }

  #bumpTokenVersion(profileId: string): void {
    this.#tokenVersions.set(profileId, (this.#tokenVersions.get(profileId) ?? 0) + 1);
  }

  #disableVersion(repositoryId: string): number {
    return this.#disableVersions.get(repositoryId) ?? 0;
  }

  #checkSnapshot(repository: Repository, profile: AccountProfile): CheckSnapshot {
    return {
      repository,
      profile,
      tokenVersion: this.#tokenVersions.get(profile.id) ?? 0,
      disableVersion: this.#disableVersion(repository.id),
    };
  }

  /** Resolves the token and runs the check; a token that can't be read becomes a failed result. */
  async #runCheck({ repository, profile }: CheckSnapshot): Promise<AccessCheckResult> {
    const { secretStore, commandRunner, baseEnvironment, platform } = this.#dependencies;
    let token: string;
    try {
      token = await resolveProfileToken(profile, {
        runner: commandRunner,
        baseEnvironment,
        platform,
        secretStore,
      });
    } catch (error) {
      // PT refused a keychain check without a secret store (the CLI's); there is always one here.
      const failure = tokenFailure(error);
      if (failure === undefined) {
        throw error;
      }
      return failure;
    }
    return runAccessCheck({
      profile,
      repository,
      token,
      runner: commandRunner,
      fetch: this.#dependencies.fetch,
      githubBaseUrl: this.#dependencies.githubBaseUrl,
      baseEnvironment,
      platform,
      listRemote: this.#dependencies.listRemote,
    });
  }

  /** Adds `identity` to the profile's "me" list unless it's there in any case. */
  #addIdentity(profileId: string, identity: string): void {
    const profile = this.#requireProfile(profileId);
    if (profile.myIdentities.some((known) => sameText(known, identity))) {
      return;
    }
    accountProfiles.updateAccountProfile(this.#database, profileId, {
      myIdentities: [...profile.myIdentities, identity],
    });
  }

  #requireProfile(id: string): AccountProfile {
    const profile = accountProfiles.getAccountProfile(this.#database, id);
    if (profile === undefined) {
      throw new NotFoundError("account profile", id);
    }
    return profile;
  }

  #requireWorkspace(id: string): Workspace {
    const workspace = workspaces.getWorkspace(this.#database, id);
    if (workspace === undefined) {
      throw new NotFoundError("workspace", id);
    }
    return workspace;
  }

  /** Needs an open store. Without an id, the default workspace. */
  #workspaceOrDefault(id: string | undefined): string {
    return id === undefined
      ? workspaces.defaultWorkspaceId(this.#database)
      : this.#requireWorkspace(parseInput(entityIdSchema, id, "workspaceId")).id;
  }

  /**
   * A read's workspace: the one named (an id, else a name), else the named repo's, else the
   * default. A repo of another workspace than the one named is refused. Needs an open store.
   */
  #readScope(parsed: { workspace?: string; repo?: string }): {
    workspaceId: string;
    repository: Repository | undefined;
  } {
    const repository =
      parsed.repo === undefined ? undefined : this.#requireRepositoryReference(parsed.repo);
    if (parsed.workspace === undefined) {
      return {
        workspaceId: repository?.workspaceId ?? workspaces.defaultWorkspaceId(this.#database),
        repository,
      };
    }
    const workspace = this.#requireWorkspaceReference(parsed.workspace);
    if (repository !== undefined && repository.workspaceId !== workspace.id) {
      throw new SettingsValidationError(
        "repo",
        `${repository.label} isn't in workspace ${quoteForMessage(workspace.name)}`,
      );
    }
    return { workspaceId: workspace.id, repository };
  }

  /** A workspace by id, else by name (ignoring case). Needs an open store. */
  #requireWorkspaceReference(reference: string): Workspace {
    const workspace =
      workspaces.getWorkspace(this.#database, reference) ??
      workspaces.findWorkspaceByName(this.#database, reference);
    if (workspace === undefined) {
      throw new NotFoundError(
        "workspace",
        reference,
        `No workspace with the id or name ${quoteForMessage(reference)}.`,
      );
    }
    return workspace;
  }

  #assertWorkspaceNameFree(name: string, exceptId?: string): void {
    const other = workspaces.findWorkspaceByName(this.#database, name);
    if (other !== undefined && other.id !== exceptId) {
      throw new ConflictError(workspaceNameTaken(other.name));
    }
  }

  #requireRepository(id: string): Repository {
    const repository = repositories.getRepository(this.#database, id);
    if (repository === undefined) {
      throw new NotFoundError("repository", id);
    }
    return repository;
  }

  // Checked up front for a message that names the clash; the UNIQUE constraint stays as the backstop.
  // The lookups use the NOCASE columns so the check agrees with the constraint and with find*.
  #assertProfileLabelFree(label: string, exceptId?: string): void {
    const other = accountProfiles.findAccountProfileByLabel(this.#database, label);
    if (other !== undefined && other.id !== exceptId) {
      throw new ConflictError(profileLabelTaken(label));
    }
  }

  #assertRepositoryFree(owner: string, name: string, label: string, exceptId?: string): void {
    const sameRepository = repositories.findRepositoryByOwnerAndName(this.#database, owner, name);
    if (sameRepository !== undefined && sameRepository.id !== exceptId) {
      throw new ConflictError(
        `Repository ${sameRepository.owner}/${sameRepository.name} is already tracked.`,
      );
    }
    const sameLabel = repositories.findRepositoryByLabel(this.#database, label);
    if (sameLabel !== undefined && sameLabel.id !== exceptId) {
      throw new ConflictError(
        `The label "${sameLabel.label}" is already used by ${sameLabel.owner}/${sameLabel.name}.`,
      );
    }
  }

  /** A repo maps only its own workspace's environments; another workspace's reads as unknown. */
  #assertEnvironmentsExist(mapping: readonly RepoEnvironmentBranch[], workspaceId: string): void {
    const known = new Set(
      environments.listEnvironments(this.#database, workspaceId).map(({ name }) => name),
    );
    mapping.forEach((entry, i) => {
      if (!known.has(entry.environment)) {
        throw new SettingsValidationError(
          `environments.${i}.environment`,
          `There is no environment named "${entry.environment}"`,
        );
      }
    });
  }
}
