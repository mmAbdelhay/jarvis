import { AsyncLocalStorage } from "node:async_hooks";
import type { Stats } from "node:fs";
import { chmod, lstat, mkdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { LS_REMOTE_SSH_COMMAND } from "../accounts/access-check.js";
import { gitSupportsReftable } from "../git/installation.js";
import { GIT_NULL_DEVICE, GitError, runGit, type RunGitOptions } from "../git/run.js";
import { buildEnvironment } from "../process/run-command.js";

import { classifyFetchError } from "./mirror-errors.js";

/** Branches only, mirrored under the same names; `--prune` drops deleted ones. */
export const MIRROR_FETCH_REFSPEC = "+refs/heads/*:refs/heads/*";

/** The first fetch downloads the whole history. */
export const INITIAL_FETCH_TIMEOUT_MILLISECONDS = 30 * 60 * 1000;

export const FETCH_TIMEOUT_MILLISECONDS = 10 * 60 * 1000;

/** ssh can't prompt or hang on connect; the same command the account check uses. */
export const MIRROR_SSH_COMMAND = LS_REMOTE_SSH_COMMAND;

/**
 * Every hook event in githooks(5) of git 2.56, in its order. git 2.54+ also runs hooks named in
 * config (`hook.<name>.command`), which `core.hooksPath` doesn't reach; `hook.<event>.enabled=false`
 * stops them per event, and an older git ignores the unknown key.
 */
const HOOK_EVENTS = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-receive",
  "update",
  "proc-receive",
  "post-receive",
  "post-update",
  "reference-transaction",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
  "fsmonitor-watchman",
  "post-index-change",
];

/**
 * Turns off, for one git command, the hooks directory and the config hook of every githooks(5)
 * event a git release documents (`HOOK_EVENTS`), and the config that runs or writes on its own:
 * an fsmonitor command, the untracked cache, an attributes file naming drivers or filters,
 * submodule recursion, and signature checks in logs (they run `gpg.program`). A config hook on an
 * event git adds later, or a git whose `.enabled` this doesn't reach, is caught by
 * `runHookFreeGit`'s refusal instead.
 */
export const NO_HOOKS_ARGS: readonly string[] = [
  ...HOOK_EVENTS.flatMap((event) => ["-c", `hook.${event}.enabled=false`]),
  "-c",
  `core.hooksPath=${GIT_NULL_DEVICE}`,
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
  "-c",
  `core.attributesFile=${GIT_NULL_DEVICE}`,
  "-c",
  "submodule.recurse=false",
  "-c",
  "log.showSignature=false",
];

/** Config that would run a command during a checkout or merge, so nothing is checked out or merged. */
export class ConfiguredCommandError extends Error {
  constructor(readonly keys: readonly string[]) {
    super(`The repository config names commands git would run: ${keys.join(", ")}.`);
    this.name = "ConfiguredCommandError";
  }
}

// A config hook could fire on an event NO_HOOKS_ARGS doesn't list. Not `.enabled`: NO_HOOKS_ARGS
// sets those itself, and they only turn hooks off.
const HOOK_KEYS = "hook\\..*\\.(command|event)";

// Merge drivers and filters run from a tree's .gitattributes, which -c can't turn off; a
// `merge-*` alias stands in for a merge strategy.
const CHECKOUT_KEYS = `(merge|filter)\\..*\\.(driver|smudge|clean|process)|alias\\.merge-.*|${HOOK_KEYS}`;

// What a fetch runs or connects through: a local `uploadpack` runs as a command, and
// `insteadOf` or a `vcs` helper redirect it. The mirror itself sets none of these.
const FETCH_KEYS =
  "remote\\..*\\.(uploadpack|vcs|proxy)|url\\..*\\.insteadof|" +
  `core\\.(sshcommand|gitproxy|askpass)|credential\\..*|protocol\\..*|${HOOK_KEYS}`;

// A push also runs a local `receivepack`, follows `pushurl`, and may sign with `gpg.program`.
const PUSH_KEYS =
  `${FETCH_KEYS}|remote\\..*\\.(receivepack|pushurl|push|mirror)|url\\..*\\.pushinsteadof|` +
  "push\\..*|gpg\\..*";

