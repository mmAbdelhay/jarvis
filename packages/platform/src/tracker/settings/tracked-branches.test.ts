import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import { insertAccountProfile } from "./account-profiles.js";
import { getCommitPatchIds, setCommitPatchIds } from "./commit-patch-ids.js";
import { deleteRepository, insertRepository, updateRepository } from "./repositories.js";
import { wipeRepositoryPullRequestData } from "./repository-sync.js";
import {
  deleteTrackedBranches,
  type ForkPointDecision,
  getForkPointState,
  getTrackedBranch,
  listForkPointStates,
  listTrackedBranches,
  markTrackedBranchesDeleted,
  type TrackedBranchSighting,
  upsertTrackedBranches,
  wipeRepositoryChangeIdentity,
  writeTrackedBranchSightings,
} from "./tracked-branches.js";
import { inTransaction } from "./transaction.js";

const headOne = "1".repeat(40);
const headTwo = "2".repeat(40);
const forkOne = "a".repeat(40);
const forkTwo = "b".repeat(40);
const sha256Head = "c".repeat(64);
const scheme = "verbatim@git-2.56.0";

const firstSeen = new Date("2026-11-01T10:00:00.000Z");
const laterSeen = new Date("2026-11-02T10:00:00.000Z");
const gone = new Date("2026-11-03T10:00:00.000Z");
const returned = new Date("2026-11-04T10:00:00.000Z");

const name = "feature/login";

const keep: ForkPointDecision = { action: "keep" };

const setFork = (sha: string | null, forkedFrom: string | null = null): ForkPointDecision => ({
  action: "set",
  sha,
  forkedFrom,
});

const restartFork = (sha: string | null, forkedFrom: string | null = null): ForkPointDecision => ({
  action: "restart",
  sha,
  forkedFrom,
});

const sighting = (changes: Partial<TrackedBranchSighting> = {}): TrackedBranchSighting => ({
  name,
  headSha: headOne,
  forkPoint: keep,
  ...changes,
});

