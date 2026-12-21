import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import { insertAccountProfile } from "./account-profiles.js";
import { listEnvironments } from "./environments.js";
import { setAutomaticMember, setManualMember } from "./feature-members.js";
import { createFeature, mergeFeatures } from "./features.js";
import { insertRepository } from "./repositories.js";
import { upsertTrackedBranches } from "./tracked-branches.js";
import {
  countWorkspaceContents,
  defaultWorkspaceId,
  deleteWorkspace,
  featureWorkspaceId,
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

  const addRepository = (name: string, workspaceId: string, order?: number) => {
    const profile =
      store.database.prepare("SELECT id FROM account_profiles").get()?.id ??
      insertAccountProfile(store.database, workProfile).id;
    return insertRepository(store.database, {
      owner: "acme",
      name,
      label: name,
      accountProfileId: String(profile),
      workspaceId,
      ...(order === undefined ? {} : { order }),
    }).id;
  };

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

  it("deletes an empty workspace with its environments, and refuses one with repos or features", () => {
    const mobile = insertWorkspace(store.database, "Mobile");
    const web = insertWorkspace(store.database, "Web");
    const tablet = insertWorkspace(store.database, "Tablet");
    addRepository("app", mobile.id);
    createFeature(
      store.database,
      { source: "manual", title: "Login", kind: "feature", workspaceId: tablet.id },
      new Date(),
    );

    expect(countWorkspaceContents(store.database, mobile.id)).toEqual({
      repositories: 1,
      features: 0,
    });
    expect(() => deleteWorkspace(store.database, mobile.id)).toThrow(/FOREIGN KEY constraint/u);
    expect(() => deleteWorkspace(store.database, tablet.id)).toThrow(/FOREIGN KEY constraint/u);
    expect(deleteWorkspace(store.database, web.id)).toBe(true);
    expect(listEnvironments(store.database, web.id)).toEqual([]);
    expect(listWorkspaces(store.database).map(({ name }) => name)).toEqual([
      "Default",
      "Mobile",
      "Tablet",
    ]);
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

  describe("a feature's workspace", () => {
    const at = new Date("2026-11-16T10:00:00.000Z");

    const trackLogin = (repositoryId: string): void => {
      upsertTrackedBranches(
        store.database,
        repositoryId,
        [{ name: "feature/login", headSha: "a".repeat(40), forkPoint: { action: "keep" } }],
        at,
      );
    };

    const newFeature = (workspaceId?: string) =>
      createFeature(
        store.database,
        {
          source: "manual",
          title: "Login",
          kind: "feature",
          ...(workspaceId === undefined ? {} : { workspaceId }),
        },
        at,
      ).id;

    it("is stored when the feature is made, the default one unless given", () => {
      const mobile = insertWorkspace(store.database, "Mobile");

      expect(featureWorkspaceId(store.database, newFeature())).toBe(
        defaultWorkspaceId(store.database),
      );
      expect(featureWorkspaceId(store.database, newFeature(mobile.id))).toBe(mobile.id);
      expect(() => newFeature("missing")).toThrow(/FOREIGN KEY constraint/u);
    });

    it("refuses a member from a repo of another workspace: manual throws, automatic reports", () => {
      const mobile = insertWorkspace(store.database, "Mobile");
      const app = addRepository("app", mobile.id);
      const web = addRepository("web", defaultWorkspaceId(store.database));
      trackLogin(app);
      trackLogin(web);
      const featureId = newFeature(mobile.id);
      const write = { branchName: "feature/login", featureId, role: "main" } as const;

      setManualMember(store.database, { ...write, repositoryId: app }, at);
      expect(() => setManualMember(store.database, { ...write, repositoryId: web }, at)).toThrow(
        /another workspace than F-0001/u,
      );
      // Grouping's path never throws on it, so one cross link can't roll a whole run back.
      expect(setAutomaticMember(store.database, { ...write, repositoryId: web }, at)).toEqual({
        outcome: "refused",
        reason: "other-workspace",
      });
      expect(store.database.prepare("SELECT repository_id FROM feature_members").all()).toEqual([
        { repository_id: app },
      ]);
    });

    it("never changes when its members do", () => {
      const mobile = insertWorkspace(store.database, "Mobile");
      const app = addRepository("app", mobile.id);
      trackLogin(app);
      const featureId = newFeature(mobile.id);
      setManualMember(
        store.database,
        { repositoryId: app, branchName: "feature/login", featureId, role: "main" },
        at,
      );

      store.database.prepare("DELETE FROM feature_members").run();

      expect(featureWorkspaceId(store.database, featureId)).toBe(mobile.id);
    });

    it("refuses to merge features of two workspaces", () => {
      const mobile = insertWorkspace(store.database, "Mobile");
      const first = newFeature();
      const second = newFeature(mobile.id);

      expect(() => mergeFeatures(store.database, first, second, at)).toThrow(
        /are in different workspaces and can't be merged/u,
      );
      expect(
        store.database
          .prepare("SELECT count(*) AS count FROM features WHERE merged_into IS NULL")
          .get(),
      ).toEqual({ count: 2 });
    });
  });
});
