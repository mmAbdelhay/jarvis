import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import {
  deleteAccountProfile,
  getAccountProfile,
  insertAccountProfile,
  listAccountProfiles,
  updateAccountProfile,
} from "./account-profiles.js";
import { insertRepository } from "./repositories.js";

describe("account profiles store", () => {
  let store: TestDatabase;

  beforeEach(async () => {
    store = await createTestDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  it("round-trips a profile including its identities", () => {
    const inserted = insertAccountProfile(store.database, workProfile);

    expect(inserted.id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(inserted).toEqual({ id: inserted.id, ...workProfile });
    expect(getAccountProfile(store.database, inserted.id)).toEqual(inserted);
    expect(listAccountProfiles(store.database)).toEqual([inserted]);
  });

  it("lists several profiles by label", () => {
    const work = insertAccountProfile(store.database, workProfile);
    const personal = insertAccountProfile(store.database, {
      ...workProfile,
      label: "personal",
      tokenSource: "keychain",
      myIdentities: [],
    });

    expect(listAccountProfiles(store.database)).toEqual([personal, work]);
  });

  it("returns undefined for an unknown id", () => {
    expect(getAccountProfile(store.database, "missing")).toBeUndefined();
    expect(updateAccountProfile(store.database, "missing", { label: "x" })).toBeUndefined();
    expect(deleteAccountProfile(store.database, "missing")).toBe(false);
  });

  it("updates only the given fields", () => {
    const inserted = insertAccountProfile(store.database, workProfile);

    const updated = updateAccountProfile(store.database, inserted.id, {
      commitEmail: "jane@new.example",
      myIdentities: ["jane-work"],
    });

    const expected = {
      ...inserted,
      commitEmail: "jane@new.example",
      myIdentities: ["jane-work"],
    };
    expect(updated).toEqual(expected);
    expect(getAccountProfile(store.database, inserted.id)).toEqual(expected);
  });

  it("rejects a duplicate label", () => {
    insertAccountProfile(store.database, workProfile);

    expect(() => insertAccountProfile(store.database, workProfile)).toThrow(
      /UNIQUE constraint failed: account_profiles.label/u,
    );
  });

  it("rejects a label that differs only in case", () => {
    insertAccountProfile(store.database, workProfile);

    expect(() => insertAccountProfile(store.database, { ...workProfile, label: "Work" })).toThrow(
      /UNIQUE constraint failed: account_profiles.label/u,
    );
  });

  it("returns a copy of the identities passed to an update", () => {
    const inserted = insertAccountProfile(store.database, workProfile);
    const identities = ["jane-work"];

    const updated = updateAccountProfile(store.database, inserted.id, { myIdentities: identities });
    identities.push("someone-else");

    expect(updated?.myIdentities).toEqual(["jane-work"]);
  });

  it("deletes an unused profile", () => {
    const inserted = insertAccountProfile(store.database, workProfile);

    expect(deleteAccountProfile(store.database, inserted.id)).toBe(true);
    expect(listAccountProfiles(store.database)).toEqual([]);
  });

  it("refuses to delete a profile a repository uses", () => {
    const inserted = insertAccountProfile(store.database, workProfile);
    insertRepository(store.database, {
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: inserted.id,
    });

    expect(() => deleteAccountProfile(store.database, inserted.id)).toThrow(
      /FOREIGN KEY constraint failed/u,
    );
    expect(getAccountProfile(store.database, inserted.id)).toEqual(inserted);
  });
});
