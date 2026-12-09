import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  activateWhenLocked,
  createStartTimeReader,
  createWorkspaceLock,
  linuxStartTime,
  releaseWorkspaceLock,
  type Liveness,
} from "./workspace-lock.js";

const DIR = "/state";
const LOCK = join(DIR, "workspace.lock");

function memoryFs(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    fs: {
      readFile: (path: string) => files.get(path),
      createExclusive: (path: string, data: string) => {
        if (files.has(path)) return false;
        files.set(path, data);
        return true;
      },
      rm: (path: string) => {
        files.delete(path);
      },
    },
  };
}

/** A little world of processes: pid → start time, and which ones answer EPERM. */
function world(processes: Record<number, string | undefined>) {
  const alive = new Map(Object.entries(processes).map(([pid, start]) => [Number(pid), start]));
  return {
    alive,
    probe: (pid: number): Liveness => (alive.has(pid) ? "alive" : "dead"),
    startTimeOf: (pid: number) => alive.get(pid),
  };
}

function lockFor(mem: ReturnType<typeof memoryFs>, w: ReturnType<typeof world>, pid: number) {
  return createWorkspaceLock({
    fs: mem.fs,
    dir: DIR,
    pid,
    probe: w.probe,
    startTimeOf: w.startTimeOf,
  });
}

describe("workspace lock", () => {
  it("is held by one core at a time and records pid and start time", () => {
    const mem = memoryFs();
    const w = world({ 100: "t100", 200: "t200" });
    const app = lockFor(mem, w, 100);
    const daemon = lockFor(mem, w, 200);
    expect(app.tryAcquire()).toBe(true);
    expect(mem.files.get(LOCK)).toBe("100 t100\n");
    expect(daemon.tryAcquire()).toBe(false);
    app.release();
    expect(daemon.tryAcquire()).toBe(true);
  });

  it("counts a reused pid with a different start time as stale", () => {
    const mem = memoryFs({ [LOCK]: "100 old-start\n" });
    const w = world({ 100: "new-start", 200: "t200" });
    expect(lockFor(mem, w, 200).tryAcquire()).toBe(true);
    expect(mem.files.get(LOCK)).toBe("200 t200\n");
  });

  it("takes the lock back when the pid was reused by this very process", () => {
    const mem = memoryFs({ [LOCK]: "100 before-reboot\n" });
    const w = world({ 100: "after-reboot" });
    expect(lockFor(mem, w, 100).tryAcquire()).toBe(true);
  });

  it("counts an EPERM holder with a matching start time as alive", () => {
    // probe() answers "alive" for EPERM, as the real one does.
    const mem = memoryFs({ [LOCK]: "1 launchd-start\n" });
    const w = world({ 1: "launchd-start", 200: "t200" });
    expect(lockFor(mem, w, 200).tryAcquire()).toBe(false);
  });

  it("judges by pid alone when the holder's start time cannot be read", () => {
    const recorded = { [LOCK]: "100 t100\n" };
    // Alive but unreadable: held.
    const alive = world({ 100: undefined, 200: "t200" });
    expect(lockFor(memoryFs(recorded), alive, 200).tryAcquire()).toBe(false);
    // Dead: stale.
    const dead = world({ 200: "t200" });
    expect(lockFor(memoryFs(recorded), dead, 200).tryAcquire()).toBe(true);
  });

  it("judges by pid alone for a lock written without a start time", () => {
    const w = world({ 100: "t100", 200: "t200" });
    expect(lockFor(memoryFs({ [LOCK]: "100\n" }), w, 200).tryAcquire()).toBe(false);
    expect(lockFor(memoryFs({ [LOCK]: "999\n" }), w, 200).tryAcquire()).toBe(true);
  });

  it("takes over an unreadable lock", () => {
    const w = world({ 200: "t200" });
    expect(lockFor(memoryFs({ [LOCK]: "garbage" }), w, 200).tryAcquire()).toBe(true);
  });

  it("only releases its own lock", () => {
    const mem = memoryFs();
    const w = world({ 100: "t100", 200: "t200" });
    const app = lockFor(mem, w, 100);
    app.tryAcquire();
    mem.files.set(LOCK, "200 t200\n");
    app.release();
    expect(mem.files.get(LOCK)).toBe("200 t200\n");
  });

  it("a crash leaves the lock, and the next launch takes it over at once", () => {
    const mem = memoryFs();
    const w = world({ 100: "t100" });
    expect(lockFor(mem, w, 100).tryAcquire()).toBe(true);
    // The process dies without releasing: nothing runs, the file stays.
    w.alive.delete(100);
    expect(mem.files.has(LOCK)).toBe(true);
    w.alive.set(300, "t300");
    const next = lockFor(mem, w, 300);
    expect(next.tryAcquire()).toBe(true);
    expect(mem.files.get(LOCK)).toBe("300 t300\n");
  });
});

