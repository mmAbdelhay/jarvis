import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import { insertAccountProfile } from "./account-profiles.js";
import { readApprovalOverrides, writeApprovalOverrides } from "./approval-modes.js";
import { insertRepository } from "./repositories.js";

describe("approval mode overrides", () => {
  let store: TestDatabase;
  let repositoryId: string;

  beforeEach(async () => {
    store = await createTestDatabase();
    const profile = insertAccountProfile(store.database, workProfile);
    repositoryId = insertRepository(store.database, {
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: profile.id,
    }).id;
  });

  afterEach(async () => {
    await store.close();
  });

  it("starts empty", () => {
    expect(readApprovalOverrides(store.database, ["test-noop"])).toEqual({
      byRepository: {},
      byKind: {},
    });
  });

  it("sets, replaces and clears overrides", () => {
    writeApprovalOverrides(store.database, {
      byRepository: { [repositoryId]: "self" },
      byKind: { "test-noop": "user" },
    });
    writeApprovalOverrides(store.database, { byRepository: { [repositoryId]: "user" } });

    expect(readApprovalOverrides(store.database, ["test-noop"])).toEqual({
      byRepository: { [repositoryId]: "user" },
      byKind: { "test-noop": "user" },
    });

    writeApprovalOverrides(store.database, {
      byRepository: { [repositoryId]: null },
      byKind: { "test-noop": null },
    });
    expect(readApprovalOverrides(store.database, ["test-noop"])).toEqual({
      byRepository: {},
      byKind: {},
    });
  });

  it("skips an override for a kind this version does not know", () => {
    store.database
      .prepare(
        `INSERT INTO action_kind_approval_modes (kind, mode) VALUES ('retired-kind', 'self')`,
      )
      .run();

    expect(readApprovalOverrides(store.database, ["test-noop"]).byKind).toEqual({});
  });

  it("refuses an override for a repo that does not exist", () => {
    expect(() => {
      writeApprovalOverrides(store.database, { byRepository: { "no-such-repo": "self" } });
    }).toThrow(/FOREIGN KEY/u);
  });
});
