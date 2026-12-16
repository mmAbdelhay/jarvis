import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createFixtureRepo, startFakeHttpServer } from "./__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "./__fixtures__/index.js";
import type { EnvironmentStatus, MatrixRow, Repository } from "@jarvis/core/tracker";

import {
  createFakeGitHubRepository,
  type FakeGitHubRepository,
} from "./__fixtures__/fake-github-repository.js";
import { workProfile } from "./__fixtures__/test-database.js";

import { createMemorySecretStore } from "./accounts/secret-store.js";
import { ConflictError, NotFoundError, SettingsValidationError } from "@jarvis/core/tracker";
import { runGit } from "./git/run.js";
import { archiveFeature } from "./settings/features.js";
import { openSuggestion } from "./settings/grouping-suggestions.js";
import { setRepositoryEnabled } from "./settings/repositories.js";
import { openDatabase } from "./store/database.js";
import { createSyncScheduler } from "@jarvis/core/tracker";
import { TrackerService } from "./tracker-service.js";

// Counts status runs and lets a test fail one or act between its reads and the service's write.
const status = vi.hoisted(() => ({
  calls: 0,
  before: undefined as (() => void | Promise<void>) | undefined,
  after: undefined as ((database: DatabaseSync) => void) | undefined,
}));

// Lets a test act right after grouping has written.
const grouping = vi.hoisted(() => ({
  after: undefined as (() => void | Promise<void>) | undefined,
}));

// Lets a test hold a sync mid-tracking, inside its mirror lock.
const tracking = vi.hoisted(() => ({
  before: undefined as (() => Promise<void>) | undefined,
}));

vi.mock("./identity/branch-tracking.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./identity/branch-tracking.js")>();
  return {
    ...actual,
    trackRepositoryBranches: async (
      request: Parameters<typeof actual.trackRepositoryBranches>[0],
    ) => {
      await tracking.before?.();
      return actual.trackRepositoryBranches(request);
    },
  };
});

vi.mock("./status/run-status.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./status/run-status.js")>();
  return {
    ...actual,
    runStatus: async (request: Parameters<typeof actual.runStatus>[0]) => {
      status.calls += 1;
      await status.before?.();
      const result = await actual.runStatus(request);
      status.after?.(request.database);
      return result;
    },
  };
});

vi.mock("./grouping/run-grouping.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./grouping/run-grouping.js")>();
  return {
    ...actual,
    runGrouping: async (request: Parameters<typeof actual.runGrouping>[0]) => {
      const result = await actual.runGrouping(request);
      await grouping.after?.();
      return result;
    },
  };
});

const TOKEN = "ghp_statusServiceToken1234567890";
// Fixture commits are dated 2026-01-01, so by then everything is idle past the 14-day threshold.
const START = new Date("2026-06-30T12:00:00.000Z");
const LATER = new Date("2026-07-10T12:00:00.000Z");
const UPDATED = "2026-06-20T00:00:00Z";
const CANCELLED = "The sync was stopped before it finished; the next sync picks up from here.";

interface Workspace {
  root: string;
  server: FakeHttpServer;
  backend: FakeGitHubRepository;
  service: TrackerService;
  dataDirectory: string;
  remote: string;
  clock: { now: Date };
}

