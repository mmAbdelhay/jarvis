import { describe, expect, it } from "vitest";
import { createSetupHandlers, type SetupOutput } from "./ipc.js";

// The install handler is shared by the welcome wizard's queue and Settings →
// Tools. Two package managers at once would fail one of them, so main runs
// them one after another and says which prerequisite each line of output is
// from.

type Pending = { command: string; args: readonly string[]; finish: (code: number) => void };

function harness(watchdog?: { idleMs: number; maxMs: number }) {
  const present = new Set<string>(["/bin/brew"]);
  const started: Pending[] = [];
  const outputs: SetupOutput[] = [];
  const signals: AbortSignal[] = [];
  let running = 0;
  let peak = 0;
  const handlers = createSetupHandlers({
    platform: "darwin",
    arch: "arm64",
    env: () => ({ PATH: "/bin" }),
    home: "/home/me",
    fileExists: (path) => present.has(path),
    onOutput: (output) => outputs.push(output),
    ...(watchdog === undefined ? {} : { watchdog }),
    installDeps: (onOutput, signal) => ({
      home: "/home/me",
      onOutput,
      download: async () => undefined,
      extract: async () => "",
      link: async () => undefined,
      locate: async () => undefined,
      run: (command, args, emit) =>
        new Promise<number>((resolve) => {
          signals.push(signal);
          running += 1;
          peak = Math.max(peak, running);
          started.push({
            command,
            args,
            finish: (code) => {
              running -= 1;
              if (code === 0) present.add(`/bin/${command === "brew" ? (args[1] ?? "") : command}`);
              emit(`done ${args[1] ?? ""}`);
              resolve(code);
            },
          });
        }),
    }),
  });
  return { handlers, started, outputs, present, signals, peak: () => peak };
}

const tick = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("setup install handler", () => {
  it("runs installs one at a time, in the order asked", async () => {
    const h = harness();
    const first = h.handlers.install("ffmpeg");
    const second = h.handlers.install("code-server");
    await tick();
    expect(h.started.map((s) => s.args[1])).toEqual(["ffmpeg"]);
    h.started[0]?.finish(0);
    await tick();
    expect(h.started.map((s) => s.args[1])).toEqual(["ffmpeg", "code-server"]);
    h.started[1]?.finish(0);
    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
    expect(h.peak()).toBe(1);
  });

  it("tags every chunk of output with the prerequisite that made it", async () => {
    const h = harness();
    const a = h.handlers.install("ffmpeg");
    const b = h.handlers.install("code-server");
    await tick();
    h.started[0]?.finish(0);
    await tick();
    h.started[1]?.finish(0);
    await Promise.all([a, b]);
    expect(h.outputs).toEqual([
      { id: "ffmpeg", chunk: "done ffmpeg" },
      { id: "code-server", chunk: "done code-server" },
    ]);
  });

  it("a failed install does not block the one behind it", async () => {
    const h = harness();
    const a = h.handlers.install("ffmpeg");
    const b = h.handlers.install("code-server");
    await tick();
    h.started[0]?.finish(1);
    await tick();
    h.started[1]?.finish(0);
    expect((await a).ok).toBe(false);
    expect((await b).ok).toBe(true);
  });

  it("asked twice for the same tool, installs it once", async () => {
    const h = harness();
    const a = h.handlers.install("ffmpeg");
    const b = h.handlers.install("ffmpeg");
    await tick();
    h.started[0]?.finish(0);
    expect(await a).toEqual({ ok: true });
    expect(await b).toEqual({ ok: true });
    expect(h.started).toHaveLength(1);
  });

  it("still refuses what the check does not call installable", async () => {
    const h = harness();
    expect(await h.handlers.install("not-a-thing")).toEqual({
      ok: false,
      detail: "not installable",
    });
  });

  it("gives up on an install that goes silent, stops it, and carries on with the next", async () => {
    const h = harness({ idleMs: 30, maxMs: 10_000 });
    const stuck = h.handlers.install("ffmpeg");
    const next = h.handlers.install("code-server");
    const result = await stuck;
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("no output");
    expect(h.signals[0]?.aborted).toBe(true);
    await tick();
    expect(h.started.map((x) => x.args[1])).toEqual(["ffmpeg", "code-server"]);
    h.started[1]?.finish(0);
    expect(await next).toEqual({ ok: true });
  });

  it("gives up on an install that keeps talking for too long", async () => {
    const h = harness({ idleMs: 10_000, maxMs: 40 });
    const stuck = h.handlers.install("ffmpeg");
    const result = await stuck;
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("longer than");
    expect(h.signals[0]?.aborted).toBe(true);
    expect(h.outputs.some((o) => o.id === "ffmpeg" && o.chunk.includes("longer than"))).toBe(true);
  });
});