const CONFIGURED_COMMAND_KEYS = `^(${CHECKOUT_KEYS})$`;
const CONFIGURED_FETCH_COMMAND_KEYS = `^(${FETCH_KEYS})$`;
const CONFIGURED_PUSH_COMMAND_KEYS = `^(${CHECKOUT_KEYS}|${PUSH_KEYS})$`;

/**
 * Throws `ConfiguredCommandError` when the config `git` reads names a merge driver, a filter or a
 * `merge-*` alias, or any key `pattern` matches. `git` runs one git command where the checkout or
 * merge will.
 */
export const assertNoConfiguredCommands = async (
  git: (args: readonly string[]) => Promise<string>,
  pattern: string = CONFIGURED_COMMAND_KEYS,
): Promise<void> => {
  let output: string;
  try {
    output = await git(["config", "--name-only", "--get-regexp", pattern]);
  } catch (error) {
    // Exit 1: no key matches.
    if (error instanceof GitError && error.exitCode === 1) {
      return;
    }
    throw error;
  }
  const keys = output.split("\n").filter((line) => line !== "");
  if (keys.length > 0) {
    throw new ConfiguredCommandError(keys);
  }
};

// Per mirror or worktree, for one lock section at most: a hook planted later is seen by the next one.
const hookChecks = new AsyncLocalStorage<Map<string, Promise<void>>>();

/**
 * Runs `work` with `runHookFreeGit`'s config read done once per mirror or worktree, not per call.
 * For one mirror-lock section only.
 */
export const withHookCheckScope = <Result>(work: () => Promise<Result>): Promise<Result> =>
  hookChecks.run(new Map(), work);

const assertNoConfigHooks = (args: readonly string[], options: RunGitOptions): Promise<void> => {
  // The same repo as the call: its `--git-dir=`, or its working directory for a worktree.
  const location = args[0]?.startsWith("--git-dir=") === true ? [args[0]] : [];
  const check = () =>
    assertNoConfiguredCommands(
      // A config read fires no hook, and this one runs with every hook turned off anyway.
      (configArgs) =>
        runGit([...location, ...NO_HOOKS_ARGS, ...configArgs], {
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          ...(options.baseEnvironment === undefined
            ? {}
            : { baseEnvironment: options.baseEnvironment }),
        }),
      `^(${HOOK_KEYS})$`,
    );
  const cache = hookChecks.getStore();
  if (cache === undefined) {
    return check();
  }
  const key = `${location[0] ?? ""}\0${options.cwd ?? ""}`;
  let pending = cache.get(key);
  if (pending === undefined) {
    pending = check();
    cache.set(key, pending);
  }
  return pending;
};

/**
 * `runGit` for every mirror or worktree git call that may write or reach the remote: throws
 * `ConfiguredCommandError` first when the repo's config defines a hook (`hook.<name>.command` or
 * `.event`), so no config hook runs whatever `NO_HOOKS_ARGS` reaches on this git. `args` start with
 * `--git-dir=<mirror>`, or `options.cwd` is the worktree. Pure reads that fire no hook (`log`,
 * `rev-list`, `for-each-ref`) may use `runGit` directly.
 */
export const runHookFreeGit = async (
  args: readonly string[],
  options: RunGitOptions = {},
): Promise<string> => {
  await assertNoConfigHooks(args, options);
  return runGit(args, options);
};

/** `assertNoConfiguredCommands` for a mirror's own config. */
export const assertMirrorRunsNoConfiguredCommands = (mirrorPath: string): Promise<void> =>
  assertNoConfiguredCommands((args) =>
    runGit([`--git-dir=${mirrorPath}`, ...NO_HOOKS_ARGS, ...args]),
  );

/** `assertNoConfiguredCommands` for a push from a mirror: also what a push runs or redirects to. */
export const assertMirrorPushRunsNoConfiguredCommands = (mirrorPath: string): Promise<void> =>
  assertNoConfiguredCommands(
    (args) => runGit([`--git-dir=${mirrorPath}`, ...NO_HOOKS_ARGS, ...args]),
    CONFIGURED_PUSH_COMMAND_KEYS,
  );

/** Throws `ConfiguredCommandError` when the mirror's config names what a fetch runs or redirects to. */
export const assertMirrorFetchRunsNoConfiguredCommands = (mirrorPath: string): Promise<void> =>
  assertNoConfiguredCommands(
    (args) => runGit([`--git-dir=${mirrorPath}`, ...NO_HOOKS_ARGS, ...args]),
    CONFIGURED_FETCH_COMMAND_KEYS,
  );

