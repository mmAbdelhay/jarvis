import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

import type { z } from "zod";

import type {
  AcceptedSuggestion,
  AccessCheckPart,
  AccountProfile,
  AccountProfileInput,
  AccountProfileUpdate,
  ActionState,
  AppSettings,
  BranchPresence,
  BranchTrackingResult,
  ChangeSet,
  ChangeSetWithPresence,
  CleanupFilter,
  CleanupItem,
  ConflictMessages,
  Environment,
  EnvironmentComparison,
  EnvironmentComparisonFilter,
  Feature,
  FeatureBranchMatch,
  FeatureDetail,
  FeatureEdit,
  FeatureFilter,
  FeatureInput,
  FeatureLookup,
  FeatureMember,
  FeatureStatusReport,
  FeatureSummary,
  GhAccount,
  GroupingRunResult,
  GroupingSuggestion,
  HoldReleaseResult,
  MatrixFilter,
  MatrixRow,
  MatrixSnapshot,
  MemberLinkOptions,
  MemberRole,
  MirrorSyncResult,
  NeedsAttentionItem,
  OpenSuggestion,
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
  ReusedManualMember,
  StatusRunResult,
  SuggestionListFilter,
  SyncRunOptions,
  TrackedBranch,
  UnassignedBranch,
  UnlinkResult,
  Workspace,
  WorkspaceAttentionCount,
  WorkspaceContents,
  WorkspaceReadScope,
  WorkspaceScope,
} from "@jarvis/core/tracker";

