import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo, startFakeHttpServer } from "../__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "../__fixtures__/index.js";
import type {
  NeedsAttentionItem,
  Repository,
  RepositorySyncRun,
  Workspace,
} from "@jarvis/core/tracker";

import { createMemorySecretStore } from "../accounts/secret-store.js";
import { NotFoundError, SettingsValidationError } from "@jarvis/core/tracker";
import { runGit } from "../git/run.js";
import { openSuggestion } from "../settings/grouping-suggestions.js";
import { setRepositoryEnabled } from "../settings/repositories.js";
import { openDatabase } from "../store/database.js";
import { TrackerService } from "../tracker-service.js";
import {
  createFakeGitHubRepository,
  type FakeGitHubRepository,
} from "../__fixtures__/fake-github-repository.js";
import { workProfile } from "../__fixtures__/test-database.js";

// Spec 025 step 2: grouping, status, the reads and actions per workspace. Two workspaces with the
// same environment names mapped to other branches: Default's `web` maps dev, uat and master to
// branches of those names; Mobile's `app` maps them to develop, staging and main, and Mobile has a
// `beta` between dev and uat. Real git on fixture repos, GitHub from a fake: no network.

const CASE_TIMEOUT = 120_000;
const TOKEN = "ghp_workspacesScenarioToken1234567890";
const NOW = new Date("2026-01-10T12:00:00.000Z");
const PULL_TIME = "2026-01-05T00:00:00Z";

