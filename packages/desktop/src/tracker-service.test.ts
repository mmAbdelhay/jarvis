import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  type RepositorySyncRun,
  ServiceClosedError,
  type SyncSchedulerTimer,
} from "@jarvis/core/tracker";
import {
  TrackerService,
  type TrackerServiceOptions,
  trackerDataDirectory,
} from "@jarvis/platform/tracker";
import { MESSAGES } from "./messages.js";
import {
  openTrackerService,
  TRACKER_METHODS,
  TrackerUnavailableError,
  createUnavailableTracker,
  type OpenedTracker,
  type TrackerHandleOnlyMethod,
  type TrackerMethod,
  TRACKER_STOP_TIMEOUT_MILLISECONDS,
} from "./tracker-service.js";
import type { ActionEvent } from "@jarvis/core/tracker";

// Opens a real sqlite file in one case; on the Windows runner that can pass 5 s.
vi.setConfig({ testTimeout: 30_000 });

/** A timer that fires only when the test says so. */
const createManualTimer = () => {
  const pending = new Map<number, () => void>();
  const delays = new Map<number, number>();
  let next = 0;
  const timer: SyncSchedulerTimer = {
    set: (action, delayMilliseconds) => {
      next += 1;
      pending.set(next, action);
      delays.set(next, delayMilliseconds);
      return next;
    },
    clear: (handle) => {
      pending.delete(handle as number);
    },
  };
  /** Fires the pending timers set with this delay. */
  const fire = (delayMilliseconds: number) => {
    for (const [handle, action] of [...pending]) {
      if (delays.get(handle) !== delayMilliseconds) continue;
      pending.delete(handle);
      action();
    }
  };
  return { timer, pending, fire };
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/** Lets the scheduler's chained awaits run. */
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

const REPO = { id: "r1", label: "jarvis", owner: "me", name: "jarvis" };
const RUN = { repositoryId: "r1", outcome: "success" } as unknown as RepositorySyncRun;

/** The calls the handle and scheduler make, recorded; everything else is not reached. */
const createFakeService = (initialRepos: unknown[] = []) => {
  const repos = [...initialRepos];
  const calls: string[] = [];
  let sync: () => Promise<RepositorySyncRun[]> = () => Promise.resolve([]);
  let running: () => Promise<void> = () => Promise.resolve();
  const actionListeners = new Set<(event: ActionEvent) => void>();
  const service = {
    listRepositories: vi.fn(async () => {
      calls.push("listRepositories");
      return repos;
    }),
    addRepository: vi.fn(async (input: unknown) => {
      calls.push("addRepository");
      repos.push(input);
      return input;
    }),
    setUpProjectTracker: vi.fn(async (input: unknown) => {
      calls.push("setUpProjectTracker");
      repos.push(REPO);
      return input;
    }),
    updateSettings: vi.fn(async () => {
      calls.push("updateSettings");
      return { syncIntervalMinutes: 3 };
    }),
    removeAccountProfile: vi.fn(async () => {
      calls.push("removeAccountProfile");
      throw new Error("in use");
    }),
    getSettings: vi.fn(async () => ({ syncIntervalMinutes: 3 })),
    // The direct syncs and the access check may write rows and then reject.
    syncRepositoryMirror: vi.fn(async () => {
      throw new Error("fetch failed");
    }),
    syncAllMirrors: vi.fn(async () => {
      throw new Error("fetch failed");
    }),
    syncRepository: vi.fn(async () => {
      throw new Error("github down");
    }),
    checkRepositoryAccess: vi.fn(async () => {
      throw new Error("no access");
    }),
    syncAllRepositories: vi.fn(() => {
      calls.push("syncAllRepositories");
      return sync();
    }),
    close: vi.fn(() => {
      calls.push("close");
    }),
    // P4: the action surface the handle keeps to itself.
    onActionEvent: vi.fn((listener: (event: ActionEvent) => void) => {
      actionListeners.add(listener);
      return () => {
        actionListeners.delete(listener);
      };
    }),
    stopAcceptingActions: vi.fn(() => {
      calls.push("stopAcceptingActions");
    }),
    resumeAcceptingActions: vi.fn(() => {
      calls.push("resumeAcceptingActions");
    }),
    waitForRunningActions: vi.fn(() => {
      calls.push("waitForRunningActions");
      return running();
    }),
  };
  return {
    service,
    calls,
    /** Sends an action event as the service would. */
    emit: (event: ActionEvent) => {
      for (const listener of [...actionListeners]) listener(event);
    },
    actionListeners,
    setRunning: (next: () => Promise<void>) => {
      running = next;
    },
    setSync: (next: () => Promise<RepositorySyncRun[]>) => {
      sync = next;
    },
    opened: service as unknown as OpenedTracker,
  };
};

const openWith = (fake: ReturnType<typeof createFakeService>, timer: SyncSchedulerTimer) =>
  openTrackerService({
    platform: "linux",
    home: "/nowhere",
    open: () => Promise.resolve(fake.opened),
    timer,
    log: () => undefined,
  });

describe("TRACKER_METHODS", () => {
  it("lists every public TrackerService method but close, each once", () => {
    // A method Task 7 (or a later phase) adds must be listed as a read or a write, or kept to the
    // handle (close, and P4's action events and quit waits).
    expectTypeOf<
      Exclude<keyof TrackerService, TrackerMethod | TrackerHandleOnlyMethod>
    >().toEqualTypeOf<never>();
    expect(new Set(TRACKER_METHODS).size).toBe(TRACKER_METHODS.length);
  });
});

// The P2 methods (features, matrix, attention, holds): which tell listeners and which don't.
const ORGANISE_WRITES = [
  "createFeature",
  "updateFeature",
  "link",
  "unlink",
  "acceptSuggestion",
  "dismissSuggestion",
  "archiveFeature",
  "setHold",
  "releaseHold",
] as const;

// getMatrix and the status reads may save the matrix snapshot (keepStatusSnapshot), but that only
// feeds the next launch's first screen: nothing a listener shows changed (PT's MCP host noted no
// write for them either).
const P2_READS = [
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
] as const;

/** Every TRACKER_METHODS method answering `{ answeredBy }`, or rejecting with `failure`. */
const createAnsweringService = (failure?: Error) => {
  const calls: Array<[string, unknown[]]> = [];
  const service: Record<string, unknown> = {
    listRepositories: vi.fn(async () => []),
    close: vi.fn(),
    onActionEvent: vi.fn(() => () => undefined),
    stopAcceptingActions: vi.fn(),
    resumeAcceptingActions: vi.fn(),
    waitForRunningActions: vi.fn(async () => undefined),
  };
  for (const method of TRACKER_METHODS) {
    if (method === "listRepositories") continue;
    service[method] = vi.fn(async (...args: unknown[]) => {
      calls.push([method, args]);
      if (failure !== undefined) throw failure;
      return { answeredBy: method };
    });
  }
  return { calls, opened: service as unknown as OpenedTracker };
};

describe("TRACKER_METHODS P2 classification", () => {
  it("lists every P2 organise write and read", () => {
    for (const method of [...ORGANISE_WRITES, ...P2_READS]) {
      expect(TRACKER_METHODS, method).toContain(method);
    }
  });

  it.each(ORGANISE_WRITES)("tells listeners once after %s succeeds", async (method) => {
    const fake = createAnsweringService();
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer: createManualTimer().timer,
      log: () => undefined,
    });
    const listener = vi.fn();
    handle.onChanged(listener);

    const call = handle.service[method] as (...input: unknown[]) => Promise<unknown>;
    await expect(call("F-0001", "x")).resolves.toEqual({ answeredBy: method });
    expect(fake.calls).toEqual([[method, ["F-0001", "x"]]]);
    expect(listener).toHaveBeenCalledTimes(1);
    await handle.dispose();
  });

  it.each(ORGANISE_WRITES)("does not tell listeners after %s rejects", async (method) => {
    const fake = createAnsweringService(new Error("conflict"));
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer: createManualTimer().timer,
      log: () => undefined,
    });
    const listener = vi.fn();
    handle.onChanged(listener);

    const call = handle.service[method] as (...input: unknown[]) => Promise<unknown>;
    await expect(call("F-0001")).rejects.toThrow("conflict");
    expect(listener).not.toHaveBeenCalled();
    await handle.dispose();
  });

  it.each(P2_READS)("does not tell listeners after the read %s", async (method) => {
    const fake = createAnsweringService();
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer: createManualTimer().timer,
      log: () => undefined,
    });
    const listener = vi.fn();
    handle.onChanged(listener);

    const call = handle.service[method] as (...input: unknown[]) => Promise<unknown>;
    await expect(call("a", "b", "c")).resolves.toEqual({ answeredBy: method });
    expect(fake.calls).toEqual([[method, ["a", "b", "c"]]]);
    expect(listener).not.toHaveBeenCalled();
    await handle.dispose();
  });
});