/** The mirror's `remote.origin.url` isn't exactly the one expected, so nothing is fetched or pushed. */
export class MirrorRemoteMismatchError extends Error {
  constructor(readonly urlCount: number) {
    super(
      urlCount === 1
        ? "The mirror's remote isn't the repo's remote; nothing was fetched or pushed."
        : `The mirror's remote has ${urlCount} URLs instead of one; nothing was fetched or pushed.`,
    );
    this.name = "MirrorRemoteMismatchError";
  }
}

/**
 * Throws `MirrorRemoteMismatchError` unless the mirror has exactly one `remote.origin.url`, equal to
 * `expectedUrl` when given: a push goes to every URL, so a second one would get the push too.
 */
export const assertMirrorRemote = async (
  mirrorPath: string,
  expectedUrl?: string,
): Promise<void> => {
  let urls: string[];
  try {
    const output = await runGit([
      `--git-dir=${mirrorPath}`,
      ...NO_HOOKS_ARGS,
      "config",
      "--get-all",
      "--",
      "remote.origin.url",
    ]);
    urls = output.split("\n").filter((line) => line !== "");
  } catch (error) {
    // Exit 1: the key isn't set.
    if (!(error instanceof GitError && error.exitCode === 1)) {
      throw error;
    }
    urls = [];
  }
  if (urls.length !== 1 || (expectedUrl !== undefined && urls[0] !== expectedUrl)) {
    throw new MirrorRemoteMismatchError(urls.length);
  }
};

/** The checks before any network git from a mirror: one expected remote, and no planted command. */
export const assertMirrorFetchIsSafe = async (
  mirrorPath: string,
  expectedUrl?: string,
): Promise<void> => {
  await assertMirrorRemote(mirrorPath, expectedUrl);
  await assertMirrorFetchRunsNoConfiguredCommands(mirrorPath);
};

const MIRROR_SUFFIX = ".git";

/** Stands in for a date we can't read, as git itself prints for most unreadable commit dates. */
const UNREADABLE_COMMIT_DATE = new Date(0).toISOString();

export interface MirrorBranch {
  name: string;
  sha: string;
  /** Committer date of the branch tip, ISO 8601 in UTC. The epoch when it can't be read. */
  committedAt: string;
  /** Author name of the branch tip; null when it's empty or can't be read. */
  authorName: string | null;
}

export type RefFormat = "reftable" | "files";

/**
 * Reftable keeps branch names that differ only in case apart, so it's used wherever git has it,
 * except on Windows: Git for Windows can't add a worktree to a reftable repo ("reftable:
 * transaction failure: I/O error"), and every write action works in one.
 */
export const mirrorRefFormat = (
  platform: NodeJS.Platform,
  reftableSupported: boolean,
): RefFormat => (reftableSupported && platform !== "win32" ? "reftable" : "files");

export interface CreateMirrorOptions {
  path: string;
  remoteUrl: string;
  committerName: string;
  committerEmail: string;
  /** Defaults to `mirrorRefFormat` for `platform` (reftable where git has it, off Windows). */
  refFormat?: RefFormat | undefined;
  /** The host OS, from the entry point. Left out, reftable is used wherever git supports it. */
  platform?: NodeJS.Platform | undefined;
}

export interface FetchMirrorOptions {
  path: string;
  timeoutMilliseconds: number;
  baseEnvironment?: NodeJS.ProcessEnv | undefined;
  /** The repo's remote; when given, the mirror's own must be exactly it. */
  remoteUrl?: string | undefined;
  /** The host OS, from the entry point: `runGit` stops a timed-out fetch by process group off `win32`. */
  platform?: NodeJS.Platform | undefined;
}

export interface FetchMirrorResult {
  branchCount: number;
}

// `--git-dir=` in one argument so a path starting with `-` can't be read as an option.
const runMirrorGit = (
  path: string,
  args: readonly string[],
  options: { baseEnvironment?: NodeJS.ProcessEnv; timeoutMilliseconds?: number } = {},
) => runGit([`--git-dir=${path}`, ...args], options);

