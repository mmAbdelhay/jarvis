import { describe, expect, it } from "vitest";
import { createProc, parseStat } from "./proc.mjs";
import { answer, cleanStaleDaemonLock, supervise } from "./supervisor.mjs";

function lock({ answers = false, pidAlive = false } = {}) {
  const removed: string[] = [];
  const deps = {
    daemonAnswers: async () => answers,
    readFile: () => "42:token",
    startTime: () => (pidAlive ? "1" : undefined),
    rm: (p: string) => removed.push(p),
  };
  return { deps, removed };
}

describe("a stale daemon lock", () => {
  it("is removed only when the process is gone", async () => {
    const gone = lock();
    expect(await cleanStaleDaemonLock("/r", gone.deps)).toBe("cleaned");
    expect(gone.removed).toEqual(["/r/jarvisd.pid", "/r/jarvisd.pid.takeover", "/r/jarvisd.sock"]);
    for (const [options, outcome] of [
      [{ answers: true }, "running"],
      [{ pidAlive: true }, "held"],
    ] as const) {
      const live = lock(options);
      expect(await cleanStaleDaemonLock("/r", live.deps)).toBe(outcome);
      expect(live.removed).toEqual([]);
    }
  });
});

function run() {
  const daemons: { exit(code: number): void; signals: string[] }[] = [];
  let signal = () => {};
  let stops = 0;
  const done = supervise({
    spawnDaemon: () => {
      const signals: string[] = [];
      let exit: (code: number) => void = () => {};
      const exited = new Promise<number>((resolve) => {
        exit = resolve;
      });
      daemons.push({ exit, signals });
      return {
        exited,
        kill: (name: string) => {
          signals.push(name);
          exit(0);
        },
      };
    },
    services: {
      stopAll: async () => {
        stops++;
      },
    },
    onSignal: (listener: () => void) => {
      signal = listener;
    },
    sleep: () => new Promise<void>(() => {}),
  });
  return { daemons, done, signal: () => signal(), stops: () => stops };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("run", () => {
  it("stops the services, then the daemon, on a signal", async () => {
    const r = run();
    r.signal();
    expect(await r.done).toBe(0);
    expect(r.stops()).toBe(1);
    expect(r.daemons[0]?.signals).toEqual(["SIGTERM"]);
  });

  it("starts a daemon that asks to be restarted, and ends when it crashes", async () => {
    const r = run();
    r.daemons[0]?.exit(75);
    await settle();
    expect(r.daemons).toHaveLength(2);
    expect(r.stops()).toBe(0);
    r.daemons[1]?.exit(9);
    expect(await r.done).toBe(1);
    expect(r.stops()).toBe(1);
  });

  it("answers requests, failures included", async () => {
    const deps = { services: { list: () => [], processes: () => 3 } };
    expect(await answer('{"op":"service","action":"list"}', deps)).toEqual({
      ok: true,
      services: [],
      processes: 3,
    });
    expect(await answer('{"op":"?"}', deps)).toMatchObject({ ok: false, error: "usage" });
    expect(await answer("junk", deps)).toMatchObject({ ok: false });
  });
});

describe("/proc", () => {
  it("reads a stat line whose name has brackets", () => {
    const fields = ["S", "7", ...Array(17).fill("0"), "555", "0"].join(" ");
    expect(parseStat(`12 (a) b) ${fields}`)).toMatchObject({ parent: 7, started: "555" });
  });

  it.runIf(process.platform === "linux")("knows its own start time", () => {
    expect(createProc().startTime(process.pid)).toMatch(/^\d+$/);
  });
});
