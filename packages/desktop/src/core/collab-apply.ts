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
// Then `git apply --check`, then `git apply`: all or nothing, no commit.
import { lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    const applied = await gitApplyPatch(root, file, { check: false });
    if (!applied.ok) return { ok: false, reason: "does-not-apply", detail: applied.detail };
    return { ok: true, paths: check.paths };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
