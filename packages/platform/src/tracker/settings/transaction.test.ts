import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { RepositoryInput } from "@jarvis/core/tracker";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import { insertAccountProfile } from "./account-profiles.js";
import { readAppSettings, writeAppSettings } from "./app-settings.js";
import { insertRepository, listRepositories } from "./repositories.js";
import { inTransaction } from "./transaction.js";

describe("inTransaction", () => {
  let store: TestDatabase;
  let backend: RepositoryInput;

  beforeEach(async () => {
    store = await createTestDatabase();
    const profile = insertAccountProfile(store.database, workProfile);
    backend = { owner: "acme", name: "backend", label: "backend", accountProfileId: profile.id };
  });

  afterEach(async () => {
    await store.close();
  });

  it("commits two nested store calls with the outer transaction", () => {
    inTransaction(store.database, () => {
      insertRepository(store.database, backend);
      writeAppSettings(store.database, { staleAfterDays: 7 });
      expect(store.database.isTransaction).toBe(true);
    });

    expect(store.database.isTransaction).toBe(false);
    expect(listRepositories(store.database)).toHaveLength(1);
    expect(readAppSettings(store.database).staleAfterDays).toBe(7);
  });

  it("rolls back only the inner work when the outer caller catches its failure", () => {
    inTransaction(store.database, () => {
      writeAppSettings(store.database, { staleAfterDays: 7 });
      expect(() =>
        inTransaction(store.database, () => {
          insertRepository(store.database, backend);
          throw new Error("inner failure");
        }),
      ).toThrow("inner failure");
      // A failing store call inside the outer transaction leaves it usable.
      expect(() =>
        insertRepository(store.database, { ...backend, accountProfileId: "missing" }),
      ).toThrow(/FOREIGN KEY constraint failed/u);
      expect(store.database.isTransaction).toBe(true);
    });

    expect(listRepositories(store.database)).toEqual([]);
    expect(readAppSettings(store.database).staleAfterDays).toBe(7);
  });

  it("rolls back everything when the outer work fails", () => {
    expect(() =>
      inTransaction(store.database, () => {
        insertRepository(store.database, backend);
        writeAppSettings(store.database, { staleAfterDays: 7 });
        throw new Error("outer failure");
      }),
    ).toThrow("outer failure");

    expect(store.database.isTransaction).toBe(false);
    expect(listRepositories(store.database)).toEqual([]);
    expect(readAppSettings(store.database).staleAfterDays).toBe(30);
  });
});
