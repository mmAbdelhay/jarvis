import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readlink, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { GitError } from "../git/run.js";

import { type CommitReadOptions, platformOf, validatedSha } from "./commit-reads.js";
import {
  assertMirrorRunsNoConfiguredCommands,
  assertNoConfiguredCommands,
  ConfiguredCommandError,
  NO_HOOKS_ARGS,
  runHookFreeGit,
  updateMirrorCommitter,
} from "./mirror-git.js";

/** Checkouts and cherry-picks of a large repo; local work only, no network. */
export const WORKTREE_GIT_TIMEOUT_MILLISECONDS = 10 * 60 * 1000;

export interface CreateWorktreeOptions extends CommitReadOptions {
  mirrorPath: string;
  /** `<data dir>/worktrees`: every worktree lives directly inside it. */
  worktreesRoot: string;
  /** One plain path segment, such as the action id. */
  id: string;
  startSha: string;
  committerName: string;
  committerEmail: string;
}

export interface RemoveWorktreeOptions extends CommitReadOptions {
  mirrorPath: string;
  worktreesRoot: string;
  path: string;
}

export interface CherryPickOptions extends CommitReadOptions {
  mirrorPath: string;
  /** Must be a worktree of `mirrorPath`; anything else is refused before any pick. */
  worktreePath: string;
  /** Oldest first. */
  shas: readonly string[];
  committerName: string;
  committerEmail: string;
  /**
   * Leaves a conflicted pick in progress, its files unmerged, for someone to resolve (spec 019),
   * instead of aborting it.
   */
  keepConflict?: boolean;
}

export interface PickedCommit {
  sourceSha: string;
  newSha: string;
}

/** `merge`: never picked (see `cherryPickCommits`). `empty`: already applied, or empty itself. */
export type SkipReason = "merge" | "empty";

export interface SkippedCommit {
  sha: string;
  reason: SkipReason;
}

export type CherryPickResult =
  | { conflict: false; picked: PickedCommit[]; skipped: SkippedCommit[] }
  | {
      conflict: true;
      /**
       * The commit that conflicted; the picks before it stay in the worktree. Aborted, unless
       * `keepConflict` left it in progress.
       */
      sha: string;
      files: string[];
      picked: PickedCommit[];
      skipped: SkippedCommit[];
    };

/** The path isn't a worktree of the given mirror, so nothing runs in it. */
export class NotMirrorWorktreeError extends Error {
  constructor(
    readonly path: string,
    options?: ErrorOptions,
  ) {
    super(`Not a worktree of the mirror: ${JSON.stringify(path)}`, options);
    this.name = "NotMirrorWorktreeError";
  }
}

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const isExisting = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "EEXIST";

const isPlainSegment = (id: string) =>
  id !== "" && !id.startsWith(".") && !/[/\\\0]/u.test(id) && !id.includes("..");

/** `<worktreesRoot>/<id>`. The id must be one plain path segment. */
export const worktreePath = (worktreesRoot: string, id: string): string => {
  if (!isPlainSegment(id)) {
    throw new Error(`Unsafe id for a worktree path: ${JSON.stringify(id)}`);
  }
  return join(worktreesRoot, id);
};

// Jarvis: `options` carries the host OS from the entry point to every timed run here.
const runMirrorGit = (
  mirrorPath: string,
  args: readonly string[],
  options: CommitReadOptions = {},
) =>
  runHookFreeGit([`--git-dir=${mirrorPath}`, ...NO_HOOKS_ARGS, ...args], {
    timeoutMilliseconds: WORKTREE_GIT_TIMEOUT_MILLISECONDS,
    ...platformOf(options),
  });

export type WorktreeGit = (args: readonly string[]) => Promise<string>;

/**
 * Runs git in `path` only: the ceiling stops discovery at its parent, so a directory that isn't a
 * worktree fails instead of reaching an enclosing repo. The identity is pinned per command, so a
 * config rewrite meanwhile can't change it.
 */
export const worktreeGit =
  (
    path: string,
    committerName: string,
    committerEmail: string,
    extraVariables: Readonly<Record<string, string>> = {},
    options: CommitReadOptions = {},
  ): WorktreeGit =>
  (args) =>
    runHookFreeGit(
      [
        ...NO_HOOKS_ARGS,
        "-c",
        `user.name=${committerName}`,
        "-c",
        `user.email=${committerEmail}`,
        ...args,
      ],
      {
        cwd: path,
        baseEnvironment: {
          ...process.env,
          ...extraVariables,
          GIT_CEILING_DIRECTORIES: dirname(path),
        },
        timeoutMilliseconds: WORKTREE_GIT_TIMEOUT_MILLISECONDS,
        ...platformOf(options),
      },
    );

