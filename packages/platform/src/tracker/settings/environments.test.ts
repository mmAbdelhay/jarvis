import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTestDatabase,
  type TestDatabase,
  workProfile,
} from "../__fixtures__/test-database.js";

import { insertAccountProfile } from "./account-profiles.js";
import { listEnvironments, renameEnvironment, replaceEnvironments } from "./environments.js";
import { getRepository, insertRepository } from "./repositories.js";
import { defaultWorkspaceId, insertWorkspace } from "./workspaces.js";

describe("environments store", () => {
  let store: TestDatabase;
  let workspaceId: string;

  beforeEach(async () => {
    store = await createTestDatabase();
    workspaceId = defaultWorkspaceId(store.database);
  });

  afterEach(async () => {
    await store.close();
  });

  const addRepository = (name = "backend", inWorkspace?: string) => {
    const profile =
      store.database.prepare("SELECT id FROM account_profiles").get()?.id ??
      insertAccountProfile(store.database, workProfile).id;
    return insertRepository(store.database, {
      owner: "acme",
      name,
      label: name,
      accountProfileId: String(profile),
      ...(inWorkspace === undefined ? {} : { workspaceId: inWorkspace }),
    });
  };

  it("lists environments in promotion order", () => {
    expect(listEnvironments(store.database)).toEqual([
      { workspaceId, name: "dev", order: 1 },
      { workspaceId, name: "uat", order: 2 },
      { workspaceId, name: "master", order: 3 },
    ]);
  });

  it("replaces the set: reorders, adds, sets colours and drops missing ones", () => {
    const result = replaceEnvironments(store.database, [
      { name: "dev", color: "blue" },
      { name: "staging" },
      { name: "master", color: "green" },
    ]);

    const expected = [
      { workspaceId, name: "dev", order: 1, color: "blue" },
      { workspaceId, name: "staging", order: 2 },
      { workspaceId, name: "master", order: 3, color: "green" },
    ];
    expect(result).toEqual(expected);
    expect(listEnvironments(store.database)).toEqual(expected);
  });

  it("reorders existing environments without tripping the unique position", () => {
    replaceEnvironments(store.database, [{ name: "master" }, { name: "uat" }, { name: "dev" }]);

    expect(listEnvironments(store.database).map((environment) => environment.name)).toEqual([
      "master",
      "uat",
      "dev",
    ]);
  });

  it("drops repo mappings to a removed environment", () => {
    const repository = addRepository();

    replaceEnvironments(store.database, [{ name: "dev" }, { name: "master" }]);

    expect(getRepository(store.database, repository.id)?.environments).toEqual([
      { environment: "dev", branch: "dev" },
      { environment: "master", branch: "master" },
    ]);
  });

  it("rolls back the whole replace when one row fails", () => {
    expect(() => replaceEnvironments(store.database, [{ name: "dev" }, { name: "" }])).toThrow(
      /CHECK constraint failed/u,
    );
    expect(listEnvironments(store.database).map((environment) => environment.name)).toEqual([
      "dev",
      "uat",
      "master",
    ]);
    expect(store.database.isTransaction).toBe(false);
  });

  it("rejects duplicate names and changes nothing", () => {
    const repository = addRepository();

    expect(() =>
      replaceEnvironments(store.database, [{ name: "dev", color: "blue" }, { name: "dev" }]),
    ).toThrow(/Environment "dev" is listed more than once/u);
    expect(listEnvironments(store.database)).toEqual([
      { workspaceId, name: "dev", order: 1 },
      { workspaceId, name: "uat", order: 2 },
      { workspaceId, name: "master", order: 3 },
    ]);
    expect(getRepository(store.database, repository.id)?.environments).toEqual([
      { environment: "dev", branch: "dev" },
      { environment: "uat", branch: "uat" },
      { environment: "master", branch: "master" },
    ]);
  });

  it("renames an environment and its repo mappings follow", () => {
    const repository = addRepository();

    expect(renameEnvironment(store.database, "uat", "staging")).toBe(true);
    expect(listEnvironments(store.database).map((environment) => environment.name)).toEqual([
      "dev",
      "staging",
      "master",
    ]);
    expect(getRepository(store.database, repository.id)?.environments).toEqual([
      { environment: "dev", branch: "dev" },
      { environment: "staging", branch: "uat" },
      { environment: "master", branch: "master" },
    ]);
  });

  it("reports a rename of an unknown environment", () => {
    expect(renameEnvironment(store.database, "qa", "test")).toBe(false);
  });

  describe("per workspace", () => {
    let otherWorkspaceId: string;
    let backendId: string;
    let portalId: string;
    const at = "2026-11-16T10:00:00.000Z";

    const insertFeature = (id: string, inWorkspace: string): void => {
      store.database
        .prepare(
          `INSERT INTO features (id, workspace_id, title, title_manual, kind, kind_manual,
              kind_guessed, state, targets_all_environments, created_at, updated_at)
            VALUES (?, ?, 'Login', 0, 'feature', 0, 0, 'active', 0, ?, ?)`,
        )
        .run(id, inWorkspace, at, at);
      store.database
        .prepare("INSERT INTO feature_holds VALUES (?, 'uat', 'after QA', ?)")
        .run(id, at);
      store.database.prepare("INSERT INTO feature_target_environments VALUES (?, 'uat')").run(id);
    };

    // A main member places the feature in its repo's workspace; the copy names an environment.
    const insertMembers = (repositoryId: string, featureId: string): void => {
      const insert = store.database.prepare(
        `INSERT INTO feature_members (repository_id, branch_name, feature_id, role, for_environment,
            source, linked_at)
          VALUES (?, ?, ?, ?, ?, 'auto', ?)`,
      );
      insert.run(repositoryId, "feature/login", featureId, "main", null, at);
      insert.run(repositoryId, "uat/feature/login", featureId, "env-copy", "uat", at);
      store.database
        .prepare(
          `INSERT INTO grouping_suggestions (repository_id, branch_name, target_feature_id, role,
              for_environment, kind, confidence, detail, state, created_at)
            VALUES (?, 'uat/login', ?, 'env-copy', 'uat', 'env-suffix-name', 'medium', '', 'open', ?)`,
        )
        .run(repositoryId, featureId, at);
    };

    const featureEnvironments = (featureId: string) => ({
      holds: store.database
        .prepare("SELECT environment FROM feature_holds WHERE feature_id = ?")
        .all(featureId)
        .map((row) => row.environment),
      targets: store.database
        .prepare("SELECT environment FROM feature_target_environments WHERE feature_id = ?")
        .all(featureId)
        .map((row) => row.environment),
    });

    const copyEnvironments = (repositoryId: string) => ({
      member: store.database
        .prepare(
          "SELECT for_environment FROM feature_members WHERE repository_id = ? AND role = 'env-copy'",
        )
        .get(repositoryId)?.for_environment,
      suggestion: store.database
        .prepare("SELECT for_environment FROM grouping_suggestions WHERE repository_id = ?")
        .get(repositoryId)?.for_environment,
    });

    beforeEach(() => {
      otherWorkspaceId = insertWorkspace(store.database, "Mobile").id;
      backendId = addRepository("backend").id;
      portalId = addRepository("portal", otherWorkspaceId).id;
      // F-0001 is in the default workspace; F-0002 and F-0003, which has no members, in Mobile.
      insertFeature("F-0001", workspaceId);
      insertFeature("F-0002", otherWorkspaceId);
      insertFeature("F-0003", otherWorkspaceId);
    });

    it("keeps each workspace its own list, with the same names allowed in both", () => {
      replaceEnvironments(store.database, [{ name: "dev" }, { name: "prod" }], otherWorkspaceId);

      expect(listEnvironments(store.database).map(({ name }) => name)).toEqual([
        "dev",
        "uat",
        "master",
      ]);
      expect(listEnvironments(store.database, otherWorkspaceId)).toEqual([
        { workspaceId: otherWorkspaceId, name: "dev", order: 1 },
        { workspaceId: otherWorkspaceId, name: "prod", order: 2 },
      ]);
      expect(getRepository(store.database, portalId)?.environments).toEqual([
        { environment: "dev", branch: "dev" },
      ]);
      expect(getRepository(store.database, backendId)?.environments).toHaveLength(3);
    });

    it("renames in one workspace only, with its holds, targets, copies and suggestions", () => {
      insertMembers(backendId, "F-0001");
      insertMembers(portalId, "F-0002");

      expect(renameEnvironment(store.database, "uat", "staging", otherWorkspaceId)).toBe(true);

      expect(featureEnvironments("F-0002")).toEqual({ holds: ["staging"], targets: ["staging"] });
      // The stored workspace counts, so a feature without members follows too.
      expect(featureEnvironments("F-0003")).toEqual({ holds: ["staging"], targets: ["staging"] });
      expect(copyEnvironments(portalId)).toEqual({ member: "staging", suggestion: "staging" });
      expect(getRepository(store.database, portalId)?.environments[1]).toEqual({
        environment: "staging",
        branch: "uat",
      });
      expect(featureEnvironments("F-0001")).toEqual({ holds: ["uat"], targets: ["uat"] });
      expect(copyEnvironments(backendId)).toEqual({ member: "uat", suggestion: "uat" });
      expect(listEnvironments(store.database).map(({ name }) => name)).toContain("uat");
    });

    it("renames in the default workspace for its features only", () => {
      insertMembers(backendId, "F-0001");
      insertMembers(portalId, "F-0002");

      renameEnvironment(store.database, "uat", "qa");

      expect(featureEnvironments("F-0001")).toEqual({ holds: ["qa"], targets: ["qa"] });
      expect(copyEnvironments(backendId)).toEqual({ member: "qa", suggestion: "qa" });
      expect(featureEnvironments("F-0002")).toEqual({ holds: ["uat"], targets: ["uat"] });
      expect(featureEnvironments("F-0003")).toEqual({ holds: ["uat"], targets: ["uat"] });
      expect(copyEnvironments(portalId)).toEqual({ member: "uat", suggestion: "uat" });
    });

    it("keeps holds and targets with their feature when its members leave", () => {
      insertMembers(portalId, "F-0002");
      store.database.prepare("DELETE FROM feature_members WHERE feature_id = ?").run("F-0002");

      renameEnvironment(store.database, "uat", "staging", otherWorkspaceId);

      expect(featureEnvironments("F-0002")).toEqual({ holds: ["staging"], targets: ["staging"] });
    });

    it("forgets a removed environment in that workspace only, in one transaction", () => {
      insertMembers(backendId, "F-0001");
      insertMembers(portalId, "F-0002");

      replaceEnvironments(store.database, [{ name: "dev" }, { name: "master" }], otherWorkspaceId);

      expect(featureEnvironments("F-0002")).toEqual({ holds: [], targets: [] });
      expect(featureEnvironments("F-0003")).toEqual({ holds: [], targets: [] });
      expect(copyEnvironments(portalId)).toEqual({ member: null, suggestion: null });
      // A narrowed target list stays narrowed rather than widening to all.
      expect(
        store.database
          .prepare("SELECT targets_all_environments AS flag FROM features WHERE id = 'F-0002'")
          .get(),
      ).toEqual({ flag: 0 });
      expect(featureEnvironments("F-0001")).toEqual({ holds: ["uat"], targets: ["uat"] });
      expect(copyEnvironments(backendId)).toEqual({ member: "uat", suggestion: "uat" });
    });

    it("undoes the clean-up when the replace fails", () => {
      insertMembers(portalId, "F-0002");

      expect(() =>
        replaceEnvironments(store.database, [{ name: "dev" }, { name: "" }], otherWorkspaceId),
      ).toThrow(/CHECK constraint failed/u);

      expect(featureEnvironments("F-0002")).toEqual({ holds: ["uat"], targets: ["uat"] });
      expect(copyEnvironments(portalId)).toEqual({ member: "uat", suggestion: "uat" });
      expect(listEnvironments(store.database, otherWorkspaceId)).toHaveLength(3);
    });
  });
});
