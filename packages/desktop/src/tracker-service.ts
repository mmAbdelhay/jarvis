// The Tracker as the core holds it: the store-backed TrackerService plus the
// background sync scheduler, behind one handle (design.md §3, §6).
//
// Like todo-service.ts's openTodoService, a store that won't open never stops
// the core: the handle comes back unavailable, every call rejecting with one
// message, and the rest of Jarvis keeps working (PT quit instead).
//
// Tracker is on by default and idle with no repos (D8): the scheduler starts
// after open only when a repo exists (or the repos can't be read), or the first
// time one is added through the handle. Every side effect — the open, the timer, the platform, the home
// folder — is injected; compose.ts passes the real ones.
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";
import {
  type ActionEvent,
  createSyncScheduler,
  type RepositorySyncRun,
  type SyncCycle,
  type SyncScheduler,
  type SyncSchedulerOptions,
  type SyncSchedulerTimer,
} from "@jarvis/core/tracker";
import {
  TrackerService,
  type TrackerServiceOptions,
  trackerDataDirectory,
} from "@jarvis/platform/tracker";
import { errorMessage, MESSAGES, PRIMARY_LANGUAGE } from "./messages.js";

/**
 * How long dispose() waits for a running cycle and the running actions before closing the store
 * anyway (PT `STOP_TIMEOUT_MILLISECONDS`, apps/desktop/src/main/index.ts:75). The abort signal
 * doesn't stop a git fetch already running (a first clone may take up to its 30-minute timeout),
 * nor a push an action has begun; the point is that quitting waits a bounded time.
 */
export const TRACKER_STOP_TIMEOUT_MILLISECONDS = 5000;

/** The service methods that only read: no change to tell listeners about. */
const TRACKER_READ_METHODS = [
  "getSettings",
  "listAccountProfiles",
  "findAccountProfile",
  "listGhAccounts",
  "hasProfileToken",
  "getRepositoryAccessCheck",
  "failingChecks",
  "listRepositories",
  "findRepository",
  "getMirrorStatus",
  "listRepositoryBranches",
  "inspectGitHubRepository",
  "getSyncStatus",
  "getAllSyncStatus",
  "listPullRequests",
  "listWorkspaces",
  "getDefaultWorkspaceId",
  "getWorkspaceContents",
  "resolveWorkspace",
  "listEnvironments",
  // P2: change identity, features, the matrix and its status reads. getMatrix and the status reads
  // may save the matrix snapshot (keepStatusSnapshot), which only the next launch's first screen
  // reads: nothing a listener shows changed, so they don't tell (PT's MCP host noted no write
  // for them either).
  "listTrackedBranches",
  "getChangeSet",
  "getBranchPresence",
  "getChangeSetWithPresence",
  "listFeatures",
  "getFeature",
  "findFeature",
  "listUnassigned",
  "listSuggestions",
  "getFeatureWorkspace",
  "getMatrix",
  "getMatrixSnapshot",
  "getFeatureStatus",
  "listNeedsAttention",
  "countNeedsAttention",
  "listCleanup",
  "compareEnvironments",
  // P4: plans, actions, conflicts, the activity log, approval overrides and the cleanup reads.
  // planAction stores the plan, which no screen lists until it is confirmed (PT's MCP host noted
  // execute_plan, not plan_action, as a write). getAction, listActions and listActivity may expire
  // an overdue approval request first: that change reaches the window as an action event
  // (onActionEvent → tracker:actionChanged), not as a change notice.
  "planAction",
  "getPlan",
  "getAction",
  "listActions",
  "listActivity",
  "listActionConflicts",
  "listConflictDetails",
  "getApprovalOverrides",
  "checkBranchDeletions",
  "listDeletedBranches",
] as const;

/**
 * The methods that change the store; listeners hear once after each that succeeds, or after each
 * of TRACKER_SETTLED_WRITE_METHODS whatever its end. The direct sync calls are here too: a
 * scheduler cycle isn't the only way rows change.
 */