/**
 * A worktree of the mirror at `<worktreesRoot>/<id>` on a detached HEAD at `startSha`. Detached,
 * not on a local branch: a mirror's `refs/heads/*` are the remote's branches, so a local one would
 * show up as a remote branch, and fetch refuses to update a branch checked out in a worktree.
 * Push with `pushBranch`. The identity also goes into the mirror's config, which worktrees share.
 * Needs the repo's mirror lock. Fails, touching nothing, if the path exists, or with
 * `ConfiguredCommandError` if the mirror's config names a merge driver or filter.
 */
export const createWorktree = async (options: CreateWorktreeOptions): Promise<string> => {
  const { mirrorPath, worktreesRoot } = options;
  const startSha = validatedSha(options.startSha);
  const path = worktreePath(worktreesRoot, options.id);
  await assertMirrorRunsNoConfiguredCommands(mirrorPath);
  await mkdir(worktreesRoot, { recursive: true, mode: 0o700 });
  await chmod(worktreesRoot, 0o700);
  try {
    // Not recursive: EEXIST means someone else owns the path, so it's left alone.
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (isExisting(error)) {
      throw new Error(`A worktree path already exists: ${JSON.stringify(path)}`, { cause: error });
    }
    throw error;
  }
  try {
    await updateMirrorCommitter(mirrorPath, options.committerName, options.committerEmail);
    await runMirrorGit(
      mirrorPath,
      ["worktree", "add", "--quiet", "--detach", "--", path, startSha],
      options,
    );
  } catch (error) {
    // The original failure is what the caller needs; a failed cleanup mustn't replace it.
    await removeWorktree({ mirrorPath, worktreesRoot, path, ...platformOf(options) }).catch(
      () => undefined,
    );
    throw error;
  }
  return path;
};

/**
 * The real path of a worktree directory to delete, or undefined when it's already gone. Refuses
 * anything that isn't a real directory directly inside `worktreesRoot` (after resolving symlinks),
 * so a bad path can't delete user data.
 */
const checkedWorktreeDirectory = async (
  worktreesRoot: string,
  path: string,
): Promise<string | undefined> => {
  // Lexically normalised first: lstat of `link/` or `link/.` follows the link.
  const target = resolve(path);
  let stats: Stats;
  try {
    stats = await lstat(target);
  } catch (error) {
    if (!isMissing(error)) {
      throw error;
    }
    return undefined;
  }
  const refuse = (why: string) =>
    new Error(`Refusing to delete ${JSON.stringify(path)} as a worktree: ${why}.`);
  if (stats.isSymbolicLink()) {
    throw refuse("it is a symbolic link");
  }
  if (!stats.isDirectory()) {
    throw refuse("it is not a directory");
  }
  const [realRoot, realPath] = await Promise.all([realpath(worktreesRoot), realpath(target)]);
  if (dirname(realPath) !== realRoot) {
    throw refuse("it is not directly inside the worktrees directory");
  }
  if (!isPlainSegment(basename(realPath))) {
    throw refuse("it is not a worktree directory");
  }
  return realPath;
};

/**
 * Removes a worktree and prunes the mirror's record of it, whatever state it's in, under the
 * checks of `checkedWorktreeDirectory`. A missing path only prunes. Needs the repo's mirror lock.
 */
export const removeWorktree = async (options: RemoveWorktreeOptions): Promise<void> => {
  const { mirrorPath, worktreesRoot, path } = options;
  const realPath = await checkedWorktreeDirectory(worktreesRoot, path);
  if (realPath !== undefined) {
    try {
      // Twice forced: also removes a locked or conflicted worktree.
      await runMirrorGit(
        mirrorPath,
        ["worktree", "remove", "--force", "--force", "--", realPath],
        options,
      );
    } catch {
      // Not a registered worktree (e.g. a half-made one): the checks made deleting it safe.
    }
    await rm(realPath, { recursive: true, force: true });
  }
  await runMirrorGit(mirrorPath, ["worktree", "prune"], options);
};

/**
 * Deletes a worktree directory whose mirror is gone with its repo, so there's no record to prune.
 * Same path checks as `removeWorktree`.
 */
