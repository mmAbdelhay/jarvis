import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";

export const DEFAULT_COMMAND_TIMEOUT_MILLISECONDS = 15_000;

/** gh and ssh output we read is small; this only stops a runaway command from filling memory. */
export const DEFAULT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export type CommandErrorKind = "not-found" | "timeout" | "failed";

/** The command couldn't run to completion. A non-zero exit is not an error: callers read `exitCode`. */
export class CommandError extends Error {
  readonly command: string;
  readonly kind: CommandErrorKind;

  // Args stay out of the message so a future caller can't leak a secret through them.
  constructor(command: string, kind: CommandErrorKind, message: string) {
    super(message);
    this.name = "CommandError";
    this.command = command;
    this.kind = kind;
  }
}

export interface RunCommandOptions {
  cwd?: string;
  /** Full environment for the child. Defaults to process.env; callers build it from an injectable base. */
  environment?: NodeJS.ProcessEnv;
  /** Written to the child's stdin before it is closed. */
  stdin?: string;
  timeoutMilliseconds?: number;
  /** Combined stdout and stderr limit; past it the command is stopped and the call fails. */
  maxOutputBytes?: number;
  /**
   * The host OS, from the entry point. Process groups are POSIX only: left out, the command runs
   * in its own group as on Linux and macOS; `win32` turns that off.
   */
  platform?: NodeJS.Platform;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: RunCommandOptions,
) => Promise<CommandResult>;

/** Returns a copy of `base` with `overrides` applied; an `undefined` override removes the variable. */
export const buildEnvironment = (
  base: NodeJS.ProcessEnv,
  overrides: Record<string, string | undefined>,
): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = { ...base };
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete environment[name];
    } else {
      environment[name] = value;
    }
  }
  return environment;
};

// Process groups are POSIX only.
const usesProcessGroup = (platform: NodeJS.Platform | undefined) => platform !== "win32";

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

const assertDirectory = async (command: string, cwd: string) => {
  const isDirectory = await stat(cwd).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
  if (!isDirectory) {
    throw new CommandError(
      command,
      "failed",
      `${command} could not run: working directory ${cwd} does not exist or is not a directory.`,
    );
  }
};

/** Runs `gh` or `ssh` without a shell. Git goes through `runGit` instead. */
export const runCommand: CommandRunner = async (command, args, options = {}) => {
  const timeoutMilliseconds = options.timeoutMilliseconds ?? DEFAULT_COMMAND_TIMEOUT_MILLISECONDS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const ownGroup = usesProcessGroup(options.platform);

  // spawn reports a missing cwd as ENOENT too, which would read as "command not found".
  if (options.cwd !== undefined) {
    await assertDirectory(command, options.cwd);
  }

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.environment ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      // Own process group, so a timeout can stop grandchildren that hold our pipes open.
      detached: ownGroup,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let outputBytes = 0;
    let settled = false;

    const settle = (finish: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      finish();
    };

    // Settles at once: waiting for `close` would also wait for every grandchild holding a pipe.
    const abort = (error: CommandError) => {
      settle(() => {
        killTree(child, ownGroup);
        child.stdout.destroy();
        child.stderr.destroy();
        reject(error);
      });
    };

    const timer = setTimeout(() => {
      abort(
        new CommandError(
          command,
          "timeout",
          `${command} did not finish within ${timeoutMilliseconds} ms and was stopped.`,
        ),
      );
    }, timeoutMilliseconds);

    const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
      if (settled) {
        return;
      }
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) {
        abort(
          new CommandError(
            command,
            "failed",
            `${command} printed more than ${maxOutputBytes} bytes and was stopped.`,
          ),
        );
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on("data", collect(stdoutChunks));
    child.stderr.on("data", collect(stderrChunks));

    // The child may exit before reading everything; that EPIPE isn't our failure.
    child.stdin.on("error", () => {});
    // Always closed, so a prompt (e.g. ssh host key) gets EOF instead of waiting for the timeout.
    child.stdin.end(options.stdin ?? "");

    child.on("error", (error: NodeJS.ErrnoException) => {
      settle(() => {
        if (error.code === "ENOENT") {
          reject(new CommandError(command, "not-found", `${command} was not found on PATH.`));
          return;
        }
        reject(new CommandError(command, "failed", `${command} could not run: ${error.message}`));
      });
    });

    child.on("close", (exitCode, signal) => {
      settle(() => {
        if (exitCode === null) {
          reject(
            new CommandError(
              command,
              "failed",
              `${command} was stopped by signal ${signal ?? "?"}.`,
            ),
          );
          return;
        }
        resolve({
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
          exitCode,
        });
      });
    });
  });
};
