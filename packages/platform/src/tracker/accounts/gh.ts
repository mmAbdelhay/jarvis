import { z } from "zod";

import type { GhAccount } from "@jarvis/core/tracker";

import { GhError } from "@jarvis/core/tracker";
import { buildEnvironment, CommandError, runCommand } from "../process/run-command.js";
import type { CommandResult, CommandRunner } from "../process/run-command.js";

export const GITHUB_HOST = "github.com";

export interface GhOptions {
  /** Environment to start from. Defaults to process.env. */
  baseEnvironment?: NodeJS.ProcessEnv;
  /** The host OS, from the entry point; passed on to runCommand. */
  platform?: NodeJS.Platform;
}

// Any of these makes gh answer with the environment's token instead of the requested account's.
const OVERRIDING_VARIABLES = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GH_HOST",
] as const;

// Debug traces land on stderr, which ends up in error messages.
const DEBUG_VARIABLES = ["GH_DEBUG", "DEBUG"] as const;

/** The environment for every gh call: no token overrides, no debug, no prompts, no colour, no update checks. */
export const ghEnvironment = (base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  buildEnvironment(base, {
    ...Object.fromEntries(
      [...OVERRIDING_VARIABLES, ...DEBUG_VARIABLES].map((name) => [name, undefined]),
    ),
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    NO_COLOR: "1",
  });

const runGh = async (
  args: readonly string[],
  runner: CommandRunner,
  options: GhOptions,
): Promise<CommandResult> => {
  try {
    return await runner("gh", args, {
      environment: ghEnvironment(options.baseEnvironment),
      ...(options.platform === undefined ? {} : { platform: options.platform }),
    });
  } catch (error) {
    if (error instanceof CommandError && error.kind === "not-found") {
      throw new GhError("not-installed", "The GitHub CLI (gh) is not installed or not on PATH.");
    }
    throw error;
  }
};

const ghAccountEntrySchema = z.object({
  login: z.string().min(1),
  host: z.string().optional(),
  active: z.boolean().optional(),
  scopes: z.string().optional(),
  state: z.string().optional(),
});

const ghStatusSchema = z.object({
  hosts: z.record(z.string(), z.array(z.unknown())),
});

const NOT_LOGGED_IN_PATTERN = /not logged in|no oauth token/iu;
const UNKNOWN_FLAG_PATTERN = /unknown flag/iu;

// `--json` on auth status and `--user` on auth token are recent additions.
const throwIfTooOld = (result: CommandResult) => {
  if (UNKNOWN_FLAG_PATTERN.test(result.stderr)) {
    throw new GhError(
      "too-old",
      "The installed GitHub CLI (gh) is too old. Update gh to 2.40 or newer.",
    );
  }
};

/** Accounts gh knows about, from `gh auth status --json hosts`. Never asks gh for a token. */
export const listGhAccounts = async (
  runner: CommandRunner = runCommand,
  options: GhOptions = {},
): Promise<GhAccount[]> => {
  const result = await runGh(["auth", "status", "--json", "hosts"], runner, options);
  if (result.exitCode !== 0) {
    throwIfTooOld(result);
    // With --json gh exits 0 even for broken accounts; a non-zero exit is fatal, or an older gh with nobody logged in.
    if (NOT_LOGGED_IN_PATTERN.test(result.stderr)) {
      return [];
    }
    throw new GhError(
      "failed",
      `gh auth status failed (exit ${result.exitCode}): ${result.stderr.trim()}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new GhError("unexpected-output", "gh auth status did not return JSON.");
  }
  const status = ghStatusSchema.safeParse(parsed);
  if (!status.success) {
    throw new GhError("unexpected-output", "gh auth status returned JSON in an unknown shape.");
  }

  const accounts: GhAccount[] = [];
  for (const [hostKey, entries] of Object.entries(status.data.hosts)) {
    for (const entry of entries) {
      // Skip entries we can't read rather than hide every other account.
      const account = ghAccountEntrySchema.safeParse(entry);
      if (!account.success) {
        continue;
      }
      const host = account.data.host ?? hostKey;
      // GitHub Enterprise is out of scope, and ghToken only asks for github.com tokens.
      if (host !== GITHUB_HOST) {
        continue;
      }
      accounts.push({
        login: account.data.login,
        host,
        active: account.data.active ?? false,
        scopes: (account.data.scopes ?? "")
          .split(",")
          .map((scope) => scope.trim())
          .filter((scope) => scope !== ""),
        state: account.data.state ?? "unknown",
      });
    }
  }
  return accounts;
};

/** The token gh stores for `login` on github.com, without switching gh's active account. */
export const ghToken = async (
  login: string,
  runner: CommandRunner = runCommand,
  options: GhOptions = {},
): Promise<string> => {
  const result = await runGh(
    ["auth", "token", "--user", login, "--hostname", GITHUB_HOST],
    runner,
    options,
  );
  if (result.exitCode !== 0) {
    throwIfTooOld(result);
    if (NOT_LOGGED_IN_PATTERN.test(result.stderr)) {
      throw new GhError(
        "not-logged-in",
        `gh has no token for "${login}" on ${GITHUB_HOST}. Run \`gh auth login\` for that account.`,
      );
    }
    // Belt and braces: whatever gh printed on stdout must not reach the message via stderr.
    const printed = result.stdout.trim();
    const stderr =
      printed === ""
        ? result.stderr.trim()
        : result.stderr.split(printed).join("[redacted]").trim();
    throw new GhError(
      "failed",
      `gh auth token for "${login}" failed (exit ${result.exitCode}): ${stderr}`,
    );
  }

  const token = result.stdout.trim();
  if (token === "" || /\s/u.test(token)) {
    throw new GhError(
      "unexpected-output",
      `gh auth token for "${login}" returned no usable token.`,
    );
  }
  return token;
};