const setConfig = (path: string, key: string, value: string) =>
  runMirrorGit(path, ["config", "--replace-all", "--", key, value]);

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** `<mirrorsRoot>/<repositoryId>.git`. The id must be one plain path segment. */
export const mirrorPath = (mirrorsRoot: string, repositoryId: string): string => {
  if (
    repositoryId === "" ||
    repositoryId.startsWith(".") ||
    /[/\\\0]/u.test(repositoryId) ||
    repositoryId.includes("..")
  ) {
    throw new Error(`Unsafe repository id for a mirror path: ${JSON.stringify(repositoryId)}`);
  }
  return join(mirrorsRoot, `${repositoryId}${MIRROR_SUFFIX}`);
};

/**
 * Creates an empty bare mirror that fetches branches only, never tags. Fails if `path` exists.
 * The mirror's HEAD means nothing: the default branch comes from GitHub, never from here.
 */
export const createMirror = async (options: CreateMirrorOptions): Promise<void> => {
  const { path } = options;
  const mirrorsRoot = dirname(path);
  await mkdir(mirrorsRoot, { recursive: true, mode: 0o700 });
  // mkdir leaves an existing root's mode alone; tighten it, but never touch its parents.
  await chmod(mirrorsRoot, 0o700);
  const refFormat =
    options.refFormat ??
    (options.platform === undefined
      ? (await gitSupportsReftable())
        ? "reftable"
        : "files"
      : mirrorRefFormat(options.platform, await gitSupportsReftable()));
  // Not recursive: fails with EEXIST instead of reusing someone else's directory.
  await mkdir(path, { mode: 0o700 });
  try {
    // files is git's default, and git < 2.45 doesn't know `--ref-format` at all.
    const formatArgs = refFormat === "reftable" ? ["--ref-format=reftable"] : [];
    await runGit([
      ...NO_HOOKS_ARGS,
      "init",
      "--quiet",
      "--bare",
      "--initial-branch=master",
      ...formatArgs,
      "--",
      path,
    ]);
    await setConfig(path, "remote.origin.url", options.remoteUrl);
    await setConfig(path, "remote.origin.fetch", MIRROR_FETCH_REFSPEC);
    await setConfig(path, "remote.origin.tagOpt", "--no-tags");
    // Newer git would otherwise create refs/remotes/origin/HEAD on fetch.
    await setConfig(path, "remote.origin.followRemoteHEAD", "never");
    await setConfig(path, "fetch.pruneTags", "false");
    // No background gc: a detached one could still hold the repo when we delete or refetch.
    await setConfig(path, "maintenance.auto", "false");
    await setConfig(path, "gc.autoDetach", "false");
    await setConfig(path, "user.name", options.committerName);
    await setConfig(path, "user.email", options.committerEmail);
  } catch (error) {
    // We created the directory above, so removing it can't touch anything else.
    await rm(path, { recursive: true, force: true });
    throw error;
  }
};

export const listMirrorBranches = async (path: string): Promise<MirrorBranch[]> => {
  const output = await runMirrorGit(path, [
    "for-each-ref",
    // The author name, which can hold spaces, goes last after a NUL, which no ref name holds.
    "--format=%(objectname) %(committerdate:iso-strict) %(refname)%00%(authorname)",
    "refs/heads",
  ]);
  const prefix = "refs/heads/";
  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const nul = line.indexOf("\0");
      const head = nul === -1 ? line : line.slice(0, nul);
      // Ref names can't contain spaces, so the first two spaces split the fields.
      const firstSpace = head.indexOf(" ");
      const secondSpace = head.indexOf(" ", firstSpace + 1);
      const refName = head.slice(secondSpace + 1);
      if (
        nul === -1 ||
        firstSpace <= 0 ||
        secondSpace <= firstSpace ||
        !refName.startsWith(prefix)
      ) {
        throw new Error(`Unexpected git for-each-ref line: ${line}`);
      }
      // One odd commit pushed to a branch mustn't stop the repo's listing, and so its fetches.
      const date = new Date(head.slice(firstSpace + 1, secondSpace));
      const authorName = line.slice(nul + 1).trim();
      return {
        name: refName.slice(prefix.length),
        sha: head.slice(0, firstSpace),
        committedAt: Number.isNaN(date.getTime()) ? UNREADABLE_COMMIT_DATE : date.toISOString(),
        authorName: authorName === "" ? null : authorName,
      };
    });
};

/**
 * `git fetch --prune --no-tags origin` through an ssh that can't prompt, with no auto gc
 * afterwards and no hook (a worktree's user could plant one in the shared mirror). A failed fetch
 * throws a `MirrorError`; a mirror with a second or unexpected remote URL, or config naming a
 * command the fetch would run, throws before any fetch.
 */