describe("tracked branches store", () => {
  let store: TestDatabase;
  let repositoryId: string;
  let otherRepositoryId: string;

  beforeEach(async () => {
    store = await createTestDatabase();
    const profile = insertAccountProfile(store.database, workProfile);
    const addRepository = (repositoryName: string): string =>
      insertRepository(store.database, {
        owner: "acme",
        name: repositoryName,
        label: repositoryName,
        accountProfileId: profile.id,
      }).id;
    repositoryId = addRepository("backend");
    otherRepositoryId = addRepository("portal");
  });

  afterEach(async () => {
    await store.close();
  });

  const put = (changes: Partial<TrackedBranchSighting> = {}, at = firstSeen): number =>
    upsertTrackedBranches(store.database, repositoryId, [sighting(changes)], at);

  const stored = (branch = name) => getTrackedBranch(store.database, repositoryId, branch);

  const names = (options?: { includeDeleted?: boolean }): string[] =>
    listTrackedBranches(store.database, repositoryId, options).map((branch) => branch.name);

  const forkOf = (branch = name) => {
    const row = stored(branch);
    return { forkPointSha: row?.forkPointSha, forkedFrom: row?.forkedFrom };
  };

  // Writes raw values the schema's CHECK constraints would reject, as a hand-edited database might hold.
  const writeUnchecked = (assignments: string, ...values: Array<string | number | null>): void => {
    store.database.exec("PRAGMA ignore_check_constraints = ON");
    try {
      store.database
        .prepare(`UPDATE tracked_branches SET ${assignments} WHERE repository_id = ?`)
        .run(...values, repositoryId);
    } finally {
      store.database.exec("PRAGMA ignore_check_constraints = OFF");
    }
  };

  const rowCount = (): number =>
    Number(store.database.prepare("SELECT count(*) AS total FROM tracked_branches").get()?.total);

  it("returns undefined for a branch it does not have", () => {
    expect(stored()).toBeUndefined();
  });

  describe("round trips", () => {
    it("stores a first sighting with its nullable fields null", () => {
      expect(put()).toBe(1);
      expect(stored()).toEqual({
        repositoryId,
        name,
        headSha: headOne,
        forkPointSha: null,
        forkedFrom: null,
        firstSeenAt: firstSeen.toISOString(),
        lastSeenAt: firstSeen.toISOString(),
        deletedAt: null,
      });
    });

    it("stores a first sighting with its fork point", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      expect(forkOf()).toEqual({ forkPointSha: forkOne, forkedFrom: "dev" });
    });

    it("keeps a fork point with no known source", () => {
      put({ forkPoint: setFork(forkOne) });
      expect(forkOf()).toEqual({ forkPointSha: forkOne, forkedFrom: null });
    });

    it("accepts SHA-256 object names", () => {
      put({ headSha: sha256Head, forkPoint: setFork(sha256Head) });
      expect(stored()?.headSha).toBe(sha256Head);
      expect(stored()?.forkPointSha).toBe(sha256Head);
    });

    it("stores a whole batch and counts it", () => {
      expect(
        upsertTrackedBranches(
          store.database,
          repositoryId,
          [sighting({ name: "a" }), sighting({ name: "b" }), sighting({ name: "c" })],
          firstSeen,
        ),
      ).toBe(3);
      expect(names()).toEqual(["a", "b", "c"]);
    });

    it("does nothing for an empty batch", () => {
      expect(upsertTrackedBranches(store.database, repositoryId, [], firstSeen)).toBe(0);
      expect(rowCount()).toBe(0);
    });

    it("does nothing for an unknown repo", () => {
      expect(upsertTrackedBranches(store.database, "no-such-repo", [sighting()], firstSeen)).toBe(
        0,
      );
      expect(rowCount()).toBe(0);
      expect(listTrackedBranches(store.database, "no-such-repo")).toEqual([]);
    });
  });

  describe("a later sighting", () => {
    it("moves the head and last seen, and keeps first seen", () => {
      put();
      put({ headSha: headTwo }, laterSeen);

      expect(stored()).toMatchObject({
        headSha: headTwo,
        firstSeenAt: firstSeen.toISOString(),
        lastSeenAt: laterSeen.toISOString(),
      });
      expect(rowCount()).toBe(1);
    });
  });

  describe("keep", () => {
    beforeEach(() => {
      put({ forkPoint: setFork(forkOne, "dev") });
    });

    const kept = { forkPointSha: forkOne, forkedFrom: "dev" };

    it("leaves the fork point and source as stored while the head moves", () => {
      put({ headSha: headTwo }, laterSeen);

      expect(forkOf()).toEqual(kept);
      expect(stored()?.headSha).toBe(headTwo);
    });

    it("holds over many sightings", () => {
      for (const headSha of [headTwo, headOne, headTwo]) {
        put({ headSha }, laterSeen);
        expect(forkOf()).toEqual(kept);
      }
    });

    it("holds through deletion and return", () => {
      markTrackedBranchesDeleted(store.database, repositoryId, [name], gone);
      expect(forkOf()).toEqual(kept);

      put({ headSha: headTwo }, returned);
      expect(forkOf()).toEqual(kept);
      expect(stored()?.deletedAt).toBeNull();
    });

    it("writes no fork point for a branch seen for the first time", () => {
      put({ name: "new" });
      expect(forkOf("new")).toEqual({ forkPointSha: null, forkedFrom: null });
    });

    it("leaves an unknown fork point unknown", () => {
      put({ name: "unknown" });
      put({ name: "unknown", headSha: headTwo }, laterSeen);
      expect(forkOf("unknown")).toEqual({ forkPointSha: null, forkedFrom: null });
    });

    it("holds through a nested transaction that fails", () => {
      expect(() => {
        inTransaction(store.database, () => {
          put({ headSha: headTwo, forkPoint: restartFork(forkTwo, "uat") }, laterSeen);
          throw new Error("boom");
        });
      }).toThrow("boom");
      expect(forkOf()).toEqual(kept);
      expect(stored()).toMatchObject({ headSha: headOne, firstSeenAt: firstSeen.toISOString() });
    });

    it("holds through the PR data wipe", () => {
      wipeRepositoryPullRequestData(store.database, repositoryId);
      expect(forkOf()).toEqual(kept);
    });

    it("holds through a repo update that is no rename", () => {
      updateRepository(store.database, repositoryId, { label: "new label", name: "BACKEND" });
      expect(forkOf()).toEqual(kept);
    });
  });

  describe("set", () => {
    it("replaces a recorded fork point and source, and keeps first seen", () => {
      put({ forkPoint: setFork(forkOne, "dev") });

      put({ headSha: headTwo, forkPoint: setFork(forkTwo, "uat") }, laterSeen);

      expect(stored()).toMatchObject({
        headSha: headTwo,
        forkPointSha: forkTwo,
        forkedFrom: "uat",
        firstSeenAt: firstSeen.toISOString(),
        lastSeenAt: laterSeen.toISOString(),
      });
    });

    it("fills in a source later when given the same fork point", () => {
      put({ forkPoint: setFork(forkOne) });
      put({ forkPoint: setFork(forkOne, "dev") }, laterSeen);
      expect(forkOf()).toEqual({ forkPointSha: forkOne, forkedFrom: "dev" });
    });

    it("fills in an unknown fork point, and a later set moves it", () => {
      put();
      put({ forkPoint: setFork(forkOne, "dev") }, laterSeen);
      expect(forkOf()).toEqual({ forkPointSha: forkOne, forkedFrom: "dev" });

      put({ forkPoint: setFork(forkTwo, "uat") }, returned);
      expect(forkOf()).toEqual({ forkPointSha: forkTwo, forkedFrom: "uat" });
    });

    it("with a null fork point clears both, so none is left beside a moved head", () => {
      put({ forkPoint: setFork(forkOne, "dev") });

      put({ headSha: headTwo, forkPoint: setFork(null) }, laterSeen);

      expect(stored()).toMatchObject({
        headSha: headTwo,
        forkPointSha: null,
        forkedFrom: null,
        firstSeenAt: firstSeen.toISOString(),
      });
    });

    it("brings a deleted branch back and keeps its first seen", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      markTrackedBranchesDeleted(store.database, repositoryId, [name], gone);

      put({ forkPoint: setFork(forkTwo) }, returned);

      expect(stored()).toMatchObject({
        forkPointSha: forkTwo,
        forkedFrom: null,
        firstSeenAt: firstSeen.toISOString(),
        deletedAt: null,
      });
    });

    it("applies a batch naming a branch twice in order", () => {
      upsertTrackedBranches(
        store.database,
        repositoryId,
        [
          sighting({ name: "twice", forkPoint: setFork(forkOne, "dev") }),
          sighting({ name: "twice", forkPoint: setFork(forkTwo, "uat") }),
          sighting({ name: "then-kept", forkPoint: setFork(forkOne, "dev") }),
          sighting({ name: "then-kept", headSha: headTwo }),
        ],
        laterSeen,
      );
      expect(forkOf("twice")).toEqual({ forkPointSha: forkTwo, forkedFrom: "uat" });
      expect(forkOf("then-kept")).toEqual({ forkPointSha: forkOne, forkedFrom: "dev" });
      expect(stored("then-kept")?.headSha).toBe(headTwo);
    });
  });

  describe("restart", () => {
    beforeEach(() => {
      put({ forkPoint: setFork(forkOne, "dev") });
      markTrackedBranchesDeleted(store.database, repositoryId, [name], gone);
    });

    it("replaces the fork point, starts first seen again and clears the deletion", () => {
      put({ headSha: headTwo, forkPoint: restartFork(forkTwo, "uat") }, returned);

      expect(stored()).toEqual({
        repositoryId,
        name,
        headSha: headTwo,
        forkPointSha: forkTwo,
        forkedFrom: "uat",
        firstSeenAt: returned.toISOString(),
        lastSeenAt: returned.toISOString(),
        deletedAt: null,
      });
    });

    it("with a null fork point leaves none, and still starts again", () => {
      put({ headSha: headTwo, forkPoint: restartFork(null) }, returned);

      expect(stored()).toMatchObject({
        forkPointSha: null,
        forkedFrom: null,
        firstSeenAt: returned.toISOString(),
        deletedAt: null,
      });
    });

    it("restarts a branch that was never deleted too", () => {
      put({ name: "live", forkPoint: setFork(forkOne, "dev") });

      put({ name: "live", forkPoint: restartFork(forkTwo) }, laterSeen);

      expect(stored("live")).toMatchObject({
        forkPointSha: forkTwo,
        forkedFrom: null,
        firstSeenAt: laterSeen.toISOString(),
      });
    });

    it("stores a new branch like a first sighting", () => {
      put({ name: "new", forkPoint: restartFork(forkTwo, "uat") }, laterSeen);
      expect(stored("new")).toMatchObject({
        forkPointSha: forkTwo,
        forkedFrom: "uat",
        firstSeenAt: laterSeen.toISOString(),
      });
    });
  });

  describe("the head and the fork point are one write", () => {
    // A database-level failure on the new fork point, so only the write itself can keep them together.
    const refuseForkTwo = (): void => {
      store.database.exec(`CREATE TEMP TRIGGER refuse_fork_two BEFORE UPDATE ON tracked_branches
        WHEN NEW.fork_point_sha = '${forkTwo}' BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    };

    it("moves neither when the fork point cannot be written", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      refuseForkTwo();

      expect(() =>
        put({ headSha: headTwo, forkPoint: setFork(forkTwo, "uat") }, laterSeen),
      ).toThrow(/refused/u);

      expect(stored()).toMatchObject({
        headSha: headOne,
        forkPointSha: forkOne,
        forkedFrom: "dev",
        lastSeenAt: firstSeen.toISOString(),
      });
    });

    it("writes nothing of a batch when one fork point cannot be written", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      refuseForkTwo();

      expect(() =>
        upsertTrackedBranches(
          store.database,
          repositoryId,
          [
            sighting({ name: "other", forkPoint: setFork(forkOne) }),
            sighting({ headSha: headTwo, forkPoint: restartFork(forkTwo) }),
          ],
          laterSeen,
        ),
      ).toThrow(/refused/u);

      expect(names()).toEqual([name]);
      expect(stored()?.headSha).toBe(headOne);
    });
  });

  describe("deleted and returned", () => {
    it("marks a branch gone and leaves it readable", () => {
      put({ forkPoint: setFork(forkOne, "dev") });

      expect(markTrackedBranchesDeleted(store.database, repositoryId, [name], gone)).toBe(1);

      expect(stored()).toMatchObject({
        deletedAt: gone.toISOString(),
        headSha: headOne,
        forkPointSha: forkOne,
        lastSeenAt: firstSeen.toISOString(),
      });
    });

    it("keeps the first time it was found gone", () => {
      put();
      markTrackedBranchesDeleted(store.database, repositoryId, [name], gone);

      expect(markTrackedBranchesDeleted(store.database, repositoryId, [name], returned)).toBe(0);

      expect(stored()?.deletedAt).toBe(gone.toISOString());
    });

    it("marks a branch only while its stored head is the one the caller read", () => {
      put();

      expect(
        markTrackedBranchesDeleted(
          store.database,
          repositoryId,
          [{ name, expectedHeadSha: headTwo }],
          gone,
        ),
      ).toBe(0);
      expect(stored()?.deletedAt).toBeNull();

      expect(
        markTrackedBranchesDeleted(
          store.database,
          repositoryId,
          [{ name, expectedHeadSha: headOne }],
          gone,
        ),
      ).toBe(1);
      expect(stored()?.deletedAt).toBe(gone.toISOString());
    });

    it("matches an expected null head only against an unreadable stored one", () => {
      put();
      const deletedAt = () =>
        store.database.prepare("SELECT deleted_at FROM tracked_branches WHERE name = ?").get(name)
          ?.deleted_at;

      markTrackedBranchesDeleted(
        store.database,
        repositoryId,
        [{ name, expectedHeadSha: null }],
        gone,
      );
      expect(deletedAt()).toBeNull();

      writeUnchecked("head_sha = 'x'");
      expect(
        markTrackedBranchesDeleted(
          store.database,
          repositoryId,
          [{ name, expectedHeadSha: null }],
          gone,
        ),
      ).toBe(1);
      expect(deletedAt()).toBe(gone.toISOString());
    });

    it("ignores names it does not have, and leaves other branches and repos", () => {
      put();
      put({ name: "other" });
      upsertTrackedBranches(store.database, otherRepositoryId, [sighting()], firstSeen);

      expect(markTrackedBranchesDeleted(store.database, repositoryId, [name, "nope"], gone)).toBe(
        1,
      );

      expect(stored("other")?.deletedAt).toBeNull();
      expect(getTrackedBranch(store.database, otherRepositoryId, name)?.deletedAt).toBeNull();
    });

    it("a returning branch clears the mark, moves on and keeps its first seen", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      markTrackedBranchesDeleted(store.database, repositoryId, [name], gone);

      put({ headSha: headTwo }, returned);

      expect(stored()).toEqual({
        repositoryId,
        name,
        headSha: headTwo,
        forkPointSha: forkOne,
        forkedFrom: "dev",
        firstSeenAt: firstSeen.toISOString(),
        lastSeenAt: returned.toISOString(),
        deletedAt: null,
      });
      expect(names()).toEqual([name]);
    });
  });

  describe("listing", () => {
    beforeEach(() => {
      upsertTrackedBranches(
        store.database,
        repositoryId,
        [sighting({ name: "c" }), sighting({ name: "a" }), sighting({ name: "b" })],
        firstSeen,
      );
      markTrackedBranchesDeleted(store.database, repositoryId, ["b"], gone);
    });

    it("lists active branches by name by default", () => {
      expect(names()).toEqual(["a", "c"]);
    });

    it("adds deleted branches on request", () => {
      expect(names({ includeDeleted: true })).toEqual(["a", "b", "c"]);
    });

    it("still gets one deleted branch by name", () => {
      expect(stored("b")?.deletedAt).toBe(gone.toISOString());
    });

    it("keeps repos apart", () => {
      upsertTrackedBranches(
        store.database,
        otherRepositoryId,
        [sighting({ name: "a", headSha: headTwo })],
        firstSeen,
      );

      expect(stored("a")?.headSha).toBe(headOne);
      expect(getTrackedBranch(store.database, otherRepositoryId, "a")?.headSha).toBe(headTwo);
      expect(
        listTrackedBranches(store.database, otherRepositoryId).map((branch) => branch.name),
      ).toEqual(["a"]);
    });
  });

  describe("deleting", () => {
    it("deletes all of a repo, deleted ones too, and counts them", () => {
      put({ name: "a" });
      put({ name: "b" });
      markTrackedBranchesDeleted(store.database, repositoryId, ["b"], gone);
      upsertTrackedBranches(store.database, otherRepositoryId, [sighting()], firstSeen);

      expect(deleteTrackedBranches(store.database, repositoryId)).toBe(2);

      expect(names({ includeDeleted: true })).toEqual([]);
      expect(listTrackedBranches(store.database, otherRepositoryId)).toHaveLength(1);
    });

    it("cascades from the repo", () => {
      put();
      deleteRepository(store.database, repositoryId);
      expect(rowCount()).toBe(0);
    });
  });

  describe("refused writes", () => {
    it.each([
      ["an empty name", { name: "" }, /name/u],
      ["an empty head", { headSha: "" }, /head_sha/u],
      ["a short head", { headSha: "abc123" }, /head_sha/u],
      ["an upper-case head", { headSha: "A".repeat(40) }, /head_sha/u],
      ["a head of the wrong length", { headSha: "a".repeat(41) }, /head_sha/u],
      ["a head that names a ref", { headSha: "refs/heads/dev" }, /head_sha/u],
      ["an empty fork point", { forkPoint: setFork("") }, /fork_point\.sha/u],
      ["a short fork point", { forkPoint: setFork("abc123") }, /fork_point\.sha/u],
      ["a short restarted fork point", { forkPoint: restartFork("abc123") }, /fork_point\.sha/u],
      ["an empty source", { forkPoint: setFork(forkOne, "") }, /fork_point\.forked_from/u],
      ["a source without a fork point", { forkPoint: setFork(null, "dev") }, /forked_from/u],
      [
        "a restart with a source and no fork point",
        { forkPoint: restartFork(null, "dev") },
        /forked_from/u,
      ],
      [
        "an unknown decision",
        { forkPoint: { action: "move" } as unknown as ForkPointDecision },
        /fork_point/u,
      ],
    ])("refuses %s", (_label, changes, field) => {
      expect(() => put(changes)).toThrow(field);
      expect(rowCount()).toBe(0);
    });

    it("leaves the stored row alone", () => {
      put({ forkPoint: setFork(forkOne) });
      const before = stored();

      expect(() => put({ headSha: "nope", forkPoint: setFork(forkTwo) }, laterSeen)).toThrow(
        /head_sha/u,
      );

      expect(stored()).toEqual(before);
    });

    it("writes nothing when one of a batch is bad", () => {
      expect(() =>
        upsertTrackedBranches(
          store.database,
          repositoryId,
          [sighting({ name: "good" }), sighting({ name: "bad", headSha: "nope" })],
          firstSeen,
        ),
      ).toThrow(/head_sha/u);
      expect(rowCount()).toBe(0);
    });

    it("names the field, not its value", () => {
      expect(() => put({ headSha: "leaky-value" })).toThrow(
        expect.objectContaining({
          message: expect.not.stringContaining("leaky-value") as string,
        }),
      );
    });

    it("throws on bad input even for an unknown repo", () => {
      expect(() =>
        upsertTrackedBranches(
          store.database,
          "no-such-repo",
          [sighting({ headSha: "x" })],
          firstSeen,
        ),
      ).toThrow(/head_sha/u);
    });
  });

  describe("reading damaged rows", () => {
    it("reads a damaged fork point as unknown, source included, and a set replaces it", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      writeUnchecked("fork_point_sha = ?", "not-a-sha");

      expect(forkOf()).toEqual({ forkPointSha: null, forkedFrom: null });

      put({ forkPoint: setFork(forkTwo, "uat") }, laterSeen);
      expect(forkOf()).toEqual({ forkPointSha: forkTwo, forkedFrom: "uat" });
    });

    it.each([
      ["too short", "abc"],
      ["the wrong case", "A".repeat(40)],
      ["the right length with bad characters", "g".repeat(40)],
      ["empty", ""],
    ])("reads a fork point that is %s as unknown, and a keep leaves it so", (_label, value) => {
      put({ forkPoint: setFork(forkOne, "dev") });
      writeUnchecked("fork_point_sha = ?", value);

      put({ headSha: headTwo }, laterSeen);

      expect(stored()).toMatchObject({ headSha: headTwo, forkPointSha: null, forkedFrom: null });
    });

    it("reads a damaged source as unknown and keeps the fork point", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      writeUnchecked("forked_from = ?", "");
      expect(forkOf()).toEqual({ forkPointSha: forkOne, forkedFrom: null });
    });

    it.each([
      ["an empty source", "forked_from = ?", ""],
      ["an empty fork point next to a source", "fork_point_sha = ?", ""],
    ])("a keep on %s does not block the rest of the batch", (_label, column, value) => {
      put({ name: "damaged", forkPoint: setFork(forkOne, "dev") });
      writeUnchecked(column, value);
      put({ name: "healthy", forkPoint: setFork(forkTwo, "uat") });

      expect(
        upsertTrackedBranches(
          store.database,
          repositoryId,
          [
            sighting({ name: "damaged", headSha: headTwo }),
            sighting({ name: "healthy", headSha: headTwo }),
          ],
          laterSeen,
        ),
      ).toBe(2);

      expect(stored("damaged")?.headSha).toBe(headTwo);
      expect(stored("healthy")).toMatchObject({
        headSha: headTwo,
        forkPointSha: forkTwo,
        forkedFrom: "uat",
      });
    });

    it("reads a damaged first seen as the last seen", () => {
      put();
      writeUnchecked("first_seen_at = ?", "not a date");
      expect(stored()?.firstSeenAt).toBe(firstSeen.toISOString());
    });

    it.each([
      ["head", "head_sha = ?", "not-a-sha"],
      ["last seen", "last_seen_at = ?", "not a date"],
      ["deletion time", "deleted_at = ?", "not a date"],
    ])(
      "hides a row with a damaged %s until the next sighting repairs it",
      (_label, column, value) => {
        put({ forkPoint: setFork(forkOne, "dev") });
        writeUnchecked(column, value);

        expect(stored()).toBeUndefined();
        expect(names({ includeDeleted: true })).toEqual([]);

        put({ headSha: headTwo }, laterSeen);
        expect(stored()).toMatchObject({
          headSha: headTwo,
          forkPointSha: forkOne,
          forkedFrom: "dev",
          lastSeenAt: laterSeen.toISOString(),
          deletedAt: null,
        });
      },
    );

    it("leaves a damaged row out of a list without losing the others", () => {
      put({ name: "a" });
      put({ name: "b" });
      store.database.exec("PRAGMA ignore_check_constraints = ON");
      store.database.prepare("UPDATE tracked_branches SET head_sha = 'x' WHERE name = 'a'").run();
      store.database.exec("PRAGMA ignore_check_constraints = OFF");

      expect(names()).toEqual(["b"]);
    });

    it("still deletes a damaged row", () => {
      put({ forkPoint: setFork(forkOne) });
      writeUnchecked("head_sha = ?", "not-a-sha");

      expect(deleteTrackedBranches(store.database, repositoryId)).toBe(1);
    });
  });

  describe("the fork-point decision read", () => {
    const state = (branch = name) => getForkPointState(store.database, repositoryId, branch);

    it("is undefined for a branch it does not have", () => {
      expect(state()).toBeUndefined();
    });

    it("reads the head, fork point, source and deletion", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      expect(state()).toEqual({
        headSha: headOne,
        forkPointSha: forkOne,
        forkedFrom: "dev",
        deleted: false,
      });

      markTrackedBranchesDeleted(store.database, repositoryId, [name], gone);
      expect(state()?.deleted).toBe(true);
    });

    it.each([
      ["last seen", "last_seen_at = ?", "not a date"],
      ["first seen", "first_seen_at = ?", "not a date"],
    ])("still reads a row with a damaged %s, so it is not re-derived", (_label, column, value) => {
      put({ forkPoint: setFork(forkOne, "dev") });
      writeUnchecked(column, value);

      expect(state()).toEqual({
        headSha: headOne,
        forkPointSha: forkOne,
        forkedFrom: "dev",
        deleted: false,
      });
    });

    it("reads a damaged deletion time as deleted, like the active list", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      writeUnchecked("deleted_at = ?", "not a date");

      expect(state()?.deleted).toBe(true);
      expect(names()).toEqual([]);
    });

    it("reads each damaged field as null on its own", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      writeUnchecked("head_sha = ?", "not-a-sha");
      expect(state()).toEqual({
        headSha: null,
        forkPointSha: forkOne,
        forkedFrom: "dev",
        deleted: false,
      });

      writeUnchecked("fork_point_sha = ?", "");
      expect(state()).toMatchObject({ forkPointSha: null, forkedFrom: null });
    });

    it("lists every row of the repo, deleted and damaged ones too", () => {
      put({ name: "a", forkPoint: setFork(forkOne, "dev") });
      put({ name: "b" });
      markTrackedBranchesDeleted(store.database, repositoryId, ["b"], gone);
      upsertTrackedBranches(
        store.database,
        otherRepositoryId,
        [sighting({ name: "c" })],
        firstSeen,
      );
      store.database.exec("PRAGMA ignore_check_constraints = ON");
      store.database
        .prepare("UPDATE tracked_branches SET last_seen_at = 'x' WHERE name = 'a'")
        .run();
      store.database.exec("PRAGMA ignore_check_constraints = OFF");

      const states = listForkPointStates(store.database, repositoryId);

      expect([...states.keys()].toSorted()).toEqual(["a", "b"]);
      expect(states.get("a")).toMatchObject({ headSha: headOne, forkPointSha: forkOne });
      expect(states.get("b")?.deleted).toBe(true);
    });
  });

  describe("a sighting with an expected head", () => {
    const write = (sightings: TrackedBranchSighting[], at = laterSeen) =>
      writeTrackedBranchSightings(store.database, repositoryId, sightings, at);

    it("writes when the stored head is still the one expected", () => {
      put({ forkPoint: setFork(forkOne, "dev") });

      expect(
        write([
          sighting({ headSha: headTwo, forkPoint: setFork(forkTwo), expectedHeadSha: headOne }),
        ]),
      ).toEqual({ written: 1, skippedStale: 0 });
      expect(stored()).toMatchObject({ headSha: headTwo, forkPointSha: forkTwo });
    });

    it("skips and counts a write whose row moved on, leaving the fresher decision", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      // Another process saw a newer head in between.
      put({ headSha: headTwo, forkPoint: setFork(forkTwo, "uat") }, laterSeen);

      expect(
        write(
          [sighting({ headSha: sha256Head, forkPoint: setFork(null), expectedHeadSha: headOne })],
          returned,
        ),
      ).toEqual({ written: 0, skippedStale: 1 });
      expect(stored()).toMatchObject({
        headSha: headTwo,
        forkPointSha: forkTwo,
        forkedFrom: "uat",
        lastSeenAt: laterSeen.toISOString(),
      });
    });

    it("with null expects no row: writes a new one, skips when one appeared", () => {
      expect(write([sighting({ forkPoint: setFork(forkOne), expectedHeadSha: null })])).toEqual({
        written: 1,
        skippedStale: 0,
      });

      expect(
        write([sighting({ headSha: headTwo, forkPoint: setFork(forkTwo), expectedHeadSha: null })]),
      ).toEqual({ written: 0, skippedStale: 1 });
      expect(stored()).toMatchObject({ headSha: headOne, forkPointSha: forkOne });
    });

    it("skips a head expected on a row that is gone, rather than writing a stale decision", () => {
      expect(write([sighting({ forkPoint: setFork(forkOne), expectedHeadSha: headOne })])).toEqual({
        written: 0,
        skippedStale: 1,
      });
      expect(rowCount()).toBe(0);
    });

    it("with null matches a row whose head is unreadable, so the row can heal", () => {
      put({ forkPoint: setFork(forkOne, "dev") });
      writeUnchecked("head_sha = ?", "not-a-sha");

      expect(
        write([sighting({ headSha: headTwo, forkPoint: setFork(forkTwo), expectedHeadSha: null })]),
      ).toEqual({ written: 1, skippedStale: 0 });
      expect(stored()).toMatchObject({ headSha: headTwo, forkPointSha: forkTwo });
    });

    it("skips only the stale one of a batch", () => {
      put({ name: "a" });
      put({ name: "b" });

      expect(
        write([
          sighting({ name: "a", headSha: headTwo, expectedHeadSha: headOne }),
          sighting({ name: "b", headSha: headTwo, expectedHeadSha: forkOne }),
        ]),
      ).toEqual({ written: 1, skippedStale: 1 });
      expect(stored("a")?.headSha).toBe(headTwo);
      expect(stored("b")?.headSha).toBe(headOne);
    });

    it("counts nothing as stale for an unknown repo", () => {
      expect(
        writeTrackedBranchSightings(
          store.database,
          "no-such-repo",
          [sighting({ expectedHeadSha: headOne })],
          laterSeen,
        ),
      ).toEqual({ written: 0, skippedStale: 0 });
    });

    it("refuses an expected head that is not a SHA", () => {
      expect(() => write([sighting({ expectedHeadSha: "nope" })])).toThrow(/expected_head_sha/u);
    });
  });

  describe("wiping the change identity data", () => {
    const fill = (id: string): void => {
      upsertTrackedBranches(
        store.database,
        id,
        [sighting({ forkPoint: setFork(forkOne, "dev") })],
        firstSeen,
      );
      setCommitPatchIds(
        store.database,
        id,
        scheme,
        new Map([[headOne, { kind: "patch" as const, patchId: forkTwo }]]),
        firstSeen,
      );
    };

    const trackedCount = (id: string): number =>
      listTrackedBranches(store.database, id, { includeDeleted: true }).length;

    const patchIdCount = (id: string): number =>
      getCommitPatchIds(store.database, id, scheme, [headOne]).size;

    beforeEach(() => {
      fill(repositoryId);
      fill(otherRepositoryId);
    });

    it("empties both tables for that repo only", () => {
      wipeRepositoryChangeIdentity(store.database, repositoryId);

      expect([trackedCount(repositoryId), patchIdCount(repositoryId)]).toEqual([0, 0]);
      expect([trackedCount(otherRepositoryId), patchIdCount(otherRepositoryId)]).toEqual([1, 1]);
    });

    it("rolls back with an outer failure", () => {
      expect(() => {
        inTransaction(store.database, () => {
          wipeRepositoryChangeIdentity(store.database, repositoryId);
          throw new Error("boom");
        });
      }).toThrow("boom");

      expect([trackedCount(repositoryId), patchIdCount(repositoryId)]).toEqual([1, 1]);
    });

    it("a rename wipes both, and a new fork point can then be recorded", () => {
      updateRepository(store.database, repositoryId, { name: "renamed" });

      expect([trackedCount(repositoryId), patchIdCount(repositoryId)]).toEqual([0, 0]);
      expect([trackedCount(otherRepositoryId), patchIdCount(otherRepositoryId)]).toEqual([1, 1]);

      put({ forkPoint: setFork(forkTwo, "uat") }, laterSeen);
      expect(forkOf()).toEqual({ forkPointSha: forkTwo, forkedFrom: "uat" });
    });

    it("a change of owner wipes both", () => {
      updateRepository(store.database, repositoryId, { owner: "other-owner" });
      expect([trackedCount(repositoryId), patchIdCount(repositoryId)]).toEqual([0, 0]);
    });

    it("a failed rename wipes nothing", () => {
      expect(() => updateRepository(store.database, repositoryId, { name: "portal" })).toThrow(
        /UNIQUE constraint failed/u,
      );

      expect([trackedCount(repositoryId), patchIdCount(repositoryId)]).toEqual([1, 1]);
    });

    it.each([
      ["a case-only rename", { name: "BACKEND" }],
      ["a label change", { label: "new label" }],
      ["a remote URL change", { remoteUrl: "git@github-work:acme/backend.git" }],
      ["an order change", { order: 3 }],
    ])("%s wipes nothing", (_label, update) => {
      updateRepository(store.database, repositoryId, update);
      expect([trackedCount(repositoryId), patchIdCount(repositoryId)]).toEqual([1, 1]);
    });

    // That wipe also runs on a changed sync window and on a repo's first sync, where the same repo's
    // fork points are still right and couldn't all be worked out again.
    it("the PR data wipe keeps both", () => {
      wipeRepositoryPullRequestData(store.database, repositoryId);
      expect([trackedCount(repositoryId), patchIdCount(repositoryId)]).toEqual([1, 1]);
    });

    it("deleting the repo removes both", () => {
      deleteRepository(store.database, repositoryId);
      expect(rowCount()).toBe(1);
      expect(
        Number(
          store.database.prepare("SELECT count(*) AS total FROM commit_patch_ids").get()?.total,
        ),
      ).toBe(1);
    });
  });
});
