import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createFixtureRepo, type FixtureRepo } from "./repo-builder.js";

describe("createFixtureRepo", () => {
  let repo: FixtureRepo | undefined;

  afterEach(async () => {
    await repo?.dispose();
  });

  it("builds branches, commits and a cherry-pick with the -x trailer", async () => {
    repo = await createFixtureRepo({ initialBranch: "master" });
    await repo.commit("base", { "README.md": "base\n" });
    await repo.branch("dev");

    await repo.checkout("master");
    await repo.branch("fix/x");
    const fix = await repo.commit("fix x", { "x.txt": "fixed\n" });

    await repo.checkout("dev");
    await repo.branch("fix/x--dev");
    await repo.cherryPick(fix);

    const message = await repo.git(["log", "-1", "--format=%B"]);
    expect(message).toContain(`(cherry picked from commit ${fix})`);
    expect(await repo.branches()).toEqual(["dev", "fix/x", "fix/x--dev", "master"]);
  });

  it("dates author and committer from the given clock", async () => {
    const at = new Date("2026-10-20T08:30:00Z");
    repo = await createFixtureRepo({ clock: () => at });
    await repo.commit("dated", { "d.txt": "d\n" });

    const seconds = String(at.getTime() / 1000);
    expect(await repo.git(["log", "-1", "--format=%at %ct"])).toBe(`${seconds} ${seconds}`);
  });

  it("creates the repo under the given parent directory, and dispose removes it", async () => {
    const parent = await mkdtemp(join(tmpdir(), "tracker-fixture-parent-"));
    try {
      repo = await createFixtureRepo({ parentDirectory: parent });

      expect(repo.dir.startsWith(`${parent}${sep}`)).toBe(true);
      await repo.dispose();
      expect(await readdir(parent)).toEqual([]);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("records merges as merge commits", async () => {
    repo = await createFixtureRepo({ initialBranch: "dev" });
    await repo.commit("base", { "a.txt": "a\n" });
    await repo.branch("feature/y");
    await repo.commit("y", { "y.txt": "y\n" });
    await repo.checkout("dev");
    await repo.merge("feature/y");

    const parents = await repo.git(["log", "-1", "--format=%P"]);
    expect(parents.split(" ")).toHaveLength(2);
  });
});
