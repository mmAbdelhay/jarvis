/** Bad input for a settings change. `field` is the dot path of the offending value, e.g. `environments.1.branch`. */
export class SettingsValidationError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(field === "" ? message : `${field}: ${message}`);
    this.name = "SettingsValidationError";
    this.field = field;
  }
}

export type NotFoundEntity =
  | "account profile"
  | "workspace"
  | "repository"
  | "environment"
  | "mirror"
  | "tracked branch"
  | "feature"
  | "suggestion"
  | "action plan"
  | "action"
  | "action kind";

export class NotFoundError extends Error {
  readonly entity: NotFoundEntity;
  readonly id: string;

  /** `id` is whatever was looked up: an id, or a label for the find methods. */
  constructor(entity: NotFoundEntity, id: string, message = `No ${entity} with id "${id}".`) {
    super(message);
    this.name = "NotFoundError";
    this.entity = entity;
    this.id = id;
  }
}

/** The change clashes with stored data: a duplicate, or removing something still in use. */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

/** A `TrackerService` method was called after `close()`. */
export class ServiceClosedError extends Error {
  constructor() {
    super("The tracker service is closed.");
    this.name = "ServiceClosedError";
  }
}

/** `TrackerService.open` with `createIfMissing: false` found no store file at `path`. */
export class StoreNotFoundError extends Error {
  readonly path: string;

  constructor(path: string) {
    super(`No tracker store at ${path}.`);
    this.name = "StoreNotFoundError";
    this.path = path;
  }
}

export type GhErrorKind =
  | "not-installed"
  | "too-old"
  | "not-logged-in"
  | "unexpected-output"
  | "failed";

/** A `gh` call failed. Messages never include gh's stdout, which can hold a token. */
export class GhError extends Error {
  readonly kind: GhErrorKind;

  constructor(kind: GhErrorKind, message: string) {
    super(message);
    this.name = "GhError";
    this.kind = kind;
  }
}

export type TokenUnavailableReason = "no-secret-store" | "no-token" | "unreadable";

/** A profile's token can't be read here: no secret store (e.g. the CLI), nothing stored, or the store failed. */
export class TokenUnavailableError extends Error {
  readonly reason: TokenUnavailableReason;
  readonly profileId: string;

  constructor(reason: TokenUnavailableReason, profileId: string, message: string) {
    super(message);
    this.name = "TokenUnavailableError";
    this.reason = reason;
    this.profileId = profileId;
  }
}

/**
 * Why a branch has no change set. Never answered with its whole history instead.
 * - `no-boundary`: no fork point is recorded (no environment line was reached).
 * - `head-missing`: the mirror doesn't have the head commit.
 * - `boundary-off-line`: the fork point isn't on the head's first-parent line, or isn't in the mirror.
 * - `resolution-failed`: a merge's resolution couldn't be read, so the change set would be short.
 */
export type ChangeSetUnavailableReason =
  | "no-boundary"
  | "head-missing"
  | "boundary-off-line"
  | "resolution-failed";

export class ChangeSetUnavailableError extends Error {
  readonly reason: ChangeSetUnavailableReason;
  readonly repositoryId: string;
  readonly branch: string;

  constructor(
    reason: ChangeSetUnavailableReason,
    repositoryId: string,
    branch: string,
    options: { cause?: unknown } = {},
  ) {
    super(`No change set for branch ${quoteForMessage(branch)}: ${reason}.`, options);
    this.name = "ChangeSetUnavailableError";
    this.reason = reason;
    this.repositoryId = repositoryId;
    this.branch = branch;
  }
}

// JSON escapes only C0 controls; DEL and C1 (a terminal reads `\u009b` as an escape) need it too.
export const quoteForMessage = (text: string): string =>
  JSON.stringify(text).replace(
    /\p{Cc}/gu,
    (character) => `\\u${(character.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
  );

/**
 * Why an environment branch can't be read.
 * - `not-a-commit`: its tip isn't a readable commit.
 * - `not-in-mirror`: the mirror has no branch of that name, so the mapping is likely wrong.
 */
export type EnvironmentBranchUnreadableReason = "not-a-commit" | "not-in-mirror";

/**
 * An environment branch can't be read. Fails the repo's tracking run: fork points derived without
 * that line could move wrongly.
 */
export class EnvironmentBranchUnreadableError extends Error {
  readonly reason: EnvironmentBranchUnreadableReason;
  readonly repositoryId: string;
  /** Raw, as listed; the message holds it escaped. */
  readonly branch: string;

  constructor(
    repositoryId: string,
    branch: string,
    {
      reason = "not-a-commit",
      ...options
    }: { cause?: unknown; reason?: EnvironmentBranchUnreadableReason } = {},
  ) {
    super(
      reason === "not-in-mirror"
        ? `Environment branch ${quoteForMessage(branch)} is not in the mirror; check the repo's environment mapping.`
        : `Environment branch ${quoteForMessage(branch)} does not point to a readable commit.`,
      options,
    );
    this.name = "EnvironmentBranchUnreadableError";
    this.reason = reason;
    this.repositoryId = repositoryId;
    this.branch = branch;
  }
}

// SQLite extended result codes (sqlite.org/rescode.html); node:sqlite puts them on `errcode`.
const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;
const SQLITE_CONSTRAINT_UNIQUE = 2067;
const SQLITE_CONSTRAINT_FOREIGNKEY = 787;
// Mapped as "in use" because SQLite reports ON DELETE RESTRICT with this code; a future trigger RAISE(ABORT) would map the same.
const SQLITE_CONSTRAINT_TRIGGER = 1811;

const sqliteErrorCode = (error: unknown): number | undefined => {
  if (!(error instanceof Error) || !("errcode" in error)) {
    return undefined;
  }
  return typeof error.errcode === "number" ? error.errcode : undefined;
};

export interface ConflictMessages {
  /** For unique / primary-key violations. */
  exists?: string;
  /** For foreign-key violations, e.g. deleting a row another row still points at. */
  inUse?: string;
}

/** Turns a SQLite constraint error into a ConflictError; anything else is returned unchanged. */
export const toConflictError = (error: unknown, messages: ConflictMessages): unknown => {
  const code = sqliteErrorCode(error);
  if (
    messages.exists !== undefined &&
    (code === SQLITE_CONSTRAINT_UNIQUE || code === SQLITE_CONSTRAINT_PRIMARYKEY)
  ) {
    return new ConflictError(messages.exists);
  }
  if (
    messages.inUse !== undefined &&
    (code === SQLITE_CONSTRAINT_FOREIGNKEY || code === SQLITE_CONSTRAINT_TRIGGER)
  ) {
    return new ConflictError(messages.inUse);
  }
  return error;
};

/** The repo is already tracked, in another workspace than the one asked for. */
export class RepositoryTrackedError extends ConflictError {
  readonly workspaceId: string;
  readonly workspaceName: string;

  constructor(owner: string, name: string, workspaceId: string, workspaceName: string) {
    super(`Repository ${owner}/${name} is already tracked in ${quoteForMessage(workspaceName)}.`);
    this.name = "RepositoryTrackedError";
    this.workspaceId = workspaceId;
    this.workspaceName = workspaceName;
  }
}

/** The Jarvis project is already linked to a workspace. */
export class ProjectTrackerExistsError extends ConflictError {
  readonly workspaceId: string;

  constructor(projectKey: string, workspaceId: string, workspaceName: string) {
    super(
      `Project ${quoteForMessage(projectKey)} already has a tracker: ${quoteForMessage(workspaceName)}.`,
    );
    this.name = "ProjectTrackerExistsError";
    this.workspaceId = workspaceId;
  }
}
