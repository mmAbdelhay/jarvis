import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";

import { runGit } from "../git/run.js";

import { InvalidRevisionError } from "./commit-reads.js";
import { createMirror, fetchMirror, mirrorPath } from "./mirror-git.js";
import {
  excludeOwnCommits,
  listUnrelatedCommits,
  MissingTargetBranchError,
  parseMergeTreeOutput,
  trialMerge,
  UnrelatedHistoriesError,
} from "./mirror-merge.js";

describe("parseMergeTreeOutput", () => {
  it("drops the tree id and keeps each path once", () => {
    expect(parseMergeTreeOutput("tree\0a.txt\0dir/b c.txt\0a.txt\0")).toEqual([
      "a.txt",
      "dir/b c.txt",
    ]);
  });

  it("reads a clean merge as no paths", () => {
    expect(parseMergeTreeOutput("tree\0")).toEqual([]);
  });
});

describe("excludeOwnCommits", () => {
  it("keeps the order and drops the own ones", () => {
    const commits = [{ sha: "c" }, { sha: "b" }, { sha: "a" }];
    expect(excludeOwnCommits(commits, ["b"])).toEqual([{ sha: "c" }, { sha: "a" }]);
  });
});

describe("trial merge and unrelated commits on a mirror", () => {
  let fixture: FixtureRepo;
  let workspace: string;
  let mirror: string;
  const shas: Record<string, string> = {};

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    await fixture.commit("initial", { "README.md": "hello\n", "shared.txt": "base\n" });
    await fixture.branch("dev");
    shas.devOne = await fixture.commit("dev one", { "dev.txt": "dev\n" });
    shas.devTwo = await fixture.commit("dev two", { "shared.txt": "dev change\n" });
    await fixture.checkout("master");
    await fixture.branch("feature/clean");
    shas.clean = await fixture.commit("clean feature", { "feature.txt": "feature\n" });
    await fixture.checkout("master");
    await fixture.branch("feature/conflict");
    shas.conflict = await fixture.commit("conflicting feature", {
      "shared.txt": "feature change\n",
      "other.txt": "other\n",
    });
    // Flow B: branched from dev, sent to master.
    await fixture.checkout("dev");
    await fixture.branch("feature/from-dev");
    shas.fromDev = await fixture.commit("from dev", { "b.txt": "b\n" });
    // Flow H: dev merged into a branch from master.
    await fixture.checkout("master");
    await fixture.branch("feature/merged-dev");
    shas.mergedOwn = await fixture.commit("merged own", { "m.txt": "m\n" });
    shas.mergedMerge = await fixture.merge("dev");
    await fixture.git(["switch", "--quiet", "--orphan", "orphan"]);
    shas.orphan = await fixture.commit("orphan", { "orphan.txt": "orphan\n" });
    await fixture.checkout("master");

    workspace = await mkdtemp(join(tmpdir(), "tracker-merge-test-"));
    const remote = join(workspace, "remote.git");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
    mirror = mirrorPath(join(workspace, "mirrors"), "repo-1");
    await createMirror({
      path: mirror,
      remoteUrl: remote,
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });
    await fetchMirror({ path: mirror, timeoutMilliseconds: 60_000 });
  });

  afterAll(async () => {
    try {
      await fixture?.dispose();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  const tip = (branch: string) => runGit([`--git-dir=${mirror}`, "rev-parse", branch]);

  describe("trialMerge", () => {
    it("reads a clean merge", async () => {
      const result = await trialMerge(mirror, shas.clean ?? "", "dev");
      expect(result).toEqual({ clean: true, conflictingFiles: [], targetSha: await tip("dev") });
    });

    it("lists the conflicting files only", async () => {
      const result = await trialMerge(mirror, shas.conflict ?? "", "dev");
      expect(result.clean).toBe(false);
      expect(result.conflictingFiles).toEqual(["shared.txt"]);
    });

    it("takes a branch ref as the source", async () => {
      const result = await trialMerge(mirror, "refs/heads/feature/conflict", "dev");
      expect(result.conflictingFiles).toEqual(["shared.txt"]);
    });

    it("changes no ref in the mirror", async () => {
      const before = await runGit([`--git-dir=${mirror}`, "for-each-ref"]);
      await trialMerge(mirror, shas.conflict ?? "", "dev");
      expect(await runGit([`--git-dir=${mirror}`, "for-each-ref"])).toBe(before);
    });

    it("fails with a typed error when the target branch is missing", async () => {
      await expect(trialMerge(mirror, shas.clean ?? "", "uat")).rejects.toBeInstanceOf(
        MissingTargetBranchError,
      );
    });

    it("fails with a typed error on unrelated histories", async () => {
      await expect(trialMerge(mirror, shas.orphan ?? "", "dev")).rejects.toBeInstanceOf(
        UnrelatedHistoriesError,
      );
    });

    it.each(["--output=x", "HEAD~1", "dev"])("refuses the source %j", async (source) => {
      await expect(trialMerge(mirror, source, "dev")).rejects.toBeInstanceOf(InvalidRevisionError);
    });

    it("refuses a target name that reads as a revision expression", async () => {
      await expect(trialMerge(mirror, shas.clean ?? "", "dev~1")).rejects.toBeInstanceOf(
        InvalidRevisionError,
      );
    });
  });

  describe("listUnrelatedCommits", () => {
    it("finds nothing for a branch made from the target", async () => {
      const result = await listUnrelatedCommits(mirror, shas.clean ?? "", "master", [
        shas.clean ?? "",
      ]);
      expect(result).toEqual({ targetSha: await tip("master"), commits: [] });
    });

    it("lists dev's commits for a branch made from dev and sent to master (flow B)", async () => {
      const result = await listUnrelatedCommits(mirror, shas.fromDev ?? "", "master", [
        shas.fromDev ?? "",
      ]);
      expect(result.commits).toEqual([
        { sha: shas.devTwo, subject: "dev two" },
        { sha: shas.devOne, subject: "dev one" },
      ]);
    });

    it("lists dev's commits merged into the branch, not the merge itself (flow H)", async () => {
      const result = await listUnrelatedCommits(mirror, shas.mergedMerge ?? "", "master", [
        shas.mergedOwn ?? "",
      ]);
      expect(result.commits.map((commit) => commit.sha).sort()).toEqual(
        [shas.devOne, shas.devTwo].sort(),
      );
    });

    it("finds nothing when the target already holds the other side", async () => {
      const result = await listUnrelatedCommits(mirror, shas.mergedMerge ?? "", "dev", [
        shas.mergedOwn ?? "",
      ]);
      expect(result.commits).toEqual([]);
    });

    it("refuses a change-set entry that is not a full SHA", async () => {
      await expect(
        listUnrelatedCommits(mirror, shas.clean ?? "", "master", ["--all"]),
      ).rejects.toBeInstanceOf(InvalidRevisionError);
    });
  });
});
