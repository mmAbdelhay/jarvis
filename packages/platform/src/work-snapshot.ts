// Unfinished changes as a saved copy: the git behind "Move work". A saved copy is two commits no
// branch points at, the staged files and then the whole working tree, so it travels in a bundle
// and never shows in a branch's history. Only files git reports as changed are read, and settings
// files (.env and the like) are left out by name before anything reads them.
import { copyFile, lstat, mkdir, mkdtemp, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  currentBranch,
  headSha,
  isAncestor,
  isSettingsFile,
  type SafeGit,
  worktrees,
} from "./project-copy.js";

export type SavedWork = {
  branch: string;
  head: string;
  /** The saved copy; null when nothing is unfinished. */
  work: string | null;
  /** What it holds. */
  files: string[];
  /** Changed files that stay on this machine: settings, repositories inside this one, and what an
   *  ignore file that was set aside hid. */
  left: string[];
};

export type SaveRefusal = "detached" | "nothing" | "mid-merge";

const AUTHOR = { NAME: "Jarvis", EMAIL: "jarvis@localhost" };
const LITERAL = "--literal-pathspecs";

type Change = { path: string; index: string; tree: string };

async function changes(git: SafeGit): Promise<Change[]> {
  const text = await git.out([
    "status",
    "--porcelain",
    "--no-renames",
    "-z",
    "--untracked-files=all",
  ]);
  return text
    .split("\0")
    .filter((field) => field !== "")
    .map((field) => ({
      index: field.charAt(0),
      tree: field.charAt(1),
      path: field.slice(3),
    }));
}

const isThere = (path: string) =>
  lstat(path).then(
    (info) => info,
    () => undefined,
  );

const MIDDLE = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "rebase-merge",
  "rebase-apply",
  "BISECT_LOG",
];

/** Whether a merge, rebase or the like is waiting to be finished. */
async function inTheMiddle(git: SafeGit): Promise<boolean> {
  for (const name of MIDDLE) {
    const path = (await git.out(["rev-parse", "--git-path", name])).replace(/\r?\n$/, "");
    if ((await isThere(resolve(git.root, path))) !== undefined) return true;
  }
  return false;
}

