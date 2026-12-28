import { CommandError, runCommand } from "../process/run-command.js";
import type { CommandRunner } from "../process/run-command.js";

/** Above ssh's own ConnectTimeout, so a slow handshake still reports ssh's reason. */
export const DEFAULT_SSH_TIMEOUT_MILLISECONDS = 20_000;

export type SshProbeFailureReason =
  | "invalid-host"
  | "invalid-port"
  | "invalid-user"
  | "unknown-host-key"
  | "host-key-changed"
  | "permission-denied"
  | "host-not-found"
  | "unreachable"
  | "timeout"
  | "ssh-missing"
  | "unexpected";

export type SshProbeResult =
  | { ok: true; login: string }
  | { ok: false; reason: SshProbeFailureReason; message: string };

export interface SshProbeOptions {
  runner?: CommandRunner;
  /** Environment for ssh. Defaults to process.env (ssh needs SSH_AUTH_SOCK and HOME from it). */
  baseEnvironment?: NodeJS.ProcessEnv;
  timeoutMilliseconds?: number;
  /** The remote's port; ssh's default (or the ~/.ssh/config one) when left out. */
  port?: number;
  /** The remote's user; `git` when left out. */
  user?: string;
  /** The host OS, from the entry point; passed on to runCommand. */
  platform?: NodeJS.Platform;
}

/** Where the probe connects: the same port and user fetch and push will use. */
export interface SshProbeTarget {
  port?: number | undefined;
  user?: string | undefined;
}

// A plain host or ~/.ssh/config alias; anything else could be read by ssh as an option or a user.
const SSH_HOST_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,252}$/u;

// Same as the user in remote-url.ts, so ssh can't read it as an option.
const SSH_USER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/u;

const DEFAULT_SSH_USER = "git";

// GitHub's banner; it exits 1 even on success because it offers no shell. A deploy key answers
// as `owner/repo`, kept whole so it can never equal a profile login.
const BANNER_PATTERN =
  /Hi ([A-Za-z0-9_-]+(?:\/[A-Za-z0-9._-]+)?)! You've successfully authenticated/u;

const EXCERPT_MAX_LENGTH = 200;

// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point.
const TERMINAL_ESCAPE_PATTERN = /\u001b\[[0-9;?]*[A-Za-z]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point.
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/gu;

/** The first non-empty output lines, without control characters, short enough for a message. */
export const outputExcerpt = (output: string): string => {
  const text = output
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .slice(0, 3)
    .join(" ")
    // Terminal colour codes first, then any control character left.
    .replace(TERMINAL_ESCAPE_PATTERN, "")
    .replace(CONTROL_CHARACTER_PATTERN, "");
  return text.length > EXCERPT_MAX_LENGTH ? `${text.slice(0, EXCERPT_MAX_LENGTH)}…` : text;
};

/** ssh's arguments for the probe. Strict host key checking stays on: keys are never auto-accepted (owner decision 5). */
export const sshProbeArgs = (sshHost: string, target: SshProbeTarget = {}): string[] => [
  "-T",
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=10",
  ...(target.port === undefined ? [] : ["-p", String(target.port)]),
  "--",
  `${target.user ?? DEFAULT_SSH_USER}@${sshHost}`,
];

/** The command a user can run once in a terminal, matching the probe's port and user. */
const manualSshCommand = (sshHost: string, target: SshProbeTarget): string =>
  [
    "ssh -T",
    ...(target.port === undefined ? [] : [`-p ${target.port}`]),
    `${target.user ?? DEFAULT_SSH_USER}@${sshHost}`,
  ].join(" ");

const classifyFailure = (
  sshHost: string,
  target: SshProbeTarget,
  output: string,
): SshProbeResult => {
  const trust = `Connect once with \`${manualSshCommand(sshHost, target)}\` in a terminal to check and trust GitHub's host key, then run the check again.`;
  if (output.includes("REMOTE HOST IDENTIFICATION HAS CHANGED")) {
    return {
      ok: false,
      reason: "host-key-changed",
      message: `The host key for ${sshHost} doesn't match the one in ~/.ssh/known_hosts. Check GitHub's published SSH key fingerprints and update known_hosts before trying again.`,
    };
  }
  if (/Host key verification failed|No \S+ host key is known for/u.test(output)) {
    return {
      ok: false,
      reason: "unknown-host-key",
      message: `SSH doesn't know the host key for ${sshHost} yet. ${trust}`,
    };
  }
  if (output.includes("Permission denied (publickey")) {
    return {
      ok: false,
      reason: "permission-denied",
      message: `GitHub refused the SSH key for ${sshHost} (permission denied). Check that the host alias in ~/.ssh/config points at a key added to the profile's GitHub account and loaded in the SSH agent.`,
    };
  }
  if (output.includes("Could not resolve hostname")) {
    return {
      ok: false,
      reason: "host-not-found",
      message: `SSH could not resolve ${sshHost}. Check the SSH host (a hostname or an alias from ~/.ssh/config).`,
    };
  }
  if (/Connection timed out|Operation timed out/u.test(output)) {
    return {
      ok: false,
      reason: "timeout",
      message: `SSH to ${sshHost} timed out. Check the network connection.`,
    };
  }
  if (/Connection refused|Network is unreachable|No route to host/u.test(output)) {
    return {
      ok: false,
      reason: "unreachable",
      message: `SSH could not connect to ${sshHost}. Check the network connection and the host in ~/.ssh/config.`,
    };
  }
  const excerpt = outputExcerpt(output);
  return {
    ok: false,
    reason: "unexpected",
    message: `SSH to ${sshHost} didn't confirm a GitHub login${excerpt === "" ? "." : `: ${excerpt}`}`,
  };
};

/** Runs `ssh -T [-p <port>] <user>@<sshHost>` and reads which GitHub login the host's key belongs to. Never throws. */
export const probeSshLogin = async (
  sshHost: string,
  options: SshProbeOptions = {},
): Promise<SshProbeResult> => {
  if (!SSH_HOST_PATTERN.test(sshHost)) {
    return {
      ok: false,
      reason: "invalid-host",
      message: `"${outputExcerpt(sshHost)}" isn't a valid SSH host. Use a hostname or an alias from ~/.ssh/config.`,
    };
  }
  const { port, user } = options;
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65_535)) {
    return {
      ok: false,
      reason: "invalid-port",
      message: `"${outputExcerpt(String(port))}" isn't a valid SSH port. Use a whole number from 1 to 65535.`,
    };
  }
  if (user !== undefined && !SSH_USER_PATTERN.test(user)) {
    return {
      ok: false,
      reason: "invalid-user",
      message: `"${outputExcerpt(user)}" isn't a valid SSH user. Use letters, digits, ".", "_" or "-".`,
    };
  }
  const target: SshProbeTarget = { port, user };
  const runner = options.runner ?? runCommand;
  const timeoutMilliseconds = options.timeoutMilliseconds ?? DEFAULT_SSH_TIMEOUT_MILLISECONDS;
  try {
    const result = await runner("ssh", sshProbeArgs(sshHost, target), {
      environment: options.baseEnvironment ?? process.env,
      timeoutMilliseconds,
      ...(options.platform === undefined ? {} : { platform: options.platform }),
    });
    const output = `${result.stderr}\n${result.stdout}`;
    const login = BANNER_PATTERN.exec(output)?.[1];
    if (login !== undefined) {
      return { ok: true, login };
    }
    return classifyFailure(sshHost, target, output);
  } catch (error) {
    if (error instanceof CommandError && error.kind === "not-found") {
      return {
        ok: false,
        reason: "ssh-missing",
        message: "ssh was not found on PATH. Install OpenSSH to use SSH remotes.",
      };
    }
    if (error instanceof CommandError && error.kind === "timeout") {
      return {
        ok: false,
        reason: "timeout",
        message: `SSH to ${sshHost} did not finish within ${timeoutMilliseconds} ms. Check the network connection.`,
      };
    }
    return {
      ok: false,
      reason: "unexpected",
      message: `SSH to ${sshHost} could not run: ${error instanceof Error ? outputExcerpt(error.message) : "unknown error"}`,
    };
  }
};
