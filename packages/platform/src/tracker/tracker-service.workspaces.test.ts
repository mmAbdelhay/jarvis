import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { RepositoryInput } from "@jarvis/core/tracker";

import { workProfile } from "./__fixtures__/test-database.js";

import { ConflictError, NotFoundError, SettingsValidationError } from "@jarvis/core/tracker";
import { insertActionConflict } from "./settings/action-conflicts.js";
import { insertAction, insertPlan, transitionAction } from "./settings/actions.js";
import { openSuggestion } from "./settings/grouping-suggestions.js";
import { upsertTrackedBranches } from "./settings/tracked-branches.js";
import { openDatabase } from "./store/database.js";
import { TrackerService } from "./tracker-service.js";

describe("TrackerService workspaces", { timeout: 30_000 }, () => {
  let dataDirectory: string;
  let service: TrackerService;

  beforeEach(async () => {
    dataDirectory = await mkdtemp(join(tmpdir(), "tracker-service-"));
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
    });
  });

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      service?.close();
    } finally {
      await rm(dataDirectory, { recursive: true, force: true });
    }
  });

  const addRepository = async (name: string, overrides: Partial<RepositoryInput> = {}) => {
    const [existing] = await service.listAccountProfiles();
    const profile = existing ?? (await service.addAccountProfile(workProfile));
    return service.addRepository({
      owner: "acme",
      name,
      label: name,
      accountProfileId: profile.id,
      ...overrides,
    });
  };

  it("starts with Default, which is the default workspace", async () => {
    const workspaces = await service.listWorkspaces();
    const defaultId = await service.getDefaultWorkspaceId();

    expect(defaultId).not.toBe("");
    expect(workspaces).toEqual([{ id: defaultId, name: "Default" }]);
  });

  it("creates a workspace with a trimmed, unique name and its own environments", async () => {
    const mobile = await service.createWorkspace("  Mobile ");

    expect(mobile.name).toBe("Mobile");
    expect((await service.listWorkspaces())[1]).toEqual(mobile);
    expect((await service.listWorkspaces()).map(({ name }) => name)).toEqual(["Default", "Mobile"]);
    expect(await service.listEnvironments(mobile.id)).toEqual([
      { workspaceId: mobile.id, name: "dev", order: 1 },
      { workspaceId: mobile.id, name: "uat", order: 2 },
      { workspaceId: mobile.id, name: "master", order: 3 },
    ]);
    await expect(service.createWorkspace("mobile")).rejects.toThrow(ConflictError);
    await expect(service.createWorkspace("   ")).rejects.toThrow(SettingsValidationError);
  });

  it("renames a workspace, refusing a taken name and an unknown id", async () => {
    const defaultId = await service.getDefaultWorkspaceId();
    await service.createWorkspace("Mobile");

    expect(await service.renameWorkspace(defaultId, "Web")).toEqual({ id: defaultId, name: "Web" });
    expect(await service.renameWorkspace(defaultId, "web")).toEqual({ id: defaultId, name: "web" });
    await expect(service.renameWorkspace(defaultId, "MOBILE")).rejects.toThrow(ConflictError);
    await expect(service.renameWorkspace("missing", "Other")).rejects.toMatchObject({
      entity: "workspace",
      id: "missing",
    });
  });

  it("deletes only a workspace with no repos", async () => {
    const mobile = await service.createWorkspace("Mobile");
    const app = await addRepository("app", { workspaceId: mobile.id });

    await expect(service.deleteWorkspace(mobile.id)).rejects.toThrow(
      /still has 1 repository; remove them first/u,
    );
    await service.removeRepository(app.id);
    const web = await service.createWorkspace("Web");
    await service.deleteWorkspace(web.id);
    await service.deleteWorkspace(mobile.id);
    expect((await service.listWorkspaces()).map(({ name }) => name)).toEqual(["Default"]);
    await expect(service.listEnvironments(mobile.id)).rejects.toThrow(NotFoundError);
    await expect(service.deleteWorkspace("missing")).rejects.toThrow(NotFoundError);
    await expect(service.getWorkspaceContents("missing")).rejects.toThrow(NotFoundError);
  });

  it("never deletes the default workspace, even empty, but renames it", async () => {
    const defaultId = await service.getDefaultWorkspaceId();
    await service.createWorkspace("Mobile");

    await expect(service.deleteWorkspace(defaultId)).rejects.toThrow(
      /is the default workspace; it can be renamed but not deleted/u,
    );
    await service.renameWorkspace(defaultId, "Web");
    expect(await service.getDefaultWorkspaceId()).toBe(defaultId);
    expect((await service.listWorkspaces())[0]).toEqual({ id: defaultId, name: "Web" });
  });

  it("adds a repo to the default workspace or a given one, mapping that workspace", async () => {
    const mobile = await service.createWorkspace("Mobile");
    await service.updateEnvironments([{ name: "dev" }, { name: "beta" }], mobile.id);

    const backend = await addRepository("backend");
    const app = await addRepository("app", { workspaceId: mobile.id });

    expect(backend.workspaceId).toBe(await service.getDefaultWorkspaceId());
    expect(backend.environments.map(({ environment }) => environment)).toEqual([
      "dev",
      "uat",
      "master",
    ]);
    expect(app.workspaceId).toBe(mobile.id);
    expect(app.environments).toEqual([
      { environment: "dev", branch: "dev" },
      { environment: "beta", branch: "beta" },
    ]);
    await expect(addRepository("web", { workspaceId: "missing" })).rejects.toMatchObject({
      entity: "workspace",
    });
  });

  it("refuses a mapping to another workspace's environment", async () => {
    const mobile = await service.createWorkspace("Mobile");
    await service.updateEnvironments([{ name: "dev" }, { name: "beta" }], mobile.id);
    const backend = await addRepository("backend");

    const onAdd = service.addRepository({
      owner: "acme",
      name: "portal",
      label: "portal",
      accountProfileId: backend.accountProfileId,
      environments: [{ environment: "beta", branch: "beta" }],
    });
    await expect(onAdd).rejects.toMatchObject({ field: "environments.0.environment" });
    await expect(
      service.setRepositoryEnvironments(backend.id, [{ environment: "beta", branch: "beta" }]),
    ).rejects.toThrow(SettingsValidationError);
    expect((await service.findRepository("backend")).environments).toEqual(backend.environments);
  });

  it("edits one workspace's environments at a time", async () => {
    const mobile = await service.createWorkspace("Mobile");
    const backend = await addRepository("backend");
    const app = await addRepository("app", { workspaceId: mobile.id });

    await service.renameEnvironment("uat", "staging", mobile.id);
    await service.updateEnvironments([{ name: "dev" }, { name: "master" }]);

    expect((await service.listEnvironments()).map(({ name }) => name)).toEqual(["dev", "master"]);
    expect((await service.listEnvironments(mobile.id)).map(({ name }) => name)).toEqual([
      "dev",
      "staging",
      "master",
    ]);
    expect((await service.findRepository(app.label)).environments).toEqual([
      { environment: "dev", branch: "dev" },
      { environment: "staging", branch: "uat" },
      { environment: "master", branch: "master" },
    ]);
    expect((await service.findRepository("backend")).environments).toEqual([
      { environment: "dev", branch: "dev" },
      { environment: "master", branch: "master" },
    ]);
    expect(backend.workspaceId).not.toBe(mobile.id);
    await expect(service.listEnvironments("missing")).rejects.toThrow(NotFoundError);
    await expect(service.renameEnvironment("qa", "x", mobile.id)).rejects.toMatchObject({
      entity: "environment",
    });
  });

  describe("a feature's workspace", () => {
    const at = new Date("2026-11-16T10:00:00.000Z");

    // Records the branch as tracked, as a sync would, through a second connection to the store.
    const track = (repositoryId: string, branch = "feature/login"): void => {
      const database = openDatabase(dataDirectory);
      try {
        upsertTrackedBranches(
          database,
          repositoryId,
          [{ name: branch, headSha: "a".repeat(40), forkPoint: { action: "keep" } }],
          at,
        );
      } finally {
        database.close();
      }
    };

    const newFeature = async (members: string[], workspaceId?: string) =>
      (
        await service.createFeature({
          title: "Login",
          kind: "feature",
          members: members.map((member) => ({ member })),
          ...(workspaceId === undefined ? {} : { workspaceId }),
        })
      ).id;

    it("is the named workspace, else the first member's, else the default one", async () => {
      const mobile = await service.createWorkspace("Mobile");
      const app = await addRepository("app", { workspaceId: mobile.id });
      track(app.id);
      const defaultWorkspace = (await service.listWorkspaces())[0];

      expect(await service.getFeatureWorkspace(await newFeature([]))).toEqual(defaultWorkspace);
      expect(await service.getFeatureWorkspace(await newFeature(["app:feature/login"]))).toEqual(
        mobile,
      );
      expect(await service.getFeatureWorkspace(await newFeature([], mobile.id))).toEqual(mobile);
      await expect(newFeature([], "missing")).rejects.toThrow(NotFoundError);
      await expect(service.getFeatureWorkspace("F-0099")).rejects.toThrow(NotFoundError);
    });

    it("refuses members from two workspaces, making nothing", async () => {
      const mobile = await service.createWorkspace("Mobile");
      const app = await addRepository("app", { workspaceId: mobile.id });
      const web = await addRepository("web");
      track(app.id);
      track(web.id);

      await expect(newFeature(["app:feature/login", "web:feature/login"])).rejects.toThrow(
        ConflictError,
      );
      await expect(newFeature(["web:feature/login"], mobile.id)).rejects.toThrow(
        /a feature keeps to one workspace/u,
      );
      expect(await service.listFeatures()).toEqual([]);
      const featureId = await newFeature(["app:feature/login"]);
      await expect(service.link("web:feature/login", featureId, "main")).rejects.toThrow(
        ConflictError,
      );
      expect((await service.getFeatureWorkspace(featureId)).id).toBe(mobile.id);
    });

    it("refuses accepting a suggestion that would cross workspaces", async () => {
      const mobile = await service.createWorkspace("Mobile");
      const app = await addRepository("app", { workspaceId: mobile.id });
      const web = await addRepository("web");
      track(app.id);
      track(web.id);
      const featureId = await newFeature(["app:feature/login"]);
      // Grouping never stores one like it now; written straight to the store, as an older run might have.
      const database = openDatabase(dataDirectory);
      let suggestionId: number;
      try {
        const opened = openSuggestion(
          database,
          {
            repositoryId: web.id,
            branchName: "feature/login",
            target: { type: "feature", featureId },
            role: "main",
            kind: "same-pr-title",
            confidence: "medium",
            detail: "same title",
          },
          at,
        );
        if (opened.outcome !== "opened") {
          throw new Error("Expected the suggestion to open");
        }
        suggestionId = opened.suggestion.id;
      } finally {
        database.close();
      }

      await expect(service.acceptSuggestion(suggestionId)).rejects.toThrow(
        /a feature keeps to one workspace/u,
      );
      expect((await service.getFeature(featureId)).members).toHaveLength(1);
    });

    it("checks targets against the feature's own workspace", async () => {
      const mobile = await service.createWorkspace("Mobile");
      await service.updateEnvironments([{ name: "dev" }, { name: "beta" }], mobile.id);
      const featureId = await newFeature([], mobile.id);

      expect(
        (await service.updateFeature(featureId, { targetEnvironments: ["beta"] }))
          .targetEnvironments,
      ).toEqual(["beta"]);
      await expect(
        service.updateFeature(featureId, { targetEnvironments: ["uat"] }),
      ).rejects.toMatchObject({ field: "targetEnvironments.0" });
    });

    it("sets and releases holds on the feature's own workspace's environments", async () => {
      const mobile = await service.createWorkspace("Mobile");
      await service.updateEnvironments([{ name: "dev" }, { name: "beta" }], mobile.id);
      const featureId = await newFeature([], mobile.id);
      const defaultFeatureId = await newFeature([]);

      const held = await service.setHold(featureId, "beta", "after QA");
      expect(held.holds.map(({ environment }) => environment)).toEqual(["beta"]);
      await expect(service.setHold(featureId, "uat")).rejects.toMatchObject({
        entity: "environment",
        id: "uat",
      });
      await expect(service.setHold(defaultFeatureId, "beta")).rejects.toMatchObject({
        entity: "environment",
      });
      const released = await service.releaseHold(featureId, "beta");
      expect(released.released).toBe(true);
      expect(released.feature.holds).toEqual([]);
      await expect(service.releaseHold(featureId, "dev")).resolves.toMatchObject({
        released: false,
      });
      await expect(service.releaseHold(featureId, "uat")).rejects.toMatchObject({
        entity: "environment",
      });
    });

    it("resolves a read's workspace: the one named, else the repo's, else the default", async () => {
      const mobile = await service.createWorkspace("Mobile");
      await addRepository("app", { workspaceId: mobile.id });
      await addRepository("web");
      const defaultWorkspace = (await service.listWorkspaces())[0];

      expect(await service.resolveWorkspace()).toEqual(defaultWorkspace);
      expect(await service.resolveWorkspace({ workspace: "mobile" })).toEqual(mobile);
      expect(await service.resolveWorkspace({ workspace: mobile.id })).toEqual(mobile);
      expect(await service.resolveWorkspace({ repo: "app" })).toEqual(mobile);
      await expect(service.resolveWorkspace({ workspace: "Mobile", repo: "web" })).rejects.toThrow(
        SettingsValidationError,
      );
      await expect(service.resolveWorkspace({ workspace: "Nope" })).rejects.toMatchObject({
        entity: "workspace",
      });
    });

    it("lists one workspace's repos when asked, and every repo otherwise", async () => {
      const mobile = await service.createWorkspace("Mobile");
      await addRepository("app", { workspaceId: mobile.id });
      await addRepository("web");

      expect((await service.listRepositories()).map(({ label }) => label)).toEqual(["app", "web"]);
      expect((await service.listRepositories("Mobile")).map(({ label }) => label)).toEqual(["app"]);
      expect(await service.listRepositories(mobile.id)).toHaveLength(1);
      await expect(service.listRepositories("Nope")).rejects.toThrow(NotFoundError);
    });

    it("narrows a bare branch name to one workspace's repos, never a global reference", async () => {
      const mobile = await service.createWorkspace("Mobile");
      const app = await addRepository("app", { workspaceId: mobile.id });
      const web = await addRepository("web");
      track(app.id);
      track(web.id);
      const featureId = await newFeature(["web:feature/login"]);

      const everywhere = await service.findFeature("feature/login");
      expect(everywhere.branches).toHaveLength(2);
      const inMobile = await service.findFeature("feature/login", { workspace: "Mobile" });
      expect(inMobile.branches).toEqual([
        { repositoryId: app.id, branchName: "feature/login", featureId: null },
      ]);
      expect(inMobile.features).toEqual([]);
      // Feature ids are global, so naming one in another workspace still finds it.
      const byId = await service.findFeature(featureId, { workspace: "Mobile" });
      expect(byId.features.map(({ id }) => id)).toEqual([featureId]);
      await expect(service.findFeature("feature/login", { workspace: "Nope" })).rejects.toThrow(
        NotFoundError,
      );
    });

    // Plans and actions as an earlier run would have stored them, through a second connection.
    // Plans and actions as an earlier run would have stored them, through a second connection.
    const storePlan = (database: DatabaseSync, planId: string, featureId: string): void => {
      insertPlan(database, {
        planId,
        kind: "test-noop",
        target: { featureId },
        state: "planned",
        steps: [],
        accounts: [],
        expectedConflicts: [],
        guard: [],
        refused: false,
        needsGuardOverride: false,
        preconditions: [],
        requestedBy: { type: "user" },
        createdAt: at.toISOString(),
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    };
    const storeAction = (database: DatabaseSync, actionId: string, planId: string): void => {
      insertAction(database, {
        actionId,
        planId,
        kind: "test-noop",
        state: "awaiting-approval",
        requestedBy: { type: "user" },
        confirmedBy: { type: "user" },
        approvedBy: null,
        needsGuardOverride: false,
        guardOverriddenAt: null,
        createdAt: at.toISOString(),
        updatedAt: at.toISOString(),
        approvalExpiresAt: "2099-01-01T00:00:00.000Z",
        decidedAt: null,
        startedAt: null,
        finishedAt: null,
        outcome: null,
        prePushShas: [],
        error: null,
      });
    };
    const withStore = <Result>(work: (database: DatabaseSync) => Result): Result => {
      const database = openDatabase(dataDirectory);
      try {
        return work(database);
      } finally {
        database.close();
      }
    };
    const rowCount = (sql: string, ...values: string[]): number =>
      withStore((database) => Number(database.prepare(sql).get(...values)?.count));

    it("deletes a workspace with its features and every row hanging off them, keeping history", async () => {
      const mobile = await service.createWorkspace("Mobile");
      const app = await addRepository("app", { workspaceId: mobile.id });
      const web = await addRepository("web");
      track(app.id);
      track(web.id, "feature/cart");
      track(web.id, "feature/other");
      const kept = await newFeature(["web:feature/cart"]);
      const login = await newFeature(["app:feature/login"]);
      const merged = await newFeature([], mobile.id);
      await service.setHold(login, "dev", "after QA");
      await service.updateFeature(merged, { targetEnvironments: ["uat"] });
      const actionsBefore = await service.listActions();
      const activityBefore = await service.listActivity();
      // A merged-away feature, a waiting action naming one, and rows in another workspace's repo
      // that point at a Mobile feature: they outlive the repo removal, so only the delete takes them.
      withStore((database) => {
        database.prepare("UPDATE features SET merged_into = ? WHERE id = ?").run(login, merged);
        storePlan(database, "plan-login", login);
        storeAction(database, "action-login", "plan-login");
        database
          .prepare(
            "INSERT INTO feature_extra_repositories (feature_id, repository_id) VALUES (?, ?)",
          )
          .run(login, web.id);
        database
          .prepare(
            "INSERT INTO manual_unlinks (repository_id, branch_name, feature_id, created_at) VALUES (?, ?, ?, ?)",
          )
          .run(web.id, "feature/cart", login, at.toISOString());
        database
          .prepare(
            `INSERT INTO link_evidence (feature_id, repository_id, branch_name, source, kind, confidence, detail, created_at)
              VALUES (?, ?, 'feature/other', 'auto', 'same-pr-title', 'medium', 'same title', ?)`,
          )
          .run(login, web.id, at.toISOString());
        const opened = openSuggestion(
          database,
          {
            repositoryId: web.id,
            branchName: "feature/other",
            target: { type: "feature", featureId: login },
            role: "main",
            kind: "same-pr-title",
            confidence: "medium",
            detail: "same title",
          },
          at,
        );
        expect(opened.outcome).toBe("opened");
      });

      // The merged-away feature isn't counted: the screens never show it.
      expect(await service.getWorkspaceContents(mobile.id)).toEqual({
        repositories: 1,
        features: 1,
      });
      await service.removeRepository(app.id);
      // An action still waiting names a Mobile feature, so the delete waits for it.
      await expect(service.deleteWorkspace(mobile.id)).rejects.toThrow(
        /named by 1 plan, action or conflict still open/u,
      );
      await service.rejectAction("action-login");
      const sideRows = (): number[] =>
        [
          "feature_extra_repositories",
          "manual_unlinks",
          "link_evidence WHERE branch_name = 'feature/other'",
          "grouping_suggestions WHERE target_feature_id IS NOT NULL",
          "feature_holds",
          "feature_target_environments",
        ].map((table) => rowCount(`SELECT count(*) AS count FROM ${table}`));
      // Each kind is there right up to the delete.
      expect(sideRows()).toEqual([1, 1, 1, 1, 1, 1]);
      await service.deleteWorkspace(mobile.id);

      expect(sideRows()).toEqual([0, 0, 0, 0, 0, 0]);
      await expect(service.getFeature(login)).rejects.toThrow(NotFoundError);
      await expect(service.getFeature(merged)).rejects.toThrow(NotFoundError);
      expect((await service.getFeature(kept)).members).toHaveLength(1);
      expect(rowCount("SELECT count(*) AS count FROM features")).toBe(1);
      expect(
        rowCount("SELECT count(*) AS count FROM environments WHERE workspace_id = ?", mobile.id),
      ).toBe(0);
      // History names the deleted features by id only, so every row of it stays.
      expect(await service.listActions()).toHaveLength(actionsBefore.length + 1);
      expect((await service.getPlan("plan-login")).target).toEqual({ featureId: login });
      expect((await service.listActivity()).length).toBeGreaterThan(activityBefore.length);
      // Feature ids are never reused.
      expect(await newFeature([])).not.toBe(merged);
    });

    it("refuses the delete while a plan or an open conflict names one of its features", async () => {
      const mobile = await service.createWorkspace("Mobile");
      const kept = await newFeature([]);
      const login = await newFeature([], mobile.id);
      withStore((database) => {
        storePlan(database, "plan-open", login);
      });

      await expect(service.deleteWorkspace(mobile.id)).rejects.toThrow(ConflictError);
      withStore((database) => {
        database.prepare("UPDATE action_plans SET state = 'expired' WHERE id = 'plan-open'").run();
        // A running action of another feature whose conflict names a Mobile one.
        storePlan(database, "plan-copy", kept);
        storeAction(database, "action-copy", "plan-copy");
        transitionAction(
          database,
          "action-copy",
          "awaiting-approval",
          "approved",
          at.toISOString(),
          {
            approvedBy: "user",
          },
        );
        transitionAction(database, "action-copy", "approved", "running", at.toISOString());
        insertActionConflict(database, {
          actionId: "action-copy",
          repositoryId: "repo-x",
          featureId: login,
          environment: "dev",
          environmentBranch: "dev",
          environmentSha: "a".repeat(40),
          copyBranch: "feature/login--dev",
          copySha: null,
          sourceBranch: "feature/login",
          conflictSha: "b".repeat(40),
          conflictingFiles: [],
          remainingPicks: [],
          details: {},
          worktreePath: "/tmp/kept-worktree",
          worktreeHead: "c".repeat(40),
          worktreeFingerprint: "fingerprint",
          createdAt: at.toISOString(),
        });
      });

      await expect(service.deleteWorkspace(mobile.id)).rejects.toThrow(
        /named by 1 plan, action or conflict still open/u,
      );
      expect((await service.listWorkspaces()).map(({ name }) => name)).toEqual([
        "Default",
        "Mobile",
      ]);
    });

    it("covers every workspace for the sync status and the attention counts", async () => {
      const mobile = await service.createWorkspace("Mobile");
      const app = await addRepository("app", { workspaceId: mobile.id });
      const web = await addRepository("web");
      // A feature with no branches needs attention.
      await newFeature([], mobile.id);

      expect((await service.getAllSyncStatus()).map(({ repositoryId }) => repositoryId)).toEqual([
        web.id,
        app.id,
      ]);
      expect(await service.getSyncStatus()).toHaveLength(1);
      expect(await service.countNeedsAttention()).toEqual([
        { workspaceId: await service.getDefaultWorkspaceId(), count: 0 },
        { workspaceId: mobile.id, count: 1 },
      ]);
    });

    it("syncs only one workspace's repos when asked", async () => {
      const mobile = await service.createWorkspace("Mobile");
      const empty = await service.createWorkspace("Empty");
      const app = await addRepository("app", { workspaceId: mobile.id });
      await addRepository("web");

      // Both repos are disabled, so each run is a skip with no network.
      const runs = await service.syncAllRepositories({ workspace: "Mobile" });
      expect(runs.map(({ repositoryId }) => repositoryId)).toEqual([app.id]);
      expect(await service.syncAllRepositories({ workspace: empty.id })).toEqual([]);
      await expect(service.syncAllRepositories({ workspace: "Nope" })).rejects.toThrow(
        NotFoundError,
      );
    });
  });
});
