// The tracker:* invoke channels' handlers (Task 9), ported from PT
// apps/desktop/src/main/ipc/handlers.ts: each is one validated call to the same-named
// TrackerService method on the handle, its answer or failure as a plain TrackerResult (core's
// error classes don't survive IPC, the CoreClient's JSON contract least of all). No logic here
// beyond parsing (design.md §3 "One facade").
//
// Every argument is read with the core zod schemas before the service sees it; input is never
// spread. A bad one is a `validation` failure naming the field, as core reports one.
//
// Unlike PT, the store can fail to open without ending the app: the unavailable handle rejects
// every call with TrackerUnavailableError, which maps to `other` (not `service-closed`), because
// PT's renderer replaces a service-closed message with "the tracker is closed", and here the
// message carries the store's reason, which the owner needs.
import {
  accountProfileInputSchema,
  aiFillDraftInputSchema,
  aiFillFlowIdSchema,
  aiFillReviseInputSchema,
  accountProfileUpdateSchema,
  type ActionRequester,
  type ActionTarget,
  actionIdSchema,
  actionKindSchema,
  actionStateSchema,
  actionTargetSchema,
  activitySinceSchema,
  appSettingsUpdateSchema,
  approvalOverridesUpdateSchema,
  ChangeSetUnavailableError,
  cleanupFilterSchema,
  applyDraftsSchema,
  ConflictError,
  EnvironmentBranchUnreadableError,
  entityIdSchema,
  gitHubRepositoryInspectSchema,
  environmentComparisonFilterSchema,
  environmentListSchema,
  environmentNameSchema,
  environmentPairSchema,
  featureEditSchema,
  featureFilterSchema,
  featureInputSchema,
  featureReferenceSchema,
  holdNoteSchema,
  labelSchema,
  matrixFilterSchema,
  memberLinkOptionsSchema,
  memberReferenceSchema,
  memberRoleInputSchema,
  NotFoundError,
  profileTokenSchema,
  ProjectTrackerExistsError,
  projectKeySchema,
  projectTrackerSetUpSchema,
  pullRequestFilterSchema,
  type PlanConfirmation,
  type RefreshResult,
  type RepositorySyncOverview,
  repositoryEnvironmentListSchema,
  repositoryInputSchema,
  repositoryReferenceSchema,
  RepositoryTrackedError,
  repositoryUpdateSchema,
  ServiceClosedError,
  SettingsValidationError,
  StoreNotFoundError,
  suggestionIdSchema,
  suggestionListFilterSchema,
  type TrackerError,
  type TrackerResult,
  typedCountSchema,
  trackedBranchListOptionsSchema,
  trackedBranchNameSchema,
  workspaceNameSchema,
  workspaceReadScopeSchema,
  workspaceScopeSchema,
} from "@jarvis/core/tracker";
import type { AiFillDraftResult, AiFillProject, TrackerAiFill } from "./tracker-ai-fill.js";
import {
  type GhStatus,
  TRACKER_METHODS,
  type TrackerApi,
  type TrackerCycle,
  type TrackerHandle,
  type TrackerMethod,
} from "./tracker-service.js";

/** What the handlers need of the handle: the service and the scheduler's refresh. */
export type TrackerIpcDeps = Pick<TrackerHandle, "service" | "refresh" | "ghStatus">;

/**
 * The handle's direct sync calls, kept off IPC: PT exposed only refresh, so every sync from the
 * UI goes through the scheduler (tracker:refresh), never beside a running cycle.
 */
type DirectSyncMethod =
  | "syncRepositoryMirror"
  | "syncAllMirrors"
  | "syncRepository"
  | "syncAllRepositories";

const DIRECT_SYNC_METHODS: ReadonlySet<TrackerMethod> = new Set<DirectSyncMethod>([
  "syncRepositoryMirror",
  "syncAllMirrors",
  "syncRepository",
  "syncAllRepositories",
]);

/** The service methods with a tracker:* channel (refresh aside). */
export type TrackerIpcMethod = Exclude<TrackerMethod, DirectSyncMethod>;