describe("TrackerService status", { timeout: 60_000 }, () => {
  let fixture: FixtureRepo;
  const shas = new Map<string, string>();

  const commitOn = (message: string) => fixture.commit(message, { [`${message}.txt`]: message });

  beforeAll(async () => {
    fixture = await createFixtureRepo({ initialBranch: "dev" });
    await commitOn("R");
    await fixture.git(["branch", "uat"]);
    await fixture.git(["branch", "master"]);
    await fixture.branch("feature/shipped");
    await commitOn("S1");
    await fixture.checkout("dev");
    await fixture.branch("feature/wallet");
    await commitOn("W1");
    shas.set("W2", await commitOn("W2"));
    await fixture.checkout("master");
    await fixture.branch("hotfix/rounding");
    await commitOn("H1");
    // What the environment branches become once the work lands; moved into place by `land`.
    for (const environment of ["dev", "uat", "master"]) {
      await fixture.checkout(environment);
      await fixture.branch(`landed/${environment}`);
      shas.set(`landed/${environment}`, await fixture.merge("feature/shipped"));
    }
    shas.set("landed/master", await fixture.merge("hotfix/rounding"));
    await fixture.checkout("feature/shipped");
    await fixture.branch("later/shipped");
    shas.set("later/shipped", await commitOn("S2"));
    await fixture.checkout("dev");
    // New work a test pushes mid-sync, for grouping to make a feature of.
    await fixture.branch("feature/fresh");
    shas.set("feature/fresh", await commitOn("F1"));
    await fixture.checkout("dev");
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  const openWorkspace = async (): Promise<Workspace> => {
    const root = await mkdtemp(join(tmpdir(), "tracker-service-status-"));
    // A step that throws leaves no folder behind: the caller never gets the root to remove.
    let server: FakeHttpServer | undefined;
    let service: TrackerService | undefined;
    try {
      const dataDirectory = join(root, "data");
      await mkdir(join(root, "remotes"));
      const remote = join(root, "remotes", "acme-backend.git");
      await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
      for (const name of [
        "landed/dev",
        "landed/uat",
        "landed/master",
        "later/shipped",
        "feature/fresh",
      ]) {
        await runGit(["update-ref", "-d", `refs/heads/${name}`], { cwd: remote });
      }
      server = await startFakeHttpServer();
      const backend = await createFakeGitHubRepository("acme", "backend", server);
      backend.setPull({
        number: 7,
        title: "Wallet limits",
        state: "open",
        headRef: "feature/wallet",
        headSha: shas.get("W2") ?? "",
        baseRef: "dev",
        updatedAt: UPDATED,
      });
      const clock = { now: START };
      service = await TrackerService.open({
        platform: process.platform,
        dataDirectory,
        secretStore: createMemorySecretStore(),
        githubBaseUrl: server.url,
        testing: { mirrorRemoteUrl: () => remote, now: () => clock.now },
      });
      const profileId = (
        await service.addAccountProfile({ ...workProfile, tokenSource: "keychain" })
      ).id;
      await service.setProfileToken(profileId, TOKEN);
      const repository = await service.addRepository({
        owner: "acme",
        name: "backend",
        label: "backend",
        accountProfileId: profileId,
      });
      const database = openDatabase(dataDirectory);
      try {
        setRepositoryEnabled(database, repository.id, true);
      } finally {
        database.close();
      }
      return { root, server, backend, service, dataDirectory, remote, clock };
    } catch (error) {
      try {
        service?.close();
        await server?.close();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
      throw error;
    }
  };

  const closeWorkspace = async (workspace: Workspace | undefined) => {
    if (workspace === undefined) {
      return; // openWorkspace threw, and removed its own folder before it did.
    }
    try {
      workspace.service.close();
      await workspace.server.close();
    } finally {
      await rm(workspace.root, { recursive: true, force: true });
    }
  };

  /** Merges the shipped branch everywhere and the hotfix into master, as on GitHub. */
  const land = async ({ remote }: Workspace) => {
    for (const environment of ["dev", "uat", "master"]) {
      await runGit(
        ["update-ref", `refs/heads/${environment}`, shas.get(`landed/${environment}`) ?? ""],
        { cwd: remote },
      );
    }
  };

  const resetStatus = () => {
    status.calls = 0;
    status.before = undefined;
    status.after = undefined;
    grouping.after = undefined;
    tracking.before = undefined;
  };

  const rowOf = (rows: readonly MatrixRow[], id: string) =>
    rows.find((row) => row.feature.id === id);

  const featureOf = async (service: TrackerService, member: string): Promise<string> =>
    (await service.getFeature(member)).id;

  const cells = (row: { environments: ReadonlyArray<{ environment: string; status: string }> }) =>
    Object.fromEntries(row.environments.map((each) => [each.environment, each.status]));

  describe("in syncs", () => {
    let workspace: Workspace;
    let service: TrackerService;
    let repository: Repository;

    beforeEach(async () => {
      resetStatus();
      workspace = await openWorkspace();
      service = workspace.service;
      repository = await service.findRepository("backend");
      await service.syncAllRepositories();
      await land(workspace);
      resetStatus();
    });

    afterEach(async () => {
      resetStatus();
      await closeWorkspace(workspace);
    });

    it("runs once after every repo has synced, reports its part, and marks finished work done", async () => {
      const runs = await service.syncAllRepositories();

      expect(status.calls).toBe(1);
      const [run] = runs;
      expect(run?.outcome).toBe("synced");
      expect(run?.status?.outcome).toBe("computed");
      expect(run?.status?.counts).toMatchObject({
        done: 1,
        reopened: 0,
        refused: 0,
        unreadable: 0,
      });
      expect(run?.status?.counts?.features).toBeGreaterThanOrEqual(3);
      const shipped = await service.getFeature("backend:feature/shipped");
      expect(shipped).toMatchObject({ state: "done", doneAt: START.toISOString() });
      expect((await service.getFeature("backend:feature/wallet")).state).toBe("active");
      expect((await service.getFeature("backend:hotfix/rounding")).state).toBe("active");
    });

    it("runs after a single repo sync too", async () => {
      const run = await service.syncRepository(repository.id);

      expect(status.calls).toBe(1);
      expect(run.status).toMatchObject({ outcome: "computed", counts: { done: 1 } });
      expect((await service.getFeature("backend:feature/shipped")).state).toBe("done");
    });

    it("a status failure does not fail the sync, and shows in the sync status until one succeeds", async () => {
      status.before = () => {
        throw new Error("status broke");
      };

      const [run] = await service.syncAllRepositories();

      expect(run?.outcome).toBe("synced");
      expect(run?.grouping?.outcome).toBe("grouped");
      expect(run?.status).toEqual({ outcome: "failed", message: "status broke" });
      expect(run?.message).toBeUndefined();
      expect((await service.getSyncStatus(repository.id)).statusProblem).toEqual({
        message: "status broke",
        at: START.toISOString(),
      });
      expect((await service.getFeature("backend:feature/shipped")).state).toBe("active");

      status.before = undefined;
      expect((await service.syncRepository(repository.id)).status?.outcome).toBe("computed");
      expect((await service.getSyncStatus(repository.id)).statusProblem).toBeUndefined();
    });

    it("is skipped when the run was cancelled", async () => {
      const controller = new AbortController();
      controller.abort();

      const [run] = await service.syncAllRepositories({ signal: controller.signal });

      expect(status.calls).toBe(0);
      expect(run?.status).toEqual({ outcome: "skipped", message: CANCELLED });
    });

    it("reopens on a new commit, keeping archived features as they are", async () => {
      await service.syncAllRepositories();
      const shipped = await featureOf(service, "backend:feature/shipped");
      const hotfix = await featureOf(service, "backend:hotfix/rounding");
      await service.archiveFeature(hotfix);
      await runGit(["update-ref", "refs/heads/feature/shipped", shas.get("later/shipped") ?? ""], {
        cwd: workspace.remote,
      });

      const [run] = await service.syncAllRepositories();

      expect(run?.status?.counts).toMatchObject({ done: 0, reopened: 1 });
      expect(await service.getFeature(shipped)).toMatchObject({ state: "active", doneAt: null });
      expect((await service.getFeature(hotfix)).state).toBe("archived");
    });

    it("reopens on activity newer than when it became done", async () => {
      await service.syncAllRepositories();
      workspace.clock.now = LATER;
      workspace.backend.setPull({
        number: 12,
        title: "Follow-up",
        state: "closed",
        headRef: "feature/shipped",
        headSha: shas.get("landed/dev") ?? "",
        baseRef: "dev",
        createdAt: "2026-07-08T00:00:00Z",
        closedAt: "2026-07-09T00:00:00Z",
        updatedAt: "2026-07-09T00:00:00Z",
      });

      const [run] = await service.syncAllRepositories();

      expect(run?.status?.counts).toMatchObject({ reopened: 1 });
      expect(await service.getFeature("backend:feature/shipped")).toMatchObject({
        state: "active",
        doneAt: null,
      });
    });

    it("reopens on work in flight: an open PR from a member", async () => {
      await service.syncAllRepositories();
      workspace.backend.setPull({
        number: 13,
        title: "More",
        state: "open",
        headRef: "feature/shipped",
        headSha: shas.get("landed/dev") ?? "",
        baseRef: "uat",
        updatedAt: "2026-06-29T00:00:00Z",
      });

      await service.syncAllRepositories();

      expect((await service.getFeature("backend:feature/shipped")).state).toBe("active");
    });

    it("writes nothing for a feature archived or changed between the run and the write", async () => {
      status.after = (database) => {
        const id = String(
          database
            .prepare(`SELECT feature_id FROM feature_members WHERE branch_name = 'feature/shipped'`)
            .get()?.feature_id,
        );
        archiveFeature(database, id, START);
      };

      const [run] = await service.syncAllRepositories();

      expect(run?.status?.counts).toMatchObject({ done: 0, refused: 1 });
      expect(await service.getFeature("backend:feature/shipped")).toMatchObject({
        state: "archived",
        doneAt: null,
      });
    });

    it("refuses every change when members changed during the run", async () => {
      const shipped = await featureOf(service, "backend:feature/shipped");
      let linking: Promise<unknown> | undefined;
      // The wallet branch has an open PR, so with it the shipped feature isn't finished.
      status.after = () => {
        linking = service.link("backend:feature/wallet", shipped, "main");
      };

      const [run] = await service.syncAllRepositories();
      await linking;

      expect(run?.status?.counts).toMatchObject({ done: 0, refused: 1 });
      expect(await service.getFeature(shipped)).toMatchObject({ state: "active", doneAt: null });
      expect(
        (await service.getFeature(shipped)).members.map(({ branchName }) => branchName),
      ).toEqual(expect.arrayContaining(["feature/shipped", "feature/wallet"]));
    });

    it("refuses every change while another sync holds its mirror lock, and the next run applies them", async () => {
      let release: () => void = () => undefined;
      let other: Promise<Awaited<ReturnType<TrackerService["syncRepository"]>>> | undefined;
      // Between grouping and status, a second sync fetches (moving the generation) and stops
      // mid-tracking: tracking writes outside `#run`, so nothing moves it again until the lock goes.
      grouping.after = async () => {
        grouping.after = undefined;
        await new Promise<void>((entered) => {
          tracking.before = () => {
            tracking.before = undefined;
            entered();
            return new Promise<void>((resume) => {
              release = resume;
            });
          };
          other = service.syncRepository(repository.id);
        });
      };

      const [run] = await service.syncAllRepositories();

      expect(run?.status?.counts).toMatchObject({ done: 0, refused: 1 });
      expect((await service.getFeature("backend:feature/shipped")).state).toBe("active");

      release();
      const next = await other;

      expect(next?.status?.counts).toMatchObject({ done: 1, refused: 0 });
      expect((await service.getFeature("backend:feature/shipped")).state).toBe("done");
    });

    it("writes nothing when cancelled after the run, before the write", async () => {
      const controller = new AbortController();
      status.after = () => {
        controller.abort();
      };

      const [run] = await service.syncAllRepositories({ signal: controller.signal });

      expect(run?.status).toEqual({ outcome: "skipped", message: CANCELLED });
      expect(await service.getFeature("backend:feature/shipped")).toMatchObject({
        state: "active",
        doneAt: null,
      });
    });

    it("a read issued during a sync finds the features its grouping created", async () => {
      let second: Promise<unknown> | undefined;
      let during:
        | Promise<[Awaited<ReturnType<TrackerService["getFeatureStatus"]>>, MatrixRow[]]>
        | undefined;
      // During the first sync's status run: a second sync fetches new work, and a read queued now
      // keeps a status from after that fetch but before the second sync's grouping.
      status.before = async () => {
        status.before = undefined;
        await runGit(["update-ref", "refs/heads/feature/fresh", shas.get("feature/fresh") ?? ""], {
          cwd: workspace.remote,
        });
        second = service.syncRepository(repository.id);
        void service.getMatrix();
        await service.syncAllMirrors();
        grouping.after = () => {
          grouping.after = undefined;
          during = Promise.all([
            service.getFeatureStatus("backend:feature/fresh"),
            service.getMatrix(),
          ]);
        };
      };

      await service.syncAllRepositories();
      await second;
      expect(during).toBeDefined();
      const [report, rows] = (await during) ?? [];

      const fresh = report?.feature.id ?? "";
      expect(report?.feature.members.map(({ branchName }) => branchName)).toEqual([
        "feature/fresh",
      ]);
      expect(report?.status.featureId).toBe(fresh);
      expect(rowOf(rows ?? [], fresh)?.status?.featureId).toBe(fresh);
    });

    it("reads after a sync that changed states run status again and show the new states", async () => {
      const [done] = await service.syncAllRepositories();
      expect(done?.status?.counts).toMatchObject({ done: 1 });
      const shipped = await featureOf(service, "backend:feature/shipped");
      const afterDone = status.calls;

      expect(rowOf(await service.getMatrix(), shipped)?.feature.state).toBe("done");
      expect((await service.listCleanup()).map(({ branchName }) => branchName)).toContain(
        "feature/shipped",
      );
      expect(status.calls).toBe(afterDone + 1);

      await runGit(["update-ref", "refs/heads/feature/shipped", shas.get("later/shipped") ?? ""], {
        cwd: workspace.remote,
      });
      const [reopened] = await service.syncAllRepositories();
      expect(reopened?.status?.counts).toMatchObject({ reopened: 1 });
      const afterReopen = status.calls;

      const row = rowOf(await service.getMatrix(), shipped);
      expect(row?.feature.state).toBe("active");
      expect(cells(row?.status ?? { environments: [] }).dev).toBe("partial");
      await service.listNeedsAttention();
      // A reopened feature short of its targets is unfinished work, not stale.
      expect((await service.listCleanup()).map(({ branchName }) => branchName)).not.toContain(
        "feature/shipped",
      );
      expect(status.calls).toBe(afterReopen + 1);
    });

    it("reopens on activity newer than when it became done, though older than the threshold", async () => {
      await service.syncAllRepositories();
      workspace.clock.now = new Date("2026-08-01T12:00:00.000Z");
      workspace.backend.setPull({
        number: 14,
        title: "Follow-up",
        state: "closed",
        headRef: "feature/shipped",
        headSha: shas.get("landed/dev") ?? "",
        baseRef: "dev",
        createdAt: "2026-07-04T00:00:00Z",
        closedAt: "2026-07-05T00:00:00Z",
        updatedAt: "2026-07-05T00:00:00Z",
      });

      const [run] = await service.syncAllRepositories();

      expect(run?.status?.counts).toMatchObject({ reopened: 1 });
      expect((await service.getFeature("backend:feature/shipped")).state).toBe("active");
    });

    it("raising doneAfterDays alone reopens nothing", async () => {
      await service.syncAllRepositories();
      await service.updateSettings({ doneAfterDays: 365 });

      const [run] = await service.syncAllRepositories();

      expect(run?.status?.counts).toMatchObject({ done: 0, reopened: 0 });
      expect(await service.getFeature("backend:feature/shipped")).toMatchObject({
        state: "done",
        doneAt: START.toISOString(),
      });
    });

    it("runs once per scheduler cycle", async () => {
      const scheduler = createSyncScheduler({
        service,
        timer: { set: () => 0, clear: () => undefined },
      });
      scheduler.start();

      const cycle = await scheduler.requestRefresh();
      await scheduler.stop();

      expect(cycle.outcome).toBe("completed");
      expect(status.calls).toBe(1);
    });
  });

  describe("reads", () => {
    let workspace: Workspace;
    let service: TrackerService;
    let wallet: string;
    let shipped: string;
    let hotfix: string;

    beforeAll(async () => {
      resetStatus();
      workspace = await openWorkspace();
      service = workspace.service;
      await service.syncAllRepositories();
      await land(workspace);
      await service.syncAllRepositories();
      wallet = await featureOf(service, "backend:feature/wallet");
      shipped = await featureOf(service, "backend:feature/shipped");
      hotfix = await featureOf(service, "backend:hotfix/rounding");
      workspace.backend.takeRequests();
    });

    afterAll(async () => {
      resetStatus();
      await closeWorkspace(workspace);
    });

    beforeEach(() => {
      resetStatus();
    });

    afterEach(() => {
      // Reads and local writes never call GitHub.
      expect(workspace.backend.takeRequests()).toEqual([]);
    });

    it("gives a matrix row per feature, done ones included, archived ones only on request", async () => {
      const rows = await service.getMatrix();

      const ids = rows.map((row) => row.feature.id);
      expect(ids).toEqual(expect.arrayContaining([wallet, shipped, hotfix]));
      expect(rowOf(rows, shipped)?.feature.state).toBe("done");
      expect(cells(rowOf(rows, shipped)?.status ?? { environments: [] })).toEqual({
        dev: "in",
        uat: "in",
        master: "in",
      });
      expect(cells(rowOf(rows, wallet)?.status ?? { environments: [] })).toEqual({
        dev: "pr-open",
        uat: "missing",
        master: "missing",
      });
      expect(cells(rowOf(rows, hotfix)?.status ?? { environments: [] })).toEqual({
        dev: "missing",
        uat: "missing",
        master: "in",
      });
    });

    it("gives each matrix row its members’ latest activity: here the tip commit, newer than the PR", async () => {
      const tipTime = async (branch: string) =>
        new Date(
          await runGit(["log", "-1", "--format=%cI", branch], { cwd: workspace.remote }),
        ).toISOString();

      const rows = await service.getMatrix();

      // Wallet's open PR was created in 2020, before its tip commit.
      expect(rowOf(rows, wallet)?.lastActivityAt).toBe(await tipTime("feature/wallet"));
      expect(rowOf(rows, hotfix)?.lastActivityAt).toBe(await tipTime("hotfix/rounding"));
    });

    it.each<[string, Parameters<TrackerService["getMatrix"]>[0], () => string[]]>([
      ["kind", { kind: "hotfix" }, () => [hotfix]],
      ["state", { state: "done" }, () => [shipped]],
      ["environment status", { status: "pr-open" }, () => [wallet]],
      ["text", { text: "WALLET" }, () => [wallet]],
    ])("filters by %s", async (_label, filter, expected) => {
      const rows = await service.getMatrix(filter);
      const ids = rows.map((row) => row.feature.id);
      for (const id of expected()) {
        expect(ids).toContain(id);
      }
      for (const id of [wallet, shipped, hotfix].filter((each) => !expected().includes(each))) {
        expect(ids).not.toContain(id);
      }
    });

    it("filters by repo, rejecting an unknown one", async () => {
      expect((await service.getMatrix({ repo: "acme/backend" })).length).toBeGreaterThan(2);
      await expect(service.getMatrix({ repo: "nope" })).rejects.toBeInstanceOf(NotFoundError);
    });

    it("rejects an invalid filter", async () => {
      await expect(
        service.getMatrix({ status: "nowhere" as EnvironmentStatus }),
      ).rejects.toBeInstanceOf(SettingsValidationError);
      await expect(service.getMatrix({ colour: "red" } as never)).rejects.toBeInstanceOf(
        SettingsValidationError,
      );
    });

    it("gives one feature’s status with its stacks and drift, by any reference", async () => {
      const report = await service.getFeatureStatus("backend:feature/wallet");

      expect(report.feature.id).toBe(wallet);
      expect(report.status.featureId).toBe(wallet);
      expect(report.stackTrees).toEqual([]);
      expect(report.copyDrift).toEqual([]);
      const dev = report.status.environments.find((each) => each.environment === "dev");
      expect(dev?.repositories[0]?.pullRequests.map(({ number }) => number)).toEqual([7]);
    });

    it("rejects an unknown feature", async () => {
      await expect(service.getFeatureStatus("F-9999")).rejects.toBeInstanceOf(NotFoundError);
      await expect(service.getFeatureStatus("  ")).rejects.toBeInstanceOf(SettingsValidationError);
    });

    it("lists needs attention and cleanup, cleanup by repo", async () => {
      const attention = await service.listNeedsAttention();
      expect(attention.some((item) => item.featureId === hotfix)).toBe(true);
      expect(attention.map(({ rank }) => rank)).toEqual(
        attention.map(({ rank }) => rank).toSorted((first, second) => first - second),
      );

      const cleanup = await service.listCleanup();
      expect(cleanup.map(({ branchName }) => branchName)).toContain("feature/shipped");
      expect(await service.listCleanup({ repo: "backend" })).toEqual(cleanup);
      await expect(service.listCleanup({ repo: "nope" })).rejects.toBeInstanceOf(NotFoundError);
    });

    it("compares two environments from the kept status, with no new status run", async () => {
      await service.getMatrix();
      resetStatus();

      const result = await service.compareEnvironments("uat", "master");

      expect(status.calls).toBe(0);
      expect(result).toMatchObject({ environmentA: "uat", environmentB: "master" });
      expect(result.inANotB).toEqual([]);
      // The hotfix is in master only; wallet is in neither and shipped in both, so neither shows.
      expect(result.inBNotA.map(({ feature }) => feature.id)).toEqual([hotfix]);
      expect(result.inBNotA[0]).toMatchObject({
        cellA: { environment: "uat", status: "missing" },
        cellB: { environment: "master", status: "in" },
      });
      const swapped = await service.compareEnvironments("master", "uat");
      expect(swapped.inANotB.map(({ feature }) => feature.id)).toEqual([hotfix]);
      expect(swapped.inANotB[0]?.cellA).toEqual(result.inBNotA[0]?.cellB);
      expect(
        (await service.compareEnvironments("uat", "master", { kind: "feature" })).inBNotA,
      ).toEqual([]);
    });

    it("reflects a local hold in the next compare, and its release", async () => {
      const sides = async () => {
        const result = await service.compareEnvironments("master", "uat");
        return {
          gaps: result.inANotB.map(({ feature }) => feature.id),
          setAside: result.heldOrNotTargeted.map(({ feature, side }) => [feature.id, side]),
        };
      };
      expect(await sides()).toEqual({ gaps: [hotfix], setAside: [] });

      await service.setHold(hotfix, "uat");
      expect(await sides()).toEqual({ gaps: [], setAside: [[hotfix, "b"]] });

      await service.releaseHold(hotfix, "uat");
      expect(await sides()).toEqual({ gaps: [hotfix], setAside: [] });
    });

    it("rejects a compare of one environment with itself, an unknown one or a bad filter", async () => {
      await expect(service.compareEnvironments("uat", "uat")).rejects.toMatchObject({
        field: "environmentB",
      });
      await expect(service.compareEnvironments("uat", "uat")).rejects.toBeInstanceOf(
        SettingsValidationError,
      );
      await expect(service.compareEnvironments("uat", "qa")).rejects.toMatchObject({
        entity: "environment",
        id: "qa",
      });
      await expect(service.compareEnvironments("", "uat")).rejects.toBeInstanceOf(
        SettingsValidationError,
      );
      await expect(
        service.compareEnvironments("uat", "master", { state: "archived" } as never),
      ).rejects.toMatchObject({ field: "filter.state" });
    });

    it("sets and releases a hold, shown as held, and `in` beats held", async () => {
      const held = await service.setHold(wallet, "uat", "after QA");
      expect(held.holds).toEqual([
        { environment: "uat", note: "after QA", createdAt: START.toISOString() },
      ]);
      await service.setHold(hotfix, "master");

      const report = await service.getFeatureStatus(wallet);
      const uat = report.status.environments.find((each) => each.environment === "uat");
      expect(uat?.status).toBe("held");
      expect(uat?.repositories[0]?.hold?.note).toBe("after QA");
      expect(cells((await service.getFeatureStatus(hotfix)).status).master).toBe("in");

      expect(await service.releaseHold(wallet, "uat")).toMatchObject({
        released: true,
        feature: { holds: [] },
      });
      expect(cells((await service.getFeatureStatus(wallet)).status).uat).toBe("missing");
      expect((await service.releaseHold(wallet, "uat")).released).toBe(false);
      await service.releaseHold(hotfix, "master");
    });

    it("rejects a hold on an unknown feature or environment", async () => {
      await expect(service.setHold("F-9999", "uat")).rejects.toBeInstanceOf(NotFoundError);
      await expect(service.setHold(wallet, "qa")).rejects.toBeInstanceOf(NotFoundError);
      await expect(service.releaseHold(wallet, "qa")).rejects.toBeInstanceOf(NotFoundError);
      await expect(service.setHold(wallet, "uat", "x".repeat(2001))).rejects.toBeInstanceOf(
        SettingsValidationError,
      );
    });

    it("runs status once for several reads, and reads at once share a run", async () => {
      await service.updateFeature(wallet, { notes: "refresh" });
      resetStatus();

      await Promise.all([service.getMatrix(), service.listNeedsAttention(), service.listCleanup()]);
      await service.getFeatureStatus(wallet);

      expect(status.calls).toBe(1);
    });

    describe("cache invalidation", () => {
      const suggest = (branchName: string): number => {
        const database = openDatabase(workspace.dataDirectory);
        try {
          const repositoryId = String(
            database.prepare("SELECT id FROM repositories LIMIT 1").get()?.id,
          );
          const result = openSuggestion(
            database,
            {
              repositoryId,
              branchName,
              target: { type: "feature", featureId: wallet },
              role: "main",
              forEnvironment: null,
              sourceBranch: null,
              parentBranch: null,
              kind: "same-pr-title",
              confidence: "medium",
              detail: "same title",
            },
            START,
          );
          if (result.outcome !== "opened") {
            throw new Error("the suggestion did not open");
          }
          return result.suggestion.id;
        } finally {
          database.close();
        }
      };

      const writes: Array<[string, () => Promise<unknown>]> = [
        ["a sync", () => service.syncAllRepositories()],
        [
          "a single repo sync",
          async () => service.syncRepository((await service.findRepository("backend")).id),
        ],
        ["a mirror sync", () => service.syncAllMirrors()],
        ["an accept", () => service.acceptSuggestion(suggest("hotfix/rounding"))],
        ["a dismiss", () => service.dismissSuggestion(suggest("feature/shipped"))],
        ["a link", () => service.link("backend:feature/shipped", wallet, "main")],
        ["an unlink", () => service.unlink("backend:feature/shipped", wallet)],
        ["a kind", () => service.updateFeature(wallet, { kind: "bug" })],
        ["an update", () => service.updateFeature(wallet, { targetEnvironments: ["dev", "uat"] })],
        ["a create", () => service.createFeature({ title: "Manual", kind: "feature" })],
        ["a hold", () => service.setHold(wallet, "master", "later")],
        ["a release", () => service.releaseHold(wallet, "master")],
        ["a settings change", () => service.updateSettings({ doneAfterDays: 30 })],
        [
          "an environment change",
          async () =>
            service
              .updateEnvironments(await service.listEnvironments())
              .then(() => service.renameEnvironment("master", "prod")),
        ],
        [
          "a repo change",
          async () =>
            service.updateRepository((await service.findRepository("backend")).id, { order: 2 }),
        ],
        [
          "a repo disabled by hand",
          async () => service.disableRepository((await service.findRepository("backend")).id),
        ],
      ];

      it.each(writes)("recomputes after %s", async (_label, write) => {
        await service.getMatrix();
        await service.getMatrix();
        const before = status.calls;

        await write();
        // A sync runs status itself; a read after it may use that run or make one, never more.
        const afterWrite = status.calls;
        await service.getMatrix();
        await service.getMatrix();

        expect(status.calls - before).toBeGreaterThanOrEqual(1);
        expect(status.calls - afterWrite).toBeLessThanOrEqual(1);
        workspace.backend.takeRequests();
      });

      it("keeps the status when disabling a repo that is already off", async () => {
        const { id } = await service.findRepository("backend");
        await service.disableRepository(id);
        await service.getMatrix();
        const before = status.calls;

        await service.disableRepository(id);
        await service.getMatrix();

        expect(status.calls).toBe(before);
      });

      it("recomputes after an archive", async () => {
        const created = await service.createFeature({ title: "To archive", kind: "bug" });
        await service.getMatrix();
        const before = status.calls;

        await service.archiveFeature(created.id);
        await service.getMatrix();

        expect(status.calls - before).toBe(1);
      });

      it("does not keep a run that a write overlapped", async () => {
        await service.updateFeature(wallet, { notes: "before" });
        resetStatus();
        let writing: Promise<unknown> | undefined;
        status.after = () => {
          status.after = undefined;
          writing = service.updateFeature(wallet, { notes: "during" });
        };

        await service.getMatrix();
        await writing;
        await service.getMatrix();

        expect(status.calls).toBe(2);
      });

      it("recomputes once the local date changes, not before", async () => {
        await service.getMatrix();
        const before = status.calls;
        try {
          workspace.clock.now = new Date(START.getTime() + 60_000);
          await service.getMatrix();
          expect(status.calls).toBe(before);

          workspace.clock.now = new Date(START.getTime() + 24 * 60 * 60 * 1000);
          await service.getMatrix();
          await service.getMatrix();
          expect(status.calls).toBe(before + 1);
        } finally {
          workspace.clock.now = START;
        }
      });

      it("recomputes after a write from another connection", async () => {
        await service.getMatrix();
        const before = status.calls;
        const database = openDatabase(workspace.dataDirectory);
        try {
          database.prepare(`UPDATE features SET notes = 'elsewhere' WHERE id = ?`).run(wallet);
        } finally {
          database.close();
        }

        await service.getMatrix();

        expect(status.calls - before).toBe(1);
      });

      it("rejects archived features from the status of one, with a ConflictError", async () => {
        const created = await service.createFeature({ title: "Gone", kind: "bug" });
        await service.archiveFeature(created.id);

        await expect(service.getFeatureStatus(created.id)).rejects.toBeInstanceOf(ConflictError);
        const archived = await service.getMatrix({ state: "archived" });
        expect(rowOf(archived, created.id)?.status).toBeNull();
      });
    });
  });
});