const TRACKER_WRITE_METHODS = [
  "updateSettings",
  "addAccountProfile",
  "updateAccountProfile",
  "removeAccountProfile",
  "setProfileToken",
  "clearProfileToken",
  "checkRepositoryAccess",
  "rerunFailedChecks",
  "disableRepository",
  "addRepository",
  "updateRepository",
  "setRepositoryEnvironments",
  "removeRepository",
  "syncRepositoryMirror",
  "syncAllMirrors",
  "syncRepository",
  "syncAllRepositories",
  "createWorkspace",
  "renameWorkspace",
  "deleteWorkspace",
  "linkWorkspaceProject",
  "setUpProjectTracker",
  "applyTrackerDrafts",
  "updateEnvironments",
  "renameEnvironment",
  // P2: the organise writes (docs/06 "Organise"), each one transaction: a rejection stored nothing.
  "createFeature",
  "updateFeature",
  "link",
  "unlink",
  "acceptSuggestion",
  "dismissSuggestion",
  "archiveFeature",
  "setHold",
  "releaseHold",
  // P4: confirming, deciding and aborting (the settled ones below), and the overrides (one
  // transaction).
  "confirmPlan",
  "approveAction",
  "overrideGuard",
  "rejectAction",
  "abortConflict",
  "updateApprovalOverrides",
] as const;

/**
 * The writes that can store rows and then reject: listeners hear after these however they end.
 * P4: a refused plan's confirmation is logged as an expired action before it rejects; a decision
 * expires an overdue request before it fails on it; an abort removes the worktree before its
 * record closes.
 */
const TRACKER_SETTLED_WRITE_METHODS: ReadonlySet<TrackerWriteMethod> = new Set([
  "checkRepositoryAccess",
  "applyTrackerDrafts",
  "syncRepositoryMirror",
  "syncAllMirrors",
  "syncRepository",
  "syncAllRepositories",
  "confirmPlan",
  "approveAction",
  "overrideGuard",
  "rejectAction",
  "abortConflict",
]);

type TrackerWriteMethod = (typeof TRACKER_WRITE_METHODS)[number];

/** Every `TrackerService` method the handle exposes (`close` is the handle's `dispose`). */
export const TRACKER_METHODS = [...TRACKER_READ_METHODS, ...TRACKER_WRITE_METHODS] as const;

export type TrackerMethod = (typeof TRACKER_METHODS)[number];

/** What the IPC handlers (Task 9) call. */
export type TrackerApi = Pick<TrackerService, TrackerMethod>;

/**
 * The service methods only the handle calls: `close` (its dispose), the action events (its
 * onActionEvent) and the quit's refusal and wait (dispose). No channel reaches them.
 */
export type TrackerHandleOnlyMethod =
  | "close"
  | "onActionEvent"
  | "stopAcceptingActions"
  | "resumeAcceptingActions"
  | "waitForRunningActions";

/** What `open` gives back: the API plus what only the handle calls. */
export type OpenedTracker = TrackerApi & Pick<TrackerService, TrackerHandleOnlyMethod>;

/**
 * The scheduler has stopped for good: dispose() began, or a closed store (ServiceClosedError)
 * ended its loop. Unlike `not-running` before the first repo (D8), no later call will sync.
 */
export type StoppedSyncCycle = { outcome: "stopped"; results: []; message?: string };

/** What the handle's refresh answers: the scheduler's cycle, or `stopped`. */
export type TrackerCycle = SyncCycle | StoppedSyncCycle;

/** Where `gh` was found, if anywhere. */
export type GhStatus = { installed: boolean; path?: string };

