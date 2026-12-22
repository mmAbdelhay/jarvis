import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startFakeHttpServer } from "../__fixtures__/index.js";
import type { PullRequest } from "@jarvis/core/tracker";

import { rateLimitedResponse } from "../__fixtures__/fake-github-repository.js";
import { createSyncHarness, SYNC_TOKEN, type SyncHarness } from "../__fixtures__/sync-harness.js";
import {
  getPullRequest,
  getPullRequestMissingSince,
  listPullRequests,
} from "../settings/pull-requests.js";
import { updateRepository } from "../settings/repositories.js";

import { createGitHubClient } from "./client.js";
import { GitHubApiError } from "./errors.js";
import {
  MAX_HEAD_FETCH_FAILURES_PER_RUN,
  MAX_PULL_REQUEST_FAILURES_PER_RUN,
  PULL_REQUEST_MISSING_GRACE_MILLISECONDS,
  RATE_LIMIT_DEFAULT_WAIT_MILLISECONDS,
  RATE_LIMIT_MAX_WAIT_MILLISECONDS,
} from "./sync.js";

const headFetches = vi.hoisted(
  () => [] as Array<{ number: number; baseEnvironment: NodeJS.ProcessEnv | undefined }>,
);

// Jarvis: the platform each default head fetch is given, kept apart so PT's assertion stays as is.
const headFetchPlatforms = vi.hoisted(() => [] as Array<NodeJS.Platform | undefined>);

// Records what the default head fetch is given; the real fetch still runs.
vi.mock("../mirror/mirror-git.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mirror/mirror-git.js")>();
  return {
    ...actual,
    fetchMirrorPullRequestHead: (
      options: Parameters<typeof actual.fetchMirrorPullRequestHead>[0],
    ) => {
      headFetches.push({ number: options.number, baseEnvironment: options.baseEnvironment });
      headFetchPlatforms.push(options.platform);
      return actual.fetchMirrorPullRequestHead(options);
    },
  };
});

const UPDATED = "2026-06-20T00:00:00Z";
const LATER = "2026-06-28T00:00:00Z";
const FAILING_RUN = { name: "ci", status: "completed", conclusion: "failure" };
const PASSING_RUN = { name: "ci", status: "completed", conclusion: "success" };
const FAILING_STATUS = { state: "failure", statuses: [{ context: "x", state: "failure" }] };
const PASSING_STATUS = { state: "success", statuses: [{ context: "x", state: "success" }] };
const SERVER_ERROR = { status: 500, body: { message: "Boom" } };
// The fake's default head for PR 1.
const FIRST_PULL_SHA = `${"a".repeat(39)}1`;

