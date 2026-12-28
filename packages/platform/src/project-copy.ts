// The git behind copying a project between two machines (copy:*). Every command
// runs on a repository that came from somewhere else, or that agents write to,
// so nothing in its own config may name a program for git to run.
import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { devNull } from "node:os";
import { basename, resolve } from "node:path";
import { isWithin } from "./session-import.js";

export type CopyGitRef = { name: string; sha: string };

/** The only variables a caller may add: another index, and who and when a saved copy is by. */
export type GitExtra = Partial<
  Record<"GIT_INDEX_FILE" | `GIT_${"AUTHOR" | "COMMITTER"}_${"NAME" | "EMAIL" | "DATE"}`, string>
>;

export type SafeGit = {
  /** The repository's top directory, which every command runs in. */
  root: string;
  /** Resolves with git's exit code; rejects only when git cannot run. */
  run(args: string[], extra?: GitExtra): Promise<{ code: number; stdout: string; stderr: string }>;
  /** `run`, rejecting on a non-zero exit. */
  out(args: string[], extra?: GitExtra): Promise<string>;
};

const TIMEOUT_MS = 600_000;
const MAX_OUTPUT = 32 * 1024 * 1024;

/** Set in the environment rather than with -c: a filter or driver name may
 *  contain "=", which -c would split at. */
const FIXED: readonly [string, string][] = [
  ["core.fsmonitor", "false"],
  ["core.hooksPath", devNull],
  ["core.sshCommand", "ssh"],
  ["core.askPass", ""],
  ["core.editor", "true"],
  ["sequence.editor", "true"],
  ["core.pager", "cat"],
  ["core.alternateRefsCommand", "true"],
  ["diff.external", ""],
  ["diff.ignoreSubmodules", "all"],
  ["commit.gpgSign", "false"],
  ["tag.gpgSign", "false"],
  ["merge.verifySignatures", "false"],
  ["merge.autoStash", "false"],
  ["log.showSignature", "false"],
  ["gc.auto", "0"],
  ["gc.recentObjectsHook", ""],
  ["maintenance.auto", "false"],
  ["credential.helper", ""],
  ["protocol.ext.allow", "never"],
  ["fetch.recurseSubmodules", "false"],
  ["submodule.recurse", "false"],
];

const DROPPED_ENV =
  /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|NAMESPACE|EXTERNAL_DIFF|SSH|SSH_COMMAND|ASKPASS|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+)$/;

function environment(
  base: NodeJS.ProcessEnv,
  config: readonly [string, string][],
  workTree: string | undefined,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (!DROPPED_ENV.test(key)) env[key] = value;
  }
  Object.assign(env, {
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: "file",
    LC_ALL: "C",
    GIT_CONFIG_COUNT: String(config.length),
    ...(workTree === undefined ? {} : { GIT_WORK_TREE: workTree }),
  });
  config.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
}

function spawnGit(cwd: string, args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((done, reject) => {
    const child = spawn("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    let size = 0;
    let stderr = "";
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) child.kill();
      else stdout.push(chunk);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4_000);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? 1, stdout: Buffer.concat(stdout).toString("utf8"), stderr });
    });
  });
}

/** Keys in the repository's own config that name a program, with what replaces
 *  each. Their names are the repository's choice, so they are read, not listed. */
function neutralised(configList: string): [string, string][] {
  const fields = configList.split("\0");
  const overrides = new Map<string, string>();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const scope = fields[index];
    if (scope !== "local" && scope !== "worktree") continue;
    const key = (fields[index + 1] as string).split("\n")[0] as string;
    const match = /^(filter|merge)\.([\s\S]+)\.(clean|smudge|process|driver)$/.exec(key);
    if (match === null) continue;
    const [, section, name, kind] = match;
    if (section === "filter") {
      overrides.set(key, "");
      overrides.set(`filter.${name}.required`, "false");
    } else if (kind === "driver") {
      // An empty driver fails every merge: git's own three-way merge instead.
      overrides.set(key, "git merge-file -- %A %O %B");
    }
  }
  return [...overrides];
}

/** The repository that holds `path`; undefined when there is none, or when its
 *  config points the work tree somewhere that does not hold `path`. */