// P4: the action surface. Confirming, deciding and aborting can store a row and then reject (a
// refused plan is logged as an expired action; an overdue request expires before the decision
// fails; an abort removes the worktree before its record closes), so listeners hear after those
// however they end. planAction only stores the plan, which no screen lists until it is confirmed
// (PT's MCP host noted execute_plan, not plan_action, as a write).
const ACTION_SETTLED_WRITES = [
  "confirmPlan",
  "approveAction",
  "overrideGuard",
  "rejectAction",
  "abortConflict",
] as const;

const ACTION_WRITES = ["updateApprovalOverrides"] as const;

const ACTION_READS = [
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

const openAnswering = (fake: ReturnType<typeof createAnsweringService>) =>
  openTrackerService({
    platform: "linux",
    home: "/nowhere",
    open: () => Promise.resolve(fake.opened),
    timer: createManualTimer().timer,
    log: () => undefined,
  });

describe("TRACKER_METHODS P4 classification", () => {
  it("lists every P4 action method on the service, and keeps the action events and quit waits to the handle", async () => {
    for (const method of [...ACTION_SETTLED_WRITES, ...ACTION_WRITES, ...ACTION_READS]) {
      expect(TRACKER_METHODS, method).toContain(method);
    }
    const handle = await openAnswering(createAnsweringService());
    for (const method of [
      "onActionEvent",
      "stopAcceptingActions",
      "resumeAcceptingActions",
      "waitForRunningActions",
    ]) {
      expect(TRACKER_METHODS as readonly string[], method).not.toContain(method);
      expect(Object.hasOwn(handle.service, method), method).toBe(false);
    }
    await handle.dispose();
  });

  it.each([...ACTION_SETTLED_WRITES, ...ACTION_WRITES])(
    "tells listeners once after %s succeeds",
    async (method) => {
      const fake = createAnsweringService();
      const handle = await openAnswering(fake);
      const listener = vi.fn();
      handle.onChanged(listener);

      const call = handle.service[method] as (...input: unknown[]) => Promise<unknown>;
      await expect(call("action-1", "x")).resolves.toEqual({ answeredBy: method });
      expect(fake.calls).toEqual([[method, ["action-1", "x"]]]);
      expect(listener).toHaveBeenCalledTimes(1);
      await handle.dispose();
    },
  );

  it.each(ACTION_SETTLED_WRITES)(
    "tells listeners after %s even when it rejects",
    async (method) => {
      const fake = createAnsweringService(new Error("no longer waiting"));
      const handle = await openAnswering(fake);
      const listener = vi.fn();
      handle.onChanged(listener);

      const call = handle.service[method] as (...input: unknown[]) => Promise<unknown>;
      await expect(call("action-1")).rejects.toThrow("no longer waiting");
      expect(listener).toHaveBeenCalledTimes(1);
      await handle.dispose();
    },
  );

  it.each(ACTION_WRITES)("does not tell listeners after %s rejects", async (method) => {
    const fake = createAnsweringService(new Error("no such repo"));
    const handle = await openAnswering(fake);
    const listener = vi.fn();
    handle.onChanged(listener);

    const call = handle.service[method] as (...input: unknown[]) => Promise<unknown>;
    await expect(call({})).rejects.toThrow("no such repo");
    expect(listener).not.toHaveBeenCalled();
    await handle.dispose();
  });

  it.each(ACTION_READS)("does not tell listeners after the read %s", async (method) => {
    const fake = createAnsweringService();
    const handle = await openAnswering(fake);
    const listener = vi.fn();
    handle.onChanged(listener);

    const call = handle.service[method] as (...input: unknown[]) => Promise<unknown>;
    await expect(call("a", "b")).resolves.toEqual({ answeredBy: method });
    expect(fake.calls).toEqual([[method, ["a", "b"]]]);
    expect(listener).not.toHaveBeenCalled();
    await handle.dispose();
  });
});

describe("openTrackerService when the store won't open", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "tracker-handle-"));
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it("returns an unavailable handle when the db path is a directory, every call rejecting", async () => {
    const dataDirectory = trackerDataDirectory(home);
    mkdirSync(join(dataDirectory, "tracker.db"), { recursive: true });
    const underlying = await TrackerService.open({ platform: "linux", dataDirectory }).then(
      (service) => {
        service.close();
        throw new Error("expected the store to refuse a directory");
      },
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    const logged: string[] = [];

    const handle = await openTrackerService({
      platform: "linux",
      home,
      log: (line) => logged.push(line),
    });

    expect(handle.available).toBe(false);
    expect(logged.join("\n")).toContain(underlying);
    const service = handle.service as unknown as Record<string, () => Promise<unknown>>;
    for (const method of TRACKER_METHODS) {
      const failure = await service[method]?.().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure, method).toBeInstanceOf(TrackerUnavailableError);
      expect((failure as Error).message).toBe(`${MESSAGES.trackerUnavailable("en")} ${underlying}`);
    }
    const cycle = await handle.refresh();
    expect(cycle).toMatchObject({ outcome: "failed", results: [] });
    expect(cycle.message).toContain(underlying);
    expect(typeof handle.onChanged(() => undefined)).toBe("function");
    expect(typeof handle.onActionEvent(() => undefined)).toBe("function");
    // No store, so no action to pause for a hand-over to jarvisd.
    await expect(handle.pauseActions()).resolves.toBeUndefined();
    expect(() => {
      handle.resumeActions();
    }).not.toThrow();
    await expect(handle.dispose()).resolves.toBeUndefined();
  });

  it("uses the given language and the open function's error", async () => {
    const handle = await openTrackerService({
      platform: "linux",
      home,
      language: "ar",
      open: () => Promise.reject(new Error("newer schema")),
      log: () => undefined,
    });

    await expect(handle.service.listRepositories()).rejects.toThrow(
      `${MESSAGES.trackerUnavailable("ar")} newer schema`,
    );
  });
});

