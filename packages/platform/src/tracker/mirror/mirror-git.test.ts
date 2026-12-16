import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";

import { gitSupportsReftable } from "../git/installation.js";
import { GitError, runGit } from "../git/run.js";
import { compareVersions, parseGitVersion } from "../git/version.js";

import { MirrorError } from "./mirror-errors.js";
import {
  ConfiguredCommandError,
  createMirror,
  deleteMirror,
  fetchMirror,
  fetchMirrorPullRequestHead,
  getMirrorCommitParentCount,
  getMirrorRemote,
  hasMirrorCommit,
  isMirrorHealthy,
  listMirrorBranches,
  MIRROR_FETCH_REFSPEC,
  mirrorPath,
  mirrorRefFormat,
  MirrorRemoteMismatchError,
  NO_HOOKS_ARGS,
  readMirrorBranchSha,
  runHookFreeGit,
  setMirrorRemote,
  updateMirrorCommitter,
  withHookCheckScope,
} from "./mirror-git.js";
import type { RefFormat } from "./mirror-git.js";

const exists = async (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

const reftableAvailable = await gitSupportsReftable();

// macOS and Windows temp folders ignore case by default, so the fixture remote (files refs) can't
// hold two branch names that differ only in case.
const tempFoldersKeepCase = await (async () => {
  const probe = await mkdtemp(join(tmpdir(), "tracker-case-"));
  try {
    await writeFile(join(probe, "Case"), "");
    return !(await exists(join(probe, "case")));
  } finally {
    await rm(probe, { recursive: true, force: true });
  }
})();

const findRealGit = async (): Promise<string> => {
  const candidates = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((directory) => directory !== "")
    .map((directory) => join(directory, "git"));
  const found = await Promise.all(candidates.map(exists));
  const realGit = candidates[found.indexOf(true)];
  if (realGit === undefined) {
    throw new Error("git not found on PATH");
  }
  return realGit;
};

const refFormatOf = (path: string) =>
  runGit([`--git-dir=${path}`, "rev-parse", "--show-ref-format"]);

const packCount = async (path: string) =>
  (await readdir(join(path, "objects", "pack"))).filter((name) => name.endsWith(".pack")).length;

describe("mirror git operations", () => {
  let fixture: FixtureRepo;
  const tips: Record<string, string> = {};
  let workspace: string;
  let mirrorsRoot: string;
  let remote: string;

  const remoteGit = (args: readonly string[]) => runGit([`--git-dir=${remote}`, ...args]);

  const newMirror = async (id = "repo-1", remoteUrl = remote, refFormat?: RefFormat) => {
    const path = mirrorPath(mirrorsRoot, id);
    await createMirror({
      path,
      remoteUrl,
      refFormat,
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });
    return path;
  };

  const fetchOnce = (path: string) => fetchMirror({ path, timeoutMilliseconds: 60_000 });

  const byName = async (path: string) =>
    Object.fromEntries((await listMirrorBranches(path)).map((branch) => [branch.name, branch]));

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    tips.master = await fixture.commit("initial", { "README.md": "hello\n" });
    await fixture.git(["tag", "v1.0.0"]);
    await fixture.git(["tag", "-a", "-m", "annotated", "v1.0.1"]);
    await fixture.branch("dev");
    tips.dev = await fixture.commit("dev work", { "dev.txt": "dev\n" });
    await fixture.branch("feature/login-page");
    tips["feature/login-page"] = await fixture.commit("login", { "login.txt": "login\n" });
    await fixture.checkout("master");
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-mirror-test-"));
    mirrorsRoot = join(workspace, "data", "mirrors");
    remote = join(workspace, "remote.git");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  describe("mirrorPath", () => {
    // Skipped on Windows: POSIX path separators.
    it.skipIf(process.platform === "win32")("puts the mirror at <root>/<id>.git", () => {
      expect(mirrorPath("/data/mirrors", "abc-123")).toBe("/data/mirrors/abc-123.git");
    });

    it.each(["", ".", "..", ".hidden", "a/b", "a\\b", "a..b", "../escape", "nul\0byte"])(
      "rejects the unsafe id %j",
      (id) => {
        expect(() => mirrorPath("/data/mirrors", id)).toThrow(/Unsafe repository id/u);
      },
    );
  });

  describe("createMirror", () => {
    it("makes a bare repo whose own config holds the remote, refspec and committer", async () => {
      const path = await newMirror();
      const config = (key: string) => runGit([`--git-dir=${path}`, "config", "--get", key]);

      expect(await runGit([`--git-dir=${path}`, "rev-parse", "--is-bare-repository"])).toBe("true");
      expect(await config("remote.origin.url")).toBe(remote);
      expect(await config("remote.origin.fetch")).toBe(MIRROR_FETCH_REFSPEC);
      expect(await config("remote.origin.tagOpt")).toBe("--no-tags");
      expect(await config("user.name")).toBe("Tracker Bot");
      expect(await config("user.email")).toBe("bot@tracker.test");
      // Read from the file itself, not through any global config.
      const file = await readFile(join(path, "config"), "utf8");
      expect(file).toContain("bot@tracker.test");
      expect(file).toContain(MIRROR_FETCH_REFSPEC);
    });

    // Skipped on Windows: POSIX file modes.
    it.skipIf(process.platform === "win32")(
      "creates the parent directory private to the user",
      async () => {
        await newMirror();
        expect((await stat(mirrorsRoot)).mode & 0o777).toBe(0o700);
      },
    );

    it("fails if the path already exists and leaves it alone", async () => {
      const path = mirrorPath(mirrorsRoot, "repo-1");
      await mkdir(path, { recursive: true });
      await writeFile(join(path, "keep.txt"), "mine");

      await expect(newMirror()).rejects.toMatchObject({ code: "EEXIST" });
      expect(await readFile(join(path, "keep.txt"), "utf8")).toBe("mine");
    });

    // Skipped on Windows: POSIX file modes.
    it.skipIf(process.platform === "win32")(
      "tightens an existing mirrors root to 0700 but leaves its parent alone",
      async () => {
        await mkdir(mirrorsRoot, { recursive: true });
        await chmod(mirrorsRoot, 0o755);
        await chmod(join(workspace, "data"), 0o755);

        await newMirror();

        expect((await stat(mirrorsRoot)).mode & 0o777).toBe(0o700);
        expect((await stat(join(workspace, "data"))).mode & 0o777).toBe(0o755);
      },
    );

    // Skipped on Windows: a #!/bin/sh fake git on PATH.
    it.skipIf(process.platform === "win32")(
      "removes the mirror directory when git fails after init",
      async () => {
        // A `git` first on PATH that fails the refspec step and runs the real git otherwise.
        const fakeBin = join(workspace, "bin");
        await mkdir(fakeBin);
        const script = join(fakeBin, "git");
        await writeFile(
          script,
          `#!/bin/sh\ncase "$*" in *remote.origin.fetch*) echo 'error: injected' >&2; exit 1;; esac\nexec '${await findRealGit()}' "$@"\n`,
        );
        await chmod(script, 0o755);
        const originalPath = process.env.PATH;
        process.env.PATH = `${fakeBin}${delimiter}${originalPath ?? ""}`;
        try {
          await expect(newMirror()).rejects.toThrow(/injected/u);
        } finally {
          process.env.PATH = originalPath;
        }

        expect(await exists(mirrorPath(mirrorsRoot, "repo-1"))).toBe(false);
        expect(await exists(mirrorsRoot)).toBe(true);
      },
    );

    it("picks reftable only where git supports it and the OS isn't Windows", () => {
      expect(mirrorRefFormat("linux", true)).toBe("reftable");
      expect(mirrorRefFormat("darwin", true)).toBe("reftable");
      expect(mirrorRefFormat("win32", true)).toBe("files");
      expect(mirrorRefFormat("linux", false)).toBe("files");
    });

    // Git for Windows can't add a worktree to a reftable repo ("reftable: transaction failure: I/O
    // error"), and every write action works in one.
    it("creates a files mirror on Windows even where git supports reftable", async () => {
      const path = join(mirrorsRoot, "repo-win.git");
      await createMirror({
        path,
        remoteUrl: remote,
        committerName: "Tracker",
        committerEmail: "tracker@example.com",
        platform: "win32",
      });
      expect(await refFormatOf(path)).toBe("files");
    });

    it.skipIf(!reftableAvailable)("defaults to reftable when git supports it", async () => {
      const path = await newMirror();
      expect(await refFormatOf(path)).toBe("reftable");
      expect(await runGit([`--git-dir=${path}`, "config", "--get", "extensions.refstorage"])).toBe(
        "reftable",
      );
    });

    describe("ignores inherited variables that change how git creates repos", () => {
      // createMirror runs git with process.env, so set the variable there for the call only.
      const withInherited = async <T>(name: string, value: string, run: () => Promise<T>) => {
        const original = process.env[name];
        process.env[name] = value;
        try {
          return await run();
        } finally {
          if (original === undefined) {
            delete process.env[name];
          } else {
            process.env[name] = original;
          }
        }
      };

      it.skipIf(!reftableAvailable)("GIT_DEFAULT_REF_FORMAT", async () => {
        const path = await withInherited("GIT_DEFAULT_REF_FORMAT", "reftable", () =>
          newMirror("repo-1", remote, "files"),
        );
        expect(await refFormatOf(path)).toBe("files");
      });

      it("GIT_DEFAULT_HASH", async () => {
        const path = await withInherited("GIT_DEFAULT_HASH", "sha256", () => newMirror());
        expect(await runGit([`--git-dir=${path}`, "rev-parse", "--show-object-format"])).toBe(
          "sha1",
        );
      });

      it("GIT_TEMPLATE_DIR", async () => {
        const template = join(workspace, "template");
        await mkdir(join(template, "hooks"), { recursive: true });
        await writeFile(join(template, "hooks", "post-fetch-injected"), "#!/bin/sh\nexit 0\n", {
          mode: 0o755,
        });

        const path = await withInherited("GIT_TEMPLATE_DIR", template, () => newMirror());
        expect(await exists(join(path, "hooks", "post-fetch-injected"))).toBe(false);
      });
    });

    it("turns off auto maintenance and detached gc in the mirror config", async () => {
      const path = await newMirror();
      const config = (key: string) => runGit([`--git-dir=${path}`, "config", "--get", key]);
      expect(await config("maintenance.auto")).toBe("false");
      expect(await config("gc.autoDetach")).toBe("false");
    });
  });

  describe("isMirrorHealthy", () => {
    it("is true for a created mirror, before and after a fetch", async () => {
      const path = await newMirror();
      expect(await isMirrorHealthy(path)).toBe(true);
      await fetchOnce(path);
      expect(await isMirrorHealthy(path)).toBe(true);
    });

    it("is false for a missing path or an empty directory", async () => {
      const path = mirrorPath(mirrorsRoot, "repo-1");
      expect(await isMirrorHealthy(path)).toBe(false);
      await mkdir(path, { recursive: true });
      expect(await isMirrorHealthy(path)).toBe(false);
    });

    it("is false for a repo without a config file", async () => {
      const path = await newMirror();
      await rm(join(path, "config"));
      expect(await isMirrorHealthy(path)).toBe(false);
    });

    it("is false without the remote url or with another refspec", async () => {
      const noUrl = await newMirror("no-url");
      await runGit([`--git-dir=${noUrl}`, "config", "--unset", "remote.origin.url"]);
      expect(await isMirrorHealthy(noUrl)).toBe(false);

      const otherRefspec = await newMirror("other-refspec");
      await runGit([
        `--git-dir=${otherRefspec}`,
        "config",
        "--add",
        "remote.origin.fetch",
        "+refs/tags/*:refs/tags/*",
      ]);
      expect(await isMirrorHealthy(otherRefspec)).toBe(false);
    });
  });

  describe("ref formats", () => {
    const formats: Array<{ format: RefFormat; available: boolean }> = [
      { format: "files", available: true },
      { format: "reftable", available: reftableAvailable },
    ];

    for (const { format, available } of formats) {
      it.skipIf(!available)(`creates, fetches and lists a ${format} mirror`, async () => {
        const path = await newMirror("repo-1", remote, format);
        expect(await refFormatOf(path)).toBe(format);

        expect(await fetchOnce(path)).toEqual({ branchCount: 3 });
        const branches = await byName(path);
        expect(Object.keys(branches).sort()).toEqual(["dev", "feature/login-page", "master"]);
        expect(branches.dev?.sha).toBe(tips.dev);
        expect(await isMirrorHealthy(path)).toBe(true);
      });
    }

    // Skipped where temp folders ignore case (macOS, Windows): the remote can't hold both names.
    it.skipIf(!reftableAvailable || !tempFoldersKeepCase)(
      "keeps branches whose names differ only in case in a reftable mirror",
      async () => {
        await remoteGit(["branch", "Hotfix/a", tips.master ?? ""]);
        await remoteGit(["branch", "hotfix/a", tips.dev ?? ""]);
        const path = await newMirror("repo-1", remote, "reftable");

        await fetchOnce(path);

        const branches = await byName(path);
        expect(branches["Hotfix/a"]?.sha).toBe(tips.master);
        expect(branches["hotfix/a"]?.sha).toBe(tips.dev);
      },
    );
  });

  describe("fetchMirror", () => {
    it("runs none of the mirror's hooks, for branches or a PR head", async () => {
      const path = await newMirror();
      const marker = join(workspace, "hook-ran");
      await mkdir(join(path, "hooks"), { recursive: true });
      for (const name of ["reference-transaction", "post-checkout", "pre-auto-gc"]) {
        const hook = join(path, "hooks", name);
        await writeFile(hook, `#!/bin/sh\necho ${name} >> "${marker}"\nexit 0\n`);
        await chmod(hook, 0o755);
      }
      await remoteGit(["update-ref", "refs/pull/7/head", tips.dev ?? ""]);

      expect(await fetchOnce(path)).toEqual({ branchCount: 3 });
      await fetchMirrorPullRequestHead({ path, number: 7, timeoutMilliseconds: 60_000 });
      expect(await exists(marker)).toBe(false);

      // The planted hook does run when git isn't told otherwise, so the check above means something.
      await runGit([`--git-dir=${path}`, "update-ref", "refs/heads/hook-check", tips.dev ?? ""]);
      expect(await exists(marker)).toBe(true);
    });

    it("runs no hook named in config under NO_HOOKS_ARGS, which core.hooksPath alone misses", async () => {
      const path = await newMirror();
      await fetchOnce(path);
      const marker = join(workspace, "config-hook-ran");
      await runGit([`--git-dir=${path}`, "config", "hook.planted.event", "reference-transaction"]);
      // git appends the hook's arguments; `true` takes them, so nothing else is touched.
      await runGit([
        `--git-dir=${path}`,
        "config",
        "hook.planted.command",
        `touch "${marker}"; true`,
      ]);

      await runGit(
        [`--git-dir=${path}`, ...NO_HOOKS_ARGS, "update-ref", "refs/heads/quiet", tips.dev ?? ""],
        { cwd: workspace },
      );
      expect(await exists(marker)).toBe(false);

      // Only the hooks path turned off: a git that knows config hooks still runs it.
      await runGit(
        [
          `--git-dir=${path}`,
          "-c",
          "core.hooksPath=/dev/null",
          "update-ref",
          "refs/heads/loud",
          tips.dev ?? "",
        ],
        { cwd: workspace },
      );
      const version = parseGitVersion(await runGit(["--version"]));
      const knowsConfigHooks = version !== null && compareVersions(version, "2.54.0") >= 0;
      expect(await exists(marker)).toBe(knowsConfigHooks);
    });

    it.each([
      ["remote.origin.uploadpack", (marker: string) => `touch "${marker}"; git-upload-pack`],
      ["url./nowhere.git.insteadOf", () => "/"],
      ["remote.origin.proxy", () => "http://127.0.0.1:9"],
      ["core.gitProxy", (marker: string) => `touch "${marker}"`],
      ["credential.helper", (marker: string) => `!touch "${marker}"`],
      ["protocol.ext.allow", () => "always"],
      ["hook.planted.command", (marker: string) => `touch "${marker}"; true`],
    ])("refuses to fetch while the mirror config sets %s", async (key, value) => {
      const path = await newMirror();
      const marker = join(workspace, "config-ran");
      await runGit([`--git-dir=${path}`, "config", key, value(marker)]);
      await remoteGit(["update-ref", "refs/pull/7/head", tips.dev ?? ""]);

      await expect(fetchOnce(path)).rejects.toBeInstanceOf(ConfiguredCommandError);
      await expect(
        fetchMirrorPullRequestHead({ path, number: 7, timeoutMilliseconds: 60_000 }),
      ).rejects.toBeInstanceOf(ConfiguredCommandError);
      expect(await listMirrorBranches(path)).toEqual([]);
      expect(await exists(marker)).toBe(false);
    });

    it("a planted uploadpack does run when not refused, so the refusal above means something", async () => {
      const path = await newMirror();
      const marker = join(workspace, "config-ran");
      await runGit([
        `--git-dir=${path}`,
        "-c",
        `remote.origin.uploadpack=touch "${marker}"; git-upload-pack`,
        "fetch",
        "--quiet",
        "origin",
      ]);
      expect(await exists(marker)).toBe(true);
    });

    it("refuses to fetch from a mirror with a second or unexpected remote URL", async () => {
      const path = await newMirror();
      const decoy = join(workspace, "decoy.git");
      await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, decoy]);

      await expect(
        fetchMirror({ path, timeoutMilliseconds: 60_000, remoteUrl: decoy }),
      ).rejects.toBeInstanceOf(MirrorRemoteMismatchError);
      await runGit([`--git-dir=${path}`, "config", "--add", "remote.origin.url", decoy]);
      await expect(fetchOnce(path)).rejects.toBeInstanceOf(MirrorRemoteMismatchError);
      await expect(
        fetchMirror({ path, timeoutMilliseconds: 60_000, remoteUrl: remote }),
      ).rejects.toBeInstanceOf(MirrorRemoteMismatchError);
      await expect(
        fetchMirrorPullRequestHead({ path, number: 7, timeoutMilliseconds: 60_000 }),
      ).rejects.toBeInstanceOf(MirrorRemoteMismatchError);
      expect(await listMirrorBranches(path)).toEqual([]);

      await runGit([
        `--git-dir=${path}`,
        "config",
        "--fixed-value",
        "--unset",
        "remote.origin.url",
        decoy,
      ]);
      expect(await fetchMirror({ path, timeoutMilliseconds: 60_000, remoteUrl: remote })).toEqual({
        branchCount: 3,
      });
    });

    it("mirrors every branch with its tip SHA and ISO committer time", async () => {
      const path = await newMirror();
      const result = await fetchOnce(path);

      expect(result).toEqual({ branchCount: 3 });
      const branches = await listMirrorBranches(path);
      expect(branches.map((branch) => branch.name).sort()).toEqual([
        "dev",
        "feature/login-page",
        "master",
      ]);
      const committedDates = await Promise.all(
        branches.map((branch) => fixture.git(["log", "-1", "--format=%cI", branch.name])),
      );
      for (const [i, branch] of branches.entries()) {
        expect(branch.sha).toBe(tips[branch.name]);
        expect(branch.committedAt).toBe(new Date(committedDates[i] ?? "").toISOString());
        expect(branch.committedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u);
        expect(branch.authorName).toBe("Fixture Dev");
      }
    });

    it("gives the tip commit author name, spaces kept", async () => {
      const origin = await createFixtureRepo();
      try {
        await origin.commit(
          "initial",
          { "README.md": "hello\n" },
          {
            name: "Jane Q. Roe",
            email: "jane@fixture.test",
          },
        );
        const path = await newMirror("author-name", origin.dir);

        await fetchOnce(path);

        expect((await byName(path)).master?.authorName).toBe("Jane Q. Roe");
      } finally {
        await origin.dispose();
      }
    });

    it.each([
      [
        "nul-author",
        "author A\0B <a@fixture.test> 1767258000 +0000\ncommitter C <c@fixture.test> 1767261600 +0000",
      ],
      ["no-committer", "author A <a@fixture.test> 1767258000 +0000"],
      [
        "past-javascript-dates",
        "author A <a@fixture.test> 1767258000 +0000\ncommitter C <c@fixture.test> 253402300800 +0000",
      ],
    ])("reports a branch tip with an unreadable date as the epoch: %s", async (name, people) => {
      const origin = await createFixtureRepo();
      try {
        const root = await origin.commit("initial", { "README.md": "hello\n" });
        const tree = await origin.git(["rev-parse", `${root}^{tree}`]);
        const file = join(origin.dir, "raw-commit");
        await writeFile(file, `tree ${tree}\n${people}\n\nodd commit\n`);
        const odd = await origin.git(["hash-object", "-t", "commit", "-w", "--literally", file]);
        await origin.git(["update-ref", "refs/heads/odd", odd]);
        const path = await newMirror(`odd-date-${name}`, origin.dir);

        await expect(fetchOnce(path)).resolves.toEqual({ branchCount: 2 });

        const branches = await byName(path);
        expect(branches.odd).toMatchObject({
          name: "odd",
          sha: odd,
          committedAt: "1970-01-01T00:00:00.000Z",
        });
        expect(branches.master?.committedAt).not.toBe("1970-01-01T00:00:00.000Z");
      } finally {
        await origin.dispose();
      }
    });

    it.each([
      [
        "nul-author",
        "author A\0B <a@fixture.test> 1767258000 +0000\ncommitter C <c@fixture.test> 1767261600 +0000",
        null,
      ],
      ["no-author", "committer C <c@fixture.test> 1767261600 +0000", null],
      [
        "blank-author",
        "author    <a@fixture.test> 1767258000 +0000\ncommitter C <c@fixture.test> 1767261600 +0000",
        null,
      ],
      ["no-committer", "author A <a@fixture.test> 1767258000 +0000", "A"],
    ])("reports a tip with an unreadable author name as null: %s", async (name, people, author) => {
      const origin = await createFixtureRepo();
      try {
        const root = await origin.commit("initial", { "README.md": "hello\n" });
        const tree = await origin.git(["rev-parse", `${root}^{tree}`]);
        const file = join(origin.dir, "raw-commit");
        await writeFile(file, `tree ${tree}\n${people}\n\nodd commit\n`);
        const odd = await origin.git(["hash-object", "-t", "commit", "-w", "--literally", file]);
        await origin.git(["update-ref", "refs/heads/odd", odd]);
        const path = await newMirror(`odd-author-${name}`, origin.dir);

        await expect(fetchOnce(path)).resolves.toEqual({ branchCount: 2 });

        const branches = await byName(path);
        expect(branches.odd).toMatchObject({ name: "odd", sha: odd, authorName: author });
        expect(branches.master?.authorName).toBe("Fixture Dev");
      } finally {
        await origin.dispose();
      }
    });

    it("never fetches tags, even when the remote has them", async () => {
      const path = await newMirror();
      expect(await remoteGit(["tag", "--list"])).not.toBe("");

      await fetchOnce(path);

      expect(await runGit([`--git-dir=${path}`, "for-each-ref", "refs/tags"])).toBe("");
      // Only branches: no remote-tracking refs, no remote HEAD.
      const refs = await runGit([`--git-dir=${path}`, "for-each-ref", "--format=%(refname)"]);
      expect(refs.split("\n").every((ref) => ref.startsWith("refs/heads/"))).toBe(true);
    });

    it("picks up new and moved branches and prunes deleted ones on the next fetch", async () => {
      const path = await newMirror();
      await fetchOnce(path);

      await remoteGit(["branch", "hotfix/urgent", tips.dev ?? ""]);
      await remoteGit(["update-ref", "refs/heads/master", tips["feature/login-page"] ?? ""]);
      await remoteGit(["branch", "-D", "dev"]);
      const result = await fetchOnce(path);

      const branches = await byName(path);
      expect(result.branchCount).toBe(3);
      expect(Object.keys(branches).sort()).toEqual([
        "feature/login-page",
        "hotfix/urgent",
        "master",
      ]);
      expect(branches["hotfix/urgent"]?.sha).toBe(tips.dev);
      expect(branches.master?.sha).toBe(tips["feature/login-page"]);
    });

    it("throws a failed MirrorError with the git details when the remote is missing", async () => {
      const path = await newMirror("repo-1", join(workspace, "no-such-remote.git"));
      const failure = await fetchOnce(path).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(MirrorError);
      expect((failure as MirrorError).kind).toBe("failed");
      expect((failure as MirrorError).gitError).toBeInstanceOf(GitError);
      expect((failure as MirrorError).gitError.stderr).not.toBe("");
    });

    it("succeeds with no branches on an empty remote", async () => {
      const empty = join(workspace, "empty.git");
      await runGit(["init", "--quiet", "--bare", "--", empty]);
      const path = await newMirror("repo-1", empty);

      expect(await fetchOnce(path)).toEqual({ branchCount: 0 });
      expect(await listMirrorBranches(path)).toEqual([]);
    });

    it("never fetches pull request or notes refs", async () => {
      await remoteGit(["update-ref", "refs/pull/1/head", tips.dev ?? ""]);
      await remoteGit(["update-ref", "refs/notes/commits", tips.master ?? ""]);
      const path = await newMirror();

      expect(await fetchOnce(path)).toEqual({ branchCount: 3 });

      const refs = await runGit([`--git-dir=${path}`, "for-each-ref", "--format=%(refname)"]);
      expect(refs.split("\n").sort()).toEqual([
        "refs/heads/dev",
        "refs/heads/feature/login-page",
        "refs/heads/master",
      ]);
    });

    it("follows a force-pushed (non-fast-forward) branch", async () => {
      const path = await newMirror();
      await fetchOnce(path);
      expect((await byName(path)).dev?.sha).toBe(tips.dev);

      // dev is ahead of master, so moving it back to master is not a fast-forward.
      await remoteGit(["update-ref", "refs/heads/dev", tips.master ?? ""]);
      await fetchOnce(path);

      expect((await byName(path)).dev?.sha).toBe(tips.master);
    });

    // Ten git runs plus a real gc. On a timeout Vitest cleans up while that git still writes (ENOTEMPTY).
    it("runs no auto gc after the fetch, even when the config asks for one", {
      timeout: 30_000,
    }, async () => {
      // One append instead of six `git config` runs; git takes the last value, so these win.
      // autoDetach false keeps the control's gc in the foreground, so nothing writes after cleanup.
      const forceGc = (path: string) =>
        appendFile(
          join(path, "config"),
          [
            "[maintenance]",
            "\tauto = true",
            "\tstrategy = gc",
            "\tautoDetach = false",
            '[maintenance "gc"]',
            "\tenabled = true",
            "[gc]",
            "\tautoPackLimit = 1",
            // Keep every fetch as its own pack, so two fetches leave two packs.
            "[fetch]",
            "\tunpackLimit = 1",
            "",
          ].join("\n"),
        );
      const addRemoteCommit = async () => {
        const commit = await remoteGit([
          "-c",
          "user.name=Remote",
          "-c",
          "user.email=remote@example.test",
          "commit-tree",
          `${tips.master ?? ""}^{tree}`,
          "-p",
          tips.master ?? "",
          "-m",
          "new",
        ]);
        await remoteGit(["update-ref", "refs/heads/master", commit]);
      };
      const mirror = await newMirror("mirror");
      const control = await newMirror("control");
      await forceGc(mirror);
      await forceGc(control);

      await fetchOnce(mirror);
      await runGit([`--git-dir=${control}`, "fetch", "--quiet", "origin"]);
      await addRemoteCommit();
      await fetchOnce(mirror);
      await runGit([`--git-dir=${control}`, "fetch", "--quiet", "origin"]);

      // Control: a plain fetch with this config repacks into one pack.
      expect(await packCount(control)).toBe(1);
      expect(await packCount(mirror)).toBe(2);
    });

    it("ignores the user's global git config", async () => {
      const home = join(workspace, "home");
      await mkdir(home);
      const userConfig = join(home, ".gitconfig");
      await writeFile(
        userConfig,
        `[url "${join(workspace, "elsewhere.git")}"]\n\tinsteadOf = ${remote}\n`,
      );
      // Control: the rule would redirect the fetch if git read it.
      await expect(
        runGit(["ls-remote", "--", remote], { globalConfig: userConfig }),
      ).rejects.toBeInstanceOf(GitError);

      const path = await newMirror();
      const result = await fetchMirror({
        path,
        timeoutMilliseconds: 60_000,
        baseEnvironment: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") },
      });
      expect(result.branchCount).toBe(3);
    });

    // Skipped on Windows: #!/bin/sh fake ssh and process groups.
    describe.skipIf(process.platform === "win32")("over ssh", () => {
      let fakeBin: string;
      let sshLog: string;

      // A fake `ssh` first on PATH: no real ssh runs, and we see how git called it.
      const fakeSsh = async (body: string) => {
        fakeBin = join(workspace, "bin");
        sshLog = join(workspace, "ssh-args.txt");
        await mkdir(fakeBin);
        const script = join(fakeBin, "ssh");
        await writeFile(script, `#!/bin/sh\necho "$@" > '${sshLog}'\n${body}\n`);
        await chmod(script, 0o755);
        return { ...process.env, PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ""}` };
      };

      it("runs ssh in batch mode so it can never prompt", async () => {
        const baseEnvironment = await fakeSsh("exit 255");
        const path = await newMirror("repo-1", "git@github.example:owner/name.git");

        await expect(
          fetchMirror({ path, timeoutMilliseconds: 60_000, baseEnvironment }),
        ).rejects.toMatchObject({ kind: "failed" });
        const args = await readFile(sshLog, "utf8");
        expect(args).toContain("BatchMode=yes");
        expect(args).toContain("ConnectTimeout=10");
        expect(args).toContain("git@github.example");
      });

      it("stops a hanging fetch at the timeout", async () => {
        const baseEnvironment = await fakeSsh("sleep 30");
        const path = await newMirror("repo-1", "git@github.example:owner/name.git");

        const failure = await fetchMirror({ path, timeoutMilliseconds: 500, baseEnvironment }).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(MirrorError);
        expect((failure as MirrorError).kind).toBe("timeout");
        expect((failure as MirrorError).gitError.timedOut).toBe(true);
      });
    });
  });

  describe("config hooks", () => {
    // git appends the hook's arguments; `true` takes them, so a hook only ever writes the marker.
    const plantHook = async (directory: string[], event: string, marker: string) => {
      await runGit([...directory, "config", "hook.planted.event", event]);
      await runGit([...directory, "config", "hook.planted.command", `touch "${marker}"; true`]);
    };
    const knowsConfigHooks = async () => {
      const version = parseGitVersion(await runGit(["--version"]));
      return version !== null && compareVersions(version, "2.54.0") >= 0;
    };

    it.each([
      "post-index-change",
      "pre-merge-commit",
      "applypatch-msg",
      "pre-applypatch",
      "post-applypatch",
      "push-to-checkout",
      "reference-transaction",
    ])("turns off config hooks for %s", (event) => {
      expect(NO_HOOKS_ARGS).toContain(`hook.${event}.enabled=false`);
    });

    it.each([
      ["post-index-change", ["read-tree", "HEAD"]],
      ["pre-merge-commit", ["merge", "--no-ff", "--no-edit", "--quiet", "side"]],
    ])("runs no config hook for %s under NO_HOOKS_ARGS", async (event, args) => {
      const repo = join(workspace, "plain");
      await runGit(["init", "--quiet", "--initial-branch=master", repo]);
      const inRepo = (gitArgs: readonly string[]) =>
        runGit(["-c", "user.name=T", "-c", "user.email=t@t.test", ...gitArgs], { cwd: repo });
      await writeFile(join(repo, "a.txt"), "a\n");
      await inRepo(["add", "a.txt"]);
      await inRepo(["commit", "--quiet", "-m", "one"]);
      await inRepo(["switch", "--quiet", "-c", "side"]);
      await writeFile(join(repo, "b.txt"), "b\n");
      await inRepo(["add", "b.txt"]);
      await inRepo(["commit", "--quiet", "-m", "two"]);
      await inRepo(["switch", "--quiet", "master"]);
      const marker = join(workspace, `${event}-ran`);
      await plantHook([`--git-dir=${join(repo, ".git")}`], event, marker);

      await inRepo([...NO_HOOKS_ARGS, ...args]);
      expect(await exists(marker)).toBe(false);

      // Without the args, a git that knows config hooks runs it, so the check above means something.
      await inRepo(["reset", "--quiet", "--hard", "master@{1}"]).catch(() => undefined);
      await inRepo(["-c", "core.hooksPath=/dev/null", ...args]);
      expect(await exists(marker)).toBe(await knowsConfigHooks());
    });

    it("refuses an update-ref no other check came before, when a config hook is planted", async () => {
      const path = await newMirror();
      await fetchOnce(path);
      const marker = join(workspace, "config-hook-ran");
      await plantHook([`--git-dir=${path}`], "reference-transaction", marker);

      await expect(
        runHookFreeGit([
          `--git-dir=${path}`,
          ...NO_HOOKS_ARGS,
          "update-ref",
          "refs/heads/planted",
          tips.dev ?? "",
        ]),
      ).rejects.toBeInstanceOf(ConfiguredCommandError);
      expect(await exists(marker)).toBe(false);
      expect(await readMirrorBranchSha(path, "planted")).toBeNull();
    });

    it("refuses a worktree's git call when its mirror's config defines a hook", async () => {
      const path = await newMirror();
      await fetchOnce(path);
      const worktree = join(workspace, "worktree");
      await runGit([
        `--git-dir=${path}`,
        ...NO_HOOKS_ARGS,
        "worktree",
        "add",
        "--quiet",
        "--detach",
        worktree,
        tips.dev ?? "",
      ]);
      const marker = join(workspace, "config-hook-ran");
      await plantHook([`--git-dir=${path}`], "post-index-change", marker);

      await expect(
        runHookFreeGit([...NO_HOOKS_ARGS, "read-tree", "HEAD"], { cwd: worktree }),
      ).rejects.toBeInstanceOf(ConfiguredCommandError);
      expect(await exists(marker)).toBe(false);
    });

    it("reads the config once per scope and again in the next one", async () => {
      const path = await newMirror();
      await fetchOnce(path);
      const marker = join(workspace, "config-hook-ran");
      const updateRef = (name: string) =>
        runHookFreeGit([
          `--git-dir=${path}`,
          ...NO_HOOKS_ARGS,
          "update-ref",
          `refs/heads/${name}`,
          tips.dev ?? "",
        ]);

      await withHookCheckScope(async () => {
        await updateRef("first");
        // Planted mid-scope: this scope already checked, and NO_HOOKS_ARGS still holds the event.
        await plantHook([`--git-dir=${path}`], "reference-transaction", marker);
        await updateRef("second");
      });
      await expect(withHookCheckScope(() => updateRef("third"))).rejects.toBeInstanceOf(
        ConfiguredCommandError,
      );
      expect(await readMirrorBranchSha(path, "third")).toBeNull();
    });
  });

  describe("mirror remote", () => {
    it("reads and changes the remote in the mirror config", async () => {
      const path = await newMirror();
      expect(await getMirrorRemote(path)).toBe(remote);

      await setMirrorRemote(path, "git@github-work:owner/name.git");
      expect(await getMirrorRemote(path)).toBe("git@github-work:owner/name.git");
    });

    it("returns undefined when the mirror has no remote", async () => {
      const path = await newMirror();
      await runGit([`--git-dir=${path}`, "config", "--unset", "remote.origin.url"]);
      expect(await getMirrorRemote(path)).toBeUndefined();
    });
  });

  describe("updateMirrorCommitter", () => {
    const committer = (path: string) =>
      Promise.all(
        ["user.name", "user.email"].map((key) =>
          runGit([`--git-dir=${path}`, "config", "--get", key]),
        ),
      );

    it("changes nothing when the identity already matches", async () => {
      const path = await newMirror();
      expect(await updateMirrorCommitter(path, "Tracker Bot", "bot@tracker.test")).toBe(false);
      expect(await committer(path)).toEqual(["Tracker Bot", "bot@tracker.test"]);
    });

    it("writes a changed name or email, and a missing one", async () => {
      const path = await newMirror();
      expect(await updateMirrorCommitter(path, "New Name", "bot@tracker.test")).toBe(true);
      expect(await committer(path)).toEqual(["New Name", "bot@tracker.test"]);

      await runGit([`--git-dir=${path}`, "config", "--unset", "user.email"]);
      expect(await updateMirrorCommitter(path, "New Name", "new@tracker.test")).toBe(true);
      expect(await committer(path)).toEqual(["New Name", "new@tracker.test"]);
    });
  });

  describe("deleteMirror", () => {
    it("deletes a real mirror", async () => {
      const path = await newMirror();
      await fetchOnce(path);

      await deleteMirror(mirrorsRoot, path);
      expect(await exists(path)).toBe(false);
      expect(await exists(mirrorsRoot)).toBe(true);
    });

    it("does nothing when the mirror is missing", async () => {
      await mkdir(mirrorsRoot, { recursive: true });
      await expect(
        deleteMirror(mirrorsRoot, mirrorPath(mirrorsRoot, "gone")),
      ).resolves.toBeUndefined();
    });

    it("refuses a path outside the mirrors root", async () => {
      await mkdir(mirrorsRoot, { recursive: true });
      const outside = join(workspace, "outside.git");
      await mkdir(outside);

      await expect(deleteMirror(mirrorsRoot, outside)).rejects.toThrow(/Refusing/u);
      await expect(
        deleteMirror(mirrorsRoot, join(mirrorsRoot, "..", "..", "outside.git")),
      ).rejects.toThrow(/Refusing/u);
      expect(await exists(outside)).toBe(true);
    });

    it("refuses a symlink in the root that points outside", async () => {
      await mkdir(mirrorsRoot, { recursive: true });
      const outside = join(workspace, "precious.git");
      await mkdir(outside);
      await writeFile(join(outside, "data.txt"), "keep");
      const link = join(mirrorsRoot, "linked.git");
      await symlink(outside, link);

      await expect(deleteMirror(mirrorsRoot, link)).rejects.toThrow(/symbolic link/u);
      await expect(deleteMirror(mirrorsRoot, `${link}/`)).rejects.toThrow(/symbolic link/u);
      expect(await readFile(join(outside, "data.txt"), "utf8")).toBe("keep");
      expect(await exists(link)).toBe(true);
    });

    it("refuses a trailing-slash symlink to another mirror in the root", async () => {
      const other = await newMirror("other");
      const link = join(mirrorsRoot, "linked.git");
      await symlink(other, link);

      await expect(deleteMirror(mirrorsRoot, `${link}//`)).rejects.toThrow(/symbolic link/u);
      expect(await isMirrorHealthy(other)).toBe(true);
      expect(await exists(link)).toBe(true);
    });

    it.each([
      ["linked.git/.", (root: string) => `${join(root, "linked.git")}/.`],
      ["linked.git/./", (root: string) => `${join(root, "linked.git")}/./`],
      ["sub/../linked.git", (root: string) => `${join(root, "sub")}/../linked.git`],
    ])("refuses %s when linked.git is a symlink to a sibling mirror", async (_name, given) => {
      const other = await newMirror("other");
      await symlink(other, join(mirrorsRoot, "linked.git"));
      await mkdir(join(mirrorsRoot, "sub"));

      await expect(deleteMirror(mirrorsRoot, given(mirrorsRoot))).rejects.toThrow(/symbolic link/u);
      expect(await isMirrorHealthy(other)).toBe(true);
      expect(await exists(join(mirrorsRoot, "linked.git"))).toBe(true);
    });

    it("refuses a path that resolves outside through a symlinked parent", async () => {
      await mkdir(mirrorsRoot, { recursive: true });
      const outsideDir = join(workspace, "elsewhere");
      await mkdir(join(outsideDir, "victim.git"), { recursive: true });
      await symlink(outsideDir, join(mirrorsRoot, "sub"));

      await expect(
        deleteMirror(mirrorsRoot, join(mirrorsRoot, "sub", "victim.git")),
      ).rejects.toThrow(/Refusing/u);
      expect(await exists(join(outsideDir, "victim.git"))).toBe(true);
    });

    it("refuses the mirrors root itself", async () => {
      await newMirror();
      await expect(deleteMirror(mirrorsRoot, mirrorsRoot)).rejects.toThrow(/Refusing/u);
      await expect(deleteMirror(mirrorsRoot, `${mirrorsRoot}/`)).rejects.toThrow(/Refusing/u);
      expect(await exists(mirrorsRoot)).toBe(true);
    });

    it("refuses a directory that is not a .git mirror", async () => {
      await mkdir(join(mirrorsRoot, "notes"), { recursive: true });
      await expect(deleteMirror(mirrorsRoot, join(mirrorsRoot, "notes"))).rejects.toThrow(
        /not a mirror/u,
      );
      expect(await exists(join(mirrorsRoot, "notes"))).toBe(true);
    });
  });

  describe("pull request refs and commit reads", () => {
    let prFixture: FixtureRepo;
    let prRemote: string;
    let mergeSha: string;
    let squashSha: string;
    let forkSha: string;
    let rootSha: string;

    const prRemoteGit = (args: readonly string[]) => runGit([`--git-dir=${prRemote}`, ...args]);
    const refsIn = async (path: string, prefix: string) =>
      (await runGit([`--git-dir=${path}`, "for-each-ref", "--format=%(refname)", prefix]))
        .split("\n")
        .filter((line) => line !== "");

    const newPullRequestMirror = async (refFormat?: RefFormat) => {
      const path = mirrorPath(mirrorsRoot, `pr-${refFormat ?? "default"}`);
      await createMirror({
        path,
        remoteUrl: prRemote,
        refFormat,
        committerName: "Tracker Bot",
        committerEmail: "bot@tracker.test",
      });
      return path;
    };

    beforeAll(async () => {
      prFixture = await createFixtureRepo();
      rootSha = await prFixture.commit("initial", { "README.md": "hello\n" });
      await prFixture.branch("merged-work");
      await prFixture.commit("merged work", { "merged.txt": "merged\n" });
      await prFixture.checkout("master");
      await prFixture.commit("other work", { "other.txt": "other\n" });
      mergeSha = await prFixture.merge("merged-work");
      squashSha = await prFixture.commit("squashed", { "squashed.txt": "squashed\n" });
      await prFixture.branch("fork-work");
      forkSha = await prFixture.commit("fork work", { "fork.txt": "fork\n" });
      await prFixture.checkout("master");
    });

    afterAll(async () => {
      await prFixture.dispose();
    });

    beforeEach(async () => {
      prRemote = join(workspace, "pr-remote.git");
      await runGit(["clone", "--quiet", "--bare", "--", prFixture.dir, prRemote]);
      // Like a fork or a deleted branch: reachable only through the PR ref.
      await prRemoteGit(["update-ref", "refs/pull/7/head", forkSha]);
      await prRemoteGit(["update-ref", "-d", "refs/heads/fork-work"]);
    });

    describe.each([
      { format: "files" as const, available: true },
      { format: "reftable" as const, available: reftableAvailable },
    ])("with $format refs", ({ format, available }) => {
      it.skipIf(!available)(
        "fetches a PR head outside refs/heads, and --prune leaves it there",
        async () => {
          const path = await newPullRequestMirror(format);
          await fetchMirror({ path, timeoutMilliseconds: 60_000 });
          expect(await hasMirrorCommit(path, forkSha)).toBe(false);

          await fetchMirrorPullRequestHead({ path, number: 7, timeoutMilliseconds: 60_000 });

          expect(await hasMirrorCommit(path, forkSha)).toBe(true);
          expect(await refsIn(path, "refs/pull")).toEqual(["refs/pull/7/head"]);
          expect(await refsIn(path, "refs/heads")).not.toContain("refs/heads/fork-work");
          expect((await listMirrorBranches(path)).map((branch) => branch.sha)).not.toContain(
            forkSha,
          );

          // Also when the branch that used to exist goes away and the mirror prunes.
          await prRemoteGit(["update-ref", "-d", "refs/heads/merged-work"]);
          await fetchMirror({ path, timeoutMilliseconds: 60_000 });

          expect(await refsIn(path, "refs/heads")).not.toContain("refs/heads/merged-work");
          expect(await refsIn(path, "refs/pull")).toEqual(["refs/pull/7/head"]);
          expect(await hasMirrorCommit(path, forkSha)).toBe(true);
          expect(await isMirrorHealthy(path)).toBe(true);
        },
      );
    });

    it("moves the local ref when the PR is force-pushed", async () => {
      const path = await newPullRequestMirror();
      await fetchMirrorPullRequestHead({ path, number: 7, timeoutMilliseconds: 60_000 });
      await prRemoteGit(["update-ref", "refs/pull/7/head", squashSha]);

      await fetchMirrorPullRequestHead({ path, number: 7, timeoutMilliseconds: 60_000 });

      expect(await runGit([`--git-dir=${path}`, "rev-parse", "refs/pull/7/head"])).toBe(squashSha);
    });

    it("doesn't bring tags along", async () => {
      await prRemoteGit(["tag", "v9", forkSha]);
      const path = await newPullRequestMirror();

      await fetchMirrorPullRequestHead({ path, number: 7, timeoutMilliseconds: 60_000 });

      expect(await refsIn(path, "refs/tags")).toEqual([]);
    });

    it("throws a MirrorError when the remote has no such PR ref", async () => {
      const path = await newPullRequestMirror();
      await expect(
        fetchMirrorPullRequestHead({ path, number: 999, timeoutMilliseconds: 60_000 }),
      ).rejects.toBeInstanceOf(MirrorError);
    });

    it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
      "refuses the PR number %s without running git",
      async (number) => {
        const path = join(workspace, "does-not-exist.git");
        await expect(
          fetchMirrorPullRequestHead({ path, number, timeoutMilliseconds: 60_000 }),
        ).rejects.toThrow(/Invalid PR number/u);
      },
    );

    it("tells whether a commit exists", async () => {
      const path = await newPullRequestMirror();
      await fetchMirror({ path, timeoutMilliseconds: 60_000 });

      expect(await hasMirrorCommit(path, squashSha)).toBe(true);
      expect(await hasMirrorCommit(path, "f".repeat(40))).toBe(false);
    });

    it("says no for an object that is not a commit", async () => {
      const path = await newPullRequestMirror();
      await fetchMirror({ path, timeoutMilliseconds: 60_000 });
      const tree = await runGit([`--git-dir=${path}`, "rev-parse", `${squashSha}^{tree}`]);

      expect(await hasMirrorCommit(path, tree)).toBe(false);
    });

    it.each(["HEAD", "master", "--all", "abc", `${"a".repeat(40)}^`, ""])(
      "refuses %j as a commit SHA",
      async (sha) => {
        const path = await newPullRequestMirror();
        await expect(hasMirrorCommit(path, sha)).rejects.toThrow(/commit SHA/u);
        await expect(getMirrorCommitParentCount(path, sha)).rejects.toThrow(/commit SHA/u);
      },
    );

    it("throws instead of saying no when the path is not a repo", async () => {
      await expect(
        hasMirrorCommit(join(workspace, "does-not-exist.git"), squashSha),
      ).rejects.toBeInstanceOf(GitError);
    });

    it("reads parent counts", async () => {
      const path = await newPullRequestMirror();
      await fetchMirror({ path, timeoutMilliseconds: 60_000 });

      expect(await getMirrorCommitParentCount(path, mergeSha)).toBe(2);
      expect(await getMirrorCommitParentCount(path, squashSha)).toBe(1);
      expect(await getMirrorCommitParentCount(path, rootSha)).toBe(0);
      expect(await getMirrorCommitParentCount(path, "f".repeat(40))).toBeUndefined();
    });
  });
});
