import { ChildProcess, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { buildEnvironment, CommandError, runCommand } from "./run-command.js";

// Passes every call through to the real spawn; it only records the options for the platform tests.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

// Real child processes, but only Node itself: no test may call gh or ssh.
const node = process.execPath;

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

// A killed orphan can linger for a moment until init reaps it.
const isGoneWithin = async (pid: number, milliseconds: number): Promise<boolean> => {
  if (!isAlive(pid)) {
    return true;
  }
  if (milliseconds <= 0) {
    return false;
  }
  await delay(20);
  return isGoneWithin(pid, milliseconds - 20);
};

describe("runCommand", () => {
  it("captures stdout, stderr and the exit code", async () => {
    const result = await runCommand(node, [
      "-e",
      'process.stdout.write("out"); process.stderr.write("err")',
    ]);
    expect(result).toEqual({ stdout: "out", stderr: "err", exitCode: 0 });
  });

  it("returns a non-zero exit instead of throwing", async () => {
    const result = await runCommand(node, ["-e", 'process.stderr.write("nope"); process.exit(3)']);
    expect(result.exitCode).toBe(3);
    expect(result.stderr).toBe("nope");
  });

  it("stops a command that runs past the timeout", async () => {
    const started = Date.now();
    const run = runCommand(node, ["-e", "setTimeout(() => {}, 10000)"], {
      timeoutMilliseconds: 200,
    });
    await expect(run).rejects.toMatchObject({ name: "CommandError", kind: "timeout" });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  // Skipped on Windows: there are no process groups, so a timeout stops only the direct child.
  it.skipIf(process.platform === "win32")(
    "stops grandchildren on timeout and does not wait for them",
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "run-command-"));
      try {
        const pidFile = join(directory, "grandchild.pid");
        // The grandchild inherits stdout and stderr, so `close` would wait 30 s for it.
        const script = [
          'const { spawn } = require("node:child_process")',
          'const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit" })',
          'require("node:fs").writeFileSync(process.argv[1], String(grandchild.pid))',
          "setTimeout(() => {}, 30000)",
        ].join("\n");
        const started = Date.now();
        // Generous timeout so a slow CI start still writes the pid file before the kill.
        const run = runCommand(node, ["-e", script, pidFile], { timeoutMilliseconds: 1500 });
        await expect(run).rejects.toMatchObject({ name: "CommandError", kind: "timeout" });
        expect(Date.now() - started).toBeLessThan(4000);

        const grandchildPid = Number(await readFile(pidFile, "utf8"));
        expect(grandchildPid).toBeGreaterThan(0);
        expect(await isGoneWithin(grandchildPid, 1000)).toBe(true);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("stops a command whose output passes the limit", async () => {
    const run = runCommand(node, ["-e", 'process.stdout.write("x".repeat(10000))'], {
      maxOutputBytes: 1000,
    });
    await expect(run).rejects.toMatchObject({
      name: "CommandError",
      kind: "failed",
      message: expect.stringContaining("more than 1000 bytes") as unknown,
    });
  });

  // Skipped on Windows: it has no POSIX signals; a killed process just exits with a code.
  it.skipIf(process.platform === "win32")(
    "reports a command killed by a signal as failed",
    async () => {
      const run = runCommand(node, ["-e", 'process.kill(process.pid, "SIGKILL")']);
      await expect(run).rejects.toMatchObject({
        kind: "failed",
        message: expect.stringContaining("SIGKILL") as unknown,
      });
    },
  );

  it("reports a missing working directory as failed, not as a missing binary", async () => {
    const run = runCommand(node, ["-e", ""], { cwd: join(tmpdir(), "pr-tracker-no-such-dir") });
    await expect(run).rejects.toMatchObject({
      kind: "failed",
      message: expect.stringContaining("working directory") as unknown,
    });
  });

  it("reports a missing binary as not-found", async () => {
    const run = runCommand("pr-tracker-no-such-binary", ["--version"]);
    await expect(run).rejects.toBeInstanceOf(CommandError);
    await expect(run).rejects.toMatchObject({ kind: "not-found" });
  });

  it("uses the given environment only", async () => {
    const environment = buildEnvironment(
      { ...process.env, KEEP_ME: "kept", DROP_ME: "secret" },
      { DROP_ME: undefined, ADDED: "added" },
    );
    const result = await runCommand(
      node,
      [
        "-e",
        "process.stdout.write(JSON.stringify([process.env.KEEP_ME, process.env.DROP_ME ?? null, process.env.ADDED]))",
      ],
      { environment },
    );
    expect(JSON.parse(result.stdout)).toEqual(["kept", null, "added"]);
  });

  it("passes stdin to the command", async () => {
    const result = await runCommand(
      node,
      [
        "-e",
        'let input = ""; process.stdin.on("data", (chunk) => { input += chunk }).on("end", () => process.stdout.write(input.toUpperCase()))',
      ],
      { stdin: "hello" },
    );
    expect(result.stdout).toBe("HELLO");
  });

  it("closes stdin when none is given, so the command cannot wait for input", async () => {
    const result = await runCommand(
      node,
      ["-e", 'process.stdin.on("data", () => {}).on("end", () => process.stdout.write("eof"))'],
      { timeoutMilliseconds: 5000 },
    );
    expect(result.stdout).toBe("eof");
  });
});

// A real child on any host: only the spawn options and the way it is stopped depend on `platform`.
describe("runCommand process groups", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(spawn).mockClear();
  });

  const timedOutRun = async (platform?: NodeJS.Platform) => {
    const groupKill = vi.spyOn(process, "kill");
    const childKill = vi.spyOn(ChildProcess.prototype, "kill");
    const run = runCommand(node, ["-e", "setTimeout(() => {}, 10000)"], {
      timeoutMilliseconds: 200,
      ...(platform === undefined ? {} : { platform }),
    });
    await expect(run).rejects.toMatchObject({ name: "CommandError", kind: "timeout" });
    const groupKills = groupKill.mock.calls.filter(([pid]) => pid < 0);
    return { spawnOptions: vi.mocked(spawn).mock.calls.at(-1)?.[2], groupKills, childKill };
  };

  it("runs in its own group and stops the group on timeout by default", async () => {
    const { spawnOptions, groupKills, childKill } = await timedOutRun();
    expect(spawnOptions).toMatchObject({ detached: true });
    expect(groupKills).toEqual([[expect.any(Number), "SIGKILL"]]);
    expect(childKill).not.toHaveBeenCalled();
  });

  it("on win32 spawns without detached and stops the child itself on timeout", async () => {
    const { spawnOptions, groupKills, childKill } = await timedOutRun("win32");
    expect(spawnOptions).toMatchObject({ detached: false });
    expect(groupKills).toEqual([]);
    expect(childKill).toHaveBeenCalledWith("SIGKILL");
  });
});

describe("buildEnvironment", () => {
  it("does not change the base", () => {
    const base = { A: "1" };
    buildEnvironment(base, { A: undefined, B: "2" });
    expect(base).toEqual({ A: "1" });
  });
});
