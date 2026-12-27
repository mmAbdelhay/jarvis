import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import type { Writable } from "node:stream";

/**
 * The null device as git config values and GIT_CONFIG_GLOBAL name it. Not `os.devNull`: on Windows
 * that is `\\.\nul`, which Git for Windows can't open as a config file; it maps "/dev/null" itself.
 */
export const GIT_NULL_DEVICE = "/dev/null";

export class GitError extends Error {
  /** True when `timeoutMilliseconds` stopped the command, not git itself. */
  readonly timedOut: boolean;
  /** True when stdout passed `maxBuffer`, or was too long to become a string. */
  readonly outputTooLong: boolean;
  /** Stdout of a failed run: some commands (merge-tree, push --porcelain) report there. */
  readonly stdout: string;

  constructor(
    readonly args: readonly string[],
    readonly exitCode: number | null,
    readonly stderr: string,
    details: { timeoutMilliseconds?: number; outputTooLong?: boolean; stdout?: string } = {},
  ) {
    super(
      details.timeoutMilliseconds === undefined
        ? `git ${args.join(" ")} failed (exit ${exitCode ?? "unknown"}): ${stderr.trim()}`
        : `git ${args.join(" ")} timed out: it did not finish within ${details.timeoutMilliseconds} ms and was stopped.`,
    );
    this.name = "GitError";
    this.timedOut = details.timeoutMilliseconds !== undefined;
    this.outputTooLong = details.outputTooLong === true;
    this.stdout = details.stdout ?? "";
  }
}

const DEFAULT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

export interface RunGitOptions {
  cwd?: string;
  /** Tracker-owned global config. Defaults to an empty one, never the user's ~/.gitconfig. */
  globalConfig?: string;
  /** Environment to start from (tests pass a fake HOME). Defaults to process.env. */
  baseEnvironment?: NodeJS.ProcessEnv;
  /** Patch-id runs over long ranges can print a lot. Keep it under V8's string limit. */
  maxBuffer?: number;
  /** Stops git, and any ssh it started, after this long. No limit by default. */
  timeoutMilliseconds?: number;
  /** Sent to git's stdin byte for byte, then closed. Without it stdin is /dev/null. */
  input?: string | Uint8Array;
  /**
   * `GIT_INDEX_FILE`, set after the inherited one is scrubbed: for reading a private copy of an
   * index, so git never locks or rewrites the real one.
   */
  indexFile?: string;
  /** Author and committer of a commit git makes, set after the inherited ones are scrubbed. */
  identity?: GitIdentity;
  /**
   * The host OS, from the entry point. Process groups are POSIX only: left out, a run with a
   * timeout gets its own group as on Linux and macOS; `win32` turns that off.
   */
  platform?: NodeJS.Platform;
}

export interface GitIdentity {
  authorName?: string;
  authorEmail?: string;
  /** Not scrubbed when absent: an inherited one only dates a commit. */
  authorDate?: string;
  committerName?: string;
  committerEmail?: string;
}

const identityVariables = (identity: GitIdentity = {}): Record<string, string> => {
  const pairs: Array<[string, string | undefined]> = [
    ["GIT_AUTHOR_NAME", identity.authorName],
    ["GIT_AUTHOR_EMAIL", identity.authorEmail],
    ["GIT_AUTHOR_DATE", identity.authorDate],
    ["GIT_COMMITTER_NAME", identity.committerName],
    ["GIT_COMMITTER_EMAIL", identity.committerEmail],
  ];
  return Object.fromEntries(
    pairs.filter((pair): pair is [string, string] => pair[1] !== undefined),
  );
};

// Process groups are POSIX only.
const processGroupsSupported = (platform: NodeJS.Platform | undefined) => platform !== "win32";

