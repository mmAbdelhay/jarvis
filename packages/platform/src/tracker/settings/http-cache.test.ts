import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import { insertAccountProfile } from "./account-profiles.js";
import {
  deleteHttpCacheEntries,
  deleteHttpCacheEntry,
  getHttpCacheEntry,
  setHttpCacheEntry,
} from "./http-cache.js";
import { deleteRepository, insertRepository } from "./repositories.js";

const firstWrite = new Date("2026-10-28T10:00:00.000Z");
const secondWrite = new Date("2026-10-28T11:00:00.000Z");

describe("http cache store", () => {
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

  const put = (resource: string, etag: string, id: string = repositoryId): boolean =>
    setHttpCacheEntry(store.database, { repositoryId: id, resource, etag, at: firstWrite });

  it("returns undefined for an entry it does not have", () => {
    expect(getHttpCacheEntry(store.database, repositoryId, "pulls:all")).toBeUndefined();
  });

  it("round-trips an entry, keeping a weak ETag as it is", () => {
    expect(put("pulls:all", 'W/"abc"')).toBe(true);
    expect(getHttpCacheEntry(store.database, repositoryId, "pulls:all")).toEqual({
      resource: "pulls:all",
      etag: 'W/"abc"',
      updatedAt: "2026-10-28T10:00:00.000Z",
    });
  });

  it("overwrites an entry", () => {
    put("pulls:all", '"old"');
    setHttpCacheEntry(store.database, {
      repositoryId,
      resource: "pulls:all",
      etag: '"new"',
      at: secondWrite,
    });

    expect(getHttpCacheEntry(store.database, repositoryId, "pulls:all")).toEqual({
      resource: "pulls:all",
      etag: '"new"',
      updatedAt: "2026-10-28T11:00:00.000Z",
    });
  });

  it("refuses an entry for an unknown repo", () => {
    expect(put("pulls:all", '"x"', "no-such-repo")).toBe(false);
    expect(getHttpCacheEntry(store.database, "no-such-repo", "pulls:all")).toBeUndefined();
  });

  it("reads an entry with an unreadable time as missing", () => {
    put("pulls:all", '"x"');
    store.database.prepare("UPDATE github_http_cache SET updated_at = 'not a date'").run();
    expect(getHttpCacheEntry(store.database, repositoryId, "pulls:all")).toBeUndefined();
  });

  it("deletes one entry and leaves the others", () => {
    put("pulls:all", '"a"');
    put("repository", '"b"');

    expect(deleteHttpCacheEntry(store.database, repositoryId, "pulls:all")).toBe(true);
    expect(deleteHttpCacheEntry(store.database, repositoryId, "pulls:all")).toBe(false);
    expect(getHttpCacheEntry(store.database, repositoryId, "pulls:all")).toBeUndefined();
    expect(getHttpCacheEntry(store.database, repositoryId, "repository")?.etag).toBe('"b"');
  });

  it("keeps repos apart", () => {
    put("pulls:all", '"mine"');
    put("pulls:all", '"theirs"', otherRepositoryId);

    expect(getHttpCacheEntry(store.database, repositoryId, "pulls:all")?.etag).toBe('"mine"');
    expect(deleteHttpCacheEntries(store.database, otherRepositoryId)).toBe(1);
    expect(getHttpCacheEntry(store.database, otherRepositoryId, "pulls:all")).toBeUndefined();
    expect(getHttpCacheEntry(store.database, repositoryId, "pulls:all")?.etag).toBe('"mine"');
  });

  it("deletes all entries of a repo and counts them", () => {
    put("pulls:all", '"a"');
    put("repository", '"b"');

    expect(deleteHttpCacheEntries(store.database, repositoryId)).toBe(2);
    expect(deleteHttpCacheEntries(store.database, repositoryId)).toBe(0);
  });

  it("deletes the entries with their repo", () => {
    put("pulls:all", '"a"');
    deleteRepository(store.database, repositoryId);
    expect(getHttpCacheEntry(store.database, repositoryId, "pulls:all")).toBeUndefined();
  });
});