export const TRACKER_IPC_METHODS = TRACKER_METHODS.filter(
  (method): method is TrackerIpcMethod => !DIRECT_SYNC_METHODS.has(method),
);

/**
 * Settings keys nothing in Jarvis acts on in P1, refused rather than stored and ignored: Jarvis
 * dropped PT's theme and start-at-login.
 */
const UNUSED_SETTINGS_KEYS = [
  "theme",
  "startAtLogin",
  // P5: MCP arrives; lift these two then.
  "mcpEnabled",
  "mcpPort",
] as const;

export type UnusedSettingsKey = (typeof UNUSED_SETTINGS_KEYS)[number];

// Whatever the renderer sends is untrusted until a schema has read it.
type Untrusted<Parameters extends unknown[]> = { [Index in keyof Parameters]: unknown };

/**
 * The renderer's view of each handler: its untrusted arguments, its answer as a TrackerResult.
 * `listRepositories` takes no workspace (PT's window filtered itself) and `getSyncStatus` only a
 * repo id (every repo is `getAllSyncStatus`). P4, as PT: the window never says who asks or
 * confirms (always the user), so `planAction` and `abortConflict` take no requester and
 * `confirmPlan` only the typed count.
 */
export type TrackerIpcSignatures = {
  [Method in TrackerIpcMethod]: (
    ...args: Untrusted<IpcParameters[Method]>
  ) => Promise<TrackerResult<IpcValue<Method>>>;
} & {
  refresh: () => Promise<TrackerResult<RefreshResult>>;
};

type IpcParameters = {
  [Method in TrackerIpcMethod]: Method extends "listRepositories"
    ? []
    : Method extends "getSyncStatus"
      ? [id: string]
      : Method extends "planAction"
        ? [kind: string, target?: ActionTarget]
        : Method extends "confirmPlan"
          ? [planId: string, count?: number]
          : Method extends "abortConflict"
            ? [actionId: string, repositoryId?: string]
            : Parameters<TrackerApi[Method]>;
};

// getSyncStatus is overloaded; ReturnType would read its scope form's list.
type IpcValue<Method extends TrackerIpcMethod> = Method extends "getSyncStatus"
  ? RepositorySyncOverview
  : Awaited<ReturnType<TrackerApi[Method]>>;

/** Fill with AI and the gh status: not service methods, so each has its own signature. */
export interface AiFillHandlers {
  aiFillProjects(): Promise<TrackerResult<AiFillProject[]>>;
  aiFillDraft(input: unknown): Promise<TrackerResult<AiFillDraftResult>>;
  aiFillRevise(input: unknown): Promise<TrackerResult<AiFillDraftResult>>;
  aiFillCancel(flowId: unknown): Promise<TrackerResult<void>>;
  ghStatus(): Promise<TrackerResult<GhStatus>>;
}

export type TrackerHandlers = TrackerIpcSignatures & AiFillHandlers;

interface InputIssue {
  code: string;
  path: PropertyKey[];
  message: string;
  keys?: string[];
}

/** A zod schema as far as these handlers need one. */
interface InputSchema<Output> {
  safeParse(
    value: unknown,
  ): { success: true; data: Output } | { success: false; error: { issues: InputIssue[] } };
}

/** The core schema's reading of `value`, else a SettingsValidationError naming the field, as core reports one. */
const parse = <Output>(schema: InputSchema<Output>, value: unknown, root: string): Output => {
  const result = schema.safeParse(value);
  if (result.success) {
    return result.data;
  }
  const [issue] = result.error.issues;
  const path = (issue?.path ?? []).map(String);
  // An unknown key is reported on its parent; name the key itself, as core does.
  if (issue?.code === "unrecognized_keys" && issue.keys?.[0] !== undefined) {
    path.push(issue.keys[0]);
  }
  const field = [root, ...path].filter((part) => part !== "").join(".");
  throw new SettingsValidationError(field, issue?.message ?? "Invalid value");
};

/**
 * Left out stays left out, so the service's own default applies. `null` is left out too: over the
 * jarvisd socket JSON turns an undefined slot into null (dispatch.ts `todoOptional`).
 */