export type TrackerHandle = {
  service: TrackerApi;
  /** Runs a sync cycle now or joins the running one; never rejects. */
  refresh(): Promise<TrackerCycle>;
  /**
   * After each cycle that synced a repo or threw, each successful write, and each direct sync or
   * access check however it ended; never after dispose(). Returns the unsubscribe.
   */
  onChanged(listener: () => void): () => void;
  /**
   * The service's action events (P4): each stored change of an action, and each agent's request
   * waiting for the user. Never after dispose() began. Returns the unsubscribe.
   */
  onActionEvent(listener: (event: ActionEvent) => void): () => void;
  /**
   * Before jarvisd's core opens this store (Task 23's turn-on): refuses new actions and waits, up
   * to TRACKER_STOP_TIMEOUT_MILLISECONDS, for the running ones to store their outcome, as jarvisd
   * fails every action still `running` at its open. The store stays open. Never rejects.
   */
  pauseActions(): Promise<void>;
  /** The hand-over failed: takes actions again. Nothing after dispose() began. */
  resumeActions(): void;
  /**
   * As PT's quit: refuses new actions, stops the scheduler (waiting for a running cycle) within
   * one bound, then waits for the running actions within another, then closes the store. Never
   * rejects.
   */
  dispose(): Promise<void>;
  /**
   * Whether `gh` is on the environment's PATH (the one the tracker runs it with). Never runs
   * `gh` itself, so never touches `gh auth`. Never rejects.
   */
  ghStatus(): Promise<GhStatus>;
  /** False when the store would not open: every call rejects with TrackerUnavailableError. */
  available: boolean;
};

export type OpenTrackerDeps = {
  /** This phone: GitHub over HTTPS with gh's sign-in. */
  githubHttps?: boolean;
  /** The host OS, from createCore's own input (platform-convention.test.ts). */
  platform: NodeJS.Platform;
  /** The home folder the data folder is built from (`~/.config/jarvis/tracker`). */
  home: string;
  /**
   * The environment the tracker runs `gh` and `git` with: compose.ts passes the login-shell
   * `agentEnv`, as a Dock-launched app's own PATH lacks Homebrew. Defaults (in the platform
   * service) to process.env; ghStatus then sees no PATH and reports not installed.
   */
  baseEnvironment?: NodeJS.ProcessEnv;
  /** Defaults to `TrackerService.open`. */
  open?: (options: TrackerServiceOptions) => Promise<OpenedTracker>;
  /**
   * The scheduler's timer, and dispose()'s bound. Defaults to an unref()'d setTimeout, so it never
   * holds the process.
   */
  timer?: SyncSchedulerTimer;
  /** Defaults to `createSyncScheduler`. */
  createScheduler?: (options: SyncSchedulerOptions) => SyncScheduler;
  /** Of the unavailable message. Defaults to PRIMARY_LANGUAGE. */
  language?: "ar" | "en";
  /** Defaults to console.error. */
  log?: (line: string) => void;
};

/** Every call of an unavailable handle rejects with this. */
export class TrackerUnavailableError extends Error {
  /** The store's own error message. */
  readonly reason: string;

  constructor(message: string, reason: string) {
    super(message);
    this.name = "TrackerUnavailableError";
    this.reason = reason;
  }
}

