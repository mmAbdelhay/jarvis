import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyContactDiff } from "./collab-apply.js";

// Git for Windows accepts the `n` + `n/z` patch these two cases use to make
// `git apply` half-write, so the rollback they exercise cannot be provoked there.
const itPosixFs = it.skipIf(process.platform === "win32");

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" });

async function repo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-apply-"));
  dirs.push(dir);
  await mkdir(join(dir, "src"));
  await writeFile(join(dir, "src/a.ts"), "keep\nold\n");
  git(dir, "init", "-q", "--initial-branch=main");
  // Git for Windows defaults to autocrlf=true, which would write CRLF into the tree.
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "add", ".");
  git(dir, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "initial");
  return dir;
}

const GOOD = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,2 +1,2 @@",
  " keep",
  "-old",
  "+new",
  "",
].join("\n");

const newFile = (path: string, line = "x") =>
  [
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${path}`,
    "@@ -0,0 +1 @@",
    `+${line}`,
    "",
  ].join("\n");

/** Every file under the repo except .git, with its content: proof nothing was written. */
async function tree(dir: string, base = dir): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (dir === base && e.name === ".git") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) Object.assign(out, await tree(p, base));
    else
      out[
        p
          .slice(base.length + 1)
          .split(sep)
          .join("/")
      ] = e.isSymbolicLink() ? "<link>" : await readFile(p, "utf8");
  }
  return out;
}

describe("applyContactDiff", () => {
  it("applies a clean diff to the working tree and never commits", async () => {
    const dir = await repo();
    expect(await applyContactDiff(dir, GOOD)).toEqual({ ok: true, paths: ["src/a.ts"] });
    expect(await readFile(join(dir, "src/a.ts"), "utf8")).toBe("keep\nnew\n");
    expect(git(dir, "rev-list", "--count", "HEAD").trim()).toBe("1");
    expect(git(dir, "status", "--porcelain")).toBe(" M src/a.ts\n");
  });

  it("leaves no patch file behind in the repo", async () => {
    const dir = await repo();
    await applyContactDiff(dir, GOOD);
    expect(Object.keys(await tree(dir)).sort()).toEqual(["src/a.ts"]);
  });

  it("refuses a diff that does not apply, and writes nothing", async () => {
    const dir = await repo();
    const before = await tree(dir);
    const stale = GOOD.replace("-old", "-gone");
    const r = await applyContactDiff(dir, stale);
    expect(r).toMatchObject({ ok: false, reason: "does-not-apply" });
    expect(await tree(dir)).toEqual(before);
  });

  it("is all or nothing: one bad file in a multi-file diff writes none", async () => {
    const dir = await repo();
    const before = await tree(dir);
    const r = await applyContactDiff(dir, newFile("src/b.ts") + GOOD.replace("-old", "-gone"));
    expect(r.ok).toBe(false);
    expect(await tree(dir)).toEqual(before);
  });

  itPosixFs("rolls back a patch git half-writes after a clean --check (n + n/z)", async () => {
    const dir = await repo();
    // The owner's own uncommitted edit must survive the rollback.
    await writeFile(join(dir, "src/a.ts"), "keep\nold\nmine\n");
    const before = await tree(dir);
    const ownEdit = GOOD.replace("@@ -1,2 +1,2 @@", "@@ -1,3 +1,3 @@").replace(
      "+new\n",
      "+new\n mine\n",
    );
    const diff = ownEdit + newFile("n", "file") + newFile("n/z", "nested");
    const r = await applyContactDiff(dir, diff);
    expect(r).toMatchObject({ ok: false, reason: "does-not-apply" });
    expect(await tree(dir)).toEqual(before);
    await expect(stat(join(dir, "n"))).rejects.toThrow();
    expect(git(dir, "status", "--porcelain")).toBe(" M src/a.ts\n");
  });

  it("rolls back created directories too (n/z before n)", async () => {
    const dir = await repo();
    const before = await tree(dir);
    const r = await applyContactDiff(dir, GOOD + newFile("d/e/z", "nested") + newFile("d", "file"));
    expect(r.ok).toBe(false);
    expect(await tree(dir)).toEqual(before);
    await expect(stat(join(dir, "d"))).rejects.toThrow();
  });

  itPosixFs(
    "restores a file the patch turned into a directory (delete d + create d/x + n + n/z, M1)",
    async () => {
      const dir = await repo();
      await writeFile(join(dir, "d"), "tracked\n");
      git(dir, "add", "d");
      git(dir, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "d");
      const before = await tree(dir);
      const deleteD = [
        "diff --git a/d b/d",
        "deleted file mode 100644",
        "--- a/d",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-tracked",
        "",
      ].join("\n");
      const diff =
        deleteD + newFile("d/x", "inner") + newFile("n", "file") + newFile("n/z", "nested");
      const r = await applyContactDiff(dir, diff);
      expect(r).toMatchObject({ ok: false, reason: "does-not-apply" });
      if (!r.ok) expect(r.detail ?? "").not.toContain("could not be restored");
      expect(await tree(dir)).toEqual(before);
      expect((await stat(join(dir, "d"))).isFile()).toBe(true);
      expect(git(dir, "status", "--porcelain")).toBe("");
    },
  );

  it("applies a plain rename", async () => {
    const dir = await repo();
    const rename =
      "diff --git a/src/a.ts b/src/c.ts\nsimilarity index 100%\nrename from src/a.ts\nrename to src/c.ts\n";
    expect(await applyContactDiff(dir, rename)).toMatchObject({ ok: true });
    expect(await readFile(join(dir, "src/c.ts"), "utf8")).toBe("keep\nold\n");
  });

  const refusals: Array<[string, string, string]> = [
    ["a parent path", newFile("../escape.txt"), "path"],
    ["a nested parent path", newFile("src/../../escape.txt"), "path"],
    ["an absolute path", GOOD.replace("+++ b/src/a.ts", "+++ /tmp/jarvis-apply-abs.txt"), "path"],
    ["a git hook", newFile(".git/hooks/pre-commit", "echo pwned"), "git-dir"],
    [
      "a rename into .git",
      "diff --git a/src/a.ts b/.git/config\nsimilarity index 100%\nrename from src/a.ts\nrename to .git/config\n",
      "git-dir",
    ],
    [
      "a binary hunk",
      "diff --git a/x.bin b/x.bin\nnew file mode 100644\nGIT binary patch\nliteral 3\nKcmZ?wwG\n\nliteral 0\nHcmV?d00001\n\n",
      "binary",
    ],
    [
      "a symlink mode",
      "diff --git a/l b/l\nnew file mode 120000\n--- /dev/null\n+++ b/l\n@@ -0,0 +1 @@\n+/etc/passwd\n\\ No newline at end of file\n",
      "mode",
    ],
    ["not a diff", "rm -rf /\n", "malformed"],
  ];

  it.each(refusals)("refuses %s with a reason and writes nothing", async (_n, diff, reason) => {
    const dir = await repo();
    const before = await tree(dir);
    expect(await applyContactDiff(dir, diff)).toMatchObject({ ok: false, reason });
    expect(await tree(dir)).toEqual(before);
    await expect(stat(join(dir, "..", "escape.txt"))).rejects.toThrow();
    await expect(stat("/tmp/jarvis-apply-abs.txt")).rejects.toThrow();
  });

  it("refuses to write through a symlinked file", async () => {
    const dir = await repo();
    const outside = await mkdtemp(join(tmpdir(), "jarvis-apply-out-"));
    dirs.push(outside);
    await writeFile(join(outside, "target.txt"), "keep\nold\n");
    await rm(join(dir, "src/a.ts"));
    await symlink(join(outside, "target.txt"), join(dir, "src/a.ts"));
    expect(await applyContactDiff(dir, GOOD)).toMatchObject({ ok: false, reason: "symlink" });
    expect(await readFile(join(outside, "target.txt"), "utf8")).toBe("keep\nold\n");
  });

  it("refuses to write under a symlinked directory", async () => {
    const dir = await repo();
    const outside = await mkdtemp(join(tmpdir(), "jarvis-apply-out-"));
    dirs.push(outside);
    await symlink(outside, join(dir, "linked"));
    expect(await applyContactDiff(dir, newFile("linked/evil.txt"))).toMatchObject({
      ok: false,
      reason: "symlink",
    });
    expect(await readdir(outside)).toEqual([]);
  });

  describe("C1: the paths git edits, not only the validator's reading", () => {
    async function withLink(): Promise<string> {
      const dir = await repo();
      await symlink("src/a.ts", join(dir, "link"));
      git(dir, "add", "link");
      git(dir, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "link");
      return dir;
    }
    const retarget = (old: string, neu: string, header: boolean) =>
      [
        ...(header ? ["diff --git a/link b/link"] : []),
        old,
        neu,
        "@@ -1 +1 @@",
        "-src/a.ts",
        "\\ No newline at end of file",
        "+/etc/passwd",
        "\\ No newline at end of file",
        "",
      ].join("\n");

    it("refuses the old-style timestamp trick that repoints a tracked symlink", async () => {
      const dir = await withLink();
      const stamp = " 2010-01-01 00:00:00 +0000";
      const diff = retarget(`--- a/link${stamp}`, `+++ b/link${stamp}`, false);
      // Proof the trick is real: git reads this as an edit of `link`.
      await writeFile(join(dir, "..trick.patch"), diff);
      expect(git(dir, "apply", "--numstat", "..trick.patch")).toContain("\tlink");
      await rm(join(dir, "..trick.patch"));
      expect(await applyContactDiff(dir, diff)).toMatchObject({ ok: false });
      const headered = retarget(`--- a/link${stamp}`, `+++ b/link${stamp}`, true);
      expect(await applyContactDiff(dir, headered)).toMatchObject({ ok: false });
      expect(git(dir, "status", "--porcelain")).toBe("");
    });

    it("refuses a path tracked as a symlink even when the working tree holds a file", async () => {
      const dir = await withLink();
      await rm(join(dir, "link"));
      await writeFile(join(dir, "link"), "src/a.ts");
      const diff = retarget("--- a/link", "+++ b/link", true);
      expect(await applyContactDiff(dir, diff)).toMatchObject({ ok: false, reason: "symlink" });
      expect(await readFile(join(dir, "link"), "utf8")).toBe("src/a.ts");
    });

    it("refuses a symlinked parent of a path with a space in it", async () => {
      const dir = await repo();
      const outside = await mkdtemp(join(tmpdir(), "jarvis-apply-out-"));
      dirs.push(outside);
      await symlink(outside, join(dir, "my dir"));
      expect(await applyContactDiff(dir, newFile("my dir/evil.txt"))).toMatchObject({
        ok: false,
        reason: "symlink",
      });
      expect(await readdir(outside)).toEqual([]);
    });

    it("still applies a plain new file whose name has a space", async () => {
      const dir = await repo();
      const diff = newFile("my file.txt").replace("+++ b/my file.txt", "+++ b/my file.txt\t");
      expect(await applyContactDiff(dir, diff)).toEqual({ ok: true, paths: ["my file.txt"] });
      expect(await readFile(join(dir, "my file.txt"), "utf8")).toBe("x\n");
    });
  });

  it("refuses a project that is not a repository root", async () => {
    const dir = await repo();
    expect(await applyContactDiff(join(dir, "src"), GOOD)).toMatchObject({
      ok: false,
      reason: "not-a-repo",
    });
    const plain = await mkdtemp(join(tmpdir(), "jarvis-apply-plain-"));
    dirs.push(plain);
    expect(await applyContactDiff(plain, GOOD)).toMatchObject({ ok: false, reason: "not-a-repo" });
  });
});
