import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";

import { runGit } from "../git/run.js";

import { listCommitAuthorsNotIn, readMirrorBranchSha } from "./mirror-git.js";

const jane = { name: "Jane Doe", email: "jane@company.example" };
const sam = { name: "Sam Roe", email: "sam@company.example" };

describe("mirror branch reads for actions", () => {
  let fixture: FixtureRepo;
  let workspace: string;
  let mirror: string;
  const tips: Record<string, string> = {};

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    tips.master = await fixture.commit("initial", { "README.md": "hello\n" });
    await fixture.branch("dev");
    tips.dev = await fixture.commit("dev work", { "dev.txt": "dev\n" });
    await fixture.checkout("master");
    await fixture.branch("feature/login");
    tips.mine = await fixture.commit("login", { "login.txt": "one\n" }, jane);
    tips.theirs = await fixture.commit("login fix", { "login.txt": "two\n" }, sam);
    workspace = await mkdtemp(join(tmpdir(), "tracker-mirror-reads-"));
    mirror = join(workspace, "mirror.git");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, mirror]);
  });

  afterAll(async () => {
    try {
      await fixture?.dispose();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("reads a branch tip, and null for a branch the mirror lacks", async () => {
    expect(await readMirrorBranchSha(mirror, "feature/login")).toBe(tips.theirs);
    expect(await readMirrorBranchSha(mirror, "dev")).toBe(tips.dev);
    expect(await readMirrorBranchSha(mirror, "feature/missing")).toBeNull();
  });

  it("lists the commits on a tip that no excluded branch has, with their authors", async () => {
    const commits = await listCommitAuthorsNotIn(mirror, tips.theirs ?? "", [
      "master",
      "dev",
      "no-such-branch",
    ]);

    expect(commits).toEqual([
      { sha: tips.theirs, authorName: "Sam Roe", authorEmail: "sam@company.example" },
      { sha: tips.mine, authorName: "Jane Doe", authorEmail: "jane@company.example" },
    ]);
  });

  it("refuses a tip that is not a SHA", async () => {
    await expect(listCommitAuthorsNotIn(mirror, "--all", [])).rejects.toThrow(
      /Invalid commit SHA/u,
    );
  });
});