import {
  accountProfileInputSchema,
  accountProfileUpdateSchema,
  appSettingsUpdateSchema,
  cleanupFilterSchema,
  compareEnvironments as compareFeatureCells,
  ConflictError,
  entityIdSchema,
  environmentComparisonFilterSchema,
  environmentListSchema,
  environmentNameSchema,
  environmentPairSchema,
  featureEditSchema,
  featureFilterSchema,
  featureInputSchema,
  featureReferenceSchema,
  fitSnapshotStatus,
  GhError,
  holdNoteSchema,
  labelSchema,
  matrixFilterSchema,
  memberLinkOptionsSchema,
  memberReferenceSchema,
  memberRoleInputSchema,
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
  suggestionIdSchema,
  suggestionListFilterSchema,
  toConflictError,
  TokenUnavailableError,
  trackedBranchListOptionsSchema,
  trackedBranchNameSchema,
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
import { GitError, runGit } from "./git/run.js";
import { parseGitVersion } from "./git/version.js";
import { createGitHubClient } from "./github/client.js";
import type { GitHubClient } from "./github/client.js";
import {
  activeRateLimitReset,
  cancelledSyncResult,
  emptySyncCounts,
  PULL_REQUEST_HEAD_FETCH_TIMEOUT_MILLISECONDS,
  syncRepositoryPullRequests,
} from "./github/sync.js";
import { createChangeSetCache, runGrouping } from "./grouping/run-grouping.js";
import { trackRepositoryBranches } from "./identity/branch-tracking.js";
import { type ChangeSetRequest, computeChangeSet } from "./identity/change-set.js";
import { findBranchPresence } from "./identity/presence.js";
import { CommitReadError } from "./mirror/commit-reads.js";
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
import * as featureMembers from "./settings/feature-members.js";
import type { MemberWrite } from "./settings/feature-members.js";
import * as featureRecords from "./settings/features.js";
import * as groupingSuggestions from "./settings/grouping-suggestions.js";
import { listEvidence } from "./settings/link-evidence.js";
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
import { readStatusSnapshot, writeStatusSnapshot } from "./settings/status-snapshot.js";
import {
  getTrackedBranch,
  listTrackedBranches as readTrackedBranches,
  type TrackedBranchListOptions,
} from "./settings/tracked-branches.js";
import { inTransaction } from "./settings/transaction.js";
import * as workspaces from "./settings/workspaces.js";
import { createPresenceCache, runStatus, type StatusResult } from "./status/run-status.js";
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
  /**
   * The app: each status run saves the matrix snapshot that `getMatrixSnapshot` shows on the next
   * launch (023). Left unset, status reads stay read-only on the store.
   */
  keepStatusSnapshot?: boolean;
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
   * Only this workspace's repos (an id or name); grouping and status still cover every workspace.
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
  keepStatusSnapshot: boolean;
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

/** A change-set or presence read: the mirror to read, the stored branch, and what else it resolved. */
interface IdentityRead<Extra> {
  mirror: MirrorReadPlan;
  tracked: TrackedBranch;
  extra: Extra;
}

/** What branch tracking compares against inside its write: the repo and remote the run read from. */
interface TrackingPlan {
  repository: Repository;
  /** The repo's effective remote when the run started. */
  remoteUrl: string;
  /** The remote the mirror was cloned from. */
  mirrorRemoteUrl: string | undefined;
  exclusions: string[];
}

/** A tracking run's last failure, with the name it was for, so a renamed repo doesn't show it. */
interface TrackingProblem {
  owner: string;
  name: string;
  message: string;
  at: string;
}

type RepositoryChange = "removed" | "renamed" | "remote";

/** The repo isn't the one the tracking run read from; the run writes nothing. */
class TrackingRepositoryChangedError extends Error {}

/** A repo or its mirror moved on while grouping read it; the run writes nothing. */
class GroupingRepositoryChangedError extends Error {}

/** What grouping's write compares against: each repo, its remote and its clone, as the run began. */
interface GroupingMirrorPlan {
  repository: Repository;
  /** Undefined when the repo's profile is gone, so there is no remote to compare. */
  remoteUrl: string | undefined;
  createdAt: string | undefined;
}

/** A grouping or status failure, kept in memory as tracking problems are. */
interface GroupingProblem {
  message: string;
  at: string;
}

/** A status run's result and the store it was read from (spec 007 decision 1). */
interface KeptStatus {
  /** `#storeGeneration` when the run began: any write through the service since moves it. */
  generation: number;
  /** SQLite's `data_version` then: a write from another connection, such as the other core in a daemon hand-over, moves it. */
  dataVersion: number;
  /** The local date the run read as now: idle days and "missing too long" move with it. */
  day: string;
  result: StatusResult;
}

const localDay = (at: Date): string => at.toDateString();

/** What runs once after the syncs: grouping, then status. */
interface AfterSync {
  grouping: GroupingRunResult;
  status: StatusRunResult;
}

const GROUPING_REPOSITORY_CHANGED =
  "A repository was renamed, removed, disabled, enabled, re-pointed or cloned again, or an environment or grouping setting changed, while features were being grouped. Nothing was stored; the next sync groups again.";

const GROUPING_STORE_REFUSED =
  "Something grouping was about to store changed while features were being grouped. Nothing was stored; the next sync groups again.";

const GROUPING_STORE_REFUSED_AGAIN =
  "The store refused what grouping was about to store twice in a row, so features are not being grouped.";

const FEATURE_ID_PATTERN = /^F-(\d+)$/iu;
const PULL_REQUEST_URL_PATTERN =
  /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#]\S*)?$/iu;
const PULL_REQUEST_SHORT_PATTERN = /^([^/\s#:]+)\/([^/\s#:]+)#(\d+)$/u;

/** `repo:branch` split at the last colon: git branch names can't contain one, labels may. */
const splitMemberReference = (reference: string): { repository: string; branch: string } => {
  const colon = reference.lastIndexOf(":");
  return {
    repository: reference.slice(0, colon).trim(),
    branch: reference.slice(colon + 1).trim(),
  };
};

/** What grouping reads besides repos and mirrors: environments, exclusions and its own settings. */
const groupingSettingsOf = (
  settings: AppSettings,
): Pick<
  AppSettings,
  | "branchExclusions"
  | "copyBranchPattern"
  | "kindLabelMap"
  | "kindBranchPrefixes"
  | "patchIdOverlapThreshold"
> => ({
  branchExclusions: settings.branchExclusions,
  copyBranchPattern: settings.copyBranchPattern,
  kindLabelMap: settings.kindLabelMap,
  kindBranchPrefixes: settings.kindBranchPrefixes,
  patchIdOverlapThreshold: settings.patchIdOverlapThreshold,
});

const sameBranch = (
  first: { repositoryId: string; branchName: string },
  second: { repositoryId: string; branchName: string },
): boolean => first.repositoryId === second.repositoryId && first.branchName === second.branchName;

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

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// Control characters escaped as `quoteForMessage` does, without its quotes: a terminal would act on them.
const displayText = (text: string): string =>
  text.replace(
    /\p{Cc}/gu,
    (character) => `\\u${(character.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
  );

/** What an account check depended on; a change to any of these while it ran makes its result stale. */
interface CheckSnapshot {
  repository: Repository;
  profile: AccountProfile;
  tokenVersion: number;
  disableVersion: number;
}

/** A row per feature with its status; `getMatrix` and `getMatrixSnapshot` differ only in the status. */
const matrixRows = (
  summaries: readonly FeatureSummary[],
  filter: MatrixFilter,
  status: Pick<StatusResult, "statuses" | "lastActivityAt">,
): MatrixRow[] =>
  summaries.flatMap((feature): MatrixRow[] => {
    const lastActivityAt = status.lastActivityAt[feature.id] ?? null;
    // An archived feature has no status, though a snapshot from before the archive has one.
    const found =
      feature.state === "archived"
        ? undefined
        : status.statuses.find(({ featureId }) => featureId === feature.id);
    // Not there: archived, or merged away or archived since the features were read.
    if (found === undefined) {
      return feature.state === "archived" && filter.status === undefined
        ? [{ feature, status: null, lastActivityAt }]
        : [];
    }
    if (
      filter.status !== undefined &&
      !found.environments.some((cell) => cell.status === filter.status)
    ) {
      return [];
    }
    return [{ feature, status: found, lastActivityAt }];
  });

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
 * The one facade for IPC handlers and MCP tools, so they can't behave differently. P1 and P2
 * surface: settings, profiles and tokens, the account check, repositories, environments,
 * workspaces, mirrors, GitHub sync, stored PRs, branch tracking, change identity, features,
 * grouping and status. P4 adds actions.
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
  // In memory: a schema change for one message wasn't worth it, and the next sync records it again.
  readonly #trackingProblems = new Map<string, TrackingProblem>();
  // One per service, so steady-state grouping reuses change sets instead of spawning git.
  readonly #changeSetCache = createChangeSetCache();
  // Presence answers kept across status runs, as change sets are.
  readonly #presenceCache = createPresenceCache();
  // Tail of the grouping queue, which status runs share: two at once would do the same work twice.
  #groupingQueue: Promise<unknown> = Promise.resolve();
  #groupingProblem: GroupingProblem | undefined;
  #statusProblem: GroupingProblem | undefined;
  // From the last run that grouped; status reads pass them on to needs attention.
  #reusedManualMembers: ReusedManualMember[] = [];
  // Moved by every write through `#run` and by every sync, so a kept status knows it is stale.
  #storeGeneration = 0;
  #keptStatus: KeptStatus | undefined;
  // Kept across skipped runs, which never reach the store's checks; a run that groups or fails clears it.
  #lastGroupingRefusal: string | undefined;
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
    keepStatusSnapshot = false,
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
        keepStatusSnapshot,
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
    this.#trackingProblems.delete(repositoryId);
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

  /** The branches repo syncs recorded, by name; active ones only unless `includeDeleted`. */
  listTrackedBranches(
    id: string,
    options: TrackedBranchListOptions = {},
  ): Promise<TrackedBranch[]> {
    return this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      const parsed = parseInput(trackedBranchListOptionsSchema, options, "options");
      this.#requireRepository(repositoryId);
      // A rename wipes the rows in the same transaction, so none can be the old repo's.
      return readTrackedBranches(
        this.#database,
        repositoryId,
        parsed.includeDeleted === undefined ? {} : { includeDeleted: parsed.includeDeleted },
      );
    });
  }

  /**
   * A tracked branch's own commits since its recorded fork point, newest first (docs/04 §2), from
   * the mirror and the store with no network. Deleted branches too, while the mirror has their
   * commits. Rejects with NotFoundError for an unknown repo or `tracked branch`, or a `mirror` that
   * isn't synced from the repo's current remote, and with ChangeSetUnavailableError when the branch
   * has no usable boundary.
   */
  async getChangeSet(id: string, branch: string): Promise<ChangeSet> {
    const read = await this.#identityRead(id, branch, () => undefined);
    return this.#readIdentity(read, (request) => computeChangeSet(request));
  }

  /**
   * Which of a branch's change-set commits have reached `environment`, a global environment name
   * mapped through the repo's mapping, and how each matched (docs/04 §4 step 3). Uses the stored
   * PRs for squashes. Rejects as `getChangeSet` does, with an `environment` NotFoundError when the
   * environment doesn't exist or the repo has no branch for it, and with
   * EnvironmentBranchUnreadableError when that branch isn't in the mirror (`not-in-mirror`) or its
   * tip isn't a commit (`not-a-commit`).
   */
  async getBranchPresence(
    id: string,
    branch: string,
    environment: string,
  ): Promise<BranchPresence> {
    return (await this.getChangeSetWithPresence(id, branch, environment)).presence;
  }

  /**
   * `getChangeSet` and `getBranchPresence` from one read, so the presence is always about the change
   * set returned with it. Rejects as `getBranchPresence` does.
   */
  async getChangeSetWithPresence(
    id: string,
    branch: string,
    environment: string,
  ): Promise<ChangeSetWithPresence> {
    const read = await this.#identityRead(id, branch, (repository) =>
      this.#environmentBranch(repository, parseInput(entityIdSchema, environment, "environment")),
    );
    // A rename wipes the PR rows in the same transaction, so the stored ones are this repo's.
    return this.#readIdentity(read, async (request) => {
      const changeSet = await computeChangeSet(request);
      const presence = await findBranchPresence(
        {
          ...request,
          environment: read.extra.environment,
          environmentBranch: read.extra.branch,
        },
        changeSet,
      );
      return { changeSet, presence };
    });
  }

  /**
   * One sync of a repo (docs/05 "Refresh"): its mirror, then its tracked branches (docs/04 §1), then
   * its GitHub data, which reads commits from the mirror. Holds the mirror lock throughout, so a
   * second call waits, then syncs again. A mirror failure skips branch tracking but doesn't stop the
   * GitHub part; a tracking failure stops neither. Disabled repos are skipped with their PRs kept. The
   * GitHub part doesn't run while a rate limit is in force, a manual call included (GitHub penalises
   * retries); the mirror still fetches then.
   * Then groups every enabled repo once (`grouping`) and computes status once, applying auto `done`
   * (`status`); neither ever fails the sync.
   */
  async syncRepository(id: string, options: SyncRunOptions = {}): Promise<RepositorySyncRun> {
    const run = await this.#syncOneRepository(id, options);
    return { ...run, ...(await this.#groupAfterSync(options.signal)) };
  }

  /**
   * Every repo, one after another; one repo's failure is its result, never a rejection. Disabled ones
   * report `skipped`. Grouping and status run once after them all, and every run carries their results.
   * With `workspace`, only that workspace's repos sync; an unknown one rejects with a NotFoundError.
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
    if (results.length === 0) {
      return results;
    }
    const after = await this.#groupAfterSync(options.signal);
    return results.map((run) => ({ ...run, ...after }));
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

  /**
   * Features by number (docs/06 `list_features`), each with its members and repos. Archived ones only
   * with `state: 'archived'`. Rejects with a `repository` NotFoundError for an unknown `repo`.
   */
  listFeatures(filter: FeatureFilter = {}): Promise<FeatureSummary[]> {
    return this.#run(() =>
      this.#filteredFeatures(parseInput(featureFilterSchema, filter, "filter")),
    );
  }

  /**
   * One feature in full: members, link evidence, open suggestions, repos and its members' stored PRs.
   * `reference` is anything `findFeature` takes; it must name exactly one feature, else a `feature`
   * NotFoundError or, for a branch name in several repos, a ConflictError.
   */
  getFeature(reference: string): Promise<FeatureDetail> {
    return this.#run(() => {
      const feature = this.#requireFeature(
        parseInput(featureReferenceSchema, reference, "feature"),
      );
      const everyRepository = repositories.listRepositories(this.#database);
      const summary = this.#featureSummary(
        feature,
        everyRepository.map(({ id }) => id),
      );
      const pullRequests = everyRepository
        .filter(({ id }) => summary.members.some((member) => member.repositoryId === id))
        .flatMap((repository) =>
          this.#storedPullRequests(repository).filter(
            (pull) =>
              this.#isOwnHead(repository, pull) &&
              summary.members.some((member) =>
                sameBranch(member, { repositoryId: repository.id, branchName: pull.headRef }),
              ),
          ),
        )
        .toSorted((first, second) => second.updatedAt.localeCompare(first.updatedAt));
      return {
        ...summary,
        members: summary.members.map((member) => {
          const tracked = getTrackedBranch(this.#database, member.repositoryId, member.branchName);
          return {
            ...member,
            headSha: tracked?.headSha ?? null,
            deletedAt: tracked?.deletedAt ?? null,
          };
        }),
        evidence: listEvidence(this.#database, feature.id),
        suggestions: this.#openSuggestions().filter(
          (suggestion) =>
            suggestion.targetFeatureId === feature.id ||
            summary.members.some((member) => sameBranch(member, suggestion)),
        ),
        pullRequests,
      };
    });
  }

  /**
   * Resolves a reference to features (docs/06 `find_feature`): a feature id (a merged one gives its
   * survivor), `repo:branch`, a PR URL or `owner/repo#number`, or a bare branch name, which may be
   * in several repos: then every match is returned and `message` says so. Nothing found is an empty
   * answer; an unknown repo in `repo:branch` or a PR URL rejects with a `repository` NotFoundError.
   * With `scope.workspace`, a bare branch name is looked up in that workspace's repos only; the
   * other forms name one repo or a global feature id, so they read the same in every workspace.
   */
  findFeature(reference: string, scope: WorkspaceScope = {}): Promise<FeatureLookup> {
    return this.#run(() => {
      const wanted = parseInput(featureReferenceSchema, reference, "reference");
      const { workspace } = parseInput(workspaceScopeSchema, scope, "scope");
      const workspaceId =
        workspace === undefined ? undefined : this.#requireWorkspaceReference(workspace).id;
      return this.#lookUpFeature(wanted, workspaceId);
    });
  }

  /**
   * One workspace's active tracked branches in no feature (the default workspace's without
   * `scope`), with their open suggestions, by repo and name.
   */
  listUnassigned(scope: WorkspaceScope = {}): Promise<UnassignedBranch[]> {
    return this.#run(() => {
      const { workspaceId } = this.#readScope(parseInput(workspaceScopeSchema, scope, "scope"));
      const open = this.#openSuggestions();
      const inWorkspace = repositories
        .listRepositories(this.#database)
        .filter((repository) => repository.workspaceId === workspaceId);
      return inWorkspace.flatMap((repository) => {
        const placed = new Set(
          featureMembers
            .listRepositoryMembers(this.#database, repository.id)
            .map(({ branchName }) => branchName),
        );
        return readTrackedBranches(this.#database, repository.id)
          .filter(({ name }) => !placed.has(name))
          .map((branch) => ({
            branch,
            suggestions: open.filter((suggestion) =>
              sameBranch(suggestion, { repositoryId: repository.id, branchName: branch.name }),
            ),
          }));
      });
    });
  }

  /**
   * One workspace's open suggestions, oldest first; with `repo`, only those for its branches. The
   * workspace is the one named, else the repo's, else the default one.
   */
  listSuggestions(filter: SuggestionListFilter = {}): Promise<OpenSuggestion[]> {
    return this.#run(() => {
      const parsed = parseInput(suggestionListFilterSchema, filter, "filter");
      const { workspaceId, repository } = this.#readScope(parsed);
      const inWorkspace = new Set(
        repositories
          .listRepositories(this.#database)
          .filter((each) => each.workspaceId === workspaceId)
          .map(({ id }) => id),
      );
      return this.#openSuggestions().filter(
        ({ repositoryId }) =>
          inWorkspace.has(repositoryId) &&
          (repository === undefined || repositoryId === repository.id),
      );
    });
  }

  /**
   * A feature made by hand: its title and kind are manual, and each member (`repo:branch`, `main`
   * unless a role is given) is linked by hand, moving it from any other feature. Local only.
   */
  createFeature(input: FeatureInput): Promise<FeatureSummary> {
    return this.#run(() => {
      const parsed = parseInput(featureInputSchema, input);
      return inTransaction(this.#database, () => {
        const members = parsed.members ?? [];
        const writes = members.map((entry, i) =>
          this.#memberPlacement(entry.member, entry.role ?? "main", entry, `members.${i}.`),
        );
        writes.forEach((write, i) => {
          if (writes.findIndex((other) => sameBranch(other, write)) !== i) {
            throw new SettingsValidationError(
              `members.${i}.member`,
              "This branch is listed more than once",
            );
          }
        });
        const at = this.#dependencies.now();
        // The named workspace, else the first member's; a member from another one is refused.
        const workspaceId =
          parsed.workspaceId === undefined
            ? writes[0] === undefined
              ? workspaces.defaultWorkspaceId(this.#database)
              : this.#requireRepository(writes[0].repositoryId).workspaceId
            : this.#requireWorkspace(parsed.workspaceId).id;
        const feature = featureRecords.createFeature(
          this.#database,
          { source: "manual", title: parsed.title, kind: parsed.kind, workspaceId },
          at,
        );
        for (const write of writes) {
          featureMembers.setManualMember(this.#database, { ...write, featureId: feature.id }, at);
        }
        return this.#featureSummary(feature);
      });
    });
  }

  /** The user's edit: a title or kind given here is never changed by grouping again. */
  updateFeature(reference: string, edit: FeatureEdit): Promise<Feature> {
    return this.#run(() => {
      const featureReference = parseInput(featureReferenceSchema, reference, "feature");
      const parsed = parseInput(featureEditSchema, edit);
      if (Object.keys(parsed).length === 0) {
        throw new SettingsValidationError("", "Give at least one change");
      }
      return inTransaction(this.#database, () => {
        const feature = this.#requireFeature(featureReference);
        const { targetEnvironments } = parsed;
        if (targetEnvironments !== undefined && targetEnvironments !== "all") {
          const known = new Set(
            environments
              .listEnvironments(
                this.#database,
                workspaces.featureWorkspaceId(this.#database, feature.id),
              )
              .map(({ name }) => name),
          );
          targetEnvironments.forEach((name, i) => {
            if (!known.has(name)) {
              throw new SettingsValidationError(
                `targetEnvironments.${i}`,
                `There is no environment named ${quoteForMessage(name)}`,
              );
            }
          });
        }
        return (
          featureRecords.applyManualFeatureUpdate(
            this.#database,
            feature.id,
            parsed,
            this.#dependencies.now(),
          ) ?? this.#featureGone(featureReference)
        );
      });
    });
  }

  /**
   * Links a branch by hand (`repo:branch`), moving it from any other feature and forgetting an
   * unlink from this one. Rejects with ConflictError for an archived feature.
   */
  link(
    member: string,
    feature: string,
    role: MemberRole,
    options: MemberLinkOptions = {},
  ): Promise<FeatureMember> {
    return this.#run(() => {
      const memberReference = parseInput(memberReferenceSchema, member, "member");
      const featureReference = parseInput(featureReferenceSchema, feature, "feature");
      const parsedRole = parseInput(memberRoleInputSchema, role, "role");
      const parsedOptions = parseInput(memberLinkOptionsSchema, options);
      return inTransaction(this.#database, () => {
        const target = this.#requireFeature(featureReference);
        if (target.state === "archived") {
          throw new ConflictError(
            `${target.id} is archived; nothing is linked to an archived feature.`,
          );
        }
        const write = this.#memberPlacement(memberReference, parsedRole, parsedOptions, "");
        return featureMembers.setManualMember(
          this.#database,
          { ...write, featureId: target.id },
          this.#dependencies.now(),
        );
      });
    });
  }

  /**
   * Takes a branch out of a feature by hand. Remembered, so grouping never links them again; also
   * when the branch wasn't in it (`removed: false`).
   */
  unlink(member: string, feature: string): Promise<UnlinkResult> {
    return this.#run(() => {
      const memberReference = parseInput(memberReferenceSchema, member, "member");
      const featureReference = parseInput(featureReferenceSchema, feature, "feature");
      return inTransaction(this.#database, () => {
        const target = this.#requireFeature(featureReference);
        const { repository, branch } = this.#memberBranch(memberReference);
        const removed = featureMembers.unlinkManually(
          this.#database,
          { repositoryId: repository.id, branchName: branch.name },
          target.id,
          this.#dependencies.now(),
        );
        return {
          feature: featureRecords.getFeature(this.#database, target.id) ?? target,
          removed,
        };
      });
    });
  }

  /**
   * Links the suggested branch by hand, with the suggestion as manual evidence. Rejects with a
   * `suggestion` NotFoundError, or a ConflictError when it was already decided, its target is in no
   * feature or is archived, the branch was manually unlinked from that feature, or the user placed
   * the branch in another feature by hand since.
   */
  acceptSuggestion(id: number): Promise<AcceptedSuggestion> {
    return this.#run(() => {
      const suggestionId = parseInput(suggestionIdSchema, id, "id");
      return inTransaction(this.#database, () => {
        const suggestion = this.#requireOpenSuggestion(suggestionId);
        const branch = this.#branchLabel(suggestion);
        const targetId = this.#suggestionTargetFeature(suggestion);
        const target =
          targetId === undefined ? undefined : featureRecords.getFeature(this.#database, targetId);
        if (target?.state === "archived") {
          throw new ConflictError(
            `Suggestion ${suggestionId} links ${branch} to ${target.id}, which is archived.`,
          );
        }
        const current = featureMembers.getMember(
          this.#database,
          suggestion.repositoryId,
          suggestion.branchName,
        );
        if (current?.source === "manual" && current.featureId !== targetId) {
          throw new ConflictError(
            `${branch} was placed in ${current.featureId} by hand since this suggestion was made; link it by hand to move it.`,
          );
        }
        const result = groupingSuggestions.acceptSuggestion(
          this.#database,
          suggestionId,
          this.#dependencies.now(),
        );
        switch (result.outcome) {
          case "accepted":
            return { suggestion: result.suggestion, member: result.member };
          case "not-found":
            throw this.#suggestionNotFound(suggestionId);
          case "not-open":
            throw new ConflictError(
              `Suggestion ${suggestionId} was already ${result.suggestion.state}.`,
            );
          case "target-unplaced":
            throw new ConflictError(
              `Suggestion ${suggestionId} links ${branch} to a branch that is in no feature now; link it by hand instead.`,
            );
          case "manually-unlinked":
            throw new ConflictError(
              `${branch} was manually unlinked from ${targetId ?? "that feature"}; link it by hand to undo that.`,
            );
        }
      });
    });
  }

  /** Remembered: grouping never raises the same branch, target and kind again. */
  dismissSuggestion(id: number): Promise<GroupingSuggestion> {
    return this.#run(() => {
      const suggestionId = parseInput(suggestionIdSchema, id, "id");
      return inTransaction(this.#database, () => {
        this.#requireOpenSuggestion(suggestionId);
        const result = groupingSuggestions.dismissSuggestion(
          this.#database,
          suggestionId,
          this.#dependencies.now(),
        );
        if (result.outcome === "not-found") {
          throw this.#suggestionNotFound(suggestionId);
        }
        return result.suggestion;
      });
    });
  }

  /** Archiving an archived feature changes nothing. Grouping suggests rather than links into one. */
  archiveFeature(reference: string): Promise<Feature> {
    return this.#run(() => {
      const featureReference = parseInput(featureReferenceSchema, reference, "feature");
      return inTransaction(this.#database, () => {
        const feature = this.#requireFeature(featureReference);
        if (feature.state === "archived") {
          return feature;
        }
        return (
          featureRecords.archiveFeature(this.#database, feature.id, this.#dependencies.now()) ??
          this.#featureGone(featureReference)
        );
      });
    });
  }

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

  /** The workspace a feature belongs to, set when it was made (docs/03 "Workspace"). */
  getFeatureWorkspace(reference: string): Promise<Workspace> {
    return this.#run(() => {
      const feature = this.#requireFeature(
        parseInput(featureReferenceSchema, reference, "feature"),
      );
      // Found just above, in the same read, so the feature row and its workspace exist.
      return this.#requireWorkspace(
        workspaces.featureWorkspaceId(this.#database, feature.id) ?? "",
      );
    });
  }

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

  /**
   * A row per feature (docs/03 matrix): its summary and status, from the kept status when nothing
   * changed since (spec 007 decision 1). Filters as `listFeatures`, plus `status`, a row with at
   * least one cell of that status. Archived features only with `state: 'archived'`, with no status.
   * Local only: no GitHub call.
   */
  async getMatrix(filter: MatrixFilter = {}): Promise<MatrixRow[]> {
    const { parsed, summaries } = await this.#run(() => {
      const parsed = parseInput(matrixFilterSchema, filter, "filter");
      return { parsed, summaries: this.#filteredFeatures(parsed) };
    });
    return matrixRows(summaries, parsed, await this.#currentStatus());
  }

  /**
   * The matrix from the last status run's snapshot in the store (spec 023), filtered as
   * `getMatrix`, for a screen to show at once while `getMatrix` runs status. Features are read now,
   * statuses as of `asOf`, fitted to today's environments and enabled repos before filtering.
   * Never waits for a sync or a status run, and runs no git. Null before the first status run.
   * User only: an agent gets the current matrix.
   */
  getMatrixSnapshot(filter: MatrixFilter = {}): Promise<MatrixSnapshot | null> {
    return this.#run(() => {
      const parsed = parseInput(matrixFilterSchema, filter, "filter");
      const summaries = this.#filteredFeatures(parsed);
      const snapshot = readStatusSnapshot(this.#database);
      if (snapshot === undefined) {
        return null;
      }
      // Each feature is fitted to its own workspace's environments; the rows share one workspace.
      const environmentNames = new Map<string, string[]>();
      const namesFor = (workspaceId: string): string[] => {
        const names =
          environmentNames.get(workspaceId) ??
          environments.listEnvironments(this.#database, workspaceId).map(({ name }) => name);
        environmentNames.set(workspaceId, names);
        return names;
      };
      const enabled = new Set(
        repositories
          .listRepositories(this.#database)
          .filter((repository) => repository.enabled)
          .map(({ id }) => id),
      );
      const features = new Map(summaries.map((feature) => [feature.id, feature]));
      const statuses = snapshot.statuses.flatMap((status) => {
        const feature = features.get(status.featureId);
        return feature === undefined
          ? []
          : [fitSnapshotStatus(status, feature, namesFor(feature.workspaceId), enabled)];
      });
      return {
        rows: matrixRows(summaries, parsed, { statuses, lastActivityAt: snapshot.lastActivityAt }),
        asOf: snapshot.computedAt,
      };
    });
  }

  /**
   * Where one feature is, with its stacks and its copies' drift. `reference` is anything
   * `findFeature` takes. Rejects as `getFeature` does, and with ConflictError for an archived
   * feature, which has no status.
   */
  async getFeatureStatus(reference: string): Promise<FeatureStatusReport> {
    const feature = await this.#run(() => {
      const wanted = parseInput(featureReferenceSchema, reference, "feature");
      const found = this.#requireFeature(wanted);
      if (found.state === "archived") {
        throw new ConflictError(`${found.id} is archived; archived features have no status.`);
      }
      return this.#featureSummary(found);
    });
    const status = await this.#currentStatus();
    const found =
      status.statuses.find(({ featureId }) => featureId === feature.id) ??
      this.#featureGone(reference);
    return {
      feature,
      status: found,
      stackTrees: status.stackTrees.filter(({ featureId }) => featureId === feature.id),
      // A branch is in one feature at most, so its members name its copies.
      copyDrift: status.copyDrift.filter((drift) =>
        feature.members.some((member) =>
          sameBranch(member, { repositoryId: drift.repositoryId, branchName: drift.copyBranch }),
        ),
      ),
    };
  }

  /** docs/04 §7 for one workspace (the default without one), worst first. Local only. */
  async listNeedsAttention(scope: WorkspaceScope = {}): Promise<NeedsAttentionItem[]> {
    const { workspaceId } = await this.#run(() =>
      this.#readScope(parseInput(workspaceScopeSchema, scope, "scope")),
    );
    return (await this.#currentStatus()).workspaces[workspaceId]?.needsAttention ?? [];
  }

  /** How many items need attention in each workspace, in list order, for a count across them all. */
  async countNeedsAttention(): Promise<WorkspaceAttentionCount[]> {
    const status = await this.#currentStatus();
    const list = await this.#run(() => workspaces.listWorkspaces(this.#database));
    return list.map(({ id }) => ({
      workspaceId: id,
      count: status.workspaces[id]?.needsAttention.length ?? 0,
    }));
  }

  /**
   * Stale tracked branches (docs/04 §1) of one workspace, only listed: deleting them is M5. With
   * `repo` (a label or `owner/name`), only its branches; an unknown one rejects with a `repository`
   * NotFoundError. The workspace is the one named, else the repo's, else the default one.
   */
  async listCleanup(filter: CleanupFilter = {}): Promise<CleanupItem[]> {
    const { workspaceId, repository } = await this.#run(() =>
      this.#readScope(parseInput(cleanupFilterSchema, filter, "filter")),
    );
    const cleanup = (await this.#currentStatus()).workspaces[workspaceId]?.cleanup ?? [];
    return cleanup.filter(
      ({ repositoryId }) => repository === undefined || repositoryId === repository.id,
    );
  }

  // P4: checkBranchDeletions and listDeletedBranches (PT tracker-service.ts:2264-2414) come with
  // branch deletion.

  /**
   * Two environments side by side (docs/07 §4), on each feature's rolled-up cell, from the kept
   * status: no new git reads when it's current. Filters as `listFeatures`, without `state`;
   * archived features never count. An environment unknown in the workspace rejects with a
   * NotFoundError.
   */
  async compareEnvironments(
    environmentA: string,
    environmentB: string,
    filter: EnvironmentComparisonFilter = {},
  ): Promise<EnvironmentComparison> {
    const { pair, parsedFilter } = await this.#run(() => {
      const parsedPair = parseInput(environmentPairSchema, { environmentA, environmentB });
      const parsed = parseInput(environmentComparisonFilterSchema, filter, "filter");
      // Only the workspace's own environments: another workspace's `uat` is another branch.
      const { workspaceId } = this.#readScope(parsed);
      this.#requireEnvironment(parsedPair.environmentA, workspaceId);
      this.#requireEnvironment(parsedPair.environmentB, workspaceId);
      return { pair: parsedPair, parsedFilter: parsed };
    });
    const { statuses } = await this.#currentStatus();
    // Read after the status, so the features are never older than the cells they're paired with.
    const features = await this.#run(() => this.#filteredFeatures(parsedFilter));
    return compareFeatureCells({ ...pair, features, statuses });
  }

  /**
   * A "not yet" for one environment (docs/03 holds), so its gap reads `held`; a change already
   * there still reads `in`. Replaces a hold already there. The user's write path; local only.
   */
  setHold(reference: string, environment: string, note = ""): Promise<Feature> {
    return this.#run(() => {
      const featureReference = parseInput(featureReferenceSchema, reference, "feature");
      const name = parseInput(entityIdSchema, environment, "environment");
      const text = parseInput(holdNoteSchema, note, "note");
      return inTransaction(this.#database, () => {
        const feature = this.#requireFeature(featureReference);
        this.#requireEnvironment(name, workspaces.featureWorkspaceId(this.#database, feature.id));
        return (
          featureRecords.setFeatureHold(
            this.#database,
            feature.id,
            name,
            text,
            this.#dependencies.now(),
          ) ?? this.#featureGone(featureReference)
        );
      });
    });
  }

  /** Takes a hold away; `released: false` when there was none on that environment. Local only. */
  releaseHold(reference: string, environment: string): Promise<HoldReleaseResult> {
    return this.#run(() => {
      const featureReference = parseInput(featureReferenceSchema, reference, "feature");
      const name = parseInput(entityIdSchema, environment, "environment");
      return inTransaction(this.#database, () => {
        const feature = this.#requireFeature(featureReference);
        this.#requireEnvironment(name, workspaces.featureWorkspaceId(this.#database, feature.id));
        const released = feature.holds.some((hold) => hold.environment === name);
        const updated =
          featureRecords.releaseFeatureHold(
            this.#database,
            feature.id,
            name,
            this.#dependencies.now(),
          ) ?? this.#featureGone(featureReference);
        return { feature: updated, released };
      });
    });
  }

  // P4: approvals, plans, actions, conflicts and their events (PT tracker-service.ts:2488-2974).

  /** Any write through it moves the store generation, so the kept status is dropped. */
  #run<Result>(work: () => Result): Promise<Result> {
    return run(() => {
      if (this.#closed) {
        throw new ServiceClosedError();
      }
      const before = this.#changeCount();
      try {
        return work();
      } finally {
        if (this.#database.isOpen && this.#changeCount() !== before) {
          this.#invalidateStatus();
        }
      }
    });
  }

  /** Rows this connection has changed since it opened. Needs an open store. */
  #changeCount(): number {
    return Number(this.#database.prepare("SELECT total_changes() AS total").get()?.total);
  }

  /** Moves when another connection commits. Needs an open store. */
  #dataVersion(): number {
    return Number(this.#database.prepare("PRAGMA data_version").get()?.data_version);
  }

  #invalidateStatus(): void {
    this.#storeGeneration += 1;
    this.#keptStatus = undefined;
  }

  /** Nothing was written since the run began, and it's still the day it ran. Needs an open store. */
  #isCurrent(kept: KeptStatus): boolean {
    return (
      kept.generation === this.#storeGeneration &&
      kept.dataVersion === this.#dataVersion() &&
      kept.day === localDay(this.#dependencies.now())
    );
  }

  /** The kept status, if still current. Needs an open store. */
  #validStatus(): StatusResult | undefined {
    const kept = this.#keptStatus;
    return kept !== undefined && this.#isCurrent(kept) ? kept.result : undefined;
  }

  /** Keeps a run's result, unless the store moved while it ran. */
  #keepStatus(kept: KeptStatus): void {
    if (!this.#closed && this.#isCurrent(kept)) {
      this.#keptStatus = kept;
    }
  }

  /**
   * One status run over every enabled repo with the service's caches. Writes only the patch-id
   * cache, so the generation it read is still the store's unless something else wrote.
   */
  async #computeStatus(signal: AbortSignal | undefined): Promise<KeptStatus> {
    const generation = this.#storeGeneration;
    const dataVersion = await this.#run(() => this.#dataVersion());
    const gitVersion = await this.#gitVersion();
    const { mirrorsRoot } = this.#dependencies;
    const now = this.#dependencies.now();
    const result = await runStatus({
      database: this.#database,
      mirrorPathOf: (repositoryId) => mirrorPath(mirrorsRoot, repositoryId),
      gitVersion,
      platform: this.#dependencies.platform,
      now,
      changeSetCache: this.#changeSetCache,
      presenceCache: this.#presenceCache,
      reusedManualMembers: this.#reusedManualMembers,
      ...(signal === undefined ? {} : { signal }),
    });
    this.#assertOpen();
    this.#saveStatusSnapshot(now, result);
    return { generation, dataVersion, day: localDay(now), result };
  }

  /**
   * Keeps the run's matrix part for the next launch to show at once. Written outside `#run`, as the
   * patch-id cache is, since it changes no input to status. Runs are serialised by the grouping
   * queue, so an older run never overwrites a newer one.
   */
  #saveStatusSnapshot(computedAt: Date, result: StatusResult): void {
    if (!this.#dependencies.keepStatusSnapshot) {
      return;
    }
    try {
      writeStatusSnapshot(this.#database, {
        computedAt: computedAt.toISOString(),
        statuses: result.statuses,
        lastActivityAt: result.lastActivityAt,
      });
    } catch {
      // Only the next launch's first screen depends on it; the run's result stands either way.
    }
  }

  /**
   * The kept status, or a new run. Runs wait in the grouping queue, behind a sync's grouping and
   * status, so a read never races them over the caches; reads queued together share one run.
   */
  async #currentStatus(): Promise<StatusResult> {
    const kept = await this.#run(() => this.#validStatus());
    if (kept !== undefined) {
      return kept;
    }
    const current = this.#groupingQueue.then(async () => {
      const again = await this.#run(() => this.#validStatus());
      if (again !== undefined) {
        return again;
      }
      const computed = await this.#computeStatus(undefined);
      this.#keepStatus(computed);
      return computed.result;
    });
    this.#groupingQueue = current.catch(() => undefined);
    try {
      return await current;
    } catch (error) {
      if (this.#closed) {
        throw new ServiceClosedError();
      }
      throw error;
    }
  }

  /**
   * After grouping in a sync: one status run, then its auto `done` changes in one write, each only
   * if the feature still has the state the run saw (an archive in between wins), and none if the
   * store moved since the run began or the sync was cancelled meanwhile. Never rejects for
   * a status failure: that's the result, kept for `getSyncStatus` until a run succeeds.
   */
  async #statusAfterSync(signal: AbortSignal | undefined): Promise<StatusRunResult> {
    if (isAborted(signal)) {
      return { outcome: "skipped", message: cancelledSyncResult().message };
    }
    try {
      const computed = await this.#computeStatus(signal);
      const { result } = computed;
      const changes = await this.#run(() =>
        isAborted(signal)
          ? undefined
          : featureRecords.applyAutomaticStateChanges(
              this.#database,
              result.stateChanges,
              this.#dependencies.now(),
              // Members, PRs or settings may have moved since the run; the next sync retries.
              // A held mirror lock may be mid-write: tracking and GitHub move the generation only on release.
              () =>
                this.#mirrorLocks.size === 0 &&
                computed.generation === this.#storeGeneration &&
                computed.dataVersion === this.#dataVersion(),
            ),
      );
      if (changes === undefined) {
        return { outcome: "skipped", message: cancelledSyncResult().message };
      }
      this.#statusProblem = undefined;
      // A change written leaves cleanup and attention reading the old states, so only then is it stale.
      if (changes.applied.length === 0) {
        this.#keepStatus(computed);
      }
      return {
        outcome: "computed",
        counts: {
          features: result.counts.features,
          branches: result.counts.branches,
          unreadable: result.counts.unreadable,
          done: changes.applied.filter(({ to }) => to === "done").length,
          reopened: changes.applied.filter(({ to }) => to === "active").length,
          refused: changes.refused.length,
        },
      };
    } catch (error) {
      if (this.#closed) {
        throw new ServiceClosedError();
      }
      if (signal !== undefined && isAborted(signal) && error === signal.reason) {
        return { outcome: "skipped", message: cancelledSyncResult().message };
      }
      const message = errorMessage(error);
      this.#statusProblem = { message, at: this.#dependencies.now().toISOString() };
      return { outcome: "failed", message };
    }
  }

  /** Features as `listFeatures` filters them, in one workspace (`#readScope`). Needs an open store. */
  #filteredFeatures(parsed: FeatureFilter): FeatureSummary[] {
    const { workspaceId, repository } = this.#readScope(parsed);
    const text = parsed.text?.toLowerCase();
    const repositoryOrder = this.#repositoryOrder();
    return featureRecords
      .listFeatures(this.#database, { includeArchived: parsed.state === "archived" })
      .filter(
        (feature) =>
          feature.workspaceId === workspaceId &&
          (parsed.kind === undefined || feature.kind === parsed.kind) &&
          (parsed.state === undefined || feature.state === parsed.state),
      )
      .map((feature) => this.#featureSummary(feature, repositoryOrder))
      .filter(
        (summary) =>
          (repository === undefined || summary.repositoryIds.includes(repository.id)) &&
          (text === undefined ||
            [summary.id, summary.title, ...summary.members.map(({ branchName }) => branchName)]
              .map((value) => value.toLowerCase())
              .some((value) => value.includes(text))),
      );
  }

  /** Needs an open store. In the given workspace, else the default one. */
  #requireEnvironment(name: string, workspaceId?: string): void {
    if (
      !environments.listEnvironments(this.#database, workspaceId).some((each) => each.name === name)
    ) {
      throw new NotFoundError(
        "environment",
        name,
        `There is no environment named ${quoteForMessage(name)}.`,
      );
    }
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
      // A fetch, tracking and the GitHub engine write outside `#run`, and the mirror itself moved.
      this.#invalidateStatus();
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

  /** One grouping run and then one status run at a time, each after the one before has settled. */
  #groupAfterSync(signal: AbortSignal | undefined): Promise<AfterSync> {
    const current = this.#groupingQueue.then(async (): Promise<AfterSync> => {
      // Grouping writes outside `#run`; dropping the kept status first queues reads behind it.
      this.#invalidateStatus();
      const grouping = await this.#group(signal);
      return { grouping, status: await this.#statusAfterSync(signal) };
    });
    this.#groupingQueue = current.catch(() => undefined);
    return current;
  }

  /**
   * Groups every enabled repo (docs/04 §3). Mirrors are read without their locks, since grouping
   * spans repos; the write re-checks that no repo was renamed, re-pointed or cloned again meanwhile.
   * Never rejects for a grouping failure: that's the result, kept for `getSyncStatus` until a run
   * succeeds.
   */
  async #group(signal: AbortSignal | undefined): Promise<GroupingRunResult> {
    if (isAborted(signal)) {
      return { outcome: "skipped", message: cancelledSyncResult().message };
    }
    try {
      const gitVersion = await this.#gitVersion();
      const { plans, inputs } = await this.#run(() => ({
        plans: repositories
          .listRepositories(this.#database)
          .map((repository) => this.#groupingMirrorPlan(repository)),
        inputs: this.#groupingInputs(),
      }));
      const { mirrorsRoot, now } = this.#dependencies;
      const result = await runGrouping({
        database: this.#database,
        mirrorPathOf: (repositoryId) => mirrorPath(mirrorsRoot, repositoryId),
        gitVersion,
        platform: this.#dependencies.platform,
        at: now(),
        ...(signal === undefined ? {} : { signal }),
        changeSetCache: this.#changeSetCache,
        beforeWrite: () => {
          if (
            plans.some((plan) => this.#groupingMirrorChanged(plan)) ||
            !isDeepStrictEqual(inputs, this.#groupingInputs())
          ) {
            throw new GroupingRepositoryChangedError(GROUPING_REPOSITORY_CHANGED);
          }
        },
      });
      if (result.outcome === "skipped") {
        return { outcome: "skipped", message: GROUPING_REPOSITORY_CHANGED };
      }
      this.#groupingProblem = undefined;
      this.#lastGroupingRefusal = undefined;
      this.#reusedManualMembers = result.reusedManualMembers;
      return {
        outcome: "grouped",
        counts: result.counts,
        reusedManualMembers: result.reusedManualMembers,
      };
    } catch (error) {
      if (this.#closed) {
        throw new ServiceClosedError();
      }
      if (error instanceof GroupingRepositoryChangedError) {
        return { outcome: "skipped", message: error.message };
      }
      // A change the re-checks don't cover, refused by the store's own checks inside the write.
      if (error instanceof featureRecords.StoreRefusalError) {
        const refusal = displayText(error.message);
        // A second one in a row is no passing race, so it shows as a problem until a run groups.
        if (this.#lastGroupingRefusal !== undefined) {
          this.#lastGroupingRefusal = refusal;
          const message = `${GROUPING_STORE_REFUSED_AGAIN} The store said: ${refusal}`;
          this.#groupingProblem = { message, at: this.#dependencies.now().toISOString() };
          return { outcome: "failed", message };
        }
        this.#lastGroupingRefusal = refusal;
        return {
          outcome: "skipped",
          message: `${GROUPING_STORE_REFUSED} The store said: ${refusal}`,
        };
      }
      if (signal !== undefined && isAborted(signal) && error === signal.reason) {
        return { outcome: "skipped", message: cancelledSyncResult().message };
      }
      const message = errorMessage(error);
      this.#lastGroupingRefusal = undefined;
      this.#groupingProblem = { message, at: this.#dependencies.now().toISOString() };
      return { outcome: "failed", message };
    }
  }

  /** Needs an open store. */
  #groupingMirrorPlan(repository: Repository): GroupingMirrorPlan {
    const profile = accountProfiles.getAccountProfile(this.#database, repository.accountProfileId);
    return {
      repository,
      remoteUrl: profile === undefined ? undefined : this.#mirrorRemoteUrl(repository, profile),
      createdAt: getMirrorState(this.#database, repository.id)?.createdAt,
    };
  }

  /** Every workspace's environment list and the app settings grouping reads. Needs an open store. */
  #groupingInputs(): {
    environments: Array<{
      workspaceId: string;
      names: Array<{ name: string; order: number | undefined }>;
    }>;
    settings: ReturnType<typeof groupingSettingsOf>;
  } {
    return {
      // Grouping never reads the colour, so recolouring mid-run is no change.
      environments: workspaces.listWorkspaces(this.#database).map(({ id }) => ({
        workspaceId: id,
        names: environments
          .listEnvironments(this.#database, id)
          .map(({ name, order }) => ({ name, order })),
      })),
      settings: groupingSettingsOf(readAppSettings(this.#database)),
    };
  }

  /** Needs an open store. A repo added since isn't in the snapshot grouping read, so it's no change. */
  #groupingMirrorChanged({ repository, remoteUrl, createdAt }: GroupingMirrorPlan): boolean {
    const current = repositories.getRepository(this.#database, repository.id);
    if (
      current?.enabled !== repository.enabled ||
      !isDeepStrictEqual(current.environments, repository.environments)
    ) {
      return true;
    }
    // A same-remote re-clone keeps the remote, so only the clone time tells.
    return (
      (remoteUrl !== undefined && this.#repositoryChange(repository, remoteUrl) !== undefined) ||
      (remoteUrl === undefined &&
        (!sameText(current.owner, repository.owner) || !sameText(current.name, repository.name))) ||
      this.#recloningMirrors.has(repository.id) ||
      getMirrorState(this.#database, repository.id)?.createdAt !== createdAt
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

  /** A fork's PR names a branch of the fork, not of this repo, even when the names match. */
  #isOwnHead(repository: Repository, pull: PullRequest): boolean {
    return (
      pull.headRepositoryFullName !== null &&
      sameText(pull.headRepositoryFullName, `${repository.owner}/${repository.name}`)
    );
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

  /** Every repo id in the repo list's order. Needs an open store. */
  #repositoryOrder(): string[] {
    return repositories.listRepositories(this.#database).map(({ id }) => id);
  }

  /** `repositoryOrder` once per read, not once per feature. Needs an open store. */
  #featureSummary(
    feature: Feature,
    repositoryOrder: readonly string[] = this.#repositoryOrder(),
  ): FeatureSummary {
    const members = featureMembers.listMembers(this.#database, feature.id);
    const spanned = new Set([
      ...members.map(({ repositoryId }) => repositoryId),
      ...feature.extraRepositoryIds,
    ]);
    const repositoryIds = repositoryOrder.filter((id) => spanned.has(id));
    return { ...feature, members, repositoryIds };
  }

  /** Needs an open store. */
  #openSuggestions(): OpenSuggestion[] {
    return groupingSuggestions
      .listSuggestions(this.#database, { state: "open" })
      .map((suggestion) => ({
        ...suggestion,
        targetFeatureId: this.#suggestionTargetFeature(suggestion) ?? null,
      }));
  }

  /** The feature a suggestion would link into right now. Needs an open store. */
  #suggestionTargetFeature({ target }: GroupingSuggestion): string | undefined {
    return groupingSuggestions.targetFeatureId(this.#database, target);
  }

  /** A tracked branch or a feature member. Needs an open store. */
  #hasBranch(repositoryId: string, branchName: string): boolean {
    return (
      getTrackedBranch(this.#database, repositoryId, branchName) !== undefined ||
      featureMembers.getMember(this.#database, repositoryId, branchName) !== undefined
    );
  }

  /** A branch match with the feature it's in now. Needs an open store. */
  #branchMatch(repositoryId: string, branchName: string): FeatureBranchMatch {
    return {
      repositoryId,
      branchName,
      featureId:
        featureMembers.getMember(this.#database, repositoryId, branchName)?.featureId ?? null,
    };
  }

  /** Needs an open store. */
  #lookupAnswer(
    matchedBy: FeatureLookup["matchedBy"],
    branches: FeatureBranchMatch[],
    message?: string,
  ): FeatureLookup {
    const ids = [
      ...new Set(branches.flatMap(({ featureId }) => (featureId === null ? [] : [featureId]))),
    ];
    const repositoryOrder = this.#repositoryOrder();
    const features = ids.flatMap((id) => {
      const feature = featureRecords.getFeature(this.#database, id);
      return feature === undefined ? [] : [this.#featureSummary(feature, repositoryOrder)];
    });
    return { matchedBy, features, branches, ...(message === undefined ? {} : { message }) };
  }

  /**
   * `findFeature`'s answer; with `workspaceId`, bare branch names are searched in its repos only.
   * Needs an open store.
   */
  #lookUpFeature(reference: string, workspaceId?: string): FeatureLookup {
    const searched = (): Repository[] =>
      repositories
        .listRepositories(this.#database)
        .filter(
          (repository) => workspaceId === undefined || repository.workspaceId === workspaceId,
        );
    const featureNumber = FEATURE_ID_PATTERN.exec(reference)?.[1];
    if (featureNumber !== undefined) {
      // By number, so F-1, F-0001 and F-00001 all name F-0001.
      const wanted = featureRecords.formatFeatureId(Number(featureNumber));
      const feature = featureRecords.getFeature(this.#database, wanted);
      const shadowed = searched()
        .filter(({ id }) => this.#hasBranch(id, reference))
        .map(({ label }) => `${label}:${reference}`);
      if (feature === undefined && shadowed.length === 0) {
        return { matchedBy: "feature-id", features: [], branches: [] };
      }
      // With no such feature, a branch named like a feature id is read by its bare name below.
      if (feature !== undefined) {
        const notes = [
          ...(feature.id === wanted ? [] : [`${wanted} was merged into ${feature.id}.`]),
          ...(shadowed.length === 0
            ? []
            : [
                `A branch is also named ${quoteForMessage(reference)}; use ${shadowed.join(" or ")} to look it up.`,
              ]),
        ];
        return {
          matchedBy: "feature-id",
          features: [this.#featureSummary(feature)],
          branches: [],
          ...(notes.length === 0 ? {} : { message: notes.join(" ") }),
        };
      }
    }
    const url = PULL_REQUEST_URL_PATTERN.exec(reference);
    if (url !== null) {
      const [, owner = "", name = "", number = ""] = url;
      const repository = repositories.findRepositoryByOwnerAndName(this.#database, owner, name);
      if (repository === undefined) {
        throw new NotFoundError(
          "repository",
          `${owner}/${name}`,
          `No repository named ${quoteForMessage(`${owner}/${name}`)} is tracked.`,
        );
      }
      return this.#lookUpPullRequest(repository, Number(number));
    }
    // Else `https://host/x` would read as repo "https" and branch "//host/x".
    if (reference.includes("://")) {
      throw new SettingsValidationError(
        "",
        `${quoteForMessage(reference)} looks like a URL, not a supported reference; use a GitHub PR URL, a feature id, repo:branch, owner/repo#number or a branch name.`,
      );
    }
    const short = PULL_REQUEST_SHORT_PATTERN.exec(reference);
    if (short !== null) {
      const [, owner = "", name = "", number = ""] = short;
      const repository = repositories.findRepositoryByOwnerAndName(this.#database, owner, name);
      // Else it may be a branch name with a "#" in it.
      if (repository !== undefined) {
        return this.#lookUpPullRequest(repository, Number(number));
      }
    }
    if (reference.includes(":")) {
      const { repository: repositoryReference, branch } = splitMemberReference(reference);
      const repository = this.#requireRepositoryReference(repositoryReference);
      if (!this.#hasBranch(repository.id, branch)) {
        return this.#lookupAnswer(
          "repo-branch",
          [],
          `${repository.label} has no tracked branch ${quoteForMessage(branch)}.`,
        );
      }
      const match = this.#branchMatch(repository.id, branch);
      return this.#lookupAnswer(
        "repo-branch",
        [match],
        match.featureId === null
          ? `${repository.label}:${quoteForMessage(branch)} is in no feature.`
          : undefined,
      );
    }
    const everyRepository = searched();
    const matches = everyRepository
      .filter(({ id }) => this.#hasBranch(id, reference))
      .map(({ id }) => this.#branchMatch(id, reference));
    const labels = everyRepository
      .filter(({ id }) => matches.some((match) => match.repositoryId === id))
      .map(({ label }) => label);
    let message: string | undefined;
    if (matches.length === 0) {
      message = `No feature, PR or tracked branch matches ${quoteForMessage(reference)}.`;
    } else if (matches.length > 1) {
      message = `Branch ${quoteForMessage(reference)} is in ${matches.length} repositories (${labels.join(", ")}); use repo:branch to pick one.`;
    } else if (matches[0]?.featureId === null) {
      message = `${labels[0] ?? ""}:${quoteForMessage(reference)} is in no feature.`;
    }
    return this.#lookupAnswer("branch-name", matches, message);
  }

  /** The feature of a stored PR's head branch. Needs an open store. */
  #lookUpPullRequest(repository: Repository, number: number): FeatureLookup {
    const pull = this.#storedPullRequests(repository).find((stored) => stored.number === number);
    const fullName = `${repository.owner}/${repository.name}`;
    if (pull === undefined) {
      return this.#lookupAnswer(
        "pull-request",
        [],
        `PR #${number} of ${fullName} isn't stored; a sync stores it once it's in the sync window.`,
      );
    }
    if (!this.#isOwnHead(repository, pull)) {
      return this.#lookupAnswer(
        "pull-request",
        [],
        `PR #${number} of ${fullName} comes from a fork, so its branch isn't tracked here.`,
      );
    }
    const match = this.#branchMatch(repository.id, pull.headRef);
    return this.#lookupAnswer(
      "pull-request",
      [match],
      match.featureId === null
        ? `PR #${number} of ${fullName} has branch ${quoteForMessage(pull.headRef)}, which is in no feature.`
        : undefined,
    );
  }

  /**
   * The one feature a reference names; else a `feature` NotFoundError, or a ConflictError for a
   * branch name in several repos. Needs an open store.
   */
  #requireFeature(reference: string): Feature {
    const lookup = this.#lookUpFeature(reference);
    const [feature] = lookup.features;
    if (lookup.matchedBy === "branch-name" && lookup.branches.length > 1) {
      throw new ConflictError(lookup.message ?? `${quoteForMessage(reference)} is ambiguous.`);
    }
    return feature ?? this.#featureGone(reference, lookup.message);
  }

  #featureGone(reference: string, message?: string): never {
    throw new NotFoundError(
      "feature",
      reference,
      message ?? `No feature matches ${quoteForMessage(reference)}.`,
    );
  }

  /** A member reference's repo and tracked branch, deleted ones included. Needs an open store. */
  #memberBranch(reference: string): { repository: Repository; branch: TrackedBranch } {
    const { repository: repositoryReference, branch: branchName } = splitMemberReference(reference);
    const repository = this.#requireRepositoryReference(repositoryReference);
    return { repository, branch: this.#requireTrackedBranch(repository, branchName) };
  }

  /** Needs an open store. */
  #requireTrackedBranch(repository: Repository, branchName: string): TrackedBranch {
    const branch = getTrackedBranch(this.#database, repository.id, branchName);
    if (branch === undefined) {
      throw new NotFoundError(
        "tracked branch",
        branchName,
        `${repository.label} has no tracked branch ${quoteForMessage(branchName)}; environment and excluded branches aren't tracked, and a new branch needs a sync first.`,
      );
    }
    return branch;
  }

  /**
   * Where a manual link puts a branch, checked so a refusal names the field: the role's fields, and
   * that the parent, source and environment exist. `field` prefixes the field names. Needs an open
   * store.
   */
  #memberPlacement(
    reference: string,
    role: MemberRole,
    options: MemberLinkOptions,
    field: string,
  ): Omit<MemberWrite, "featureId"> {
    const { repository, branch } = this.#memberBranch(reference);
    const { parent, forEnvironment, source } = options;
    const refuse = (name: string, message: string): never => {
      throw new SettingsValidationError(`${field}${name}`, message);
    };
    if (role === "stack" && parent === undefined) {
      refuse("parent", "A stack member needs the branch it builds on");
    }
    if (role !== "stack" && parent !== undefined) {
      refuse("parent", "Only a stack member has a parent branch");
    }
    if (role !== "env-copy" && forEnvironment !== undefined) {
      refuse("forEnvironment", "Only an env-copy member is made for an environment");
    }
    if (role !== "env-copy" && source !== undefined) {
      refuse("source", "Only an env-copy member copies a branch");
    }
    for (const [name, other] of [
      ["parent", parent],
      ["source", source],
    ] as const) {
      if (other === branch.name) {
        refuse(name, "A branch can't build on or copy itself");
      }
      if (other !== undefined) {
        this.#requireTrackedBranch(repository, other);
      }
    }
    if (
      forEnvironment !== undefined &&
      !environments
        .listEnvironments(this.#database, repository.workspaceId)
        .some(({ name }) => name === forEnvironment)
    ) {
      throw new NotFoundError(
        "environment",
        forEnvironment,
        `There is no environment named ${quoteForMessage(forEnvironment)}.`,
      );
    }
    return {
      repositoryId: repository.id,
      branchName: branch.name,
      role,
      forEnvironment: forEnvironment ?? null,
      sourceBranch: source ?? null,
      parentBranch: parent ?? null,
    };
  }

  /** `label:branch` for messages, the branch quoted. Needs an open store. */
  #branchLabel(branch: { repositoryId: string; branchName: string }): string {
    const label =
      repositories.getRepository(this.#database, branch.repositoryId)?.label ?? branch.repositoryId;
    return `${label}:${quoteForMessage(branch.branchName)}`;
  }

  /** Needs an open store. */
  #requireOpenSuggestion(id: number): GroupingSuggestion {
    const suggestion = groupingSuggestions.getSuggestion(this.#database, id);
    if (suggestion === undefined) {
      throw this.#suggestionNotFound(id);
    }
    if (suggestion.state !== "open") {
      throw new ConflictError(`Suggestion ${id} was already ${suggestion.state}.`);
    }
    return suggestion;
  }

  #suggestionNotFound(id: number): NotFoundError {
    return new NotFoundError("suggestion", String(id), `No suggestion ${id}.`);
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
      : await this.#trackBranches(repositoryId, mirror, signal);
    const github = isAborted(signal)
      ? cancelledSyncResult()
      : await this.#syncGitHub(repositoryId, signal);
    return toSyncRun(repositoryId, mirror, tracking, github);
  }

  /**
   * Records the repo's branches from the mirror just fetched. Needs the repo's mirror lock. Never
   * rejects for a tracking failure: that's the result, and the sync goes on. Not part of
   * `syncRepositoryMirror`, which stays a plain fetch.
   */
  async #trackBranches(
    repositoryId: string,
    mirror: MirrorSyncResult,
    signal: AbortSignal | undefined,
  ): Promise<BranchTrackingResult> {
    if (mirror.outcome === "failed") {
      return { outcome: "skipped", message: "Branches were not tracked: the mirror fetch failed." };
    }
    if (mirror.outcome === "skipped") {
      return {
        outcome: "skipped",
        message: `Branches were not tracked: ${mirror.message ?? "the mirror was not fetched."}`,
      };
    }
    const plan = await this.#run((): TrackingPlan => {
      const repository = this.#requireRepository(repositoryId);
      return {
        repository,
        remoteUrl: this.#mirrorRemoteUrl(repository),
        mirrorRemoteUrl: getMirrorState(this.#database, repositoryId)?.remoteUrl,
        exclusions: readAppSettings(this.#database).branchExclusions,
      };
    });
    const changedMessage = (change: RepositoryChange): string =>
      change === "renamed"
        ? `${plan.repository.owner}/${plan.repository.name} was renamed while its branches were being tracked. Nothing was stored; the next sync tracks the new name.`
        : change === "remote"
          ? `The remote of ${plan.repository.label} changed while its branches were being tracked. Nothing was stored; the next sync fetches the new remote and tracks it.`
          : `${plan.repository.label} was removed while its branches were being tracked. Nothing was stored.`;
    if (plan.mirrorRemoteUrl !== plan.remoteUrl) {
      return { outcome: "skipped", message: changedMessage("remote") };
    }
    try {
      const gitVersion = await this.#gitVersion();
      const result = await trackRepositoryBranches({
        database: this.#database,
        repositoryId,
        mirrorPath: mirrorPath(this.#dependencies.mirrorsRoot, repositoryId),
        environmentBranches: plan.repository.environments.map(({ branch }) => branch),
        exclusions: plan.exclusions,
        gitVersion,
        at: this.#dependencies.now(),
        platform: this.#dependencies.platform,
        signal,
        // Inside the write, as the GitHub sync does: a rename's wipe can't be undone by old rows.
        beforeWrite: () => {
          const change = this.#repositoryChange(plan.repository, plan.remoteUrl);
          if (change !== undefined) {
            throw new TrackingRepositoryChangedError(changedMessage(change));
          }
        },
      });
      this.#trackingProblems.delete(repositoryId);
      return {
        outcome: "tracked",
        counts: {
          tracked: result.tracked,
          markedDeleted: result.markedDeleted,
          unreadable: result.unreadable.length,
        },
      };
    } catch (error) {
      if (this.#closed) {
        throw new ServiceClosedError();
      }
      if (error instanceof TrackingRepositoryChangedError) {
        return { outcome: "skipped", message: error.message };
      }
      if (signal !== undefined && isAborted(signal) && error === signal.reason) {
        return { outcome: "skipped", message: cancelledSyncResult().message };
      }
      const message = errorMessage(error);
      await this.#run(() => {
        // Removed during the run: an entry now would outlive the repo.
        if (repositories.getRepository(this.#database, repositoryId) !== undefined) {
          this.#trackingProblems.set(repositoryId, {
            owner: plan.repository.owner,
            name: plan.repository.name,
            message,
            at: this.#dependencies.now().toISOString(),
          });
        }
      });
      return { outcome: "failed", message };
    }
  }

  /** The installed git's version, read on each call: it keys the patch-id cache. */
  async #gitVersion(): Promise<string> {
    const version = parseGitVersion(
      await runGit(["--version"], { platform: this.#dependencies.platform }),
    );
    if (version === null) {
      throw new Error("Could not read the installed git version.");
    }
    return version;
  }

  /** How the stored repo differs from `repository` and the remote read with it. Needs an open store. */
  #repositoryChange(repository: Repository, remoteUrl: string): RepositoryChange | undefined {
    const current = repositories.getRepository(this.#database, repository.id);
    if (current === undefined) {
      return "removed";
    }
    if (!sameText(current.owner, repository.owner) || !sameText(current.name, repository.name)) {
      return "renamed";
    }
    const profile = accountProfiles.getAccountProfile(this.#database, current.accountProfileId);
    return profile === undefined || this.#mirrorRemoteUrl(current, profile) !== remoteUrl
      ? "remote"
      : undefined;
  }

  /** The store side of a change-set read; `resolve` adds what else it needs from the repo. */
  async #identityRead<Extra>(
    id: string,
    branch: string,
    resolve: (repository: Repository) => Extra,
  ): Promise<IdentityRead<Extra>> {
    return this.#run(() => {
      const repositoryId = parseInput(entityIdSchema, id, "id");
      const branchName = parseInput(trackedBranchNameSchema, branch, "branch");
      const repository = this.#requireRepository(repositoryId);
      const extra = resolve(repository);
      const tracked = getTrackedBranch(this.#database, repositoryId, branchName);
      if (tracked === undefined) {
        throw new NotFoundError(
          "tracked branch",
          branchName,
          `${repository.label} has no tracked branch ${quoteForMessage(branchName)}; environment and excluded branches aren't tracked, and a new branch needs a sync first.`,
        );
      }
      return { mirror: this.#mirrorReadPlan(repository), tracked, extra };
    });
  }

  /**
   * Runs a change-set read on the mirror. Without the mirror lock: another core reads from its own
   * process anyway (a daemon hand-over), git reads are safe beside a fetch, and the patch-id cache
   * it writes is keyed by SHA. What a sync can do mid-read (re-clone, rename, remote change, removal) is caught here.
   */
  async #readIdentity<Extra, Result>(
    { mirror, tracked }: IdentityRead<Extra>,
    work: (request: ChangeSetRequest) => Promise<Result>,
  ): Promise<Result> {
    const { repository } = mirror;
    try {
      const gitVersion = await this.#gitVersion();
      const result = await this.#readFromMirror(mirror, () =>
        work({
          database: this.#database,
          mirrorPath: mirror.path,
          repositoryId: repository.id,
          branch: tracked.name,
          headSha: tracked.headSha,
          forkPointSha: tracked.forkPointSha,
          environmentBranches: repository.environments.map(({ branch }) => branch),
          gitVersion,
          at: this.#dependencies.now(),
          platform: this.#dependencies.platform,
        }),
      );
      await this.#assertMirrorUnchanged(mirror);
      return result;
    } catch (error) {
      if (this.#closed) {
        throw new ServiceClosedError();
      }
      // A failure caused by a sync mid-read (a cache write's foreign key, a half re-cloned mirror)
      // says what really happened.
      if (!(error instanceof NotFoundError && error.entity === "repository")) {
        await this.#assertMirrorUnchanged(mirror);
      }
      throw error;
    }
  }

  /**
   * Rejects when the repo or its mirror moved on since `plan` was taken: removed (`repository`), or
   * renamed, re-pointed, re-cloned or re-fetched (`mirror`, out of date).
   */
  async #assertMirrorUnchanged({ repository, remoteUrl, state }: MirrorReadPlan): Promise<void> {
    const outcome = await this.#run(() => {
      const change = this.#repositoryChange(repository, remoteUrl);
      if (change !== undefined) {
        return change;
      }
      const current = getMirrorState(this.#database, repository.id);
      // A same-remote re-clone keeps the remote, so only the clone and fetch times tell.
      return this.#recloningMirrors.has(repository.id) ||
        current?.createdAt !== state?.createdAt ||
        current?.lastSuccessAt !== state?.lastSuccessAt
        ? "mirror"
        : undefined;
    });
    if (outcome === "removed") {
      throw new NotFoundError("repository", repository.id);
    }
    if (outcome !== undefined) {
      throw this.#mirrorOutOfDate(repository);
    }
  }

  /** Needs an open store. */
  #environmentBranch(repository: Repository, environment: string): RepoEnvironmentBranch {
    if (
      !environments
        .listEnvironments(this.#database, repository.workspaceId)
        .some(({ name }) => name === environment)
    ) {
      throw new NotFoundError(
        "environment",
        environment,
        `There is no environment named ${quoteForMessage(environment)}.`,
      );
    }
    const mapped = repository.environments.find((entry) => entry.environment === environment);
    if (mapped === undefined) {
      throw new NotFoundError(
        "environment",
        environment,
        `${repository.label} has no ${environment} environment; map it to a branch in the repo's settings.`,
      );
    }
    return mapped;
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
      if (error instanceof CommitReadError && !(await isCurrent().catch(() => false))) {
        this.#assertOpen();
        throw this.#mirrorOutOfDate(repository);
      }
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
    const tracking = this.#trackingProblems.get(repository.id);
    // A failure for an older owner/name was about another repo's branches.
    const trackingProblem =
      tracking !== undefined &&
      sameText(tracking.owner, repository.owner) &&
      sameText(tracking.name, repository.name)
        ? { message: tracking.message, at: tracking.at }
        : undefined;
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
      ...(trackingProblem === undefined ? {} : { trackingProblem }),
      ...(this.#groupingProblem === undefined
        ? {}
        : { groupingProblem: { ...this.#groupingProblem } }),
      ...(this.#statusProblem === undefined ? {} : { statusProblem: { ...this.#statusProblem } }),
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
