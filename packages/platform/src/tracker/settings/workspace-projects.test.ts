import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../__fixtures__/test-database.js";

import {
  findWorkspaceByProject,
  freeName,
  setWorkspaceProject,
  splitProjectKey,
} from "./workspace-projects.js";
import { listWorkspaces } from "./workspaces.js";

describe("workspace projects store", () => {
  let store: TestDatabase;

  beforeEach(async () => {
    store = await createTestDatabase();
  });

  afterEach(async () => {
    await store.close();
  });

  it("splits a key into exactly host, owner and name", () => {
    expect(splitProjectKey("github.com/acme/api")).toEqual({
      host: "github.com",
      owner: "acme",
      name: "api",
    });
    expect(splitProjectKey("gitlab.com/group/sub/api")).toBeUndefined();
    expect(splitProjectKey("acme/api")).toBeUndefined();
  });

  it("finds a free name within the limit", () => {
    expect(freeName("Shop", (n) => n.toLowerCase() === "shop")).toBe("Shop (2)");
    expect(freeName("Shop", (n) => ["shop", "shop (2)"].includes(n.toLowerCase()))).toBe(
      "Shop (3)",
    );
    expect(freeName("x".repeat(60), () => false)).toBe("x".repeat(50));
    expect(freeName("x".repeat(60), (n) => n === "x".repeat(50))).toBe(`${"x".repeat(46)} (2)`);
    // The cut lands after the space, so it is trimmed again.
    expect(freeName(`${"a".repeat(45)} ${"b".repeat(10)}`, (n) => n.includes(" b"))).toBe(
      `${"a".repeat(45)} (2)`,
    );
    expect(freeName(`${"a".repeat(49)} b`, () => false)).toBe("a".repeat(49));
  });

  it("links and unlinks a workspace", () => {
    const [first] = listWorkspaces(store.database);
    const id = first?.id as string;

    expect(setWorkspaceProject(store.database, id, "github.com/acme/api")).toBe(true);
    expect(listWorkspaces(store.database)).toEqual([
      { id, name: "Default", projectKey: "github.com/acme/api" },
    ]);
    expect(findWorkspaceByProject(store.database, "github.com/acme/api")?.id).toBe(id);
    expect(setWorkspaceProject(store.database, id, null)).toBe(true);
    expect(listWorkspaces(store.database)).toEqual([{ id, name: "Default" }]);
    expect(findWorkspaceByProject(store.database, "github.com/acme/api")).toBeUndefined();
    expect(setWorkspaceProject(store.database, "nope", null)).toBe(false);
  });
});
