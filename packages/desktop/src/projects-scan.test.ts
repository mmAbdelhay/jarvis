import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_ENTRIES_PER_ROOT,
  MAX_PROJECTS,
  PROJECT_ROOTS,
  parseGitdirFile,
  parseHead,
  scanProjects,
  type ScanDeps,
} from "./projects-scan.js";

type Tree = {
  dirs: Record<string, string[]>;
  files: Record<string, string>;
  mtimes: Record<string, number>;
};

/** The fixtures are keyed by POSIX paths; scanProjects joins with the host's
 *  separator, so on Windows its paths are turned back into "/" before lookup. */
const posix = (path: string): string => path.replaceAll("\\", "/").replace(/^[A-Za-z]:/, "");

function onPosixKeys(deps: ScanDeps): ScanDeps {
  return {
    ...deps,
    readDir: (path) => deps.readDir(posix(path)),
    readText: (path) => deps.readText(posix(path)),
    mtimeMs: (path) => deps.mtimeMs(posix(path)),
    ...(deps.linkIsDirectory === undefined
      ? {}
      : {
          linkIsDirectory: (path: string) =>
            deps.linkIsDirectory?.(posix(path)) ?? Promise.resolve(false),
        }),
  };
}

function fakeFs(tree: Tree): ScanDeps {
  return onPosixKeys({
    home: "/home/u",
    async readDir(path) {
      const names = tree.dirs[path];
      return names === undefined
        ? undefined
        : names.map((name) => ({ name, isDirectory: !name.endsWith(".txt") }));
    },
    async readText(path) {
      return tree.files[path];
    },
    async mtimeMs(path) {
      return tree.mtimes[path];
    },
  });
}

describe("parseHead", () => {
  it("reads a branch, a nested branch, a detached commit, and junk", () => {
    expect(parseHead("ref: refs/heads/main\n")).toBe("main");
    expect(parseHead("ref: refs/heads/feat/wizard\n")).toBe("feat/wizard");
    expect(parseHead("ref: refs/remotes/origin/dev")).toBe("dev");
    expect(parseHead(`${"a1b2c3d".padEnd(40, "0")}\n`)).toBe("a1b2c3d");
    expect(parseHead("nonsense")).toBeUndefined();
  });
});

describe("parseGitdirFile", () => {
  it("resolves a relative gitdir against the repository", () => {
    expect(parseGitdirFile("gitdir: ../main/.git/worktrees/x\n", "/home/u/projects/x")).toBe(
      resolve("/home/u/projects/main/.git/worktrees/x"),
    );
    expect(parseGitdirFile("gitdir: /abs/.git/worktrees/x", "/r")).toBe(
      resolve("/abs/.git/worktrees/x"),
    );
    expect(parseGitdirFile("garbage", "/r")).toBeUndefined();
  });
});

