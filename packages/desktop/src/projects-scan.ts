// The welcome screen's "Found in ~/projects": git repositories one level
// inside the folders people usually keep them in.
//
// Done in main because it is a read of the laptop's own home directory, and
// with the filesystem injected so the parsing — which folders count, what a
// HEAD file means, how worktrees (a `.git` *file*) are followed — is tested
// without touching a disk. Only the shape of what is found leaves this
// module: a name, an absolute path, a branch and a time. File contents never do.

import { basename, join, resolve } from "node:path";

/** Relative to the home directory, in the order they are listed. */
export const PROJECT_ROOTS: readonly string[] = ["projects", "code", "dev", "src", "Developer"];
// Not ~/Documents/GitHub: reading anything under Documents raises macOS's
// "access your Documents folder" prompt in the middle of the wizard. Someone
// who keeps their checkouts there picks the folder in the dialog instead.

/** Entries read per folder, so a folder of ten thousand checkouts costs a bounded scan. */
export const MAX_ENTRIES_PER_ROOT = 300;
/** Repositories returned in all. */
export const MAX_PROJECTS = 200;
/** How long the whole scan may take before it returns what it has. A symlinked
 *  checkout on a network mount that has gone away would otherwise hold the
 *  step on "Looking for projects…" for ever. */
export const SCAN_TIMEOUT_MS = 4000;

export type ScannedProject = {
  /** The folder's own name. */
  name: string;
  path: string;
  /** Absent for a repository with no readable HEAD. */
  branch?: string;
  /** Epoch ms of the repository's last activity (index or HEAD), else the folder's. */
  modifiedMs: number;
};

export type ProjectScan = {
  /** The folders that exist and were scanned, written with `~`, e.g. "~/projects". */
  roots: string[];
  /** Newest first. */
  projects: ScannedProject[];
  /** The scan ran out of time and these are the ones found by then. */
  partial?: true;
};

export type ScanDeps = {
  home: string;
  /** Undefined when the folder does not exist or cannot be read. */
  readDir(
    path: string,
  ): Promise<{ name: string; isDirectory: boolean; isSymlink?: boolean }[] | undefined>;
  /** Whether a symlink resolves to a folder. Asked only after the per-folder
   *  cap, so a folder of links costs a bounded number of stats. */
  linkIsDirectory?(path: string): Promise<boolean>;
  /** Overrides SCAN_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Undefined when missing, unreadable or not a file. Callers only read small files. */
  readText(path: string): Promise<string | undefined>;
  mtimeMs(path: string): Promise<number | undefined>;
};

/** What a `HEAD` file says: a branch name, a short commit for a detached HEAD,
 *  or nothing for anything unrecognised. */
export function parseHead(text: string): string | undefined {
  const line = text.trim();
  const ref = /^ref:\s*(\S+)/.exec(line);
  if (ref?.[1] !== undefined) {
    const full = ref[1];
    return full.startsWith("refs/heads/")
      ? full.slice("refs/heads/".length)
      : full.split("/").pop();
  }
  return /^[0-9a-f]{40,64}$/i.test(line) ? line.slice(0, 7) : undefined;
}

/** The target of a worktree's `.git` file ("gitdir: ../main/.git/worktrees/x"). */
export function parseGitdirFile(text: string, repo: string): string | undefined {
  const match = /^gitdir:\s*(.+)$/m.exec(text);
  const target = match?.[1]?.trim();
  return target === undefined || target === "" ? undefined : resolve(repo, target);
}

async function inspect(repo: string, deps: ScanDeps): Promise<ScannedProject | undefined> {
  const dotGit = join(repo, ".git");
  let gitDir: string | undefined;
  const head = await deps.readText(join(dotGit, "HEAD"));
  if (head !== undefined) {
    gitDir = dotGit;
  } else {
    // A worktree or submodule: `.git` is a file pointing at the real directory.
    const pointer = await deps.readText(dotGit);
    const target = pointer === undefined ? undefined : parseGitdirFile(pointer, repo);
    if (target === undefined) return undefined;
    gitDir = target;
  }
  const headText = head ?? (await deps.readText(join(gitDir, "HEAD")));
  const branch = headText === undefined ? undefined : parseHead(headText);
  const times = (
    await Promise.all([deps.mtimeMs(join(gitDir, "index")), deps.mtimeMs(join(gitDir, "HEAD"))])
  ).filter((t): t is number => t !== undefined);
  const modifiedMs = times.length > 0 ? Math.max(...times) : ((await deps.mtimeMs(repo)) ?? 0);
  const name = basename(repo);
  return { name, path: repo, ...(branch === undefined ? {} : { branch }), modifiedMs };
}

export async function scanProjects(deps: ScanDeps): Promise<ProjectScan> {
  const roots: string[] = [];
  const found = new Map<string, ScannedProject>();

  const work = async (): Promise<void> => {
    for (const relative of PROJECT_ROOTS) {
      const root = join(deps.home, relative);
      const entries = await deps.readDir(root);
      if (entries === undefined) continue;
      roots.push(`~/${relative}`);
      // Cap first, then resolve symlinks: the stats are what a dead mount hangs on.
      const candidates = entries
        .filter(
          (entry) => (entry.isDirectory || entry.isSymlink === true) && !entry.name.startsWith("."),
        )
        .slice(0, MAX_ENTRIES_PER_ROOT);
      const folders: string[] = [];
      for (const entry of candidates) {
        if (entry.isDirectory) folders.push(entry.name);
      }
      const links = candidates.filter((entry) => !entry.isDirectory);
      const resolved = await Promise.all(
        links.map(async (entry) =>
          deps.linkIsDirectory !== undefined && (await deps.linkIsDirectory(join(root, entry.name)))
            ? entry.name
            : undefined,
        ),
      );
      for (const name of resolved) if (name !== undefined) folders.push(name);
      const inspected = await Promise.all(folders.map((name) => inspect(join(root, name), deps)));
      for (const project of inspected) {
        if (project !== undefined && !found.has(project.path)) found.set(project.path, project);
      }
    }
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    work().then(() => "done" as const),
    new Promise<"late">((resolveLate) => {
      timer = setTimeout(() => resolveLate("late"), deps.timeoutMs ?? SCAN_TIMEOUT_MS);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);

  const projects = [...found.values()]
    .sort((a, b) => b.modifiedMs - a.modifiedMs || a.name.localeCompare(b.name))
    .slice(0, MAX_PROJECTS);
  return { roots: [...roots], projects, ...(outcome === "late" ? { partial: true as const } : {}) };
}
