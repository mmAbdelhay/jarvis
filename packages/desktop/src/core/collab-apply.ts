// B3 Task 3 (R-B3-3): applying a contact's diff to the owner's working tree.
//
// The diff is validated again here (the card may carry an owner-edited copy),
// the project must be a repository root (git apply silently skips paths
// outside the directory it runs in), and every touched path and each of its
// parents inside the repo is lstat'ed so nothing is written through a symlink.
// The paths checked are the validator's AND the ones git itself reports it
// will touch (`git apply --numstat`), so a patch git reads differently from
// the validator cannot slip a path past it (fix round C1); a path tracked as
// a symlink (mode 120000) is refused even when the working tree differs.
// Then `git apply --check`, then `git apply`, no commit.
//
// `git apply` after a clean `--check` is NOT strictly all-or-nothing: a patch
// that creates both `n` and `n/z` passes the check, then fails half-written
// (`n` is a file, so `n/z` cannot be). So every touched file is copied aside
// first, and a failed apply puts each one back and removes the files and
// directories the patch created (fix round 2). A copy, not `git checkout`,
// so the owner's own uncommitted edits to those files survive the rollback.
// A backed-up file the patch turned into a directory (delete `d`, create
// `d/x`) is removed recursively before it is restored; when a restore still
// fails, the backups are kept and their directory is named in the detail (M1).
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type DiffRefusal, validateDiff } from "@jarvis/core";
import { gitApplyPaths, gitApplyPatch, gitSymlinkPaths, gitTopLevel } from "@jarvis/platform";

export type ApplyRefusal = DiffRefusal | "symlink" | "not-a-repo" | "does-not-apply";
export type ApplyResult =
  | { ok: true; paths: string[] }
  | { ok: false; reason: ApplyRefusal; detail?: string };

async function realOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

/** True when `rel`, or any directory on the way to it under `root`, is a symlink. */
async function throughSymlink(root: string, rel: string): Promise<boolean> {
  let current = root;
  for (const segment of rel.split("/")) {
    current = join(current, segment);
    try {
      if ((await lstat(current)).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

type Saved = { rel: string; backup?: string; mode?: number; newDirs: string[] };

/** Copies each touched file aside (into `dir`) and notes what does not exist yet. */
async function snapshot(root: string, dir: string, paths: string[]): Promise<Saved[]> {
  const saved: Saved[] = [];
  for (const [i, rel] of paths.entries()) {
    const target = join(root, rel);
    const info = await lstat(target).catch(() => undefined);
    if (info?.isFile()) {
      const backup = join(dir, `before-${i}`);
      await copyFile(target, backup);
      saved.push({ rel, backup, mode: info.mode & 0o777, newDirs: [] });
      continue;
    }
    // Missing: the directories on the way to it that are missing too.
    const newDirs: string[] = [];
    const segments = rel.split("/").slice(0, -1);
    for (let j = 1; j <= segments.length; j++) {
      const sub = join(root, ...segments.slice(0, j));
      if ((await lstat(sub).catch(() => undefined)) === undefined) newDirs.push(sub);
    }
    saved.push({ rel, newDirs });
  }
  return saved;
}

/** Undoes a half-applied patch: created files and directories go, saved files come back. */
async function rollback(root: string, saved: Saved[]): Promise<boolean> {
  let clean = true;
  for (const s of saved) {
    if (s.backup !== undefined) continue;
    const target = join(root, s.rel);
    const info = await lstat(target).catch(() => undefined);
    if (info?.isFile() || info?.isSymbolicLink()) await rm(target, { force: true }).catch(() => {});
  }
  const dirs = saved.flatMap((s) => s.newDirs).sort((a, b) => b.length - a.length);
  for (const d of new Set(dirs)) await rmdir(d).catch(() => {});
  for (const s of saved) {
    if (s.backup === undefined) continue;
    const target = join(root, s.rel);
    try {
      await mkdir(dirname(target), { recursive: true });
      // A file the patch replaced with a directory: everything in it is the patch's.
      const now = await lstat(target).catch(() => undefined);
      await rm(target, { force: true, recursive: now?.isDirectory() === true });
      await copyFile(s.backup, target);
      if (s.mode !== undefined) await chmod(target, s.mode);
    } catch {
      clean = false;
    }
  }
  return clean;
}

export async function applyContactDiff(projectPath: string, diff: string): Promise<ApplyResult> {
  const check = validateDiff(diff);
  if (!check.ok) return { ok: false, reason: check.reason };
  const root = await realOrUndefined(projectPath);
  const top = await gitTopLevel(projectPath);
  const realTop = top === undefined ? undefined : await realOrUndefined(top);
  if (root === undefined || realTop === undefined || root !== realTop) {
    return { ok: false, reason: "not-a-repo" };
  }
  const dir = await mkdtemp(join(tmpdir(), "jarvis-patch-"));
  let keepBackups = false;
  try {
    const file = join(dir, "contact.patch");
    await writeFile(file, diff, { mode: 0o600 });
    const gitPaths = await gitApplyPaths(root, file);
    if (gitPaths === undefined) return { ok: false, reason: "does-not-apply" };
    const links = await gitSymlinkPaths(root);
    if (links === undefined) return { ok: false, reason: "not-a-repo" };
    // git must read the same files the validator did; anything else is a
    // patch crafted to be read two ways.
    if (gitPaths.some((p) => !check.paths.includes(p))) return { ok: false, reason: "malformed" };
    const touched = new Set([...check.paths, ...gitPaths]);
    for (const path of touched) {
      if (path.split("/").some((_, i, all) => links.has(all.slice(0, i + 1).join("/")))) {
        return { ok: false, reason: "symlink" };
      }
      if (await throughSymlink(root, path)) return { ok: false, reason: "symlink" };
    }
    const dry = await gitApplyPatch(root, file, { check: true });
    if (!dry.ok) return { ok: false, reason: "does-not-apply", detail: dry.detail };
    const saved = await snapshot(root, dir, [...touched]);
    const applied = await gitApplyPatch(root, file, { check: false });
    if (!applied.ok) {
      const restored = await rollback(root, saved);
      keepBackups = !restored;
      const note = restored ? "" : ` (some files could not be restored; backups kept in ${dir})`;
      return { ok: false, reason: "does-not-apply", detail: `${applied.detail}${note}` };
    }
    return { ok: true, paths: check.paths };
  } finally {
    if (!keepBackups) await rm(dir, { recursive: true, force: true });
  }
}
