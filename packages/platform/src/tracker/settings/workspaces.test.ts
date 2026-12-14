import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import { insertAccountProfile } from "./account-profiles.js";
import { listEnvironments } from "./environments.js";
import { insertRepository } from "./repositories.js";
import {
  countWorkspaceContents,
  defaultWorkspaceId,
  deleteWorkspace,
  findWorkspaceByName,
  insertWorkspace,
  listWorkspaces,
  renameWorkspace,
} from "./workspaces.js";

describe("workspaces store", () => {
  let store: TestDatabase;

  beforeEach(async () => {
    store = await createTestDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  it("starts with one Default workspace, which is the default", () => {
    const [only] = listWorkspaces(store.database);

    expect(listWorkspaces(store.database)).toEqual([{ id: only?.id, name: "Default" }]);
    expect(defaultWorkspaceId(store.database)).toBe(only?.id);
  });

  it("adds a workspace last, with dev, uat and master", () => {
    const mobile = insertWorkspace(store.database, "Mobile");

    expect(listWorkspaces(store.database).map(({ name }) => name)).toEqual(["Default", "Mobile"]);
    expect(listEnvironments(store.database, mobile.id).map(({ name }) => name)).toEqual([
      "dev",
      "uat",
      "master",
    ]);
    expect(findWorkspaceByName(store.database, "MOBILE")).toEqual(mobile);
  });

  it("refuses a name that is empty, padded or taken ignoring case", () => {
    insertWorkspace(store.database, "Mobile");

    expect(() => insertWorkspace(store.database, "mobile")).toThrow(/UNIQUE constraint/u);
    expect(() => insertWorkspace(store.database, "")).toThrow(/CHECK constraint/u);
    expect(() => insertWorkspace(store.database, " Web ")).toThrow(/CHECK constraint/u);
    expect(listWorkspaces(store.database)).toHaveLength(2);
  });

  it("renames a workspace", () => {
    const id = defaultWorkspaceId(store.database);

    expect(renameWorkspace(store.database, id, "Web")).toBe(true);
    expect(listWorkspaces(store.database)).toEqual([{ id, name: "Web" }]);
    expect(renameWorkspace(store.database, "missing", "x")).toBe(false);
  });

  // Replaced by PT's full case in P2: "deletes an empty workspace with its environments, and
  // refuses one with repos or features" needs features.ts, so this covers repos only.
  it("deletes an empty workspace with its environments, and refuses one with a repo", () => {
    const profile = insertAccountProfile(store.database, workProfile);
    const mobile = insertWorkspace(store.database, "Mobile");
    const web = insertWorkspace(store.database, "Web");
    insertRepository(store.database, {
      owner: "acme",
      name: "app",
      label: "app",
      accountProfileId: profile.id,
      workspaceId: mobile.id,
    });

    expect(countWorkspaceContents(store.database, mobile.id)).toEqual({
      repositories: 1,
      features: 0,
    });
    expect(() => deleteWorkspace(store.database, mobile.id)).toThrow(/FOREIGN KEY/u);
    expect(listEnvironments(store.database, mobile.id)).toHaveLength(3);

    expect(countWorkspaceContents(store.database, web.id)).toEqual({
      repositories: 0,
      features: 0,
    });
    expect(deleteWorkspace(store.database, web.id)).toBe(true);
    expect(listWorkspaces(store.database).map(({ name }) => name)).toEqual(["Default", "Mobile"]);
    expect(listEnvironments(store.database, web.id)).toEqual([]);
    expect(deleteWorkspace(store.database, web.id)).toBe(false);
  });

  it("keeps the default workspace in place: it can be renamed, not deleted or moved", () => {
    const id = defaultWorkspaceId(store.database);
    insertWorkspace(store.database, "Mobile");

    expect(() => deleteWorkspace(store.database, id)).toThrow(/the default workspace is kept/u);
    expect(() => {
      store.database.prepare("UPDATE workspaces SET position = 9 WHERE id = ?").run(id);
    }).toThrow(/keeps its place/u);
    expect(renameWorkspace(store.database, id, "Web")).toBe(true);
    expect(defaultWorkspaceId(store.database)).toBe(id);
  });

  // Kept out until features.ts, feature-members.ts and tracked-branches.ts are ported (a later
  // phase): the four "a feature's workspace" cases.
});