export const removeOrphanWorktreeDirectory = async (
  worktreesRoot: string,
  path: string,
): Promise<void> => {
  const realPath = await checkedWorktreeDirectory(worktreesRoot, path);
  if (realPath !== undefined) {
    await rm(realPath, { recursive: true, force: true });
  }
};

/** Refuses unless git, run in `path`, finds the mirror as its common directory. */
export const checkWorktreeOfMirror = async (git: WorktreeGit, mirrorPath: string, path: string) => {
  let commonDirectory: string;
  try {
    commonDirectory = await git(["rev-parse", "--git-common-dir"]);
  } catch (error) {
    // A planted config hook is refused as such, whatever the directory turns out to be.
    if (error instanceof ConfiguredCommandError) {
      throw error;
    }
    throw new NotMirrorWorktreeError(path, { cause: error });
  }
  const [found, expected] = await Promise.all([
    realpath(resolve(path, commonDirectory)),
    realpath(mirrorPath),
  ]);
  if (found !== expected) {
    throw new NotMirrorWorktreeError(path);
  }
};

const parentCount = async (git: WorktreeGit, sha: string): Promise<number> => {
  const line = await git([
    "rev-list",
    "--parents",
    "--max-count=1",
    "--end-of-options",
    `${sha}^{commit}`,
    "--",
  ]);
  return line.split(" ").length - 1;
};

export const unmergedFiles = async (git: WorktreeGit): Promise<string[]> => {
  const output = await git(["diff", "--name-only", "--diff-filter=U", "-z"]);
  return [...new Set(output.split("\0").filter((file) => file !== ""))];
};

const cherryPickInProgress = async (git: WorktreeGit): Promise<boolean> => {
  try {
    await git(["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"]);
    return true;
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) {
      return false;
    }
    throw error;
  }
};

type PickOutcome =
  | { kind: "picked"; newSha: string }
  | { kind: "skipped"; reason: SkipReason }
  | { kind: "conflict"; files: string[] };

const pickOne = async (
  git: WorktreeGit,
  sha: string,
  keepConflict: boolean,
): Promise<PickOutcome> => {
  if ((await parentCount(git, sha)) > 1) {
    return { kind: "skipped", reason: "merge" };
  }
  try {
    // ort by name: a planted `pull.twohead` would otherwise run its `git merge-<name>` command.
    await git(["cherry-pick", "-x", "--strategy=ort", "--no-gpg-sign", sha]);
    return { kind: "picked", newSha: await git(["rev-parse", "HEAD"]) };
  } catch (error) {
    if (!(error instanceof GitError) || !(await cherryPickInProgress(git))) {
      throw error;
    }
    const files = await unmergedFiles(git);
    if (files.length > 0) {
      if (!keepConflict) {
        await git(["cherry-pick", "--abort"]);
      }
      return { kind: "conflict", files };
    }
    // Nothing unmerged and nothing staged: the pick came out empty.
    const status = await git(["status", "--porcelain", "--untracked-files=no"]);
    if (status !== "") {
      await git(["cherry-pick", "--abort"]);
      throw error;
    }
    await git(["cherry-pick", "--skip"]);
    return { kind: "skipped", reason: "empty" };
  }
};

/**
 * `cherry-pick -x` each SHA in the given order (oldest first) on the worktree's HEAD.
 * - Merge commits are skipped, never picked with `-m 1`: a merge's diff against its first parent
 *   holds everything it brought in, which the change set lists commit by commit (or leaves out as
 *   not the feature's), and a resolution can't be re-applied on another base (docs/04 §2, §4).
 * - An empty pick (already applied, or an empty commit) is skipped and recorded.
 * - A conflict aborts that pick, leaving the worktree clean at the last good pick; with
 *   `keepConflict`, the pick stays in progress with its files unmerged.
 * Throws `NotMirrorWorktreeError` before any pick if the path isn't a worktree of the mirror, and
 * `ConfiguredCommandError` if its config names a merge driver, filter or `merge-*` alias.
 */
export const cherryPickCommits = async (options: CherryPickOptions): Promise<CherryPickResult> => {
  const { shas } = options;
  shas.forEach((sha) => {
    validatedSha(sha);
  });
  const path = resolve(options.worktreePath);
  const git = worktreeGit(path, options.committerName, options.committerEmail, {}, options);
  await checkWorktreeOfMirror(git, options.mirrorPath, path);
  await assertNoConfiguredCommands(git);
  const picked: PickedCommit[] = [];
  const skipped: SkippedCommit[] = [];
  for (const sha of shas) {
    // One at a time: each pick builds on the one before.
    // eslint-disable-next-line no-await-in-loop
    const outcome = await pickOne(git, sha, options.keepConflict === true);
    if (outcome.kind === "conflict") {
      return { conflict: true, sha, files: outcome.files, picked, skipped };
    }
    if (outcome.kind === "picked") {
      picked.push({ sourceSha: sha, newSha: outcome.newSha });
    } else {
      skipped.push({ sha, reason: outcome.reason });
    }
  }
  return { conflict: false, picked, skipped };
};