describe("syncRepositoryPullRequests", () => {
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
  const taken = () => harness.github.takeRequests();
  const shaOf = (number: number) => stored(number)?.headSha ?? "";
  const sent = (path: string) =>
    harness.github.requests.filter((request) => request.path.split("?")[0] === path);
  const lastSent = (path: string) => sent(path).at(-1);

  /** One open PR, synced once, with the request log cleared. */
  const syncedOpenPull = async (number = 1) => {
    harness.github.setPull({ number, updatedAt: UPDATED });
    await harness.sync();
    taken();
  };

  describe("combined values on an unchanged open PR", () => {
    const commitPath = (sha: string, tail: string) => `/repos/acme/backend/commits/${sha}/${tail}`;

    it("a new failing check run shows up, with the status read again without an ETag", async () => {
      await syncedOpenPull();
      const sha = shaOf(1);
      harness.github.setCheckRuns(sha, [FAILING_RUN]);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "synced", counts: { written: 1 } });
      expect(stored(1)?.checksState).toBe("failing");
      const statusReads = sent(commitPath(sha, "status")).slice(-2);
      expect(statusReads[0]?.headers["if-none-match"]).toBeDefined();
      expect(statusReads[1]?.headers["if-none-match"]).toBeUndefined();
    });

    it("a new failing status keeps the passing check run in the rollup", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.setCheckRuns(FIRST_PULL_SHA, [PASSING_RUN]);
      await harness.sync();
      expect(stored(1)?.checksState).toBe("passing");

      harness.github.setCombinedStatus(FIRST_PULL_SHA, FAILING_STATUS);
      await harness.sync();
      expect(stored(1)?.checksState).toBe("failing");

      harness.github.setCombinedStatus(FIRST_PULL_SHA, PASSING_STATUS);
      await harness.sync();
      expect(stored(1)?.checksState).toBe("passing");
    });

    it("a status turning green keeps the failing run, read again after its 304", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.setCheckRuns(FIRST_PULL_SHA, [FAILING_RUN]);
      harness.github.setCombinedStatus(FIRST_PULL_SHA, FAILING_STATUS);
      await harness.sync();
      expect(stored(1)?.checksState).toBe("failing");

      harness.github.setCombinedStatus(FIRST_PULL_SHA, PASSING_STATUS);
      await harness.sync();

      expect(stored(1)?.checksState).toBe("failing");
      const runReads = sent(commitPath(FIRST_PULL_SHA, "check-runs")).slice(-2);
      expect(runReads[0]?.headers["if-none-match"]).toBeDefined();
      expect(runReads[1]?.headers["if-none-match"]).toBeUndefined();
    });

    it("a mergeability change alone reaches the row and keeps the rest", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED, body: "other/thing#3" });
      harness.github.setReviews(1, [
        { user: { login: "bob" }, state: "APPROVED", submitted_at: UPDATED },
      ]);
      await harness.sync();
      taken();

      harness.github.setPull({
        number: 1,
        updatedAt: UPDATED,
        mergeable: false,
        mergeableState: "dirty",
      });
      await harness.sync();

      expect(stored(1)).toMatchObject({
        mergeableState: "dirty",
        reviewState: "approved",
        links: [{ owner: "other", repo: "thing", number: 3 }],
      });
      // Update time didn't move, so reviews and comments weren't read again.
      expect(taken().some((request) => request.path.includes("/reviews"))).toBe(false);
    });

    it("a PR that moved between the list and its refresh is processed as changed", async () => {
      await syncedOpenPull();
      // The list still answers 304 (a lagging replica), but the single read has moved on.
      harness.github.failOn(/\/pulls\?/u, { status: 304 });
      harness.github.setPull({ number: 1, updatedAt: LATER, title: "Fresh title" });
      harness.github.setReviews(1, [
        { user: { login: "bob" }, state: "APPROVED", submitted_at: LATER },
      ]);

      await harness.sync();

      expect(stored(1)).toMatchObject({ title: "Fresh title", reviewState: "approved" });
    });

    it("reads a damaged open row without an ETag", async () => {
      await syncedOpenPull();
      harness.database
        .prepare(`UPDATE pull_requests SET created_at = 'bad' WHERE number = 1`)
        .run();
      expect(stored(1)).toBeUndefined();

      await harness.sync();

      expect(lastSent("/repos/acme/backend/pulls/1")?.headers["if-none-match"]).toBeUndefined();
      expect(stored(1)?.createdAt).toBe("2020-01-01T00:00:00Z");
    });
  });

  describe("list ETag and watermark", () => {
    it("neither move when a per-PR call fails", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      await harness.sync();
      const listEtag = harness.etag("pulls:all");
      harness.github.setPull({ number: 2, updatedAt: LATER });
      harness.github.failOn(/\/pulls\/2\/reviews/u, SERVER_ERROR);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "partial", kind: "server-error" });
      expect(harness.etag("pulls:all")).toBe(listEtag);
      expect(harness.status()?.updatedAtWatermark).toBe(UPDATED);
      expect(harness.status()?.lastError?.kind).toBe("server-error");

      expect((await harness.sync()).outcome).toBe("synced");
      expect(stored(2)?.updatedAt).toBe(LATER);
      expect(harness.status()?.updatedAtWatermark).toBe(LATER);
      expect(harness.etag("pulls:all")).not.toBe(listEtag);
    });

    it("a read older than the listing waits for a good read", async () => {
      harness.github.setPull({ number: 1, state: "closed", updatedAt: UPDATED, closedAt: UPDATED });
      await harness.sync();
      const listEtag = harness.etag("pulls:all");
      const reopened = { number: 1, state: "open", closedAt: null, title: "Reopened" } as const;
      harness.github.setPull({ ...reopened, updatedAt: LATER });
      // The list has the new time, but the replica behind the single read doesn't.
      harness.github.beforeRequest(/\/pulls\/1$/u, () => {
        harness.github.setPull({
          number: 1,
          state: "closed",
          updatedAt: UPDATED,
          closedAt: UPDATED,
          title: "PR 1",
        });
      });

      const lagging = await harness.sync();

      expect(lagging).toMatchObject({ outcome: "partial", failedPullRequests: [1] });
      expect(stored(1)).toMatchObject({ state: "closed", updatedAt: UPDATED });
      expect(harness.status()?.updatedAtWatermark).toBe(UPDATED);
      expect(harness.etag("pulls:all")).toBe(listEtag);

      harness.github.setPull({ ...reopened, updatedAt: LATER });

      expect((await harness.sync()).outcome).toBe("synced");
      expect(stored(1)).toMatchObject({ state: "open", updatedAt: LATER, title: "Reopened" });
      expect(harness.status()?.updatedAtWatermark).toBe(LATER);
    });

    it("never takes the clock, and stays put when nothing was listed", async () => {
      await syncedOpenPull();
      harness.clock = new Date("2030-01-01T00:00:00.000Z");

      await harness.sync();

      expect(harness.status()?.updatedAtWatermark).toBe(UPDATED);
    });

    it("stays absent when a repo has no PRs, and later ones are still found", async () => {
      await harness.sync();
      expect(harness.status()?.updatedAtWatermark).toBeUndefined();
      expect(harness.status()?.lastSuccessAt).toBeDefined();

      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      await harness.sync();

      expect(storedNumbers()).toEqual([1]);
      expect(harness.status()?.updatedAtWatermark).toBe(UPDATED);
    });

    it("never goes backwards", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.setPull({ number: 2, updatedAt: LATER });
      await harness.sync();
      expect(harness.status()?.updatedAtWatermark).toBe(LATER);
      // The PR that set it is gone, so the list now tops out at an older time.
      harness.github.removePull(2);

      await harness.sync();

      expect(harness.status()?.updatedAtWatermark).toBe(LATER);
    });

    it("reads an equal update time again but not the older boundary item", async () => {
      const { github } = harness;
      github.setPull({ number: 1, updatedAt: "2026-06-10T00:00:00Z" });
      github.setPull({
        number: 2,
        state: "closed",
        updatedAt: UPDATED,
        closedAt: UPDATED,
      });
      await harness.sync();
      github.setPull({
        number: 3,
        state: "closed",
        updatedAt: UPDATED,
        closedAt: UPDATED,
      });
      taken();

      await harness.sync();

      const requested = taken().map((request) => request.path);
      expect(storedNumbers()).toEqual([1, 2, 3]);
      expect(requested.some((path) => path.includes("/pulls/2/reviews"))).toBe(true);
      expect(requested.some((path) => path.includes("/pulls/3/reviews"))).toBe(true);
      // Older than the watermark: only its open-PR refresh, not a changed-PR read.
      expect(requested.some((path) => path.includes("/pulls/1/reviews"))).toBe(false);
    });

    it("stops paging at the watermark", async () => {
      const { github } = harness;
      github.pullListPageSize = 2;
      for (const number of [1, 2, 3, 4, 5]) {
        github.setPull({
          number,
          state: "closed",
          updatedAt: `2026-06-0${number}T00:00:00Z`,
          closedAt: `2026-06-0${number}T00:00:00Z`,
        });
      }
      await harness.sync();
      github.setPull({ number: 1, updatedAt: LATER, title: "Touched" });
      taken();

      await harness.sync();

      // Page 1 ends on the watermark's own PR; page 2 starts older than it, so page 3 isn't read.
      const pages = taken().filter((request) => request.path.includes("/pulls?"));
      expect(pages).toHaveLength(2);
      expect(stored(1)?.title).toBe("Touched");
    });

    it("a PR read newer than the list doesn't move the watermark past an unread one", async () => {
      const { github } = harness;
      github.setPull({ number: 1, updatedAt: UPDATED });
      await harness.sync();
      // PR 2 is updated right after the list was read, PR 1 even later and caught by its refresh.
      github.beforeRequest(/\/pulls\/1$/u, () => {
        github.setPull({ number: 2, updatedAt: "2026-06-25T00:00:00Z" });
        github.setPull({ number: 1, updatedAt: LATER });
      });

      await harness.sync();

      expect(stored(1)?.updatedAt).toBe(LATER);
      expect(stored(2)).toBeUndefined();
      expect(harness.status()?.updatedAtWatermark).toBe(UPDATED);

      await harness.sync();

      expect(stored(2)?.updatedAt).toBe("2026-06-25T00:00:00Z");
      expect(harness.status()?.updatedAtWatermark).toBe(LATER);
    });
  });

  describe("state=open ETag", () => {
    it("is kept only while the repo has no watermark, and is sent then", async () => {
      await harness.sync();
      const openEtag = harness.etag("pulls:open");
      expect(openEtag).toBeDefined();
      taken();

      const result = await harness.sync();

      expect(result.outcome).toBe("synced");
      const open = taken().find((request) => request.path.includes("state=open"));
      expect(open?.headers["if-none-match"]).toBe(openEtag);

      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      await harness.sync();

      expect(storedNumbers()).toEqual([1]);
      expect(harness.etag("pulls:open")).toBeUndefined();
    });

    it("isn't stored for a list longer than one page", async () => {
      // The client gives no ETag here: closing a PR on page 2 would leave page 1 matching.
      const { github } = harness;
      github.pullListPageSize = 1;
      github.setPull({ number: 1, updatedAt: UPDATED });
      github.setPull({ number: 2, updatedAt: "2026-06-10T00:00:00Z" });

      await harness.sync();

      expect(storedNumbers()).toEqual([1, 2]);
      expect(harness.etag("pulls:open")).toBeUndefined();
      expect(harness.etag("pulls:all")).toBeDefined();
    });

    it("forgets a stored one when the list answers without an ETag", async () => {
      await harness.sync();
      expect(harness.etag("pulls:open")).toBeDefined();
      harness.github.withholdEtag(/state=open/u);

      await harness.sync();

      expect(harness.etag("pulls:open")).toBeUndefined();
    });
  });

  describe("per-PR ETags", () => {
    it("a 200 without an ETag deletes the stored entry", async () => {
      await syncedOpenPull();
      expect(harness.etag("repository")).toBeDefined();
      expect(harness.etag("pull:1")).toBeDefined();
      harness.github.withholdEtag(/^\/repos\/acme\/backend$/u);
      harness.github.withholdEtag(/\/pulls\/1$/u);

      await harness.sync();

      expect(harness.etag("repository")).toBeUndefined();
      expect(harness.etag("pull:1")).toBeUndefined();
    });

    it("a list 200 without an ETag deletes the stored entry", async () => {
      await syncedOpenPull();
      harness.github.setPull({ number: 2, updatedAt: LATER });
      harness.github.withholdEtag(/state=all/u);

      await harness.sync();

      expect(harness.etag("pulls:all")).toBeUndefined();
      expect(stored(2)).toBeDefined();
    });

    it("deletes the old SHA entries when the head changes", async () => {
      await syncedOpenPull();
      const oldSha = shaOf(1);
      expect(harness.etag(`pull:1:check-runs:${oldSha}`)).toBeDefined();
      expect(harness.etag(`pull:1:status:${oldSha}`)).toBeDefined();
      const newSha = "d".repeat(40);

      harness.github.setPull({ number: 1, updatedAt: LATER, headSha: newSha });
      await harness.sync();

      expect(harness.etag(`pull:1:check-runs:${oldSha}`)).toBeUndefined();
      expect(harness.etag(`pull:1:status:${oldSha}`)).toBeUndefined();
      expect(harness.etag(`pull:1:check-runs:${newSha}`)).toBeDefined();
      expect(harness.etag(`pull:1:status:${newSha}`)).toBeDefined();
    });

    it("drops the entries of a PR that closes", async () => {
      await syncedOpenPull();
      const sha = shaOf(1);

      harness.github.setPull({ number: 1, updatedAt: LATER, state: "closed", closedAt: LATER });
      await harness.sync();

      expect(harness.etag("pull:1")).toBeUndefined();
      expect(harness.etag(`pull:1:check-runs:${sha}`)).toBeUndefined();
      expect(harness.etag(`pull:1:status:${sha}`)).toBeUndefined();
    });

    it("two PRs on one head don't answer for each other's checks", async () => {
      const sha = "e".repeat(40);
      harness.github.setPull({ number: 1, updatedAt: UPDATED, headSha: sha });
      harness.github.setPull({ number: 2, updatedAt: "2026-06-19T00:00:00Z", headSha: sha });
      await harness.sync();

      // The failing run appears before the first refresh; a shared ETag would give the second a 304.
      harness.github.beforeRequest(new RegExp(`/commits/${sha}/check-runs`, "u"), () => {
        harness.github.setCheckRuns(sha, [FAILING_RUN]);
      });
      await harness.sync();

      expect(stored(1)?.checksState).toBe("failing");
      expect(stored(2)?.checksState).toBe("failing");
    });
  });

  describe("which PRs get imported", () => {
    it("doesn't import a comment on an ancient closed PR, but counts it as seen", async () => {
      harness.github.setPull({
        number: 1,
        state: "closed",
        updatedAt: LATER,
        closedAt: "2021-01-01T00:00:00Z",
      });

      await harness.sync();

      expect(storedNumbers()).toEqual([]);
      expect(harness.status()?.updatedAtWatermark).toBe(LATER);
    });

    it("imports a closed PR on the edge of the window", async () => {
      const edge = "2026-04-01T12:00:00Z";
      harness.github.setPull({ number: 1, state: "closed", updatedAt: edge, closedAt: edge });

      await harness.sync();

      expect(storedNumbers()).toEqual([1]);
    });

    it("imports a PR merged after the last sync but before the window start", async () => {
      const { github } = harness;
      const lastSeen = "2025-06-01T00:00:00Z";
      github.setPull({ number: 1, updatedAt: lastSeen });
      harness.clock = new Date("2025-06-02T00:00:00.000Z");
      await harness.sync();
      expect(harness.status()?.updatedAtWatermark).toBe(lastSeen);

      // The app was off for a year; the merge is older than the 90-day window of today.
      const merged = "2025-08-01T00:00:00Z";
      github.setPull({
        number: 2,
        state: "closed",
        updatedAt: merged,
        closedAt: merged,
        mergedAt: merged,
        mergeCommitSha: "c".repeat(40),
      });
      const before = "2025-05-01T00:00:00Z";
      github.setPull({ number: 3, state: "closed", updatedAt: merged, closedAt: before });
      harness.clock = new Date("2026-06-30T12:00:00.000Z");

      await harness.sync();

      expect(stored(2)?.state).toBe("merged");
      // Closed before the last sync: only a comment moved it, so still not worth importing.
      expect(stored(3)).toBeUndefined();
    });

    it("updates a stored closed PR that has left the window", async () => {
      harness.github.setPull({ number: 1, state: "closed", updatedAt: UPDATED, closedAt: UPDATED });
      await harness.sync();
      harness.clock = new Date("2027-06-30T12:00:00.000Z");

      harness.github.setPull({ number: 1, updatedAt: LATER, title: "Commented on" });
      await harness.sync();

      expect(stored(1)?.title).toBe("Commented on");
    });

    it("reopened: a closed PR that opens again gets refreshed from then on", async () => {
      harness.github.setPull({ number: 1, state: "closed", updatedAt: UPDATED, closedAt: UPDATED });
      await harness.sync();

      harness.github.setPull({ number: 1, state: "open", updatedAt: LATER, closedAt: null });
      await harness.sync();
      taken();
      await harness.sync();

      expect(stored(1)?.state).toBe("open");
      expect(lastSent("/repos/acme/backend/pulls/1")?.headers["if-none-match"]).toBe(
        harness.etag("pull:1"),
      );
    });

    it("stores merge_commit_sha only for a merged PR", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED, mergeCommitSha: "c".repeat(40) });
      await harness.sync();
      expect(stored(1)?.mergeCommitSha).toBeNull();
    });

    it("lists open PRs in full on the first sync, not later", async () => {
      harness.github.setPull({ number: 1, updatedAt: "2020-02-02T00:00:00Z" });

      await harness.sync();
      expect(sent("/repos/acme/backend/pulls").map((request) => request.path)).toEqual([
        expect.stringContaining("state=open") as string,
        expect.stringContaining("state=all") as string,
      ]);
      expect(storedNumbers()).toEqual([1]);
      taken();

      await harness.sync();
      expect(taken().some((request) => request.path.includes("state=open"))).toBe(false);
    });
  });

  describe("settings changes", () => {
    it("a changed window wipes and imports again, with no ETags sent", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      const longAgo = "2026-01-15T00:00:00Z";
      harness.github.setPull({ number: 2, state: "closed", updatedAt: longAgo, closedAt: longAgo });
      await harness.sync();
      expect(storedNumbers()).toEqual([1]);
      taken();

      const result = await harness.sync({ firstSyncWindowDays: 365 });

      expect(result.outcome).toBe("synced");
      expect(storedNumbers()).toEqual([1, 2]);
      expect(harness.status()?.firstSyncWindowDays).toBe(365);
      for (const request of taken()) {
        expect(request.headers["if-none-match"]).toBeUndefined();
      }
    });

    it("a failed settings read costs no data, even when the window changed", async () => {
      await syncedOpenPull();
      harness.github.failOn(/^\/repos\/acme\/backend$/u, SERVER_ERROR);

      const result = await harness.sync({ firstSyncWindowDays: 365 });

      expect(result.outcome).toBe("failed");
      expect(storedNumbers()).toEqual([1]);
      expect(harness.status()?.updatedAtWatermark).toBe(UPDATED);
    });

    it("wipes when the stored name is another repo", async () => {
      await syncedOpenPull();
      harness.database
        .prepare(`UPDATE repository_sync SET full_name = 'acme/other' WHERE repository_id = ?`)
        .run(harness.repositoryId);
      harness.github.removePull(1);

      await harness.sync();

      expect(storedNumbers()).toEqual([]);
      expect(harness.status()?.fullName).toBe("acme/backend");
    });

    it("a name differing only in case keeps the data", async () => {
      await syncedOpenPull();
      harness.database
        .prepare(`UPDATE repository_sync SET full_name = 'ACME/Backend' WHERE repository_id = ?`)
        .run(harness.repositoryId);
      harness.github.removePull(1);

      await harness.sync();

      expect(harness.status()?.updatedAtWatermark).toBe(UPDATED);
      expect(lastSent("/repos/acme/backend")?.headers["if-none-match"]).toBeDefined();
    });

    it("a missing default branch is read again without an ETag, with no wipe", async () => {
      await syncedOpenPull();
      expect(harness.etag("repository")).toBeDefined();
      const listEtag = harness.etag("pulls:all");
      harness.database
        .prepare(`UPDATE repository_sync SET default_branch = NULL WHERE repository_id = ?`)
        .run(harness.repositoryId);

      const result = await harness.sync();

      expect(result.outcome).toBe("synced");
      expect(lastSent("/repos/acme/backend")?.headers["if-none-match"]).toBeUndefined();
      expect(harness.status()).toMatchObject({
        defaultBranch: "master",
        updatedAtWatermark: UPDATED,
      });
      expect(storedNumbers()).toEqual([1]);
      expect(harness.etag("pulls:all")).toBeDefined();
      expect(harness.etag("pulls:all")).toBe(listEtag);
    });
  });

  describe("per-PR errors", () => {
    it.each([403, 404, 422])("a %s on check runs leaves that source out", async (status) => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      const sha = FIRST_PULL_SHA;
      harness.github.setCombinedStatus(sha, PASSING_STATUS);
      harness.github.failOn(/\/check-runs/u, { status, body: { message: "No" } });

      const result = await harness.sync();

      expect(result.outcome).toBe("synced");
      expect(stored(1)?.checksState).toBe("passing");
      expect(harness.etag(`pull:1:check-runs:${sha}`)).toBeUndefined();
      expect(harness.status()?.lastError).toBeUndefined();
    });

    it.each([403, 404, 422])("a %s on the status leaves that source out", async (status) => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      const sha = FIRST_PULL_SHA;
      harness.github.setCheckRuns(sha, [FAILING_RUN]);
      harness.github.failOn(/\/status/u, { status, body: { message: "No" } });

      const result = await harness.sync();

      expect(result.outcome).toBe("synced");
      expect(stored(1)?.checksState).toBe("failing");
    });

    it("recomputes when a source it had is lost, and is quiet while it stays lost", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      const sha = FIRST_PULL_SHA;
      harness.github.setCheckRuns(sha, [FAILING_RUN]);
      await harness.sync();
      expect(stored(1)?.checksState).toBe("failing");
      harness.github.failOn(/\/check-runs/u, { status: 403, body: { message: "No" } }, 2);

      await harness.sync();
      expect(stored(1)?.checksState).toBe("none");
      expect(harness.etag(`pull:1:check-runs:${sha}`)).toBeUndefined();

      const result = await harness.sync();
      expect(result).toMatchObject({ counts: { written: 0 } });
      expect(stored(1)?.checksState).toBe("none");
    });

    it("the status half of the rule: recomputes when lost, quiet while it stays lost", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      const sha = FIRST_PULL_SHA;
      harness.github.setCombinedStatus(sha, FAILING_STATUS);
      await harness.sync();
      expect(stored(1)?.checksState).toBe("failing");
      harness.github.failOn(/\/status/u, { status: 403, body: { message: "No" } }, 2);

      await harness.sync();
      expect(stored(1)?.checksState).toBe("none");
      expect(harness.etag(`pull:1:status:${sha}`)).toBeUndefined();

      const result = await harness.sync();
      expect(result).toMatchObject({ counts: { written: 0 } });
      expect(stored(1)?.checksState).toBe("none");
    });

    it("a 401 anywhere is an account problem", async () => {
      await syncedOpenPull();
      harness.github.failOn(/\/check-runs/u, { status: 401, body: { message: "Bad" } });

      const result = await harness.sync();

      expect(result.outcome).toBe("account-problem");
      expect(harness.status()?.lastError?.kind).toBe("account-problem");
    });

    it.each([403, 404])(
      "a %s on state=all on a later sync is an account problem",
      async (status) => {
        await syncedOpenPull();
        harness.github.failOn(/state=all/u, { status, body: { message: "No" } });

        const result = await harness.sync();

        expect(result.outcome).toBe("account-problem");
        expect(storedNumbers()).toEqual([1]);
      },
    );

    it.each([403, 404])("a %s on the PR list is an account problem", async (status) => {
      harness.github.failOn(/\/pulls\?/u, { status, body: { message: "No" } });

      const result = await harness.sync();

      expect(result.outcome).toBe("account-problem");
    });

    it.each([
      ["a 403 on the single PR", /\/pulls\/1$/u, 403, "forbidden"],
      ["a 403 on reviews", /\/reviews/u, 403, "forbidden"],
      ["a 404 on comments", /\/comments/u, 404, "not-found"],
      ["a 410 on reviews", /\/reviews/u, 410, "unexpected-response"],
      ["a 422 on reviews", /\/reviews/u, 422, "unexpected-response"],
      ["a 500 on the single PR", /\/pulls\/1$/u, 500, "server-error"],
      ["a 500 on check runs", /\/check-runs/u, 500, "server-error"],
    ])(
      "%s is a partial run naming the PR, not an account problem",
      async (_label, matcher, status, kind) => {
        harness.github.setPull({ number: 1, updatedAt: UPDATED });
        harness.github.failOn(matcher, { status, body: { message: "No" } });

        const result = await harness.sync();

        expect(result).toMatchObject({
          outcome: "partial",
          kind,
          failedPullRequests: [1],
          counts: { pullRequestFailures: 1 },
        });
        expect(harness.status()?.lastError?.kind).toBe(kind);
        expect(harness.status()?.lastError?.message).toContain("#1");
        expect(harness.status()?.lastError?.message).not.toContain(SYNC_TOKEN);
        expect(harness.status()?.updatedAtWatermark).toBeUndefined();
        expect(harness.status()?.lastSuccessAt).toBeUndefined();
      },
    );

    it("a 500 on the settings stops the run as failed", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.failOn(/^\/repos\/acme\/backend$/u, SERVER_ERROR);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "failed", kind: "server-error" });
      expect(harness.status()?.lastError?.kind).toBe("server-error");
      expect(harness.status()?.updatedAtWatermark).toBeUndefined();
    });

    it("a malformed single PR body is a failure of that PR only", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.setPull({ number: 2, updatedAt: LATER });
      harness.github.failOn(/\/pulls\/1$/u, { rawBody: "{nope" });

      const result = await harness.sync();

      expect(result).toMatchObject({
        outcome: "partial",
        kind: "unexpected-response",
        failedPullRequests: [1],
      });
      expect(storedNumbers()).toEqual([2]);
    });

    it.each([
      ["a rate limit", rateLimitedResponse({ "retry-after": "60" }, 429), "rate-limited"],
      ["a 401", { status: 401, body: { message: "Bad" } }, "account-problem"],
    ])("%s on one PR still stops the whole run", async (_label, response, outcome) => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.setPull({ number: 2, updatedAt: LATER });
      harness.github.failOn(/\/pulls\/2\/reviews/u, response);

      const result = await harness.sync();

      expect(result.outcome).toBe(outcome);
      expect(storedNumbers()).toEqual([]);
      expect(taken().some((request) => request.path.includes("/pulls/1"))).toBe(false);
    });

    it("a network failure on one PR still stops the whole run", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });

      const result = await harness.sync({
        getClient: () => ({
          ...harness.client,
          lastRateLimit: undefined,
          listPullRequestReviews: () =>
            Promise.reject(new GitHubApiError("network", "Connection lost.")),
        }),
      });

      expect(result).toMatchObject({ outcome: "failed", kind: "network" });
    });

    it("malformed JSON is a failure, as a result rather than a throw", async () => {
      harness.github.failOn(/\/pulls\?/u, { rawBody: "{nope" });

      await expect(harness.sync()).resolves.toMatchObject({
        outcome: "failed",
        kind: "unexpected-response",
      });
    });

    it("a connection failure is a failure, as a result rather than a throw", async () => {
      const closed = await startFakeHttpServer();
      await closed.close();

      await expect(
        harness.sync({
          getClient: () => createGitHubClient({ token: SYNC_TOKEN, baseUrl: closed.url }),
        }),
      ).resolves.toMatchObject({ outcome: "failed", kind: "network" });
    });

    it("an error nobody expected is a failure too", async () => {
      await expect(
        harness.sync({
          getClient: () => ({
            ...harness.client,
            lastRateLimit: undefined,
            getRepositorySettings: () => Promise.reject(new Error("Something odd")),
          }),
        }),
      ).resolves.toMatchObject({ outcome: "failed", kind: "unexpected", message: "Something odd" });
    });

    it("keeps PRs written before the failure", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.setPull({ number: 2, updatedAt: LATER });
      harness.github.failOn(/\/pulls\/1\/reviews/u, SERVER_ERROR);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "partial", counts: { written: 1 } });
      expect(storedNumbers()).toEqual([2]);
    });
  });

  describe("one permanently failing PR", () => {
    const REVIEWS_OF_1 = /\/pulls\/1\/reviews/u;

    it("three syncs keep everything else fresh; the watermark waits, then recovers", async () => {
      const { github } = harness;
      github.setPull({ number: 2, updatedAt: UPDATED });
      github.setPull({ number: 3, updatedAt: UPDATED });
      await harness.sync();
      const listEtag = harness.etag("pulls:all");
      const lastSuccessAt = harness.status()?.lastSuccessAt;
      harness.clock = new Date("2026-06-30T13:00:00.000Z");

      github.setPull({ number: 1, updatedAt: LATER });
      github.setPull({ number: 4, updatedAt: "2026-06-27T00:00:00Z" });
      github.failOn(REVIEWS_OF_1, { status: 403, body: { message: "No" } }, 3);

      for (const round of [1, 2, 3]) {
        if (round === 2) {
          const closedAt = "2026-06-26T00:00:00Z";
          github.setPull({ number: 3, updatedAt: closedAt, state: "closed", closedAt });
        }
        // eslint-disable-next-line no-await-in-loop
        const result = await harness.sync();
        expect(result).toMatchObject({
          outcome: "partial",
          kind: "forbidden",
          failedPullRequests: [1],
          counts: { pullRequestFailures: 1 },
        });
        expect(harness.status()?.updatedAtWatermark).toBe(UPDATED);
        expect(harness.etag("pulls:all")).toBe(listEtag);
        expect(harness.status()?.lastSuccessAt).toBe(lastSuccessAt);
        expect(harness.status()?.lastError).toMatchObject({
          kind: "forbidden",
          message: expect.stringContaining("#1") as string,
        });
        expect(storedNumbers()).toEqual([2, 3, 4]);
      }
      expect(stored(3)?.state).toBe("closed");

      const healed = await harness.sync();

      expect(healed.outcome).toBe("synced");
      expect(storedNumbers()).toEqual([1, 2, 3, 4]);
      expect(harness.status()?.updatedAtWatermark).toBe(LATER);
      expect(harness.status()?.lastError).toBeUndefined();
      expect(harness.status()?.lastSuccessAt).toBe("2026-06-30T13:00:00.000Z");
      expect(harness.etag("pulls:all")).not.toBe(listEtag);
    });

    it("still refreshes open PRs and runs the heads pass", async () => {
      const { github } = harness;
      github.setPull({ number: 2, updatedAt: UPDATED });
      await harness.sync();
      github.setCheckRuns(shaOf(2), [FAILING_RUN]);
      github.setPull({ number: 1, updatedAt: LATER });
      github.failOn(REVIEWS_OF_1, SERVER_ERROR);
      harness.fetchedHeads.length = 0;

      const result = await harness.sync();

      expect(result.outcome).toBe("partial");
      expect(stored(2)?.checksState).toBe("failing");
      expect(harness.fetchedHeads).toEqual([2]);
    });

    it("stops per-PR work after the limit, keeps the heads pass and names what failed", async () => {
      const { github } = harness;
      await syncedOpenPull(20);
      harness.fetchedHeads.length = 0;
      const total = MAX_PULL_REQUEST_FAILURES_PER_RUN + 3;
      for (let number = 1; number <= total; number += 1) {
        github.setPull({ number, updatedAt: `2026-06-${String(number + 20)}T00:00:00Z` });
      }
      github.failOn(/\/reviews/u, SERVER_ERROR, 100);

      const result = await harness.sync();

      expect(result).toMatchObject({
        outcome: "partial",
        counts: { pullRequestFailures: MAX_PULL_REQUEST_FAILURES_PER_RUN },
      });
      const requested = taken().map((request) => request.path);
      expect(requested.filter((path) => path.includes("/reviews"))).toHaveLength(
        MAX_PULL_REQUEST_FAILURES_PER_RUN,
      );
      // The open refresh is per-PR work too; the heads pass makes no API calls.
      expect(requested.some((path) => path.includes("/pulls/20"))).toBe(false);
      expect(harness.fetchedHeads).toEqual([20]);
      if (result.outcome === "partial") {
        expect(result.failedPullRequests).toEqual([8, 7, 6, 5, 4]);
        expect(result.message).toContain("#8, #7, #6, #5, #4");
      }
    });

    it("an open-refresh failure counts too and does not stop the others", async () => {
      const { github } = harness;
      github.setPull({ number: 1, updatedAt: UPDATED });
      github.setPull({ number: 2, updatedAt: UPDATED });
      await harness.sync();
      github.failOn(/\/pulls\/1$/u, SERVER_ERROR);
      github.setCheckRuns(shaOf(2), [FAILING_RUN]);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "partial", failedPullRequests: [1] });
      expect(stored(1)).toBeDefined();
      expect(stored(2)?.checksState).toBe("failing");
    });

    it("a rename during the run wins over the partial result", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });

      const result = await harness.sync({
        getClient: () => ({
          ...harness.client,
          lastRateLimit: undefined,
          listPullRequestReviews: () => {
            updateRepository(harness.database, harness.repositoryId, { name: "portal" });
            return Promise.reject(new Error("Odd"));
          },
        }),
      });

      expect(result).toMatchObject({ outcome: "failed", kind: "repository-changed" });
    });
  });

  describe("a 404 on a single PR", () => {
    const NOT_FOUND = { status: 404, body: { message: "Not Found" } };
    const inHours = (hours: number) => new Date(harness.clock.getTime() + hours * 60 * 60 * 1000);
    const missingSince = (number: number) =>
      getPullRequestMissingSince(harness.database, harness.repositoryId, number);

    it("on a new PR is retried, and the watermark waits for it", async () => {
      await syncedOpenPull(2);
      harness.github.setPull({ number: 1, updatedAt: LATER });
      harness.github.failOn(/\/pulls\/1$/u, NOT_FOUND);

      const first = await harness.sync();

      expect(first).toMatchObject({
        outcome: "partial",
        kind: "not-found",
        failedPullRequests: [1],
      });
      expect(stored(1)).toBeUndefined();
      expect(harness.status()?.updatedAtWatermark).toBe(UPDATED);

      expect((await harness.sync()).outcome).toBe("synced");
      expect(stored(1)?.updatedAt).toBe(LATER);
      expect(harness.status()?.updatedAtWatermark).toBe(LATER);
    });

    it("on a listed PR the store already has is retried, not marked", async () => {
      await syncedOpenPull();
      harness.github.setPull({ number: 1, updatedAt: LATER });
      harness.github.failOn(/\/pulls\/1$/u, NOT_FOUND);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "partial", failedPullRequests: [1] });
      expect(missingSince(1)).toBeUndefined();
      expect(stored(1)?.updatedAt).toBe(UPDATED);
    });

    it("on a listed PR skipped as already stored is retried, not marked", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.setPull({ number: 2, updatedAt: LATER });
      harness.github.failOn(/\/pulls\/2\/reviews/u, SERVER_ERROR);
      await harness.sync();
      harness.github.failOn(/\/pulls\/2\/reviews/u, SERVER_ERROR);
      // Stored PR 1 is listed again, since the watermark didn't move yet, and 404s just once.
      harness.github.failOn(/\/pulls\/1$/u, NOT_FOUND);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "partial", failedPullRequests: [2, 1] });
      expect(missingSince(1)).toBeUndefined();
    });

    it("on a stored PR marks it without failing; a good read clears the mark", async () => {
      await syncedOpenPull();
      harness.github.failOn(/\/pulls\/1$/u, NOT_FOUND);

      const first = await harness.sync();

      expect(first).toMatchObject({
        outcome: "synced",
        counts: { removed: 0, pullRequestFailures: 0 },
      });
      expect(missingSince(1)).toBe(harness.clock.toISOString());
      expect(storedNumbers()).toEqual([1]);
      expect(harness.status()?.lastError).toBeUndefined();

      // A 304, so nothing is written, and the mark must go all the same.
      expect(await harness.sync()).toMatchObject({ outcome: "synced", counts: { written: 0 } });
      expect(missingSince(1)).toBeUndefined();
      expect(stored(1)).toBeDefined();
    });

    it("on every stored PR at once deletes nothing", async () => {
      await syncedOpenPull(1);
      harness.github.setPull({ number: 2, updatedAt: UPDATED });
      await harness.sync();
      harness.github.failOn(/\/pulls\/\d+$/u, NOT_FOUND, 2);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "synced", counts: { removed: 0 } });
      expect(storedNumbers()).toEqual([1, 2]);

      await harness.sync();

      expect(missingSince(1)).toBeUndefined();
      expect(missingSince(2)).toBeUndefined();
    });

    it("keeps a PR before the grace period and keeps the first mark", async () => {
      await syncedOpenPull();
      const sha = shaOf(1);
      harness.github.removePull(1);
      await harness.sync();
      const marked = missingSince(1);
      const start = harness.clock;
      harness.clock = new Date(start.getTime() + PULL_REQUEST_MISSING_GRACE_MILLISECONDS - 1000);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "synced", counts: { removed: 0 } });
      expect(storedNumbers()).toEqual([1]);
      expect(missingSince(1)).toBe(marked);
      expect(harness.etag(`pull:1:status:${sha}`)).toBeDefined();
    });

    it("deletes a PR still gone after the grace period, with its ETags", async () => {
      await syncedOpenPull();
      const sha = shaOf(1);
      harness.github.removePull(1);
      await harness.sync();
      harness.clock = new Date(harness.clock.getTime() + PULL_REQUEST_MISSING_GRACE_MILLISECONDS);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "synced", counts: { removed: 1 } });
      expect(storedNumbers()).toEqual([]);
      expect(harness.etag("pull:1")).toBeUndefined();
      expect(harness.etag(`pull:1:status:${sha}`)).toBeUndefined();
      expect(harness.status()?.lastError).toBeUndefined();
    });

    it("a heal inside the grace period restarts the wait", async () => {
      await syncedOpenPull();
      harness.github.failOn(/\/pulls\/1$/u, NOT_FOUND);
      await harness.sync();
      await harness.sync();
      expect(missingSince(1)).toBeUndefined();
      harness.clock = inHours(25);
      harness.github.failOn(/\/pulls\/1$/u, NOT_FOUND);

      await harness.sync();

      expect(storedNumbers()).toEqual([1]);
      expect(missingSince(1)).toBe(harness.clock.toISOString());
    });

    it("doesn't delete in a run whose settings read failed", async () => {
      await syncedOpenPull();
      harness.github.removePull(1);
      await harness.sync();
      harness.clock = inHours(25);
      harness.github.failOn(/^\/repos\/acme\/backend$/u, SERVER_ERROR);

      const result = await harness.sync();

      expect(result.outcome).toBe("failed");
      expect(storedNumbers()).toEqual([1]);
    });

    it("a damaged row can be marked and deleted", async () => {
      await syncedOpenPull();
      harness.database
        .prepare(`UPDATE pull_requests SET created_at = 'bad' WHERE number = 1`)
        .run();
      harness.github.removePull(1);

      expect(await harness.sync()).toMatchObject({ outcome: "synced", counts: { removed: 0 } });
      expect(missingSince(1)).toBe(harness.clock.toISOString());

      harness.clock = inHours(24);
      expect(await harness.sync()).toMatchObject({ outcome: "synced", counts: { removed: 1 } });
    });
  });

  describe("a refused write", () => {
    it("doesn't store ETags for data the row doesn't hold", async () => {
      await syncedOpenPull();
      // A single read moves the row past the watermark while the list still answers 304.
      harness.github.failOn(/\/pulls\?/u, { status: 304 });
      harness.github.setPull({ number: 1, updatedAt: LATER });
      await harness.sync();
      expect(stored(1)?.updatedAt).toBe(LATER);
      expect(harness.status()?.updatedAtWatermark).toBe(UPDATED);
      const sha = shaOf(1);
      const checkEtag = harness.etag(`pull:1:check-runs:${sha}`);
      // List and read lag together: older than the row, but not older than each other.
      harness.github.setPull({ number: 1, updatedAt: "2026-06-24T00:00:00Z" });
      harness.github.setCheckRuns(sha, [FAILING_RUN]);

      const lagging = await harness.sync();

      expect(lagging).toMatchObject({ outcome: "synced", counts: { written: 0 } });
      expect(stored(1)?.updatedAt).toBe(LATER);
      expect(harness.etag(`pull:1:check-runs:${sha}`)).toBe(checkEtag);

      harness.github.setPull({ number: 1, updatedAt: LATER });
      await harness.sync();

      expect(stored(1)?.checksState).toBe("failing");
    });
  });

  describe("an open PR whose read is older than its row", () => {
    it("still refreshes the checks, and keeps the rest of the row and its ETag", async () => {
      // PR 2 keeps the watermark ahead, so PR 1 only ever gets the ETag-driven refresh.
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.setPull({ number: 2, state: "closed", updatedAt: LATER, closedAt: LATER });
      await harness.sync();
      const before = stored(1);
      const sha = shaOf(1);
      const pullEtag = harness.etag("pull:1");
      const checkEtag = harness.etag(`pull:1:check-runs:${sha}`);
      expect(pullEtag).toBeDefined();
      harness.github.setPull({
        number: 1,
        updatedAt: "2026-06-10T00:00:00Z",
        title: "Old title",
        mergeable: false,
        mergeableState: "dirty",
      });
      harness.github.setCheckRuns(sha, [FAILING_RUN]);

      const result = await harness.sync();

      expect(result.outcome).toBe("synced");
      expect(stored(1)).toEqual({ ...before, checksState: "failing" });
      expect(harness.etag("pull:1")).toBe(pullEtag);
      expect(harness.etag(`pull:1:check-runs:${sha}`)).not.toBe(checkEtag);
    });
  });

  describe("a run that restarts", () => {
    it("makes progress on a small budget and then moves the watermark", async () => {
      const { github } = harness;
      const total = 10;
      for (let number = 1; number <= total; number += 1) {
        github.setPull({ number, updatedAt: `2026-06-${String(number + 10)}T00:00:00Z` });
      }

      let storedCount = 0;
      let outcome = "";
      for (let run = 0; run < total && outcome !== "synced"; run += 1) {
        // A new window; enough for a few PRs per run, not for all of them.
        github.requestBudget = 20;
        // eslint-disable-next-line no-await-in-loop
        outcome = (await harness.sync()).outcome;
        const now = storedNumbers().length;
        expect(now).toBeGreaterThan(storedCount);
        storedCount = now;
        if (outcome !== "synced") {
          expect(outcome).toBe("rate-limited");
          expect(harness.status()?.updatedAtWatermark).toBeUndefined();
        }
      }

      expect(outcome).toBe("synced");
      expect(storedCount).toBe(total);
      expect(harness.status()?.updatedAtWatermark).toBe("2026-06-20T00:00:00Z");
    });

    it("after a failed run, skips only PRs already stored at the listed time", async () => {
      const { github } = harness;
      github.setPull({ number: 1, state: "closed", updatedAt: UPDATED, closedAt: UPDATED });
      github.setPull({ number: 2, updatedAt: LATER });
      github.setPull({ number: 3, updatedAt: "2026-06-25T00:00:00Z" });
      github.failOn(/\/pulls\/3\/reviews/u, SERVER_ERROR);
      await harness.sync();
      expect(storedNumbers()).toEqual([1, 2]);
      taken();

      await harness.sync();

      const requested = taken().map((request) => request.path);
      expect(requested.some((path) => path.includes("/pulls/3/reviews"))).toBe(true);
      expect(requested.some((path) => path.includes("/pulls/1/"))).toBe(false);
      // Still open, so it gets the cheap refresh rather than no read at all.
      expect(requested.some((path) => path.includes("/pulls/2/reviews"))).toBe(false);
      expect(requested).toContain("/repos/acme/backend/pulls/2");
    });
  });

  describe("paging against a list that moves", () => {
    const setUpThreeNew = async () => {
      const { github } = harness;
      await syncedOpenPull();
      github.pullListPageSize = 2;
      github.setPull({ number: 2, updatedAt: "2026-06-25T00:00:00Z" });
      github.setPull({ number: 3, updatedAt: "2026-06-26T00:00:00Z" });
      github.setPull({ number: 4, updatedAt: "2026-06-27T00:00:00Z" });
    };

    it("a PR updated during paging jumps to page 1 and is caught next run", async () => {
      const { github } = harness;
      await setUpThreeNew();
      github.beforeRequest(/state=all.*page=2/u, () => {
        github.setPull({ number: 2, updatedAt: LATER });
      });

      await harness.sync();

      // Page 2 was computed after the update, so PR 2 is on neither page this run.
      expect(stored(2)).toBeUndefined();
      expect(storedNumbers()).toEqual([1, 3, 4]);
      expect(harness.status()?.updatedAtWatermark).toBe("2026-06-27T00:00:00Z");

      await harness.sync();

      expect(stored(2)?.updatedAt).toBe(LATER);
      expect(harness.status()?.updatedAtWatermark).toBe(LATER);
    });

    it("shifted pages list a PR twice and it is read once", async () => {
      const { github } = harness;
      await setUpThreeNew();
      github.beforeRequest(/state=all.*page=2/u, () => {
        github.setPull({ number: 5, updatedAt: LATER });
      });
      taken();

      await harness.sync();

      const reads = taken().filter((request) => request.path.includes("/pulls/3/reviews"));
      expect(reads).toHaveLength(1);
      expect(storedNumbers()).toEqual([1, 2, 3, 4]);
      expect(harness.status()?.updatedAtWatermark).toBe("2026-06-27T00:00:00Z");
    });

    it("reads state=open before state=all, so the later list sets the watermark", async () => {
      const { github } = harness;
      github.setPull({ number: 1, updatedAt: "2020-02-02T00:00:00Z" });
      github.beforeRequest(/state=all/u, () => {
        github.setPull({ number: 1, updatedAt: LATER });
      });

      await harness.sync();

      const lists = taken()
        .map((request) => request.path)
        .filter((path) => path.includes("/pulls?"));
      expect(lists[0]).toContain("state=open");
      expect(lists[1]).toContain("state=all");
      expect(stored(1)?.updatedAt).toBe(LATER);
      expect(harness.status()?.updatedAtWatermark).toBe(LATER);
    });
  });

  describe("rate limit wait", () => {
    const inSeconds = (seconds: number) =>
      String(Math.floor((harness.clock.getTime() + seconds * 1000) / 1000));
    const after = (milliseconds: number) =>
      new Date(harness.clock.getTime() + milliseconds).toISOString();

    const hitLimit = async (headers: Record<string, string>, status = 403) => {
      harness.github.failOn(/^\/repos\/acme\/backend$/u, rateLimitedResponse(headers, status));
      return harness.sync();
    };

    it("uses Retry-After when quota is left, over a later reset", async () => {
      const result = await hitLimit({
        "retry-after": "120",
        "x-ratelimit-remaining": "10",
        "x-ratelimit-reset": inSeconds(1800),
      });
      expect(result).toMatchObject({ outcome: "rate-limited", resetAt: after(120_000) });
    });

    it("accepts Retry-After: 0", async () => {
      const result = await hitLimit({ "retry-after": "0" }, 429);
      expect(result).toMatchObject({ outcome: "rate-limited", resetAt: after(0) });
    });

    it("waits for the later of the two when the quota is gone", async () => {
      const later = await hitLimit({
        "retry-after": "60",
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": inSeconds(1800),
      });
      expect(later).toMatchObject({ resetAt: after(1_800_000) });

      const retryLater = await hitLimit({
        "retry-after": "1800",
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": inSeconds(60),
      });
      expect(retryLater).toMatchObject({ resetAt: after(1_800_000) });
    });

    it("uses the reset when there is no Retry-After", async () => {
      const result = await hitLimit({
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": inSeconds(600),
      });
      expect(result).toMatchObject({ resetAt: after(600_000) });
    });

    it("waits the default when nothing says how long", async () => {
      harness.github.failOn(/^\/repos\/acme\/backend$/u, {
        status: 403,
        body: { message: "You have exceeded a secondary rate limit" },
      });
      const result = await harness.sync();
      expect(result).toMatchObject({
        outcome: "rate-limited",
        resetAt: after(RATE_LIMIT_DEFAULT_WAIT_MILLISECONDS),
      });
    });

    it("waits the default when the reset is already past", async () => {
      const result = await hitLimit({
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": inSeconds(-600),
      });
      expect(result).toMatchObject({ resetAt: after(RATE_LIMIT_DEFAULT_WAIT_MILLISECONDS) });
    });

    it.each([
      ["Retry-After", { "retry-after": "999999999" }],
      ["a far-away reset", { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "99999999999" }],
      [
        "a reset too large for a date",
        { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "9007199254740991" },
      ],
      ["a Retry-After too large to parse", { "retry-after": "99999999999999999999999" }],
    ])("caps %s and stores a valid date", async (_label, headers) => {
      const result = await hitLimit(headers);
      expect(result.outcome).toBe("rate-limited");
      if (result.outcome === "rate-limited") {
        expect(Date.parse(result.resetAt)).toBeLessThanOrEqual(
          harness.clock.getTime() + RATE_LIMIT_MAX_WAIT_MILLISECONDS,
        );
        expect(harness.status()?.rateLimitResetAt).toBe(result.resetAt);
      }
    });

    it("records the failure and the reset together", async () => {
      await hitLimit({ "retry-after": "120" });
      expect(harness.status()).toMatchObject({
        lastError: { kind: "rate-limited" },
        rateLimitResetAt: after(120_000),
      });
    });

    it("rolls both back when the reset cannot be stored", async () => {
      harness.database.exec(`
        CREATE TRIGGER refuse_reset BEFORE UPDATE OF rate_limit_reset_at ON repository_sync
        BEGIN SELECT RAISE(ABORT, 'refused'); END;
      `);

      await expect(hitLimit({ "retry-after": "120" })).rejects.toThrow("refused");

      expect(harness.status()?.lastError).toBeUndefined();
      expect(harness.status()?.rateLimitResetAt).toBeUndefined();
    });

    it("a secondary limit with quota left ignores a far reset and waits the default", async () => {
      const result = await hitLimit({
        "x-ratelimit-remaining": "4000",
        "x-ratelimit-reset": inSeconds(3000),
      });
      expect(result).toMatchObject({
        outcome: "rate-limited",
        resetAt: after(RATE_LIMIT_DEFAULT_WAIT_MILLISECONDS),
      });
    });

    it("falls back to the last known reset when the quota was gone and the answer has none", async () => {
      harness.github.rateLimitHeaders = {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": inSeconds(1800),
      };
      harness.github.failOn(/state=all/u, {
        status: 403,
        body: { message: "You have exceeded a secondary rate limit" },
      });

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "rate-limited", resetAt: after(1_800_000) });
    });

    it("ignores the last known reset while quota is left", async () => {
      harness.github.rateLimitHeaders = {
        "x-ratelimit-remaining": "10",
        "x-ratelimit-reset": inSeconds(1800),
      };
      harness.github.failOn(/state=all/u, {
        status: 403,
        body: { message: "You have exceeded a secondary rate limit" },
      });

      const result = await harness.sync();

      expect(result).toMatchObject({ resetAt: after(RATE_LIMIT_DEFAULT_WAIT_MILLISECONDS) });
    });

    it("stops on a limit on the optional sources too, and nothing moves", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.failOn(/\/check-runs/u, rateLimitedResponse({ "retry-after": "60" }, 429));

      const result = await harness.sync();

      expect(result.outcome).toBe("rate-limited");
      expect(storedNumbers()).toEqual([]);
      expect(harness.status()?.updatedAtWatermark).toBeUndefined();
      expect(harness.etag("pulls:all")).toBeUndefined();
    });

    it("a limit partway through a list keeps nothing from it", async () => {
      const { github } = harness;
      github.pullListPageSize = 1;
      github.setPull({ number: 1, updatedAt: UPDATED });
      github.setPull({ number: 2, updatedAt: LATER });
      github.failOn(/state=open.*page=2/u, rateLimitedResponse({ "retry-after": "60" }));

      const result = await harness.sync();

      expect(result.outcome).toBe("rate-limited");
      expect(storedNumbers()).toEqual([]);
    });

    it("a success clears an earlier reset", async () => {
      await hitLimit({ "retry-after": "120" });

      await harness.sync();

      expect(harness.status()?.rateLimitResetAt).toBeUndefined();
      expect(harness.status()?.lastError).toBeUndefined();
    });
  });

  describe("rename during a sync", () => {
    const rename = () => {
      updateRepository(harness.database, harness.repositoryId, { name: "portal" });
    };

    it("stops before writing a PR of the old name", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.beforeRequest(/\/pulls\/1\/reviews/u, rename);

      const result = await harness.sync();

      expect(result).toMatchObject({
        outcome: "failed",
        kind: "repository-changed",
        message: expect.stringContaining("renamed") as string,
      });
      expect(storedNumbers()).toEqual([]);
      expect(harness.status()?.updatedAtWatermark).toBeUndefined();
      expect(harness.etag("pulls:all")).toBeUndefined();
      expect(harness.status()?.lastError?.kind).toBe("repository-changed");
    });

    it("stops before the settings write too", async () => {
      harness.github.beforeRequest(/^\/repos\/acme\/backend$/u, rename);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "failed", kind: "repository-changed" });
      expect(harness.status()?.fullName).toBeUndefined();
      expect(harness.etag("repository")).toBeUndefined();
    });

    it("stops before the success write", async () => {
      await syncedOpenPull();
      // The last call of this run: the refresh's combined status.
      harness.github.beforeRequest(/\/status/u, rename);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "failed", kind: "repository-changed" });
      expect(harness.status()?.lastSuccessAt).toBeUndefined();
      expect(storedNumbers()).toEqual([]);
    });

    it("catches a rename and back, which wiped what this run wrote", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.beforeRequest(/\/pulls\/1\/reviews/u, () => {
        rename();
        updateRepository(harness.database, harness.repositoryId, { name: "backend" });
      });

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "failed", kind: "repository-changed" });
      expect(harness.status()?.updatedAtWatermark).toBeUndefined();
    });

    it("catches a rename and back after a settings 304", async () => {
      await syncedOpenPull();
      harness.github.setPull({ number: 2, updatedAt: LATER });
      harness.github.beforeRequest(/\/pulls\/2\/reviews/u, () => {
        rename();
        updateRepository(harness.database, harness.repositoryId, { name: "backend" });
      });

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "failed", kind: "repository-changed" });
      expect(harness.status()?.updatedAtWatermark).toBeUndefined();
      expect(storedNumbers()).toEqual([]);
    });

    it("the refresh write stops too, and old data stays out", async () => {
      await syncedOpenPull();
      harness.github.setCheckRuns(shaOf(1), [FAILING_RUN]);
      harness.github.beforeRequest(/\/check-runs/u, rename);

      const result = await harness.sync();

      expect(result).toMatchObject({ outcome: "failed", kind: "repository-changed" });
      expect(storedNumbers()).toEqual([]);
    });

    it("the missing-PR write stops the run at once, marking or deleting", async () => {
      await syncedOpenPull(1);
      harness.github.setPull({ number: 2, updatedAt: UPDATED });
      await harness.sync();
      harness.github.removePull(1);
      await harness.sync();
      harness.clock = new Date(harness.clock.getTime() + PULL_REQUEST_MISSING_GRACE_MILLISECONDS);
      harness.github.beforeRequest(/\/pulls\/1$/u, rename);
      taken();

      const result = await harness.sync();

      expect(result).toMatchObject({
        outcome: "failed",
        kind: "repository-changed",
        counts: { removed: 0 },
      });
      // PR 1 comes first and the guard stops there, before PR 2's refresh.
      expect(taken().some((request) => request.path.includes("/pulls/2"))).toBe(false);
    });

    it("a case-only edit is the same repo", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.beforeRequest(/\/pulls\/1\/reviews/u, () => {
        updateRepository(harness.database, harness.repositoryId, { name: "BACKEND" });
      });

      const result = await harness.sync();

      expect(result.outcome).toBe("synced");
      expect(storedNumbers()).toEqual([1]);
    });

    it("a repo removed during the run stops it without a throw", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.beforeRequest(/\/pulls\/1\/reviews/u, () => {
        harness.database.prepare("DELETE FROM repositories WHERE id = ?").run(harness.repositoryId);
      });

      await expect(harness.sync()).resolves.toMatchObject({
        outcome: "failed",
        kind: "repository-changed",
        message: expect.stringContaining("removed") as string,
      });
    });
  });

  describe("heads", () => {
    it("fetches a missing head for an open and a stored closed PR, and counts them", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.setPull({ number: 2, state: "closed", updatedAt: UPDATED, closedAt: UPDATED });

      const result = await harness.sync();

      expect(harness.fetchedHeads.toSorted((a, b) => a - b)).toEqual([1, 2]);
      expect(result).toMatchObject({ counts: { headsFetched: 2, headFetchFailures: 0 } });
    });

    it("a failed fetch counts and neither fails the sync nor loses the PR", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });

      const result = await harness.sync({
        fetchPullRequestHead: () => Promise.reject(new Error("no such ref")),
      });

      expect(result).toMatchObject({
        outcome: "synced",
        counts: { headsFetched: 0, headFetchFailures: 1 },
      });
      expect(storedNumbers()).toEqual([1]);
      expect(harness.status()?.updatedAtWatermark).toBe(UPDATED);
    });

    it("stops trying after a few failures, still counting the rest", async () => {
      const total = MAX_HEAD_FETCH_FAILURES_PER_RUN + 2;
      for (let number = 1; number <= total; number += 1) {
        harness.github.setPull({ number, updatedAt: UPDATED });
      }
      let attempts = 0;

      const result = await harness.sync({
        fetchPullRequestHead: () => {
          attempts += 1;
          return Promise.reject(new Error("network down"));
        },
      });

      expect(attempts).toBe(MAX_HEAD_FETCH_FAILURES_PER_RUN);
      expect(result).toMatchObject({ outcome: "synced", counts: { headFetchFailures: total } });
    });

    it("a mirror that is missing altogether costs no PR data", async () => {
      harness.github.setPull({
        number: 1,
        state: "closed",
        updatedAt: UPDATED,
        closedAt: UPDATED,
        mergedAt: UPDATED,
        mergeCommitSha: "c".repeat(40),
      });

      const result = await harness.sync({ mirrorPath: "/nonexistent/mirror.git" });

      expect(result).toMatchObject({ outcome: "synced", counts: { headFetchFailures: 1 } });
      expect(stored(1)?.mergeMethodGuess).toBeNull();
    });

    it("doesn't run the heads pass after a failure", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.failOn(/state=all/u, SERVER_ERROR);

      await harness.sync();

      expect(harness.fetchedHeads).toEqual([]);
    });

    it("the default head fetch starts git from the given base environment", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      const baseEnvironment = { PATH: process.env.PATH ?? "", GIT_ALLOW_PROTOCOL: "file" };
      headFetches.length = 0;

      await harness.sync({ fetchPullRequestHead: undefined, baseEnvironment });

      expect(headFetches).toEqual([{ number: 1, baseEnvironment }]);
    });

    // Jarvis: the entry point's platform reaches git, so a timed-out fetch is stopped the right way.
    it("the default head fetch passes on the given platform", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      const baseEnvironment = { PATH: process.env.PATH ?? "", GIT_ALLOW_PROTOCOL: "file" };
      headFetchPlatforms.length = 0;

      await harness.sync({ fetchPullRequestHead: undefined, baseEnvironment, platform: "linux" });

      expect(headFetchPlatforms).toEqual(["linux"]);
    });
  });

  describe("safety", () => {
    const runEverything = async () => {
      const { github } = harness;
      github.setPull({ number: 1, updatedAt: UPDATED, body: "other/thing#2" });
      github.setPull({ number: 2, state: "closed", updatedAt: LATER, closedAt: LATER });
      await harness.sync();
      github.setCheckRuns(shaOf(1), [FAILING_RUN]);
      await harness.sync();
      github.failOn(/\/check-runs/u, rateLimitedResponse({ "retry-after": "60" }, 429));
      await harness.sync();
      github.failOn(/^\/repos\/acme\/backend$/u, { status: 401, body: { message: "Bad" } });
      return harness.sync();
    };

    it("sends only GET, always with the token of the given client", async () => {
      await runEverything();

      expect(harness.github.requests.length).toBeGreaterThan(5);
      for (const request of harness.github.requests) {
        expect(request.method).toBe("GET");
        expect(request.body).toBe("");
        expect(request.headers.authorization).toBe(`Bearer ${SYNC_TOKEN}`);
      }
    });

    it("keeps the token out of results, messages and storage", async () => {
      const result = await runEverything();
      expect(JSON.stringify(result)).not.toContain(SYNC_TOKEN);

      const tables = harness.database
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
        .all()
        .map((row) => String(row.name));
      for (const table of tables) {
        const rows = harness.database.prepare(`SELECT * FROM "${table}"`).all();
        expect(JSON.stringify(rows)).not.toContain(SYNC_TOKEN);
      }
    });
  });

  describe("cancelling", () => {
    const NEWEST = "2026-06-20T00:00:03Z";

    const threePulls = () => {
      harness.github.setPull({ number: 3, updatedAt: NEWEST });
      harness.github.setPull({ number: 2, updatedAt: "2026-06-20T00:00:02Z" });
      harness.github.setPull({ number: 1, updatedAt: "2026-06-20T00:00:01Z" });
    };

    it("does nothing with a signal already aborted, not even recording an attempt", async () => {
      threePulls();

      const result = await harness.sync({ signal: AbortSignal.abort() });

      expect(result.outcome).toBe("cancelled");
      expect(harness.github.takeRequests()).toEqual([]);
      expect(harness.status()?.lastAttemptAt).toBeUndefined();
    });

    it("stops between PRs, keeps what it read, and moves neither watermark nor list ETag", async () => {
      threePulls();
      const controller = new AbortController();
      harness.github.beforeRequest(/\/pulls\/3$/u, () => {
        controller.abort();
      });

      const result = await harness.sync({ signal: controller.signal });

      expect(result).toMatchObject({ outcome: "cancelled", counts: { written: 1 } });
      expect(storedNumbers()).toEqual([3]);
      const status = harness.status();
      expect(status?.updatedAtWatermark).toBeUndefined();
      expect(status?.lastSuccessAt).toBeUndefined();
      expect(status?.lastError).toBeUndefined();
      expect(harness.etag("pulls:all")).toBeUndefined();
      expect(harness.etag("pulls:open")).toBeUndefined();
    });

    it("a later run recovers and reads only what is left", async () => {
      threePulls();
      const controller = new AbortController();
      harness.github.beforeRequest(/\/pulls\/3$/u, () => {
        controller.abort();
      });
      await harness.sync({ signal: controller.signal });
      harness.github.takeRequests();

      const result = await harness.sync();

      expect(result.outcome).toBe("synced");
      expect(storedNumbers()).toEqual([1, 2, 3]);
      expect(harness.status()?.updatedAtWatermark).toBe(NEWEST);
      expect(harness.etag("pulls:all")).toBeDefined();
      const paths = harness.github.takeRequests().map(({ path }) => path);
      expect(paths).toContain("/repos/acme/backend/pulls/1");
      expect(paths).not.toContain("/repos/acme/backend/pulls/3/reviews");
    });

    it("stops in the open refresh, leaving the old watermark and list ETag", async () => {
      threePulls();
      await harness.sync();
      const watermark = harness.status()?.updatedAtWatermark;
      const etag = harness.etag("pulls:all");
      harness.github.setPull({ number: 3, updatedAt: "2026-06-21T00:00:00Z" });
      const controller = new AbortController();
      harness.github.beforeRequest(/\/pulls\/3$/u, () => {
        controller.abort();
      });
      harness.github.takeRequests();

      const result = await harness.sync({ signal: controller.signal });

      expect(result.outcome).toBe("cancelled");
      expect(harness.status()?.updatedAtWatermark).toBe(watermark);
      expect(harness.etag("pulls:all")).toBe(etag);
      // The stop came before the open refresh of the others.
      const paths = harness.github.takeRequests().map(({ path }) => path);
      expect(paths).not.toContain("/repos/acme/backend/pulls/1");
    });

    it("a stop right after the settings sends no further request", async () => {
      threePulls();
      const controller = new AbortController();
      harness.github.beforeRequest(/^\/repos\/acme\/backend$/u, () => {
        controller.abort();
      });

      const result = await harness.sync({ signal: controller.signal });

      expect(result.outcome).toBe("cancelled");
      expect(taken().map(({ path }) => path)).toEqual(["/repos/acme/backend"]);
    });

    it("a stop during the open list sends no state=all list", async () => {
      threePulls();
      const controller = new AbortController();
      harness.github.beforeRequest(/\/pulls\?.*state=open/u, () => {
        controller.abort();
      });

      const result = await harness.sync({ signal: controller.signal });

      expect(result.outcome).toBe("cancelled");
      const lists = taken()
        .map(({ path }) => path)
        .filter((path) => path.includes("/pulls?"));
      expect(lists).toHaveLength(1);
      expect(lists[0]).toContain("state=open");
    });

    it("a stop right after listing reads no PR", async () => {
      threePulls();
      const controller = new AbortController();
      harness.github.beforeRequest(/\/pulls\?.*state=all/u, () => {
        controller.abort();
      });

      const result = await harness.sync({ signal: controller.signal });

      expect(result.outcome).toBe("cancelled");
      expect(storedNumbers()).toEqual([]);
      const paths = taken().map(({ path }) => path.split("?")[0]);
      expect(paths.at(-1)).toBe("/repos/acme/backend/pulls");
      expect(paths.filter((path) => path?.includes("/pulls/"))).toEqual([]);
    });

    it("a stop during the heads pass records no finish", async () => {
      threePulls();
      const controller = new AbortController();

      const result = await harness.sync({
        signal: controller.signal,
        fetchPullRequestHead: () => {
          controller.abort();
          return Promise.resolve();
        },
      });

      expect(result.outcome).toBe("cancelled");
      expect(storedNumbers()).toEqual([1, 2, 3]);
      const status = harness.status();
      expect(status?.lastSuccessAt).toBeUndefined();
      expect(status?.updatedAtWatermark).toBeUndefined();
      expect(status?.lastError).toBeUndefined();
      expect(harness.etag("pulls:all")).toBeUndefined();
    });

    it("stops before fetching heads and keeps the previous error", async () => {
      harness.github.setPull({ number: 1, updatedAt: UPDATED });
      harness.github.failOn(/^\/repos\/acme\/backend$/u, SERVER_ERROR);
      await harness.sync();
      const lastError = harness.status()?.lastError;
      expect(lastError).toBeDefined();
      const controller = new AbortController();
      harness.github.beforeRequest(/\/pulls\/1$/u, () => {
        controller.abort();
      });

      const result = await harness.sync({ signal: controller.signal });

      expect(result.outcome).toBe("cancelled");
      expect(harness.fetchedHeads).toEqual([]);
      expect(harness.status()?.lastError).toEqual(lastError);
    });
  });
});