describe("scanProjects", () => {
  const tree: Tree = {
    dirs: {
      "/home/u/projects": ["jarvis", "notes.txt", "plain", ".hidden", "wt"],
      "/home/u/code": ["old"],
    },
    files: {
      "/home/u/projects/jarvis/.git/HEAD": "ref: refs/heads/beta/0.2.0\n",
      "/home/u/projects/plain/readme": "x",
      "/home/u/projects/.hidden/.git/HEAD": "ref: refs/heads/main",
      "/home/u/projects/wt/.git": "gitdir: ../jarvis/.git/worktrees/wt\n",
      "/home/u/projects/jarvis/.git/worktrees/wt/HEAD": "ref: refs/heads/wt-branch\n",
      "/home/u/code/old/.git/HEAD": "ref: refs/heads/main\n",
    },
    mtimes: {
      "/home/u/projects/jarvis/.git/index": 3000,
      "/home/u/projects/jarvis/.git/HEAD": 1000,
      "/home/u/projects/jarvis/.git/worktrees/wt/HEAD": 2000,
      "/home/u/code/old/.git/HEAD": 500,
    },
  };

  it("lists only existing roots, with ~ labels, in the documented order", async () => {
    const scan = await scanProjects(fakeFs(tree));
    expect(scan.roots).toEqual(["~/projects", "~/code"]);
  });

  it("finds repositories, skips plain folders, files and dot folders, newest first", async () => {
    const scan = await scanProjects(fakeFs(tree));
    expect(scan.projects.map((p) => p.name)).toEqual(["jarvis", "wt", "old"]);
    expect(scan.projects[0]).toEqual({
      name: "jarvis",
      path: join("/home/u/projects", "jarvis"),
      branch: "beta/0.2.0",
      modifiedMs: 3000,
    });
  });

  it("follows a worktree's .git file for its branch and time", async () => {
    const scan = await scanProjects(fakeFs(tree));
    const wt = scan.projects.find((p) => p.name === "wt");
    expect(wt?.branch).toBe("wt-branch");
    expect(wt?.modifiedMs).toBe(2000);
  });

  it("returns nothing, not an error, when no root exists", async () => {
    expect(await scanProjects(fakeFs({ dirs: {}, files: {}, mtimes: {} }))).toEqual({
      roots: [],
      projects: [],
    });
  });

  it("falls back to the folder's mtime and omits a branch it cannot read", async () => {
    const scan = await scanProjects(
      fakeFs({
        dirs: { "/home/u/code": ["odd"] },
        files: { "/home/u/code/odd/.git/HEAD": "???" },
        mtimes: { "/home/u/code/odd": 42 },
      }),
    );
    expect(scan.projects).toEqual([
      { name: "odd", path: join("/home/u/code", "odd"), modifiedMs: 42 },
    ]);
  });

  it("bounds how many entries one folder, and the whole scan, can return", async () => {
    const names = Array.from({ length: MAX_ENTRIES_PER_ROOT + 50 }, (_, i) => `r${i}`);
    const files: Record<string, string> = {};
    for (const name of names) files[`/home/u/dev/${name}/.git/HEAD`] = "ref: refs/heads/main";
    const scan = await scanProjects(fakeFs({ dirs: { "/home/u/dev": names }, files, mtimes: {} }));
    expect(scan.projects).toHaveLength(MAX_PROJECTS);
  });

  it("does not read ~/Documents, whose macOS permission prompt would land mid-wizard", async () => {
    expect(PROJECT_ROOTS.some((root) => root.startsWith("Documents"))).toBe(false);
    const asked: string[] = [];
    const fs = fakeFs({ dirs: {}, files: {}, mtimes: {} });
    await scanProjects({
      ...fs,
      async readDir(path) {
        asked.push(path);
        return undefined;
      },
    });
    expect(asked.some((path) => path.includes("Documents"))).toBe(false);
  });

  it("stats a symlink only after the per-folder cap, and only follows ones that are folders", async () => {
    const stats: string[] = [];
    const entries = Array.from({ length: MAX_ENTRIES_PER_ROOT + 100 }, (_, i) => ({
      name: `l${i}`,
      isDirectory: false,
      isSymlink: true,
    }));
    await scanProjects(
      onPosixKeys({
        home: "/home/u",
        async readDir(path) {
          return path === "/home/u/dev" ? entries : undefined;
        },
        async linkIsDirectory(path) {
          stats.push(path);
          return false;
        },
        async readText() {
          return undefined;
        },
        async mtimeMs() {
          return undefined;
        },
      }),
    );
    expect(stats).toHaveLength(MAX_ENTRIES_PER_ROOT);

    const scan = await scanProjects(
      onPosixKeys({
        home: "/home/u",
        async readDir(path) {
          return path === "/home/u/dev"
            ? [
                { name: "linked", isDirectory: false, isSymlink: true },
                { name: "file-link", isDirectory: false, isSymlink: true },
              ]
            : undefined;
        },
        async linkIsDirectory(path) {
          return path.endsWith("/linked");
        },
        async readText(path) {
          return path === "/home/u/dev/linked/.git/HEAD" ? "ref: refs/heads/main" : undefined;
        },
        async mtimeMs() {
          return 5;
        },
      }),
    );
    expect(scan.projects.map((p) => p.name)).toEqual(["linked"]);
  });

  it("gives up after the timeout and returns what it has, marked partial", async () => {
    const scan = await scanProjects(
      onPosixKeys({
        home: "/home/u",
        timeoutMs: 30,
        async readDir(path) {
          if (path === "/home/u/projects") return [{ name: "ok", isDirectory: true }];
          // A dead network mount: never answers.
          return new Promise(() => undefined);
        },
        async readText(path) {
          return path.endsWith("/ok/.git/HEAD") ? "ref: refs/heads/main" : undefined;
        },
        async mtimeMs() {
          return 1;
        },
      }),
    );
    expect(scan.partial).toBe(true);
    expect(scan.projects.map((p) => p.name)).toEqual(["ok"]);
  });
});
