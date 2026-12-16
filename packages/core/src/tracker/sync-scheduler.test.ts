import { describe, expect, it } from "vitest";

import { ServiceClosedError } from "./errors.js";
import type { RepositorySyncRun } from "./model.js";
import {
  createSyncScheduler,
  DEFAULT_SYNC_INTERVAL_MINUTES,
  MAX_WAIT_MILLISECONDS,
} from "./sync-scheduler.js";
import type { SyncSchedulerService, SyncSchedulerTimer } from "./sync-scheduler.js";

interface Deferred<Value> {
  promise: Promise<Value>;
  resolve: (value: Value) => void;
  reject: (error: unknown) => void;
}

const deferred = <Value>(): Deferred<Value> => {
  let resolve!: (value: Value) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Value>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });
  return { promise, resolve, reject };
};

// Enough turns for the scheduler's promise chain, without any real waiting.
const settle = async () => {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
};

const START_TIME = new Date("2026-06-30T12:00:00.000Z").getTime();

/** A timer and clock in one: firing moves the clock on by the delay that was waited. */
const createFakeTimer = () => {
  const pending = new Map<number, { action: () => void; delay: number }>();
  const clock = { time: START_TIME };
  let nextHandle = 1;
  const timer: SyncSchedulerTimer = {
    set: (action, delay) => {
      const handle = nextHandle;
      nextHandle += 1;
      pending.set(handle, { action, delay });
      return handle;
    },
    clear: (handle) => {
      pending.delete(handle as number);
    },
  };
  return {
    timer,
    clock,
    now: () => new Date(clock.time),
    delays: () => [...pending.values()].map(({ delay }) => delay),
    fire: () => {
      const entries = [...pending.entries()];
      pending.clear();
      for (const [, { action, delay }] of entries) {
        clock.time += delay;
        action();
      }
    },
  };
};

const emptyRun = (): RepositorySyncRun[] => [];

interface FakeRun {
  deferred: Deferred<RepositorySyncRun[]>;
  signal: AbortSignal | undefined;
}

/** Each run waits on its own deferred, so a test decides exactly when it ends. */
const createFakeService = () => {
  const runs: FakeRun[] = [];
  const state = {
    intervalMinutes: 5,
    settingsError: undefined as Error | undefined,
    // Set by a test that needs a settings read to hang until it says so.
    settingsGate: undefined as Promise<void> | undefined,
  };
  const service: SyncSchedulerService = {
    getSettings: async () => {
      await state.settingsGate;
      if (state.settingsError !== undefined) {
        throw state.settingsError;
      }
      return { syncIntervalMinutes: state.intervalMinutes };
    },
    syncAllRepositories: ({ signal } = {}) => {
      const run = { deferred: deferred<RepositorySyncRun[]>(), signal };
      runs.push(run);
      return run.deferred.promise;
    },
  };
  return { service, runs, state };
};

const setup = () => {
  const fakeTimer = createFakeTimer();
  const fake = createFakeService();
  const errors: unknown[] = [];
  const scheduler = createSyncScheduler({
    service: fake.service,
    timer: fakeTimer.timer,
    now: fakeTimer.now,
    onError: (error) => errors.push(error),
  });
  /** Lets `minutes` one-minute waits run out, one at a time. */
  const passMinutes = async (minutes: number) => {
    for (let i = 0; i < minutes; i += 1) {
      fakeTimer.fire();
      await settle();
    }
  };
  /** Runs the first cycle to its end, so the scheduler is waiting. */
  const startAndFinishFirstRun = async () => {
    scheduler.start();
    await settle();
    fake.runs[0]?.deferred.resolve(emptyRun());
    await settle();
  };
  /** Fires the pending wait with its settings read held; call the result to let it through. */
  const wakeWithSettingsHeld = async () => {
    let open!: () => void;
    fake.state.settingsGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    fakeTimer.fire();
    await settle();
    // Only the wake-up's read hangs: anything read from here on goes straight through.
    fake.state.settingsGate = undefined;
    return open;
  };
  return {
    ...fakeTimer,
    ...fake,
    scheduler,
    errors,
    passMinutes,
    startAndFinishFirstRun,
    wakeWithSettingsHeld,
  };
};

