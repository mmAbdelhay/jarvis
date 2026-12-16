import { chmod, lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";

import { GitError, runGit } from "../git/run.js";

import { InvalidRevisionError } from "./commit-reads.js";
import {
  ConfiguredCommandError,
  createMirror,
  fetchMirror,
  MirrorRemoteMismatchError,
  mirrorPath,
  readMirrorBranchSha,
} from "./mirror-git.js";
import { listUnrelatedCommits, trialMerge } from "./mirror-merge.js";
import {
  classifyPushStatus,
  parsePushPorcelain,
  pushBranch,
  pushFastForward,
  readRemoteBranchSha,
  runLeasedPush,
  UnknownPushOutcomeError,
} from "./mirror-push.js";
import { cherryPickCommits, createWorktree, removeWorktree } from "./mirror-worktree.js";

const exists = async (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

describe("parsePushPorcelain and classifyPushStatus", () => {
  const ref = "refs/heads/feature/a--dev";

  it("reads a new branch as pushed", () => {
    const output = `To /remote.git\n*\tabc:${ref}\t[new branch]\nDone`;
    const statuses = parsePushPorcelain(output);
    expect(statuses).toEqual([{ flag: "*", to: ref, summary: "[new branch]" }]);
    expect(classifyPushStatus(statuses, ref)).toEqual({ kind: "pushed", upToDate: false });
  });

  it("reads stale info as a failed lease", () => {
    const output = `To /remote.git\n!\tabc:${ref}\t[rejected] (stale info)\nDone`;
    expect(classifyPushStatus(parsePushPorcelain(output), ref)).toEqual({ kind: "lease-failed" });
  });

  it("reads any other refusal as rejected with its reason", () => {
    const output = `To /remote.git\n!\tabc:${ref}\t[remote rejected] (pre-receive hook declined)`;
    expect(classifyPushStatus(parsePushPorcelain(output), ref)).toEqual({
      kind: "rejected",
      reason: "[remote rejected] (pre-receive hook declined)",
    });
  });

  it("reads an up-to-date ref as pushed, already there", () => {
    const output = `To /remote.git\n=\tabc:${ref}\t[up to date]\nDone`;
    expect(classifyPushStatus(parsePushPorcelain(output), ref)).toEqual({
      kind: "pushed",
      upToDate: true,
    });
  });

  it.each([
    "[remote rejected] (cannot lock ref 'refs/heads/feature/a--dev': reference already exists)",
    "[remote rejected] (cannot lock ref 'refs/heads/x': is at 1234 but expected 5678)",
    "[remote rejected] (incorrect old value provided; expected absent)",
  ])("reads the remote losing a ref race as a failed lease: %s", (summary) => {
    const output = `To /remote.git\n!\tabc:${ref}\t${summary}`;
    expect(classifyPushStatus(parsePushPorcelain(output), ref)).toEqual({ kind: "lease-failed" });
  });

  it("answers undefined when no line names the ref", () => {
    expect(classifyPushStatus(parsePushPorcelain("fatal: no route"), ref)).toBeUndefined();
  });

  it("answers undefined when two lines name the ref, as from a push to two URLs", () => {
    const line = `-\t:${ref}\t[deleted]`;
    const output = `To /remote.git\n${line}\nDone\nTo /decoy.git\n${line}\nDone`;
    expect(classifyPushStatus(parsePushPorcelain(output), ref)).toBeUndefined();
  });
});

describe("pushing a copy branch to a local bare remote", () => {
  let fixture: FixtureRepo;
  let workspace: string;
  let remote: string;
  let mirror: string;
  let worktreesRoot: string;
  const shas: Record<string, string> = {};
  const sha = (name: string) => shas[name] ?? "";

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    await fixture.commit("initial", { "README.md": "hello\n" });
    await fixture.branch("dev");
    shas.dev = await fixture.commit("dev", { "dev.txt": "dev\n" });
    await fixture.checkout("master");
    await fixture.branch("feature/a");
    shas.feature = await fixture.commit("feature", { "a.txt": "a\n" });
    await fixture.checkout("master");
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-push-test-"));
    remote = join(workspace, "remote.git");
    worktreesRoot = join(workspace, "data", "worktrees");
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
    runGit([`--git-dir=${remote}`, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);

  // The copy route: a worktree from dev, the feature picked onto it.
  const makeCopy = async () => {
    const path = await createWorktree({
      mirrorPath: mirror,
      worktreesRoot,
      id: "action-1",
      startSha: sha("dev"),
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });
    const result = await cherryPickCommits({
      mirrorPath: mirror,
      worktreePath: path,
      shas: [sha("feature")],
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });
    const head = await runGit(["rev-parse", "HEAD"], { cwd: path });
    await removeWorktree({ mirrorPath: mirror, worktreesRoot, path });
    expect(result.conflict).toBe(false);
    return head;
  };

  const push = (sourceSha: string, expectedSha: string | null, branch = "feature/a--dev") =>
    pushBranch({ mirrorPath: mirror, sourceSha, branch, expectedSha });

  it("pushes a new branch and updates the mirror at once", async () => {
    const copy = await makeCopy();
    expect(await push(copy, null)).toEqual({ kind: "pushed", upToDate: false });
    expect(await remoteTip("feature/a--dev")).toBe(copy);
    expect(await readMirrorBranchSha(mirror, "feature/a--dev")).toBe(copy);
  });

  it("reads a retry of the same push, expecting absent, as already there", async () => {
    const copy = await makeCopy();
    await push(copy, null);
    // As after an outcome that wasn't known, e.g. a timeout once the remote had taken it.
    await runGit([`--git-dir=${mirror}`, "update-ref", "-d", "refs/heads/feature/a--dev"]);
    expect(await push(copy, null)).toEqual({ kind: "pushed", upToDate: true });
    expect(await readMirrorBranchSha(mirror, "feature/a--dev")).toBe(copy);
  });

  it("still fails the lease, expecting absent, when the remote has another commit", async () => {
    const copy = await makeCopy();
    await push(sha("dev"), null);
    expect(await push(copy, null)).toEqual({ kind: "lease-failed" });
  });

  // Skipped on Windows: #!/bin/sh hooks in the mirror (chmod 0755).
  it.skipIf(process.platform === "win32")("runs no hook of the mirror in any step", async () => {
    const marker = join(workspace, "hook-ran");
    const hookNames = [
      "post-checkout",
      "pre-commit",
      "prepare-commit-msg",
      "commit-msg",
      "post-commit",
      "post-rewrite",
      "reference-transaction",
      "pre-push",
      "pre-auto-gc",
    ];
    await Promise.all(
      hookNames.map(async (name) => {
        const hook = join(mirror, "hooks", name);
        await writeFile(hook, `#!/bin/sh\necho ${name} >> "${marker}"\nexit 0\n`);
        await chmod(hook, 0o755);
      }),
    );

    const copy = await makeCopy();
    await trialMerge(mirror, sha("feature"), "dev");
    await listUnrelatedCommits(mirror, sha("feature"), "dev", [sha("feature")]);
    expect(await push(copy, null)).toEqual({ kind: "pushed", upToDate: false });
    expect(await exists(marker)).toBe(false);

    // The planted hooks do run when git isn't told otherwise, so the check above means something.
    await runGit([`--git-dir=${mirror}`, "update-ref", "refs/heads/hook-check", sha("dev")]);
    expect(await exists(marker)).toBe(true);
  });

  it("fails the lease when a branch expected absent exists", async () => {
    const copy = await makeCopy();
    await runGit([`--git-dir=${remote}`, "update-ref", "refs/heads/feature/a--dev", sha("dev")]);
    expect(await push(copy, null)).toEqual({ kind: "lease-failed" });
    expect(await remoteTip("feature/a--dev")).toBe(sha("dev"));
    expect(await readMirrorBranchSha(mirror, "feature/a--dev")).toBeNull();
  });

  it("pushes over the expected SHA and fails the lease on any other", async () => {
    const copy = await makeCopy();
    await runGit([`--git-dir=${remote}`, "update-ref", "refs/heads/feature/a--dev", sha("dev")]);
    expect(await push(copy, sha("feature"))).toEqual({ kind: "lease-failed" });
    expect(await remoteTip("feature/a--dev")).toBe(sha("dev"));
    expect(await push(copy, sha("dev"))).toEqual({ kind: "pushed", upToDate: false });
    expect(await remoteTip("feature/a--dev")).toBe(copy);
    expect(await readMirrorBranchSha(mirror, "feature/a--dev")).toBe(copy);
  });

  it("fails the lease when an expected branch is gone", async () => {
    const copy = await makeCopy();
    expect(await push(copy, sha("dev"))).toEqual({ kind: "lease-failed" });
    expect(await remoteTip("feature/a--dev").catch(() => null)).toBeNull();
  });

  // Skipped on Windows: a #!/bin/sh pre-receive hook in the bare remote.
  it.skipIf(process.platform === "win32")(
    "returns a refusal by the remote as rejected",
    async () => {
      const copy = await makeCopy();
      const hook = join(remote, "hooks", "pre-receive");
      await writeFile(hook, '#!/bin/sh\necho "protected" >&2\nexit 1\n');
      await chmod(hook, 0o755);
      const result = await push(copy, null);
      expect(result).toMatchObject({ kind: "rejected" });
      expect(await readMirrorBranchSha(mirror, "feature/a--dev")).toBeNull();
    },
  );

  it("throws a GitError when the remote is unreachable", async () => {
    const copy = await makeCopy();
    await runGit([`--git-dir=${mirror}`, "config", "remote.origin.url", join(workspace, "none")]);
    await expect(push(copy, null)).rejects.toBeInstanceOf(GitError);
  });

  it.each(["-x", "a..b", "a b", "bad~1", "end/"])("refuses the branch name %j", async (branch) => {
    await expect(push(sha("dev"), null, branch)).rejects.toThrow();
    expect(await runGit([`--git-dir=${remote}`, "for-each-ref", "refs/heads"])).not.toContain(
      branch,
    );
  });

  it("refuses a source that is not a full SHA", async () => {
    await expect(push("HEAD", null)).rejects.toBeInstanceOf(InvalidRevisionError);
  });

  describe("pushFastForward", () => {
    const forward = (sourceSha: string, expectedSha: string, branch = "feature/a--dev") =>
      pushFastForward({ mirrorPath: mirror, sourceSha, branch, expectedSha });

    it("moves a branch forward to a tip that contains the old one", async () => {
      const copy = await makeCopy();
      await runGit([`--git-dir=${remote}`, "update-ref", "refs/heads/feature/a--dev", sha("dev")]);

      expect(await forward(copy, sha("dev"))).toEqual({ kind: "pushed", upToDate: false });
      expect(await remoteTip("feature/a--dev")).toBe(copy);
      expect(await readMirrorBranchSha(mirror, "feature/a--dev")).toBe(copy);
    });

    it("refuses a tip that drops the old one before any push, without reaching the remote", async () => {
      const copy = await makeCopy();
      await runGit([
        `--git-dir=${remote}`,
        "update-ref",
        "refs/heads/feature/a--dev",
        sha("feature"),
      ]);
      // An unreachable remote: a push attempt would throw, so a plain answer means none was made.
      await runGit([`--git-dir=${mirror}`, "config", "remote.origin.url", join(workspace, "none")]);

      expect(await forward(copy, sha("feature"))).toEqual({ kind: "not-fast-forward" });
      expect(await remoteTip("feature/a--dev")).toBe(sha("feature"));
    });

    it("still fails the lease when the remote moved since the plan", async () => {
      const copy = await makeCopy();
      await runGit([`--git-dir=${remote}`, "update-ref", "refs/heads/feature/a--dev", sha("dev")]);
      const initial = await runGit([`--git-dir=${mirror}`, "rev-parse", `${sha("dev")}^`]);

      // The plan saw the branch at dev's parent; the copy contains it, but the remote is elsewhere.
      expect(await forward(copy, initial)).toEqual({ kind: "lease-failed" });
      expect(await remoteTip("feature/a--dev")).toBe(sha("dev"));
    });

    it("refuses a lease or a source that is not a full SHA", async () => {
      const copy = await makeCopy();
      await expect(forward(copy, "HEAD")).rejects.toBeInstanceOf(InvalidRevisionError);
      await expect(forward("HEAD", sha("dev"))).rejects.toBeInstanceOf(InvalidRevisionError);
    });
  });

  describe("planted config and remote URLs", () => {
    it.each([
      ["remote.origin.receivepack", (marker: string) => `touch "${marker}"; git-receive-pack`],
      ["remote.origin.pushurl", () => "/nowhere.git"],
      ["hook.planted.command", (marker: string) => `touch "${marker}"; true`],
      ["push.gpgSign", () => "true"],
    ])("refuses to push, or fast-forward, while the mirror config sets %s", async (key, value) => {
      const marker = join(workspace, "config-ran");
      const initial = await runGit([`--git-dir=${mirror}`, "rev-parse", `${sha("feature")}^`]);
      await runGit([`--git-dir=${remote}`, "update-ref", "refs/heads/feature/a--dev", initial]);
      await runGit([`--git-dir=${mirror}`, "config", key, value(marker)]);

      await expect(push(sha("feature"), null, "fresh")).rejects.toBeInstanceOf(
        ConfiguredCommandError,
      );
      // A real fast-forward, so only the config check can stop it.
      await expect(
        pushFastForward({
          mirrorPath: mirror,
          sourceSha: sha("feature"),
          branch: "feature/a--dev",
          expectedSha: initial,
        }),
      ).rejects.toBeInstanceOf(ConfiguredCommandError);
      expect(await remoteTip("fresh").catch(() => null)).toBeNull();
      expect(await remoteTip("feature/a--dev")).toBe(initial);
      expect(await exists(marker)).toBe(false);
    });

    it("runs no hook named in config while pushing", async () => {
      const marker = join(workspace, "config-hook-ran");
      // Planted only after the copy is made: the worktree's own check would refuse it first.
      const copy = await makeCopy();
      await runGit([`--git-dir=${mirror}`, "config", "hook.planted.event", "pre-push"]);
      // `true` takes the arguments git appends, so a hook that did run touches nothing else.
      await runGit([
        `--git-dir=${mirror}`,
        "config",
        "hook.planted.command",
        `touch "${marker}"; true`,
      ]);
      await expect(push(copy, null)).rejects.toBeInstanceOf(ConfiguredCommandError);
      expect(await exists(marker)).toBe(false);
    });

    it("refuses a mirror with a second or unexpected remote URL, pushing nowhere", async () => {
      const decoy = join(workspace, "decoy.git");
      await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, decoy]);
      const pushTo = (remoteUrl?: string) =>
        pushBranch({
          mirrorPath: mirror,
          sourceSha: sha("dev"),
          branch: "fresh",
          expectedSha: null,
          remoteUrl,
        });

      await expect(pushTo(decoy)).rejects.toBeInstanceOf(MirrorRemoteMismatchError);
      await runGit([`--git-dir=${mirror}`, "config", "--add", "remote.origin.url", decoy]);
      await expect(pushTo()).rejects.toBeInstanceOf(MirrorRemoteMismatchError);
      await expect(pushTo(remote)).rejects.toBeInstanceOf(MirrorRemoteMismatchError);
      await expect(
        readRemoteBranchSha(mirror, "feature/a", { remoteUrl: remote }),
      ).rejects.toBeInstanceOf(MirrorRemoteMismatchError);
      for (const target of [remote, decoy]) {
        // eslint-disable-next-line no-await-in-loop
        expect(await runGit([`--git-dir=${target}`, "for-each-ref", "refs/heads/fresh"])).toBe("");
      }
    });

    it("reads two porcelain lines for the ref, from a push to two URLs, as an unknown outcome", async () => {
      const decoy = join(workspace, "decoy.git");
      await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, decoy]);
      await runGit([`--git-dir=${mirror}`, "config", "--add", "remote.origin.url", decoy]);
      // The bare runner, past the checks that would refuse this mirror, as if they had missed it.
      await expect(
        runLeasedPush(
          { mirrorPath: mirror },
          "refs/heads/fresh",
          "",
          `${sha("dev")}:refs/heads/fresh`,
        ),
      ).rejects.toBeInstanceOf(UnknownPushOutcomeError);
    });

    it("reads no porcelain line for the ref as an unknown outcome", async () => {
      await expect(
        runLeasedPush(
          { mirrorPath: mirror },
          "refs/heads/other",
          "",
          `${sha("dev")}:refs/heads/fresh`,
        ),
      ).rejects.toBeInstanceOf(UnknownPushOutcomeError);
    });

    it.each([
      ["remote.origin.uploadpack", (marker: string) => `touch "${marker}"; git-upload-pack`],
      ["url./nowhere.git.insteadOf", () => "/"],
      ["hook.planted.command", (marker: string) => `touch "${marker}"; true`],
    ])("refuses to read the remote while the mirror config sets %s", async (key, value) => {
      const marker = join(workspace, "config-ran");
      await runGit([`--git-dir=${mirror}`, "config", key, value(marker)]);
      await expect(readRemoteBranchSha(mirror, "feature/a")).rejects.toBeInstanceOf(
        ConfiguredCommandError,
      );
      expect(await exists(marker)).toBe(false);
    });
  });

  describe("readRemoteBranchSha", () => {
    it("answers the tip of a branch on the remote", async () => {
      expect(await readRemoteBranchSha(mirror, "feature/a")).toBe(sha("feature"));
    });

    it("answers null for a missing branch", async () => {
      expect(await readRemoteBranchSha(mirror, "feature/a--dev")).toBeNull();
    });

    it("ignores a longer name that ends the same way", async () => {
      await runGit([
        `--git-dir=${remote}`,
        "update-ref",
        "refs/heads/x/feature/a--dev",
        sha("dev"),
      ]);
      expect(await readRemoteBranchSha(mirror, "feature/a--dev")).toBeNull();
    });

    it("sees a branch pushed by someone else, which the mirror does not have yet", async () => {
      await runGit([`--git-dir=${remote}`, "update-ref", "refs/heads/feature/a--dev", sha("dev")]);
      expect(await readRemoteBranchSha(mirror, "feature/a--dev")).toBe(sha("dev"));
      expect(await readMirrorBranchSha(mirror, "feature/a--dev")).toBeNull();
    });
  });
});
