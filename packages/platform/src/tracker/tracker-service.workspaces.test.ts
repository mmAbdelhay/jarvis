import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { RepositoryInput } from "@jarvis/core/tracker";

import { workProfile } from "./__fixtures__/test-database.js";

import { ConflictError, NotFoundError, SettingsValidationError } from "@jarvis/core/tracker";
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
    service.close();
    await rm(dataDirectory, { recursive: true, force: true });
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

    // P1 part of PT's case; the full case returns in P2.
    it("covers every workspace for the sync status", async () => {
      const mobile = await service.createWorkspace("Mobile");
      const app = await addRepository("app", { workspaceId: mobile.id });
      const web = await addRepository("web");

      expect((await service.getAllSyncStatus()).map(({ repositoryId }) => repositoryId)).toEqual([
        web.id,
        app.id,
      ]);
      expect(await service.getSyncStatus()).toHaveLength(1);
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
