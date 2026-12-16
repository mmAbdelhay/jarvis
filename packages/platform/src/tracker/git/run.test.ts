import { ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GIT_NULL_DEVICE, GitError, runGit, runGitPipeline } from "./run.js";

// Passes every call through to the real spawn; it only records the options for the platform tests.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

// A zombie still answers signal 0 until it's reaped; on Linux /proc tells them apart.
const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^\d+ \(.*\) Z/u.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return true;
  }
};

// The user's global git config can point at the wrong GitHub account (docs/05 "Accounts").
describe("runGit", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "tracker-home-"));
    await writeFile(
      join(home, ".gitconfig"),
      '[user]\n\temail = leaked@example.com\n[url "git@other-account:"]\n\tinsteadOf = git@github.com:\n',
    );
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  const userEnvironment = () => ({
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
  });

  it("runs git and returns trimmed stdout", async () => {
    const output = await runGit(["--version"], { baseEnvironment: userEnvironment() });
    expect(output).toMatch(/^git version \d+\.\d+/u);
  });

  it("ignores the user's global identity", async () => {
    await expect(
      runGit(["config", "--get", "user.email"], { baseEnvironment: userEnvironment() }),
    ).rejects.toBeInstanceOf(GitError);
  });

  it("ignores the user's url.insteadOf rules", async () => {
    const url = await runGit(["ls-remote", "--get-url", "git@github.com:acme/backend.git"], {
      baseEnvironment: userEnvironment(),
    });
    expect(url).toBe("git@github.com:acme/backend.git");
  });

  it("uses the tracker-owned global config when given", async () => {
    const trackerConfig = join(home, "tracker.gitconfig");
    await writeFile(trackerConfig, "[user]\n\temail = tracker@example.com\n");
    const email = await runGit(["config", "--get", "user.email"], {
      baseEnvironment: userEnvironment(),
      globalConfig: trackerConfig,
    });
    expect(email).toBe("tracker@example.com");
  });

  it("reports the exit code and stderr on failure", async () => {
    const error = await runGit(["rev-parse", "--verify", "no-such-ref"], {
      cwd: home,
      baseEnvironment: userEnvironment(),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).exitCode).not.toBe(0);
    expect((error as GitError).stderr).not.toBe("");
    expect((error as GitError).timedOut).toBe(false);
  });

  it("keeps the stdout of a failed run", async () => {
    const error = await runGit(["-c", "alias.fail=!echo printed; exit 3", "fail"], {
      cwd: home,
      baseEnvironment: userEnvironment(),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).exitCode).toBe(3);
    expect((error as GitError).stdout).toBe("printed\n");
  });

  // Skipped on Windows: needs a POSIX process group to stop the ssh git started.
  it.skipIf(process.platform === "win32")(
    "stops git and the ssh it started when the timeout passes",
    async () => {
      const pidFile = join(home, "ssh.pid");
      const started = Date.now();
      const error = await runGit(
        ["ls-remote", "--heads", "ssh://example.invalid/acme/backend.git"],
        {
          baseEnvironment: {
            ...userEnvironment(),
            // Stands in for an ssh that never answers; `"$@"` (git's appended args) is ignored.
            GIT_SSH_COMMAND: `echo $$ > '${pidFile}'; exec sleep 30;:`,
            GIT_SSH_VARIANT: "simple",
          },
          timeoutMilliseconds: 1000,
        },
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(GitError);
      expect((error as GitError).timedOut).toBe(true);
      expect((error as GitError).message).toContain("timed out");
      expect(Date.now() - started).toBeLessThan(10_000);

      const sshPid = Number((await readFile(pidFile, "utf8")).trim());
      await expect.poll(() => isRunning(sshPid), { timeout: 5000 }).toBe(false);
    },
  );

  it("keeps what git printed to stderr before the timeout", async () => {
    const error = await runGit(
      ["-c", "alias.slow=!echo early-warning >&2; exec sleep 30", "slow"],
      {
        baseEnvironment: userEnvironment(),
        timeoutMilliseconds: 1000,
      },
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).timedOut).toBe(true);
    expect((error as GitError).message).toContain("timed out");
    expect((error as GitError).stderr).toContain("early-warning");
  });

  it("rejects with exit null when the output exceeds maxBuffer", async () => {
    const error = await runGit(["--version"], {
      baseEnvironment: userEnvironment(),
      maxBuffer: 4,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).exitCode).toBeNull();
    expect((error as GitError).stderr).toContain("maxBuffer");
    expect((error as GitError).outputTooLong).toBe(true);
  });

  it("rejects when the output is too long to become a string", { timeout: 60_000 }, async () => {
    const bytes = 540 * 1000 * 1000;
    const error = await runGit(["-c", `alias.big=!head -c ${bytes} /dev/zero`, "big"], {
      baseEnvironment: userEnvironment(),
      maxBuffer: 600 * 1000 * 1000,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).exitCode).toBeNull();
    expect((error as GitError).outputTooLong).toBe(true);
  });

  it("rejects, without throwing, on an argument spawn refuses", async () => {
    let result: Promise<string> | undefined;
    expect(() => {
      result = runGit(["a\0b"], { baseEnvironment: userEnvironment() });
    }).not.toThrow();
    const error = await result?.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).exitCode).toBeNull();
  });

  it("survives git exiting without reading a large input", { timeout: 60_000 }, async () => {
    const output = await runGit(["version"], {
      baseEnvironment: userEnvironment(),
      input: Buffer.alloc(32 * 1024 * 1024, 0x61),
    });
    expect(output).toMatch(/^git version /u);
  });

  it("leaves stdin at /dev/null without input", async () => {
    const output = await runGit(["hash-object", "--stdin"], { baseEnvironment: userEnvironment() });
    expect(output).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  });

  it("rejects with a GitError when the working directory is missing", async () => {
    const error = await runGit(["status"], {
      cwd: join(home, "missing"),
      baseEnvironment: userEnvironment(),
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).exitCode).toBeNull();
  });

  it("rejects with a GitError when git is not installed", async () => {
    const error = await runGit(["--version"], {
      cwd: home,
      baseEnvironment: { ...userEnvironment(), PATH: "" },
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).exitCode).toBeNull();
    expect((error as GitError).message).toContain("ENOENT");
  });

  it("finishes normally within the timeout", async () => {
    const output = await runGit(["--version"], {
      baseEnvironment: userEnvironment(),
      timeoutMilliseconds: 10_000,
    });
    expect(output).toMatch(/^git version /u);
  });
});

