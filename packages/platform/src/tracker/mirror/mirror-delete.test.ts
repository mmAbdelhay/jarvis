import { chmod, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";

import { GitError, runGit } from "../git/run.js";

import { InvalidRevisionError } from "./commit-reads.js";
import {
  deletedBranchRef,
  deleteRemoteBranch,
  hasDeletedBranchRef,
  listDeletedBranchRefs,
  MissingRestoreRefError,
  PushTransportError,
  restoreRemoteBranch,
} from "./mirror-delete.js";
import {
  ConfiguredCommandError,
  createMirror,
  MirrorRemoteMismatchError,
  fetchMirror,
  listMirrorBranches,
  mirrorPath,
  readMirrorBranchSha,
} from "./mirror-git.js";

const exists = async (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

describe("deleting and restoring a branch on a local bare remote", () => {
  let fixture: FixtureRepo;
  let workspace: string;
  let remote: string;
  let mirror: string;
  const shas: Record<string, string> = {};
  const sha = (name: string) => shas[name] ?? "";

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    shas.initial = await fixture.commit("initial", { "README.md": "hello\n" });
    await fixture.branch("dev");
    shas.dev = await fixture.commit("dev", { "dev.txt": "dev\n" });
    await fixture.checkout("master");
    await fixture.branch("feature/a");
    shas.feature = await fixture.commit("feature", { "a.txt": "a\n" });
    shas.later = await fixture.commit("later", { "a.txt": "a\nb\n" });
    // `feature/a` goes back to `feature`; `later` keeps the newer commit as its own branch.
    await fixture.git(["branch", "--quiet", "later", sha("later")]);
    await fixture.checkout("master");
    await fixture.git(["branch", "--quiet", "--force", "feature/a", sha("feature")]);
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-delete-test-"));
    remote = join(workspace, "remote.git");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
    mirror = mirrorPath(join(workspace, "data", "mirrors"), "repo-1");
    await createMirror({
      path: mirror,
      remoteUrl: remote,
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });
    await fetchMirror({ path: mirror, timeoutMilliseconds: 60_000 });
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const remoteTip = (branch: string) =>
    runGit([
      `--git-dir=${remote}`,
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]).catch(() => null);
  const setRemote = (branch: string, value: string) =>
    runGit([`--git-dir=${remote}`, "update-ref", `refs/heads/${branch}`, value]);
  const deleteBranch = (branch: string, expectedSha: string, remoteUrl = remote) =>
    deleteRemoteBranch({ mirrorPath: mirror, remoteUrl, branch, expectedSha });
  const restore = (branch: string, value: string, remoteUrl = remote) =>
    restoreRemoteBranch({ mirrorPath: mirror, remoteUrl, branch, sha: value });
  const keptRefs = () => listDeletedBranchRefs(mirror);

  describe("deleteRemoteBranch", () => {
    it("deletes at the expected SHA, from the remote and the mirror, and keeps a restore ref", async () => {
      expect(await deleteBranch("feature/a", sha("feature"))).toEqual({ kind: "deleted" });
      expect(await remoteTip("feature/a")).toBeNull();
      expect(await readMirrorBranchSha(mirror, "feature/a")).toBeNull();
      expect(await keptRefs()).toEqual([{ branch: "feature/a", sha: sha("feature") }]);
      expect(await hasDeletedBranchRef(mirror, "feature/a", sha("feature"))).toBe(true);
      expect(
        await runGit([
          `--git-dir=${mirror}`,
          "rev-parse",
          deletedBranchRef("feature/a", sha("feature")),
        ]),
      ).toBe(sha("feature"));
    });

    it("fails the lease when the branch moved, deleting nothing and keeping no restore ref", async () => {
      await setRemote("feature/a", sha("later"));
      expect(await deleteBranch("feature/a", sha("feature"))).toEqual({ kind: "lease-failed" });
      expect(await remoteTip("feature/a")).toBe(sha("later"));
      expect(await readMirrorBranchSha(mirror, "feature/a")).toBe(sha("feature"));
      expect(await keptRefs()).toEqual([]);
    });

    it("answers already-gone for a branch the remote no longer has, keeping the restore ref", async () => {
      await runGit([`--git-dir=${remote}`, "update-ref", "-d", "refs/heads/feature/a"]);
      expect(await deleteBranch("feature/a", sha("feature"))).toEqual({ kind: "already-gone" });
      // The mirror's stale branch goes too, as a pruning fetch would drop it.
      expect(await readMirrorBranchSha(mirror, "feature/a")).toBeNull();
      expect(await keptRefs()).toEqual([{ branch: "feature/a", sha: sha("feature") }]);
    });

    it("answers already-gone on a retry after a delete that succeeded", async () => {
      expect(await deleteBranch("feature/a", sha("feature"))).toEqual({ kind: "deleted" });
      expect(await deleteBranch("feature/a", sha("feature"))).toEqual({ kind: "already-gone" });
      expect(await keptRefs()).toEqual([{ branch: "feature/a", sha: sha("feature") }]);
    });

    // Skipped on Windows: a #!/bin/sh pre-receive hook in the bare remote.
    it.skipIf(process.platform === "win32")(
      "returns a refusal by the remote as rejected, deleting nothing",
      async () => {
        const hook = join(remote, "hooks", "pre-receive");
        await writeFile(hook, '#!/bin/sh\necho "protected branch hook declined" >&2\nexit 1\n');
        await chmod(hook, 0o755);
        const result = await deleteBranch("feature/a", sha("feature"));
        expect(result).toMatchObject({ kind: "rejected" });
        expect(result.kind === "rejected" && result.reason).toContain("[remote rejected]");
        expect(await remoteTip("feature/a")).toBe(sha("feature"));
        expect(await readMirrorBranchSha(mirror, "feature/a")).toBe(sha("feature"));
        expect(await keptRefs()).toEqual([]);
      },
    );

    it("keeps a restore ref that was there before a refused delete", async () => {
      await deleteBranch("feature/a", sha("feature"));
      await restore("feature/a", sha("feature"));
      await setRemote("feature/a", sha("later"));
      expect(await deleteBranch("feature/a", sha("feature"))).toEqual({ kind: "lease-failed" });
      expect(await keptRefs()).toEqual([{ branch: "feature/a", sha: sha("feature") }]);
    });

    it("throws a PushTransportError when the remote is unreachable, keeping the restore ref", async () => {
      const none = join(workspace, "none");
      await runGit([`--git-dir=${mirror}`, "config", "remote.origin.url", none]);
      const failure = await deleteBranch("feature/a", sha("feature"), none).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(PushTransportError);
      expect((failure as PushTransportError).gitError).toBeInstanceOf(GitError);
      // The outcome isn't known, so the commit stays kept.
      expect(await keptRefs()).toEqual([{ branch: "feature/a", sha: sha("feature") }]);
    });

    it("refuses a mirror with a second or unexpected remote URL, deleting nowhere", async () => {
      const decoy = join(workspace, "decoy.git");
      await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, decoy]);

      await expect(deleteBranch("feature/a", sha("feature"), decoy)).rejects.toBeInstanceOf(
        MirrorRemoteMismatchError,
      );
      await runGit([`--git-dir=${mirror}`, "config", "--add", "remote.origin.url", decoy]);
      await expect(deleteBranch("feature/a", sha("feature"))).rejects.toBeInstanceOf(
        MirrorRemoteMismatchError,
      );
      await expect(restore("feature/a", sha("feature"))).rejects.toBeInstanceOf(
        MirrorRemoteMismatchError,
      );
      expect(await remoteTip("feature/a")).toBe(sha("feature"));
      expect(
        await runGit([`--git-dir=${decoy}`, "rev-parse", "--verify", "refs/heads/feature/a"]),
      ).toBe(sha("feature"));
      expect(await keptRefs()).toEqual([]);
    });

    it("refuses a commit the mirror lacks before any push", async () => {
      const missing = "f".repeat(40);
      await expect(deleteBranch("feature/a", missing)).rejects.toThrow(/nothing was deleted/u);
      expect(await remoteTip("feature/a")).toBe(sha("feature"));
      expect(await keptRefs()).toEqual([]);
    });

    it.each(["-x", "a..b", "a b", "bad~1", "end/", "", "x.lock"])(
      "refuses the branch name %j",
      async (branch) => {
        await expect(deleteBranch(branch, sha("feature"))).rejects.toThrow();
        expect(await keptRefs()).toEqual([]);
      },
    );

    it("refuses an expected SHA that is not a full SHA", async () => {
      const values = ["HEAD", "feature/a", sha("feature").slice(0, 12), `${sha("feature")}^`];
      for (const value of values) {
        // eslint-disable-next-line no-await-in-loop
        await expect(deleteBranch("feature/a", value)).rejects.toBeInstanceOf(InvalidRevisionError);
      }
      expect(await remoteTip("feature/a")).toBe(sha("feature"));
      expect(await keptRefs()).toEqual([]);
    });
  });

  describe("restoreRemoteBranch", () => {
    it("re-creates the branch at the kept SHA, on the remote and in the mirror", async () => {
      await deleteBranch("feature/a", sha("feature"));
      expect(await restore("feature/a", sha("feature"))).toEqual({ kind: "restored" });
      expect(await remoteTip("feature/a")).toBe(sha("feature"));
      expect(await readMirrorBranchSha(mirror, "feature/a")).toBe(sha("feature"));
    });

    it("answers name-taken when the name is in use again, overwriting nothing", async () => {
      await deleteBranch("feature/a", sha("feature"));
      await setRemote("feature/a", sha("dev"));
      expect(await restore("feature/a", sha("feature"))).toEqual({ kind: "name-taken" });
      expect(await remoteTip("feature/a")).toBe(sha("dev"));
    });

    it("refuses a commit no delete kept, before any push", async () => {
      await runGit([`--git-dir=${remote}`, "update-ref", "-d", "refs/heads/feature/a"]);
      await expect(restore("feature/a", sha("feature"))).rejects.toBeInstanceOf(
        MissingRestoreRefError,
      );
      // A restore ref for another commit of the branch doesn't count.
      await deleteBranch("dev", sha("dev"));
      await expect(restore("dev", sha("initial"))).rejects.toBeInstanceOf(MissingRestoreRefError);
      expect(await remoteTip("feature/a")).toBeNull();
      expect(await remoteTip("dev")).toBeNull();
    });

    // Skipped on Windows: a #!/bin/sh pre-receive hook in the bare remote.
    it.skipIf(process.platform === "win32")(
      "returns a refusal by the remote as rejected",
      async () => {
        await deleteBranch("feature/a", sha("feature"));
        const hook = join(remote, "hooks", "pre-receive");
        await writeFile(hook, "#!/bin/sh\nexit 1\n");
        await chmod(hook, 0o755);
        expect(await restore("feature/a", sha("feature"))).toMatchObject({ kind: "rejected" });
        expect(await remoteTip("feature/a")).toBeNull();
      },
    );

    it("refuses bad inputs", async () => {
      await expect(restore("feature/a", "HEAD")).rejects.toBeInstanceOf(InvalidRevisionError);
      await expect(restore("-x", sha("feature"))).rejects.toThrow();
      await expect(restore("a..b", sha("feature"))).rejects.toThrow();
    });
  });

  describe("restore refs", () => {
    // Skipped on Windows: the files backend turns refs into paths, which ignore case and hit MAX_PATH there.
    it.skipIf(process.platform === "win32")(
      "keep names that differ only in case, nest, or run long apart on the files backend",
      async () => {
        const filesMirror = mirrorPath(join(workspace, "data", "mirrors"), "repo-files");
        await createMirror({
          path: filesMirror,
          remoteUrl: remote,
          committerName: "Tracker Bot",
          committerEmail: "bot@tracker.test",
          refFormat: "files",
        });
        await fetchMirror({ path: filesMirror, timeoutMilliseconds: 60_000 });
        const long = `feature/${"very-long-name-".repeat(15)}end`;
        const branches = ["a", "a/b", "feature/a", "Feature/A", "été/ü", long];
        for (const branch of branches) {
          const ref = deletedBranchRef(branch, sha("feature"));
          expect(ref).toBe(ref.toLowerCase());
          expect(ref.split("/").every((part) => part.length <= 121)).toBe(true);
          // eslint-disable-next-line no-await-in-loop
          await runGit([`--git-dir=${filesMirror}`, "update-ref", ref, sha("feature")]);
        }

        const listed = await listDeletedBranchRefs(filesMirror);
        expect(listed.map(({ branch }) => branch).sort()).toEqual([...branches].sort());
        expect(listed.every(({ sha: kept }) => kept === sha("feature"))).toBe(true);
        expect(await hasDeletedBranchRef(filesMirror, "Feature/A", sha("feature"))).toBe(true);
        expect(await hasDeletedBranchRef(filesMirror, "FEATURE/A", sha("feature"))).toBe(false);
      },
    );

    it("skips refs under the prefix that are not in its encoding", async () => {
      for (const ref of ["feature/a", "xzz", "x6", `x61/x${"6".repeat(10)}`]) {
        // eslint-disable-next-line no-await-in-loop
        await runGit([
          `--git-dir=${mirror}`,
          "update-ref",
          `refs/tracker/deleted/${ref}/${sha("feature")}`,
          sha("feature"),
        ]);
      }
      expect(await keptRefs()).toEqual([]);
    });

    it("survive a pruning fetch and gc, and stay out of branch listings", async () => {
      await deleteBranch("feature/a", sha("feature"));
      await fetchMirror({ path: mirror, timeoutMilliseconds: 60_000 });
      await runGit([`--git-dir=${mirror}`, "gc", "--quiet", "--prune=now"]);

      expect(await keptRefs()).toEqual([{ branch: "feature/a", sha: sha("feature") }]);
      expect(await runGit([`--git-dir=${mirror}`, "cat-file", "-t", sha("feature")])).toBe(
        "commit",
      );
      const names = (await listMirrorBranches(mirror)).map(({ name }) => name);
      expect(names).not.toContain("feature/a");
      expect(names.some((name) => name.includes("tracker"))).toBe(false);
      expect(await readMirrorBranchSha(mirror, "feature/a")).toBeNull();
      // The fetch's own count is from the same listing.
      expect((await fetchMirror({ path: mirror, timeoutMilliseconds: 60_000 })).branchCount).toBe(
        names.length,
      );
    });

    it("lists each kept commit of a branch, and skips a ref whose name and commit disagree", async () => {
      await deleteBranch("feature/a", sha("feature"));
      await restore("feature/a", sha("feature"));
      await setRemote("feature/a", sha("later"));
      await fetchMirror({ path: mirror, timeoutMilliseconds: 60_000 });
      await deleteBranch("feature/a", sha("later"));
      await runGit([
        `--git-dir=${mirror}`,
        "update-ref",
        deletedBranchRef("odd", sha("initial")),
        sha("dev"),
      ]);

      expect(await keptRefs()).toEqual(
        expect.arrayContaining([
          { branch: "feature/a", sha: sha("feature") },
          { branch: "feature/a", sha: sha("later") },
        ]),
      );
      expect(await keptRefs()).toHaveLength(2);
      expect(await hasDeletedBranchRef(mirror, "odd", sha("initial"))).toBe(false);
    });
  });

  describe("planted hooks and config", () => {
    // Skipped on Windows: #!/bin/sh hooks in the mirror (chmod 0755).
    it.skipIf(process.platform === "win32")(
      "runs no hook of the mirror while deleting or restoring",
      async () => {
        const marker = join(workspace, "hook-ran");
        const hookNames = ["pre-push", "reference-transaction", "post-update", "pre-auto-gc"];
        await Promise.all(
          hookNames.map(async (name) => {
            const hook = join(mirror, "hooks", name);
            await writeFile(hook, `#!/bin/sh\necho ${name} >> "${marker}"\nexit 0\n`);
            await chmod(hook, 0o755);
          }),
        );

        expect(await deleteBranch("feature/a", sha("feature"))).toEqual({ kind: "deleted" });
        expect(await restore("feature/a", sha("feature"))).toEqual({ kind: "restored" });
        expect(await exists(marker)).toBe(false);

        // The planted hooks do run when git isn't told otherwise, so the check above means something.
        await runGit([`--git-dir=${mirror}`, "update-ref", "refs/heads/hook-check", sha("dev")]);
        expect(await exists(marker)).toBe(true);
      },
    );

    it.each([
      ["remote.origin.receivepack", (marker: string) => `touch "${marker}"; git-receive-pack`],
      ["remote.origin.pushurl", () => "/nowhere.git"],
      ["url./nowhere.git.pushInsteadOf", () => "/"],
      ["core.sshCommand", (marker: string) => `touch "${marker}"; ssh`],
      ["credential.helper", (marker: string) => `!touch "${marker}"`],
      ["protocol.ext.allow", () => "always"],
      ["push.gpgSign", () => "true"],
      ["gpg.program", (marker: string) => `touch "${marker}"`],
      ["merge.planted.driver", (marker: string) => `touch "${marker}"`],
      ["hook.planted.command", (marker: string) => `touch "${marker}"; true`],
      ["remote.origin.uploadpack", (marker: string) => `touch "${marker}"; git-upload-pack`],
    ])("refuses to delete or restore while the mirror config sets %s", async (key, value) => {
      const marker = join(workspace, "config-ran");
      await deleteBranch("dev", sha("dev"));
      await runGit([`--git-dir=${mirror}`, "config", key, value(marker)]);

      await expect(deleteBranch("feature/a", sha("feature"))).rejects.toBeInstanceOf(
        ConfiguredCommandError,
      );
      await expect(restore("dev", sha("dev"))).rejects.toBeInstanceOf(ConfiguredCommandError);
      expect(await remoteTip("feature/a")).toBe(sha("feature"));
      expect(await remoteTip("dev")).toBeNull();
      expect(await exists(marker)).toBe(false);
    });

    it("runs no hook named in config: refused before the restore ref is written", async () => {
      const marker = join(workspace, "config-hook-ran");
      await runGit([
        `--git-dir=${mirror}`,
        "config",
        "hook.planted.event",
        "reference-transaction",
      ]);
      await runGit([`--git-dir=${mirror}`, "config", "--add", "hook.planted.event", "pre-push"]);
      // `true` takes the arguments git appends, so a hook that did run touches nothing else.
      await runGit([
        `--git-dir=${mirror}`,
        "config",
        "hook.planted.command",
        `touch "${marker}"; true`,
      ]);

      await expect(deleteBranch("feature/a", sha("feature"))).rejects.toBeInstanceOf(
        ConfiguredCommandError,
      );
      expect(await exists(marker)).toBe(false);
      expect(await keptRefs()).toEqual([]);
    });

    it("a planted receivepack does run when not refused, so the refusal above means something", async () => {
      const marker = join(workspace, "config-ran");
      await runGit([
        `--git-dir=${mirror}`,
        "-c",
        `remote.origin.receivepack=touch "${marker}"; git-receive-pack`,
        "push",
        "--quiet",
        "origin",
        `${sha("dev")}:refs/heads/receivepack-check`,
      ]);
      expect(await exists(marker)).toBe(true);
    });
  });
});
