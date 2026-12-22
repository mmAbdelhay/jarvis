import { GitError } from "../git/run.js";

import {
  COMMIT_READ_TIMEOUT_MILLISECONDS,
  type CommitReadOptions,
  HISTORY_MAX_OUTPUT_BYTES,
  platformOf,
  validatedRevision,
  validatedSha,
} from "./commit-reads.js";
import {
  assertMirrorRunsNoConfiguredCommands,
  NO_HOOKS_ARGS,
  readMirrorBranchSha,
  runHookFreeGit,
} from "./mirror-git.js";

export interface TrialMergeResult {
  clean: boolean;
  /** Each conflicting path once, in git's order. Empty when clean. */
  conflictingFiles: string[];
  /** The target tip the merge was tried against, for the plan's freshness check. */
  targetSha: string;
}

export interface UnrelatedCommit {
  sha: string;
  subject: string;
}

export interface UnrelatedCommitsResult {
  targetSha: string;
  /** Children before parents. Empty when a direct merge brings only the feature's own commits. */
  commits: UnrelatedCommit[];
}

/** The target branch isn't in the mirror, so there is nothing to merge into. */
export class MissingTargetBranchError extends Error {
  constructor(readonly branch: string) {
    super(`The mirror has no branch ${JSON.stringify(branch)}.`);
    this.name = "MissingTargetBranchError";
  }
}

/** Source and target share no history, so there is no merge to try. */
export class UnrelatedHistoriesError extends Error {
  constructor(
    readonly targetBranch: string,
    cause: GitError,
  ) {
    super(`The source shares no history with ${JSON.stringify(targetBranch)}.`, { cause });
    this.name = "UnrelatedHistoriesError";
  }
}

const UNRELATED_HISTORIES = "refusing to merge unrelated histories";

const asCommit = (revision: string) => `${revision}^{commit}`;

/** A branch to merge into, by name, or an exact commit (e.g. the SHA a plan recorded). */
export type MergeTarget = string | { sha: string };

const resolveTarget = async (path: string, target: MergeTarget): Promise<string> => {
  if (typeof target !== "string") {
    return validatedSha(target.sha);
  }
  const branch = target;
  // Validated as a ref first, so the name can't turn into a revision expression.
  validatedRevision(`refs/heads/${branch}`);
  const sha = await readMirrorBranchSha(path, branch);
  if (sha === null) {
    throw new MissingTargetBranchError(branch);
  }
  return sha;
};

/**
 * `merge-tree --write-tree --name-only --no-messages -z` output: the tree id, then each
 * conflicting path, all NUL-terminated. Pure.
 */
export const parseMergeTreeOutput = (output: string): string[] => {
  const [, ...paths] = output.split("\0").filter((field) => field !== "");
  return [...new Set(paths)];
};

/**
 * Merges `source` into `targetBranch` in memory (docs/05 "Trial merges"); touches no ref or
 * worktree. `source` is a full SHA or a `refs/heads/...` ref. Throws `UnrelatedHistoriesError`
 * when they share no history, and `ConfiguredCommandError` when the mirror's config names a merge
 * driver or filter, which merge-tree would run.
 */
export const trialMerge = async (
  path: string,
  source: string,
  targetBranch: MergeTarget,
  options: CommitReadOptions = {},
): Promise<TrialMergeResult> => {
  const sourceRevision = asCommit(validatedRevision(source));
  await assertMirrorRunsNoConfiguredCommands(path);
  const targetSha = await resolveTarget(path, targetBranch);
  const args = [
    `--git-dir=${path}`,
    ...NO_HOOKS_ARGS,
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    "-z",
    "--end-of-options",
    targetSha,
    sourceRevision,
  ];
  try {
    await runHookFreeGit(args, {
      timeoutMilliseconds: COMMIT_READ_TIMEOUT_MILLISECONDS,
      ...platformOf(options),
    });
    return { clean: true, conflictingFiles: [], targetSha };
  } catch (error) {
    // Exit 1 means "merged with conflicts"; anything else is a real failure.
    if (error instanceof GitError && error.exitCode === 1) {
      return { clean: false, conflictingFiles: parseMergeTreeOutput(error.stdout), targetSha };
    }
    if (error instanceof GitError && error.stderr.includes(UNRELATED_HISTORIES)) {
      throw new UnrelatedHistoriesError(
        typeof targetBranch === "string" ? targetBranch : targetBranch.sha,
        error,
      );
    }
    throw error;
  }
};

/** Commits not in `ownCommits`, order kept. Pure. */
export const excludeOwnCommits = <Commit extends { sha: string }>(
  commits: readonly Commit[],
  ownCommits: readonly string[],
): Commit[] => {
  const own = new Set(ownCommits);
  return commits.filter((commit) => !own.has(commit.sha));
};

/**
 * What a direct merge of `source` into `targetBranch` would bring that isn't the feature's own
 * change set: `target..source` minus `ownCommits` (docs/07 flows B and H). Merge commits are left
 * out: they carry no change of their own beyond a resolution, which the change set already holds
 * when it isn't empty, and what they brought in is listed commit by commit.
 */
export const listUnrelatedCommits = async (
  path: string,
  source: string,
  targetBranch: MergeTarget,
  ownCommits: readonly string[],
  options: CommitReadOptions = {},
): Promise<UnrelatedCommitsResult> => {
  const sourceRevision = asCommit(validatedRevision(source));
  ownCommits.forEach((sha) => {
    validatedSha(sha);
  });
  const targetSha = await resolveTarget(path, targetBranch);
  // The unit separator can't appear in a SHA, so the first one splits off the subject.
  const output = await runHookFreeGit(
    [
      `--git-dir=${path}`,
      ...NO_HOOKS_ARGS,
      "log",
      "--no-merges",
      "--topo-order",
      "--format=%H%x1f%s",
      "--end-of-options",
      `${targetSha}..${sourceRevision}`,
      "--",
    ],
    {
      timeoutMilliseconds: COMMIT_READ_TIMEOUT_MILLISECONDS,
      maxBuffer: HISTORY_MAX_OUTPUT_BYTES,
      ...platformOf(options),
    },
  );
  const commits = output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const separator = line.indexOf("\x1f");
      return { sha: line.slice(0, separator), subject: line.slice(separator + 1) };
    });
  return { targetSha, commits: excludeOwnCommits(commits, ownCommits) };
};
