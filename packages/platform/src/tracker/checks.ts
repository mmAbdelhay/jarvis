// A pull request's failing checks, through gh signed in as the repository's
// account: what failed, the end of its log, and running it again. The token is
// in gh's environment only.
import { redactCredentials } from "./checks-redact.js";
import { ghEnvironment } from "./accounts/gh.js";
import type { CommandRunner } from "./process/run-command.js";

export interface FailingCheck {
  name: string;
  /** The check's page. */
  link: string;
  /** The last lines of the failed steps; empty for a check gh has no log of. */
  log: string;
  /** A GitHub Actions run, which gh can start again. */
  rerunnable: boolean;
}

export interface ChecksTarget {
  repository: string;
  number: number;
  token: string;
  runner: CommandRunner;
  baseEnvironment: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform | undefined;
}

const RUN_LINK = /\/actions\/runs\/(\d+)\/job\/(\d+)/u;
const LOG_LINES = 40;
const MAX_CHECKS = 3;

const gh = (target: ChecksTarget, args: readonly string[]) =>
  target.runner("gh", args, {
    environment: { ...ghEnvironment(target.baseEnvironment), GH_TOKEN: target.token },
    maxOutputBytes: 16 * 1024 * 1024,
    timeoutMilliseconds: 60_000,
    ...(target.platform === undefined ? {} : { platform: target.platform }),
  });

const failed = async (target: ChecksTarget) => {
  const result = await gh(target, [
    "pr",
    "checks",
    String(target.number),
    "--repo",
    target.repository,
    "--json",
    "name,link,bucket",
  ]);
  // gh exits non-zero when a check fails, with the list still on stdout.
  let list: unknown;
  try {
    list = JSON.parse(result.stdout);
  } catch {
    throw new Error(
      `gh pr checks failed: ${redactCredentials(result.stderr.trim(), target.token).slice(0, 200)}`,
    );
  }
  return (Array.isArray(list) ? list : []).flatMap((item: Record<string, unknown>) =>
    item?.["bucket"] === "fail" && typeof item["name"] === "string"
      ? [{ name: item["name"], link: typeof item["link"] === "string" ? item["link"] : "" }]
      : [],
  );
};

export const failingChecks = async (target: ChecksTarget): Promise<FailingCheck[]> =>
  Promise.all(
    (await failed(target)).slice(0, MAX_CHECKS).map(async (check) => {
      const job = RUN_LINK.exec(check.link)?.[2];
      let log = "";
      if (job !== undefined) {
        const result = await gh(target, [
          "run",
          "view",
          "--job",
          job,
          "--log-failed",
          "--repo",
          target.repository,
        ]).catch(() => undefined);
        if (result?.exitCode === 0) {
          log = redactCredentials(result.stdout.trimEnd(), target.token)
            .split("\n")
            .slice(-LOG_LINES)
            .join("\n");
        }
      }
      return { ...check, log, rerunnable: job !== undefined };
    }),
  );

/** Starts the failed jobs again; the number of runs started. */
export const rerunFailedChecks = async (target: ChecksTarget): Promise<number> => {
  const runs = new Set(
    (await failed(target)).flatMap((check) => RUN_LINK.exec(check.link)?.[1] ?? []),
  );
  if (runs.size === 0) {
    throw new Error("No GitHub Actions run to start again for this pull request.");
  }
  for (const run of runs) {
    const result = await gh(target, ["run", "rerun", run, "--failed", "--repo", target.repository]);
    if (result.exitCode !== 0) {
      throw new Error(
        `gh run rerun failed: ${redactCredentials(result.stderr.trim(), target.token).slice(0, 200)}`,
      );
    }
  }
  return runs.size;
};