const unrefTimer: SyncSchedulerTimer = {
  set: (action, delayMilliseconds) => {
    const handle = setTimeout(action, delayMilliseconds);
    handle.unref();
    return handle;
  },
  clear: (handle) => {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

/** Finds `gh` on the PATH of `environment` (`Path` on Windows); executable files only. */
const findGh = async (
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform | undefined,
): Promise<GhStatus> => {
  const windows = platform === "win32";
  const pathValue = environment.PATH ?? (windows ? environment.Path : undefined) ?? "";
  const names = windows ? ["gh.exe", "gh.cmd", "gh"] : ["gh"];
  for (const directory of pathValue.split(delimiter)) {
    if (directory === "") continue;
    for (const name of names) {
      const candidate = join(directory, name);
      try {
        await access(candidate, windows ? constants.F_OK : constants.X_OK);
        return { installed: true, path: candidate };
      } catch {
        // Not here: try the next.
      }
    }
  }
  return { installed: false };
};

/** The handle for a store that would not open. Exported for the IPC tests (Task 9). */
export const createUnavailableTracker = (
  reason: string,
  language: "ar" | "en" = PRIMARY_LANGUAGE,
  baseEnvironment: NodeJS.ProcessEnv = {},
  platform?: NodeJS.Platform,
): TrackerHandle => {
  const message = `${MESSAGES.trackerUnavailable(language)} ${reason}`;
  const refuse = (): Promise<never> => Promise.reject(new TrackerUnavailableError(message, reason));
  const service = Object.fromEntries(TRACKER_METHODS.map((method) => [method, refuse]));
  return {
    service: service as unknown as TrackerApi,
    refresh: () => Promise.resolve({ outcome: "failed", results: [], message }),
    onChanged: () => () => undefined,
    onActionEvent: () => () => undefined,
    pauseActions: () => Promise.resolve(),
    resumeActions: () => undefined,
    dispose: () => Promise.resolve(),
    // gh does not need the store: the page can still say whether it is installed.
    ghStatus: () => findGh(baseEnvironment, platform),
    available: false,
  };
};

/** Opens the Tracker's store and its scheduler; on any open failure, the unavailable handle. */
export const openTrackerService = async (deps: OpenTrackerDeps): Promise<TrackerHandle> => {
  const log = deps.log ?? ((line: string) => console.error(line));
  const open = deps.open ?? ((options: TrackerServiceOptions) => TrackerService.open(options));
  const dataDirectory = trackerDataDirectory(deps.home);
  let opened: OpenedTracker;
  try {
    // As PT's app (service-options.ts): each status run saves the matrix the next launch shows
    // before its first run ends, and a run the last quit (or a crash) cut short is failed at open.
    opened = await open({
      platform: deps.platform,
      dataDirectory,
      keepStatusSnapshot: true,
      recoverInterruptedActions: true,
      ...(deps.githubHttps === true ? { githubHttps: true } : {}),
      ...(deps.baseEnvironment === undefined ? {} : { baseEnvironment: deps.baseEnvironment }),
    });
  } catch (error) {
    const reason = errorMessage(error);
    log(`tracker: unavailable, could not open ${dataDirectory}: ${reason}`);
    return createUnavailableTracker(reason, deps.language, deps.baseEnvironment, deps.platform);
  }

  const listeners = new Set<() => void>();
  let disposed = false;
  const changed = (): void => {
    if (disposed) return;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        log(`tracker: change listener failed: ${errorMessage(error)}`);
      }
    }
  };

  const actionListeners = new Set<(event: ActionEvent) => void>();
  // One subscription for the handle's whole life; close() drops the service's listeners anyway.
  opened.onActionEvent((event) => {
    if (disposed) return;
    for (const listener of [...actionListeners]) {
      try {
        listener(event);
      } catch (error) {
        log(`tracker: action listener failed: ${errorMessage(error)}`);
      }
    }
  });

  const timer = deps.timer ?? unrefTimer;
  const scheduler: SyncScheduler = (deps.createScheduler ?? createSyncScheduler)({
    service: {
      getSettings: () => opened.getSettings(),
      // A cycle that synced a repo, or threw part way, is one change to tell. One over no repos
      // (the last removed, or all disabled) changed nothing, and would otherwise tell every
      // interval.
      syncAllRepositories: async (options) => {
        let results: RepositorySyncRun[] | undefined;
        try {
          results = await opened.syncAllRepositories(options);
          return results;
        } finally {
          if (results === undefined || results.length > 0) changed();
        }
      },
    },
    timer,
    onError: (error) => log(`tracker: background sync failed: ${errorMessage(error)}`),
  });
  // Once started, a `not-running` cycle can only mean the scheduler has stopped for good.
  let schedulerStarted = false;
  const startScheduler = (): void => {
    if (disposed) return;
    schedulerStarted = true;
    scheduler.start();
  };
  // Applied AI fill drafts may have added repos: start the background sync if it isn't running
  // and ask it for a cycle now, unawaited, so the first clone isn't waited for.
  const queueFirstSyncs = (results: unknown): void => {
    const added =
      Array.isArray(results) &&
      results.some(
        (entry: { ok?: boolean; repositoryIds?: unknown[] }) =>
          entry.ok === true && (entry.repositoryIds?.length ?? 0) > 0,
      );
    if (!added) return;
    startScheduler();
    void scheduler.requestRefresh().catch((error: unknown) => {
      log(`tracker: first sync after applying drafts failed: ${errorMessage(error)}`);
    });
  };
  const stopped = (): StoppedSyncCycle => ({ outcome: "stopped", results: [] });

  const service: Record<string, unknown> = {};
  for (const method of TRACKER_READ_METHODS) {
    const call = opened[method] as (...args: unknown[]) => Promise<unknown>;
    service[method] = (...args: unknown[]) => call.apply(opened, args);
  }
  for (const method of TRACKER_WRITE_METHODS) {
    const call = opened[method] as (...args: unknown[]) => Promise<unknown>;
    if (TRACKER_SETTLED_WRITE_METHODS.has(method)) {
      service[method] = async (...args: unknown[]) => {
        try {
          const result = await call.apply(opened, args);
          if (method === "applyTrackerDrafts") queueFirstSyncs(result);
          return result;
        } finally {
          changed();
        }
      };
      continue;
    }
    service[method] = async (...args: unknown[]) => {
      const result = await call.apply(opened, args);
      // The first repo starts the background sync (D8); start() ignores later calls.
      if (method === "addRepository" || method === "setUpProjectTracker") startScheduler();
      changed();
      return result;
    };
  }

  try {
    if ((await opened.listRepositories()).length > 0) startScheduler();
  } catch (error) {
    // Start anyway: a cycle over no repos is harmless, and one that fails reports its own error.
    log(`tracker: could not read the repos at start: ${errorMessage(error)}`);
    startScheduler();
  }

  /** Up to TRACKER_STOP_TIMEOUT_MILLISECONDS (PT `boundedStop`): false when the bound passed. */
  const bounded = async (work: () => Promise<void>, failed: string): Promise<boolean> => {
    let bound: unknown;
    const done = await Promise.race([
      Promise.resolve()
        .then(work)
        .then(
          () => true,
          (error: unknown) => {
            log(`tracker: ${failed}: ${errorMessage(error)}`);
            return true;
          },
        ),
      new Promise<false>((resolve) => {
        bound = timer.set(() => resolve(false), TRACKER_STOP_TIMEOUT_MILLISECONDS);
      }),
    ]);
    timer.clear(bound);
    return done;
  };
  /** First, as PT's before-quit: no plan, confirmation, approval or override starts now. */
  const refuseActions = (): void => {
    try {
      opened.stopAcceptingActions();
    } catch (error) {
      log(`tracker: refusing new actions failed: ${errorMessage(error)}`);
    }
  };
  /** For the fixed set of runs refuseActions left; past the bound they go on unwaited. */
  const waitForActions = async (): Promise<void> => {
    if (
      !(await bounded(
        () => opened.waitForRunningActions(),
        "waiting for the running actions failed",
      ))
    ) {
      log("tracker: a running action did not finish in time; going on anyway");
    }
  };

  let disposing: Promise<void> | undefined;
  return {
    service: service as unknown as TrackerApi,
    refresh: async () => {
      if (disposed) return stopped();
      const cycle = await scheduler.requestRefresh();
      return cycle.outcome === "not-running" && (schedulerStarted || disposed) ? stopped() : cycle;
    },
    onChanged: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onActionEvent: (listener) => {
      actionListeners.add(listener);
      return () => {
        actionListeners.delete(listener);
      };
    },
    pauseActions: async () => {
      if (disposed) return;
      refuseActions();
      await waitForActions();
    },
    resumeActions: () => {
      if (disposed) return;
      try {
        opened.resumeAcceptingActions();
      } catch (error) {
        log(`tracker: taking actions again failed: ${errorMessage(error)}`);
      }
    },
    dispose: () => {
      disposing ??= (async () => {
        disposed = true;
        refuseActions();
        // Each bounded on its own, one after the other (PT's quit): past a bound the store closes
        // under the work, and its next store call ends it with ServiceClosedError (an interrupted
        // run is failed at the next open).
        if (!(await bounded(() => scheduler.stop(), "stopping the sync failed"))) {
          log("tracker: the sync did not stop in time; closing the store anyway");
        }
        await waitForActions();
        try {
          opened.close();
        } catch (error) {
          log(`tracker: closing the store failed: ${errorMessage(error)}`);
        }
      })();
      return disposing;
    },
    ghStatus: () => findGh(deps.baseEnvironment ?? {}, deps.platform),
    available: true,
  };
};