const killTree = (child: ChildProcess, ownGroup: boolean) => {
  if (child.pid === undefined) {
    return;
  }
  try {
    if (ownGroup) {
      process.kill(-child.pid, "SIGKILL");
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    // Already gone.
  }
};

// Inherited variables (e.g. from a git hook) that inject config, point git at another
// repository or object store, change how repos are created or read, run another prompt or
// helper, or trace (traces can print credentials).
const SCRUBBED_VARIABLES = new Set([
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
  "GIT_ASKPASS",
  // Prints HTTP headers, the sign-in among them.
  "GIT_CURL_VERBOSE",
  "SSH_ASKPASS",
  "GIT_EXEC_PATH",
  "GIT_DEFAULT_REF_FORMAT",
  "GIT_DEFAULT_HASH",
  "GIT_TEMPLATE_DIR",
  "GIT_QUARANTINE_PATH",
  "GIT_SHALLOW_FILE",
  "GIT_REPLACE_REF_BASE",
  "GIT_NO_REPLACE_OBJECTS",
  // GIT_DIFF_OPTS beats `--unified` on the command line, so it would change patch-ids.
  "GIT_DIFF_OPTS",
  "GIT_EXTERNAL_DIFF",
  "GIT_ATTR_SOURCE",
  // Picks another merge algorithm than the `--strategy=ort` asked for.
  "GIT_TEST_MERGE_ALGORITHM",
  // An inherited identity beats `-c user.*`; set one with `identity` instead.
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
]);
const SCRUBBED_PREFIXES = ["GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_", "GIT_TRACE"];

const isScrubbed = (name: string) =>
  SCRUBBED_VARIABLES.has(name) || SCRUBBED_PREFIXES.some((prefix) => name.startsWith(prefix));

const scrubEnvironment = (base: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(base).filter(([name]) => !isScrubbed(name)));

interface StartGitWiring {
  /** Keeps stdin open for a producer to write to. */
  pipedStdin?: boolean;
  /** Streams stdout there instead of collecting it, so `maxBuffer` doesn't apply to it. */
  stdoutTarget?: Writable;
}

interface StartedGit {
  stdin: Writable | null;
  done: Promise<string>;
  /** Whether git's stdout has been read to its end. */
  outputEnded(): boolean;
  /** Kills git and rejects `done`. Does nothing once `done` has settled. */
  stop(reason?: string): void;
}

// spawn itself throws on some input, such as a NUL in an argument.
const failedToStart = (args: readonly string[], error: unknown): StartedGit => ({
  stdin: null,
  done: Promise.reject(
    new GitError(args, null, error instanceof Error ? error.message : String(error)),
  ),
  outputEnded: () => true,
  stop: () => undefined,
});

// Stdin stays closed unless asked for: an open pipe could leave git waiting.
const spawnGit = (
  args: readonly string[],
  options: Omit<SpawnOptions, "stdio">,
  pipedStdin: boolean,
) =>
  pipedStdin
    ? spawn("git", args, { ...options, stdio: ["pipe", "pipe", "pipe"] })
    : spawn("git", args, { ...options, stdio: ["ignore", "pipe", "pipe"] });

// GitHub over HTTPS with the sign-in gh stored for the account named in the URL
// (https://<login>@github.com/…), so two accounts work side by side. The token
// is asked of gh when git needs it: it is never in a URL, argv or a config file.
const GITHUB_HELPER =
  // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax, not a template.
  '!f() { test "$1" = get || return 0; u=; while read -r l && test -n "$l"; do case "$l" in username=*) u=${l#username=};; esac; done; ' +
  'case "$u" in ""|*[!A-Za-z0-9-]*) return 0;; esac; ' +
  't=$(env -u GH_TOKEN -u GITHUB_TOKEN -u GH_DEBUG -u DEBUG GH_PROMPT_DISABLED=1 gh auth token --hostname github.com --user "$u") || return 0; ' +
  'echo "password=$t"; }; f';
const NETWORK_COMMANDS = new Set(["clone", "fetch", "ls-remote", "push"]);

export const githubHelperVariables = (args: readonly string[]): Record<string, string> =>
  args.some((arg) => NETWORK_COMMANDS.has(arg))
    ? {
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
        // The empty entry drops any helper a repository's own config names.
        GIT_CONFIG_VALUE_0: "",
        GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
        GIT_CONFIG_VALUE_1: GITHUB_HELPER,
      }
    : {};

const startGit = (
  args: readonly string[],
  options: RunGitOptions,
  wiring: StartGitWiring = {},
): StartedGit => {
  const environment: NodeJS.ProcessEnv = {
    ...scrubEnvironment(options.baseEnvironment ?? process.env),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: options.globalConfig ?? GIT_NULL_DEVICE,
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
    ...(options.indexFile === undefined ? {} : { GIT_INDEX_FILE: options.indexFile }),
    ...identityVariables(options.identity),
    ...githubHelperVariables(args),
  };
  const { timeoutMilliseconds, input } = options;
  // Own process group only with a timeout, so it can also stop ssh grandchildren holding our pipes.
  const ownGroup = timeoutMilliseconds !== undefined && processGroupsSupported(options.platform);

  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER_BYTES;
  // A large `maxBuffer` is for stdout; stderr is short, and its text is built on every failure path.
  const maxStderr = Math.min(maxBuffer, DEFAULT_MAX_BUFFER_BYTES);

  // spawn, not execFile: execFile doesn't pass `detached` on, so no process group to stop.
  const spawnOptions = { cwd: options.cwd, env: environment, detached: ownGroup };
  let child: ReturnType<typeof spawnGit>;
  try {
    child = spawnGit(args, spawnOptions, input !== undefined || wiring.pipedStdin === true);
  } catch (error) {
    return failedToStart(args, error);
  }

  // A git that exits without reading all of its stdin causes EPIPE; its exit status reports that.
  child.stdin?.on("error", () => undefined);

  let stop: (reason?: string) => void = () => undefined;
  let stdoutEnded = false;
  child.stdout.once("end", () => {
    stdoutEnded = true;
  });

  const done = new Promise<string>((resolve, reject) => {
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const settle = (finish: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      finish();
    };
    const text = (chunks: Buffer[]) => Buffer.concat(chunks).toString("utf8");

    // Settles at once: waiting for `close` would also wait for every grandchild holding a pipe.
    const abort = (error: GitError) => {
      settle(() => {
        killTree(child, ownGroup);
        child.stdin?.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        reject(error);
      });
    };

    stop = (reason = "stopped: the other side of its pipe failed") => {
      abort(new GitError(args, null, text(stderrChunks) || reason));
    };

    if (wiring.stdoutTarget === undefined) {
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > maxBuffer) {
          abort(
            new GitError(args, null, `stdout maxBuffer length exceeded (${maxBuffer} bytes)`, {
              outputTooLong: true,
            }),
          );
          return;
        }
        stdoutChunks.push(chunk);
      });
    } else {
      child.stdout.pipe(wiring.stdoutTarget);
    }
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > maxStderr) {
        abort(new GitError(args, null, `stderr maxBuffer length exceeded (${maxStderr} bytes)`));
        return;
      }
      stderrChunks.push(chunk);
    });

    child.on("error", (error) => {
      settle(() => {
        reject(new GitError(args, null, text(stderrChunks) || error.message));
      });
    });

    child.on("close", (exitCode, signal) => {
      settle(() => {
        const stderr = text(stderrChunks);
        if (exitCode !== 0) {
          let stdout = "";
          try {
            stdout = text(stdoutChunks);
          } catch {
            // Past V8's string limit: the failure itself is what matters then.
          }
          reject(
            new GitError(args, exitCode, stderr || `git was stopped by signal ${signal ?? "?"}`, {
              stdout,
            }),
          );
          return;
        }
        try {
          resolve(text(stdoutChunks).trimEnd());
        } catch (error) {
          // Past V8's string limit. Thrown from this handler, it would take the whole app down.
          const reason = error instanceof Error ? error.message : String(error);
          reject(
            new GitError(args, null, `stdout too long to read: ${reason}`, { outputTooLong: true }),
          );
        }
      });
    });

    if (timeoutMilliseconds !== undefined) {
      timer = setTimeout(() => {
        // Keeps what git printed before it hung (e.g. ssh's banner or warnings) for diagnosis.
        abort(new GitError(args, null, text(stderrChunks), { timeoutMilliseconds }));
      }, timeoutMilliseconds);
    }

    if (input !== undefined) {
      child.stdin?.end(input);
    }
  });

  return {
    stdin: child.stdin,
    done,
    outputEnded: () => stdoutEnded,
    stop: (reason) => {
      stop(reason);
    },
  };
};

