// Real git in temporary folders: a saved copy taken in one clone and put down in another.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSafeGit, type SafeGit } from "./project-copy.js";
import {
  clearWork,
  isSavedWork,
  landWork,
  planLanding,
  type SavedWork,
  saveWork,
  workFiles,
} from "./work-snapshot.js";

vi.setConfig({ testTimeout: 30_000 });

let tmp: string;
let env: NodeJS.ProcessEnv;
let a: string;
let b: string;

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: dir, env, encoding: "utf8" });
const put = (dir: string, path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");
const status = (dir: string) => git(dir, "status", "--porcelain", "-uall");
const safe = async (dir: string) => (await openSafeGit(dir, env)) as SafeGit;
const saved = async (dir: string) => {
  const work = await saveWork(await safe(dir));
  if (typeof work === "string") throw new Error(work);
  return work;
};
/** The objects of `work` into the other clone, as a bundle would carry them. */
const carry = (from: string, to: string, { head, work }: SavedWork) => {
  git(from, "update-ref", "refs/jarvis-work/t", work ?? head);
  git(to, "fetch", "-q", from, "refs/jarvis-work/t:refs/jarvis-work/t");
};

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "jarvis-work-test-")));
  writeFileSync(
    join(tmp, "gitconfig"),
    "[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n",
  );
  env = { ...process.env, GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
  a = join(tmp, "a");
  mkdirSync(a);
  git(a, "init", "-q");
  for (const name of ["one", "two", "three", "four"]) put(a, `${name}.txt`, `${name}\n`);
  put(a, ".gitignore", "ignored/\n.env\n");
  git(a, "add", ".");
  git(a, "commit", "-qm", "first");
  b = join(tmp, "b");
  git(tmp, "clone", "-q", a, b);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function unfinished(dir: string) {
  put(dir, "one.txt", "staged\n");
  git(dir, "add", "one.txt");
  put(dir, "one.txt", "staged\nthen more\n");
  put(dir, "two.txt", "not staged\n");
  rmSync(join(dir, "three.txt"));
  git(dir, "rm", "-q", "four.txt");
  put(dir, "new/deep/file with space.txt", "new\n");
  put(dir, "added.txt", "added\n");
  git(dir, "add", "added.txt");
}

describe("a saved copy", () => {
  it("puts the same changes down elsewhere, staged ones staged", async () => {
    unfinished(a);
    const before = status(a);
    const work = await saved(a);
    expect(status(a)).toBe(before);
    expect(git(a, "log", "--oneline", "main").trim().split("\n")).toHaveLength(1);
    carry(a, b, work);
    const there = await safe(b);
    expect(await isSavedWork(there, work.work as string, work.head)).toBe(true);
    expect(await planLanding(there, "main", work.head, work.work)).toEqual({ kind: "kept" });
    expect(await landWork(there, "main", work.head, work.work)).toEqual({ blocked: [] });
    expect(status(b)).toBe(before);
    expect(read(b, "one.txt")).toBe("staged\nthen more\n");
    expect(git(b, "show", ":one.txt")).toBe("staged\n");
    expect(read(b, "new/deep/file with space.txt")).toBe("new\n");
    // Saved again over there, it is the same copy: nothing was lost or added on the way.
    expect((await saved(b)).work).toBe(work.work);
    expect((await workFiles(there, work.work as string)).length).toBe(work.files.length);
  });

  it("is the same each time, and null when nothing is unfinished", async () => {
    expect((await saved(a)).work).toBeNull();
    unfinished(a);
    expect((await saved(a)).work).toBe((await saved(a)).work);
  });

  it("never holds a settings file, and leaves it where it is", async () => {
    put(a, "config/.env", "KEY=not-this\n");
    put(a, "app.env", "KEY=nor-this\n");
    git(a, "add", "-f", "app.env");
    put(a, "two.txt", "changed\n");
    const work = await saved(a);
    expect(work.files).toEqual(["two.txt"]);
    expect(work.left).toEqual(["app.env"]);
    expect(git(a, "ls-tree", "-r", "--name-only", work.work as string)).not.toMatch(/env/);
    expect(git(a, "ls-tree", "-r", "--name-only", `${work.work}^2`)).not.toMatch(/env/);
    expect(await clearWork(await safe(a), work.work as string)).toBe(true);
    expect(read(a, "app.env")).toBe("KEY=nor-this\n");
    expect(read(a, "config/.env")).toBe("KEY=not-this\n");
    expect(status(a)).toBe("A  app.env\n");
  });

  it("refuses in the middle of a merge and with no branch", async () => {
    git(a, "checkout", "-q", "-b", "other");
    put(a, "one.txt", "theirs\n");
    git(a, "commit", "-qam", "theirs");
    git(a, "checkout", "-q", "main");
    put(a, "one.txt", "ours\n");
    git(a, "commit", "-qam", "ours");
    expect(() => git(a, "merge", "-q", "other")).toThrow();
    expect(await saveWork(await safe(a))).toBe("mid-merge");
    git(a, "merge", "--abort");
    git(a, "checkout", "-q", "--detach");
    expect(await saveWork(await safe(a))).toBe("detached");
  });
});

describe("clearing", () => {
  it("leaves the last commit, with ignored files untouched", async () => {
    put(a, "ignored/cache", "keep\n");
    unfinished(a);
    const work = await saved(a);
    expect(await clearWork(await safe(a), work.work as string)).toBe(true);
    expect(status(a)).toBe("");
    expect(existsSync(join(a, "new"))).toBe(false);
    expect(read(a, "four.txt")).toBe("four\n");
    expect(read(a, "ignored/cache")).toBe("keep\n");
  });

  it("touches nothing when something changed since", async () => {
    unfinished(a);
    const work = await saved(a);
    put(a, "two.txt", "one more edit\n");
    const before = status(a);
    expect(await clearWork(await safe(a), work.work as string)).toBe(false);
    expect(status(a)).toBe(before);
    expect(read(a, "two.txt")).toBe("one more edit\n");
  });
});

describe("an ignore file among the unfinished changes", () => {
  const hiding = (dir: string) => {
    put(dir, "video/.gitignore", "out/\n");
    put(dir, "video/out/one.mp3", "sound\n");
    put(dir, "video/out/sub/a b.mp3", "sound\n");
    put(dir, "video/index.ts", "x\n");
  };

  it("set aside, does not make the files it hid count as changes", async () => {
    hiding(a);
    const work = await saved(a);
    expect(work.files.sort()).toEqual(["video/.gitignore", "video/index.ts"]);
    const at = await safe(a);
    expect(await clearWork(at, work.work as string)).toBe(true);
    expect(status(a)).toContain("video/out/one.mp3");
    expect(await planLanding(at, "main", work.head, null)).toEqual({ kind: "both", why: "dirty" });
    expect(await planLanding(at, "main", work.head, null, [work.work as string])).toEqual({
      kind: "kept",
    });
    // The same when it comes back.
    expect(await planLanding(at, "main", work.head, work.work)).toEqual({ kind: "kept" });
    expect(await landWork(at, "main", work.head, work.work)).toEqual({ blocked: [] });
    expect(status(a).split("\n").filter(Boolean)).toEqual([
      "?? video/.gitignore",
      "?? video/index.ts",
    ]);
    expect(read(a, "video/out/one.mp3")).toBe("sound\n");
  });

  it("set aside, does not send what it hid with the next work", async () => {
    hiding(a);
    const work = await saved(a);
    const at = await safe(a);
    await clearWork(at, work.work as string);
    put(a, "mine.txt", "new\n");
    const next = (await saveWork(at, [work.work as string])) as SavedWork;
    expect(next.files).toEqual(["mine.txt"]);
    expect(next.left.sort()).toEqual(["video/out/one.mp3", "video/out/sub/a b.mp3"]);
    expect(await clearWork(at, next.work as string, [work.work as string])).toBe(true);
    expect(read(a, "video/out/one.mp3")).toBe("sound\n");
    expect(status(a)).not.toContain("mine.txt");
  });

  it("still counts a file it did not hide", async () => {
    hiding(a);
    const work = await saved(a);
    const at = await safe(a);
    await clearWork(at, work.work as string);
    put(a, "mine.txt", "new\n");
    expect(await planLanding(at, "main", work.head, work.work)).toEqual({
      kind: "both",
      why: "dirty",
    });
  });
});

describe("landing", () => {
  it("moves the branch forward, or makes it", async () => {
    git(a, "checkout", "-q", "-b", "feat/x");
    put(a, "one.txt", "committed\n");
    git(a, "commit", "-qam", "second");
    put(a, "two.txt", "unfinished\n");
    const work = await saved(a);
    carry(a, b, work);
    const there = await safe(b);
    expect(await planLanding(there, "feat/x", work.head, work.work)).toEqual({ kind: "create" });
    await landWork(there, "feat/x", work.head, work.work);
    expect(git(b, "branch", "--show-current").trim()).toBe("feat/x");
    expect(status(b)).toBe(" M two.txt\n");
    expect(read(b, "one.txt")).toBe("committed\n");
  });

  it("says when both sides changed", async () => {
    unfinished(a);
    const work = await saved(a);
    carry(a, b, work);
    const there = await safe(b);
    put(b, "one.txt", "mine\n");
    expect(await planLanding(there, "main", work.head, work.work)).toEqual({
      kind: "both",
      why: "dirty",
    });
    git(b, "commit", "-qam", "mine");
    expect(await planLanding(there, "main", work.head, work.work)).toEqual({
      kind: "both",
      why: "newer",
    });
    // Only commits, all of them here already: nothing to choose.
    expect(await planLanding(there, "main", work.head, null)).toEqual({ kind: "kept" });
  });

  it("never writes over a file git does not know, ignored or not, or through a link", async () => {
    put(a, "ignored/kept", "theirs\n");
    git(a, "add", "-f", "ignored/kept");
    put(a, "folder/file", "theirs\n");
    put(a, "two.txt", "theirs\n");
    const work = await saved(a);
    carry(a, b, work);
    put(b, "ignored/kept", "mine\n");
    mkdirSync(join(tmp, "outside"));
    symlinkSync(join(tmp, "outside"), join(b, "folder"));
    const answer = await landWork(await safe(b), "main", work.head, work.work);
    expect(answer.blocked.sort()).toEqual(["folder", "ignored/kept"]);
    expect(read(b, "ignored/kept")).toBe("mine\n");
    expect(read(b, "two.txt")).toBe("two\n");
    expect(existsSync(join(tmp, "outside/file"))).toBe(false);
  });
});