// Real git on any host: only the spawn options and the way it is stopped depend on `platform`.
describe("runGit process groups", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(spawn).mockClear();
  });

  const timedOutRun = async (platform?: NodeJS.Platform) => {
    const groupKill = vi.spyOn(process, "kill");
    const childKill = vi.spyOn(ChildProcess.prototype, "kill");
    // A short sleep: on win32 only git is stopped, so the shell's sleep outlives it briefly.
    const error = await runGit(["-c", "alias.slow=!sleep 3", "slow"], {
      timeoutMilliseconds: 300,
      ...(platform === undefined ? {} : { platform }),
    }).catch((caught: unknown) => caught);
    expect((error as GitError).timedOut).toBe(true);
    const groupKills = groupKill.mock.calls.filter(([pid]) => pid < 0);
    return { spawnOptions: vi.mocked(spawn).mock.calls.at(-1)?.[2], groupKills, childKill };
  };

  it("runs a timed run in its own group and stops the group by default", async () => {
    const { spawnOptions, groupKills, childKill } = await timedOutRun();
    expect(spawnOptions).toMatchObject({ detached: true });
    expect(groupKills).toEqual([[expect.any(Number), "SIGKILL"]]);
    expect(childKill).not.toHaveBeenCalled();
  });

  it("on win32 spawns without detached and stops git itself on timeout", async () => {
    const { spawnOptions, groupKills, childKill } = await timedOutRun("win32");
    expect(spawnOptions).toMatchObject({ detached: false });
    expect(groupKills).toEqual([]);
    expect(childKill).toHaveBeenCalledWith("SIGKILL");
  });
});