export const fetchMirror = async (options: FetchMirrorOptions): Promise<FetchMirrorResult> => {
  try {
    // Inside the try: a mirror git can't open fails as a `MirrorError`, as the fetch would.
    await assertMirrorFetchIsSafe(options.path, options.remoteUrl);
    await runHookFreeGit(
      [
        `--git-dir=${options.path}`,
        ...NO_HOOKS_ARGS,
        "fetch",
        "--prune",
        "--no-tags",
        "--no-auto-maintenance",
        "origin",
      ],
      {
        baseEnvironment: buildEnvironment(options.baseEnvironment ?? process.env, {
          GIT_SSH_COMMAND: MIRROR_SSH_COMMAND,
        }),
        timeoutMilliseconds: options.timeoutMilliseconds,
        ...(options.platform === undefined ? {} : { platform: options.platform }),
      },
    );
  } catch (error) {
    throw error instanceof GitError ? classifyFetchError(error) : error;
  }
  const branches = await listMirrorBranches(options.path);
  return { branchCount: branches.length };
};

export interface FetchPullRequestHeadOptions extends FetchMirrorOptions {
  number: number;
}

/**
 * Fetches `refs/pull/<n>/head` to the same name, for forks and deleted branches. Outside
 * `refs/heads/*`, so branch listings don't see it and `fetchMirror`'s prune leaves it alone.
 */
export const fetchMirrorPullRequestHead = async (
  options: FetchPullRequestHeadOptions,
): Promise<void> => {
  if (!Number.isSafeInteger(options.number) || options.number <= 0) {
    throw new Error(`Invalid PR number: ${options.number}`);
  }
  const ref = `refs/pull/${options.number}/head`;
  try {
    await assertMirrorFetchIsSafe(options.path, options.remoteUrl);
    await runHookFreeGit(
      [
        `--git-dir=${options.path}`,
        ...NO_HOOKS_ARGS,
        "fetch",
        "--no-tags",
        "--no-auto-maintenance",
        "origin",
        `+${ref}:${ref}`,
      ],
      {
        baseEnvironment: buildEnvironment(options.baseEnvironment ?? process.env, {
          GIT_SSH_COMMAND: MIRROR_SSH_COMMAND,
        }),
        timeoutMilliseconds: options.timeoutMilliseconds,
        ...(options.platform === undefined ? {} : { platform: options.platform }),
      },
    );
  } catch (error) {
    throw error instanceof GitError ? classifyFetchError(error) : error;
  }
};

// Hex only, so a value read from GitHub can't be taken as an option or a revision expression.
const validatedCommitSha = (sha: string): string => {
  if (!/^[0-9a-f]{7,64}$/iu.test(sha)) {
    throw new Error(`Invalid commit SHA: ${JSON.stringify(sha)}`);
  }
  return sha;
};

/** False when the object is missing or isn't a commit. Throws if `path` can't be read as a repo. */
export const hasMirrorCommit = async (path: string, sha: string): Promise<boolean> => {
  try {
    await runMirrorGit(path, [
      "rev-parse",
      "--verify",
      "--quiet",
      `${validatedCommitSha(sha)}^{commit}`,
    ]);
    return true;
  } catch (error) {
    // With --quiet, exit 1 means only "no such object"; a broken repo exits 128.
    if (error instanceof GitError && error.exitCode === 1) {
      return false;
    }
    throw error;
  }
};

/** Undefined when the mirror doesn't have the commit. */
export const getMirrorCommitParentCount = async (
  path: string,
  sha: string,
): Promise<number | undefined> => {
  if (!(await hasMirrorCommit(path, sha))) {
    return undefined;
  }
  const line = await runMirrorGit(path, ["rev-list", "--parents", "--max-count=1", sha]);
  return line.split(" ").length - 1;
};

export const setMirrorRemote = async (path: string, url: string): Promise<void> => {
  await setConfig(path, "remote.origin.url", url);
};

const getConfig = async (path: string, key: string): Promise<string | undefined> => {
  try {
    return await runMirrorGit(path, ["config", "--get", "--", key]);
  } catch (error) {
    // Exit 1 means the key isn't set.
    if (error instanceof GitError && error.exitCode === 1) {
      return undefined;
    }
    throw error;
  }
};

