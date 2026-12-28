import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";
import type { PatchIdResult } from "../mirror/commit-reads.js";

import { insertAccountProfile } from "./account-profiles.js";
import {
  deleteCommitPatchIds,
  deleteCommitPatchIdsOfOtherSchemes,
  getCommitPatchIds,
  listShasByPatchId,
  PATCH_ID_WRITE_CHUNK_SIZE,
  patchIdScheme,
  setCommitPatchIds,
} from "./commit-patch-ids.js";
import { deleteRepository, insertRepository } from "./repositories.js";
import { inTransaction } from "./transaction.js";

const shaOne = "1".repeat(40);
const shaTwo = "2".repeat(40);
const shaThree = "3".repeat(40);
const patchA = "a".repeat(40);
const patchB = "b".repeat(40);

const scheme = patchIdScheme("2.56.0");
const otherScheme = patchIdScheme("2.57.0");
const computedAt = new Date("2026-11-03T10:00:00.000Z");
const laterAt = new Date("2026-11-04T10:00:00.000Z");

// node:sqlite's SQLITE_MAX_VARIABLE_NUMBER here; a batch past it must still work.
const VARIABLE_LIMIT = 32_766;

const shaOf = (i: number): string => i.toString(16).padStart(40, "0");

describe("commit patch ids store", () => {
  let store: TestDatabase;
  let repositoryId: string;
  let otherRepositoryId: string;

  beforeEach(async () => {
    store = await createTestDatabase();
    const profile = insertAccountProfile(store.database, workProfile);
    const addRepository = (name: string): string =>
      insertRepository(store.database, {
        owner: "acme",
        name,
        label: name,
        accountProfileId: profile.id,
      }).id;
    repositoryId = addRepository("backend");
    otherRepositoryId = addRepository("portal");
  });

  afterEach(async () => {
    await store.close();
  });

  const set = (
    entries: Array<[string, PatchIdResult]>,
    { id = repositoryId, key = scheme, at = computedAt } = {},
  ): number => setCommitPatchIds(store.database, id, key, new Map(entries), at);

  const get = (shas: string[], { id = repositoryId, key = scheme } = {}) =>
    getCommitPatchIds(store.database, id, key, shas);

  const patch = (patchId: string): PatchIdResult => ({ kind: "patch", patchId });

  const rowCount = (): number =>
    Number(store.database.prepare("SELECT count(*) AS total FROM commit_patch_ids").get()?.total);

  // Writes raw values the schema's CHECK constraints would reject, as a hand-edited database might hold.
  const writeUnchecked = (assignments: string, ...values: Array<string | null>): void => {
    store.database.exec("PRAGMA ignore_check_constraints = ON");
    try {
      store.database
        .prepare(`UPDATE commit_patch_ids SET ${assignments} WHERE repository_id = ?`)
        .run(...values, repositoryId);
    } finally {
      store.database.exec("PRAGMA ignore_check_constraints = OFF");
    }
  };

  describe("round trips", () => {
    it("leaves out what it does not have", () => {
      expect(get([shaOne])).toEqual(new Map());
    });

    it("returns nothing for no SHAs", () => {
      set([[shaOne, patch(patchA)]]);
      expect(get([])).toEqual(new Map());
    });

    it("keeps a patch, an empty commit and a merge apart", () => {
      expect(
        set([
          [shaOne, patch(patchA)],
          [shaTwo, { kind: "empty" }],
          [shaThree, { kind: "merge" }],
        ]),
      ).toBe(3);

      expect(get([shaOne, shaTwo, shaThree])).toEqual(
        new Map<string, PatchIdResult>([
          [shaOne, patch(patchA)],
          [shaTwo, { kind: "empty" }],
          [shaThree, { kind: "merge" }],
        ]),
      );
    });

    it("stores a null id for an empty commit and a merge", () => {
      set([
        [shaTwo, { kind: "empty" }],
        [shaThree, { kind: "merge" }],
      ]);
      expect(
        store.database.prepare("SELECT patch_id, computed_at FROM commit_patch_ids").all(),
      ).toEqual([
        { patch_id: null, computed_at: computedAt.toISOString() },
        { patch_id: null, computed_at: computedAt.toISOString() },
      ]);
    });

    it("accepts a SHA-256 SHA and id", () => {
      const long = "c".repeat(64);
      set([[long, patch(long)]]);
      expect(get([long])).toEqual(new Map([[long, patch(long)]]));
    });

    it("answers a repeated SHA once", () => {
      set([[shaOne, patch(patchA)]]);
      expect(get([shaOne, shaOne])).toEqual(new Map([[shaOne, patch(patchA)]]));
    });

    it("replaces an entry and its time on a second write", () => {
      set([[shaOne, patch(patchA)]]);

      set([[shaOne, { kind: "empty" }]], { at: laterAt });

      expect(get([shaOne])).toEqual(new Map([[shaOne, { kind: "empty" }]]));
      expect(store.database.prepare("SELECT computed_at FROM commit_patch_ids").get()).toEqual({
        computed_at: laterAt.toISOString(),
      });
      expect(rowCount()).toBe(1);
    });

    it("does nothing for an unknown repo", () => {
      expect(set([[shaOne, patch(patchA)]], { id: "no-such-repo" })).toBe(0);
      expect(rowCount()).toBe(0);
      expect(get([shaOne], { id: "no-such-repo" })).toEqual(new Map());
      expect(deleteCommitPatchIds(store.database, "no-such-repo")).toBe(0);
    });
  });

  describe("a missing answer", () => {
    it("is not stored", () => {
      expect(set([[shaOne, { kind: "missing" }]])).toBe(0);
      expect(rowCount()).toBe(0);
    });

    it("leaves what is known alone, and the rest of the batch goes in", () => {
      set([[shaOne, patch(patchA)]]);

      expect(
        set(
          [
            [shaOne, { kind: "missing" }],
            [shaTwo, patch(patchB)],
          ],
          { at: laterAt },
        ),
      ).toBe(1);

      expect(get([shaOne, shaTwo])).toEqual(
        new Map([
          [shaOne, patch(patchA)],
          [shaTwo, patch(patchB)],
        ]),
      );
    });
  });

  describe("listShasByPatchId", () => {
    beforeEach(() => {
      set([
        [shaTwo, patch(patchA)],
        [shaOne, patch(patchA)],
        [shaThree, patch(patchB)],
      ]);
    });

    it("lists every commit with that id, by SHA", () => {
      expect(listShasByPatchId(store.database, repositoryId, scheme, patchA)).toEqual([
        shaOne,
        shaTwo,
      ]);
    });

    it("finds nothing for an unknown id", () => {
      expect(listShasByPatchId(store.database, repositoryId, scheme, "f".repeat(40))).toEqual([]);
    });

    it("stays inside the repo", () => {
      set([[shaThree, patch(patchA)]], { id: otherRepositoryId });

      expect(listShasByPatchId(store.database, repositoryId, scheme, patchA)).toEqual([
        shaOne,
        shaTwo,
      ]);
      expect(listShasByPatchId(store.database, otherRepositoryId, scheme, patchA)).toEqual([
        shaThree,
      ]);
    });
  });

  describe("schemes", () => {
    it("makes a key from the patch-id scheme and git version", () => {
      expect(patchIdScheme("2.56.0")).toBe("verbatim@git-2.56.0");
      expect(patchIdScheme("2.56.0")).not.toBe(patchIdScheme("2.56.1"));
    });

    it("never returns a row of another scheme", () => {
      set([[shaOne, patch(patchA)]], { key: otherScheme });

      expect(get([shaOne])).toEqual(new Map());
      expect(listShasByPatchId(store.database, repositoryId, scheme, patchA)).toEqual([]);
    });

    it("keeps one entry per scheme for a commit", () => {
      set([[shaOne, patch(patchA)]]);
      set([[shaOne, patch(patchB)]], { key: otherScheme });

      expect(get([shaOne])).toEqual(new Map([[shaOne, patch(patchA)]]));
      expect(get([shaOne], { key: otherScheme })).toEqual(new Map([[shaOne, patch(patchB)]]));
      expect(listShasByPatchId(store.database, repositoryId, otherScheme, patchA)).toEqual([]);
    });

    it("prunes the other schemes of that repo only", () => {
      set([[shaOne, patch(patchA)]]);
      set([[shaOne, patch(patchB)]], { key: otherScheme });
      set([[shaTwo, patch(patchB)]], { key: "verbatim@git-2.40.0" });
      set([[shaOne, patch(patchB)]], { id: otherRepositoryId, key: otherScheme });

      expect(deleteCommitPatchIdsOfOtherSchemes(store.database, repositoryId, scheme)).toBe(2);

      expect(get([shaOne])).toEqual(new Map([[shaOne, patch(patchA)]]));
      expect(get([shaOne], { key: otherScheme })).toEqual(new Map());
      expect(get([shaOne], { id: otherRepositoryId, key: otherScheme }).size).toBe(1);
    });

    it("prunes nothing when only the kept scheme exists", () => {
      set([[shaOne, patch(patchA)]]);
      expect(deleteCommitPatchIdsOfOtherSchemes(store.database, repositoryId, scheme)).toBe(0);
    });
  });

  describe("isolation and removal", () => {
    it("keeps repos apart", () => {
      set([[shaOne, patch(patchA)]]);
      set([[shaOne, patch(patchB)]], { id: otherRepositoryId });

      expect(get([shaOne])).toEqual(new Map([[shaOne, patch(patchA)]]));
      expect(get([shaOne], { id: otherRepositoryId })).toEqual(new Map([[shaOne, patch(patchB)]]));
    });

    it("deletes all of a repo, every scheme, and counts them", () => {
      set([[shaOne, patch(patchA)]]);
      set([[shaOne, patch(patchA)]], { key: otherScheme });
      set([[shaOne, patch(patchA)]], { id: otherRepositoryId });

      expect(deleteCommitPatchIds(store.database, repositoryId)).toBe(2);

      expect(rowCount()).toBe(1);
    });

    it("cascades from the repo", () => {
      set([[shaOne, patch(patchA)]]);
      deleteRepository(store.database, repositoryId);
      expect(rowCount()).toBe(0);
    });
  });

  describe("big batches", () => {
    const total = VARIABLE_LIMIT + 8_000;
    const shas = Array.from({ length: total }, (_unused, i) => shaOf(i));

    // Newer Node builds SQLite with a higher limit, and lets a connection lower it.
    beforeEach(() => {
      const { limits } = store.database as { limits?: { variableNumber: number } };
      if (limits) limits.variableNumber = VARIABLE_LIMIT;
    });

    it("the premise: one statement cannot take this many variables", () => {
      const marks = shas.map(() => "?").join(", ");
      expect(() =>
        store.database.prepare(`SELECT sha FROM commit_patch_ids WHERE sha IN (${marks})`),
      ).toThrow(/too many SQL variables/u);
    });

    it("writes and reads past the variable limit", () => {
      const entries = shas.map((sha): [string, PatchIdResult] => [sha, patch(patchA)]);

      expect(set(entries)).toBe(total);

      const found = get(shas);
      expect(found.size).toBe(total);
      expect(found.get(shaOf(0))).toEqual(patch(patchA));
      expect(found.get(shaOf(total - 1))).toEqual(patch(patchA));
      expect(listShasByPatchId(store.database, repositoryId, scheme, patchA)).toHaveLength(total);
    });
  });

  describe("chunked writes", () => {
    const total = PATCH_ID_WRITE_CHUNK_SIZE * 2 + 1;
    const entries = Array.from({ length: total }, (_unused, i): [string, PatchIdResult] => [
      shaOf(i),
      patch(patchA),
    ]);

    // A database-level failure on the last entry, which falls in the third chunk.
    const refuseLast = (): void => {
      store.database.exec(`CREATE TEMP TRIGGER refuse_last BEFORE INSERT ON commit_patch_ids
        WHEN NEW.sha = '${shaOf(total - 1)}' BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    };

    it("commits each chunk on its own, so a later failure keeps the chunks before it", () => {
      refuseLast();

      expect(() => set(entries)).toThrow(/refused/u);

      expect(rowCount()).toBe(PATCH_ID_WRITE_CHUNK_SIZE * 2);
    });

    it("inside a caller's transaction writes all or nothing with it", () => {
      refuseLast();

      inTransaction(store.database, () => {
        expect(() => set(entries)).toThrow(/refused/u);
        expect(rowCount()).toBe(0);
      });

      expect(rowCount()).toBe(0);
    });

    it("counts every chunk", () => {
      expect(set(entries)).toBe(total);
      expect(rowCount()).toBe(total);
    });

    // Fields are checked before the first chunk commits, so earlier chunks don't go in either.
    const invalidLast = entries.map(([sha, result], i): [string, PatchIdResult] => [
      sha,
      i === total - 1 ? patch("nope") : result,
    ]);

    it("writes nothing when an invalid id sits in the last chunk", () => {
      expect(() => set(invalidLast)).toThrow(/patch_id/u);
      expect(rowCount()).toBe(0);
    });

    it("writes nothing when an invalid id sits in the last chunk, inside a caller's transaction", () => {
      inTransaction(store.database, () => {
        expect(() => set(invalidLast)).toThrow(/patch_id/u);
        expect(rowCount()).toBe(0);
      });
      expect(rowCount()).toBe(0);
    });
  });

  describe("refused writes", () => {
    it.each([
      ["a short SHA", "abc123", patch(patchA), /sha/u],
      ["an upper-case SHA", "A".repeat(40), patch(patchA), /sha/u],
      ["an empty SHA", "", patch(patchA), /sha/u],
      ["a short id", shaOne, patch("abc123"), /patch_id/u],
      ["an empty id", shaOne, patch(""), /patch_id/u],
    ])("refuses %s", (_label, sha, result, field) => {
      expect(() => set([[sha, result]])).toThrow(field);
      expect(rowCount()).toBe(0);
    });

    it("refuses an empty scheme", () => {
      expect(() => set([[shaOne, patch(patchA)]], { key: "" })).toThrow(/scheme/u);
      expect(rowCount()).toBe(0);
    });

    it("refuses a scheme with no git version", () => {
      expect(() => patchIdScheme("")).toThrow(/git version/u);
    });

    it("writes nothing when one of a batch is bad", () => {
      expect(() =>
        set([
          [shaOne, patch(patchA)],
          [shaTwo, patch("nope")],
        ]),
      ).toThrow(/patch_id/u);
      expect(rowCount()).toBe(0);
    });

    it("leaves the stored entry alone", () => {
      set([[shaOne, patch(patchA)]]);
      expect(() => set([[shaOne, patch("nope")]], { at: laterAt })).toThrow(/patch_id/u);
      expect(get([shaOne])).toEqual(new Map([[shaOne, patch(patchA)]]));
    });

    it("names the field, not its value", () => {
      expect(() => set([["leaky-value", patch(patchA)]])).toThrow(
        expect.objectContaining({
          message: expect.not.stringContaining("leaky-value") as string,
        }),
      );
    });

    it("rolls a whole set back with an outer failure", () => {
      expect(() => {
        inTransaction(store.database, () => {
          set([[shaOne, patch(patchA)]]);
          throw new Error("boom");
        });
      }).toThrow("boom");
      expect(rowCount()).toBe(0);
    });
  });

  describe("reading damaged rows", () => {
    it.each([
      ["a patch whose id is gone", "patch_id = ?", null],
      ["an unreadable id", "patch_id = ?", "not-an-id"],
      ["an unknown kind", "kind = ?", "missing"],
    ])("reads %s as not cached, and a new write repairs it", (_label, assignment, value) => {
      set([[shaOne, patch(patchA)]]);
      writeUnchecked(assignment, value);

      expect(get([shaOne])).toEqual(new Map());

      set([[shaOne, patch(patchB)]]);
      expect(get([shaOne])).toEqual(new Map([[shaOne, patch(patchB)]]));
    });

    it("leaves a commit whose kind changed by hand out of the patch-id list", () => {
      set([[shaOne, patch(patchA)]]);
      writeUnchecked("kind = ?", "empty");

      expect(listShasByPatchId(store.database, repositoryId, scheme, patchA)).toEqual([]);
    });

    it("leaves an unreadable SHA out of the patch-id list", () => {
      set([[shaOne, patch(patchA)]]);
      writeUnchecked("sha = ?", "not-a-sha");

      expect(listShasByPatchId(store.database, repositoryId, scheme, patchA)).toEqual([]);
    });
  });
});
