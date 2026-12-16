import { access, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EnvironmentBranchUnreadableError } from "@jarvis/core/tracker";

import {
  countGitCalls,
  createIdentityHarness,
  ENVIRONMENT_BRANCHES,
  type IdentityHarness,
  runWithGitHeld,
} from "../__fixtures__/identity-harness.js";
import { runGit } from "../git/run.js";
import { deletedBranchRef, listDeletedBranchRefs } from "../mirror/mirror-delete.js";
import { fetchMirror } from "../mirror/mirror-git.js";
import {
  getCommitPatchIds,
  patchIdScheme,
  setCommitPatchIds,
} from "../settings/commit-patch-ids.js";
import {
  getTrackedBranch,
  listTrackedBranches,
  writeTrackedBranchSightings,
} from "../settings/tracked-branches.js";

import {
  isExcludedBranch,
  matchesBranchPattern,
  trackRepositoryBranches,
} from "./branch-tracking.js";
import { computeChangeSet } from "./change-set.js";
import { computeBranchPresence } from "./presence.js";

// Jarvis: the platform each timed git run is given, kept apart so PT's assertions stay as they are.
const timedGitPlatforms = vi.hoisted(() => [] as Array<NodeJS.Platform | undefined>);

// Records the platform of each timed run; the real git still runs.
vi.mock("../git/run.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../git/run.js")>();
  const record = (options: { timeoutMilliseconds?: number; platform?: NodeJS.Platform } = {}) => {
    if (options.timeoutMilliseconds !== undefined) {
      timedGitPlatforms.push(options.platform);
    }
  };
  return {
    ...actual,
    runGit: (...args: Parameters<typeof actual.runGit>) => {
      record(args[1]);
      return actual.runGit(...args);
    },
    runGitPipeline: (...args: Parameters<typeof actual.runGitPipeline>) => {
      record(args[2]);
      return actual.runGitPipeline(...args);
    },
  };
});