export interface WorktreeFingerprintOptions extends CommitReadOptions {
  mirrorPath: string;
  /** Must be a worktree of `mirrorPath`; anything else throws `NotMirrorWorktreeError`. */
  worktreePath: string;
}

/** An index entry marked assume-unchanged or skip-worktree: its edits would be hidden from git. */
export class WorktreeHidesChangesError extends Error {
  constructor(readonly path: string) {
    super(`The worktree marks files so git won't see their changes: ${JSON.stringify(path)}`);
    this.name = "WorktreeHidesChangesError";
  }
}

// Plumbing only, with no optional locks: nothing here refreshes or rewrites the index.
const worktreeReadGit =
  (path: string, options: CommitReadOptions = {}): WorktreeGit =>
  (args) =>
    runHookFreeGit([...NO_HOOKS_ARGS, "--no-optional-locks", ...args], {
      cwd: path,
      baseEnvironment: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(path) },
      timeoutMilliseconds: WORKTREE_GIT_TIMEOUT_MILLISECONDS,
      ...platformOf(options),
    });

const optionalRevision = async (git: WorktreeGit, name: string): Promise<string> => {
  try {
    return await git(["rev-parse", "--verify", "--quiet", name]);
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) {
      return "";
    }
    throw error;
  }
};

const nulSeparated = (output: string): string[] =>
  output.split("\0").filter((entry) => entry !== "");

/** Refuses an index entry whose changes git would hide: `ls-files -v` tags them `h`…`s` or `S`. */
const assertNothingHidden = async (git: WorktreeGit): Promise<void> => {
  for (const line of nulSeparated(await git(["ls-files", "-v", "-z"]))) {
    const tag = line.slice(0, 1);
    if (tag === "S" || (tag !== "" && tag === tag.toLowerCase() && tag !== tag.toUpperCase())) {
      throw new WorktreeHidesChangesError(line.slice(2));
    }
  }
};

/** Each untracked path with its type and mode, a symlink with its target; regular files hashed. */
const describeUntracked = async (git: WorktreeGit, path: string): Promise<string> => {
  const files = nulSeparated(await git(["ls-files", "--others", "--exclude-standard", "-z"]));
  const lines: string[] = [];
  const regular: string[] = [];
  for (const file of files.toSorted()) {
    const full = join(path, file);
    // eslint-disable-next-line no-await-in-loop
    const stats = await lstat(full);
    const mode = stats.mode.toString(8);
    if (stats.isSymbolicLink()) {
      // eslint-disable-next-line no-await-in-loop
      lines.push(`${file}\0${mode}\0link\0${await readlink(full)}`);
    } else {
      lines.push(`${file}\0${mode}`);
      if (stats.isFile()) {
        regular.push(file);
      }
    }
  }
  const contents =
    regular.length === 0 ? "" : await git(["hash-object", "--no-filters", "--", ...regular]);
  return `${lines.join("\n")}\n${contents}`;
};

/**
 * A SHA-256 over everything someone could change in a worktree: HEAD, a cherry-pick in progress,
 * the index with its conflict stages, tracked changes against HEAD, and untracked files with their
 * mode, symlink target and contents. Equal before and after: nothing was touched. An entry marked
 * assume-unchanged or skip-worktree throws `WorktreeHidesChangesError`, as its edits can't be
 * seen. Plumbing only, so the read never writes the index; same confinement as `cherryPickCommits`.
 */
export const readWorktreeFingerprint = async (
  options: WorktreeFingerprintOptions,
): Promise<string> => {
  const path = resolve(options.worktreePath);
  const git = worktreeReadGit(path, options);
  await checkWorktreeOfMirror(git, options.mirrorPath, path);
  await assertNothingHidden(git);
  const parts = [
    await git(["rev-parse", "--verify", "HEAD"]),
    await optionalRevision(git, "CHERRY_PICK_HEAD"),
    await git(["ls-files", "--stage", "-z"]),
    await git(["diff-index", "-p", "--binary", "--no-ext-diff", "--no-textconv", "HEAD", "--"]),
    await describeUntracked(git, path),
  ];
  const hash = createHash("sha256");
  for (const part of parts) {
    // Length-prefixed, so text can't move from one part into the next unnoticed.
    hash.update(`${Buffer.byteLength(part)}:${part}\n`);
  }
  return hash.digest("hex");
};