describe("openTrackerService with the store open", () => {
  it("opens the store in the tracker folder of the given home, for the given platform, keeping the status snapshot", async () => {
    const fake = createFakeService();
    const open = vi.fn(() => Promise.resolve(fake.opened));

    const handle = await openTrackerService({
      platform: "darwin",
      home: "/home/someone",
      open,
      timer: createManualTimer().timer,
    });

    expect(handle.available).toBe(true);
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: "darwin",
        dataDirectory: trackerDataDirectory("/home/someone"),
        // As PT's app: each status run saves the matrix the next launch shows at once.
        keepStatusSnapshot: true,
        // As PT's app: a run the last quit (or a crash) cut short is failed at open.
        recoverInterruptedActions: true,
      }),
    );
    await handle.dispose();
  });

  it("does not start the scheduler while there are no repos", async () => {
    const fake = createFakeService();
    const { timer, pending } = createManualTimer();

    const handle = await openWith(fake, timer);
    await settle();

    expect(fake.service.syncAllRepositories).not.toHaveBeenCalled();
    expect(pending.size).toBe(0);
    await expect(handle.refresh()).resolves.toMatchObject({ outcome: "not-running" });
    expect(fake.service.syncAllRepositories).not.toHaveBeenCalled();
    await handle.dispose();
  });

  // D8 idle is not the end: a refresh before the first repo synced nothing, and isn't `stopped`.
  it("answers a refresh after dispose has begun as stopped, without asking the scheduler", async () => {
    const fake = createFakeService();
    const handle = await openWith(fake, createManualTimer().timer);

    const disposing = handle.dispose();

    await expect(handle.refresh()).resolves.toEqual({ outcome: "stopped", results: [] });
    await disposing;
    await expect(handle.refresh()).resolves.toEqual({ outcome: "stopped", results: [] });
    expect(fake.service.syncAllRepositories).not.toHaveBeenCalled();
  });

  it("answers a refresh as stopped once a closed store has ended the scheduler's loop", async () => {
    const fake = createFakeService([REPO]);
    const { timer } = createManualTimer();
    const handle = await openWith(fake, timer);
    await settle();
    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(1);

    fake.setSync(() => Promise.reject(new ServiceClosedError()));
    // The cycle that meets the closed store, then every refresh after it.
    await expect(handle.refresh()).resolves.toEqual({ outcome: "stopped", results: [] });
    await expect(handle.refresh()).resolves.toEqual({ outcome: "stopped", results: [] });
    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(2);
    await handle.dispose();
  });

  it("starts the scheduler after open when a repo exists", async () => {
    const fake = createFakeService([REPO]);
    const { timer, pending } = createManualTimer();

    const handle = await openWith(fake, timer);
    await settle();

    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(1);
    // The next cycle waits on the timer.
    expect(pending.size).toBe(1);
    await handle.dispose();
  });

  it("starts the scheduler the first time a repo is added through the handle", async () => {
    const fake = createFakeService();
    const { timer } = createManualTimer();
    const handle = await openWith(fake, timer);

    await handle.service.addRepository(REPO as never);
    await settle();

    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(1);
    await expect(handle.refresh()).resolves.toMatchObject({ outcome: "completed" });
    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(2);
    // A second repo doesn't start a second loop.
    await handle.service.addRepository({ ...REPO, id: "r2" } as never);
    await settle();
    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(2);
    await handle.dispose();
  });

  it("starts the scheduler the first time a project's tracker is set up", async () => {
    const fake = createFakeService();
    const { timer } = createManualTimer();
    const handle = await openWith(fake, timer);

    await handle.service.setUpProjectTracker({
      projectKey: "github.com/me/jarvis",
      projectName: "jarvis",
    } as never);
    await settle();

    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(1);
    await handle.dispose();
  });

  it("tells listeners after a successful write, not after a read or a failed write", async () => {
    const fake = createFakeService();
    const handle = await openWith(fake, createManualTimer().timer);
    const listener = vi.fn();
    const unsubscribe = handle.onChanged(listener);

    await handle.service.updateSettings({ syncIntervalMinutes: 5 });
    expect(listener).toHaveBeenCalledTimes(1);
    await handle.service.listRepositories();
    expect(listener).toHaveBeenCalledTimes(1);
    await expect(handle.service.removeAccountProfile("p1")).rejects.toThrow("in use");
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    await handle.service.updateSettings({ syncIntervalMinutes: 6 });
    expect(listener).toHaveBeenCalledTimes(1);
    await handle.dispose();
  });

  it("tells listeners after each finished cycle with results", async () => {
    const fake = createFakeService([REPO]);
    const running = deferred<RepositorySyncRun[]>();
    fake.setSync(() => running.promise);
    const listener = vi.fn();
    const handle = await openWith(fake, createManualTimer().timer);
    handle.onChanged(listener);
    await settle();
    expect(listener).not.toHaveBeenCalled();

    running.resolve([RUN]);
    await settle();
    expect(listener).toHaveBeenCalledTimes(1);

    fake.setSync(() => Promise.resolve([RUN]));
    await handle.refresh();
    expect(listener).toHaveBeenCalledTimes(2);
    await handle.dispose();
  });

  it("does not tell listeners after a cycle with no results", async () => {
    // The last repo removed, or every repo disabled: the loop keeps running over nothing.
    const fake = createFakeService([REPO]);
    const listener = vi.fn();
    const handle = await openWith(fake, createManualTimer().timer);
    handle.onChanged(listener);
    await settle();
    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(1);

    await handle.refresh();
    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(2);
    expect(listener).not.toHaveBeenCalled();
    await handle.dispose();
  });

  it("tells listeners after a cycle that threw", async () => {
    const fake = createFakeService([REPO]);
    const running = deferred<RepositorySyncRun[]>();
    fake.setSync(() => running.promise.then(() => Promise.reject(new Error("db locked"))));
    const listener = vi.fn();
    const handle = await openWith(fake, createManualTimer().timer);
    handle.onChanged(listener);
    await settle();
    expect(listener).not.toHaveBeenCalled();

    running.resolve([]);
    await settle();
    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
    await handle.dispose();
  });

  it.each([
    ["syncRepositoryMirror", ["r1"]],
    ["syncAllMirrors", []],
    ["syncRepository", ["r1"]],
    ["checkRepositoryAccess", [{}]],
  ] as const)("tells listeners after %s even when it rejects", async (method, args) => {
    const fake = createFakeService();
    const handle = await openWith(fake, createManualTimer().timer);
    const listener = vi.fn();
    handle.onChanged(listener);

    const call = handle.service[method] as (...input: unknown[]) => Promise<unknown>;
    await expect(call(...args)).rejects.toThrow();
    expect(listener).toHaveBeenCalledTimes(1);
    await handle.dispose();
  });

  it("tells listeners after a direct syncAllRepositories that rejects", async () => {
    const fake = createFakeService();
    fake.setSync(() => Promise.reject(new Error("db locked")));
    const handle = await openWith(fake, createManualTimer().timer);
    const listener = vi.fn();
    handle.onChanged(listener);

    await expect(handle.service.syncAllRepositories()).rejects.toThrow("db locked");
    expect(listener).toHaveBeenCalledTimes(1);
    await handle.dispose();
  });

  it("starts the scheduler when the repos can't be read at open", async () => {
    const fake = createFakeService([REPO]);
    fake.service.listRepositories.mockRejectedValueOnce(new Error("disk error"));
    const { timer, pending } = createManualTimer();
    const logged: string[] = [];
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer,
      log: (line) => logged.push(line),
    });
    await settle();

    expect(handle.available).toBe(true);
    expect(logged.join("\n")).toContain("disk error");
    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(1);
    expect(pending.size).toBe(1);
    await expect(handle.refresh()).resolves.toMatchObject({ outcome: "completed" });
    await handle.dispose();
  });

  it("calls no listener after dispose", async () => {
    const fake = createFakeService([REPO]);
    const handle = await openWith(fake, createManualTimer().timer);
    await settle();
    const listener = vi.fn();
    handle.onChanged(listener);
    await handle.dispose();

    await handle.service.updateSettings({ syncIntervalMinutes: 5 });
    await expect(handle.service.syncRepository("r1" as never)).rejects.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });

  it("dispose twice closes once", async () => {
    const fake = createFakeService();
    const handle = await openWith(fake, createManualTimer().timer);

    await Promise.all([handle.dispose(), handle.dispose()]);
    await handle.dispose();
    expect(fake.service.close).toHaveBeenCalledTimes(1);
  });

  it("dispose resolves when close throws", async () => {
    const fake = createFakeService();
    fake.service.close.mockImplementationOnce(() => {
      throw new Error("busy");
    });
    const logged: string[] = [];
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer: createManualTimer().timer,
      log: (line) => logged.push(line),
    });

    await expect(handle.dispose()).resolves.toBeUndefined();
    expect(logged.join("\n")).toContain("busy");
  });

  it("dispose resolves and closes when the scheduler's stop rejects", async () => {
    const fake = createFakeService();
    const { timer, pending } = createManualTimer();
    const logged: string[] = [];
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer,
      createScheduler: () => ({
        start: () => undefined,
        requestRefresh: () => Promise.resolve({ outcome: "not-running", results: [] }),
        lastCycle: () => undefined,
        stop: () => Promise.reject(new Error("stuck")),
      }),
      log: (line) => logged.push(line),
    });

    await expect(handle.dispose()).resolves.toBeUndefined();
    expect(fake.service.close).toHaveBeenCalledTimes(1);
    expect(logged.join("\n")).toContain("stuck");
    expect(pending.size).toBe(0);
  });

  it("dispose waits for the running cycle, then closes the service", async () => {
    const fake = createFakeService([REPO]);
    const running = deferred<RepositorySyncRun[]>();
    fake.setSync(() => running.promise);
    const { timer, pending } = createManualTimer();
    const handle = await openWith(fake, timer);
    await settle();
    expect(fake.service.syncAllRepositories).toHaveBeenCalledTimes(1);
    const signal = fake.service.syncAllRepositories.mock.calls[0] as unknown as [
      { signal: AbortSignal },
    ];

    let disposed = false;
    const disposing = handle.dispose().then(() => {
      disposed = true;
    });
    await settle();

    // The scheduler asked the cycle to stop, and waits for it.
    expect(signal[0].signal.aborted).toBe(true);
    expect(disposed).toBe(false);
    expect(fake.service.close).not.toHaveBeenCalled();

    running.resolve([]);
    await disposing;
    expect(fake.service.close).toHaveBeenCalledTimes(1);
    expect(fake.calls.at(-1)).toBe("close");
    expect(pending.size).toBe(0);
    // Twice is harmless.
    await handle.dispose();
    expect(fake.service.close).toHaveBeenCalledTimes(1);
  });

  it("dispose closes the service after the stop bound when the cycle never stops", async () => {
    const fake = createFakeService([REPO]);
    const { timer, pending, fire } = createManualTimer();
    const stop = vi.fn(() => new Promise<void>(() => undefined));
    const logged: string[] = [];
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer,
      createScheduler: () => ({
        start: () => undefined,
        requestRefresh: () => Promise.resolve({ outcome: "not-running", results: [] }),
        lastCycle: () => undefined,
        stop,
      }),
      log: (line) => logged.push(line),
    });

    let disposed = false;
    const disposing = handle.dispose().then(() => {
      disposed = true;
    });
    await settle();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(disposed).toBe(false);
    expect(fake.service.close).not.toHaveBeenCalled();

    fire(TRACKER_STOP_TIMEOUT_MILLISECONDS);
    await disposing;
    expect(fake.service.close).toHaveBeenCalledTimes(1);
    expect(logged.join("\n")).toContain("did not stop in time");
    expect(pending.size).toBe(0);
  });
  it("passes the service's action events to its listeners until each unsubscribes", async () => {
    const fake = createFakeService();
    const handle = await openWith(fake, createManualTimer().timer);
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = handle.onActionEvent(first);
    handle.onActionEvent(second);
    const event = {
      type: "action-changed",
      action: { actionId: "action-1", state: "running" },
    } as unknown as ActionEvent;

    fake.emit(event);
    stopFirst();
    fake.emit(event);

    expect(first).toHaveBeenCalledExactlyOnceWith(event);
    expect(second).toHaveBeenCalledTimes(2);
    // An action event is not a change notice: tracker:actionChanged carries it (PT's split).
    await handle.dispose();
  });

  it("keeps a throwing action listener from the others, logging it", async () => {
    const fake = createFakeService();
    const logged: string[] = [];
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer: createManualTimer().timer,
      log: (line) => logged.push(line),
    });
    const after = vi.fn();
    handle.onActionEvent(() => {
      throw new Error("renderer gone");
    });
    handle.onActionEvent(after);

    expect(() => {
      fake.emit({ type: "approval-requested", action: {} } as unknown as ActionEvent);
    }).not.toThrow();

    expect(after).toHaveBeenCalledTimes(1);
    expect(logged.join("\n")).toContain("renderer gone");
    await handle.dispose();
  });

  it("calls no action listener once dispose has begun", async () => {
    const fake = createFakeService();
    const handle = await openWith(fake, createManualTimer().timer);
    const listener = vi.fn();
    handle.onActionEvent(listener);

    const disposing = handle.dispose();
    // A run that ends while dispose waits for it still emits; nothing is told then (PT's quit
    // unsubscribed the action events).
    fake.emit({ type: "action-changed", action: {} } as unknown as ActionEvent);
    await disposing;

    expect(listener).not.toHaveBeenCalled();
  });

  it("dispose stops accepting actions first, waits for the running ones, then closes", async () => {
    const fake = createFakeService([REPO]);
    const actions = deferred<void>();
    fake.setRunning(() => actions.promise);
    const handle = await openWith(fake, createManualTimer().timer);
    await settle();

    let disposed = false;
    const disposing = handle.dispose().then(() => {
      disposed = true;
    });
    await settle();

    expect(fake.calls.indexOf("stopAcceptingActions")).toBeGreaterThan(-1);
    expect(fake.calls.indexOf("stopAcceptingActions")).toBeLessThan(
      fake.calls.indexOf("waitForRunningActions"),
    );
    expect(disposed).toBe(false);
    expect(fake.service.close).not.toHaveBeenCalled();

    actions.resolve();
    await disposing;
    expect(fake.calls.at(-1)).toBe("close");
    expect(fake.service.stopAcceptingActions).toHaveBeenCalledTimes(1);
  });

  it("dispose closes the store after the bound when a running action never finishes", async () => {
    const fake = createFakeService();
    fake.setRunning(() => new Promise<void>(() => undefined));
    const { timer, pending, fire } = createManualTimer();
    const logged: string[] = [];
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer,
      log: (line) => logged.push(line),
    });

    let disposed = false;
    const disposing = handle.dispose().then(() => {
      disposed = true;
    });
    await settle();
    expect(disposed).toBe(false);
    expect(fake.service.close).not.toHaveBeenCalled();

    // PT's bound (STOP_TIMEOUT_MILLISECONDS), the same as the scheduler stop's.
    fire(TRACKER_STOP_TIMEOUT_MILLISECONDS);
    await disposing;
    expect(fake.service.close).toHaveBeenCalledTimes(1);
    expect(logged.join("\n")).toContain("a running action did not finish in time");
    expect(logged.join("\n")).not.toContain("the sync did not stop in time");
    expect(pending.size).toBe(0);
  });

  it("dispose waits for the running actions only once the sync stopped, each within its own bound", async () => {
    const fake = createFakeService([REPO]);
    fake.setRunning(() => new Promise<void>(() => undefined));
    const { timer, pending, fire } = createManualTimer();
    const logged: string[] = [];
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer,
      createScheduler: () => ({
        start: () => undefined,
        requestRefresh: () => Promise.resolve({ outcome: "not-running", results: [] }),
        lastCycle: () => undefined,
        stop: () => new Promise<void>(() => undefined),
      }),
      log: (line) => logged.push(line),
    });

    let disposed = false;
    const disposing = handle.dispose().then(() => {
      disposed = true;
    });
    await settle();
    // As PT's quit: first the scheduler (up to 5 s), and only then the running actions.
    expect(fake.calls).toContain("stopAcceptingActions");
    expect(fake.calls).not.toContain("waitForRunningActions");

    fire(TRACKER_STOP_TIMEOUT_MILLISECONDS);
    await settle();
    expect(logged.join("\n")).toContain("the sync did not stop in time");
    expect(fake.calls).toContain("waitForRunningActions");
    // The actions have a bound of their own, not what was left of the scheduler's.
    expect(disposed).toBe(false);
    expect(fake.service.close).not.toHaveBeenCalled();

    fire(TRACKER_STOP_TIMEOUT_MILLISECONDS);
    await disposing;
    expect(logged.join("\n")).toContain("a running action did not finish in time");
    expect(fake.calls.at(-1)).toBe("close");
    expect(pending.size).toBe(0);
  });

  it("pauseActions refuses new actions and waits, bounded, for the running ones, leaving the store open", async () => {
    const fake = createFakeService([REPO]);
    const actions = deferred<void>();
    fake.setRunning(() => actions.promise);
    const handle = await openWith(fake, createManualTimer().timer);
    await settle();

    let paused = false;
    const pausing = handle.pauseActions().then(() => {
      paused = true;
    });
    await settle();
    expect(fake.calls.indexOf("stopAcceptingActions")).toBeGreaterThan(-1);
    expect(fake.calls.indexOf("stopAcceptingActions")).toBeLessThan(
      fake.calls.indexOf("waitForRunningActions"),
    );
    expect(paused).toBe(false);

    actions.resolve();
    await pausing;
    // The in-process core still serves reads until its own shutdown closes the store.
    expect(fake.service.close).not.toHaveBeenCalled();
    await expect(handle.service.listRepositories()).resolves.toEqual([REPO]);

    handle.resumeActions();
    expect(fake.calls.at(-1)).toBe("resumeAcceptingActions");
    await handle.dispose();
    // Not after dispose: the store is closed.
    handle.resumeActions();
    expect(fake.service.resumeAcceptingActions).toHaveBeenCalledTimes(1);
  });

  it("pauseActions gives up on an action that never finishes after the bound, and never rejects", async () => {
    const fake = createFakeService();
    fake.setRunning(() => new Promise<void>(() => undefined));
    const { timer, pending, fire } = createManualTimer();
    const logged: string[] = [];
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer,
      log: (line) => logged.push(line),
    });

    const pausing = handle.pauseActions();
    await settle();
    fire(TRACKER_STOP_TIMEOUT_MILLISECONDS);
    await expect(pausing).resolves.toBeUndefined();
    expect(logged.join("\n")).toContain("a running action did not finish in time");
    expect(fake.service.close).not.toHaveBeenCalled();
    expect(pending.size).toBe(0);

    fake.service.stopAcceptingActions.mockImplementationOnce(() => {
      throw new Error("closed already");
    });
    fake.setRunning(() => Promise.reject(new Error("store gone")));
    await expect(handle.pauseActions()).resolves.toBeUndefined();
    expect(logged.join("\n")).toContain("closed already");
    expect(logged.join("\n")).toContain("store gone");
  });

  it("dispose still closes when stopAcceptingActions or waitForRunningActions throws", async () => {
    const fake = createFakeService();
    fake.service.stopAcceptingActions.mockImplementationOnce(() => {
      throw new Error("closed already");
    });
    fake.setRunning(() => Promise.reject(new Error("store gone")));
    const logged: string[] = [];
    const handle = await openTrackerService({
      platform: "linux",
      home: "/nowhere",
      open: () => Promise.resolve(fake.opened),
      timer: createManualTimer().timer,
      log: (line) => logged.push(line),
    });

    await expect(handle.dispose()).resolves.toBeUndefined();
    expect(fake.service.close).toHaveBeenCalledTimes(1);
    expect(logged.join("\n")).toContain("closed already");
    expect(logged.join("\n")).toContain("store gone");
  });
});