// Git for Windows can't open os.devNull ("\\.\nul") as a config file, but maps "/dev/null" itself.
describe("runGit's null device", () => {
  afterEach(() => {
    vi.mocked(spawn).mockClear();
  });

  it("is /dev/null on every platform, never os.devNull's Windows form", () => {
    expect(GIT_NULL_DEVICE).toBe("/dev/null");
  });

  it("is the only null device tracker code hands to git", () => {
    const root = join(import.meta.dirname, "..");
    const sources = (readdirSync(root, { recursive: true }) as string[]).filter(
      (path) =>
        path.endsWith(".ts") && !path.endsWith(".test.ts") && !path.includes("__fixtures__"),
    );
    const offenders = sources.filter((path) =>
      /import\s*\{[^}]*\bdevNull\b[^}]*\}\s*from\s*["']node:os["']/u.test(
        readFileSync(join(root, path), "utf8"),
      ),
    );
    expect(sources.length).toBeGreaterThan(10);
    expect(offenders).toEqual([]);
  });

  it("points git's global config at it unless a config is given", async () => {
    await runGit(["--version"]);
    const variables = vi.mocked(spawn).mock.calls.at(-1)?.[2]?.env;
    expect(variables?.["GIT_CONFIG_GLOBAL"]).toBe(GIT_NULL_DEVICE);
  });
});

