import { ServiceClosedError } from "./errors.js";
import type { AppSettings, RepositorySyncRun } from "./model.js";

const MINUTE_MILLISECONDS = 60 * 1000;

/**
 * The `syncIntervalMinutes` default. PT read it from `DEFAULT_APP_SETTINGS`, which lives in the
 * platform store here; core can't import that, so the store reads this number instead.
 */
export const DEFAULT_SYNC_INTERVAL_MINUTES = 3;

/** How a sync run is stopped; `TrackerService`'s sync methods take it (PT `tracker-service.ts`). */
export interface SyncRunOptions {
  /** Stops the run between steps and PRs. A request or git fetch already running finishes first. */
  signal?: AbortSignal | undefined;
}

/** The longest single wait, so a shorter interval in the settings applies within this time. */
export const MAX_WAIT_MILLISECONDS = MINUTE_MILLISECONDS;

export interface SyncSchedulerTimer {
  set(action: () => void, delayMilliseconds: number): unknown;
  clear(handle: unknown): void;
}

/** The part of `TrackerService` the scheduler uses. */
export interface SyncSchedulerService {
  getSettings(): Promise<Pick<AppSettings, "syncIntervalMinutes">>;
  syncAllRepositories(options?: SyncRunOptions): Promise<RepositorySyncRun[]>;
}

export interface SyncSchedulerOptions {
  service: SyncSchedulerService;
  /** Defaults to the real `setTimeout`. */
  timer?: SyncSchedulerTimer;
  /** Defaults to the real clock. */
  now?: () => Date;
  /**
   * Told about failures of the scheduler's own calls; per-repo failures are in the results. A closed
   * service isn't one: it just ends the loop.
   */
  onError?: (error: unknown) => void;
}

/** How one cycle ended: `not-running` means the scheduler isn't started, or has been stopped. */
export interface SyncCycle {
  outcome: "completed" | "failed" | "not-running";
  results: RepositorySyncRun[];
  message?: string;
}

/** A cycle that ran to its end, completed or failed, with when it ended (ISO 8601). */
export interface FinishedSyncCycle extends SyncCycle {
  outcome: "completed" | "failed";
  endedAt: string;
}

export interface SyncScheduler {
  /** Runs a cycle right away, then one interval after each cycle ends. Only the first call counts. */
  start(): void;
  /**
   * Runs a cycle now, or joins the one running; never rejects. No follow-up run: a repo the joined
   * cycle had already read stays as read until the next cycle or refresh.
   */
  requestRefresh(): Promise<SyncCycle>;
  /** The last cycle that ran to its end, so a caller can skip a refresh right after one. */
  lastCycle(): FinishedSyncCycle | undefined;
  /** For good: stops the timer and further repos, and resolves when the current work has ended. */
  stop(): Promise<void>;
}

const realTimer: SyncSchedulerTimer = {
  set: (action, delayMilliseconds) => setTimeout(action, delayMilliseconds),
  clear: (handle) => {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

// Anything else would be a timer that fires at once, over and over.
const usableInterval = (minutes: number): number =>
  Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_SYNC_INTERVAL_MINUTES;

/** Rate-limit waits live in `TrackerService`, so a manual refresh and the CLI honour them too. */
export const createSyncScheduler = ({
  service,
  timer = realTimer,
  now = () => new Date(),
  onError,
}: SyncSchedulerOptions): SyncScheduler => {
  let started = false;
  let stopped = false;
  let pendingTimer: { handle: unknown } | undefined;
  let currentCycle: Promise<SyncCycle> | undefined;
  const cancel = new AbortController();
  let intervalMinutes = DEFAULT_SYNC_INTERVAL_MINUTES;
  let lastCycleEndedAt = 0;
  let lastFinished: FinishedSyncCycle | undefined;

  // A broken handler mustn't become the failure that ends the loop.
  const report = (error: unknown) => {
    try {
      onError?.(error);
    } catch {
      // Nothing left to tell.
    }
  };

  const clearPendingTimer = () => {
    if (pendingTimer !== undefined) {
      timer.clear(pendingTimer.handle);
      pendingTimer = undefined;
    }
  };

  const endLoop = () => {
    stopped = true;
    clearPendingTimer();
    cancel.abort();
  };

  const syncAll = async (): Promise<SyncCycle> => {
    try {
      const results = await service.syncAllRepositories({ signal: cancel.signal });
      return { outcome: "completed", results };
    } catch (error) {
      if (error instanceof ServiceClosedError) {
        endLoop();
        return { outcome: "not-running", results: [] };
      }
      report(error);
      return {
        outcome: "failed",
        results: [],
        message: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const readInterval = async () => {
    try {
      const settings = await service.getSettings();
      intervalMinutes = usableInterval(settings.syncIntervalMinutes);
    } catch (error) {
      if (error instanceof ServiceClosedError) {
        endLoop();
        return;
      }
      report(error);
    }
  };

  const remainingWait = (): number => {
    const time = now().getTime();
    // The clock moved back: wait one interval from now, not until it catches up.
    lastCycleEndedAt = Math.min(lastCycleEndedAt, time);
    return intervalMinutes * MINUTE_MILLISECONDS - (time - lastCycleEndedAt);
  };

  const wait = (milliseconds: number) => {
    pendingTimer = {
      handle: timer.set(
        () => {
          pendingTimer = undefined;
          void wake();
        },
        Math.max(0, Math.min(milliseconds, MAX_WAIT_MILLISECONDS)),
      ),
    };
  };

  const wake = async () => {
    await readInterval();
    // A refresh during the read has its own cycle, which sets up the next wait itself.
    if (stopped || currentCycle !== undefined || pendingTimer !== undefined) {
      return;
    }
    const remaining = remainingWait();
    if (remaining > 0) {
      wait(remaining);
    } else {
      void runCycle();
    }
  };

  const scheduleNext = async () => {
    lastCycleEndedAt = now().getTime();
    await readInterval();
    if (!stopped) {
      wait(remainingWait());
    }
  };

  // Still `currentCycle` while scheduling, so a refresh can't start a run that this timer then overlaps.
  const runCycle = (): Promise<SyncCycle> => {
    clearPendingTimer();
    const cycle = (async () => {
      const finished = await syncAll();
      if (finished.outcome !== "not-running") {
        lastFinished = { ...finished, outcome: finished.outcome, endedAt: now().toISOString() };
      }
      await scheduleNext();
      currentCycle = undefined;
      return finished;
    })();
    currentCycle = cycle;
    return cycle;
  };

  return {
    start: () => {
      if (started || stopped) {
        return;
      }
      started = true;
      void runCycle();
    },
    requestRefresh: () => {
      if (currentCycle !== undefined) {
        return currentCycle;
      }
      return started && !stopped
        ? runCycle()
        : Promise.resolve({ outcome: "not-running", results: [] });
    },
    lastCycle: () => lastFinished,
    stop: async () => {
      endLoop();
      await currentCycle;
    },
  };
};