describe("matchesBranchPattern", () => {
  it.each([
    ["release/1.0", "release/*", true],
    ["dependabot/npm_and_yarn/lodash-4.17.21", "dependabot/*", true],
    ["feature/x", "*", true],
    ["release/a/b", "release/**", true],
    ["release", "release/**", false],
    ["release", "release/*", false],
    ["release-1", "release-?", true],
    ["release-12", "release-?", false],
    ["release/", "release?", true],
    ["tmp/1", "tmp?1", true],
    ["a.b", "a.b", true],
    ["axb", "a.b", false],
    ["a+b", "a+b", true],
    ["aab", "a+b", false],
    ["x[1]", "x[1]", true],
    ["x1", "x[1]", false],
    ["feature/(x)", "feature/(x)", true],
    ["a^b$", "a^b$", true],
    ["a\\b", "a\\b", true],
    ["Feature/x", "feature/*", false],
    ["feature/X", "feature/x", false],
    ["dependabot/npm/x", "**", true],
    ["x", "", false],
    ["", "", false],
  ])("%s against %s is %s", (name, pattern, expected) => {
    expect(matchesBranchPattern(name, pattern)).toBe(expected);
  });

  it.each([
    ["🚀", "?", true],
    ["x𝟘y", "x?y", true],
    ["x𝟘y", "x??y", false],
    ["feature/🚀-launch", "feature/?-*", true],
    ["🚀🚀", "?", false],
  ])("%s against %s is %s, one code point per ?", (name, pattern, expected) => {
    expect(matchesBranchPattern(name, pattern)).toBe(expected);
  });

  // A generous bound: a backtracking matcher takes seconds to forever on these, a linear one well under.
  it.each([
    ["*a*a*a*a*a*ab", 100],
    ["*a*a*a*a*a*ab", 120],
    ["**a**a**a**a**a**ab", 100],
    ["**a**a**a**a**a**ab", 120],
    [`${"*a".repeat(50)}b`, 1000],
  ])("rejects %s against %i a characters quickly", (pattern, length) => {
    const started = performance.now();
    expect(matchesBranchPattern("a".repeat(length), pattern)).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("still matches a many-star pattern quickly when the name fits", () => {
    const started = performance.now();
    expect(matchesBranchPattern(`${"a".repeat(1000)}b`, `${"*a".repeat(50)}b`)).toBe(true);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("excludes a branch any pattern matches", () => {
    expect(isExcludedBranch("tmp-1", ["release/*", "tmp-?"])).toBe(true);
    expect(isExcludedBranch("feature/x", ["release/*", "tmp-?"])).toBe(false);
    expect(isExcludedBranch("feature/x", [])).toBe(false);
  });
});

describe("trackRepositoryBranches", { timeout: 120_000 }, () => {
  let h: IdentityHarness;

  beforeEach(async () => {
    h = await createIdentityHarness();
  });

  afterEach(async () => {
    // Unset when createIdentityHarness threw: it removed what it had made before it did.
    await (h as IdentityHarness | undefined)?.dispose();
  });

  const names = () => listTrackedBranches(h.database, h.repositoryId).map(({ name }) => name);

  it("records branches gone from the remote as deleted, and counts them", async () => {
    await h.nb("a");
    await h.c("A1");
    await h.nb("b");
    await h.c("B1");
    expect(await h.sync()).toMatchObject({ tracked: 2, written: 2, markedDeleted: 0 });

    await h.sw("dev");
    await h.repo.git(["branch", "--quiet", "-D", "a"]);
    expect(await h.sync()).toMatchObject({ tracked: 1, markedDeleted: 1 });
    expect(names()).toEqual(["b"]);
  });

  it("never tracks a deleted branch's restore ref, and reads change sets as before", async () => {
    await h.nb("a");
    const a1 = await h.c("A1");
    await h.nb("b");
    await h.c("B1");
    await h.sync();
    const before = await h.changeSetNames("b");

    // As spec 021's delete leaves it: the commit kept under refs/tracker, the branch gone.
    await runGit([`--git-dir=${h.mirrorPath}`, "update-ref", deletedBranchRef("a", a1), a1]);
    await h.sw("dev");
    await h.repo.git(["branch", "--quiet", "-D", "a"]);
    expect(await h.sync()).toMatchObject({ tracked: 1, markedDeleted: 1 });
    expect(names()).toEqual(["b"]);
    expect(await h.changeSetNames("b")).toEqual(before);
    expect(await listDeletedBranchRefs(h.mirrorPath)).toEqual([{ branch: "a", sha: a1 }]);
  });

  it("never marks everything deleted from an empty listing", async () => {
    await h.nb("a");
    await h.c("A1");
    await h.sync();
    for (const ref of ["refs/heads/a", "refs/heads/dev", "refs/heads/uat", "refs/heads/master"]) {
      // One ref update at a time: they share the mirror's lock.
      // eslint-disable-next-line no-await-in-loop
      await runGit([`--git-dir=${h.mirrorPath}`, "update-ref", "-d", ref]);
    }

    expect(await h.track()).toMatchObject({ tracked: 0, markedDeleted: 0 });
    expect(names()).toEqual(["a"]);
  });

  it("never marks anything deleted from an empty listing, whatever the exclusions", async () => {
    await h.nb("a");
    await h.c("A1");
    await h.sync();
    for (const ref of ["refs/heads/a", "refs/heads/dev", "refs/heads/uat", "refs/heads/master"]) {
      // eslint-disable-next-line no-await-in-loop
      await runGit([`--git-dir=${h.mirrorPath}`, "update-ref", "-d", ref]);
    }
    h.exclusions = ["a"];

    expect(await h.track()).toMatchObject({ markedDeleted: 0 });
    expect(names()).toEqual(["a"]);
  });

  it("marks a tracked branch deleted once an exclusion covers it", async () => {
    await h.nb("a");
    await h.c("A1");
    await h.nb("b");
    await h.c("B1");
    await h.sync();
    h.exclusions = ["a"];

    expect(await h.track()).toMatchObject({ tracked: 1, markedDeleted: 1 });
    expect(names()).toEqual(["b"]);
    expect(h.stored("a")?.deletedAt).not.toBeNull();
  });

  it("marks a tracked branch deleted once it becomes an environment branch", async () => {
    await h.nb("a");
    await h.c("A1");
    await h.nb("b");
    await h.c("B1");
    await h.sync();

    const result = await trackRepositoryBranches({
      database: h.database,
      repositoryId: h.repositoryId,
      mirrorPath: h.mirrorPath,
      environmentBranches: [...ENVIRONMENT_BRANCHES, "a"],
      exclusions: [],
      gitVersion: h.gitVersion,
      at: new Date("2026-11-05T00:00:00Z"),
    });

    expect(result).toMatchObject({ tracked: 1, markedDeleted: 1 });
    expect(names()).toEqual(["b"]);
  });

  it("writes nothing when the beforeWrite check throws inside the transaction", async () => {
    await h.nb("a");
    await h.c("A1");
    await h.sync();
    await h.sw("dev");
    await h.repo.git(["branch", "--quiet", "-D", "a"]);
    await h.nb("b");
    await h.c("B1");
    await fetchOnly(h);
    let inTransaction = false;

    await expect(
      trackRepositoryBranches({
        database: h.database,
        repositoryId: h.repositoryId,
        mirrorPath: h.mirrorPath,
        environmentBranches: ENVIRONMENT_BRANCHES,
        exclusions: [],
        gitVersion: h.gitVersion,
        at: new Date("2026-11-05T00:00:00Z"),
        beforeWrite: () => {
          inTransaction = h.database.isTransaction;
          throw new Error("renamed");
        },
      }),
    ).rejects.toThrow("renamed");

    expect(inTransaction).toBe(true);
    expect(names()).toEqual(["a"]);
    expect(h.stored("a")?.deletedAt).toBeNull();
  });

  // POSIX only: the harness wraps git in a #!/bin/sh script.
  it.skipIf(process.platform === "win32")(
    "writes nothing and rejects with the reason when cancelled mid-run",
    async () => {
      await h.nb("a");
      await h.c("A1");
      await h.nb("b");
      await h.c("B1");
      await fetchOnly(h);
      const controller = new AbortController();
      const reason = new Error("cancelled");

      const run = runWithGitHeld(
        ENVIRONMENT_LINE_WALK,
        () =>
          trackRepositoryBranches({
            database: h.database,
            repositoryId: h.repositoryId,
            mirrorPath: h.mirrorPath,
            environmentBranches: ENVIRONMENT_BRANCHES,
            exclusions: [],
            gitVersion: h.gitVersion,
            at: new Date("2026-11-05T00:00:00Z"),
            signal: controller.signal,
          }),
        () => {
          controller.abort(reason);
        },
      );

      await expect(run).rejects.toBe(reason);
      expect(names()).toEqual([]);
    },
  );

  // POSIX only: the harness wraps git in a #!/bin/sh script.
  it.skipIf(process.platform === "win32")(
    "leaves a branch a concurrent sync saw again undeleted",
    async () => {
      await h.nb("a");
      await h.c("A1");
      await h.sync();
      await h.sw("dev");
      await h.repo.git(["branch", "--quiet", "-D", "a"]);
      // A new branch, so this run walks the environment lines after reading the stored rows.
      await h.nb("b");
      const newer = await h.c("B1");
      await fetchOnly(h);

      const result = await runWithGitHeld(
        ENVIRONMENT_LINE_WALK,
        () => h.track(),
        () =>
          writeTrackedBranchSightings(
            h.database,
            h.repositoryId,
            [{ name: "a", headSha: newer, forkPoint: { action: "keep" } }],
            new Date("2026-11-05T00:00:00Z"),
          ),
      );

      expect(result.markedDeleted).toBe(0);
      expect(h.stored("a")).toMatchObject({ headSha: newer, deletedAt: null });
      expect(names()).toEqual(["a", "b"]);
    },
  );

  // POSIX only: the harness wraps git in a #!/bin/sh script.
  it.skipIf(process.platform === "win32")(
    "skips a sighting when a concurrent sync moved the row on",
    async () => {
      await h.nb("a");
      await h.c("A1");
      await h.sync();
      await h.c("A2");
      await fetchOnly(h);
      const elsewhere = await h.rev("dev");

      const result = await runWithGitHeld(
        ENVIRONMENT_LINE_WALK,
        () => h.track(),
        () =>
          writeTrackedBranchSightings(
            h.database,
            h.repositoryId,
            [{ name: "a", headSha: elsewhere, forkPoint: { action: "keep" } }],
            new Date("2026-11-05T00:00:00Z"),
          ),
      );

      expect(result).toMatchObject({ written: 0, skippedStale: 1 });
      expect(h.stored("a")?.headSha).toBe(elsewhere);
    },
  );

  it("lists a branch whose tip is not a commit as unreadable and tracks the others", async () => {
    await h.nb("a");
    await h.c("A1");
    await fetchOnly(h);
    await writeMirrorRef(h, "broken", await writeMirrorBlob(h));

    expect(await h.track()).toMatchObject({ tracked: 2, written: 1, unreadable: ["broken"] });
    expect(await h.forkName("a")).toBe("D1");
    expect(h.stored("broken")).toBeUndefined();
  });

  it("fails the run, writing nothing, when an environment tip is not a commit", async () => {
    await h.nb("a");
    await h.c("A1");
    await h.sync();
    const before = h.stored("a");
    await h.c("A2");
    await h.nb("b");
    await h.c("B1");
    await fetchOnly(h);
    await writeMirrorRef(h, "dev", await writeMirrorBlob(h));
    const sha = await h.rev("a~1");
    setCommitPatchIds(
      h.database,
      h.repositoryId,
      "verbatim@git-1.0.0",
      new Map([[sha, { kind: "empty" }]]),
      new Date(),
    );

    const error = await h.track().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(EnvironmentBranchUnreadableError);
    expect(error).toMatchObject({ branch: "dev", repositoryId: h.repositoryId });
    expect(h.stored("a")).toEqual(before);
    expect(h.stored("b")).toBeUndefined();
    expect(getCommitPatchIds(h.database, h.repositoryId, "verbatim@git-1.0.0", [sha]).size).toBe(1);
  });

  it("prunes patch-ids of other schemes with the run's writes", async () => {
    const sha = await h.rev("dev");
    const at = new Date();
    setCommitPatchIds(
      h.database,
      h.repositoryId,
      "verbatim@git-1.0.0",
      new Map([[sha, { kind: "empty" }]]),
      at,
    );
    setCommitPatchIds(
      h.database,
      h.repositoryId,
      patchIdScheme(h.gitVersion),
      new Map([[sha, { kind: "empty" }]]),
      at,
    );

    await h.sync();

    expect(getCommitPatchIds(h.database, h.repositoryId, "verbatim@git-1.0.0", [sha]).size).toBe(0);
    expect(
      getCommitPatchIds(h.database, h.repositoryId, patchIdScheme(h.gitVersion), [sha]).size,
    ).toBe(1);
  });

  it("keeps an unchanged branch as it was, refreshing only when it was last seen", async () => {
    await h.nb("a");
    await h.c("A1");
    await h.sync();
    const before = h.stored("a");

    expect(await h.sync()).toMatchObject({ tracked: 1, written: 1, skippedStale: 0 });
    expect(h.stored("a")).toMatchObject({
      headSha: before?.headSha,
      forkPointSha: before?.forkPointSha,
      firstSeenAt: before?.firstSeenAt,
    });
  });

  // POSIX only: the harness wraps git in a #!/bin/sh script.
  it.skipIf(process.platform === "win32")(
    "records no fork point, and walks nothing, when the repo has no environment branch",
    async () => {
      await h.nb("a");
      await h.c("A1");
      await fetchOnly(h);

      const { calls } = await countGitCalls(() =>
        trackRepositoryBranches({
          database: h.database,
          repositoryId: h.repositoryId,
          mirrorPath: h.mirrorPath,
          environmentBranches: [],
          exclusions: [],
          gitVersion: h.gitVersion,
          at: new Date(),
        }),
      );

      expect(calls).toHaveLength(1);
      expect(h.stored("a")?.forkPointSha).toBeNull();
    },
  );

  // POSIX only: the harness wraps git in a #!/bin/sh script.
  it.skipIf(process.platform === "win32")(
    "never passes a branch name to git, however hostile",
    async () => {
      const tip = await h.c("D2");
      const hostile = ["-x", "--output=pwned", "fé/ünï", `it's"q`, "a;rm$IFS-rf"];
      for (const name of hostile) {
        // eslint-disable-next-line no-await-in-loop
        await h.repo.git(["update-ref", `refs/heads/${name}`, tip]);
      }

      const { calls } = await countGitCalls(() => h.sync());
      // The test's own directories have random temp names, which may hold "-x".
      const withoutTestPaths = calls.map((call) =>
        call
          .replaceAll(dirname(h.mirrorPath), "<workspace>")
          .replaceAll(h.repo.dir, "<repo>")
          .replaceAll(tmpdir(), "<tmp>"),
      );

      expect(names()).toEqual(hostile.toSorted());
      for (const name of hostile) {
        expect(withoutTestPaths.filter((call) => call.includes(name))).toEqual([]);
      }
      await expect(access(join(h.repo.dir, "pwned"))).rejects.toThrow();
      expect(await h.forkName("-x")).toBe("D2");
    },
  );

  // Jarvis: the entry point's platform reaches every timed git run of tracking, change sets and
  // presence, so a timeout stops it the right way (process groups are POSIX only).
  it("passes the given platform to every timed git run", async () => {
    await h.nb("a");
    await h.c("A1");
    await h.c("A2");
    await fetchMirror({ path: h.mirrorPath, timeoutMilliseconds: 60_000 });
    const platform = "linux" as const;
    const platformsOf = async (run: () => Promise<unknown>) => {
      timedGitPlatforms.length = 0;
      await run();
      return new Set(timedGitPlatforms);
    };

    const tracking = await platformsOf(() =>
      trackRepositoryBranches({
        database: h.database,
        repositoryId: h.repositoryId,
        mirrorPath: h.mirrorPath,
        environmentBranches: ENVIRONMENT_BRANCHES,
        exclusions: [],
        gitVersion: h.gitVersion,
        at: new Date("2026-11-01T00:00:00Z"),
        platform,
      }),
    );
    const row = getTrackedBranch(h.database, h.repositoryId, "a");
    if (row === undefined) {
      throw new Error("Branch a is not tracked");
    }
    const request = {
      database: h.database,
      mirrorPath: h.mirrorPath,
      repositoryId: h.repositoryId,
      branch: "a",
      headSha: row.headSha,
      forkPointSha: row.forkPointSha,
      environmentBranches: ENVIRONMENT_BRANCHES,
      gitVersion: h.gitVersion,
      at: new Date("2026-11-02T00:00:00Z"),
      platform,
    };
    const changeSet = await platformsOf(() => computeChangeSet(request));
    const presence = await platformsOf(() =>
      computeBranchPresence({ ...request, environment: "uat", environmentBranch: "uat" }),
    );

    expect({ tracking, changeSet, presence }).toEqual({
      tracking: new Set(["linux"]),
      changeSet: new Set(["linux"]),
      presence: new Set(["linux"]),
    });
  });

  describe("with about 100 branches", () => {
    const BRANCHES = 100;

    const isWholeLineWalk = (call: string) =>
      call.includes("rev-list") &&
      !call.includes("--max-count=") &&
      !call.includes(" ^") &&
      !call.includes("--stdin");

    // One commit each on top of `start`, written straight to refs: two processes a branch.
    const addCommitOnEach = async (start: (i: number) => Promise<string>) => {
      const tree = await h.repo.git(["rev-parse", "dev^{tree}"]);
      // In order: each step needs the last one's SHA, and refs share one lock.
      /* eslint-disable no-await-in-loop */
      for (let i = 0; i < BRANCHES; i++) {
        const parent = await start(i);
        const commit = await h.repo.git(["commit-tree", tree, "-p", parent, "-m", `B${i}`]);
        await h.repo.git(["update-ref", `refs/heads/branch-${i}`, commit]);
      }
      /* eslint-enable no-await-in-loop */
    };

    // POSIX only: the harness wraps git in a #!/bin/sh script.
    it.skipIf(process.platform === "win32")(
      "reads each environment line once and walks each branch a page at a time",
      async () => {
        // dev is still at D1 here.
        const d1 = await h.rev("dev");
        await addCommitOnEach(() => Promise.resolve(d1));
        await fetchOnly(h);

        const first = await countGitCalls(() => h.track());
        expect(first.result).toMatchObject({ tracked: BRANCHES, written: BRANCHES });
        expect(first.calls.filter(isWholeLineWalk)).toHaveLength(3);
        // The listing, three environment lines, one short walk per new branch.
        expect(first.calls).toHaveLength(1 + 3 + BRANCHES);
        expect(first.calls.filter((call) => call.includes("--max-count=1024"))).toHaveLength(
          BRANCHES,
        );
        expect(await h.forkName("branch-7")).toBe("D1");

        // Nothing moved, so nothing to derive or compare: the listing alone.
        const unchanged = await countGitCalls(() => h.track());
        expect(unchanged.calls).toHaveLength(1);

        await addCommitOnEach((i) => h.rev(`branch-${i}`));
        await fetchOnly(h);
        const moved = await countGitCalls(() => h.track());
        expect(moved.calls.filter(isWholeLineWalk)).toHaveLength(3);
        // Plus one batched check that the old heads exist, and one `old..new` read per branch.
        expect(moved.calls).toHaveLength(1 + 3 + 1 + BRANCHES);
        expect(moved.calls.filter((call) => call.includes(" ^"))).toHaveLength(BRANCHES);
        expect(await h.forkName("branch-7")).toBe("D1");
      },
    );
  });
});

const fetchOnly = (h: IdentityHarness) =>
  fetchMirror({ path: h.mirrorPath, timeoutMilliseconds: 60_000 });

// A whole environment line, read after the stored rows: the point where a concurrent sync can write.
const ENVIRONMENT_LINE_WALK = "rev-list --first-parent --end-of-options";

const writeMirrorBlob = (h: IdentityHarness) =>
  runGit([`--git-dir=${h.mirrorPath}`, "hash-object", "-w", "--stdin"], {
    input: "not a commit\n",
  });

// Straight to the file: git refuses to point a branch at anything but a commit. A loose ref
// overrides a packed one.
const writeMirrorRef = async (h: IdentityHarness, name: string, sha: string) => {
  await mkdir(join(h.mirrorPath, "refs", "heads"), { recursive: true });
  await writeFile(join(h.mirrorPath, "refs", "heads", name), `${sha}\n`);
};