// A git hook runs us with these set; they must not redirect or reconfigure our git.
describe("runGit inherited environment", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "tracker-home-"));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  const baseEnvironment = (extra: NodeJS.ProcessEnv) => ({
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    ...extra,
  });

  it("ignores config injected through GIT_CONFIG_COUNT/KEY/VALUE and GIT_CONFIG_PARAMETERS", async () => {
    const injected = baseEnvironment({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "user.email",
      GIT_CONFIG_VALUE_0: "injected@example.com",
      GIT_CONFIG_PARAMETERS: "'user.name'='Injected'",
    });
    await expect(
      runGit(["config", "--get", "user.email"], { cwd: home, baseEnvironment: injected }),
    ).rejects.toBeInstanceOf(GitError);
    await expect(
      runGit(["config", "--get", "user.name"], { cwd: home, baseEnvironment: injected }),
    ).rejects.toBeInstanceOf(GitError);
  });

  it("ignores an inherited GIT_DIR", async () => {
    const otherRepository = join(home, "other.git");
    await runGit(["init", "--quiet", "--bare", "--", otherRepository]);
    const outside = join(home, "outside");
    await mkdir(outside);

    // `outside` is not in a repository, so this only succeeds if GIT_DIR leaks through.
    await expect(
      runGit(["rev-parse", "--git-dir"], {
        cwd: outside,
        baseEnvironment: baseEnvironment({
          GIT_DIR: otherRepository,
          GIT_CEILING_DIRECTORIES: home,
        }),
      }),
    ).rejects.toBeInstanceOf(GitError);
  });

  it("drops an inherited GIT_INDEX_FILE, and sets the one passed as indexFile", async () => {
    const repository = join(home, "repository");
    await runGit(["init", "--quiet", "--", repository]);
    const inherited = baseEnvironment({ GIT_INDEX_FILE: join(home, "inherited-index") });
    const indexPath = (indexFile?: string) =>
      runGit(["rev-parse", "--git-path", "index"], {
        cwd: repository,
        baseEnvironment: inherited,
        ...(indexFile === undefined ? {} : { indexFile }),
      });

    expect(await indexPath()).toBe(".git/index");
    expect(await indexPath(join(home, "private-index"))).toBe(join(home, "private-index"));
  });

  it("drops GIT_TRACE so traces never reach stderr", async () => {
    const error = await runGit(["rev-parse", "--verify", "no-such-ref"], {
      cwd: home,
      baseEnvironment: baseEnvironment({ GIT_TRACE: "1" }),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).stderr).not.toContain("trace:");
  });

  it("still passes a GIT_SSH_COMMAND the caller sets", async () => {
    const marker = join(home, "ssh-ran");
    await expect(
      runGit(["ls-remote", "--heads", "ssh://example.invalid/acme/backend.git"], {
        baseEnvironment: baseEnvironment({
          GIT_SSH_COMMAND: `touch '${marker}'; exit 1;:`,
          GIT_SSH_VARIANT: "simple",
        }),
        timeoutMilliseconds: 10_000,
      }),
    ).rejects.toBeInstanceOf(GitError);
    expect(await readFile(marker, "utf8")).toBe("");
  });

  it("drops variables that change diff output, which command-line options cannot override", async () => {
    const output = await runGit(["-c", "alias.show-environment=!env", "show-environment"], {
      cwd: home,
      baseEnvironment: baseEnvironment({
        GIT_DIFF_OPTS: "--unified=0",
        GIT_EXTERNAL_DIFF: "/bin/false",
        GIT_ATTR_SOURCE: "HEAD",
      }),
    });
    expect(output).not.toContain("GIT_DIFF_OPTS");
    expect(output).not.toContain("GIT_EXTERNAL_DIFF");
    expect(output).not.toContain("GIT_ATTR_SOURCE");
    expect(output).toContain("GIT_ATTR_NOSYSTEM=1");
  });

  // Skipped on Windows: a #!/bin/sh fake git on PATH.
  describe.skipIf(process.platform === "win32")("input and pipelines", () => {
    const BLOB_BYTES = 1024 * 1024;
    let repository: string;

    beforeEach(async () => {
      repository = join(home, "pipes.git");
      await runGit(["init", "--quiet", "--bare", "--", repository]);
    });

    // Bytes that aren't valid UTF-8, longer than any OS pipe buffer.
    const largeBlob = () => Buffer.alloc(BLOB_BYTES, 0xe9);

    const writeBlob = (content: Buffer) =>
      runGit([`--git-dir=${repository}`, "hash-object", "-w", "--stdin"], { input: content });

    // A git that first logs its pid and arguments; `exec` keeps the pid, so a test can watch it.
    const loggingGit = async () => {
      const directory = await mkdtemp(join(home, "logging-git-"));
      const log = join(directory, "calls.log");
      const realGit = (process.env.PATH ?? "")
        .split(delimiter)
        .map((entry) => join(entry, "git"))
        .find((candidate) => existsSync(candidate));
      await writeFile(
        join(directory, "git"),
        `#!/bin/sh\nprintf '%s %s\\n' "$$" "$*" >> '${log}'\nexec '${realGit ?? "git"}' "$@"\n`,
      );
      await chmod(join(directory, "git"), 0o755);
      const pidsOf = async (argument: string): Promise<number[]> => {
        const content = await readFile(log, "utf8").catch(() => "");
        return content
          .split("\n")
          .filter((line) => line.includes(argument))
          .map((line) => Number(line.split(" ", 1)[0]));
      };
      return {
        pidsOf,
        baseEnvironment: {
          ...process.env,
          PATH: `${directory}${delimiter}${process.env.PATH ?? ""}`,
        },
      };
    };

    const expectAllGone = async (pids: readonly number[]) => {
      await expect.poll(() => pids.filter((pid) => isRunning(pid)), { timeout: 5000 }).toEqual([]);
    };

    it("feeds input to git byte for byte", async () => {
      const content = largeBlob();
      const expected = `blob ${content.length}\0`;
      const sha = await writeBlob(content);
      expect(sha).toBe(
        createHash("sha1")
          .update(Buffer.concat([Buffer.from(expected), content]))
          .digest("hex"),
      );
    });

    it("pipes one git into another without changing the bytes", async () => {
      const sha = await writeBlob(largeBlob());
      const output = await runGitPipeline(
        [`--git-dir=${repository}`, "cat-file", "blob", sha],
        [`--git-dir=${repository}`, "hash-object", "--stdin"],
      );
      expect(output).toBe(sha);
    });

    it("gives the producer the input", async () => {
      const sha = await writeBlob(Buffer.from("content\n"));
      const output = await runGitPipeline(
        [`--git-dir=${repository}`, "cat-file", "--batch"],
        [`--git-dir=${repository}`, "hash-object", "--stdin"],
        { input: `${sha}\n` },
      );
      expect(output).toMatch(/^[0-9a-f]{40}$/u);
    });

    it("fails when the producer fails, even though the consumer succeeded", async () => {
      const { pidsOf, baseEnvironment } = await loggingGit();
      const error = await runGitPipeline(
        [`--git-dir=${repository}`, "cat-file", "blob", "1".repeat(40)],
        [`--git-dir=${repository}`, "hash-object", "--stdin"],
        { baseEnvironment },
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GitError);
      expect((error as GitError).args).toContain("cat-file");
      await expectAllGone(await pidsOf("hash-object"));
    });

    it("fails instead of hanging when the consumer dies with the producer mid-write", async () => {
      const sha = await writeBlob(largeBlob());
      const { pidsOf, baseEnvironment } = await loggingGit();
      const error = await runGitPipeline(
        [`--git-dir=${repository}`, "cat-file", "blob", sha],
        [`--git-dir=${repository}`, "no-such-command"],
        { baseEnvironment },
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GitError);
      expect((error as GitError).args).toContain("no-such-command");
      await expectAllGone(await pidsOf("cat-file"));
    });

    it("stops the producer for real when the consumer fails", async () => {
      const sha = await writeBlob(largeBlob());
      const { pidsOf, baseEnvironment } = await loggingGit();
      const error = await runGitPipeline(
        [`--git-dir=${repository}`, "cat-file", "blob", sha],
        // Slow enough that the producer has started and filled its pipe.
        ["-c", "alias.fail=!sleep 0.2; exit 3", "fail"],
        { baseEnvironment },
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GitError);
      const producers = await pidsOf("cat-file");
      expect(producers).toHaveLength(1);
      await expectAllGone(producers);
    });

    it("settles when the consumer exits without reading, and stops the producer", async () => {
      const sha = await writeBlob(largeBlob());
      const { pidsOf, baseEnvironment } = await loggingGit();
      const error = await runGitPipeline(
        [`--git-dir=${repository}`, "cat-file", "blob", sha],
        ["version"],
        { baseEnvironment },
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GitError);
      expect((error as GitError).args).toContain("cat-file");
      await expectAllGone(await pidsOf("cat-file"));
    });

    it("rejects on a bad producer argument, and stops the consumer already started", async () => {
      const { pidsOf, baseEnvironment } = await loggingGit();
      const error = await runGitPipeline(
        ["a\0b"],
        [`--git-dir=${repository}`, "hash-object", "--stdin"],
        { baseEnvironment },
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GitError);
      // Long enough for a consumer that was left running to have logged itself.
      await delay(300);
      await expectAllGone(await pidsOf("hash-object"));
    });

    it("rejects on a bad consumer argument, without starting the producer", async () => {
      const { pidsOf, baseEnvironment } = await loggingGit();
      const error = await runGitPipeline(
        [`--git-dir=${repository}`, "hash-object", "--stdin"],
        ["a\0b"],
        { baseEnvironment },
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GitError);
      await delay(300);
      expect(await pidsOf("hash-object")).toEqual([]);
    });

    it("stops both sides on a timeout", async () => {
      const started = Date.now();
      const { pidsOf, baseEnvironment } = await loggingGit();
      const pidFile = join(home, "slow.pid");
      const error = await runGitPipeline(
        ["-c", `alias.slow=!echo $$ > '${pidFile}'; exec sleep 30`, "slow"],
        [`--git-dir=${repository}`, "hash-object", "--stdin"],
        { timeoutMilliseconds: 500, baseEnvironment },
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GitError);
      expect((error as GitError).timedOut).toBe(true);
      expect(Date.now() - started).toBeLessThan(10_000);
      const consumers = await pidsOf("hash-object");
      expect(consumers).toHaveLength(1);
      const producers = await pidsOf("alias.slow");
      expect(producers).toHaveLength(1);
      const sleeper = Number((await readFile(pidFile, "utf8")).trim());
      await expectAllGone([...consumers, ...producers, sleeper]);
    });
  });
});
