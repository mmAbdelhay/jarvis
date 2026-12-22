import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import { GitError } from "../git/run.js";

import { type CommitReadOptions, platformOf, validatedSha } from "./commit-reads.js";
import { assertNoConfiguredCommands, NO_HOOKS_ARGS, runHookFreeGit } from "./mirror-git.js";
import {
  checkWorktreeOfMirror,
  unmergedFiles,
  WORKTREE_GIT_TIMEOUT_MILLISECONDS,
  worktreeGit,
} from "./mirror-worktree.js";
import type { WorktreeGit } from "./mirror-worktree.js";

export interface RebaseOntoOptions extends CommitReadOptions {
  mirrorPath: string;
  /** Must be a worktree of `mirrorPath` on a detached HEAD at `headSha`; anything else is refused. */
  worktreePath: string;
  /** The node's head the worktree was created at, so the rebase is pinned to what the plan showed. */
  headSha: string;
  /** The commit the node's own commits go on. */
  newBase: string;
  /** The last commit to leave out: the node's commits after it are replayed. An ancestor of `headSha`. */
  upstream: string;
  committerName: string;
  committerEmail: string;
}

export type RebaseOntoResult =
  | { conflict: false; newSha: string; picked: number }
  | { conflict: true; files: string[] };

/** The worktree isn't on a detached HEAD at the expected commit, so nothing is rebased. */
export class WorktreeNotAtHeadError extends Error {
  constructor(
    readonly path: string,
    readonly expectedSha: string,
  ) {
    super(`The worktree ${JSON.stringify(path)} is not on a detached HEAD at ${expectedSha}.`);
    this.name = "WorktreeNotAtHeadError";
  }
}

/** `upstream` isn't an ancestor of the head, so the rebase would replay commits nobody planned. */
export class UpstreamNotAncestorError extends Error {
  constructor(
    readonly upstream: string,
    readonly headSha: string,
  ) {
    super(`${upstream} is not an ancestor of ${headSha}.`);
    this.name = "UpstreamNotAncestorError";
  }
}

/** `upstream` is the head: the node has no commits of its own to replay. */
export class NoOwnCommitsError extends Error {
  constructor(readonly headSha: string) {
    super(`The node has no commits of its own after ${headSha}.`);
    this.name = "NoOwnCommitsError";
  }
}

/** Merges in the range: a rebase would leave them out and replay what they brought in. */
export class ChildHasMergesError extends Error {
  constructor(readonly merges: readonly string[]) {
    super(`The node holds merge commits a rebase would flatten: ${merges.join(", ")}.`);
    this.name = "ChildHasMergesError";
  }
}

/** The rebase failed and `rebase --abort` failed too; `cause` is the rebase's own error. */
export class RebaseAbortFailedError extends Error {
  constructor(
    readonly abortError: unknown,
    options: ErrorOptions,
  ) {
    super("The rebase failed and could not be aborted.", options);
    this.name = "RebaseAbortFailedError";
  }
}

/** The old parent tip in a node can't be told: no stale copy is in it, or they sit on split lines. */
export class OldParentTipError extends Error {
  constructor(readonly candidates: readonly string[]) {
    super(`No single old parent tip among ${JSON.stringify(candidates)}.`);
    this.name = "OldParentTipError";
  }
}

/** Commits under the old parent tip that aren't stale copies: the rebase would drop them. */
export class OwnCommitBelowOldParentTipError extends Error {
  constructor(readonly shas: readonly string[]) {
    super(`Commits under the old parent tip are not parent copies: ${shas.join(", ")}.`);
    this.name = "OwnCommitBelowOldParentTipError";
  }
}

/** Node commits above the old parent tip that the parent rewrote with other content. */
export class AmendedParentCommitError extends Error {
  constructor(readonly shas: readonly string[]) {
    super(`Commits above the old parent tip were rewritten in the parent: ${shas.join(", ")}.`);
    this.name = "AmendedParentCommitError";
  }
}

// Config a planted mirror config could set to change what the rebase does; ignored by gits that
// don't know a key (e.g. rebase.rebaseMerges before 2.42).
const REBASE_CONFIG_ARGS: readonly string[] = [
  "-c",
  "rebase.backend=merge",
  "-c",
  "rebase.rebaseMerges=false",
  "-c",
  "rebase.updateRefs=false",
  "-c",
  "rebase.autoSquash=false",
  "-c",
  "rebase.autoStash=false",
  "-c",
  "rebase.missingCommitsCheck=ignore",
  "-c",
  "rerere.enabled=false",
  "-c",
  "commit.gpgSign=false",
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
  "-c",
  "core.editor=true",
  "-c",
  "sequence.editor=true",
];

