import { chmod, lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";

import { GitError, runGit } from "../git/run.js";

import { InvalidRevisionError } from "./commit-reads.js";
import {
  ConfiguredCommandError,
  createMirror,
  fetchMirror,
  listMirrorBranches,
  mirrorPath,
} from "./mirror-git.js";
import { trialMerge } from "./mirror-merge.js";
import {
  AmendedParentCommitError,
  ChildHasMergesError,
  NoOwnCommitsError,
  OldParentTipError,
  OwnCommitBelowOldParentTipError,
  readOldParentTip,
  rebaseOnto,
  UpstreamNotAncestorError,
  WorktreeNotAtHeadError,
} from "./mirror-rebase.js";
import {
  cherryPickCommits,
  createWorktree,
  NotMirrorWorktreeError,
  removeWorktree,
} from "./mirror-worktree.js";
import { stackRebaseRange } from "./stack-rebase-range.js";

const exists = async (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** Sets inherited variables for the duration of `work`, then puts the old values back. */
const withInherited = async (variables: Record<string, string>, work: () => Promise<void>) => {
  const before = Object.fromEntries(
    Object.keys(variables).map((name) => [name, process.env[name]]),
  );
  Object.assign(process.env, variables);
  try {
    await work();
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
};

describe("rebaseOnto", () => {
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
    await fixture.checkout("master");
    await fixture.branch("feat-main");
    shas.mainOne = await fixture.commit("main one", { "main.txt": "main\n" });
    // The parent, then its rewrite: the same changes under other SHAs, plus a new commit.
    await fixture.branch("feat-a");
    shas.aOne = await fixture.commit("a one", { "a.txt": "a\n" });
    shas.aTwo = await fixture.commit("a two", { "a.txt": "a\nmore\n" });
    await fixture.checkout("feat-main");
    await fixture.branch("feat-a-rewritten");
    shas.aOneAgain = await fixture.commit("a one, reworded", { "a.txt": "a\n" });
    shas.aTwoAgain = await fixture.commit("a two, reworded", { "a.txt": "a\nmore\n" });
    shas.aThree = await fixture.commit("a three", { "a3.txt": "three\n" });
    // The child, on the old parent.
    await fixture.checkout("feat-a");
    await fixture.branch("feat-b");
    shas.bOne = await fixture.commit("b one", { "b.txt": "b\n" });
    shas.bTwo = await fixture.commit("b two", { "b.txt": "b\nmore\n" });
    // A child with an empty commit and one whose change the new base already has.
    await fixture.checkout("feat-a");
    await fixture.branch("feat-e");
    shas.eOne = await fixture.commit("e one", { "e.txt": "e\n" });
    shas.eEmpty = await fixture.commit("e empty", {});
    shas.eSame = await fixture.commit("e same as main two", { "main2.txt": "two\n" });
    // A child conflicting with the base's later change.
    await fixture.checkout("feat-a");
    await fixture.branch("feat-c");
    shas.cOne = await fixture.commit("c one", { "c.txt": "c\n" });
    shas.cConflict = await fixture.commit("c conflict", { "main.txt": "child\n" });
    // A child that merged dev into itself.
    await fixture.checkout("feat-a");
    await fixture.branch("feat-m");
    shas.mOne = await fixture.commit("m one", { "m.txt": "m\n" });
    shas.mMerge = await fixture.merge("dev", "merge dev");
    // A child adding a file and deleting it again.
    await fixture.checkout("feat-a");
    await fixture.branch("feat-u");
    shas.uAdd = await fixture.commit("u add", { "gone.txt": "u\n" });
    await fixture.git(["rm", "--quiet", "gone.txt"]);
    shas.uRemove = await fixture.commit("u remove", {});
    // A child with .gitattributes naming a merge driver and a filter.
    await fixture.checkout("feat-a");
    await fixture.branch("feat-attributes");
    shas.attributes = await fixture.commit("attributes", {
      ".gitattributes": "*.x merge=evil filter=evil\n",
      "one.x": "x\n",
    });
    // Parent p1, p2; the child p1, c1, a copy of p2, c2 (the parent itself didn't change).
    await fixture.checkout("feat-main");
    await fixture.branch("feat-r-parent");
    shas.rpOne = await fixture.commit("rp one", { "r1.txt": "r1\n" });
    shas.rpTwo = await fixture.commit("rp two", { "r2.txt": "r2\n" });
    await fixture.git(["switch", "--quiet", "--detach", sha("rpOne")]);
    await fixture.branch("feat-r-child");
    shas.rcOne = await fixture.commit("rc one", { "rc1.txt": "rc1\n" });
    shas.rpTwoCopy = await fixture.cherryPick(shas.rpTwo);
    shas.rcTwo = await fixture.commit("rc two", { "rc2.txt": "rc2\n" });
    // Parent x1, x2 rewritten as x1 reworded and x2 amended with other content.
    await fixture.checkout("feat-main");
    await fixture.branch("feat-x-parent");
    shas.xpOne = await fixture.commit("xp one", { "x1.txt": "x1\n" });
    shas.xpTwo = await fixture.commit("xp two", { "x2.txt": "x2\n" });
    await fixture.branch("feat-x-child");
    shas.xcOne = await fixture.commit("xc one", { "xc.txt": "xc\n" });
    await fixture.checkout("feat-main");
    await fixture.branch("feat-x-rewritten");
    shas.xpOneAgain = await fixture.commit("xp one, reworded", { "x1.txt": "x1\n" });
    await fixture.cherryPick(shas.xpTwo);
    await writeFile(join(fixture.dir, "x2.txt"), "x2 amended\n");
    await fixture.git(["commit", "--quiet", "--amend", "--no-edit", "--all"]);
    shas.xpTwoAmended = await fixture.git(["rev-parse", "HEAD"]);
    // Parent y1, y2 under the child; the parent amends y1 with other content and replays y2.
    await fixture.checkout("feat-main");
    await fixture.branch("feat-y-parent");
    shas.ypOne = await fixture.commit("yp one", { "y1.txt": "y1\n" });
    shas.ypTwo = await fixture.commit("yp two", { "y2.txt": "y2\n" });
    await fixture.branch("feat-y-child");
    shas.ycOne = await fixture.commit("yc one", { "yc.txt": "yc\n" });
    await fixture.checkout("feat-main");
    await fixture.branch("feat-y-rewritten");
    await fixture.cherryPick(sha("ypOne"));
    await writeFile(join(fixture.dir, "y1.txt"), "y1 amended\n");
    await fixture.git(["commit", "--quiet", "--amend", "--no-edit", "--all"]);
    shas.ypOneAmended = await fixture.git(["rev-parse", "HEAD"]);
    shas.ypTwoAgain = await fixture.cherryPick(sha("ypTwo"));
    // A child commit hotfixed to its main by cherry-pick (same author date), then the parent
    // rebased on that main.
    await fixture.checkout("master");
    await fixture.branch("hf-main");
    shas.hfMainOne = await fixture.commit("hf main one", { "hf.txt": "hf\n" });
    await fixture.branch("hf-parent");
    shas.hpOne = await fixture.commit("hp one", { "hp.txt": "hp\n" });
    await fixture.branch("hf-child");
    shas.hcOne = await fixture.commit("hc one", { "hc.txt": "hc\n" });
    await fixture.checkout("hf-main");
    shas.hcHotfix = await fixture.cherryPick(sha("hcOne"));
    await fixture.branch("hf-parent-rebased");
    shas.hpOneAgain = await fixture.cherryPick(sha("hpOne"));
    // The parent squash-merged into feat-main, then feat-main moved on.
    await fixture.checkout("feat-main");
    await fixture.git(["merge", "--squash", "feat-a"]);
    shas.squash = await fixture.commit("a (squashed)", {});
    shas.mainTwo = await fixture.commit("main two", {
      "main.txt": "main two\n",
      "main2.txt": "two\n",
    });
    await fixture.checkout("master");
    remote = join(fixture.dir, "..", "remote.git");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-rebase-test-"));
    worktreesRoot = join(workspace, "data", "worktrees");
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

  const newWorktree = (startSha: string, id = "action-1") =>
    createWorktree({
      mirrorPath: mirror,
      worktreesRoot,
      id,
      startSha,
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });

  const rebase = (path: string, headSha: string, upstream: string, newBase: string) =>
    rebaseOnto({
      mirrorPath: mirror,
      worktreePath: path,
      headSha,
      upstream,
      newBase,
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });

  const pick = (path: string, shasToPick: readonly string[]) =>
    cherryPickCommits({
      mirrorPath: mirror,
      worktreePath: path,
      shas: shasToPick,
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });

  const oldParentTip = (
    headSha: string,
    parentHeadSha: string,
    staleCopyShas: string[],
    mainSha = sha("mainTwo"),
  ) => readOldParentTip({ mirrorPath: mirror, headSha, parentHeadSha, mainSha, staleCopyShas });

  const setMirrorConfig = async (key: string, value: string) => {
    await runGit([`--git-dir=${mirror}`, "config", key, value]);
  };

  const subjects = (path: string, range: string) =>
    runGit(["log", "--reverse", "--format=%s", range, "--"], { cwd: path }).then((output) =>
      output.split("\n").filter((line) => line !== ""),
    );

  const head = (path: string) => runGit(["rev-parse", "HEAD"], { cwd: path });
  const status = (path: string) => runGit(["status", "--porcelain"], { cwd: path });
  const rebaseStateExists = async (path: string) =>
    exists(resolve(path, await runGit(["rev-parse", "--git-path", "rebase-merge"], { cwd: path })));

  it("after a squash-merged parent, drops the parent's commits and keeps the child's", async () => {
    const range = stackRebaseRange({
      reason: "parent-squashed",
      nodeHeadSha: sha("bTwo"),
      mergedParentHeadSha: sha("aTwo"),
      newBaseSha: sha("mainTwo"),
    });
    const path = await newWorktree(sha("bTwo"));
    const branchesBefore = await listMirrorBranches(mirror);

    const result = await rebase(path, sha("bTwo"), range.upstream, range.newBase);

    expect(result).toEqual({ conflict: false, newSha: await head(path), picked: 2 });
    expect(await subjects(path, `${sha("mainTwo")}..HEAD`)).toEqual(["b one", "b two"]);
    expect(await runGit(["rev-parse", "HEAD~2"], { cwd: path })).toBe(sha("mainTwo"));
    expect(await runGit(["log", "-1", "--format=%cn|%ce|%an"], { cwd: path })).toBe(
      "Tracker Bot|bot@tracker.test|Fixture Dev",
    );
    // Detached still, and no mirror branch moved.
    await expect(runGit(["symbolic-ref", "-q", "HEAD"], { cwd: path })).rejects.toThrow();
    expect(await listMirrorBranches(mirror)).toEqual(branchesBefore);
    expect(await status(path)).toBe("");
  });

  it("after a moved parent, replays the child onto the rewritten tip", async () => {
    const oldTip = await oldParentTip(sha("bTwo"), sha("aThree"), [sha("aOne"), sha("aTwo")]);
    expect(oldTip).toBe(sha("aTwo"));
    const range = stackRebaseRange({
      reason: "parent-moved",
      nodeHeadSha: sha("bTwo"),
      parentHeadSha: sha("aThree"),
      oldParentTipSha: oldTip,
    });
    expect(range).toEqual({ upstream: sha("aTwo"), newBase: sha("aThree") });
    const path = await newWorktree(sha("bTwo"));

    const result = await rebase(path, sha("bTwo"), range.upstream, range.newBase);

    expect(result).toMatchObject({ conflict: false, picked: 2 });
    expect(await subjects(path, `${sha("mainOne")}..HEAD`)).toEqual([
      "a one, reworded",
      "a two, reworded",
      "a three",
      "b one",
      "b two",
    ]);
  });

  it("stops at a conflict, aborts it cleanly at the head and lists the files", async () => {
    const path = await newWorktree(sha("cConflict"));

    const result = await rebase(path, sha("cConflict"), sha("aTwo"), sha("mainTwo"));

    expect(result).toEqual({ conflict: true, files: ["main.txt"] });
    expect(await head(path)).toBe(sha("cConflict"));
    expect(await status(path)).toBe("");
    expect(await rebaseStateExists(path)).toBe(false);
    await removeWorktree({ mirrorPath: mirror, worktreesRoot, path });
    expect(await exists(path)).toBe(false);
  });

  it("aborts and rethrows a failure that leaves no file unmerged", async () => {
    const path = await newWorktree(sha("uRemove"));
    // Untracked where the replayed `u add` writes: the pick stops without a conflict.
    await writeFile(join(path, "gone.txt"), "in the way\n");

    const failure = rebase(path, sha("uRemove"), sha("aTwo"), sha("mainTwo"));

    await expect(failure).rejects.toBeInstanceOf(GitError);
    expect(await head(path)).toBe(sha("uRemove"));
    expect(await rebaseStateExists(path)).toBe(false);
  });

  it("drops an empty commit and one that becomes empty", async () => {
    const path = await newWorktree(sha("eSame"));

    const result = await rebase(path, sha("eSame"), sha("aTwo"), sha("mainTwo"));

    expect(result).toMatchObject({ conflict: false, picked: 1 });
    expect(await subjects(path, `${sha("mainTwo")}..HEAD`)).toEqual(["e one"]);
  });

  it("refuses a child holding a merge, before rebasing anything", async () => {
    const path = await newWorktree(sha("mMerge"));

    await expect(rebase(path, sha("mMerge"), sha("aTwo"), sha("mainTwo"))).rejects.toEqual(
      new ChildHasMergesError([sha("mMerge")]),
    );
    expect(await head(path)).toBe(sha("mMerge"));
  });

  it("refuses a node with no commits of its own (upstream is the head)", async () => {
    const path = await newWorktree(sha("bTwo"));

    await expect(rebase(path, sha("bTwo"), sha("bTwo"), sha("mainTwo"))).rejects.toBeInstanceOf(
      NoOwnCommitsError,
    );
    expect(await head(path)).toBe(sha("bTwo"));
  });

  it("commits as the identity given, whatever identity is inherited", async () => {
    const path = await newWorktree(sha("bTwo"));
    await withInherited(
      { GIT_COMMITTER_NAME: "Intruder", GIT_COMMITTER_EMAIL: "intruder@tracker.test" },
      async () => {
        await rebase(path, sha("bTwo"), sha("aTwo"), sha("mainTwo"));
      },
    );
    expect(await runGit(["log", "-1", "--format=%cn|%ce"], { cwd: path })).toBe(
      "Tracker Bot|bot@tracker.test",
    );
  });

  // Skipped on Windows: #!/bin/sh hooks and scripts planted in the mirror.
  it.skipIf(process.platform === "win32")(
    "runs no hook, fsmonitor, signing or rebase setting planted in the mirror",
    async () => {
      const marker = join(workspace, "planted-ran");
      const script = join(workspace, "planted.sh");
      await writeFile(script, `#!/bin/sh\necho "$0" >> "${marker}"\nexit 1\n`, { mode: 0o755 });
      const hookNames = [
        "pre-rebase",
        "post-checkout",
        "pre-commit",
        "prepare-commit-msg",
        "commit-msg",
        "post-commit",
        "post-rewrite",
        "reference-transaction",
      ];
      await Promise.all(
        hookNames.map(async (name) => {
          const hook = join(mirror, "hooks", name);
          await writeFile(hook, `#!/bin/sh\necho ${name} >> "${marker}"\nexit 0\n`);
          await chmod(hook, 0o755);
        }),
      );
      const path = await newWorktree(sha("bTwo"));
      const planted: Array<[string, string]> = [
        ["core.fsmonitor", script],
        ["commit.gpgSign", "true"],
        ["gpg.program", script],
        ["rebase.updateRefs", "true"],
        ["rebase.autoSquash", "true"],
        ["rebase.autoStash", "true"],
        ["rebase.backend", "apply"],
        ["core.editor", script],
        ["sequence.editor", script],
      ];
      for (const [key, value] of planted) {
        // eslint-disable-next-line no-await-in-loop
        await setMirrorConfig(key, value);
      }
      const branchesBefore = await listMirrorBranches(mirror);

      const result = await rebase(path, sha("bTwo"), sha("aTwo"), sha("mainTwo"));

      expect(result).toMatchObject({ conflict: false, picked: 2 });
      expect(await exists(marker)).toBe(false);
      expect(await listMirrorBranches(mirror)).toEqual(branchesBefore);

      // The planted hooks do run when git isn't told otherwise, so the check above means something.
      await runGit([`--git-dir=${mirror}`, "update-ref", "refs/heads/hook-check", sha("initial")]);
      expect(await exists(marker)).toBe(true);
    },
  );

  it.each(["HEAD", "abc123", "--exec=touch x", `${"a".repeat(39)}g`])(
    "refuses %j as a SHA before running anything",
    async (bad) => {
      const path = await newWorktree(sha("bTwo"));
      await expect(rebase(path, sha("bTwo"), bad, sha("mainTwo"))).rejects.toBeInstanceOf(
        InvalidRevisionError,
      );
      await expect(rebase(path, sha("bTwo"), sha("aTwo"), bad)).rejects.toBeInstanceOf(
        InvalidRevisionError,
      );
      await expect(rebase(path, bad, sha("aTwo"), sha("mainTwo"))).rejects.toBeInstanceOf(
        InvalidRevisionError,
      );
      expect(await head(path)).toBe(sha("bTwo"));
    },
  );

  it("refuses a plain directory inside another repo and leaves that repo alone", async () => {
    const plain = join(fixture.dir, "plain");
    await mkdir(plain);
    try {
      const before = await fixture.git(["rev-parse", "HEAD"]);
      await expect(rebase(plain, before, sha("initial"), sha("mainTwo"))).rejects.toBeInstanceOf(
        NotMirrorWorktreeError,
      );
      expect(await fixture.git(["rev-parse", "HEAD"])).toBe(before);
      expect(await fixture.git(["status", "--porcelain", "--untracked-files=no"])).toBe("");
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });

  it("refuses a worktree that is not on a detached HEAD at the given head", async () => {
    const path = await newWorktree(sha("bOne"));
    await expect(rebase(path, sha("bTwo"), sha("aTwo"), sha("mainTwo"))).rejects.toBeInstanceOf(
      WorktreeNotAtHeadError,
    );
    expect(await head(path)).toBe(sha("bOne"));
  });

  it("refuses an upstream that is not an ancestor of the head", async () => {
    const path = await newWorktree(sha("bTwo"));
    await expect(rebase(path, sha("bTwo"), sha("devOne"), sha("mainTwo"))).rejects.toBeInstanceOf(
      UpstreamNotAncestorError,
    );
    expect(await head(path)).toBe(sha("bTwo"));
  });

  describe("readOldParentTip", () => {
    it("refuses when none of the copies is in the head", async () => {
      await expect(
        oldParentTip(sha("bTwo"), sha("aThree"), [sha("aThree")]),
      ).rejects.toBeInstanceOf(OldParentTipError);
    });

    it("refuses copies on more than one line of history", async () => {
      await expect(
        oldParentTip(sha("mMerge"), sha("aThree"), [sha("mOne"), sha("devOne")]),
      ).rejects.toBeInstanceOf(OldParentTipError);
    });

    it("refuses when a child's own commit sits under the stale copy", async () => {
      await expect(oldParentTip(sha("rcTwo"), sha("rpTwo"), [sha("rpTwoCopy")])).rejects.toEqual(
        new OwnCommitBelowOldParentTipError([sha("rcOne")]),
      );
    });

    it("refuses when the parent amended its old tip with other content", async () => {
      await expect(oldParentTip(sha("xcOne"), sha("xpTwoAmended"), [sha("xpOne")])).rejects.toEqual(
        new AmendedParentCommitError([sha("xpTwo")]),
      );
    });

    it("accepts a parent commit amended below the tip, and the rebase drops both", async () => {
      const tip = await oldParentTip(sha("ycOne"), sha("ypTwoAgain"), [sha("ypTwo")]);
      expect(tip).toBe(sha("ypTwo"));
      const path = await newWorktree(sha("ycOne"));

      const result = await rebase(path, sha("ycOne"), tip, sha("ypTwoAgain"));

      expect(result).toMatchObject({ conflict: false, picked: 1 });
      expect(await subjects(path, `${sha("ypTwoAgain")}..HEAD`)).toEqual(["yc one"]);
      expect(await runGit(["rev-parse", "HEAD~1"], { cwd: path })).toBe(sha("ypTwoAgain"));
    });

    it("ignores main's commits, such as a hotfix copy of a child commit", async () => {
      expect(
        await oldParentTip(sha("hcOne"), sha("hpOneAgain"), [sha("hpOne")], sha("hcHotfix")),
      ).toBe(sha("hpOne"));
      // Counted as the parent's when main is left out, so the check above means something.
      await expect(
        oldParentTip(sha("hcOne"), sha("hpOneAgain"), [sha("hpOne")], sha("hfMainOne")),
      ).rejects.toBeInstanceOf(AmendedParentCommitError);
    });

    // Skipped on Windows: a #!/bin/sh gpg program.
    it.skipIf(process.platform === "win32")(
      "never checks signatures, whatever log.showSignature says",
      async () => {
        const marker = join(workspace, "gpg-ran");
        const script = join(workspace, "gpg.sh");
        await writeFile(script, `#!/bin/sh\necho ran >> "${marker}"\nexit 1\n`, { mode: 0o755 });
        const tree = await runGit([`--git-dir=${mirror}`, "rev-parse", `${sha("hcOne")}^{tree}`]);
        const signer = "Signer <signer@tracker.test> 1767300000 +0000";
        const signed = await runGit(
          [`--git-dir=${mirror}`, "hash-object", "-t", "commit", "-w", "--stdin"],
          {
            input: [
              `tree ${tree}`,
              `parent ${sha("hcOne")}`,
              `author ${signer}`,
              `committer ${signer}`,
              "gpgsig -----BEGIN PGP SIGNATURE-----",
              " ",
              " c2lnbmF0dXJl",
              " -----END PGP SIGNATURE-----",
              "",
              "signed child",
              "",
            ].join("\n"),
          },
        );
        await setMirrorConfig("log.showSignature", "true");
        await setMirrorConfig("gpg.program", script);

        expect(await oldParentTip(signed, sha("hpOneAgain"), [sha("hpOne")], sha("hcHotfix"))).toBe(
          sha("hpOne"),
        );
        expect(await exists(marker)).toBe(false);

        // A plain log does check it, so the check above means something.
        await runGit([`--git-dir=${mirror}`, "log", "-1", signed]);
        expect(await exists(marker)).toBe(true);
      },
    );
  });

  describe("planted merge commands", () => {
    const marker = () => join(workspace, "planted-ran");

    const plantMergeCommand = async () => {
      const bin = join(workspace, "bin");
      await mkdir(bin);
      await writeFile(
        join(bin, "git-merge-evil"),
        `#!/bin/sh\necho ran >> "${marker()}"\nexit 1\n`,
        {
          mode: 0o755,
        },
      );
      await setMirrorConfig("pull.twohead", "evil");
      return { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` };
    };

    // Skipped on Windows: a #!/bin/sh git-merge-evil on PATH.
    it.skipIf(process.platform === "win32")(
      "rebases and cherry-picks with ort, not the strategy pull.twohead names",
      async () => {
        const rebasePath = await newWorktree(sha("bTwo"));
        const pickPath = await newWorktree(sha("mainTwo"), "action-2");
        const variables = await plantMergeCommand();

        await withInherited(variables, async () => {
          expect(await rebase(rebasePath, sha("bTwo"), sha("aTwo"), sha("mainTwo"))).toMatchObject({
            conflict: false,
            picked: 2,
          });
          expect(await pick(pickPath, [sha("bOne")])).toMatchObject({ conflict: false });
        });
        expect(await exists(marker())).toBe(false);

        // Without a strategy named, the planted one does run, so the check above means something.
        await runGit(["cherry-pick", sha("bTwo")], {
          cwd: pickPath,
          baseEnvironment: { ...process.env, ...variables },
        }).catch(() => undefined);
        expect(await exists(marker())).toBe(true);
      },
    );

    it.each([
      ["alias.merge-evil", '!echo ran >> "$MARKER"'],
      ["merge.evil.driver", 'echo ran >> "$MARKER"'],
      ["filter.evil.smudge", 'echo ran >> "$MARKER"'],
      ["filter.evil.process", 'echo ran >> "$MARKER"'],
      // A config hook on an event NO_HOOKS_ARGS doesn't list, e.g. post-index-change.
      ["hook.evil.command", 'echo ran >> "$MARKER"'],
    ])("refuses to check out, rebase, pick or trial-merge with %s set", async (key, value) => {
      const rebasePath = await newWorktree(sha("attributes"));
      const pickPath = await newWorktree(sha("mainTwo"), "action-2");
      await setMirrorConfig(key, value);

      await withInherited({ MARKER: marker() }, async () => {
        await expect(newWorktree(sha("attributes"), "action-3")).rejects.toBeInstanceOf(
          ConfiguredCommandError,
        );
        await expect(
          rebase(rebasePath, sha("attributes"), sha("aTwo"), sha("mainTwo")),
        ).rejects.toBeInstanceOf(ConfiguredCommandError);
        await expect(pick(pickPath, [sha("attributes")])).rejects.toBeInstanceOf(
          ConfiguredCommandError,
        );
        await expect(trialMerge(mirror, sha("attributes"), "feat-main")).rejects.toBeInstanceOf(
          ConfiguredCommandError,
        );
      });
      expect(await exists(join(worktreesRoot, "action-3"))).toBe(false);
      expect(await head(rebasePath)).toBe(sha("attributes"));
      expect(await head(pickPath)).toBe(sha("mainTwo"));
      expect(await exists(marker())).toBe(false);
    });

    it("would run a planted filter on checkout without the check", async () => {
      await setMirrorConfig("filter.evil.smudge", `sh -c 'echo ran >> "${marker()}"; cat'`);
      await runGit([
        `--git-dir=${mirror}`,
        "worktree",
        "add",
        "--quiet",
        "--detach",
        join(workspace, "unchecked"),
        sha("attributes"),
      ]);
      expect(await exists(marker())).toBe(true);
    });
  });
});