const optional = <Output>(
  schema: InputSchema<Output>,
  value: unknown,
  root: string,
): Output | undefined =>
  value === undefined || value === null ? undefined : parse(schema, value, root);

/** Both names, read together so "the same environment twice" is caught here too. */
const environmentPair = (environmentA: unknown, environmentB: unknown): [string, string] => {
  const pair = parse(environmentPairSchema, { environmentA, environmentB }, "");
  return [pair.environmentA, pair.environmentB];
};

/** The core schema's reading of a settings change, refusing the keys Jarvis doesn't act on. */
const settingsUpdate = (partial: unknown) => {
  const changes = parse(appSettingsUpdateSchema, partial, "");
  const unused = UNUSED_SETTINGS_KEYS.find((key) => Object.hasOwn(changes, key));
  if (unused !== undefined) {
    throw new SettingsValidationError(unused, "Jarvis doesn't use this setting");
  }
  return changes;
};

/** PT `USER_REQUESTER` / `USER_CONFIRMATION`: whatever the renderer sends, it asks as the user. */
const USER_REQUESTER: ActionRequester = { type: "user" };
const USER_CONFIRMATION: PlanConfirmation = { by: "user" };

const errorKind = (error: unknown): TrackerError["kind"] => {
  if (error instanceof NotFoundError || error instanceof StoreNotFoundError) {
    return "not-found";
  }
  if (error instanceof ConflictError) {
    return "conflict";
  }
  if (error instanceof SettingsValidationError) {
    return "validation";
  }
  // TrackerUnavailableError lands on `other` (see the header).
  return error instanceof ServiceClosedError ? "service-closed" : "other";
};

/** What the error names, so the UI can point at it without parsing the message. */
const errorSubject = (error: unknown): Pick<TrackerError, "entity" | "id" | "field" | "reason"> => {
  if (error instanceof RepositoryTrackedError || error instanceof ProjectTrackerExistsError) {
    return { entity: "workspace", id: error.workspaceId };
  }
  if (error instanceof NotFoundError) {
    return { entity: error.entity, id: error.id };
  }
  if (
    error instanceof ChangeSetUnavailableError ||
    error instanceof EnvironmentBranchUnreadableError
  ) {
    return { reason: error.reason };
  }
  return error instanceof SettingsValidationError && error.field !== ""
    ? { field: error.field }
    : {};
};

/** Core's error classes don't survive IPC: only plain data does. */
export const toTrackerError = (error: unknown): TrackerError => ({
  kind: errorKind(error),
  message: error instanceof Error ? error.message : String(error),
  ...errorSubject(error),
});

// Replacing a shorter secret inside the message would garble ordinary words that contain it.
const SHORTEST_REDACTED_SECRET = 8;
const UNSAVED_TOKEN_MESSAGE = "The token couldn't be saved.";

/**
 * The pasted value as sent and as the schema trims it, each also JSON-escaped (a store error may
 * quote a serialized value), longest first; nothing for a non-string.
 */
const secretsOf = (secret: unknown): string[] => {
  if (typeof secret !== "string") {
    return [];
  }
  const plain = [secret, secret.trim()];
  const escaped = plain.map((value) => JSON.stringify(value).slice(1, -1));
  return [...new Set([...plain, ...escaped])]
    .filter((value) => value !== "")
    .sort((left, right) => right.length - left.length);
};

/**
 * Core never puts a token in an error; this makes sure a store's own message can't either. Only
 * the message: kind, entity, id and field come from core, never from the token.
 */
const withoutSecrets = (error: TrackerError, secrets: string[]): TrackerError => {
  const found = secrets.filter((secret) => error.message.includes(secret));
  if (found.length === 0) {
    return error;
  }
  const message = found.some((secret) => secret.length < SHORTEST_REDACTED_SECRET)
    ? UNSAVED_TOKEN_MESSAGE
    : found.reduce((text, secret) => text.split(secret).join("[token]"), error.message);
  return { ...error, message };
};

/**
 * Runs one service call, turning any failure (validation included) into a plain result. `secret`
 * is a token the call was given, kept out of whatever error comes back.
 */