// All in git 2.39 (`--empty` since 2.26, `--no-update-refs` since 2.38, ort since 2.33). ort by
// name: a planted `pull.twohead` would otherwise run its `git merge-<name>` command.
const REBASE_FLAGS: readonly string[] = [
  "--merge",
  "--strategy=ort",
  "--no-autostash",
  "--no-autosquash",
  "--no-update-refs",
  "--no-keep-empty",
  "--empty=drop",
  "--no-gpg-sign",
  "--no-verify",
  "--no-rerere-autoupdate",
  "--quiet",
];

// An editor would wait on a terminal nobody watches.
const NO_EDITOR_VARIABLES = { GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true" };

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const directoryExists = async (path: string): Promise<boolean> => {
  try {
    return (await lstat(path)).isDirectory();
  } catch (error) {
    if (isMissing(error)) {
      return false;
    }
    throw error;
  }
};

const rebaseInProgress = async (git: WorktreeGit, path: string): Promise<boolean> => {
  const [merge, apply] = await Promise.all([
    git(["rev-parse", "--git-path", "rebase-merge"]),
    git(["rev-parse", "--git-path", "rebase-apply"]),
  ]);
  const found = await Promise.all([
    directoryExists(resolve(path, merge)),
    directoryExists(resolve(path, apply)),
  ]);
  return found.includes(true);
};

const isDetachedAt = async (git: WorktreeGit, sha: string): Promise<boolean> => {
  try {
    await git(["symbolic-ref", "--quiet", "HEAD"]);
    return false;
  } catch (error) {
    if (!(error instanceof GitError) || error.exitCode !== 1) {
      throw error;
    }
  }
  return (await git(["rev-parse", "--verify", "HEAD"])) === sha;
};

const isAncestor = async (git: WorktreeGit, ancestor: string, descendant: string) => {
  try {
    await git(["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) {
      return false;
    }
    throw error;
  }
};

const lines = (output: string): string[] => output.split("\n").filter((line) => line !== "");

/**
 * `git rebase --onto <newBase> <upstream>` on the worktree's detached HEAD: replays the commits
 * of `upstream..headSha` onto `newBase`, the HEAD staying detached so no mirror branch moves.
 * - Merge backend with ort; no autostash, autosquash, update-refs, rerere or signing, whatever the
 *   mirror's config says; hooks, fsmonitor and the untracked cache off; no editor.
 * - Commits empty from the start and those that become empty are dropped (`--no-keep-empty`,
 *   `--empty=drop`); they don't count in `picked`, which can then be 0 with `newSha` = `newBase`.
 * - A conflict aborts the rebase, leaving the worktree clean at `headSha`, and lists the files.
 * Before rebasing anything, throws `InvalidRevisionError`, `NotMirrorWorktreeError`,
 * `ConfiguredCommandError`, `WorktreeNotAtHeadError`, `NoOwnCommitsError` (`upstream` is the
 * head), `UpstreamNotAncestorError`, or `ChildHasMergesError`: without `--rebase-merges` a merge
 * would be left out and what it brought in replayed one by one.
 * Any other failure is aborted and rethrown (or `RebaseAbortFailedError`); callers remove the
 * worktree whenever this throws.
 */
export const rebaseOnto = async (options: RebaseOntoOptions): Promise<RebaseOntoResult> => {
  const headSha = validatedSha(options.headSha);
  const newBase = validatedSha(options.newBase);
  const upstream = validatedSha(options.upstream);
  const path = resolve(options.worktreePath);
  const git = worktreeGit(
    path,
    options.committerName,
    options.committerEmail,
    NO_EDITOR_VARIABLES,
    options,
  );
  await checkWorktreeOfMirror(git, options.mirrorPath, path);
  await assertNoConfiguredCommands(git);
  if (!(await isDetachedAt(git, headSha))) {
    throw new WorktreeNotAtHeadError(path, headSha);
  }
  await git(["rev-parse", "--verify", "--quiet", `${newBase}^{commit}`]);
  if (upstream === headSha) {
    throw new NoOwnCommitsError(headSha);
  }
  if (!(await isAncestor(git, upstream, headSha))) {
    throw new UpstreamNotAncestorError(upstream, headSha);
  }
  const merges = lines(await git(["rev-list", "--merges", `${upstream}..${headSha}`, "--"]));
  if (merges.length > 0) {
    throw new ChildHasMergesError(merges);
  }
  try {
    await git([...REBASE_CONFIG_ARGS, "rebase", ...REBASE_FLAGS, "--onto", newBase, upstream]);
  } catch (error) {
    if (!(error instanceof GitError) || !(await rebaseInProgress(git, path))) {
      throw error;
    }
    const files = await unmergedFiles(git);
    try {
      await git([...REBASE_CONFIG_ARGS, "rebase", "--abort"]);
    } catch (abortError) {
      throw new RebaseAbortFailedError(abortError, { cause: error });
    }
    if (files.length === 0) {
      throw error;
    }
    return { conflict: true, files };
  }
  const newSha = await git(["rev-parse", "--verify", "HEAD"]);
  const picked = Number(await git(["rev-list", "--count", `${newBase}..${newSha}`, "--"]));
  return { conflict: false, newSha, picked };
};

export interface OldParentTipOptions extends CommitReadOptions {
  mirrorPath: string;
  /** The node's head. */
  headSha: string;
  /** The rewritten parent's current tip. */
  parentHeadSha: string;
  /** The tip of the stack root's main branch: its commits are never the parent's own. */
  mainSha: string;
  /** Node commits holding a parent commit's patch-id under another SHA. */
  staleCopyShas: readonly string[];
}

// Author identity and date survive a rebase or amend of the commit, whatever its content.
const authorKeys = async (git: WorktreeGit, revisions: readonly string[]) =>
  lines(
    await git([
      "log",
      "--no-merges",
      "--date=raw",
      "--format=%H%x00%an%x00%ae%x00%ad",
      ...revisions,
      "--",
    ]),
  ).map((line) => {
    const separator = line.indexOf("\0");
    return { sha: line.slice(0, separator), key: line.slice(separator + 1) };
  });

/**
 * The `upstream` for a `parent-moved` rebase: the old parent tip the node was built on, its
 * merge-base with the old parent. Of the stale copies in `headSha`, the one all others are
 * ancestors of. Refuses what the rebase would get wrong:
 * - `OldParentTipError`: no stale copy in the head, or copies on more than one line of history;
 * - `OwnCommitBelowOldParentTipError`: a commit of `merge-base(head, parent)..tip` that is neither
 *   a stale copy nor an amended parent commit, which the rebase would drop with the parent's;
 * - `AmendedParentCommitError`: a node commit above the tip that is an amended parent commit,
 *   which the rebase would replay as the node's own.
 * An amended parent commit has the author and date of one of the parent's own rewritten commits
 * (`parentHead`, not in the head nor in `mainSha`). Read-only.
 * Known limits, refused though safe: parent commits squashed together, and an own commit made in
 * the same second as a parent commit by the same author.
 */
export const readOldParentTip = async (options: OldParentTipOptions): Promise<string> => {
  const head = validatedSha(options.headSha);
  const parentHead = validatedSha(options.parentHeadSha);
  const main = validatedSha(options.mainSha);
  const candidates = options.staleCopyShas.map((sha) => validatedSha(sha));
  const git: WorktreeGit = (args) =>
    runHookFreeGit([`--git-dir=${options.mirrorPath}`, ...NO_HOOKS_ARGS, ...args], {
      timeoutMilliseconds: WORKTREE_GIT_TIMEOUT_MILLISECONDS,
      ...platformOf(options),
    });
  const inHead = await Promise.all(candidates.map((sha) => isAncestor(git, sha, head)));
  const reachable = candidates.filter((_, index) => inHead[index] === true);
  if (reachable.length === 0) {
    throw new OldParentTipError(candidates);
  }
  const tips = lines(await git(["merge-base", "--independent", ...reachable]));
  const [tip] = tips;
  if (tips.length !== 1 || tip === undefined) {
    throw new OldParentTipError(candidates);
  }
  let base: string;
  try {
    base = await git(["merge-base", head, parentHead]);
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) {
      throw new OldParentTipError(candidates);
    }
    throw error;
  }
  const [below, above, parentOwn] = await Promise.all([
    authorKeys(git, [`${base}..${tip}`]),
    authorKeys(git, [`${tip}..${head}`]),
    authorKeys(git, [parentHead, "--not", head, main]),
  ]);
  const stale = new Set(candidates);
  const parentKeys = new Set(parentOwn.map((each) => each.key));
  // Merges count too: the rebase would drop them with the rest.
  const belowShas = lines(await git(["rev-list", `${base}..${tip}`, "--"]));
  const belowKeys = new Map(below.map((each) => [each.sha, each.key]));
  const own = belowShas.filter((sha) => {
    const key = belowKeys.get(sha);
    return !stale.has(sha) && (key === undefined || !parentKeys.has(key));
  });
  if (own.length > 0) {
    throw new OwnCommitBelowOldParentTipError(own);
  }
  const amended = above.filter((each) => parentKeys.has(each.key)).map((each) => each.sha);
  if (amended.length > 0) {
    throw new AmendedParentCommitError(amended);
  }
  return tip;
};
