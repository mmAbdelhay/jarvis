import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo, type FixtureRepo } from "../__fixtures__/index.js";
import type { PullRequest } from "@jarvis/core/tracker";

import { TokenUnavailableError } from "@jarvis/core/tracker";
import { runGit } from "../git/run.js";
import {
  createMirror,
  fetchMirror,
  fetchMirrorPullRequestHead,
  listMirrorBranches,
} from "../mirror/mirror-git.js";
import {
  getPullRequest,
  listPullRequests,
  PULL_REQUEST_BODY_MAX_CHARACTERS,
} from "../settings/pull-requests.js";
import { setRepositoryEnabled, updateRepository } from "../settings/repositories.js";
import { rateLimitedResponse } from "../__fixtures__/fake-github-repository.js";
import { createSyncHarness, type SyncHarness } from "../__fixtures__/sync-harness.js";

// Spec 004 scenarios, end to end: fake GitHub, real database, real git where a scenario needs it.
// Several scenarios fetch real git mirrors, which took over 4 s each under load.
describe("GitHub sync scenarios", { timeout: 30_000 }, () => {
  let harness: SyncHarness;

  beforeEach(async () => {
    harness = await createSyncHarness();
  });

  afterEach(async () => {
    await harness.close();
  });

  const stored = (number: number): PullRequest | undefined =>
    getPullRequest(harness.database, harness.repositoryId, number);
  const storedNumbers = () =>
    listPullRequests(harness.database, harness.repositoryId)
      .map((pull) => pull.number)
      .toSorted((a, b) => a - b);
  const paths = () => harness.github.takeRequests().map((request) => request.path);

  describe("1. first sync", () => {
    it("imports open PRs and those merged or closed inside the window, with the settings", async () => {
      const { github } = harness;
      github.setPull({ number: 1, updatedAt: "2026-06-20T00:00:00Z" });
      // Open, untouched for far longer than the window.
      github.setPull({ number: 2, updatedAt: "2020-02-02T00:00:00Z" });
      github.setPull({
        number: 3,
        state: "closed",
        updatedAt: "2026-06-10T00:00:00Z",
        closedAt: "2026-06-10T00:00:00Z",
        mergedAt: "2026-06-10T00:00:00Z",
        mergeCommitSha: "c".repeat(40),
      });
      github.setPull({
        number: 4,
        state: "closed",
        updatedAt: "2026-06-05T00:00:00Z",
        closedAt: "2026-06-05T00:00:00Z",
      });
      // Closed long ago, but a recent comment bumped its update time.
      github.setPull({
        number: 5,
        state: "closed",
        updatedAt: "2026-06-25T00:00:00Z",
        closedAt: "2021-01-01T00:00:00Z",
      });
      // Closed before the window and untouched since.
      github.setPull({
        number: 6,
        state: "closed",
        updatedAt: "2021-01-01T00:00:00Z",
        closedAt: "2021-01-01T00:00:00Z",
      });

      const result = await harness.sync();

      expect(result.outcome).toBe("synced");
      expect(storedNumbers()).toEqual([1, 2, 3, 4]);
      expect(stored(3)?.state).toBe("merged");
      expect(stored(4)?.state).toBe("closed");
      expect(stored(1)).toMatchObject({
        title: "PR 1",
        authorLogin: "amy",
        headRef: "feature/1",
        headRepositoryFullName: "acme/backend",
        baseRef: "dev",
        draft: false,
        mergeableState: "clean",
        checksState: "none",
        reviewState: "pending",
        url: "https://github.com/acme/backend/pull/1",
      });
      expect(harness.status()).toMatchObject({
        fullName: "acme/backend",
        firstSyncWindowDays: 90,
        defaultBranch: "master",
        allowMergeCommit: true,
        allowSquashMerge: true,
        allowRebaseMerge: true,
        deleteBranchOnMerge: false,
        // The latest time listed, from the PR it didn't import: it was seen and decided on.
        updatedAtWatermark: "2026-06-25T00:00:00Z",
        lastSuccessAt: harness.clock.toISOString(),
      });
      expect(harness.status()?.lastError).toBeUndefined();
    });

    it("keeps merge settings unknown when GitHub leaves them out", async () => {
      harness.github.settings = { default_branch: "main" };

      await harness.sync();

      expect(harness.status()).toMatchObject({ defaultBranch: "main" });
      expect(harness.status()?.allowMergeCommit).toBeUndefined();
      expect(harness.status()?.deleteBranchOnMerge).toBeUndefined();
    });
  });

  describe("2. next sync", () => {
    beforeEach(async () => {
      harness.github.setPull({ number: 1, updatedAt: "2026-06-20T00:00:00Z" });
      harness.github.setPull({
        number: 2,
        state: "closed",
        updatedAt: "2026-06-25T00:00:00Z",
        closedAt: "2026-06-25T00:00:00Z",
      });
      await harness.sync();
      harness.github.takeRequests();
    });

    it("sends the stored ETags; a 304 changes nothing yet still refreshes open PRs", async () => {
      const before = stored(1);
      const statusBefore = harness.status();

      const result = await harness.sync();

      const requests = harness.github.takeRequests();
      const answers = new Map(requests.map((request) => [request.path.split("?")[0], request]));
      expect(result).toMatchObject({ outcome: "synced", counts: { written: 0 } });
      expect(answers.get("/repos/acme/backend")?.headers["if-none-match"]).toBeDefined();
      expect(answers.get("/repos/acme/backend/pulls")?.headers["if-none-match"]).toBe(
        harness.etag("pulls:all"),
      );
      // The open PR is refreshed; the closed one isn't, and neither are reviews or comments.
      expect(answers.get("/repos/acme/backend/pulls/1")?.headers["if-none-match"]).toBeDefined();
      expect(requests.map((request) => request.path.split("?")[0]).toSorted()).toEqual([
        "/repos/acme/backend",
        "/repos/acme/backend/commits/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1/check-runs",
        "/repos/acme/backend/commits/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1/status",
        "/repos/acme/backend/pulls",
        "/repos/acme/backend/pulls/1",
      ]);
      expect(requests.filter((request) => request.path.includes("state=open"))).toEqual([]);
      expect(stored(1)).toEqual(before);
      expect(harness.status()?.updatedAtWatermark).toBe(statusBefore?.updatedAtWatermark);
    });

    it("re-reads only PRs updated since the watermark", async () => {
      const { github } = harness;
      github.setPull({ number: 2, updatedAt: "2026-06-28T00:00:00Z", title: "Reworded" });

      await harness.sync();

      expect(stored(2)?.title).toBe("Reworded");
      const requested = paths();
      expect(requested.some((path) => path.includes("/pulls/2/reviews"))).toBe(true);
      expect(requested.some((path) => path.includes("/pulls/1/reviews"))).toBe(false);
      expect(harness.status()?.updatedAtWatermark).toBe("2026-06-28T00:00:00Z");
    });
  });

  describe("3. a PR changes", () => {
    const changed = "2026-06-28T00:00:00Z";

    beforeEach(async () => {
      harness.github.setPull({ number: 1, updatedAt: "2026-06-20T00:00:00Z", draft: true });
      await harness.sync();
    });

    it("new commits", async () => {
      harness.github.setPull({ number: 1, updatedAt: changed, headSha: "d".repeat(40) });
      await harness.sync();
      expect(stored(1)?.headSha).toBe("d".repeat(40));
    });

    it("base change", async () => {
      harness.github.setPull({ number: 1, updatedAt: changed, baseRef: "uat" });
      await harness.sync();
      expect(stored(1)?.baseRef).toBe("uat");
    });

    it("draft flip", async () => {
      harness.github.setPull({ number: 1, updatedAt: changed, draft: false });
      await harness.sync();
      expect(stored(1)?.draft).toBe(false);
    });

    it("merge", async () => {
      harness.github.setPull({
        number: 1,
        updatedAt: changed,
        state: "closed",
        closedAt: changed,
        mergedAt: changed,
        mergeCommitSha: "e".repeat(40),
      });
      await harness.sync();
      expect(stored(1)).toMatchObject({
        state: "merged",
        mergedAt: changed,
        mergeCommitSha: "e".repeat(40),
      });
    });

    it("close", async () => {
      harness.github.setPull({ number: 1, updatedAt: changed, state: "closed", closedAt: changed });
      await harness.sync();
      expect(stored(1)).toMatchObject({ state: "closed", closedAt: changed, mergedAt: null });
    });

    it("new label", async () => {
      harness.github.setPull({ number: 1, updatedAt: changed, labels: ["urgent"] });
      await harness.sync();
      expect(stored(1)?.labels).toEqual(["urgent"]);
    });

    it("new review", async () => {
      harness.github.setPull({ number: 1, updatedAt: changed });
      harness.github.setReviews(1, [
        {
          user: { login: "bob" },
          state: "CHANGES_REQUESTED",
          submitted_at: changed,
        },
      ]);
      await harness.sync();
      expect(stored(1)?.reviewState).toBe("changes-requested");
    });

    it("failing checks, without the PR itself changing", async () => {
      const sha = stored(1)?.headSha ?? "";
      harness.github.setCheckRuns(sha, [
        { name: "ci", status: "completed", conclusion: "failure" },
      ]);
      await harness.sync();
      expect(stored(1)?.checksState).toBe("failing");
    });
  });

  describe("4. mergeability not ready", () => {
    it("stores unknown and reads again next sync, without an ETag", async () => {
      const { github } = harness;
      github.setPull({
        number: 1,
        updatedAt: "2026-06-20T00:00:00Z",
        mergeable: null,
        mergeableState: "clean",
      });
      await harness.sync();
      expect(stored(1)?.mergeableState).toBe("unknown");
      github.takeRequests();

      await harness.sync();
      const read = github
        .takeRequests()
        .find((request) => request.path === "/repos/acme/backend/pulls/1");
      expect(read?.headers["if-none-match"]).toBeUndefined();

      github.setPull({ number: 1, mergeable: true, updatedAt: "2026-06-20T00:00:00Z" });
      await harness.sync();
      expect(stored(1)?.mergeableState).toBe("clean");
    });
  });

  describe("5. linked PRs", () => {
    it("stores links from the body and comments, not the comment text", async () => {
      const { github } = harness;
      github.setPull({
        number: 5,
        updatedAt: "2026-06-20T00:00:00Z",
        body: "Needs other/thing#12 and #7. Not #5.",
      });
      github.setComments(5, [
        { id: 1, user: { login: "amy" }, body: "Also https://github.com/Other/Thing/pull/34" },
        { id: 2, user: { login: "bob" }, body: "See OTHER/thing#12 again" },
      ]);

      await harness.sync();

      expect(stored(5)?.links).toEqual([
        { owner: "other", repo: "thing", number: 12 },
        { owner: "acme", repo: "backend", number: 7 },
        { owner: "Other", repo: "Thing", number: 34 },
      ]);
      expect(JSON.stringify(stored(5))).not.toContain("See OTHER");
    });

    it("finds a link beyond the body cap", async () => {
      const body = `${"x ".repeat(PULL_REQUEST_BODY_MAX_CHARACTERS)} other/thing#99`;
      harness.github.setPull({ number: 5, updatedAt: "2026-06-20T00:00:00Z", body });

      await harness.sync();

      expect(stored(5)?.body?.length).toBeLessThanOrEqual(PULL_REQUEST_BODY_MAX_CHARACTERS);
      expect(stored(5)?.links).toEqual([{ owner: "other", repo: "thing", number: 99 }]);
    });
  });

  describe("6. fork or deleted branch, against real git", () => {
    let fixture: FixtureRepo;
    let forkSha: string;
    let mergeSha: string;
    let squashSha: string;

    beforeAll(async () => {
      fixture = await createFixtureRepo();
      await fixture.commit("initial", { "README.md": "hello\n" });
      await fixture.branch("merged-work");
      await fixture.commit("merged work", { "merged.txt": "merged\n" });
      await fixture.checkout("master");
      await fixture.commit("other work", { "other.txt": "other\n" });
      mergeSha = await fixture.merge("merged-work");
      squashSha = await fixture.commit("squashed", { "squashed.txt": "squashed\n" });
      await fixture.branch("fork-work");
      forkSha = await fixture.commit("fork work", { "fork.txt": "fork\n" });
      await fixture.checkout("master");
    });

    afterAll(async () => {
      await fixture.dispose();
    });

    const realMirror = async () => {
      const remote = join(harness.workspace, "remote.git");
      await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
      await runGit([`--git-dir=${remote}`, "update-ref", "refs/pull/9/head", forkSha]);
      await runGit([`--git-dir=${remote}`, "update-ref", "-d", "refs/heads/fork-work"]);
      const mirrorPath = join(harness.workspace, "real.git");
      await createMirror({
        path: mirrorPath,
        remoteUrl: remote,
        committerName: "Tracker Bot",
        committerEmail: "bot@tracker.test",
      });
      await fetchMirror({ path: mirrorPath, timeoutMilliseconds: 60_000 });
      return mirrorPath;
    };

    const realHeadFetch = (mirrorPath: string) => (number: number) =>
      fetchMirrorPullRequestHead({ path: mirrorPath, number, timeoutMilliseconds: 60_000 });

    it("fetches the PR ref so the head can be read, outside the branches", async () => {
      const mirrorPath = await realMirror();
      harness.github.setPull({
        number: 9,
        updatedAt: "2026-06-20T00:00:00Z",
        headSha: forkSha,
        headRepository: null,
      });

      const result = await harness.sync({
        mirrorPath,
        fetchPullRequestHead: realHeadFetch(mirrorPath),
      });

      expect(result).toMatchObject({
        outcome: "synced",
        counts: { headsFetched: 1, headFetchFailures: 0 },
      });
      expect(stored(9)?.headRepositoryFullName).toBeNull();
      expect(await runGit([`--git-dir=${mirrorPath}`, "rev-parse", "refs/pull/9/head"])).toBe(
        forkSha,
      );
      expect((await listMirrorBranches(mirrorPath)).map((branch) => branch.sha)).not.toContain(
        forkSha,
      );

      // Survives the next branch fetch, and the next sync has nothing to fetch.
      await fetchMirror({ path: mirrorPath, timeoutMilliseconds: 60_000 });
      expect(await runGit([`--git-dir=${mirrorPath}`, "rev-parse", "refs/pull/9/head"])).toBe(
        forkSha,
      );
      expect(
        await harness.sync({ mirrorPath, fetchPullRequestHead: realHeadFetch(mirrorPath) }),
      ).toMatchObject({ counts: { headsFetched: 0, headFetchFailures: 0 } });
    });

    it("a rename before the merge guess write keeps old data out", async () => {
      const mirrorPath = await realMirror();
      harness.github.setPull({
        number: 1,
        state: "closed",
        updatedAt: "2026-06-20T00:00:00Z",
        closedAt: "2026-06-20T00:00:00Z",
        mergedAt: "2026-06-20T00:00:00Z",
        mergeCommitSha: forkSha,
        headSha: "b".repeat(40),
      });
      await harness.sync({ mirrorPath });
      expect(stored(1)?.mergeMethodGuess).toBeNull();
      await fetchMirrorPullRequestHead({
        path: mirrorPath,
        number: 9,
        timeoutMilliseconds: 60_000,
      });

      const result = await harness.sync({
        mirrorPath,
        // The heads pass reaches this just before it would store the guess.
        fetchPullRequestHead: () => {
          updateRepository(harness.database, harness.repositoryId, { name: "portal" });
          return Promise.resolve();
        },
      });

      expect(result).toMatchObject({ outcome: "failed", kind: "repository-changed" });
      expect(storedNumbers()).toEqual([]);
    });

    it("counts a failed ref fetch and keeps the PR", async () => {
      const mirrorPath = await realMirror();
      harness.github.setPull({
        number: 10,
        updatedAt: "2026-06-20T00:00:00Z",
        headSha: "b".repeat(40),
      });

      const result = await harness.sync({
        mirrorPath,
        fetchPullRequestHead: realHeadFetch(mirrorPath),
      });

      expect(result).toMatchObject({
        outcome: "synced",
        counts: { headsFetched: 0, headFetchFailures: 1 },
      });
      expect(stored(10)?.number).toBe(10);
    });

    it("guesses the merge method from the mirror, or null without the commit", async () => {
      const mirrorPath = await realMirror();
      const merged = (number: number, mergeCommitSha: string) => {
        harness.github.setPull({
          number,
          state: "closed",
          updatedAt: "2026-06-20T00:00:00Z",
          closedAt: "2026-06-20T00:00:00Z",
          mergedAt: "2026-06-20T00:00:00Z",
          mergeCommitSha,
          headSha: squashSha,
        });
      };
      merged(1, mergeSha);
      merged(2, squashSha);
      merged(3, "f".repeat(40));

      await harness.sync({ mirrorPath, fetchPullRequestHead: realHeadFetch(mirrorPath) });

      expect(stored(1)?.mergeMethodGuess).toBe("merge");
      expect(stored(2)?.mergeMethodGuess).toBe("squash-or-rebase");
      expect(stored(3)?.mergeMethodGuess).toBeNull();
    });

    it("fills the guess on a later sync once the commit has reached the mirror", async () => {
      const mirrorPath = await realMirror();
      harness.github.setPull({
        number: 1,
        state: "closed",
        updatedAt: "2026-06-20T00:00:00Z",
        closedAt: "2026-06-20T00:00:00Z",
        mergedAt: "2026-06-20T00:00:00Z",
        mergeCommitSha: forkSha,
        headSha: squashSha,
      });
      const options = { mirrorPath, fetchPullRequestHead: realHeadFetch(mirrorPath) };
      await harness.sync(options);
      expect(stored(1)?.mergeMethodGuess).toBeNull();

      await fetchMirrorPullRequestHead({
        path: mirrorPath,
        number: 9,
        timeoutMilliseconds: 60_000,
      });
      await harness.sync(options);

      expect(stored(1)?.mergeMethodGuess).toBe("squash-or-rebase");
    });
  });

  describe("7. rate limited", () => {
    it("stops, keeps what it has, records the reset, and the next run loses nothing", async () => {
      const { github } = harness;
      const resetSeconds = Date.parse("2026-06-30T12:30:00Z") / 1000;
      for (const number of [1, 2, 3]) {
        github.setPull({ number, updatedAt: `2026-06-2${number}T00:00:00Z` });
      }
      // PRs are read most recently updated first: 3 goes through, 2 hits the limit.
      github.failOn(
        /\/pulls\/2\/reviews/u,
        rateLimitedResponse({
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(resetSeconds),
        }),
      );

      const first = await harness.sync();

      expect(first).toMatchObject({
        outcome: "rate-limited",
        resetAt: "2026-06-30T12:30:00.000Z",
        counts: { written: 1 },
      });
      expect(storedNumbers()).toEqual([3]);
      expect(harness.status()).toMatchObject({
        rateLimitResetAt: "2026-06-30T12:30:00.000Z",
        lastError: { kind: "rate-limited" },
      });
      expect(harness.status()?.updatedAtWatermark).toBeUndefined();
      expect(harness.etag("pulls:all")).toBeUndefined();

      const second = await harness.sync();

      expect(second.outcome).toBe("synced");
      expect(storedNumbers()).toEqual([1, 2, 3]);
      expect(harness.status()?.rateLimitResetAt).toBeUndefined();
      expect(harness.status()?.lastError).toBeUndefined();
      expect(harness.status()?.updatedAtWatermark).toBe("2026-06-23T00:00:00Z");
    });
  });

  describe("8. account problem", () => {
    it.each([
      ["401", 401],
      ["403", 403],
      ["404", 404],
    ])("a %s on the repo is an account problem pointing at repo check", async (_label, status) => {
      harness.github.setPull({ number: 1, updatedAt: "2026-06-20T00:00:00Z" });
      await harness.sync();
      const before = stored(1);
      harness.github.failOn(/^\/repos\/acme\/backend$/u, { status, body: { message: "No" } });

      const result = await harness.sync();

      expect(result.outcome).toBe("account-problem");
      expect(result).toMatchObject({ message: expect.stringContaining("repo check") as string });
      expect(harness.status()?.lastError?.kind).toBe("account-problem");
      expect(harness.repository().enabled).toBe(true);
      expect(stored(1)).toEqual(before);
    });

    it("no token is an account problem, without calling GitHub", async () => {
      const result = await harness.sync({
        getClient: () => {
          throw new TokenUnavailableError("no-token", "p1", "No token is stored for this profile.");
        },
      });

      expect(result).toMatchObject({
        outcome: "account-problem",
        message: expect.stringContaining("No token is stored") as string,
      });
      expect(result).toMatchObject({ message: expect.stringContaining("repo check") as string });
      expect(harness.status()?.lastError?.kind).toBe("account-problem");
      expect(paths()).toEqual([]);
    });
  });

  describe("10. disabled repo", () => {
    it("is skipped with a reason and keeps its PRs", async () => {
      harness.github.setPull({ number: 1, updatedAt: "2026-06-20T00:00:00Z" });
      await harness.sync();
      const lastAttemptAt = harness.status()?.lastAttemptAt;
      harness.github.takeRequests();
      setRepositoryEnabled(harness.database, harness.repositoryId, false);
      harness.clock = new Date("2026-06-30T13:00:00.000Z");

      const result = await harness.sync();

      expect(result).toMatchObject({
        outcome: "skipped",
        message: expect.stringContaining("disabled") as string,
      });
      expect(paths()).toEqual([]);
      expect(storedNumbers()).toEqual([1]);
      expect(harness.status()?.lastAttemptAt).toBe(lastAttemptAt);
    });
  });
});