export async function openSafeGit(
  path: string,
  base: NodeJS.ProcessEnv,
): Promise<SafeGit | undefined> {
  const probe = environment(base, FIXED, undefined);
  let top: string;
  try {
    const found = await spawnGit(path, ["rev-parse", "--show-toplevel"], probe);
    if (found.code !== 0) return undefined;
    top = resolve(found.stdout.replace(/\r?\n$/, ""));
    // Resolved on both sides: /var and /private/var are one directory.
    if (!isWithin(await realpath(path), await realpath(top))) return undefined;
  } catch {
    return undefined;
  }
  const listed = await spawnGit(
    top,
    ["config", "--show-scope", "--includes", "-z", "--list"],
    probe,
  );
  const env = environment(base, [...FIXED, ...neutralised(listed.stdout)], top);
  const run = (args: string[], extra: GitExtra = {}) => spawnGit(top, args, { ...env, ...extra });
  return {
    root: top,
    run,
    async out(args, extra) {
      const result = await run(args, extra);
      if (result.code !== 0) {
        throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || result.code}`);
      }
      return result.stdout;
    },
  };
}

export function isSha(value: unknown): value is string {
  return typeof value === "string" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
}

/** git's own ref rules, plus nothing that could be read as an option. */
export async function isRefName(git: SafeGit, name: unknown): Promise<boolean> {
  if (typeof name !== "string" || name === "" || name.length > 200) return false;
  if (name.startsWith("-") || name.startsWith("+") || name.includes("@{") || name === "HEAD") {
    return false;
  }
  return (await git.run(["check-ref-format", `refs/heads/${name}`])).code === 0;
}

async function refsUnder(git: SafeGit, prefix: string): Promise<CopyGitRef[]> {
  const text = await git.out(["for-each-ref", "--format=%(objectname) %(refname)", prefix]);
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const space = line.indexOf(" ");
      return { sha: line.slice(0, space), name: line.slice(space + 1 + prefix.length) };
    });
}

export const localBranches = (git: SafeGit) => refsUnder(git, "refs/heads/");
export const localTags = (git: SafeGit) => refsUnder(git, "refs/tags/");
/** Named `<from>/<branch>`. */
export const arrivedRefs = (git: SafeGit) => refsUnder(git, "refs/jarvis/");

export async function currentBranch(git: SafeGit): Promise<string | null> {
  const head = await git.run(["symbolic-ref", "-q", "--short", "HEAD"]);
  return head.code === 0 ? head.stdout.trim() : null;
}

export async function headSha(git: SafeGit): Promise<string | undefined> {
  const head = await git.run(["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
  return head.code === 0 ? head.stdout.trim() : undefined;
}

export async function workingChanges(
  git: SafeGit,
): Promise<{ uncommitted: number; untracked: number }> {
  const text = await git.out(["status", "--porcelain", "-z", "--untracked-files=all"]);
  const fields = text.split("\0");
  let uncommitted = 0;
  let untracked = 0;
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index] as string;
    if (field === "") continue;
    if (field.startsWith("??")) untracked += 1;
    else uncommitted += 1;
    // A rename or copy is followed by the path it came from.
    if (field.startsWith("R") || field.startsWith("C")) index += 1;
  }
  return { uncommitted, untracked };
}

/** Settings that stay on the machine they are on, by file name. */
export const isSettingsFile = (path: string): boolean => SETTINGS_FILE.test(basename(path));

const SETTINGS_FILE =
  /^(\.env(\..+)?|.+\.env|\.npmrc|local\.properties|.+\.local(\.(json|ya?ml|toml|php|js|cjs|mjs|ts))?|config\.local\..+|secrets?\.(json|ya?ml|toml|env))$/;

/** Names of ignored settings files. Their contents are never read. */
export async function ignoredSettingsFiles(git: SafeGit): Promise<string[]> {
  const text = await git.out([
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
  ]);
  return text
    .split("\0")
    .filter((path) => path !== "" && !path.endsWith("/") && SETTINGS_FILE.test(basename(path)))
    .slice(0, 50);
}

/** An address the other side can use, without credentials. Local paths and
 *  helper protocols ("ext::") are not addresses worth copying. */
export function shareableOrigin(url: string): string | null {
  const value = url.trim();
  if (value === "" || value.length > 2_000 || value.startsWith("-") || /[\s\p{Cc}]/u.test(value)) {
    return null;
  }
  const web = /^(https?:\/\/)(?:[^/@]*@)?(.+)$/i.exec(value);
  if (web !== null) return `${web[1]}${web[2]}`;
  if (/^(ssh|git):\/\//i.test(value)) return value.replace(/^(\w+:\/\/[^/:@]+):[^/@]*@/, "$1@");
  return /^[\w.-]+@[\w.-]+:(?!:)./.test(value) ? value : null;
}

/** GitHub ssh addresses, host aliases included, become https: the phone signs
 *  in with `gh`, not with the laptop's keys. */
export function phoneOrigin(url: string): string {
  const match = /^(?:ssh:\/\/(?:[\w.-]+@)?([\w.-]+)(?::\d+)?\/|[\w.-]+@([\w.-]+):\/?)(.+)$/.exec(
    url,
  );
  const host = match?.[1] ?? match?.[2];
  if (match === null || host === undefined) return url;
  // "github.com-work" is an ssh config alias; "github.com.example.org" is another host.
  if (!/^(ssh\.)?github\.com(-[\w-]+)?$/i.test(host)) return url;
  return `https://github.com/${match[3]}`;
}

export async function originUrl(git: SafeGit): Promise<string | null> {
  const result = await git.run(["config", "--get", "remote.origin.url"]);
  return result.code === 0 ? shareableOrigin(result.stdout) : null;
}

async function hasCommit(git: SafeGit, sha: string): Promise<boolean> {
  return (await git.run(["cat-file", "-e", `${sha}^{commit}`])).code === 0;
}

/**
 * Bundles `branches` and every tag into `file`, leaving out what `have` says the
 * other side holds. False when that leaves nothing to carry: git refuses to
 * write an empty bundle, and the receiver only needs the names.
 */
export async function createBundle(
  git: SafeGit,
  file: string,
  branches: readonly CopyGitRef[],
  tags: readonly CopyGitRef[],
  have: readonly string[],
  /** Full ref names carried as well: a saved copy of unfinished changes. */
  extra: readonly string[] = [],
): Promise<boolean> {
  const known: string[] = [];
  for (const sha of have) {
    if (await hasCommit(git, sha)) known.push(`^${sha}`);
  }
  const refs = [
    ...branches.map((branch) => `refs/heads/${branch.name}`),
    ...tags.map((tag) => `refs/tags/${tag.name}`),
    ...extra,
  ];
  const count = await git.out(["rev-list", "--count", ...refs, ...known, "--"]);
  if (count.trim() === "0") return false;
  // One thread: with more, the same commits pack differently each time, and an
  // interrupted copy is only carried on when the file is the same.
  await git.out(["-c", "pack.threads=1", "bundle", "create", "--quiet", file, ...refs, ...known]);
  return true;
}

/** Adds a verified bundle's objects. No ref moves and no hook runs. */
export async function unbundle(git: SafeGit, file: string): Promise<boolean> {
  if ((await git.run(["bundle", "verify", "--quiet", file])).code !== 0) return false;
  return (await git.run(["bundle", "unbundle", file])).code === 0;
}

/** Whether `sha` is here with everything behind it. */
export async function isComplete(git: SafeGit, sha: string): Promise<boolean> {
  if (!(await hasCommit(git, sha))) return false;
  return (await git.run(["rev-list", "--quiet", "--objects", sha, "--not", "--all"])).code === 0;
}

export async function hasObject(git: SafeGit, sha: string): Promise<boolean> {
  return (await git.run(["cat-file", "-e", sha])).code === 0;
}

export async function isAncestor(git: SafeGit, older: string, newer: string): Promise<boolean> {
  return (await git.run(["merge-base", "--is-ancestor", older, newer])).code === 0;
}

/** Files a merge of `theirs` into `ours` would conflict in; null when none.
 *  Computed by merge-tree, so no working tree or index is touched. */
export async function mergeConflicts(
  git: SafeGit,
  ours: string,
  theirs: string,
): Promise<string[] | null> {
  const merged = await git.run([
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    "-z",
    ours,
    theirs,
  ]);
  if (merged.code === 0) return null;
  // 1 is a conflict; anything else (unrelated histories) cannot merge at all.
  return merged.code === 1
    ? merged.stdout
        .split("\0")
        .slice(1)
        .filter((path) => path !== "")
    : [];
}

/** How every diff here is asked for: no external program may render it. */
export const SAFE_DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames"] as const;

/** An empty repository with no template, so no hook from one is there. */
export async function initRepo(dir: string, base: NodeJS.ProcessEnv): Promise<boolean> {
  const result = await spawnGit(
    dir,
    ["init", "--quiet", "--template="],
    environment(base, FIXED, undefined),
  );
  return result.code === 0;
}

/** Branches some worktree has checked out (or is rebasing): never moved. */
export async function worktrees(git: SafeGit): Promise<{ path: string; branch: string | null }[]> {
  const text = await git.out(["worktree", "list", "--porcelain", "-z"]);
  const found: { path: string; branch: string | null }[] = [];
  for (const field of text.split("\0")) {
    if (field.startsWith("worktree ")) {
      // git writes "/" on Windows too: resolved, so that it compares with `root`.
      found.push({ path: resolve(field.slice(9)), branch: null });
    }
    const last = found.at(-1);
    if (last !== undefined && field.startsWith("branch refs/heads/")) last.branch = field.slice(18);
  }
  return found;
}