describe("baseEnvironment and ghStatus", () => {
  const openRecording = async (
    baseEnvironment?: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = "darwin",
  ) => {
    const fake = createFakeService();
    const seen: TrackerServiceOptions[] = [];
    const handle = await openTrackerService({
      platform,
      home: "/nowhere",
      open: (options) => {
        seen.push(options);
        return Promise.resolve(fake.opened);
      },
      timer: createManualTimer().timer,
      log: () => undefined,
      baseEnvironment,
    });
    return { handle, seen };
  };

  it("passes baseEnvironment to the platform open", async () => {
    const { handle, seen } = await openRecording({ PATH: "/opt/homebrew/bin:/usr/bin" });
    expect(seen[0]?.baseEnvironment?.PATH).toBe("/opt/homebrew/bin:/usr/bin");
    await handle.dispose();
  });

  it("ghStatus finds gh on the given PATH", async () => {
    const directory = mkdtempSync(join(tmpdir(), "jarvis-gh-"));
    try {
      // The same platform names the binary and opens the handle, so the lookup and the fake agree.
      const platform = process.platform;
      const file = join(directory, platform === "win32" ? "gh.exe" : "gh");
      writeFileSync(file, "#!/bin/sh\n");
      chmodSync(file, 0o755);
      const found = await openRecording({ PATH: directory }, platform);
      await expect(found.handle.ghStatus()).resolves.toEqual({ installed: true, path: file });
      await found.handle.dispose();
      const missing = await openRecording({ PATH: "/nonexistent" }, platform);
      await expect(missing.handle.ghStatus()).resolves.toEqual({ installed: false });
      await missing.handle.dispose();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("an unavailable handle still answers ghStatus", async () => {
    const handle = createUnavailableTracker("broken", "en", { PATH: "/nonexistent" });
    await expect(handle.ghStatus()).resolves.toEqual({ installed: false });
  });
});
