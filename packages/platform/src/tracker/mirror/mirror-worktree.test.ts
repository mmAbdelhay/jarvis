import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";

import { isKeptWorktreeUnchanged } from "../actions/kept-worktree.js";
import { GitError, runGit } from "../git/run.js";

import { InvalidRevisionError } from "./commit-reads.js";
import { createMirror, fetchMirror, listMirrorBranches, mirrorPath } from "./mirror-git.js";
import {
  cherryPickCommits,
  createWorktree,
  NotMirrorWorktreeError,
  readWorktreeFingerprint,
  removeWorktree,
  WorktreeHidesChangesError,
  worktreePath,
} from "./mirror-worktree.js";

const exists = async (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

describe("worktrees from a mirror", () => {
  let fixture: FixtureRepo;
  let remote: string;
  let workspace: string;
  let mirror: string;
  let worktreesRoot: string;
  const shas: Record<string, string> = {};
  const sha = (name: string) => shas[name] ?? "";

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    shas.initial = await fixture.commit("initial", { "shared.txt": "base\n" });
    await fixture.branch("dev");
    shas.devOne = await fixture.commit("dev one", { "dev.txt": "dev\n" });
    shas.devTwo = await fixture.commit("dev two", { "shared.txt": "dev change\n" });
    await fixture.checkout("master");
    await fixture.branch("feature/a");
    shas.first = await fixture.commit("first", { "a.txt": "a\n" });
    shas.second = await fixture.commit("second", { "a.txt": "a\nmore\n" });
    shas.empty = await fixture.commit("empty", {});
    shas.merge = await fixture.merge("dev", "merge dev");
    await fixture.checkout("master");
    await fixture.branch("feature/b");
    shas.conflict = await fixture.commit("conflict", { "shared.txt": "feature\n" });
    await fixture.checkout("master");
    // dev's first change made again on its own: another SHA, the same content.
    await fixture.branch("feature/c");
    shas.sameAsDevOne = await fixture.commit("dev one again", { "dev.txt": "dev\n" });
    await fixture.checkout("master");
    const fixtureDirectory = join(fixture.dir, "..");
    remote = join(fixtureDirectory, "remote.git");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-worktree-test-"));
    worktreesRoot = join(workspace, "data", "worktrees");
    mirror = mirrorPath(join(workspace, "data", "mirrors"), "repo-1");
    await createMirror({
      path: mirror,
      remoteUrl: remote,
      committerName: "Old Name",
      committerEmail: "old@tracker.test",
    });
    await fetchMirror({ path: mirror, timeoutMilliseconds: 60_000 });
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const newWorktree = (startSha: string, id = "action-1") =>
    createWorktree({
      mirrorPath: mirror,
      worktreesRoot,
      id,
      startSha,
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });

  const remove = (path: string) => removeWorktree({ mirrorPath: mirror, worktreesRoot, path });

  const pick = (path: string, shasToPick: readonly string[]) =>
    cherryPickCommits({
      mirrorPath: mirror,
      worktreePath: path,
      shas: shasToPick,
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });

  const registeredWorktrees = async () =>
    (await runGit([`--git-dir=${mirror}`, "worktree", "list", "--porcelain"]))
      .split("\n")
      .filter((line) => line.startsWith("worktree "));

  describe("worktreePath", () => {
    it.each(["", ".", "..", ".hidden", "a/b", "a\\b", "a..b"])("rejects the id %j", (id) => {
      expect(() => worktreePath("/data/worktrees", id)).toThrow(/Unsafe id/u);
    });
  });

  describe("createWorktree", () => {
    it("checks out the start commit detached, without adding a branch to the mirror", async () => {
      const before = await listMirrorBranches(mirror);
      const path = await newWorktree(sha("initial"));

      expect(path).toBe(join(worktreesRoot, "action-1"));
      expect(await runGit(["rev-parse", "HEAD"], { cwd: path })).toBe(sha("initial"));
      expect(await runGit(["symbolic-ref", "-q", "HEAD"], { cwd: path }).catch(() => null)).toBe(
        null,
      );
      expect(await readFile(join(path, "shared.txt"), "utf8")).toBe("base\n");
      expect(await listMirrorBranches(mirror)).toEqual(before);
    });

    it("sets the committer identity in the config the worktree reads", async () => {
      const path = await newWorktree(sha("initial"));
      expect(await runGit(["config", "--get", "user.name"], { cwd: path })).toBe("Tracker Bot");
      expect(await runGit(["config", "--get", "user.email"], { cwd: path })).toBe(
        "bot@tracker.test",
      );
    });

    it("works on a mirror whose HEAD names a branch it doesn't have", async () => {
      await runGit([`--git-dir=${mirror}`, "symbolic-ref", "HEAD", "refs/heads/no-such-branch"]);
      const path = await newWorktree(sha("first"));
      expect(await runGit(["rev-parse", "HEAD"], { cwd: path })).toBe(sha("first"));
    });

    it("leaves the mirror fetchable while it exists", async () => {
      await newWorktree(sha("first"));
      await expect(fetchMirror({ path: mirror, timeoutMilliseconds: 60_000 })).resolves.toEqual({
        branchCount: 5,
      });
    });

    it("fails if the path exists and leaves it alone", async () => {
      await mkdir(join(worktreesRoot, "action-1"), { recursive: true });
      await writeFile(join(worktreesRoot, "action-1", "keep.txt"), "keep");
      await expect(newWorktree(sha("initial"))).rejects.toThrow(/already exists/u);
      expect(await readFile(join(worktreesRoot, "action-1", "keep.txt"), "utf8")).toBe("keep");
    });

    it("refuses a start that is not a full SHA", async () => {
      await expect(newWorktree("master")).rejects.toBeInstanceOf(InvalidRevisionError);
    });

    it("cleans up when git fails", async () => {
      await expect(newWorktree("0".repeat(40))).rejects.toBeInstanceOf(GitError);
      expect(await exists(join(worktreesRoot, "action-1"))).toBe(false);
      expect(await registeredWorktrees()).toHaveLength(1);
    });
  });

  describe("removeWorktree", () => {
    it("removes the directory and the mirror record", async () => {
      const path = await newWorktree(sha("initial"));
      await writeFile(join(path, "untracked.txt"), "x");
      await remove(path);
      expect(await exists(path)).toBe(false);
      expect(await registeredWorktrees()).toHaveLength(1);
    });

    it("removes a worktree left mid-conflict", async () => {
      const path = await newWorktree(sha("devTwo"));
      await runGit(["cherry-pick", sha("conflict")], { cwd: path }).catch(() => undefined);
      await remove(path);
      expect(await exists(path)).toBe(false);
      expect(await registeredWorktrees()).toHaveLength(1);
    });

    it("removes a worktree given with a trailing slash", async () => {
      const path = await newWorktree(sha("initial"));
      await remove(`${path}/`);
      expect(await exists(path)).toBe(false);
      expect(await registeredWorktrees()).toHaveLength(1);
    });

    it("removes a worktree given as a relative path", async () => {
      const path = await newWorktree(sha("initial"));
      await remove(relative(process.cwd(), path));
      expect(await exists(path)).toBe(false);
      expect(await registeredWorktrees()).toHaveLength(1);
    });

    it("prunes a record whose directory is already gone", async () => {
      const path = await newWorktree(sha("initial"));
      await rm(path, { recursive: true, force: true });
      await remove(path);
      expect(await registeredWorktrees()).toHaveLength(1);
    });

    // Skipped on Windows: symbolic links.
    it.skipIf(process.platform === "win32")(
      "refuses a symbolic link and leaves its target",
      async () => {
        const outside = join(workspace, "outside");
        await mkdir(outside);
        await mkdir(worktreesRoot, { recursive: true });
        await symlink(outside, join(worktreesRoot, "link"));
        await expect(remove(join(worktreesRoot, "link"))).rejects.toThrow(/symbolic link/u);
        await expect(remove(join(worktreesRoot, "link", "."))).rejects.toThrow(/symbolic link/u);
        expect(await exists(outside)).toBe(true);
      },
    );

    it("refuses a directory outside the worktrees directory", async () => {
      const outside = join(workspace, "outside");
      await mkdir(outside);
      await mkdir(worktreesRoot, { recursive: true });
      await expect(remove(outside)).rejects.toThrow(/not directly inside/u);
      await expect(remove(join(worktreesRoot, "..", "..", "outside"))).rejects.toThrow(
        /not directly inside/u,
      );
      await expect(remove(worktreesRoot)).rejects.toThrow(/not directly inside/u);
      expect(await exists(outside)).toBe(true);
    });

    it("refuses a file", async () => {
      await mkdir(worktreesRoot, { recursive: true });
      await writeFile(join(worktreesRoot, "file"), "x");
      await expect(remove(join(worktreesRoot, "file"))).rejects.toThrow(/not a directory/u);
    });
  });

  describe("cherryPickCommits", () => {
    const subjectAndCommitter = (path: string, revision: string) =>
      runGit(["log", "-1", "--format=%s|%cn|%ce|%an", revision], { cwd: path });

    it("picks in order with -x as the configured committer", async () => {
      const path = await newWorktree(sha("devTwo"));
      const result = await pick(path, [sha("first"), sha("second")]);

      expect(result.conflict).toBe(false);
      expect(result.skipped).toEqual([]);
      expect(result.picked.map((entry) => entry.sourceSha)).toEqual([sha("first"), sha("second")]);
      const [first, second] = result.picked;
      expect(second?.newSha).toBe(await runGit(["rev-parse", "HEAD"], { cwd: path }));
      expect(await runGit(["rev-parse", "HEAD^"], { cwd: path })).toBe(first?.newSha);
      expect(await subjectAndCommitter(path, "HEAD")).toBe(
        "second|Tracker Bot|bot@tracker.test|Fixture Dev",
      );
      expect(await runGit(["log", "-1", "--format=%B", "HEAD"], { cwd: path })).toContain(
        `(cherry picked from commit ${sha("second")})`,
      );
      expect(await listMirrorBranches(mirror)).toHaveLength(5);
    });

    it("skips merge commits and empty picks and records why", async () => {
      const path = await newWorktree(sha("devTwo"));
      const result = await pick(path, [sha("devOne"), sha("first"), sha("empty"), sha("merge")]);

      expect(result).toMatchObject({
        conflict: false,
        skipped: [
          { sha: sha("devOne"), reason: "empty" },
          { sha: sha("empty"), reason: "empty" },
          { sha: sha("merge"), reason: "merge" },
        ],
      });
      expect(result.picked.map((entry) => entry.sourceSha)).toEqual([sha("first")]);
      expect(await runGit(["status", "--porcelain"], { cwd: path })).toBe("");
    });

    it("stops at a conflict, aborts it and leaves the worktree clean", async () => {
      const path = await newWorktree(sha("devTwo"));
      const result = await pick(path, [sha("first"), sha("conflict"), sha("second")]);

      expect(result).toMatchObject({ conflict: true, sha: sha("conflict"), files: ["shared.txt"] });
      expect(result.picked.map((entry) => entry.sourceSha)).toEqual([sha("first")]);
      expect(await runGit(["rev-parse", "HEAD"], { cwd: path })).toBe(result.picked[0]?.newSha);
      expect(await runGit(["status", "--porcelain"], { cwd: path })).toBe("");
      await remove(path);
      expect(await exists(path)).toBe(false);
    });

    it("refuses a value that is not a full SHA before running anything", async () => {
      const path = await newWorktree(sha("devTwo"));
      await expect(pick(path, [sha("first"), "--quit"])).rejects.toBeInstanceOf(
        InvalidRevisionError,
      );
      expect(await runGit(["rev-parse", "HEAD"], { cwd: path })).toBe(sha("devTwo"));
    });

    it("skips a pick whose change the base already has under another SHA", async () => {
      const path = await newWorktree(sha("devTwo"));
      const result = await pick(path, [sha("sameAsDevOne")]);
      expect(result).toEqual({
        conflict: false,
        picked: [],
        skipped: [{ sha: sha("sameAsDevOne"), reason: "empty" }],
      });
      expect(await runGit(["rev-parse", "HEAD"], { cwd: path })).toBe(sha("devTwo"));
    });

    it("commits as the identity given, whatever the shared config says meanwhile", async () => {
      const path = await newWorktree(sha("devTwo"));
      await runGit([`--git-dir=${mirror}`, "config", "user.name", "Someone Else"]);
      await runGit([`--git-dir=${mirror}`, "config", "user.email", "else@tracker.test"]);
      await pick(path, [sha("first")]);
      expect(await subjectAndCommitter(path, "HEAD")).toBe(
        "first|Tracker Bot|bot@tracker.test|Fixture Dev",
      );
    });

    it("refuses a plain directory inside another repo and leaves that repo alone", async () => {
      const plain = join(fixture.dir, "plain");
      await mkdir(plain);
      try {
        const before = await fixture.git(["rev-parse", "HEAD"]);
        await expect(pick(plain, [sha("first")])).rejects.toBeInstanceOf(NotMirrorWorktreeError);
        expect(await fixture.git(["rev-parse", "HEAD"])).toBe(before);
        expect(await fixture.git(["status", "--porcelain"])).toBe("");
      } finally {
        await rm(plain, { recursive: true, force: true });
      }
    });

    it("refuses a worktree of another mirror", async () => {
      const path = await newWorktree(sha("devTwo"));
      const otherMirror = mirrorPath(join(workspace, "data", "mirrors"), "repo-2");
      await createMirror({
        path: otherMirror,
        remoteUrl: remote,
        committerName: "Tracker Bot",
        committerEmail: "bot@tracker.test",
      });
      await expect(
        cherryPickCommits({
          mirrorPath: otherMirror,
          worktreePath: path,
          shas: [sha("first")],
          committerName: "Tracker Bot",
          committerEmail: "bot@tracker.test",
        }),
      ).rejects.toBeInstanceOf(NotMirrorWorktreeError);
      expect(await runGit(["rev-parse", "HEAD"], { cwd: path })).toBe(sha("devTwo"));
    });
  });

  describe("readWorktreeFingerprint and isKeptWorktreeUnchanged", () => {
    const identity = ["-c", "user.name=Someone", "-c", "user.email=someone@tracker.test"];
    const inWorktree = (path: string, args: readonly string[]) =>
      runGit([...identity, ...args], { cwd: path });
    const fingerprint = (path: string) =>
      readWorktreeFingerprint({ mirrorPath: mirror, worktreePath: path });

    // As a kept conflict leaves it: the pick stopped mid-way, its conflict in the files.
    const conflictedWorktree = async () => {
      const path = await newWorktree(sha("devTwo"));
      await pick(path, [sha("first")]);
      await expect(inWorktree(path, ["cherry-pick", "-x", sha("conflict")])).rejects.toBeInstanceOf(
        GitError,
      );
      return path;
    };

    it("reads the same for an untouched worktree, and reading changes nothing", async () => {
      const path = await conflictedWorktree();
      const first = await fingerprint(path);

      expect(first).toMatch(/^[0-9a-f]{64}$/u);
      expect(await runGit(["status", "--porcelain"], { cwd: path })).toContain("UU shared.txt");
      expect(await fingerprint(path)).toBe(first);
      expect(
        await isKeptWorktreeUnchanged({ worktreePath: path, worktreeFingerprint: first }, mirror),
      ).toBe(true);
    });

    it.each([
      [
        "an edit to a conflicted file",
        (path: string) => writeFile(join(path, "shared.txt"), "x\n"),
      ],
      [
        "a resolution staged",
        async (path: string) => {
          await writeFile(join(path, "shared.txt"), "resolved\n");
          await inWorktree(path, ["add", "shared.txt"]);
        },
      ],
      ["a new untracked file", (path: string) => writeFile(join(path, "notes.txt"), "n\n")],
      ["an edit to another tracked file", (path: string) => writeFile(join(path, "a.txt"), "b\n")],
      ["the pick aborted", (path: string) => inWorktree(path, ["cherry-pick", "--abort"])],
    ])("reads differently after %s", async (_change, change) => {
      const path = await conflictedWorktree();
      const before = await fingerprint(path);

      await change(path);

      expect(await fingerprint(path)).not.toBe(before);
      expect(
        await isKeptWorktreeUnchanged({ worktreePath: path, worktreeFingerprint: before }, mirror),
      ).toBe(false);
    });

    it("reads differently when an untracked file changes, not only when one appears", async () => {
      const path = await conflictedWorktree();
      await writeFile(join(path, "notes.txt"), "one\n");
      const before = await fingerprint(path);

      await writeFile(join(path, "notes.txt"), "two\n");

      expect(await fingerprint(path)).not.toBe(before);
    });

    it("counts a removed worktree, or one of another mirror, as changed", async () => {
      const path = await conflictedWorktree();
      const before = await fingerprint(path);
      const otherMirror = mirrorPath(join(workspace, "data", "mirrors"), "repo-2");
      await createMirror({
        path: otherMirror,
        remoteUrl: remote,
        committerName: "Tracker Bot",
        committerEmail: "bot@tracker.test",
      });

      await expect(
        readWorktreeFingerprint({ mirrorPath: otherMirror, worktreePath: path }),
      ).rejects.toBeInstanceOf(NotMirrorWorktreeError);
      expect(
        await isKeptWorktreeUnchanged(
          { worktreePath: path, worktreeFingerprint: before },
          otherMirror,
        ),
      ).toBe(false);
      await remove(path);
      expect(
        await isKeptWorktreeUnchanged({ worktreePath: path, worktreeFingerprint: before }, mirror),
      ).toBe(false);
    });

    it("never writes the index, even for a tracked file only touched", async () => {
      const path = await newWorktree(sha("devTwo"));
      await pick(path, [sha("first")]);
      const later = new Date(Date.now() + 60_000);
      await utimes(join(path, "a.txt"), later, later);
      const index = await runGit(["rev-parse", "--path-format=absolute", "--git-path", "index"], {
        cwd: path,
      });
      const before = await readFile(index);

      await fingerprint(path);

      expect((await readFile(index)).equals(before)).toBe(true);
    });

    it.each(["--assume-unchanged", "--skip-worktree"])(
      "counts an entry marked %s as changed, as its edits are hidden",
      async (flag) => {
        const path = await conflictedWorktree();
        const before = await fingerprint(path);

        await inWorktree(path, ["update-index", flag, "a.txt"]);

        await expect(fingerprint(path)).rejects.toBeInstanceOf(WorktreeHidesChangesError);
        expect(
          await isKeptWorktreeUnchanged(
            { worktreePath: path, worktreeFingerprint: before },
            mirror,
          ),
        ).toBe(false);
      },
    );

    // Skipped on Windows: POSIX file modes and symbolic links.
    it.skipIf(process.platform === "win32")(
      "reads differently when an untracked file's mode or a symlink's target changes",
      async () => {
        const path = await conflictedWorktree();
        await writeFile(join(path, "run.sh"), "echo\n", { mode: 0o644 });
        await symlink("a.txt", join(path, "link"));
        const before = await fingerprint(path);

        await chmod(join(path, "run.sh"), 0o755);
        const afterMode = await fingerprint(path);
        await rm(join(path, "link"));
        await symlink("shared.txt", join(path, "link"));

        expect(afterMode).not.toBe(before);
        expect(await fingerprint(path)).not.toBe(afterMode);
      },
    );

    // Skipped on Windows: a #!/bin/sh fsmonitor script.
    it.skipIf(process.platform === "win32")(
      "never runs an fsmonitor command planted in the mirror's config",
      async () => {
        const marker = join(workspace, "fsmonitor-ran");
        const script = join(workspace, "fsmonitor.sh");
        await writeFile(script, `#!/bin/sh\necho ran >> "${marker}"\nexit 1\n`, { mode: 0o755 });
        const path = await newWorktree(sha("devTwo"));
        await runGit([`--git-dir=${mirror}`, "config", "core.fsmonitor", script]);

        await pick(path, [sha("first")]);
        await fingerprint(path);
        expect(await exists(marker)).toBe(false);

        // The planted command does run when git isn't told otherwise, so the check above means something.
        await runGit(["status", "--porcelain"], { cwd: path });
        expect(await exists(marker)).toBe(true);
      },
    );
  });
});