describe("createSyncScheduler", () => {
  it("runs once on start, then again one interval after the run ended", async () => {
    const { scheduler, runs, delays, passMinutes } = setup();

    scheduler.start();
    await settle();
    expect(runs).toHaveLength(1);
    // No timer while a run is going: the wait starts when it ends.
    expect(delays()).toEqual([]);

    runs[0]?.deferred.resolve(emptyRun());
    await settle();
    expect(delays()).toEqual([MAX_WAIT_MILLISECONDS]);

    await passMinutes(4);
    expect(runs).toHaveLength(1);
    await passMinutes(1);
    expect(runs).toHaveLength(2);
    runs[1]?.deferred.resolve(emptyRun());
    await scheduler.stop();
  });

  it("counts the interval from the end of the run, not its start", async () => {
    const { scheduler, runs, clock, passMinutes } = setup();

    scheduler.start();
    await settle();
    clock.time += 4 * MAX_WAIT_MILLISECONDS;
    runs[0]?.deferred.resolve(emptyRun());
    await settle();

    await passMinutes(4);
    expect(runs).toHaveLength(1);
    await passMinutes(1);
    expect(runs).toHaveLength(2);
    runs[1]?.deferred.resolve(emptyRun());
    await scheduler.stop();
  });

  it("starts only once", async () => {
    const { scheduler, runs } = setup();

    scheduler.start();
    scheduler.start();
    await settle();

    expect(runs).toHaveLength(1);
    runs[0]?.deferred.resolve(emptyRun());
    await scheduler.stop();
  });

  it("applies a shorter interval within a minute, not after the old wait", async () => {
    const { scheduler, runs, state, passMinutes, startAndFinishFirstRun } = setup();
    state.intervalMinutes = 1440;
    await startAndFinishFirstRun();

    await passMinutes(2);
    expect(runs).toHaveLength(1);

    state.intervalMinutes = 1;
    await passMinutes(1);
    expect(runs).toHaveLength(2);
    runs[1]?.deferred.resolve(emptyRun());
    await scheduler.stop();
  });

  it("a longer interval set during a wait pushes the next run back", async () => {
    const { scheduler, runs, state, passMinutes, startAndFinishFirstRun } = setup();
    await startAndFinishFirstRun();
    await passMinutes(2);

    state.intervalMinutes = 30;
    await passMinutes(27);
    expect(runs).toHaveLength(1);
    await passMinutes(1);
    expect(runs).toHaveLength(2);
    runs[1]?.deferred.resolve(emptyRun());
    await scheduler.stop();
  });

  it("waits only what is left of the interval when under a minute remains", async () => {
    const { scheduler, state, delays, startAndFinishFirstRun } = setup();
    state.intervalMinutes = 0.5;

    await startAndFinishFirstRun();

    expect(delays()).toEqual([30 * 1000]);
    await scheduler.stop();
  });

  it("a clock moved back restarts the wait instead of adding the difference", async () => {
    const { scheduler, runs, clock, passMinutes, startAndFinishFirstRun } = setup();
    await startAndFinishFirstRun();
    clock.time -= 24 * 60 * MAX_WAIT_MILLISECONDS;

    await passMinutes(6);

    expect(runs).toHaveLength(2);
    runs[1]?.deferred.resolve(emptyRun());
    await scheduler.stop();
  });

  it("keeps the last interval when the settings cannot be read", async () => {
    const { scheduler, runs, state, passMinutes, errors, startAndFinishFirstRun } = setup();
    state.intervalMinutes = 7;
    await startAndFinishFirstRun();

    const failure = new Error("settings broke");
    state.settingsError = failure;
    await passMinutes(6);
    expect(runs).toHaveLength(1);
    await passMinutes(1);
    expect(runs).toHaveLength(2);
    expect(new Set(errors)).toEqual(new Set([failure]));
    runs[1]?.deferred.resolve(emptyRun());
    await scheduler.stop();
  });

  it("never hands the timer more than the one-minute wait, however long the interval", async () => {
    const { scheduler, state, delays, startAndFinishFirstRun } = setup();
    state.intervalMinutes = 10 ** 9;

    await startAndFinishFirstRun();

    expect(delays()).toEqual([MAX_WAIT_MILLISECONDS]);
    await scheduler.stop();
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "falls back to the default for an interval of %s, with no hot loop",
    async (intervalMinutes) => {
      const { scheduler, runs, state, delays, passMinutes, startAndFinishFirstRun } = setup();
      state.intervalMinutes = intervalMinutes;
      await startAndFinishFirstRun();
      expect(delays()).toEqual([MAX_WAIT_MILLISECONDS]);

      await passMinutes(DEFAULT_SYNC_INTERVAL_MINUTES - 1);
      expect(runs).toHaveLength(1);
      await passMinutes(1);
      expect(runs).toHaveLength(2);
      runs[1]?.deferred.resolve(emptyRun());
      await scheduler.stop();
    },
  );

  it("a thrown error ends that cycle only: the next one still runs", async () => {
    const { scheduler, runs, delays, passMinutes, errors } = setup();
    const failure = new Error("sync exploded");

    scheduler.start();
    await settle();
    runs[0]?.deferred.reject(failure);
    await settle();

    expect(errors).toEqual([failure]);
    expect(delays()).toEqual([MAX_WAIT_MILLISECONDS]);

    await passMinutes(5);
    expect(runs).toHaveLength(2);
    runs[1]?.deferred.resolve(emptyRun());
    await scheduler.stop();
  });

  it("survives a throwing syncAllRepositories and a throwing error handler", async () => {
    const fakeTimer = createFakeTimer();
    const scheduler = createSyncScheduler({
      service: {
        getSettings: () => Promise.resolve({ syncIntervalMinutes: 5 }),
        syncAllRepositories: () => {
          throw new Error("thrown before any promise");
        },
      },
      timer: fakeTimer.timer,
      now: fakeTimer.now,
      onError: () => {
        throw new Error("the handler broke too");
      },
    });

    const cycle = await scheduler.requestRefresh().then(() => {
      scheduler.start();
      return scheduler.requestRefresh();
    });

    expect(cycle.outcome).toBe("failed");
    expect(cycle.message).toBe("thrown before any promise");
    await settle();
    expect(fakeTimer.delays()).toEqual([MAX_WAIT_MILLISECONDS]);
    await scheduler.stop();
  });

  describe("last cycle", () => {
    it("is the last cycle that ran to its end, completed or failed, with when it ended", async () => {
      const { scheduler, runs, clock, passMinutes } = setup();
      expect(scheduler.lastCycle()).toBeUndefined();

      scheduler.start();
      await settle();
      expect(scheduler.lastCycle()).toBeUndefined();
      clock.time += 30_000;
      runs[0]?.deferred.resolve(emptyRun());
      await settle();
      expect(scheduler.lastCycle()).toEqual({
        outcome: "completed",
        results: [],
        endedAt: new Date(START_TIME + 30_000).toISOString(),
      });

      await passMinutes(5);
      const endedAt = clock.time;
      runs[1]?.deferred.reject(new Error("sync exploded"));
      await settle();
      expect(scheduler.lastCycle()).toEqual({
        outcome: "failed",
        results: [],
        message: "sync exploded",
        endedAt: new Date(endedAt).toISOString(),
      });
      await scheduler.stop();
    });

    it("stays undefined when the scheduler never ran", async () => {
      const { scheduler } = setup();
      expect(await scheduler.requestRefresh()).toEqual({ outcome: "not-running", results: [] });
      expect(scheduler.lastCycle()).toBeUndefined();
    });
  });

  describe("manual refresh", () => {
    it("joins the running cycle instead of starting another, and resolves when it ends", async () => {
      const { scheduler, runs } = setup();
      const results: RepositorySyncRun[] = [
        {
          repositoryId: "r1",
          outcome: "synced",
          mirror: { repositoryId: "r1", outcome: "synced" },
          tracking: { outcome: "tracked", counts: { tracked: 0, markedDeleted: 0, unreadable: 0 } },
          github: {
            outcome: "synced",
            counts: {
              written: 0,
              removed: 0,
              pullRequestFailures: 0,
              headsFetched: 0,
              headFetchFailures: 0,
            },
          },
        },
      ];

      scheduler.start();
      await settle();
      let resolved = false;
      const refresh = scheduler.requestRefresh().then((cycle) => {
        resolved = true;
        return cycle;
      });
      await settle();

      expect(runs).toHaveLength(1);
      expect(resolved).toBe(false);

      runs[0]?.deferred.resolve(results);
      expect(await refresh).toEqual({ outcome: "completed", results });
      expect(runs).toHaveLength(1);
      await scheduler.stop();
    });

    it("a refresh requested late in a run gets no follow-up run", async () => {
      const { scheduler, runs, delays } = setup();

      scheduler.start();
      await settle();
      const late = scheduler.requestRefresh();
      runs[0]?.deferred.resolve(emptyRun());
      await late;
      await settle();

      expect(runs).toHaveLength(1);
      // Back on the normal schedule; asking again now does start a new run.
      expect(delays()).toEqual([MAX_WAIT_MILLISECONDS]);
      const again = scheduler.requestRefresh();
      await settle();
      expect(runs).toHaveLength(2);
      runs[1]?.deferred.resolve(emptyRun());
      await again;
      await scheduler.stop();
    });

    it("when idle runs straight away, replaces the pending timer and restarts the wait", async () => {
      const { scheduler, runs, delays, passMinutes, startAndFinishFirstRun } = setup();
      await startAndFinishFirstRun();
      expect(delays()).toHaveLength(1);

      await passMinutes(4);
      const refresh = scheduler.requestRefresh();
      await settle();
      expect(runs).toHaveLength(2);
      expect(delays()).toEqual([]);

      runs[1]?.deferred.resolve(emptyRun());
      await refresh;
      await settle();
      await passMinutes(4);
      expect(runs).toHaveLength(2);
      await passMinutes(1);
      expect(runs).toHaveLength(3);
      runs[2]?.deferred.resolve(emptyRun());
      await scheduler.stop();
    });

    it("does not run before start or after stop", async () => {
      const { scheduler, runs } = setup();

      expect(await scheduler.requestRefresh()).toEqual({ outcome: "not-running", results: [] });

      scheduler.start();
      await settle();
      runs[0]?.deferred.resolve(emptyRun());
      await scheduler.stop();

      expect(await scheduler.requestRefresh()).toEqual({ outcome: "not-running", results: [] });
      expect(runs).toHaveLength(1);
    });
  });

  describe("stop", () => {
    it("stops the timer: nothing runs afterwards", async () => {
      const { scheduler, runs, delays, startAndFinishFirstRun } = setup();
      await startAndFinishFirstRun();
      expect(delays()).toHaveLength(1);

      await scheduler.stop();

      expect(delays()).toEqual([]);
      expect(runs).toHaveLength(1);
    });

    it("mid-run aborts the signal, waits for the work and schedules nothing", async () => {
      const { scheduler, runs, delays } = setup();

      scheduler.start();
      await settle();
      expect(runs[0]?.signal?.aborted).toBe(false);

      let stopped = false;
      const stopping = scheduler.stop().then(() => {
        stopped = true;
      });
      await settle();

      expect(runs[0]?.signal?.aborted).toBe(true);
      expect(stopped).toBe(false);

      runs[0]?.deferred.resolve(emptyRun());
      await stopping;

      expect(stopped).toBe(true);
      expect(delays()).toEqual([]);
      expect(runs).toHaveLength(1);
    });

    it("a start after stop does nothing, and stopping twice is fine", async () => {
      const { scheduler, runs } = setup();

      await scheduler.stop();
      await scheduler.stop();
      scheduler.start();
      await settle();

      expect(runs).toHaveLength(0);
    });

    it("resolves even when the stopped run fails", async () => {
      const { scheduler, runs, errors } = setup();
      const failure = new Error("failed while stopping");

      scheduler.start();
      await settle();
      const stopping = scheduler.stop();
      runs[0]?.deferred.reject(failure);

      await expect(stopping).resolves.toBeUndefined();
      expect(errors).toEqual([failure]);
    });

    it("during a wake-up schedules nothing and runs nothing", async () => {
      const { scheduler, runs, state, delays, startAndFinishFirstRun, wakeWithSettingsHeld } =
        setup();
      await startAndFinishFirstRun();
      state.intervalMinutes = 1;
      const openSettings = await wakeWithSettingsHeld();

      await scheduler.stop();
      openSettings();
      await settle();

      expect(runs).toHaveLength(1);
      expect(delays()).toEqual([]);
    });
  });

  describe("never overlaps", () => {
    it("refreshes and a second start during a run all join it", async () => {
      const { scheduler, runs } = setup();

      scheduler.start();
      await settle();
      const first = scheduler.requestRefresh();
      scheduler.start();
      const second = scheduler.requestRefresh();
      await settle();

      expect(runs).toHaveLength(1);
      runs[0]?.deferred.resolve(emptyRun());
      expect(await first).toEqual({ outcome: "completed", results: [] });
      expect(await second).toEqual({ outcome: "completed", results: [] });
      expect(runs).toHaveLength(1);
      await scheduler.stop();
    });

    it("a refresh while the next wait is being set up joins the ending cycle", async () => {
      const { scheduler, runs, state, delays } = setup();
      let openSettings!: () => void;
      state.settingsGate = new Promise<void>((resolve) => {
        openSettings = resolve;
      });

      scheduler.start();
      await settle();
      runs[0]?.deferred.resolve(emptyRun());
      await settle();
      let joined = false;
      const refresh = scheduler.requestRefresh().then((cycle) => {
        joined = true;
        return cycle;
      });
      await settle();

      expect(runs).toHaveLength(1);
      expect(joined).toBe(false);

      state.settingsGate = undefined;
      openSettings();
      await refresh;
      await settle();

      // The cycle has let go: one wait pending, and a refresh now starts a new run.
      expect(delays()).toEqual([MAX_WAIT_MILLISECONDS]);
      const next = scheduler.requestRefresh();
      await settle();
      expect(runs).toHaveLength(2);
      expect(delays()).toEqual([]);
      runs[1]?.deferred.resolve(emptyRun());
      await next;
      await scheduler.stop();
    });

    it("a refresh during a wake-up runs once, and the wake-up adds no run or timer", async () => {
      const { scheduler, runs, state, delays, startAndFinishFirstRun, wakeWithSettingsHeld } =
        setup();
      await startAndFinishFirstRun();
      state.intervalMinutes = 1;
      const openSettings = await wakeWithSettingsHeld();

      const refresh = scheduler.requestRefresh();
      await settle();
      expect(runs).toHaveLength(2);

      openSettings();
      await settle();
      expect(runs).toHaveLength(2);
      expect(delays()).toEqual([]);

      runs[1]?.deferred.resolve(emptyRun());
      await refresh;
      await settle();
      expect(delays()).toEqual([MAX_WAIT_MILLISECONDS]);
      await scheduler.stop();
    });

    it("a refresh that finishes during a wake-up leaves a single timer", async () => {
      const { scheduler, runs, delays, startAndFinishFirstRun, wakeWithSettingsHeld } = setup();
      await startAndFinishFirstRun();
      const openSettings = await wakeWithSettingsHeld();

      const refresh = scheduler.requestRefresh();
      await settle();
      runs[1]?.deferred.resolve(emptyRun());
      await refresh;
      await settle();
      expect(delays()).toHaveLength(1);

      openSettings();
      await settle();

      expect(delays()).toHaveLength(1);
      expect(runs).toHaveLength(2);
      await scheduler.stop();
    });
  });

  describe("when the service has closed", () => {
    it("a run ending on it stops the loop and is not reported as a failure", async () => {
      const { scheduler, runs, delays, errors } = setup();

      scheduler.start();
      await settle();
      const refresh = scheduler.requestRefresh();
      runs[0]?.deferred.reject(new ServiceClosedError());

      expect(await refresh).toEqual({ outcome: "not-running", results: [] });
      await settle();
      expect(delays()).toEqual([]);
      expect(errors).toEqual([]);
      expect(await scheduler.requestRefresh()).toEqual({ outcome: "not-running", results: [] });
      expect(runs).toHaveLength(1);
      await scheduler.stop();
    });

    it("a settings read failing on it during a wake-up stops the loop too", async () => {
      const { scheduler, runs, state, delays, fire, errors, startAndFinishFirstRun } = setup();
      await startAndFinishFirstRun();

      state.settingsError = new ServiceClosedError();
      fire();
      await settle();

      expect(delays()).toEqual([]);
      expect(errors).toEqual([]);
      expect(runs).toHaveLength(1);
      await scheduler.stop();
    });

    it("a settings read failing on it after a run schedules nothing", async () => {
      const { scheduler, runs, state, delays, errors } = setup();

      scheduler.start();
      await settle();
      state.settingsError = new ServiceClosedError();
      runs[0]?.deferred.resolve(emptyRun());
      await settle();

      expect(delays()).toEqual([]);
      expect(errors).toEqual([]);
      await scheduler.stop();
    });
  });
});
