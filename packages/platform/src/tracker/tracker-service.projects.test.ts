import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ConflictError,
  ProjectTrackerExistsError,
  RepositoryTrackedError,
  SettingsValidationError,
} from "@jarvis/core/tracker";

import { workProfile } from "./__fixtures__/test-database.js";
import { TrackerService } from "./tracker-service.js";

describe("TrackerService project trackers", { timeout: 30_000 }, () => {
  let dataDirectory: string;
  let service: TrackerService;

  beforeEach(async () => {
    dataDirectory = await mkdtemp(join(tmpdir(), "tracker-service-"));
    service = await TrackerService.open({ platform: process.platform, dataDirectory });
  });

  afterEach(async () => {
    try {
      service?.close();
    } finally {
      await rm(dataDirectory, { recursive: true, force: true });
    }
  });

  const addProfile = (sshHost: string, label = sshHost) =>
    service.addAccountProfile({
      ...workProfile,
      label,
      githubLogin: `login-${label}`,
      sshHost,
      myIdentities: [`login-${label}`],
    });
  const setUp = (projectKey: string, projectName = "api", profileId?: string) =>
    service.setUpProjectTracker({
      projectKey,
      projectName,
      ...(profileId === undefined ? {} : { profileId }),
    });
  const field = async (work: Promise<unknown>): Promise<string | undefined> => {
    const error = await work.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(SettingsValidationError);
    return (error as SettingsValidationError).field;
  };

  it("sets up a tracker named after the project, linked, with its repo and no branches yet", async () => {
    await addProfile("github-work");

    const { workspace, repository } = await setUp("github.com/acme/api");

    expect(workspace).toMatchObject({ name: "api", projectKey: "github.com/acme/api" });
    expect((await service.listEnvironments(workspace.id)).map(({ name }) => name)).toEqual([
      "dev",
      "uat",
      "master",
    ]);
    expect(repository).toMatchObject({
      owner: "acme",
      name: "api",
      label: "api",
      workspaceId: workspace.id,
      enabled: false,
      environments: [],
    });
  });

  it("refuses an owner GitHub wouldn't accept, creating nothing", async () => {
    await addProfile("github-work");

    expect(await field(setUp("github.com/my.org/api"))).toBe("projectKey");
    expect(await service.listWorkspaces()).toHaveLength(1);
    expect(await service.listRepositories()).toHaveLength(0);
  });

  it("falls back to owner/name for a taken label", async () => {
    const profile = await addProfile("github-work");
    await service.addRepository({
      owner: "other",
      name: "thing",
      label: "api",
      accountProfileId: profile.id,
    });

    const { repository } = await setUp("github.com/acme/api");

    expect(repository.label).toBe("acme/api");
  });

  it("picks the alias's profile, and needs a profileId for github.com with two profiles", async () => {
    await addProfile("github-work");
    const personal = await addProfile("github-personal");

    const { repository } = await setUp("github-work/acme/api");
    expect(repository.accountProfileId).not.toBe(personal.id);
    expect(await field(setUp("github.com/acme/other"))).toBe("profileId");
    const explicit = await setUp("github.com/acme/other", "other", personal.id);
    expect(explicit.repository.accountProfileId).toBe(personal.id);
  });

  it("asks for a profile when there is none", async () => {
    expect(await field(setUp("github.com/acme/api"))).toBe("profileId");
  });

  it("refuses a non-GitHub origin and creates nothing", async () => {
    await addProfile("github-work");

    expect(await field(setUp("gitlab.com/acme/api"))).toBe("projectKey");
    expect(await field(setUp("gitlab.com/g/s/api"))).toBe("projectKey");
    expect(await service.listWorkspaces()).toHaveLength(1);
  });

  it("pins the key's shape at the schema", async () => {
    await addProfile("github-work");

    expect(await field(setUp("acme/api"))).toBe("projectKey");
    expect(await field(setUp("GitHub.com/acme/api"))).toBe("projectKey");
    expect(
      await field(
        service.linkWorkspaceProject(await service.getDefaultWorkspaceId(), "GitHub.com/acme/api"),
      ),
    ).toBe("projectKey");
    // github-work/acme/api parses and is accepted through the alias.
    await expect(setUp("github-work/acme/api")).resolves.toBeDefined();
  });

  it("refuses a repo already tracked, naming the tracker", async () => {
    const profile = await addProfile("github-work");
    const shop = await service.createWorkspace("Shop");
    await service.addRepository({
      owner: "acme",
      name: "api",
      label: "shop-api",
      accountProfileId: profile.id,
      workspaceId: shop.id,
    });

    const error = await setUp("github.com/acme/api").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RepositoryTrackedError);
    expect(error).toMatchObject({ workspaceId: shop.id, workspaceName: "Shop" });
    expect(await service.listWorkspaces()).toHaveLength(2);
  });

  it("suffixes a taken name", async () => {
    await addProfile("github-work");
    await service.createWorkspace("API");

    const { workspace } = await setUp("github.com/acme/api");

    expect(workspace.name).toBe("api (2)");
  });

  it("makes one tracker for two set-ups at once", async () => {
    await addProfile("github-work");

    const [a, b] = await Promise.allSettled([
      setUp("github.com/acme/api"),
      setUp("github.com/acme/api"),
    ]);

    const fulfilled = [a, b].filter((result) => result.status === "fulfilled");
    const rejected = [a, b].filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = (rejected[0] as PromiseRejectedResult).reason;
    expect(reason).toBeInstanceOf(ProjectTrackerExistsError);
    expect(reason.workspaceId).toBe(
      (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof setUp>>>).value.workspace
        .id,
    );
    expect((await service.listWorkspaces()).map(({ name }) => name)).toEqual(["Default", "api"]);
  });

  it("links and unlinks Default, refuses a key held elsewhere, and keeps Default undeletable", async () => {
    const defaultId = await service.getDefaultWorkspaceId();
    const other = await service.createWorkspace("Other");

    const linked = await service.linkWorkspaceProject(defaultId, "github.com/acme/api");
    expect(linked.projectKey).toBe("github.com/acme/api");
    expect((await service.linkWorkspaceProject(defaultId, "github.com/acme/api")).projectKey).toBe(
      "github.com/acme/api",
    );
    await expect(service.linkWorkspaceProject(other.id, "github.com/acme/api")).rejects.toThrow(
      ProjectTrackerExistsError,
    );
    const unlinked = await service.linkWorkspaceProject(defaultId, null);
    expect(unlinked.projectKey).toBeUndefined();
    await expect(service.deleteWorkspace(defaultId)).rejects.toThrow(ConflictError);
  });
});