describe("releaseWorkspaceLock", () => {
  function fixture() {
    const mem = memoryFs();
    const w = world({ 100: "t100" });
    const lock = lockFor(mem, w, 100);
    lock.tryAcquire();
    return { mem, lock };
  }

  it("on a quit releases synchronously, without waiting for anything", () => {
    const { mem, lock } = fixture();
    void releaseWorkspaceLock({
      lock,
      processExiting: true,
      shellsGone: new Promise(() => {}),
      bound: new Promise(() => {}),
    });
    // No await: the process may be gone before any promise settles.
    expect(mem.files.has(LOCK)).toBe(false);
  });

  it("for a handoff waits for the shells, then releases", async () => {
    const { mem, lock } = fixture();
    let gone!: () => void;
    const shellsGone = new Promise<void>((resolve) => {
      gone = resolve;
    });
    const done = releaseWorkspaceLock({
      lock,
      processExiting: false,
      shellsGone,
      bound: new Promise(() => {}),
    });
    await Promise.resolve();
    expect(mem.files.has(LOCK)).toBe(true);
    gone();
    await done;
    expect(mem.files.has(LOCK)).toBe(false);
  });

  it("for a handoff stops waiting at the bound", async () => {
    const { mem, lock } = fixture();
    await releaseWorkspaceLock({
      lock,
      processExiting: false,
      shellsGone: new Promise(() => {}),
      bound: Promise.resolve(),
    });
    expect(mem.files.has(LOCK)).toBe(false);
  });
});

describe("start time reader", () => {
  const stat = (comm: string, ticks: string) =>
    `123 (${comm}) S 1 123 123 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 ${ticks} 1000 100 18446744073709551615`;
  const procStat = "cpu 1 2 3\nbtime 1700000000\nprocesses 5\n";

  it("reads /proc field 22 and btime on Linux, even when the name has spaces and parens", () => {
    const files: Record<string, string> = {
      "/proc/123/stat": stat("my (odd) name", "987654"),
      "/proc/stat": procStat,
    };
    expect(linuxStartTime((p) => files[p], 123)).toBe("1700000000:987654");
  });

  it("is unknown when /proc cannot be read", () => {
    expect(linuxStartTime(() => undefined, 123)).toBeUndefined();
  });

  it("asks ps on macOS and trims the answer", () => {
    const read = createStartTimeReader({
      platform: "darwin",
      ps: () => "Mon Dec  8 10:00:00 2026\n",
      readFile: () => undefined,
    });
    expect(read(1)).toBe("Mon Dec  8 10:00:00 2026");
  });

  it("is unknown on Windows and when ps fails or answers nothing", () => {
    const base = { ps: () => "", readFile: () => undefined };
    expect(createStartTimeReader({ ...base, platform: "win32" })(1)).toBeUndefined();
    expect(createStartTimeReader({ ...base, platform: "darwin" })(1)).toBeUndefined();
    expect(
      createStartTimeReader({
        ...base,
        platform: "darwin",
        ps: () => {
          throw new Error("no ps");
        },
      })(1),
    ).toBeUndefined();
  });
});

describe("activateWhenLocked", () => {
  function fakeClock() {
    let pending: (() => void)[] = [];
    let time = 1000;
    return {
      clock: {
        now: () => time,
        setTimeout: (fn: () => void) => {
          pending.push(fn);
          return fn;
        },
        clearTimeout: (handle: unknown) => {
          pending = pending.filter((fn) => fn !== handle);
        },
      },
      pendingCount: () => pending.length,
      advance: (ms: number) => {
        time += ms;
      },
      fire: () => {
        const fns = pending;
        pending = [];
        for (const fn of fns) fn();
      },
    };
  }

  it("hands the tabs over once: the second core activates only after the first lets go", () => {
    const mem = memoryFs();
    const clock = fakeClock();
    const w = world({ 100: "t100", 200: "t200" });
    const app = lockFor(mem, w, 100);
    const daemon = lockFor(mem, w, 200);
    expect(app.tryAcquire()).toBe(true);
    const activations: string[] = [];
    let slow = 0;
    activateWhenLocked({
      lock: daemon,
      clock: clock.clock,
      intervalMs: 500,
      slowAfterMs: 60_000,
      slowIntervalMs: 2000,
      activate: () => activations.push("daemon"),
      onSlow: () => slow++,
    });
    clock.advance(500);
    clock.fire();
    expect(activations).toEqual([]);
    app.release();
    clock.advance(500);
    clock.fire();
    expect(activations).toEqual(["daemon"]);
    clock.fire();
    expect(activations).toEqual(["daemon"]);
    expect(slow).toBe(0);
  });

  it("keeps waiting past a minute, logs once, and takes over when the holder dies", () => {
    const mem = memoryFs();
    const clock = fakeClock();
    const w = world({ 100: "t100", 200: "t200" });
    lockFor(mem, w, 100).tryAcquire();
    let slow = 0;
    const activations: string[] = [];
    activateWhenLocked({
      lock: lockFor(mem, w, 200),
      clock: clock.clock,
      intervalMs: 500,
      slowAfterMs: 60_000,
      slowIntervalMs: 2000,
      activate: () => activations.push("daemon"),
      onSlow: () => slow++,
    });
    for (let elapsed = 0; elapsed < 130_000; elapsed += 500) {
      clock.advance(500);
      clock.fire();
    }
    expect(slow).toBe(1);
    expect(activations).toEqual([]);
    w.alive.delete(100);
    clock.advance(2000);
    clock.fire();
    expect(activations).toEqual(["daemon"]);
    clock.fire();
    expect(activations).toHaveLength(1);
  });

  it("can be cancelled", () => {
    const mem = memoryFs();
    const clock = fakeClock();
    const w = world({ 100: "t100", 200: "t200" });
    lockFor(mem, w, 100).tryAcquire();
    const cancel = activateWhenLocked({
      lock: lockFor(mem, w, 200),
      clock: clock.clock,
      intervalMs: 500,
      slowAfterMs: 1000,
      slowIntervalMs: 2000,
      activate: () => {},
      onSlow: () => {},
    });
    cancel();
    expect(clock.pendingCount()).toBe(0);
  });
});