describe("workspaces", { timeout: CASE_TIMEOUT }, () => {
  let webFixture: FixtureRepo;
  let appFixture: FixtureRepo;
  let webLoginTip: string;
  let appLoginTip: string;
  let root: string;
  let dataDirectory: string;
  let server: FakeHttpServer;
  let appGitHub: FakeGitHubRepository;
  let service: TrackerService;
  let mobile: Workspace;
  let web: Repository;
  let app: Repository;
  /** web's sync, then app's: the second grouping run sees both repos. */
  let syncRuns: RepositorySyncRun[];

  const remoteOf = (name: string) => join(root, "remotes", `acme-${name}.git`);

  const featureOf = async (reference: string): Promise<string> => {
    const [feature] = (await service.findFeature(reference)).features;
    if (feature === undefined) {
      throw new Error(`No feature for ${reference}`);
    }
    return feature.id;
  };

  const openService = (keepStatusSnapshot = false) =>
    TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore: createMemorySecretStore(),
      githubBaseUrl: server.url,
      keepStatusSnapshot,
      testing: { mirrorRemoteUrl: ({ name }) => remoteOf(name), now: () => NOW },
    });

  // Every repo a list item names, and every repo its cleanup branches are in.
  const repositoriesOf = (items: readonly NeedsAttentionItem[]): Set<string> =>
    new Set(
      items.flatMap((item) => [
        ...(item.repositoryId === null ? [] : [item.repositoryId]),
        ...(item.kind === "cleanup" ? item.branches.map(({ repositoryId }) => repositoryId) : []),
      ]),
    );

  beforeAll(async () => {
    const w = await createFixtureRepo();
    webFixture = w;
    await w.commit("initial", { "README.md": "web\n" });
    await w.branch("dev");
    await w.checkout("master");
    await w.branch("uat");
    await w.checkout("master");
    await w.branch("feature/login");
    webLoginTip = await w.commit("Login page", { "login.txt": "web\n" });
    await w.checkout("master");
    await w.branch("feature/spare");
    await w.commit("Spare web work", { "spare.txt": "web\n" });
    await w.checkout("master");
    await w.branch("old/web");
    await w.commit("Old web work", { "old.txt": "web\n" });
    for (const environment of ["dev", "uat", "master"]) {
      await w.checkout(environment);
      await w.merge("old/web", "Merge old/web");
    }
    await w.checkout("dev");
    await w.merge("feature/login", "Merge feature/login");
    await w.checkout("master");

    const a = await createFixtureRepo({ initialBranch: "main" });
    appFixture = a;
    await a.commit("initial", { "README.md": "app\n" });
    for (const environment of ["develop", "beta", "staging"]) {
      await a.branch(environment);
      await a.checkout("main");
    }
    await a.branch("feature/login");
    appLoginTip = await a.commit("Login screen", { "login.txt": "app\n" });
    await a.checkout("main");
    await a.branch("feature/spare");
    await a.commit("Spare app work", { "spare.txt": "app\n" });
    await a.checkout("main");
    await a.branch("old/app");
    await a.commit("Old app work", { "old.txt": "app\n" });
    for (const environment of ["develop", "beta", "staging", "main"]) {
      await a.checkout(environment);
      await a.merge("old/app", "Merge old/app");
    }
    // Straight to production: in master, missing from dev, beta and uat.
    await a.checkout("main");
    await a.branch("fix/crash");
    await a.commit("Fix a crash", { "crash.txt": "app\n" });
    await a.checkout("main");
    await a.merge("fix/crash", "Merge fix/crash");
    await a.checkout("develop");
    await a.merge("feature/login", "Merge feature/login");
    // From develop, not merged anywhere: a direct PR into develop sends it.
    await a.branch("feature/pay");
    await a.commit("Pay screen", { "pay.txt": "app\n" });
    await a.checkout("main");
  }, CASE_TIMEOUT);

  afterAll(async () => {
    await webFixture.dispose();
    await appFixture.dispose();
  }, CASE_TIMEOUT);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tracker-workspaces-"));
    dataDirectory = join(root, "data");
    await mkdir(join(root, "remotes"));
    await runGit(["clone", "--quiet", "--bare", "--", webFixture.dir, remoteOf("web")]);
    await runGit(["clone", "--quiet", "--bare", "--", appFixture.dir, remoteOf("app")]);
    server = await startFakeHttpServer();
    const webGitHub = await createFakeGitHubRepository("acme", "web", server);
    appGitHub = await createFakeGitHubRepository("acme", "app", server);
    // web's PR links app's: a strong cross-repo rule that would join them in one workspace.
    appGitHub.setPull({
      number: 5,
      title: "Login screen",
      headRef: "feature/login",
      headSha: appLoginTip,
      baseRef: "develop",
      createdAt: PULL_TIME,
      updatedAt: PULL_TIME,
    });
    webGitHub.setPull({
      number: 7,
      title: "Login page",
      body: "Pairs with https://github.com/acme/app/pull/5",
      headRef: "feature/login",
      headSha: webLoginTip,
      baseRef: "dev",
      createdAt: PULL_TIME,
      updatedAt: PULL_TIME,
    });
    service = await openService(true);
    const profile = await service.addAccountProfile({ ...workProfile, tokenSource: "keychain" });
    await service.setProfileToken(profile.id, TOKEN);
    mobile = await service.createWorkspace("Mobile");
    await service.updateEnvironments(
      [{ name: "dev" }, { name: "beta" }, { name: "uat" }, { name: "master" }],
      mobile.id,
    );
    web = await service.addRepository({
      owner: "acme",
      name: "web",
      label: "web",
      accountProfileId: profile.id,
    });
    const added = await service.addRepository({
      owner: "acme",
      name: "app",
      label: "app",
      accountProfileId: profile.id,
      workspaceId: mobile.id,
    });
    app = await service.setRepositoryEnvironments(added.id, [
      { environment: "dev", branch: "develop" },
      { environment: "beta", branch: "beta" },
      { environment: "uat", branch: "staging" },
      { environment: "master", branch: "main" },
    ]);
    // Enabling goes through an access check, which needs ssh; set it through a second connection.
    const database = openDatabase(dataDirectory);
    try {
      setRepositoryEnabled(database, web.id, true);
      setRepositoryEnabled(database, app.id, true);
    } finally {
      database.close();
    }
    syncRuns = [];
    for (const repository of [web, app]) {
      // One at a time, as the app syncs.
      const synced = await service.syncRepository(repository.id);
      expect(synced.outcome).toBe("synced");
      syncRuns.push(synced);
    }
  }, CASE_TIMEOUT);

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      await service?.waitForRunningActions();
      service?.close();
      await server?.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, CASE_TIMEOUT);

  it("groups each workspace on its own: a strong cross-repo link never joins or refuses across", async () => {
    const webLogin = await featureOf("web:feature/login");
    const appLogin = await featureOf("app:feature/login");

    // The link is stored, so `cross-repo-pr-link` had its input; it was never planned across.
    expect(
      (await service.listPullRequests(web.id)).find(({ number }) => number === 7)?.links,
    ).toEqual([{ owner: "acme", repo: "app", number: 5 }]);
    expect(syncRuns[1]?.grouping).toMatchObject({
      outcome: "grouped",
      counts: { merged: 0, refused: 0, suggested: 0 },
    });
    expect(appLogin).not.toBe(webLogin);
    expect((await service.getFeature(webLogin)).evidence.map(({ kind }) => kind)).not.toContain(
      "cross-repo-pr-link",
    );
    expect((await service.getFeature(webLogin)).workspaceId).toBe(
      await service.getDefaultWorkspaceId(),
    );
    expect((await service.getFeature(appLogin)).workspaceId).toBe(mobile.id);
    // Every feature keeps to one workspace's repos.
    const features = [
      ...(await service.listFeatures()),
      ...(await service.listFeatures({ workspace: mobile.id })),
    ];
    for (const feature of features) {
      const expected = feature.workspaceId === mobile.id ? app.id : web.id;
      expect(feature.repositoryIds).toEqual([expected]);
    }
    expect(await service.listSuggestions()).toEqual([]);
    expect(await service.listSuggestions({ workspace: "Mobile" })).toEqual([]);
    // A second run plans nothing new.
    const again = await service.syncRepository(app.id);
    expect(again.grouping?.outcome).toBe("grouped");
    expect(again.grouping).toMatchObject({
      counts: { created: 0, placed: 0, merged: 0, refused: 0, suggested: 0 },
    });
  });

  it("reads each feature with its own workspace’s environments and branches", async () => {
    const webLogin = await featureOf("web:feature/login");
    const appLogin = await featureOf("app:feature/login");

    // Feature reads work across workspaces: an id is global.
    const webStatus = await service.getFeatureStatus(webLogin);
    const appStatus = await service.getFeatureStatus(appLogin);

    expect(webStatus.feature.workspaceId).not.toBe(mobile.id);
    expect(appStatus.feature.workspaceId).toBe(mobile.id);
    expect(webStatus.status.environments.map(({ environment }) => environment)).toEqual([
      "dev",
      "uat",
      "master",
    ]);
    expect(
      appStatus.status.environments.map(({ environment, status }) => [environment, status]),
    ).toEqual([
      ["dev", "in"],
      ["beta", "missing"],
      ["uat", "missing"],
      ["master", "missing"],
    ]);
    expect(
      webStatus.status.environments.map(({ environment, status }) => [environment, status]),
    ).toEqual([
      ["dev", "in"],
      ["uat", "missing"],
      ["master", "missing"],
    ]);
    expect((await service.findFeature("feature/login")).features.map(({ id }) => id)).toEqual(
      expect.arrayContaining([webLogin, appLogin]),
    );
  });

  it("filters the matrix by workspace, by id or name, and defaults to the default one", async () => {
    const rows = await service.getMatrix();
    const mobileRows = await service.getMatrix({ workspace: "mobile" });

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(({ feature }) => feature.repositoryIds.includes(web.id))).toBe(true);
    expect(mobileRows.length).toBeGreaterThan(0);
    expect(mobileRows.every(({ feature }) => feature.workspaceId === mobile.id)).toBe(true);
    expect(
      mobileRows.every(
        ({ status }) =>
          status?.environments.map(({ environment }) => environment).join() ===
          "dev,beta,uat,master",
      ),
    ).toBe(true);
    expect(await service.getMatrix({ workspace: mobile.id })).toEqual(mobileRows);
    // A repo names its own workspace; with another one named it's refused.
    expect(await service.getMatrix({ repo: "app" })).toEqual(mobileRows);
    await expect(service.getMatrix({ repo: "app", workspace: "Default" })).rejects.toMatchObject({
      name: "SettingsValidationError",
      field: "repo",
    });
    await expect(service.getMatrix({ workspace: "Nowhere" })).rejects.toMatchObject({
      entity: "workspace",
    });
  });

  it("scopes attention, unassigned, cleanup and sync status to one workspace", async () => {
    await service.unlink("web:feature/spare", await featureOf("web:feature/spare"));
    await service.unlink("app:feature/spare", await featureOf("app:feature/spare"));

    const attention = await service.listNeedsAttention();
    const mobileAttention = await service.listNeedsAttention({ workspace: "Mobile" });
    expect([...repositoriesOf(attention)]).toEqual([web.id]);
    expect([...repositoriesOf(mobileAttention)]).toEqual([app.id]);
    // Mobile's promotion order has beta between dev and uat, so its gap there is seen.
    const crash = await featureOf("app:fix/crash");
    expect(
      mobileAttention
        .filter((item) => item.kind === "promotion-gap" && item.featureId === crash)
        .map(({ environment }) => environment),
    ).toEqual(["dev", "beta", "uat"]);

    expect((await service.listUnassigned()).map(({ branch }) => branch.repositoryId)).toEqual([
      web.id,
    ]);
    expect(
      (await service.listUnassigned({ workspace: "Mobile" })).map(({ branch }) => branch.name),
    ).toEqual(["feature/spare"]);

    expect((await service.listCleanup()).map(({ branchName }) => branchName)).toEqual(["old/web"]);
    expect(
      (await service.listCleanup({ workspace: "Mobile" })).map(({ branchName }) => branchName),
    ).toEqual(["old/app"]);
    expect(
      (await service.listCleanup({ repo: "app" })).map(({ branchName }) => branchName),
    ).toEqual(["old/app"]);
    await expect(service.listCleanup({ repo: "app", workspace: "Default" })).rejects.toThrow(
      SettingsValidationError,
    );
    await expect(service.listCleanup({ repo: "nope" })).rejects.toThrow(NotFoundError);

    expect((await service.getSyncStatus()).map(({ repositoryId }) => repositoryId)).toEqual([
      web.id,
    ]);
    expect(
      (await service.getSyncStatus({ workspace: mobile.id })).map(
        ({ repositoryId }) => repositoryId,
      ),
    ).toEqual([app.id]);
  });

  it("compares only a workspace’s own environments and features", async () => {
    const webLogin = await featureOf("web:feature/login");
    const appLogin = await featureOf("app:feature/login");

    const comparison = await service.compareEnvironments("dev", "uat");
    const mobileComparison = await service.compareEnvironments("dev", "beta", {
      workspace: "Mobile",
    });

    expect(comparison.inANotB.map(({ feature }) => feature.id)).toEqual([webLogin]);
    expect(mobileComparison.inANotB.map(({ feature }) => feature.id)).toEqual([appLogin]);
    // beta is Mobile's: the default workspace has none.
    await expect(service.compareEnvironments("dev", "beta")).rejects.toMatchObject({
      entity: "environment",
    });
    // A repo alone names its workspace.
    expect(await service.compareEnvironments("dev", "beta", { repo: "app" })).toEqual(
      mobileComparison,
    );
  });

  it("lists a repo’s suggestions in its own workspace when no workspace is named", async () => {
    const database = openDatabase(dataDirectory);
    try {
      for (const [repositoryId, featureReference] of [
        [web.id, "web:feature/login"],
        [app.id, "app:feature/login"],
      ] as const) {
        const featureId = await featureOf(featureReference);
        openSuggestion(
          database,
          {
            repositoryId,
            branchName: "feature/spare",
            target: { type: "feature", featureId },
            role: "main",
            kind: "same-pr-title",
            confidence: "medium",
            detail: "same title",
          },
          NOW,
        );
      }
    } finally {
      database.close();
    }

    const ownerOf = (suggestions: ReadonlyArray<{ repositoryId: string }>) =>
      suggestions.map(({ repositoryId }) => repositoryId);
    expect(ownerOf(await service.listSuggestions())).toEqual([web.id]);
    expect(ownerOf(await service.listSuggestions({ repo: "app" }))).toEqual([app.id]);
    expect(ownerOf(await service.listSuggestions({ workspace: "Mobile" }))).toEqual([app.id]);
    await expect(service.listSuggestions({ repo: "app", workspace: "Default" })).rejects.toThrow(
      SettingsValidationError,
    );
  });

  it("sends a feature of the second workspace through its own environment branches", async () => {
    const pay = await featureOf("app:feature/pay");
    const webLogin = await featureOf("web:feature/login");

    const toBeta = await service.planAction("send-to-environment", {
      feature: pay,
      environment: "beta",
    });
    expect(toBeta.preconditions).toEqual(
      expect.arrayContaining([expect.objectContaining({ repositoryId: app.id, branch: "beta" })]),
    );
    // The default workspace has no beta.
    await expect(
      service.planAction("send-to-environment", { feature: webLogin, environment: "beta" }),
    ).rejects.toMatchObject({ entity: "environment" });

    const made = await service.planAction("send-to-environment", {
      feature: pay,
      environment: "dev",
    });
    expect(made.steps).toEqual([
      expect.objectContaining({ kind: "open-pr", repositoryId: app.id, branch: "feature/pay" }),
    ]);
    expect(made.preconditions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ repositoryId: app.id, branch: "develop" }),
      ]),
    );
    const started = await service.confirmPlan(made.planId, { by: "user" });
    await service.waitForRunningActions();

    expect(await service.getAction(started.actionId)).toMatchObject({ state: "succeeded" });
    expect(appGitHub.createdPulls).toEqual([
      expect.objectContaining({ headRef: "feature/pay", baseRef: "develop" }),
    ]);
  });

  it("fits the stored matrix snapshot to each feature’s own workspace’s environments", async () => {
    // Runs status, which saves the snapshot.
    await service.getMatrix();
    await service.updateEnvironments([{ name: "dev" }, { name: "master" }]);
    // A fresh service shows the snapshot without running status.
    service.close();
    service = await openService(true);

    const snapshot = await service.getMatrixSnapshot();
    const mobileSnapshot = await service.getMatrixSnapshot({ workspace: "Mobile" });

    const cellsOf = (
      rows: ReadonlyArray<{ status: { environments: Array<{ environment: string }> } | null }>,
    ) =>
      new Set(
        rows.map(({ status }) => status?.environments.map(({ environment }) => environment).join()),
      );
    expect(snapshot?.rows.length).toBeGreaterThan(0);
    expect(cellsOf(snapshot?.rows ?? [])).toEqual(new Set(["dev,master"]));
    expect(mobileSnapshot?.rows.length).toBeGreaterThan(0);
    expect(mobileSnapshot?.rows.every(({ feature }) => feature.workspaceId === mobile.id)).toBe(
      true,
    );
    // Mobile kept its uat: only the default workspace lost one.
    expect(cellsOf(mobileSnapshot?.rows ?? [])).toEqual(new Set(["dev,beta,uat,master"]));
  });
});
