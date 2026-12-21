import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PullRequest } from "@jarvis/core/tracker";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import { insertAccountProfile } from "./account-profiles.js";
import {
  clearPullRequestMissing,
  deletePullRequest,
  deletePullRequests,
  getPullRequest,
  getPullRequestMissingSince,
  listOpenPullRequestNumbers,
  listPullRequests,
  markPullRequestMissing,
  PULL_REQUEST_BODY_MAX_CHARACTERS,
  toPullRequestMergeableState,
  upsertPullRequest,
} from "./pull-requests.js";
import { deleteRepository, insertRepository } from "./repositories.js";

const maximum = PULL_REQUEST_BODY_MAX_CHARACTERS;
const emoji = "\u{1F600}";

describe("pull request store", () => {
  let store: TestDatabase;
  let repositoryId: string;
  let otherRepositoryId: string;

  const pullRequest = (changes: Partial<PullRequest> = {}): PullRequest => ({
    repositoryId,
    number: 1,
    title: "Add login",
    body: null,
    authorLogin: null,
    headRef: "feature/login",
    headSha: "abc123",
    headRepositoryFullName: null,
    baseRef: "dev",
    state: "open",
    draft: false,
    mergeableState: "unknown",
    checksState: "none",
    reviewState: "pending",
    mergeCommitSha: null,
    mergeMethodGuess: null,
    url: "https://github.com/acme/backend/pull/1",
    labels: [],
    links: [],
    createdAt: "2026-10-28T10:00:00Z",
    updatedAt: "2026-10-28T11:00:00Z",
    mergedAt: null,
    closedAt: null,
    ...changes,
  });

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

  const put = (changes: Partial<PullRequest> = {}): PullRequest | undefined =>
    upsertPullRequest(store.database, pullRequest(changes));

  const numbers = (pullRequests: PullRequest[]): number[] =>
    pullRequests.map(({ number }) => number);

  // Writes raw values the schema's CHECK constraints would reject, as a hand-edited database might hold.
  const writeUnchecked = (assignments: string, ...values: Array<string | number | null>): void => {
    store.database.exec("PRAGMA ignore_check_constraints = ON");
    try {
      store.database
        .prepare(`UPDATE pull_requests SET ${assignments} WHERE repository_id = ?`)
        .run(...values, repositoryId);
    } finally {
      store.database.exec("PRAGMA ignore_check_constraints = OFF");
    }
  };

  it("returns undefined for a PR it does not have", () => {
    expect(getPullRequest(store.database, repositoryId, 1)).toBeUndefined();
  });

  it("round-trips a PR with every nullable field null", () => {
    expect(put()).toEqual(pullRequest());
    expect(getPullRequest(store.database, repositoryId, 1)).toEqual(pullRequest());
  });

  it("round-trips a PR with every field set", () => {
    const merged = pullRequest({
      number: 42,
      title: 'Fix "quotes" and é',
      body: `Body with ${emoji} and\nlines`,
      authorLogin: "jane-work",
      headRef: "hotfix/x",
      headSha: "def456",
      headRepositoryFullName: "jane-work/backend",
      baseRef: "master",
      state: "merged",
      draft: true,
      mergeableState: "has_hooks",
      checksState: "failing",
      reviewState: "changes-requested",
      mergeCommitSha: "0123abc",
      mergeMethodGuess: "squash-or-rebase",
      url: "https://github.com/acme/backend/pull/42",
      labels: ["bug", "needs review"],
      links: [{ owner: "acme", repo: "portal", number: 7 }],
      createdAt: "2026-10-01T10:00:00Z",
      updatedAt: "2026-10-02T10:00:00Z",
      mergedAt: "2026-10-02T09:00:00Z",
      closedAt: "2026-10-02T09:00:01Z",
    });

    expect(upsertPullRequest(store.database, merged)).toEqual(merged);
    expect(getPullRequest(store.database, repositoryId, 42)).toEqual(merged);
  });

  it.each(["clean", "dirty", "blocked", "behind", "unstable", "draft", "unknown"] as const)(
    "keeps mergeable state %s",
    (mergeableState) => {
      expect(put({ mergeableState })?.mergeableState).toBe(mergeableState);
    },
  );

  it("replaces every field on upsert", () => {
    put({ body: "old", labels: ["old"], authorLogin: "jane-work", mergeCommitSha: "abc" });

    const updated = pullRequest({ title: "New title", state: "closed", draft: true });
    expect(upsertPullRequest(store.database, updated)).toEqual(updated);
    expect(listPullRequests(store.database, repositoryId)).toHaveLength(1);
  });

  it("does nothing for an unknown repo", () => {
    expect(put({ repositoryId: "no-such-repo" })).toBeUndefined();
    expect(listPullRequests(store.database, "no-such-repo")).toEqual([]);
    expect(deletePullRequests(store.database, "no-such-repo")).toBe(0);
  });

  describe("unreadable writes", () => {
    it("throws on an unreadable update time and writes no row", () => {
      expect(() => put({ updatedAt: "x" })).toThrow(/updated_at/u);
      expect(store.database.prepare("SELECT number FROM pull_requests").all()).toEqual([]);
    });

    it("leaves the stored row alone", () => {
      const stored = put();
      expect(() => put({ title: "New title", createdAt: "x" })).toThrow(/created_at/u);
      expect(getPullRequest(store.database, repositoryId, 1)).toEqual(stored);
    });

    it("names the field, not its value", () => {
      expect(() => put({ headRef: "", url: "", updatedAt: "leaky-value" })).toThrow(
        expect.objectContaining({
          message: expect.not.stringContaining("leaky-value") as string,
        }),
      );
    });

    it("throws on bad input even for an unknown repo", () => {
      expect(() => put({ repositoryId: "no-such-repo", updatedAt: "x" })).toThrow(/updated_at/u);
    });
  });

  describe("stale upserts", () => {
    it("keeps the stored row over an older upsert and returns it", () => {
      const merged = put({
        state: "merged",
        updatedAt: "2026-10-28T12:00:00Z",
        mergedAt: "2026-10-28T12:00:00Z",
      });

      expect(put({ state: "open", updatedAt: "2026-10-28T11:00:00Z" })).toEqual(merged);
      expect(getPullRequest(store.database, repositoryId, 1)).toEqual(merged);
    });

    it("applies a newer upsert", () => {
      put({ updatedAt: "2026-10-28T11:00:00Z" });
      expect(put({ state: "closed", updatedAt: "2026-10-28T12:00:00Z" })?.state).toBe("closed");
    });

    it("finds an upsert stale by instant though its text sorts later", () => {
      put({ title: "Stored", updatedAt: "2026-10-28T12:00:00Z" });
      expect(put({ title: "Older", updatedAt: "2026-10-28T13:30:00+02:00" })?.title).toBe("Stored");
    });

    it("applies a newer instant though its text sorts earlier", () => {
      put({ title: "Stored", updatedAt: "2026-10-28T12:00:00+02:00" });
      expect(put({ title: "Newer", updatedAt: "2026-10-28T11:00:00Z" })?.title).toBe("Newer");
    });

    it("applies an equal time, since checks change without the update time moving", () => {
      put({ checksState: "pending", updatedAt: "2026-10-28T12:00:00Z" });
      expect(put({ checksState: "passing", updatedAt: "2026-10-28T12:00:00Z" })?.checksState).toBe(
        "passing",
      );
    });

    it("applies an equal instant written differently", () => {
      put({ checksState: "pending", updatedAt: "2026-10-28T12:00:00.000Z" });
      expect(put({ checksState: "passing", updatedAt: "2026-10-28T12:00:00Z" })?.checksState).toBe(
        "passing",
      );
    });

    it("replaces a stored time it cannot read", () => {
      put();
      writeUnchecked("updated_at = ?", "not a date");
      expect(put({ updatedAt: "2020-01-01T00:00:00Z" })?.updatedAt).toBe("2020-01-01T00:00:00Z");
    });

    it("replaces a row damaged elsewhere instead of reporting an unknown repo", () => {
      put({ updatedAt: "2026-10-28T12:00:00Z" });
      writeUnchecked("state = ?", "weird");
      expect(put({ updatedAt: "2026-10-28T11:00:00Z" })?.state).toBe("open");
    });
  });

  describe("deletePullRequest", () => {
    it("removes one PR and leaves the others", () => {
      put({ number: 1 });
      put({ number: 2 });
      put({ repositoryId: otherRepositoryId, number: 1 });

      expect(deletePullRequest(store.database, repositoryId, 1)).toBe(true);

      expect(getPullRequest(store.database, repositoryId, 1)).toBeUndefined();
      expect(numbers(listPullRequests(store.database, repositoryId))).toEqual([2]);
      expect(getPullRequest(store.database, otherRepositoryId, 1)).toBeDefined();
    });

    it("reports a PR it does not have", () => {
      expect(deletePullRequest(store.database, repositoryId, 1)).toBe(false);
    });

    it("removes a damaged row that reads as missing", () => {
      put();
      writeUnchecked("updated_at = ?", "not a date");

      expect(deletePullRequest(store.database, repositoryId, 1)).toBe(true);
      expect(listOpenPullRequestNumbers(store.database, repositoryId)).toEqual([]);
    });
  });

  describe("missing mark", () => {
    const at = new Date("2026-11-01T10:00:00.000Z");
    const mark = () => markPullRequestMissing(store.database, repositoryId, 1, at);
    const since = () => getPullRequestMissingSince(store.database, repositoryId, 1);

    it("has none by default, and reports a PR it does not have", () => {
      put();
      expect(since()).toBeUndefined();
      expect(getPullRequestMissingSince(store.database, repositoryId, 99)).toBeUndefined();
      expect(markPullRequestMissing(store.database, repositoryId, 99, at)).toBe(false);
      expect(clearPullRequestMissing(store.database, repositoryId, 99)).toBe(false);
    });

    it("a marked PR stays readable and listed, open numbers included", () => {
      put();

      expect(mark()).toBe(true);

      expect(since()).toBe(at.toISOString());
      expect(getPullRequest(store.database, repositoryId, 1)).toBeDefined();
      expect(numbers(listPullRequests(store.database, repositoryId))).toEqual([1]);
      expect(listOpenPullRequestNumbers(store.database, repositoryId)).toEqual([1]);
    });

    it("clearing removes it", () => {
      put();
      mark();

      expect(clearPullRequestMissing(store.database, repositoryId, 1)).toBe(true);

      expect(since()).toBeUndefined();
    });

    it("an upsert clears it, a refused one leaves it", () => {
      put();
      mark();

      put({ updatedAt: "2026-10-01T00:00:00Z" });
      expect(since()).toBe(at.toISOString());

      put({ title: "Same time, new title" });
      expect(since()).toBeUndefined();
    });

    it("only touches that repo and number", () => {
      put();
      put({ number: 2 });
      put({ repositoryId: otherRepositoryId });
      mark();

      expect(getPullRequestMissingSince(store.database, repositoryId, 2)).toBeUndefined();
      expect(getPullRequestMissingSince(store.database, otherRepositoryId, 1)).toBeUndefined();
    });

    it("a damaged mark reads as none, and marking replaces it", () => {
      put();
      writeUnchecked("missing_since = ?", "not a date");

      expect(since()).toBeUndefined();
      mark();
      expect(since()).toBe(at.toISOString());
    });

    it("works on a damaged row", () => {
      put();
      writeUnchecked("updated_at = ?", "not a date");

      expect(mark()).toBe(true);
      expect(since()).toBe(at.toISOString());
    });
  });

  describe("body cap", () => {
    it("keeps a body at exactly the limit", () => {
      const body = "a".repeat(maximum);
      expect(put({ body })?.body).toBe(body);
    });

    it("cuts a longer body at the limit", () => {
      expect(put({ body: "a".repeat(maximum + 5) })?.body).toBe("a".repeat(maximum));
    });

    it("keeps a pair that ends exactly at the limit", () => {
      const kept = `${"a".repeat(maximum - 2)}${emoji}`;
      expect(put({ body: `${kept}tail` })?.body).toBe(kept);
    });

    it("drops a pair the limit would split", () => {
      const kept = "a".repeat(maximum - 1);
      expect(put({ body: `${kept}${emoji}tail` })?.body).toBe(kept);
    });

    it("keeps an empty body distinct from no body", () => {
      expect(put({ body: "" })?.body).toBe("");
    });
  });

  describe("reading damaged rows", () => {
    it.each([
      ["not JSON", "{nope"],
      ["JSON of the wrong shape", '{"a":1}'],
      ["a list with a bad item", '[{"owner":"acme"}, 5]'],
      ["JSON null", "null"],
    ])("reads %s in labels and links as empty lists", (_label, stored) => {
      put({ labels: ["bug"], links: [{ owner: "acme", repo: "portal", number: 7 }] });
      writeUnchecked("labels = ?, links = ?", stored, stored);

      expect(getPullRequest(store.database, repositoryId, 1)).toEqual(pullRequest());
    });

    it("reads unreadable optional fields as their neutral value", () => {
      put();
      writeUnchecked(
        `merged_at = ?, closed_at = ?, mergeable_state = ?, checks_state = ?, review_state = ?,
          merge_method_guess = ?`,
        "yesterday",
        "",
        "brand_new",
        "maybe",
        "perhaps",
        "rebase",
      );

      expect(getPullRequest(store.database, repositoryId, 1)).toEqual(pullRequest());
    });

    it("reads a row with an unknown state as missing and leaves it out of lists", () => {
      put({ number: 1 });
      put({ number: 2, updatedAt: "2026-10-28T12:00:00Z" });
      store.database.exec("PRAGMA ignore_check_constraints = ON");
      store.database
        .prepare("UPDATE pull_requests SET state = 'weird' WHERE number = 1 AND repository_id = ?")
        .run(repositoryId);
      store.database.exec("PRAGMA ignore_check_constraints = OFF");

      expect(getPullRequest(store.database, repositoryId, 1)).toBeUndefined();
      expect(numbers(listPullRequests(store.database, repositoryId))).toEqual([2]);
    });

    it("reads a row with an unreadable update time as missing", () => {
      put();
      writeUnchecked("updated_at = ?", "not a date");
      expect(getPullRequest(store.database, repositoryId, 1)).toBeUndefined();
    });

    it("still offers a damaged open PR for refresh", () => {
      put();
      writeUnchecked("updated_at = ?", "not a date");
      expect(listOpenPullRequestNumbers(store.database, repositoryId)).toEqual([1]);
    });

    it("accepts a time with an offset", () => {
      const updatedAt = "2026-10-28T11:00:00+02:00";
      expect(put({ updatedAt })?.updatedAt).toBe(updatedAt);
    });
  });

  describe("lists", () => {
    beforeEach(() => {
      put({ number: 1, state: "open", updatedAt: "2026-10-01T00:00:00Z" });
      put({ number: 2, state: "merged", updatedAt: "2026-10-03T00:00:00Z" });
      put({ number: 3, state: "open", updatedAt: "2026-10-02T00:00:00Z" });
      put({ number: 4, state: "open", updatedAt: "2026-10-02T00:00:00Z" });
      put({ number: 5, state: "closed", updatedAt: "2026-10-04T00:00:00Z" });
    });

    it("orders by updated time, newest first, then by number", () => {
      expect(numbers(listPullRequests(store.database, repositoryId))).toEqual([5, 2, 4, 3, 1]);
    });

    it.each([
      ["open", [4, 3, 1]],
      ["closed", [5]],
      ["merged", [2]],
    ] as const)("filters by state %s", (state, expected) => {
      expect(numbers(listPullRequests(store.database, repositoryId, { state }))).toEqual(expected);
    });

    it("lists open numbers in ascending order", () => {
      expect(listOpenPullRequestNumbers(store.database, repositoryId)).toEqual([1, 3, 4]);
    });

    it("keeps repos apart", () => {
      put({ repositoryId: otherRepositoryId, number: 1, title: "Portal PR" });
      put({ repositoryId: otherRepositoryId, number: 99 });

      expect(getPullRequest(store.database, repositoryId, 1)?.title).toBe("Add login");
      expect(getPullRequest(store.database, otherRepositoryId, 1)?.title).toBe("Portal PR");
      expect(numbers(listPullRequests(store.database, otherRepositoryId))).toEqual([99, 1]);
      expect(listOpenPullRequestNumbers(store.database, otherRepositoryId)).toEqual([1, 99]);

      expect(deletePullRequests(store.database, otherRepositoryId)).toBe(2);
      expect(listPullRequests(store.database, otherRepositoryId)).toEqual([]);
      expect(listPullRequests(store.database, repositoryId)).toHaveLength(5);
    });

    it("deletes every PR of a repo and counts them", () => {
      expect(deletePullRequests(store.database, repositoryId)).toBe(5);
      expect(listPullRequests(store.database, repositoryId)).toEqual([]);
    });

    it("deletes the PRs with their repo", () => {
      deleteRepository(store.database, repositoryId);
      expect(listPullRequests(store.database, repositoryId)).toEqual([]);
    });
  });

  describe("toPullRequestMergeableState", () => {
    it("keeps a known value", () => {
      expect(toPullRequestMergeableState("dirty")).toBe("dirty");
    });

    it.each(["brand_new", "", null, undefined])("reads %s as unknown", (value) => {
      expect(toPullRequestMergeableState(value)).toBe("unknown");
    });
  });
});