const answer = async <Value>(
  work: () => Promise<Value>,
  secret?: unknown,
): Promise<TrackerResult<Value>> => {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error: withoutSecrets(toTrackerError(error), secretsOf(secret)) };
  }
};

/**
 * The scheduler's cycle as PT's refresh answered: the runs of a completed cycle. A scheduler that
 * isn't running yet (no repo, D8) synced nothing; one stopped for good is `service-closed`, as
 * PT's closed service threw; a failed cycle is `other`.
 */
const refreshResult = (cycle: TrackerCycle): TrackerResult<RefreshResult> => {
  if (cycle.outcome === "failed") {
    return { ok: false, error: { kind: "other", message: cycle.message ?? "The sync failed." } };
  }
  if (cycle.outcome === "stopped") {
    return { ok: false, error: toTrackerError(new ServiceClosedError()) };
  }
  return { ok: true, value: { outcome: "synced", runs: cycle.results } };
};

const fill = (aiFill: TrackerAiFill | undefined): TrackerAiFill => {
  if (aiFill === undefined) throw new Error("Fill with AI isn't available.");
  return aiFill;
};

// Each handler is one validated call to the same-named service method (PT AGENTS.md: no logic in IPC).
export const createTrackerHandlers = (
  tracker: TrackerIpcDeps,
  aiFill?: TrackerAiFill,
): TrackerHandlers => {
  const { service } = tracker;
  return {
    getSettings: () => answer(() => service.getSettings()),
    updateSettings: (partial) => answer(() => service.updateSettings(settingsUpdate(partial))),
    listAccountProfiles: () => answer(() => service.listAccountProfiles()),
    findAccountProfile: (label) =>
      answer(() => service.findAccountProfile(parse(labelSchema, label, "label"))),
    addAccountProfile: (input) =>
      answer(() => service.addAccountProfile(parse(accountProfileInputSchema, input, ""))),
    updateAccountProfile: (id, changes) =>
      answer(() =>
        service.updateAccountProfile(
          parse(entityIdSchema, id, "id"),
          parse(accountProfileUpdateSchema, changes, ""),
        ),
      ),
    removeAccountProfile: (id) =>
      answer(() => service.removeAccountProfile(parse(entityIdSchema, id, "id"))),
    // Runs `gh auth status` (never reads a token).
    listGhAccounts: () => answer(() => service.listGhAccounts()),
    setProfileToken: (id, token) =>
      answer(
        () =>
          service.setProfileToken(
            parse(entityIdSchema, id, "id"),
            parse(profileTokenSchema, token, "token"),
          ),
        token,
      ),
    clearProfileToken: (id) =>
      answer(() => service.clearProfileToken(parse(entityIdSchema, id, "id"))),
    hasProfileToken: (id) => answer(() => service.hasProfileToken(parse(entityIdSchema, id, "id"))),
    // Calls GitHub read-only and runs git ls-remote; a failed check is a value, not an error.
    checkRepositoryAccess: (id) =>
      answer(() => service.checkRepositoryAccess(parse(entityIdSchema, id, "id"))),
    failingChecks: (id, number) =>
      answer(() => service.failingChecks(parse(entityIdSchema, id, "id"), Number(number))),
    rerunFailedChecks: (id, number) =>
      answer(() => service.rerunFailedChecks(parse(entityIdSchema, id, "id"), Number(number))),
    getRepositoryAccessCheck: (id) =>
      answer(() => service.getRepositoryAccessCheck(parse(entityIdSchema, id, "id"))),
    disableRepository: (id) =>
      answer(() => service.disableRepository(parse(entityIdSchema, id, "id"))),
    listRepositories: () => answer(() => service.listRepositories()),
    findRepository: (reference) =>
      answer(() =>
        service.findRepository(parse(repositoryReferenceSchema, reference, "reference")),
      ),
    addRepository: (input) =>
      answer(() => service.addRepository(parse(repositoryInputSchema, input, ""))),
    updateRepository: (id, changes) =>
      answer(() =>
        service.updateRepository(
          parse(entityIdSchema, id, "id"),
          parse(repositoryUpdateSchema, changes, ""),
        ),
      ),
    setRepositoryEnvironments: (id, mapping) =>
      answer(() =>
        service.setRepositoryEnvironments(
          parse(entityIdSchema, id, "id"),
          parse(repositoryEnvironmentListSchema, mapping, "environments"),
        ),
      ),
    removeRepository: (id) =>
      answer(() => service.removeRepository(parse(entityIdSchema, id, "id"))),
    getMirrorStatus: (id) => answer(() => service.getMirrorStatus(parse(entityIdSchema, id, "id"))),
    listRepositoryBranches: (id) =>
      answer(() => service.listRepositoryBranches(parse(entityIdSchema, id, "id"))),
    inspectGitHubRepository: (input) =>
      answer(() =>
        service.inspectGitHubRepository(parse(gitHubRepositoryInspectSchema, input, "input")),
      ),
    getSyncStatus: (id) => answer(() => service.getSyncStatus(parse(entityIdSchema, id, "id"))),
    // The top bar covers every workspace (spec 025 scenario 5).
    getAllSyncStatus: () => answer(() => service.getAllSyncStatus()),
    listPullRequests: (id, filter) =>
      answer(() =>
        service.listPullRequests(
          parse(entityIdSchema, id, "id"),
          optional(pullRequestFilterSchema, filter, "filter"),
        ),
      ),
    listWorkspaces: () => answer(() => service.listWorkspaces()),
    getDefaultWorkspaceId: () => answer(() => service.getDefaultWorkspaceId()),
    createWorkspace: (name) =>
      answer(() => service.createWorkspace(parse(workspaceNameSchema, name, "name"))),
    renameWorkspace: (id, name) =>
      answer(() =>
        service.renameWorkspace(
          parse(entityIdSchema, id, "id"),
          parse(workspaceNameSchema, name, "name"),
        ),
      ),
    getWorkspaceContents: (id) =>
      answer(() => service.getWorkspaceContents(parse(entityIdSchema, id, "id"))),
    deleteWorkspace: (id) => answer(() => service.deleteWorkspace(parse(entityIdSchema, id, "id"))),
    linkWorkspaceProject: (id, projectKey) =>
      answer(() =>
        service.linkWorkspaceProject(
          parse(entityIdSchema, id, "id"),
          parse(projectKeySchema.nullable(), projectKey, "projectKey"),
        ),
      ),
    applyTrackerDrafts: (drafts) =>
      answer(() => service.applyTrackerDrafts(parse(applyDraftsSchema, drafts, "drafts"))),
    setUpProjectTracker: (input) =>
      answer(() => service.setUpProjectTracker(parse(projectTrackerSetUpSchema, input, ""))),
    resolveWorkspace: (scope) =>
      answer(() => service.resolveWorkspace(optional(workspaceReadScopeSchema, scope, "scope"))),
    listEnvironments: (workspaceId) =>
      answer(() => service.listEnvironments(optional(entityIdSchema, workspaceId, "workspaceId"))),
    updateEnvironments: (list, workspaceId) =>
      answer(() =>
        service.updateEnvironments(
          parse(environmentListSchema, list, "environments"),
          optional(entityIdSchema, workspaceId, "workspaceId"),
        ),
      ),
    renameEnvironment: (from, to, workspaceId) =>
      answer(() =>
        service.renameEnvironment(
          parse(entityIdSchema, from, "from"),
          parse(environmentNameSchema, to, "to"),
          optional(entityIdSchema, workspaceId, "workspaceId"),
        ),
      ),
    // P2: change identity. PT's window had no channel for these (its CLI and MCP did); the
    // field names are the service's own.
    listTrackedBranches: (id, options) =>
      answer(() =>
        service.listTrackedBranches(
          parse(entityIdSchema, id, "id"),
          optional(trackedBranchListOptionsSchema, options, "options"),
        ),
      ),
    getChangeSet: (id, branch) =>
      answer(() =>
        service.getChangeSet(
          parse(entityIdSchema, id, "id"),
          parse(trackedBranchNameSchema, branch, "branch"),
        ),
      ),
    getBranchPresence: (id, branch, environment) =>
      answer(() =>
        service.getBranchPresence(
          parse(entityIdSchema, id, "id"),
          parse(trackedBranchNameSchema, branch, "branch"),
          parse(entityIdSchema, environment, "environment"),
        ),
      ),
    getChangeSetWithPresence: (id, branch, environment) =>
      answer(() =>
        service.getChangeSetWithPresence(
          parse(entityIdSchema, id, "id"),
          parse(trackedBranchNameSchema, branch, "branch"),
          parse(entityIdSchema, environment, "environment"),
        ),
      ),
    // P2: features (PT's 009 channels, plus the reads only its CLI and MCP had).
    listFeatures: (filter) =>
      answer(() => service.listFeatures(optional(featureFilterSchema, filter, "filter"))),
    getFeature: (reference) =>
      answer(() => service.getFeature(parse(featureReferenceSchema, reference, "feature"))),
    findFeature: (reference, scope) =>
      answer(() =>
        service.findFeature(
          parse(featureReferenceSchema, reference, "reference"),
          optional(workspaceScopeSchema, scope, "scope"),
        ),
      ),
    getFeatureWorkspace: (reference) =>
      answer(() =>
        service.getFeatureWorkspace(parse(featureReferenceSchema, reference, "feature")),
      ),
    listUnassigned: (scope) =>
      answer(() => service.listUnassigned(optional(workspaceScopeSchema, scope, "scope"))),
    listSuggestions: (filter) =>
      answer(() => service.listSuggestions(optional(suggestionListFilterSchema, filter, "filter"))),
    createFeature: (input) =>
      answer(() => service.createFeature(parse(featureInputSchema, input, ""))),
    updateFeature: (reference, edit) =>
      answer(() =>
        service.updateFeature(
          parse(featureReferenceSchema, reference, "feature"),
          parse(featureEditSchema, edit, ""),
        ),
      ),
    link: (member, feature, role, options) =>
      answer(() =>
        service.link(
          parse(memberReferenceSchema, member, "member"),
          parse(featureReferenceSchema, feature, "feature"),
          parse(memberRoleInputSchema, role, "role"),
          optional(memberLinkOptionsSchema, options, ""),
        ),
      ),
    unlink: (member, feature) =>
      answer(() =>
        service.unlink(
          parse(memberReferenceSchema, member, "member"),
          parse(featureReferenceSchema, feature, "feature"),
        ),
      ),
    acceptSuggestion: (id) =>
      answer(() => service.acceptSuggestion(parse(suggestionIdSchema, id, "id"))),
    dismissSuggestion: (id) =>
      answer(() => service.dismissSuggestion(parse(suggestionIdSchema, id, "id"))),
    archiveFeature: (reference) =>
      answer(() => service.archiveFeature(parse(featureReferenceSchema, reference, "feature"))),
    // P2: the matrix and the status reads.
    getMatrix: (filter) =>
      answer(() => service.getMatrix(optional(matrixFilterSchema, filter, "filter"))),
    getMatrixSnapshot: (filter) =>
      answer(() => service.getMatrixSnapshot(optional(matrixFilterSchema, filter, "filter"))),
    getFeatureStatus: (reference) =>
      answer(() => service.getFeatureStatus(parse(featureReferenceSchema, reference, "feature"))),
    listNeedsAttention: (scope) =>
      answer(() => service.listNeedsAttention(optional(workspaceScopeSchema, scope, "scope"))),
    countNeedsAttention: () => answer(() => service.countNeedsAttention()),
    listCleanup: (filter) =>
      answer(() => service.listCleanup(optional(cleanupFilterSchema, filter, "filter"))),
    compareEnvironments: (environmentA, environmentB, filter) =>
      answer(() =>
        service.compareEnvironments(
          ...environmentPair(environmentA, environmentB),
          optional(environmentComparisonFilterSchema, filter, "filter"),
        ),
      ),
    setHold: (reference, environment, note) =>
      answer(() =>
        service.setHold(
          parse(featureReferenceSchema, reference, "feature"),
          parse(entityIdSchema, environment, "environment"),
          optional(holdNoteSchema, note, "note"),
        ),
      ),
    releaseHold: (reference, environment) =>
      answer(() =>
        service.releaseHold(
          parse(featureReferenceSchema, reference, "feature"),
          parse(entityIdSchema, environment, "environment"),
        ),
      ),
    // P4 (PT's 017–021 channels). Plans and aborts always as the user, confirmations always the
    // user's own click: the window can't pose as an agent.
    listActions: (state) =>
      answer(() => service.listActions(optional(actionStateSchema, state, "state"))),
    getAction: (actionId) =>
      answer(() => service.getAction(parse(actionIdSchema, actionId, "actionId"))),
    getPlan: (planId) => answer(() => service.getPlan(parse(actionIdSchema, planId, "planId"))),
    planAction: (kind, target) =>
      answer(() =>
        service.planAction(
          parse(actionKindSchema, kind, "kind"),
          optional(actionTargetSchema, target, "target"),
          USER_REQUESTER,
        ),
      ),
    confirmPlan: (planId, count) =>
      answer(() =>
        service.confirmPlan(parse(actionIdSchema, planId, "planId"), {
          ...USER_CONFIRMATION,
          ...(count === undefined || count === null
            ? {}
            : { count: parse(typedCountSchema, count, "count") }),
        }),
      ),
    approveAction: (actionId) =>
      answer(() => service.approveAction(parse(actionIdSchema, actionId, "actionId"))),
    overrideGuard: (actionId) =>
      answer(() => service.overrideGuard(parse(actionIdSchema, actionId, "actionId"))),
    rejectAction: (actionId) =>
      answer(() => service.rejectAction(parse(actionIdSchema, actionId, "actionId"))),
    // Jarvis-only (PT's window read only the details): the same conflicts without worktree paths.
    listActionConflicts: (actionId) =>
      answer(() => service.listActionConflicts(optional(actionIdSchema, actionId, "actionId"))),
    listConflictDetails: (actionId) =>
      answer(() => service.listConflictDetails(optional(actionIdSchema, actionId, "actionId"))),
    abortConflict: (actionId, repositoryId) =>
      answer(() =>
        service.abortConflict(
          parse(actionIdSchema, actionId, "actionId"),
          optional(repositoryReferenceSchema, repositoryId, "repositoryId"),
          USER_REQUESTER,
        ),
      ),
    listActivity: (since) =>
      answer(() => service.listActivity(optional(activitySinceSchema, since, "since"))),
    getApprovalOverrides: () => answer(() => service.getApprovalOverrides()),
    updateApprovalOverrides: (update) =>
      answer(() =>
        service.updateApprovalOverrides(parse(approvalOverridesUpdateSchema, update, "")),
      ),
    // User only (spec 021): the window's own reads; no agent reaches them.
    checkBranchDeletions: (repository) =>
      answer(() =>
        service.checkBranchDeletions(parse(repositoryReferenceSchema, repository, "repository")),
      ),
    listDeletedBranches: (repository) =>
      answer(() =>
        service.listDeletedBranches(optional(repositoryReferenceSchema, repository, "repository")),
      ),
    aiFillProjects: () => answer(() => fill(aiFill).listProjects()),
    aiFillDraft: (input) =>
      answer(() => fill(aiFill).draft(parse(aiFillDraftInputSchema, input, "input"))),
    aiFillRevise: (input) =>
      answer(() => fill(aiFill).revise(parse(aiFillReviseInputSchema, input, "input"))),
    aiFillCancel: (flowId) =>
      answer(async () => fill(aiFill).cancel(parse(aiFillFlowIdSchema, flowId, "flowId"))),
    ghStatus: () => answer(() => tracker.ghStatus()),
    // The scheduler's refresh joins a running cycle (requestRefresh). It shouldn't reject; if it
    // does, the failure is still an answer.
    refresh: async () => {
      const cycle = await answer(() => tracker.refresh());
      return cycle.ok ? refreshResult(cycle.value) : cycle;
    },
  };
};