/** Throws `NotMirrorWorktreeError` unless `worktreePath` is a worktree of `mirrorPath`. Read-only. */
export const assertWorktreeOfMirror = async (
  mirrorPath: string,
  worktreePath: string,
  options: CommitReadOptions = {},
): Promise<void> => {
  const path = resolve(worktreePath);
  await checkWorktreeOfMirror(worktreeReadGit(path, options), mirrorPath, path);
};

export interface KeptWorktreeOptions extends CommitReadOptions {
  mirrorPath: string;
  /** Must be a worktree of `mirrorPath`; anything else throws `NotMirrorWorktreeError`. */
  worktreePath: string;
}

/** Where a kept conflict's worktree stands now, for a continue to judge whether it's resolved. */
export interface KeptWorktreeState {
  head: string;
  /** The commit a cherry-pick in progress is picking, or null when none is. */
  pickingSha: string | null;
  /** Files still unmerged in the index. */
  unmergedFiles: string[];
  /** Tracked files changed in the worktree but not staged. */
  unstagedFiles: string[];
  /** The index differs from HEAD. */
  hasStagedChanges: boolean;
}

/**
 * Reads a kept worktree's HEAD, its cherry-pick in progress and what is unmerged, unstaged or
 * staged. Read-only, with no optional locks; same confinement as `cherryPickCommits`.
 */
export const readKeptWorktreeState = async (
  options: KeptWorktreeOptions,
): Promise<KeptWorktreeState> => {
  const path = resolve(options.worktreePath);
  const git = worktreeReadGit(path, options);
  await checkWorktreeOfMirror(git, options.mirrorPath, path);
  const head = await git(["rev-parse", "--verify", "HEAD"]);
  const picking = await optionalRevision(git, "CHERRY_PICK_HEAD");
  // `ls-files -u` lists each unmerged path once per stage, tab before the path.
  const unmerged = nulSeparated(await git(["ls-files", "--unmerged", "-z"])).map((line) =>
    line.slice(line.indexOf("\t") + 1),
  );
  const unstaged = nulSeparated(await git(["diff", "--name-only", "--no-ext-diff", "-z"]));
  const staged = nulSeparated(
    await git(["diff", "--cached", "--name-only", "--no-ext-diff", "-z", "HEAD"]),
  );
  const unmergedFiles = [...new Set(unmerged)].toSorted();
  return {
    head,
    pickingSha: picking === "" ? null : picking,
    unmergedFiles,
    unstagedFiles: unstaged.filter((file) => !unmergedFiles.includes(file)),
    hasStagedChanges: staged.length > 0,
  };
};

/**
 * Whether a multi-commit cherry-pick, revert or rebase left sequencer state in the worktree, which
 * a continue refuses: its next step isn't the one the conflict recorded. Read-only.
 */
export const hasSequencer = async (options: KeptWorktreeOptions): Promise<boolean> => {
  const path = resolve(options.worktreePath);
  const git = worktreeReadGit(path, options);
  await checkWorktreeOfMirror(git, options.mirrorPath, path);
  const sequencer = resolve(path, await git(["rev-parse", "--git-path", "sequencer"]));
  try {
    return (await lstat(sequencer)).isDirectory();
  } catch (error) {
    if (isMissing(error)) {
      return false;
    }
    throw error;
  }
};

/**
 * The tree of the worktree's index, written to the mirror's object store, so a plan can pin the
 * resolution exactly. `write-tree` locks and may rewrite the index it reads, so it reads a private
 * copy: the person's index is never locked or changed, and their own `index.lock` doesn't stop it.
 * Fails while a file is unmerged. Needs the repo's mirror lock.
 */