/** The branch's tip in the mirror, or null when the mirror has no such branch. Never fetches. */
export const readMirrorBranchSha = async (path: string, branch: string): Promise<string | null> => {
  try {
    return await runMirrorGit(path, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}^{commit}`,
    ]);
  } catch (error) {
    // With --quiet, exit 1 means only "no such ref"; a broken repo exits 128.
    if (error instanceof GitError && error.exitCode === 1) {
      return null;
    }
    throw error;
  }
};

export interface MirrorCommitAuthor {
  sha: string;
  authorName: string;
  authorEmail: string;
}

/** Commits reachable from `tip` but from none of `exclude` (branch names; missing ones are skipped). */
export const listCommitAuthorsNotIn = async (
  path: string,
  tip: string,
  exclude: readonly string[],
): Promise<MirrorCommitAuthor[]> => {
  const shas = await Promise.all(exclude.map((branch) => readMirrorBranchSha(path, branch)));
  const excluded = shas.filter((sha): sha is string => sha !== null);
  // The unit separator can't appear in a git ident, and idents never hold a newline.
  const output = await runMirrorGit(path, [
    "log",
    "--format=%H%x1f%an%x1f%ae",
    validatedCommitSha(tip),
    ...(excluded.length > 0 ? ["--not", ...excluded] : []),
  ]);
  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [sha = "", authorName = "", authorEmail = ""] = line.split("\x1f");
      return { sha, authorName, authorEmail };
    });
};

/** The mirror's own `remote.origin.url`, or undefined when it has none. */
export const getMirrorRemote = (path: string): Promise<string | undefined> =>
  getConfig(path, "remote.origin.url");

/** Sets the mirror's committer identity, writing only values that differ. True if anything changed. */
export const updateMirrorCommitter = async (
  path: string,
  committerName: string,
  committerEmail: string,
): Promise<boolean> => {
  const [name, email] = await Promise.all([
    getConfig(path, "user.name"),
    getConfig(path, "user.email"),
  ]);
  // Sequential: two concurrent `git config` writes would fight over the config lock.
  if (name !== committerName) {
    await setConfig(path, "user.name", committerName);
  }
  if (email !== committerEmail) {
    await setConfig(path, "user.email", committerEmail);
  }
  return name !== committerName || email !== committerEmail;
};

/**
 * True only when `path` opens as a bare repo with our remote url and refspec. A mirror
 * left half-made by a crash fails this and should be deleted and created again.
 */
export const isMirrorHealthy = async (path: string): Promise<boolean> => {
  try {
    const [bare, url, refspecs] = await Promise.all([
      runMirrorGit(path, ["rev-parse", "--is-bare-repository"]),
      runMirrorGit(path, ["config", "--get", "--", "remote.origin.url"]),
      runMirrorGit(path, ["config", "--get-all", "--", "remote.origin.fetch"]),
    ]);
    return bare === "true" && url !== "" && refspecs === MIRROR_FETCH_REFSPEC;
  } catch {
    return false;
  }
};

/**
 * Removes a mirror. Refuses anything that isn't a real `*.git` directory directly inside
 * `mirrorsRoot` (after resolving symlinks), so a bad path can't delete user data.
 */
export const deleteMirror = async (mirrorsRoot: string, path: string): Promise<void> => {
  // Lexically normalised first: lstat of `link/`, `link/.` or `link/./` follows the link.
  const target = resolve(path);
  let stats: Stats;
  try {
    stats = await lstat(target);
  } catch (error) {
    if (isMissing(error)) {
      return;
    }
    throw error;
  }
  const refuse = (why: string) =>
    new Error(`Refusing to delete ${JSON.stringify(path)} as a mirror: ${why}.`);
  if (stats.isSymbolicLink()) {
    throw refuse("it is a symbolic link");
  }
  if (!stats.isDirectory()) {
    throw refuse("it is not a directory");
  }
  const [realRoot, realPath] = await Promise.all([realpath(mirrorsRoot), realpath(target)]);
  if (dirname(realPath) !== realRoot) {
    throw refuse("it is not directly inside the mirrors directory");
  }
  const name = basename(realPath);
  if (!name.endsWith(MIRROR_SUFFIX) || name === MIRROR_SUFFIX || name.startsWith(".")) {
    throw refuse("it is not a mirror directory");
  }
  await rm(realPath, { recursive: true, force: true });
};