/**
 * Runs git without the user's system/global config, so their identity, url.insteadOf and
 * includeIf rules can't change which account the tracker uses (docs/05 "Accounts").
 */
export const runGit = (args: readonly string[], options: RunGitOptions = {}): Promise<string> =>
  startGit(args, options).done;

/**
 * `git <producer> | git <consumer>`, both isolated like `runGit`, with no shell and no copy of
 * the stream held in memory. `input` goes to the producer; resolves with the consumer's stdout.
 * Either side failing fails the whole pipeline and stops the other side, and so does a consumer
 * that exits before the producer's output has ended.
 */
export const runGitPipeline = async (
  producerArgs: readonly string[],
  consumerArgs: readonly string[],
  options: RunGitOptions = {},
): Promise<string> => {
  const { input, ...consumerOptions } = options;
  const consumer = startGit(consumerArgs, consumerOptions, { pipedStdin: true });
  if (consumer.stdin === null) {
    return consumer.done;
  }
  const producer = startGit(producerArgs, options, { stdoutTarget: consumer.stdin });
  // Nothing reads the producer once the consumer is gone, so it would wait on a full pipe forever.
  const consumerDone = consumer.done.then((output) => {
    if (!producer.outputEnded()) {
      producer.stop("stopped: the command reading its output exited before reading all of it");
    }
    return output;
  });
  try {
    const [, output] = await Promise.all([producer.done, consumerDone]);
    return output;
  } catch (error) {
    producer.stop();
    consumer.stop();
    throw error;
  }
};