export const writeIndexTree = async (options: KeptWorktreeOptions): Promise<string> => {
  const path = resolve(options.worktreePath);
  const git = worktreeReadGit(path, options);
  await checkWorktreeOfMirror(git, options.mirrorPath, path);
  const index = resolve(path, await git(["rev-parse", "--git-path", "index"]));
  const scratch = await mkdtemp(join(tmpdir(), "tracker-index-"));
  try {
    const copy = join(scratch, "index");
    await copyFile(index, copy);
    const tree = await runHookFreeGit([...NO_HOOKS_ARGS, "write-tree"], {
      cwd: path,
      baseEnvironment: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(path) },
      indexFile: copy,
      timeoutMilliseconds: WORKTREE_GIT_TIMEOUT_MILLISECONDS,
      ...platformOf(options),
    });
    return validatedSha(tree);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

/** The tree a commit points at. Read-only. */
export const readCommitTree = async (
  mirrorPath: string,
  sha: string,
  options: CommitReadOptions = {},
): Promise<string> =>
  validatedSha(
    await runMirrorGit(
      mirrorPath,
      ["rev-parse", "--verify", `${validatedSha(sha)}^{tree}`],
      options,
    ),
  );

export interface RangeCommit {
  sha: string;
  parents: string[];
  subject: string;
}

/** The commits of `to` not in `from`, oldest first, each with its parents and subject. Read-only. */
export const listCommitsBetween = async (
  mirrorPath: string,
  from: string,
  to: string,
  options: CommitReadOptions = {},
): Promise<RangeCommit[]> => {
  const output = await runMirrorGit(
    mirrorPath,
    [
      "log",
      "--reverse",
      "--format=%H%x00%P%x00%s",
      `${validatedSha(from)}..${validatedSha(to)}`,
      "--",
    ],
    options,
  );
  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [sha = "", parents = "", subject = ""] = line.split("\0");
      return { sha, parents: parents === "" ? [] : parents.split(" "), subject };
    });
};

const TRAILER_LINE = /^[A-Za-z0-9-]+: /u;
const CHERRY_PICKED_LINE = /^\(cherry picked from commit [0-9a-f]+\)$/u;

/**
 * `message` with `(cherry picked from commit <sha>)` added as `cherry-pick -x` adds it: straight
 * under a closing trailer block (e.g. `Signed-off-by:`), else after a blank line. A message's
 * first paragraph is never a trailer block. Pure.
 */
export const withCherryPickTrailer = (message: string, sha: string): string => {
  const body = message.trimEnd();
  const paragraphs = body.split(/\n[ \t]*\n/u);
  const last = paragraphs.at(-1) ?? "";
  const endsInTrailers =
    paragraphs.length > 1 &&
    last.split("\n").every((line) => TRAILER_LINE.test(line) || CHERRY_PICKED_LINE.test(line));
  return `${body}${endsInTrailers ? "\n" : "\n\n"}(cherry picked from commit ${sha})\n`;
};

export interface ResolutionCommitOptions extends CommitReadOptions {
  mirrorPath: string;
  /** The resolved tree the plan pinned. */
  tree: string;
  /** The commit the pick goes on: the worktree's HEAD the plan pinned. */
  parent: string;
  /** The commit whose pick conflicted. */
  pickedSha: string;
  committerName: string;
  committerEmail: string;
}

/**
 * The commit `cherry-pick -x` would have made of `pickedSha` with its conflict resolved as `tree`,
 * on `parent`: the original author and date, and its message with the `(cherry picked from commit
 * …)` trailer. Built with `commit-tree` from SHAs alone, so nothing a worktree holds (its index, a
 * `MERGE_MSG` edit) can change it. Needs the repo's mirror lock.
 */
export const commitResolution = async (options: ResolutionCommitOptions): Promise<string> => {
  const { mirrorPath } = options;
  const picked = validatedSha(options.pickedSha);
  const [author, message] = await Promise.all([
    runMirrorGit(mirrorPath, ["log", "-1", "--format=%an%x00%ae%x00%aI", picked, "--"], options),
    runMirrorGit(mirrorPath, ["log", "-1", "--format=%B", picked, "--"], options),
  ]);
  const [authorName = "", authorEmail = "", authorDate = ""] = author.split("\0");
  const created = await runHookFreeGit(
    [
      `--git-dir=${mirrorPath}`,
      ...NO_HOOKS_ARGS,
      "commit-tree",
      // commit-tree honours a planted commit.gpgSign, which would run gpg.program.
      "--no-gpg-sign",
      validatedSha(options.tree),
      "-p",
      validatedSha(options.parent),
      "-F",
      "-",
    ],
    {
      input: withCherryPickTrailer(message, picked),
      identity: {
        authorName,
        authorEmail,
        authorDate,
        committerName: options.committerName,
        committerEmail: options.committerEmail,
      },
      timeoutMilliseconds: WORKTREE_GIT_TIMEOUT_MILLISECONDS,
      ...platformOf(options),
    },
  );
  return validatedSha(created);
};
