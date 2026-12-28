// A project file that may go to the phone: a regular file inside the project after links are
// followed, ignored by git and not tracked, small.
import { constants } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { isWithin, openSafeGit } from "@jarvis/platform";
import { MAX_SECRET_BYTES, type SecretFileRow } from "@jarvis/wire";
import { isSecretPath } from "./phone-secrets-config.js";

export type ProjectFile =
  | { ok: true; content: Buffer }
  | { ok: false; problem: NonNullable<SecretFileRow["problem"]> };

/** Checked afresh on every read: a link or a `git add` since the last one is seen. */
export async function readProjectSecret(
  project: string,
  path: string,
  env: NodeJS.ProcessEnv,
): Promise<ProjectFile> {
  if (!isSecretPath(path)) return { ok: false, problem: "outside" };
  let root: string;
  let real: string;
  try {
    root = await realpath(project);
    real = await realpath(join(root, path));
  } catch {
    return { ok: false, problem: "missing" };
  }
  if (real === root || !isWithin(real, root)) return { ok: false, problem: "outside" };
  // The file a link leads to is held to the same rules as a name typed directly.
  if (!isSecretPath(relative(root, real).split(sep).join("/"))) {
    return { ok: false, problem: "outside" };
  }
  const git = await openSafeGit(dirname(real), env);
  if (git === undefined) return { ok: false, problem: "not-ignored" };
  // git takes "/" on Windows too: a "\\" in a pathspec would not match the tracked file.
  const inRepo = relative(await realpath(git.root), real)
    .split(sep)
    .join("/");
  const tracked = await git.run(["ls-files", "--error-unmatch", "--", `:(literal)${inRepo}`]);
  if (tracked.code === 0) return { ok: false, problem: "tracked" };
  const ignored = await git.run(["check-ignore", "-q", "--", inRepo]);
  if (ignored.code !== 0) return { ok: false, problem: "not-ignored" };
  // No link swapped in between the checks and the read.
  const file = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    // A second name for a file elsewhere (a hard link) would get past the folder check.
    if (!info.isFile() || info.nlink > 1) return { ok: false, problem: "outside" };
    if (info.size > MAX_SECRET_BYTES) return { ok: false, problem: "too-large" };
    const content = await file.readFile();
    if (content.length > MAX_SECRET_BYTES) return { ok: false, problem: "too-large" };
    return { ok: true, content };
  } finally {
    await file.close();
  }
}

/** Ignored files in the project that look like local settings or sign-ins. */
export async function secretCandidates(
  project: string,
  env: NodeJS.ProcessEnv,
  isCandidate: (path: string) => boolean,
): Promise<string[]> {
  try {
    const root = await realpath(project);
    const git = await openSafeGit(root, env);
    if (git === undefined) return [];
    const inRepo = relative(await realpath(git.root), root);
    // Ignored folders (node_modules, vendor) stay folded: nothing inside them is offered.
    const list = await git.out([
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
      "--",
      inRepo === "" ? "." : `:(literal)${inRepo}`,
    ]);
    const prefix = inRepo === "" ? "" : `${inRepo.split(sep).join("/")}/`;
    const found: string[] = [];
    for (const entry of list.split("\0")) {
      if (entry === "" || entry.endsWith("/") || !entry.startsWith(prefix)) continue;
      const path = entry.slice(prefix.length);
      if (!isCandidate(path)) continue;
      const full = await lstat(join(root, path)).catch(() => undefined);
      if (full === undefined) continue;
      if (!(await stat(join(root, path)).catch(() => undefined))?.isFile()) continue;
      found.push(path);
      if (found.length === 40) break;
    }
    return found;
  } catch {
    return [];
  }
}