/** Runs `work` with a list of paths in a file, as git reads them: names may be anything. */
async function withPaths<T>(
  paths: readonly string[],
  work: (args: string[]) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-paths-"));
  try {
    const file = join(dir, "paths");
    await writeFile(file, paths.join("\0"), { mode: 0o600 });
    return await work([`--pathspec-from-file=${file}`, "--pathspec-file-nul"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Saves the unfinished changes without touching the working tree, the index or any branch. The
 * same changes give the same commits, so asking again after a lost connection carries on.
 * `aside`: saved copies taken out of this working tree. What their ignore files hid is no work of
 * anybody's, and stays.
 */
export async function saveWork(
  git: SafeGit,
  aside: readonly string[] = [],
): Promise<SavedWork | SaveRefusal> {
  const branch = await currentBranch(git);
  if (branch === null) return "detached";
  const head = await headSha(git);
  if (head === undefined) return "nothing";
  if (await inTheMiddle(git)) return "mid-merge";
  const changed = await changes(git);
  if (changed.some(({ index, tree }) => index === "U" || tree === "U")) return "mid-merge";

  const added = changed.filter(({ index }) => index === "?").map(({ path }) => path);
  const hidden = await hiddenBy(git, aside, added);
  const stays = ({ path }: Change) =>
    path.endsWith("/") || isSettingsFile(path) || hidden.has(path);
  const left = changed.filter(stays).map(({ path }) => path);
  const moving = changed.filter((change) => !stays(change));
  const files = moving.map(({ path }) => path);
  if (files.length === 0) return { branch, head, work: null, files, left };

  const dir = await mkdtemp(join(tmpdir(), "jarvis-work-"));
  try {
    const index = join(dir, "index");
    const real = (await git.out(["rev-parse", "--git-path", "index"])).replace(/\r?\n$/, "");
    await copyFile(resolve(git.root, real), index);
    const at = (await git.out(["log", "-1", "--format=%ct", head, "--"])).trim();
    const own = { GIT_INDEX_FILE: index };
    const by = {
      GIT_AUTHOR_NAME: AUTHOR.NAME,
      GIT_AUTHOR_EMAIL: AUTHOR.EMAIL,
      GIT_AUTHOR_DATE: `${at} +0000`,
      GIT_COMMITTER_NAME: AUTHOR.NAME,
      GIT_COMMITTER_EMAIL: AUTHOR.EMAIL,
      GIT_COMMITTER_DATE: `${at} +0000`,
    };
    const stagedSettings = changed.filter(
      (change) => stays(change) && change.index !== " " && change.index !== "?",
    );
    if (stagedSettings.length > 0) {
      await withPaths(
        stagedSettings.map(({ path }) => path),
        (paths) => git.out([LITERAL, "reset", "--quiet", ...paths, head], own),
      );
    }
    const commit = async (message: string, parents: string[]) => {
      const tree = (await git.out(["write-tree"], own)).trim();
      const args = parents.flatMap((parent) => ["-p", parent]);
      return (await git.out(["commit-tree", tree, ...args, "-m", message], by)).trim();
    };
    const staged = await commit("Staged files", [head]);
    // Deleted here and never in the index: nothing for `add` to find.
    const inTree = moving.filter(({ tree }) => tree !== " ").map(({ path }) => path);
    if (inTree.length > 0) {
      await withPaths(inTree, (paths) =>
        git.out([LITERAL, "add", "--all", "--force", ...paths], own),
      );
    }
    const work = await commit("Unfinished changes", [head, staged]);
    return { branch, head, work, files, left };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function differing(git: SafeGit, from: string, to: string) {
  const fields = (
    await git.out([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--name-status",
      "-z",
      from,
      to,
      "--",
    ])
  ).split("\0");
  const found: { status: string; path: string }[] = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    found.push({ status: fields[at] as string, path: fields[at + 1] as string });
  }
  return found;
}

/**
 * Takes the unfinished changes out of the working tree, once a saved copy of exactly them exists.
 * False, with nothing touched, when the tree is no longer what `work` holds. What stays by name
 * (settings files) is not touched either.
 */
export async function clearWork(
  git: SafeGit,
  work: string,
  aside: readonly string[] = [],
): Promise<boolean> {
  const now = await saveWork(git, aside);
  if (typeof now === "string" || now.work !== work) return false;
  const tracked = new Set(
    (await git.out(["ls-files", "-z"])).split("\0").filter((path) => path !== ""),
  );
  const known = now.files.filter((path) => tracked.has(path));
  const inHead = new Set(
    (await git.out(["ls-tree", "-r", "-z", "--name-only", now.head])).split("\0"),
  );
  const restored = now.files.filter((path) => tracked.has(path) || inHead.has(path));
  if (restored.length > 0) {
    await withPaths(restored, (paths) =>
      git.out([LITERAL, "restore", `--source=${now.head}`, "--staged", "--worktree", ...paths]),
    );
  }
  for (const path of now.files) {
    if (known.includes(path) || inHead.has(path)) continue;
    const file = join(git.root, path);
    await unlink(file).catch(() => undefined);
    // Folders that only held it, up to the project's own.
    for (let dir = dirname(file); dir !== git.root; dir = dirname(dir)) {
      const gone = await rmdir(dir).then(
        () => true,
        () => false,
      );
      if (!gone) break;
    }
  }
  return true;
}

/** Fits any system's limit on a command's length. */
const PATHS_AT_ONCE = 200;

/**
 * Which of `paths` the ignore files inside `works` hide. A saved copy can hold a new .gitignore:
 * once that is out of the working tree, what it hid shows up as if somebody had just added it.
 */
async function hiddenBy(
  git: SafeGit,
  works: readonly string[],
  paths: readonly string[],
): Promise<Set<string>> {
  const hidden = new Set<string>();
  // git would answer these in quotes; they go on counting as changes.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: that is what git quotes.
  const plain = paths.filter((path) => !/[\x00-\x1f\x7f"\\]/.test(path));
  if (plain.length === 0) return hidden;
  const store = resolve(
    git.root,
    (await git.out(["rev-parse", "--git-common-dir"])).replace(/\r?\n$/, ""),
  );
  for (const work of new Set(works)) {
    const listed = await git.run(["ls-tree", "-r", "-z", "--name-only", work]);
    if (listed.code !== 0) continue;
    const ignores = listed.stdout
      .split("\0")
      .filter((path) => path === ".gitignore" || path.endsWith("/.gitignore"));
    if (ignores.length === 0) continue;
    const dir = await mkdtemp(join(tmpdir(), "jarvis-ignores-"));
    try {
      for (const path of ignores) {
        const text = await git.out(["cat-file", "blob", `${work}:${path}`]);
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), text);
      }
      const there = ["-C", dir, `--git-dir=${store}`, `--work-tree=${dir}`];
      for (let at = 0; at < plain.length; at += PATHS_AT_ONCE) {
        const some = plain.slice(at, at + PATHS_AT_ONCE);
        const quiet = ["-c", "core.quotePath=false"];
        // 1: none of them is ignored.
        const found = await git.run([
          ...quiet,
          ...there,
          "check-ignore",
          "--no-index",
          "--",
          ...some,
        ]);
        for (const path of found.stdout.split(/\r?\n/)) if (path !== "") hidden.add(path);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  return hidden;
}

export type LandPlan =
  /** `kept`: this side already has all of `head`, and maybe more. */
  | { kind: "create" | "forward" | "kept" }
  /** `dirty`: unfinished changes here. `newer`: commits here the other side did not have.
   *  `in-use`: another worktree has the branch. */
  | { kind: "both"; why: "dirty" | "newer" | "in-use" | "mid-merge" };

/** What landing `head` and `work` on `branch` would mean here. Changes nothing. `aside`: saved
 *  copies taken out of this working tree, whose ignore files went with them. */
export async function planLanding(
  git: SafeGit,
  branch: string,
  head: string,
  work: string | null,
  aside: readonly string[] = [],
): Promise<LandPlan> {
  if (await inTheMiddle(git)) return { kind: "both", why: "mid-merge" };
  const changed = (await changes(git)).filter(
    ({ path }) => !path.endsWith("/") && !isSettingsFile(path),
  );
  if (changed.length > 0) {
    const added = changed.filter(({ index }) => index === "?").map(({ path }) => path);
    const hidden = await hiddenBy(git, [...(work === null ? [] : [work]), ...aside], added);
    if (added.length < changed.length || added.some((path) => !hidden.has(path))) {
      return { kind: "both", why: "dirty" };
    }
  }
  const found = await git.run(["rev-parse", "-q", "--verify", `refs/heads/${branch}`]);
  if (found.code !== 0) return { kind: "create" };
  const here = found.stdout.trim();
  const mine = await currentBranch(git);
  if (mine !== branch && (await worktrees(git)).some((tree) => tree.branch === branch)) {
    return { kind: "both", why: "in-use" };
  }
  if (here === head) return { kind: "kept" };
  if (await isAncestor(git, here, head)) return { kind: "forward" };
  if (work === null && (await isAncestor(git, head, here))) return { kind: "kept" };
  return { kind: "both", why: "newer" };
}

/** Files on disk git does not know that `to` would write over. */
async function inTheWay(git: SafeGit, to: string): Promise<string[]> {
  const from = (await headSha(git)) as string;
  const found: string[] = [];
  const ours = new Set((await git.out(["ls-files", "-z"])).split("\0"));
  const seen = new Map<string, boolean>();
  for (const { status, path } of await differing(git, from, to)) {
    if (status !== "A") continue;
    // A file or a link where a folder has to be is in the way as well.
    const parts = path.split("/");
    for (let count = 1; count <= parts.length; count += 1) {
      const part = parts.slice(0, count).join("/");
      let blocked = seen.get(part);
      if (blocked === undefined) {
        const info = await isThere(join(git.root, part));
        const folder = count < parts.length && info?.isDirectory() === true;
        blocked = info !== undefined && !folder && !ours.has(part);
        seen.set(part, blocked);
      }
      if (blocked) {
        if (!found.includes(part)) found.push(part);
        break;
      }
    }
  }
  return found;
}

/**
 * Checks out `branch` at `head` and puts the saved copy back on top: the same files changed, the
 * same ones staged. Only after planLanding() said it may. Answers the files in the way, with
 * nothing changed, when there are any.
 */
export async function landWork(
  git: SafeGit,
  branch: string,
  head: string,
  work: string | null,
): Promise<{ blocked: string[] }> {
  const ref = `refs/heads/${branch}`;
  const found = await git.run(["rev-parse", "-q", "--verify", ref]);
  const here = found.code === 0 ? found.stdout.trim() : undefined;
  const target = here !== undefined && (await isAncestor(git, head, here)) ? here : head;
  const blocked = [
    ...new Set([
      ...(await inTheWay(git, target)),
      ...(work === null ? [] : await inTheWay(git, work)),
    ]),
  ];
  if (blocked.length > 0) return { blocked };
  if ((await currentBranch(git)) === branch) {
    if (target !== here) {
      await git.out([
        "merge",
        "--ff-only",
        "--quiet",
        "--no-verify",
        "--no-overwrite-ignore",
        target,
      ]);
    }
  } else {
    if (here === undefined) await git.out(["branch", "--no-track", "--", branch, target]);
    else if (here !== target) await git.out(["branch", "-f", "--no-track", "--", branch, target]);
    await git.out(["checkout", "--quiet", "--no-overwrite-ignore", "--no-guess", branch, "--"]);
  }
  if (work !== null) {
    await git.out(["read-tree", "-m", "-u", "HEAD", work]);
    await git.out(["read-tree", `${work}^2`]);
    await git.run(["update-index", "-q", "--refresh"]);
  }
  return { blocked: [] };
}

/** Whether `work` has the shape saveWork() gives it, on top of `head`. */
export async function isSavedWork(git: SafeGit, work: string, head: string): Promise<boolean> {
  const parents = await git.run(["rev-parse", "-q", "--verify", `${work}^1`]);
  const staged = await git.run(["rev-parse", "-q", "--verify", `${work}^2^1`]);
  return (
    parents.code === 0 &&
    staged.code === 0 &&
    parents.stdout.trim() === head &&
    staged.stdout.trim() === head
  );
}

/** The files a saved copy holds. */
export async function workFiles(git: SafeGit, work: string): Promise<string[]> {
  const paths = new Set<string>();
  for (const to of [work, `${work}^2`]) {
    for (const { path } of await differing(git, `${work}^1`, to)) paths.add(path);
  }
  return [...paths].sort();
}
