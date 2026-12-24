import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ApplyDraftInput } from "@jarvis/core/tracker";

import { type FakeHttpServer, startFakeHttpServer } from "./__fixtures__/index.js";
import { workProfile } from "./__fixtures__/test-database.js";
import { createMemorySecretStore } from "./accounts/secret-store.js";
import { CommandError } from "./process/run-command.js";
import type { CommandRunner } from "./process/run-command.js";
import { TrackerService } from "./tracker-service.js";

const runner: CommandRunner = (command) =>
  Promise.reject(new CommandError(command, "not-found", `${command}: not found`));

describe("TrackerService.applyTrackerDrafts", { timeout: 30_000 }, () => {
  let dataDirectory: string;
  let server: FakeHttpServer;
  let service: TrackerService;
  let profileId: string;

  beforeEach(async () => {
    dataDirectory = await mkdtemp(join(tmpdir(), "tracker-apply-"));
    server = await startFakeHttpServer();
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore: createMemorySecretStore(),
      commandRunner: runner,
      githubBaseUrl: server.url,
      baseEnvironment: { PATH: process.env.PATH ?? "" },
    });
    profileId = (await service.addAccountProfile(workProfile)).id;
  });

  afterEach(async () => {
    await service.close();
    await server.close();
    await rm(dataDirectory, { recursive: true, force: true });
  });

  const repo = (
    name: string,
    mapping: { environment: string; branch: string }[] = [],
    existing = false,
  ): ApplyDraftInput["repos"][number] => ({
    owner: "acme",
    name,
    label: name,
    profileId,
    existing,
    mapping,
  });

  const newDraft = (overrides: Partial<ApplyDraftInput> = {}): ApplyDraftInput => ({
    workspaceId: null,
    name: "Payments",
    linkProjectKey: null,
    environments: ["dev", "uat", "prod"],
    repos: [],
    renames: [],
    ...overrides,
  });

  const repoById = async (id: string) => {
    const found = (await service.listRepositories()).find((entry) => entry.id === id);
    if (found === undefined) throw new Error(`no repository ${id}`);
    return found;
  };

  const envNames = async (workspaceId: string) =>
    (await service.listEnvironments(workspaceId)).map(({ name }) => name);

  it("new tracker: workspace, environments [dev,uat,prod] (no master left), link, repos and mapping stored", async () => {
    const [result] = await service.applyTrackerDrafts([
      newDraft({
        linkProjectKey: "github.com/acme/backend",
        repos: [
          repo("backend", [
            { environment: "dev", branch: "develop" },
            { environment: "prod", branch: "main" },
          ]),
        ],
      }),
    ]);
    expect(result?.ok).toBe(true);
    if (result?.ok !== true) return;
    expect(await envNames(result.workspaceId)).toEqual(["dev", "uat", "prod"]);
    const workspace = (await service.listWorkspaces()).find(({ id }) => id === result.workspaceId);
    expect(workspace?.name).toBe("Payments");
    expect(workspace?.projectKey).toBe("github.com/acme/backend");
    const stored = await repoById(result.repositoryIds[0] ?? "");
    expect(stored).toMatchObject({
      owner: "acme",
      name: "backend",
      workspaceId: result.workspaceId,
      accountProfileId: profileId,
    });
    expect(stored.environments).toEqual([
      { environment: "dev", branch: "develop" },
      { environment: "prod", branch: "main" },
    ]);
  });

  it("existing tracker: unmapped cell filled, mapped cell untouched without suggestion", async () => {
    const workspace = await service.createWorkspace("Existing");
    const added = await service.addRepository({
      owner: "acme",
      name: "api",
      label: "api",
      accountProfileId: profileId,
      workspaceId: workspace.id,
      environments: [{ environment: "dev", branch: "dev-original" }],
    });
    const [result] = await service.applyTrackerDrafts([
      {
        workspaceId: workspace.id,
        name: "Existing",
        linkProjectKey: null,
        environments: ["dev", "uat", "master", "prod"],
        repos: [
          repo(
            "api",
            [
              { environment: "dev", branch: "dev-overwrite" },
              { environment: "uat", branch: "uat-new" },
            ],
            true,
          ),
        ],
        renames: [],
      },
    ]);
    expect(result).toEqual({ ok: true, workspaceId: workspace.id, repositoryIds: [] });
    expect(await envNames(workspace.id)).toEqual(["dev", "uat", "master", "prod"]);
    const after = await repoById(added.id);
    expect(after.environments).toEqual(
      expect.arrayContaining([
        { environment: "dev", branch: "dev-original" },
        { environment: "uat", branch: "uat-new" },
      ]),
    );
    expect(after.environments).toHaveLength(2);
  });

  it("existing tracker: dropping an environment fails that draft only", async () => {
    const workspace = await service.createWorkspace("Existing");
    const results = await service.applyTrackerDrafts([
      {
        workspaceId: workspace.id,
        name: "Existing",
        linkProjectKey: null,
        environments: ["dev", "master"],
        repos: [],
        renames: [],
      },
      newDraft({ name: "Other" }),
    ]);
    expect(results[0]).toEqual({ ok: false, error: "Can't remove environments" });
    expect(results[1]?.ok).toBe(true);
    expect(await envNames(workspace.id)).toEqual(["dev", "uat", "master"]);
  });

  it("two drafts, second has a repo already tracked → first ok, second error, nothing of the second stored", async () => {
    const results = await service.applyTrackerDrafts([
      newDraft({ name: "First", repos: [repo("backend")] }),
      newDraft({ name: "Second", repos: [repo("fresh"), repo("backend")] }),
    ]);
    expect(results[0]?.ok).toBe(true);
    expect(results[1]).toEqual({
      ok: false,
      error: "Repository acme/backend is already tracked.",
    });
    expect((await service.listWorkspaces()).map(({ name }) => name)).not.toContain("Second");
    expect((await service.listRepositories()).map(({ name }) => name).sort()).toEqual(["backend"]);
  });

  it("same name twice (double Apply) → second fails with the name conflict, no duplicate", async () => {
    const first = await service.applyTrackerDrafts([newDraft()]);
    const second = await service.applyTrackerDrafts([newDraft()]);
    expect(first[0]?.ok).toBe(true);
    expect(second[0]).toEqual({ ok: false, error: 'A workspace named "Payments" already exists.' });
    expect((await service.listWorkspaces()).filter(({ name }) => name === "Payments")).toHaveLength(
      1,
    );
  });

  it("accepted rename applied", async () => {
    const workspace = await service.createWorkspace("Existing");
    const added = await service.addRepository({
      owner: "acme",
      name: "api",
      label: "api",
      accountProfileId: profileId,
      workspaceId: workspace.id,
      environments: [{ environment: "master", branch: "main" }],
    });
    const [result] = await service.applyTrackerDrafts([
      {
        workspaceId: workspace.id,
        name: "Existing",
        linkProjectKey: null,
        environments: ["dev", "uat", "prod"],
        repos: [],
        renames: [{ from: "master", to: "prod" }],
      },
    ]);
    expect(result?.ok).toBe(true);
    expect(await envNames(workspace.id)).toEqual(["dev", "uat", "prod"]);
    expect((await repoById(added.id)).environments).toEqual([
      { environment: "prod", branch: "main" },
    ]);
  });
});
