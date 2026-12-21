import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createFixtureRepo, startFakeHttpServer } from "./__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "./__fixtures__/index.js";
import type { Repository } from "@jarvis/core/tracker";

import {
  createFakeGitHubRepository,
  type FakeGitHubRepository,
} from "./__fixtures__/fake-github-repository.js";
import { workProfile } from "./__fixtures__/test-database.js";

import { createMemorySecretStore } from "./accounts/secret-store.js";
import { ConflictError, NotFoundError, SettingsValidationError } from "@jarvis/core/tracker";
import { runGit } from "./git/run.js";
import type { GroupingResult } from "./grouping/run-grouping.js";
import { unlinkManually } from "./settings/feature-members.js";
import { mergeFeatures, StoreRefusalError } from "./settings/features.js";
import { openSuggestion, type SuggestionInput } from "./settings/grouping-suggestions.js";
import { setRepositoryEnabled } from "./settings/repositories.js";
import { markTrackedBranchesDeleted } from "./settings/tracked-branches.js";
import { openDatabase } from "./store/database.js";
import { createSyncScheduler } from "@jarvis/core/tracker";
import { TrackerService } from "./tracker-service.js";

// Counts grouping runs and lets a test fail one, replace its answer or act in the middle of its reads.
const grouping = vi.hoisted(() => ({
  calls: 0,
  caches: [] as unknown[],
  before: undefined as (() => void) | undefined,
  duringRead: undefined as (() => void) | undefined,
  insideWrite: undefined as ((database: DatabaseSync) => void) | undefined,
  replace: undefined as (() => unknown) | undefined,
}));

vi.mock("./grouping/run-grouping.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./grouping/run-grouping.js")>();
  return {
    ...actual,
    runGrouping: async (request: Parameters<typeof actual.runGrouping>[0]) => {
      grouping.calls += 1;
      grouping.caches.push(request.changeSetCache);
      grouping.before?.();
      if (grouping.replace !== undefined) {
        return grouping.replace();
      }
      return actual.runGrouping({
        ...request,
        // Called once per repo after the store snapshot and before its git reads.
        mirrorPathOf: (repositoryId) => {
          const during = grouping.duringRead;
          grouping.duringRead = undefined;
          during?.();
          return request.mirrorPathOf(repositoryId);
        },
        // After the service's own re-checks, inside the write transaction.
        beforeWrite: () => {
          request.beforeWrite?.();
          grouping.insideWrite?.(request.database);
        },
      });
    },
  };
});

const TOKEN = "ghp_featureServiceToken1234567890";
const START = new Date("2026-06-30T12:00:00.000Z");
const UPDATED = "2026-06-20T00:00:00Z";
const CANCELLED = "The sync was stopped before it finished; the next sync picks up from here.";

interface Workspace {
  root: string;
  dataDirectory: string;
  server: FakeHttpServer;
  backend: FakeGitHubRepository;
  portal: FakeGitHubRepository;
  service: TrackerService;
  remoteOverrides: Map<string, string>;
  remoteFor: (repository: Pick<Repository, "owner" | "name">) => string;
}

describe("TrackerService features", { timeout: 60_000 }, () => {
  let backendFixture: FixtureRepo;
  let portalFixture: FixtureRepo;
  const heads = new Map<string, string>();

  const commitOn = async (fixture: FixtureRepo, message: string) =>
    fixture.commit(message, { [`${message}.txt`]: `${message}\n` });

  beforeAll(async () => {
    backendFixture = await createFixtureRepo({ initialBranch: "dev" });
    await commitOn(backendFixture, "R");
    await backendFixture.git(["branch", "uat"]);
    await backendFixture.git(["branch", "master"]);
    await backendFixture.branch("feature/wallet");
    const w1 = await commitOn(backendFixture, "W1");
    const w2 = await commitOn(backendFixture, "W2");
    heads.set("feature/wallet", w2);
    await backendFixture.checkout("dev");
    await backendFixture.branch("feature/wallet-dev");
    await backendFixture.cherryPick(w1);
    await backendFixture.cherryPick(w2);
    for (const name of [
      "feature/login",
      "feature/login-uat",
      "feature/shared",
      "feature/a",
      "feature/b",
      "feature/c",
      "feature/d",
      "feature/e",
      // Named like feature ids: F-1 is a feature too, F-9000 isn't.
      "F-1",
      "F-9000",
    ]) {
      await backendFixture.checkout("dev");
      await backendFixture.branch(name);
      heads.set(name, await commitOn(backendFixture, `${name.replace("feature/", "")} work`));
    }
    await backendFixture.checkout("dev");

    portalFixture = await createFixtureRepo({ initialBranch: "dev" });
    await commitOn(portalFixture, "PR");
    await portalFixture.git(["branch", "uat"]);
    await portalFixture.git(["branch", "master"]);
    for (const name of ["feature/shared", "feature/portal-only"]) {
      await portalFixture.checkout("dev");
      await portalFixture.branch(name);
      await commitOn(portalFixture, `portal ${name.replace("feature/", "")}`);
    }
    await portalFixture.checkout("dev");
  });

  afterAll(async () => {
    await backendFixture.dispose();
    await portalFixture.dispose();
  });

  const openWorkspace = async (): Promise<Workspace> => {
    const root = await mkdtemp(join(tmpdir(), "tracker-service-features-"));
    // A step that throws leaves no folder behind: the caller never gets the root to remove.
    let server: FakeHttpServer | undefined;
    let service: TrackerService | undefined;
    try {
      const dataDirectory = join(root, "data");
      await mkdir(join(root, "remotes"));
      const remoteOverrides = new Map<string, string>();
      const remoteFor = ({ owner, name }: Pick<Repository, "owner" | "name">) =>
        remoteOverrides.get(`${owner}/${name}`) ?? join(root, "remotes", `${owner}-${name}.git`);
      server = await startFakeHttpServer();
      const backend = await createFakeGitHubRepository("acme", "backend", server);
      const portal = await createFakeGitHubRepository("acme", "portal", server);
      backend.setPull({
        number: 7,
        title: "Wallet limits",
        state: "open",
        headRef: "feature/wallet",
        headSha: heads.get("feature/wallet") ?? "",
        baseRef: "dev",
        updatedAt: UPDATED,
      });
      // A fork's PR whose branch name matches one of ours.
      backend.setPull({
        number: 9,
        title: "From a fork",
        state: "open",
        headRef: "feature/login",
        headSha: "f".repeat(40),
        headRepository: "stranger/backend",
        baseRef: "dev",
        updatedAt: UPDATED,
      });
      service = await TrackerService.open({
        platform: process.platform,
        dataDirectory,
        secretStore: createMemorySecretStore(),
        githubBaseUrl: server.url,
        testing: { mirrorRemoteUrl: remoteFor, now: () => START },
      });
      const profileId = (
        await service.addAccountProfile({ ...workProfile, tokenSource: "keychain" })
      ).id;
      await service.setProfileToken(profileId, TOKEN);
      for (const [name, fixture] of [
        ["backend", backendFixture],
        ["portal", portalFixture],
      ] as const) {
        const repository = await service.addRepository({
          owner: "acme",
          name,
          label: name,
          accountProfileId: profileId,
        });
        await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remoteFor(repository)]);
        const database = openDatabase(dataDirectory);
        try {
          setRepositoryEnabled(database, repository.id, true);
        } finally {
          database.close();
        }
      }
      return { root, dataDirectory, server, backend, portal, service, remoteOverrides, remoteFor };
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

  const resetGrouping = () => {
    grouping.calls = 0;
    grouping.caches = [];
    grouping.before = undefined;
    grouping.duringRead = undefined;
    grouping.insideWrite = undefined;
    grouping.replace = undefined;
  };

  describe("grouping in syncs", () => {
    let workspace: Workspace;
    let service: TrackerService;

    beforeEach(async () => {
      resetGrouping();
      workspace = await openWorkspace();
      service = workspace.service;
    });

    afterEach(async () => {
      resetGrouping();
      await closeWorkspace(workspace);
    });

    const backendId = async () => (await service.findRepository("backend")).id;

    it("runs once after every repo has synced, and every run carries its result", async () => {
      const runs = await service.syncAllRepositories();

      expect(grouping.calls).toBe(1);
      expect(runs).toHaveLength(2);
      const [first, second] = runs;
      expect(first?.outcome).toBe("synced");
      expect(first?.grouping).toMatchObject({
        outcome: "grouped",
        counts: { refused: 0, skippedBranches: 0 },
        reusedManualMembers: [],
      });
      expect(first?.grouping?.counts?.created).toBeGreaterThan(0);
      expect(second?.grouping).toBe(first?.grouping);
      const features = await service.listFeatures();
      expect(features.map(({ repositoryIds }) => repositoryIds.length)).toContain(1);
    });

    it("runs once after a single repo sync", async () => {
      const run = await service.syncRepository(await backendId());

      expect(grouping.calls).toBe(1);
      expect(run.grouping?.outcome).toBe("grouped");
      expect((await service.findFeature("backend:feature/wallet")).features).toHaveLength(1);
    });

    it("keeps one change-set cache for the service", async () => {
      await service.syncRepository(await backendId());
      await service.syncAllRepositories();

      expect(grouping.caches).toHaveLength(2);
      expect(grouping.caches[0]).toBeDefined();
      expect(grouping.caches[1]).toBe(grouping.caches[0]);
    });

    it("does not run on a mirror sync alone", async () => {
      await service.syncRepositoryMirror(await backendId());
      await service.syncAllMirrors();

      expect(grouping.calls).toBe(0);
    });

    it("a grouping failure does not fail the sync, and shows in the sync status until one succeeds", async () => {
      grouping.before = () => {
        throw new Error("grouping broke");
      };

      const runs = await service.syncAllRepositories();

      expect(runs.map(({ outcome }) => outcome)).toEqual(["synced", "synced"]);
      expect(runs[0]?.grouping).toEqual({ outcome: "failed", message: "grouping broke" });
      expect(runs[0]?.message).toBeUndefined();
      const overviews = await service.getSyncStatus();
      expect(overviews.map(({ groupingProblem }) => groupingProblem)).toEqual([
        { message: "grouping broke", at: START.toISOString() },
        { message: "grouping broke", at: START.toISOString() },
      ]);

      grouping.before = undefined;
      expect((await service.syncRepository(await backendId())).grouping?.outcome).toBe("grouped");
      expect((await service.getSyncStatus(await backendId())).groupingProblem).toBeUndefined();
    });

    it("is skipped when the run was cancelled before it", async () => {
      const controller = new AbortController();
      controller.abort();

      const runs = await service.syncAllRepositories({ signal: controller.signal });

      expect(grouping.calls).toBe(0);
      expect(runs[0]?.grouping).toEqual({ outcome: "skipped", message: CANCELLED });
    });

    it("writes nothing and reports it skipped when cancelled during grouping", async () => {
      const controller = new AbortController();
      grouping.duringRead = () => {
        controller.abort();
      };

      const run = await service.syncRepository(await backendId(), { signal: controller.signal });

      expect(grouping.calls).toBe(1);
      expect(run.grouping).toEqual({ outcome: "skipped", message: CANCELLED });
      expect(await service.listFeatures()).toEqual([]);
      expect((await service.getSyncStatus(await backendId())).groupingProblem).toBeUndefined();
    });

    it("writes nothing when a repo is renamed during the run", async () => {
      const id = await backendId();
      await service.syncAllRepositories();
      const before = await service.listFeatures();
      const portal = await service.findRepository("portal");
      grouping.duringRead = () => {
        // The store write happens at once; only the promise settles later.
        void service.updateRepository(portal.id, { name: "renamed" });
      };

      const run = await service.syncRepository(id);

      expect(run.grouping).toMatchObject({ outcome: "skipped" });
      expect(run.grouping?.message).toContain("renamed");
      // The rename wiped portal's members; grouping didn't put anything back for the old name.
      const after = await service.listFeatures();
      expect(after.every(({ repositoryIds }) => !repositoryIds.includes(portal.id))).toBe(true);
      expect(after.map(({ id: featureId }) => featureId)).toEqual(
        before.map(({ id: featureId }) => featureId),
      );
    });

    it("writes nothing when a repo’s remote changes during the run", async () => {
      grouping.duringRead = () => {
        workspace.remoteOverrides.set("acme/portal", join(workspace.root, "elsewhere.git"));
      };

      const run = await service.syncAllRepositories();

      expect(run[0]?.grouping).toMatchObject({ outcome: "skipped" });
      expect(await service.listFeatures()).toEqual([]);
    });

    const withStore = (work: (database: DatabaseSync) => void) => {
      const database = openDatabase(workspace.dataDirectory);
      try {
        work(database);
      } finally {
        database.close();
      }
    };

    it("writes nothing when a mirror is cloned again during the run", async () => {
      await service.syncAllRepositories();
      const before = await service.listFeatures();
      const portal = await service.findRepository("portal");
      grouping.duringRead = () => {
        withStore((database) => {
          database
            .prepare("UPDATE repository_mirrors SET created_at = ? WHERE repository_id = ?")
            .run("2020-01-01T00:00:00.000Z", portal.id);
        });
      };

      const run = await service.syncRepository(portal.id);

      expect(run.grouping).toMatchObject({ outcome: "skipped" });
      expect(await service.listFeatures()).toEqual(before);
    });

    it("writes nothing when a repo is disabled by hand during the run", async () => {
      const portal = await service.findRepository("portal");
      let disabling: Promise<unknown> | undefined;
      grouping.duringRead = () => {
        // The store write happens at once, as the account check's disable does.
        disabling = service.disableRepository(portal.id);
      };

      const run = await service.syncRepository(await backendId());
      await disabling;

      expect(run.grouping).toMatchObject({ outcome: "skipped" });
      expect(run.grouping?.message).toContain("disabled");
      expect(await service.listFeatures()).toEqual([]);
      expect((await service.findRepository("portal")).enabled).toBe(false);
    });

    it("writes nothing when a repo is enabled during the run", async () => {
      const portal = await service.findRepository("portal");
      withStore((database) => {
        setRepositoryEnabled(database, portal.id, false);
      });
      grouping.duringRead = () => {
        withStore((database) => {
          setRepositoryEnabled(database, portal.id, true);
        });
      };

      const run = await service.syncRepository(await backendId());

      expect(run.grouping).toMatchObject({ outcome: "skipped" });
      expect(await service.listFeatures()).toEqual([]);
    });

    it.each<[string, (target: TrackerService, portalId: string) => Promise<unknown>]>([
      [
        "a repo’s environment mapping",
        (target, portalId) =>
          target.setRepositoryEnvironments(portalId, [{ environment: "dev", branch: "uat" }]),
      ],
      [
        "the environment list",
        (target) => target.updateEnvironments([{ name: "dev" }, { name: "master" }]),
      ],
      ["the branch exclusions", (target) => target.updateSettings({ branchExclusions: ["x/*"] })],
      [
        "the kind label map",
        (target) => target.updateSettings({ kindLabelMap: { urgent: "hotfix" } }),
      ],
      [
        "the kind prefixes",
        (target) =>
          target.updateSettings({
            kindBranchPrefixes: { feature: ["feat/"], bug: ["fix/"], hotfix: ["hotfix/"] },
          }),
      ],
      [
        "the overlap threshold",
        (target) => target.updateSettings({ patchIdOverlapThreshold: 0.5 }),
      ],
      [
        "the copy branch pattern",
        (target) => target.updateSettings({ copyBranchPattern: "{branch}-on-{env}" }),
      ],
    ])("writes nothing when %s changes during the run", async (_change, change) => {
      const portal = await service.findRepository("portal");
      let changed: Promise<unknown> = Promise.resolve();
      grouping.duringRead = () => {
        // The store write happens at once; only the promise settles later.
        changed = change(service, portal.id);
      };

      const runs = await service.syncAllRepositories();

      await changed;
      expect(runs[0]?.grouping).toMatchObject({ outcome: "skipped" });
      expect(runs[0]?.grouping?.message).toContain("setting");
      expect(await service.listFeatures()).toEqual([]);
    });

    it("still groups when a setting grouping doesn’t read changes during the run", async () => {
      let changed: Promise<unknown> = Promise.resolve();
      grouping.duringRead = () => {
        changed = service.updateSettings({ syncIntervalMinutes: 7 });
      };

      const runs = await service.syncAllRepositories();

      await changed;
      expect(runs[0]?.grouping?.outcome).toBe("grouped");
    });

    it("still groups when an environment is only recoloured during the run", async () => {
      const list = await service.listEnvironments();
      let changed: Promise<unknown> = Promise.resolve();
      grouping.duringRead = () => {
        changed = service.updateEnvironments(
          list.map((environment) => ({ ...environment, color: "#123456" })),
        );
      };

      const runs = await service.syncAllRepositories();

      await changed;
      expect(runs[0]?.grouping?.outcome).toBe("grouped");
    });

    it("reports a store refusal during the write as skipped, in plain words", async () => {
      grouping.insideWrite = (database) => {
        // Grouping places feature/wallet-dev as the env-copy for dev.
        database.prepare("DELETE FROM environments WHERE name = 'dev'").run();
      };

      const run = await service.syncRepository(await backendId());

      expect(run.grouping?.outcome).toBe("skipped");
      expect(run.grouping?.message).toMatch(
        /^Something grouping was about to store changed while features were being grouped\. Nothing was stored; the next sync groups again\. The store said: Refusing to store .+$/u,
      );
      expect(await service.listFeatures()).toEqual([]);
      expect(await service.listEnvironments()).toContainEqual(
        expect.objectContaining({ name: "dev" }),
      );
      expect((await service.getSyncStatus(await backendId())).groupingProblem).toBeUndefined();
    });

    it("keeps the refusal’s own message, with control characters escaped", async () => {
      grouping.insideWrite = () => {
        throw new StoreRefusalError("Refusing to store \u001b[31mred\u009b");
      };

      const run = await service.syncRepository(await backendId());

      expect(run.grouping).toEqual({
        outcome: "skipped",
        message:
          "Something grouping was about to store changed while features were being grouped. Nothing was stored; the next sync groups again. The store said: Refusing to store \\u001b[31mred\\u009b",
      });
    });

    it("reports a second refusal in a row as failed, shown in the sync status until a run groups", async () => {
      grouping.insideWrite = () => {
        throw new StoreRefusalError("Refusing to store feature member with invalid fields: role");
      };

      expect((await service.syncRepository(await backendId())).grouping?.outcome).toBe("skipped");
      const second = await service.syncRepository(await backendId());

      const message =
        "The store refused what grouping was about to store twice in a row, so features are not being grouped. The store said: Refusing to store feature member with invalid fields: role";
      expect(second.grouping).toEqual({ outcome: "failed", message });
      expect((await service.getSyncStatus(await backendId())).groupingProblem).toEqual({
        message,
        at: START.toISOString(),
      });

      grouping.insideWrite = undefined;
      expect((await service.syncRepository(await backendId())).grouping?.outcome).toBe("grouped");
      expect((await service.getSyncStatus(await backendId())).groupingProblem).toBeUndefined();

      // The good run forgot the refusal, so the next one is skipped again.
      grouping.insideWrite = () => {
        throw new StoreRefusalError("Refusing to store feature member with invalid fields: role");
      };
      expect((await service.syncRepository(await backendId())).grouping?.outcome).toBe("skipped");
    });

    it("keeps manual decisions made through the API during the run", async () => {
      await service.syncAllRepositories();
      const walletId = (await service.getFeature("backend:feature/wallet")).id;
      const loginId = (await service.getFeature("backend:feature/login")).id;
      const [suggestion] = await service.listSuggestions();
      expect(suggestion).toBeDefined();
      const decisions: Array<Promise<unknown>> = [];
      grouping.duringRead = () => {
        decisions.push(
          service.unlink("backend:feature/wallet-dev", walletId),
          service.updateFeature(walletId, { title: "Mine" }),
          service.link("backend:feature/login-uat", loginId, "env-copy", {
            forEnvironment: "uat",
          }),
          service.dismissSuggestion(suggestion?.id ?? 0),
        );
      };

      const run = await service.syncAllRepositories();

      await Promise.all(decisions);
      expect(run[0]?.grouping?.outcome).toBe("grouped");
      const walletDev = await service.findFeature("backend:feature/wallet-dev");
      expect(walletDev.features.map(({ id }) => id)).not.toContain(walletId);
      expect((await service.getFeature(walletId)).title).toBe("Mine");
      const loginUat = await service.findFeature("backend:feature/login-uat");
      expect(loginUat.features.map(({ id }) => id)).toEqual([loginId]);
      expect(
        loginUat.features[0]?.members.find(({ branchName }) => branchName === "feature/login-uat"),
      ).toMatchObject({ role: "env-copy", forEnvironment: "uat", source: "manual" });
      expect(
        (await service.listSuggestions()).filter(
          ({ repositoryId, branchName, kind, target }) =>
            repositoryId === suggestion?.repositoryId &&
            branchName === suggestion.branchName &&
            kind === suggestion.kind &&
            JSON.stringify(target) === JSON.stringify(suggestion.target),
        ),
      ).toEqual([]);
    });

    // Spec 012 scenarios 1 and 4: the sync after an unlink leaves the branch unassigned.
    it("keeps a branch unlinked from its feature unassigned on the next syncs, and flags the feature empty", async () => {
      await service.syncAllRepositories();
      const lone = await service.getFeature("backend:feature/e");
      expect(lone.members.map(({ branchName }) => branchName)).toEqual(["feature/e"]);
      const featureCount = (await service.listFeatures()).length;
      const emptyItems = async () =>
        (await service.listNeedsAttention()).filter(({ kind }) => kind === "empty-feature");

      await service.unlink("backend:feature/e", lone.id);
      const run = await service.syncAllRepositories();

      expect(run[0]?.grouping).toMatchObject({
        outcome: "grouped",
        counts: { created: 0, placed: 0, merged: 0 },
      });
      expect((await service.findFeature("backend:feature/e")).features).toEqual([]);
      expect((await service.listUnassigned()).map(({ branch }) => branch.name)).toContain(
        "feature/e",
      );
      expect(await service.listFeatures()).toHaveLength(featureCount);
      expect(await emptyItems()).toEqual([
        {
          kind: "empty-feature",
          rank: 8,
          featureId: lone.id,
          repositoryId: null,
          environment: null,
          branchName: null,
          detail: `${lone.id} has no members: link a branch or archive it`,
        },
      ]);

      const second = await service.syncAllRepositories();

      expect(second[0]?.grouping).toMatchObject({
        outcome: "grouped",
        counts: { created: 0, placed: 0, merged: 0, removed: 0, suggested: 0, withdrawn: 0 },
      });
      expect(await service.listFeatures()).toHaveLength(featureCount);

      await service.link("backend:feature/e", lone.id, "main");

      expect(await emptyItems()).toEqual([]);
    });

    const emptyFeatureIds = async () =>
      (await service.listNeedsAttention()).flatMap(({ kind, featureId }) =>
        kind === "empty-feature" ? [featureId] : [],
      );

    // Spec 013: as pre-012 code left it, an automatic member of its own feature, unlinked elsewhere.
    it("keeps an automatic member unlinked from another feature where it is on the next syncs", async () => {
      await service.syncAllRepositories();
      const own = await service.getFeature("backend:feature/e");
      const other = await service.getFeature("backend:feature/d");
      expect(own.members).toMatchObject([
        { branchName: "feature/e", role: "main", source: "auto" },
      ]);
      const repositoryId = own.members[0]?.repositoryId ?? "";
      withStore((database) => {
        expect(
          unlinkManually(database, { repositoryId, branchName: "feature/e" }, other.id, START),
        ).toBe(false);
      });

      const run = await service.syncAllRepositories();
      const second = await service.syncAllRepositories();

      for (const result of [run, second]) {
        expect(result[0]?.grouping).toMatchObject({
          outcome: "grouped",
          counts: { created: 0, placed: 0, merged: 0, removed: 0 },
        });
      }
      expect((await service.getFeature(own.id)).members).toMatchObject([
        { branchName: "feature/e", role: "main", source: "auto" },
      ]);
      expect(await emptyFeatureIds()).toEqual([]);
    });

    it("doesn't call a feature empty whose only member's branch was deleted", async () => {
      await service.syncAllRepositories();
      const lone = await service.getFeature("backend:feature/e");
      expect(lone.members.map(({ branchName }) => branchName)).toEqual(["feature/e"]);

      withStore((database) => {
        markTrackedBranchesDeleted(
          database,
          lone.members[0]?.repositoryId ?? "",
          ["feature/e"],
          START,
        );
      });

      expect((await service.getFeature(lone.id)).members).toHaveLength(1);
      expect(await emptyFeatureIds()).toEqual([]);
    });

    it("doesn't call a feature empty whose members are all in a disabled repo", async () => {
      await service.syncAllRepositories();
      const portal = await service.findRepository("portal");
      const portalOnly = await service.getFeature("portal:feature/portal-only");
      expect(portalOnly.members.map(({ repositoryId }) => repositoryId)).toEqual([portal.id]);

      withStore((database) => {
        setRepositoryEnabled(database, portal.id, false);
      });

      expect(await emptyFeatureIds()).toEqual([]);
    });

    it("passes reused manual members through to the result", async () => {
      const id = await backendId();
      const counts: GroupingResult["counts"] = {
        created: 0,
        placed: 0,
        merged: 0,
        removed: 0,
        refreshed: 0,
        suggested: 0,
        withdrawn: 0,
        refused: 0,
        skippedBranches: 0,
      };
      const reused = [{ repositoryId: id, branchName: "feature/a", featureId: "F-0001" }];
      grouping.replace = () => ({ outcome: "grouped", counts, reusedManualMembers: reused });

      const run = await service.syncRepository(id);

      expect(run.grouping).toEqual({ outcome: "grouped", counts, reusedManualMembers: reused });
    });

    it("runs once per scheduler cycle, not once per repo", async () => {
      const scheduler = createSyncScheduler({
        service,
        timer: { set: () => 0, clear: () => undefined },
      });
      scheduler.start();

      const cycle = await scheduler.requestRefresh();
      await scheduler.stop();

      expect(cycle.outcome).toBe("completed");
      expect(cycle.results).toHaveLength(2);
      expect(grouping.calls).toBe(1);
    });
  });

  describe("feature API", () => {
    let workspace: Workspace;
    let service: TrackerService;
    let backendId: string;
    let portalId: string;

    const featureOf = async (member: string) => {
      const { features } = await service.findFeature(member);
      expect(features).toHaveLength(1);
      return features[0]?.id ?? "";
    };

    beforeAll(async () => {
      resetGrouping();
      workspace = await openWorkspace();
      service = workspace.service;
      await service.syncAllRepositories();
      backendId = (await service.findRepository("backend")).id;
      portalId = (await service.findRepository("acme/portal")).id;
    }, 120_000);

    afterAll(async () => {
      await closeWorkspace(workspace);
    });

    describe("reads", () => {
      it("lists features with members and repos, filtered by kind, state, text and repo", async () => {
        const all = await service.listFeatures();
        expect(all.length).toBeGreaterThan(5);
        const wallet = all.find(({ title }) => title === "Wallet limits");
        expect(wallet?.repositoryIds).toEqual([backendId]);
        expect(wallet?.members.map(({ branchName, role }) => `${branchName}:${role}`)).toEqual([
          "feature/wallet:main",
          "feature/wallet-dev:env-copy",
        ]);

        expect((await service.listFeatures({ text: "WALLET" })).map(({ id }) => id)).toEqual([
          wallet?.id,
        ]);
        const portalFeatures = await service.listFeatures({ repo: "portal" });
        expect(portalFeatures.length).toBe(2);
        expect(portalFeatures.every(({ repositoryIds }) => repositoryIds.includes(portalId))).toBe(
          true,
        );
        expect(await service.listFeatures({ kind: "hotfix" })).toEqual([]);
        expect((await service.listFeatures({ state: "active" })).length).toBe(all.length);
        await expect(service.listFeatures({ repo: "nowhere" })).rejects.toBeInstanceOf(
          NotFoundError,
        );
        await expect(
          service.listFeatures({ kind: "epic" as unknown as "bug" }),
        ).rejects.toBeInstanceOf(SettingsValidationError);
      });

      it("gets a feature with members, evidence, repos and its members’ PRs", async () => {
        const detail = await service.getFeature("backend:feature/wallet-dev");

        expect(detail.title).toBe("Wallet limits");
        expect(detail.repositoryIds).toEqual([backendId]);
        expect(detail.pullRequests.map(({ number }) => number)).toEqual([7]);
        expect(detail.evidence.map(({ branchName, kind }) => `${branchName}:${kind}`)).toContain(
          "feature/wallet-dev:cherry-pick-trailer",
        );
        // Every fixture commit has one author, so only the weak same-author rule suggests here.
        expect(detail.suggestions.length).toBeGreaterThan(0);
        expect(new Set(detail.suggestions.map(({ kind }) => kind))).toEqual(
          new Set(["cross-repo-author-time"]),
        );
      });

      it("gives each member its tracked head and when it was found deleted", async () => {
        const tracked = await service.listTrackedBranches(backendId);
        const headOf = (name: string) => tracked.find((branch) => branch.name === name)?.headSha;
        const database = openDatabase(workspace.dataDirectory);
        try {
          markTrackedBranchesDeleted(database, backendId, ["feature/wallet-dev"], START);
        } finally {
          database.close();
        }
        try {
          const detail = await service.getFeature("backend:feature/wallet");

          expect(
            detail.members.map(({ branchName, headSha, deletedAt }) => ({
              branchName,
              headSha,
              deletedAt,
            })),
          ).toEqual([
            {
              branchName: "feature/wallet",
              headSha: headOf("feature/wallet"),
              deletedAt: null,
            },
            {
              branchName: "feature/wallet-dev",
              headSha: headOf("feature/wallet-dev"),
              deletedAt: START.toISOString(),
            },
          ]);
          expect(headOf("feature/wallet")).toMatch(/^[0-9a-f]{40}$/);
        } finally {
          const restore = openDatabase(workspace.dataDirectory);
          try {
            restore
              .prepare(
                "UPDATE tracked_branches SET deleted_at = NULL WHERE repository_id = ? AND name = ?",
              )
              .run(backendId, "feature/wallet-dev");
          } finally {
            restore.close();
          }
        }
      });

      it("leaves a fork’s PR out of the feature whose branch shares its name", async () => {
        const login = await service.getFeature("backend:feature/login");

        expect(login.members.map(({ branchName }) => branchName)).toContain("feature/login");
        expect(login.pullRequests.map(({ number }) => number)).not.toContain(9);
      });

      it("shows a feature’s open suggestions, and lists unassigned branches with theirs", async () => {
        const login = await service.getFeature("backend:feature/login");
        const named = login.suggestions.filter(({ kind }) => kind !== "cross-repo-author-time");
        expect(named).toEqual([
          expect.objectContaining({
            branchName: "feature/login-uat",
            kind: "env-suffix-name",
            role: "env-copy",
            forEnvironment: "uat",
            state: "open",
            targetFeatureId: login.id,
          }),
        ]);
        const backendSuggestions = await service.listSuggestions({ repo: "acme/backend" });
        expect(backendSuggestions.map(({ id }) => id)).toContain(named[0]?.id);
        expect(backendSuggestions.find(({ id }) => id === named[0]?.id)?.targetFeatureId).toBe(
          login.id,
        );
        expect(backendSuggestions.every(({ repositoryId }) => repositoryId === backendId)).toBe(
          true,
        );
        const portalSuggestions = await service.listSuggestions({ repo: "portal" });
        expect(portalSuggestions.every(({ repositoryId }) => repositoryId === portalId)).toBe(true);

        // Every branch got a feature on its first sync, so none is unassigned yet.
        expect(await service.listUnassigned()).toEqual([]);
      });

      it("finds by feature id, repo:branch by label and owner/name, a PR URL and owner/repo#n", async () => {
        const id = await featureOf("backend:feature/wallet");

        for (const reference of [
          id,
          id.toLowerCase(),
          "acme/backend:feature/wallet",
          "https://github.com/acme/backend/pull/7",
          "https://github.com/acme/backend/pull/7/files",
          "acme/backend#7",
          "feature/wallet",
        ]) {
          const lookup = await service.findFeature(reference);
          expect(
            lookup.features.map(({ id: found }) => found),
            reference,
          ).toEqual([id]);
        }
        expect((await service.findFeature("acme/backend#7")).matchedBy).toBe("pull-request");
        expect((await service.findFeature("feature/wallet")).matchedBy).toBe("branch-name");
      });

      it("reads a www.github.com PR URL, a feature id by its number and a padded repo:branch", async () => {
        const id = await featureOf("backend:feature/wallet");
        const number = Number(id.slice(2));

        for (const reference of [
          "https://www.github.com/acme/backend/pull/7",
          `F-${number}`,
          `f-${String(number).padStart(6, "0")}`,
          "backend: feature/wallet ",
          "backend:\tfeature/wallet",
        ]) {
          const lookup = await service.findFeature(reference);
          expect(
            lookup.features.map(({ id: found }) => found),
            reference,
          ).toEqual([id]);
        }
        expect((await service.findFeature(`F-${number}`)).matchedBy).toBe("feature-id");
        expect((await service.findFeature("F-42")).features).toEqual([]);
      });

      it("reads F-<n> as a branch name when no feature has that number", async () => {
        const lookup = await service.findFeature("F-9000");

        expect(lookup.matchedBy).toBe("branch-name");
        expect(
          lookup.branches.map(({ repositoryId, branchName }) => [repositoryId, branchName]),
        ).toEqual([[backendId, "F-9000"]]);
        expect(lookup.branches[0]?.featureId).toMatch(/^F-\d+$/u);
        expect(lookup.features.map(({ id }) => id)).toEqual([lookup.branches[0]?.featureId]);
        expect((await service.getFeature("F-9000")).id).toBe(lookup.branches[0]?.featureId);
      });

      it("reads F-<n> as the feature when one has that number, and says repo:branch reaches the branch", async () => {
        const lookup = await service.findFeature("F-1");

        expect(lookup.matchedBy).toBe("feature-id");
        expect(lookup.features.map(({ id }) => id)).toEqual(["F-0001"]);
        expect(lookup.branches).toEqual([]);
        expect(lookup.message).toBe('A branch is also named "F-1"; use backend:F-1 to look it up.');
        expect((await service.findFeature("backend:F-1")).branches).toEqual([
          expect.objectContaining({ repositoryId: backendId, branchName: "F-1" }),
        ]);
      });

      it("refuses a URL that isn’t a GitHub PR URL in plain words", async () => {
        for (const reference of [
          "https://gitlab.com/acme/backend/merge_requests/7",
          "https://github.com/acme/backend/issues/7",
          "ftp://github.com/acme/backend/pull/7",
        ]) {
          const refused = await service.findFeature(reference).catch((error: unknown) => error);
          expect(refused, reference).toBeInstanceOf(SettingsValidationError);
          expect((refused as Error).message, reference).toBe(
            `"${reference}" looks like a URL, not a supported reference; use a GitHub PR URL, a feature id, repo:branch, owner/repo#number or a branch name.`,
          );
        }
      });

      it("returns every match for a bare branch name in two repos and says so", async () => {
        const lookup = await service.findFeature("feature/shared");

        expect(lookup.features).toHaveLength(2);
        expect(lookup.branches.map(({ repositoryId }) => repositoryId)).toEqual([
          backendId,
          portalId,
        ]);
        expect(lookup.message).toBe(
          'Branch "feature/shared" is in 2 repositories (backend, portal); use repo:branch to pick one.',
        );
        await expect(service.getFeature("feature/shared")).rejects.toBeInstanceOf(ConflictError);
        expect((await service.getFeature("portal:feature/shared")).repositoryIds).toEqual([
          portalId,
        ]);
      });

      it("answers empty, with a reason, when nothing matches", async () => {
        expect(await service.findFeature("F-9999")).toEqual({
          matchedBy: "feature-id",
          features: [],
          branches: [],
        });
        expect((await service.findFeature("acme/backend#404")).message).toContain(
          "PR #404 of acme/backend isn't stored",
        );
        const fork = await service.findFeature("acme/backend#9");
        expect(fork.features).toEqual([]);
        expect(fork.message).toContain("comes from a fork");
        expect((await service.findFeature("backend:feature/none")).message).toBe(
          'backend has no tracked branch "feature/none".',
        );
        expect((await service.findFeature("feature/none")).features).toEqual([]);
        await expect(service.findFeature("nowhere:feature/a")).rejects.toBeInstanceOf(
          NotFoundError,
        );
        await expect(
          service.findFeature("https://github.com/acme/nowhere/pull/1"),
        ).rejects.toBeInstanceOf(NotFoundError);
        const missing = await service.getFeature("F-9999").catch((error: unknown) => error);
        expect(missing).toBeInstanceOf(NotFoundError);
        expect((missing as NotFoundError).entity).toBe("feature");
      });
    });

    describe("writes", () => {
      it("creates a manual feature, moving its members, and refuses bad members", async () => {
        const created = await service.createFeature({
          title: "  Bulk import  ",
          kind: "bug",
          members: [
            { member: "backend:feature/a" },
            { member: "portal:feature/portal-only", role: "main" },
          ],
        });

        expect(created).toMatchObject({
          title: "Bulk import",
          titleManual: true,
          kind: "bug",
          kindManual: true,
          repositoryIds: [backendId, portalId],
        });
        expect(created.members.map(({ source }) => source)).toEqual(["manual", "manual"]);
        expect(await featureOf("backend:feature/a")).toBe(created.id);

        await expect(
          service.createFeature({ title: "x", kind: "bug", members: [{ member: "feature/a" }] }),
        ).rejects.toBeInstanceOf(SettingsValidationError);
        await expect(
          service.createFeature({
            title: "x",
            kind: "bug",
            members: [{ member: "backend:feature/a" }, { member: "acme/backend:feature/a" }],
          }),
        ).rejects.toThrow("members.1.member: This branch is listed more than once");
        await expect(
          service.createFeature({ title: "x", kind: "bug", members: [{ member: "backend:nope" }] }),
        ).rejects.toBeInstanceOf(NotFoundError);
        await expect(service.createFeature({ title: " ", kind: "bug" })).rejects.toBeInstanceOf(
          SettingsValidationError,
        );
      });

      it("updates title, kind, targets and notes by hand, through a merged id too", async () => {
        const c = await featureOf("backend:feature/c");
        const d = await featureOf("backend:feature/d");
        const database = openDatabase(workspace.dataDirectory);
        let survivor: string;
        try {
          survivor = mergeFeatures(database, c, d, START).id;
        } finally {
          database.close();
        }
        const older = survivor === c ? d : c;
        const lookup = await service.findFeature(older);
        expect(lookup.features.map(({ id }) => id)).toEqual([survivor]);
        expect(lookup.message).toBe(`${older} was merged into ${survivor}.`);

        const updated = await service.updateFeature(older, {
          title: "Reports",
          kind: "hotfix",
          targetEnvironments: ["dev", "uat"],
          notes: "Ship before Friday",
        });

        expect(updated).toMatchObject({
          id: survivor,
          title: "Reports",
          titleManual: true,
          kind: "hotfix",
          kindManual: true,
          kindGuessed: false,
          targetEnvironments: ["dev", "uat"],
          notes: "Ship before Friday",
        });
        await expect(service.updateFeature(survivor, {})).rejects.toBeInstanceOf(
          SettingsValidationError,
        );
        await expect(
          service.updateFeature(survivor, { targetEnvironments: ["qa"] }),
        ).rejects.toThrow('targetEnvironments.0: There is no environment named "qa"');
        await expect(service.updateFeature("F-9999", { notes: "x" })).rejects.toBeInstanceOf(
          NotFoundError,
        );

        // A later sync keeps the manual title and kind.
        await service.syncAllRepositories();
        expect(await service.getFeature(survivor)).toMatchObject({
          title: "Reports",
          kind: "hotfix",
        });
      });

      it("links by hand with a role, and refuses an archived feature or a bad placement", async () => {
        const wallet = await featureOf("backend:feature/wallet");

        const member = await service.link("backend:feature/b", wallet, "stack", {
          parent: "feature/wallet",
        });

        expect(member).toMatchObject({
          featureId: wallet,
          branchName: "feature/b",
          role: "stack",
          parentBranch: "feature/wallet",
          source: "manual",
        });
        const copy = await service.link("backend:feature/b", "backend:feature/wallet", "env-copy", {
          forEnvironment: "uat",
          source: "feature/wallet",
        });
        expect(copy).toMatchObject({ role: "env-copy", forEnvironment: "uat" });

        await expect(service.link("backend:feature/b", wallet, "stack")).rejects.toThrow(
          "parent: A stack member needs the branch it builds on",
        );
        await expect(
          service.link("backend:feature/b", wallet, "main", { forEnvironment: "dev" }),
        ).rejects.toBeInstanceOf(SettingsValidationError);
        await expect(
          service.link("backend:feature/b", wallet, "env-copy", { forEnvironment: "qa" }),
        ).rejects.toBeInstanceOf(NotFoundError);
        await expect(
          service.link("backend:feature/b", wallet, "stack", { parent: "feature/none" }),
        ).rejects.toBeInstanceOf(NotFoundError);
        await expect(service.link("backend:feature/none", wallet, "main")).rejects.toBeInstanceOf(
          NotFoundError,
        );
        await expect(service.link("backend:feature/b", "F-9999", "main")).rejects.toBeInstanceOf(
          NotFoundError,
        );

        const archived = await service.archiveFeature("backend:feature/e");
        expect(archived.state).toBe("archived");
        expect((await service.archiveFeature(archived.id)).state).toBe("archived");
        await expect(service.link("backend:feature/b", archived.id, "main")).rejects.toThrow(
          `${archived.id} is archived`,
        );
        expect(await service.listFeatures()).not.toContainEqual(
          expect.objectContaining({ id: archived.id }),
        );
        expect(await service.listFeatures({ state: "archived" })).toContainEqual(
          expect.objectContaining({ id: archived.id }),
        );
      });

      it("unlinks by hand, remembered across syncs, and lists the branch as unassigned", async () => {
        const login = await featureOf("backend:feature/login");

        const result = await service.unlink("backend:feature/login", login);

        expect(result).toMatchObject({ removed: true, feature: { id: login } });
        const unassigned = await service.listUnassigned();
        expect(unassigned.map(({ branch }) => `${branch.repositoryId}:${branch.name}`)).toEqual([
          `${backendId}:feature/login`,
        ]);
        // Its suggestions to other features stay; one back into the feature it left would be gone.
        expect(unassigned[0]?.suggestions.length).toBeGreaterThan(0);
        expect(
          unassigned[0]?.suggestions.every(
            ({ branchName, state }) => branchName === "feature/login" && state === "open",
          ),
        ).toBe(true);
        expect(
          unassigned[0]?.suggestions.every(({ targetFeatureId }) => targetFeatureId !== login),
        ).toBe(true);
        expect(
          unassigned[0]?.suggestions.map(({ targetFeatureId }) => typeof targetFeatureId),
        ).toContain("string");
        // Its cherry-pick trailers are strong evidence for wallet; the unlink still holds.
        const wallet = await featureOf("backend:feature/wallet");
        expect(await featureOf("backend:feature/wallet-dev")).toBe(wallet);
        await service.unlink("backend:feature/wallet-dev", wallet);
        await service.syncAllRepositories();
        const lookup = await service.findFeature("backend:feature/login");
        expect(lookup.features.map(({ id }) => id)).not.toContain(login);
        const walletDev = await service.findFeature("backend:feature/wallet-dev");
        expect(walletDev.features.map(({ id }) => id)).not.toContain(wallet);
        expect(
          (await service.getFeature(wallet)).members.map(({ branchName }) => branchName),
        ).not.toContain("feature/wallet-dev");

        const again = await service.unlink("backend:feature/login", login);
        expect(again.removed).toBe(false);
        await expect(service.unlink("backend:feature/none", login)).rejects.toBeInstanceOf(
          NotFoundError,
        );
      });

      it("accepts and dismisses suggestions, refusing decided, unlinked and unknown ones", async () => {
        const [suggestion] = await service.listSuggestions({ repo: "backend" });
        expect(suggestion).toBeDefined();
        const id = suggestion?.id ?? 0;

        await expect(service.acceptSuggestion(9999)).rejects.toBeInstanceOf(NotFoundError);
        await expect(service.dismissSuggestion(9999)).rejects.toBeInstanceOf(NotFoundError);
        await expect(service.acceptSuggestion(1.5)).rejects.toBeInstanceOf(SettingsValidationError);

        const dismissed = await service.dismissSuggestion(id);
        expect(dismissed.state).toBe("dismissed");
        await expect(service.acceptSuggestion(id)).rejects.toThrow(
          `Suggestion ${id} was already dismissed.`,
        );
        await expect(service.dismissSuggestion(id)).rejects.toBeInstanceOf(ConflictError);
        await service.syncAllRepositories();
        expect((await service.listSuggestions()).map((open) => open.id)).not.toContain(id);
      });

      // Raised straight in the store: the evidence grouping would need isn't in these branches.
      const raiseSuggestion = (input: Omit<SuggestionInput, "role" | "confidence" | "detail">) => {
        const database = openDatabase(workspace.dataDirectory);
        try {
          const opened = openSuggestion(
            database,
            { ...input, role: "main", confidence: "medium", detail: "Raised by the test" },
            START,
          );
          expect(opened.outcome).toBe("opened");
          return opened.outcome === "opened" ? opened.suggestion.id : 0;
        } finally {
          database.close();
        }
      };

      it("accepts a suggestion into a feature as a manual link, unless the branch was placed by hand since", async () => {
        const shared = await featureOf("portal:feature/shared");
        const id = raiseSuggestion({
          repositoryId: backendId,
          branchName: "feature/shared",
          target: { type: "feature", featureId: shared },
          kind: "cross-repo-branch-name",
        });
        const placedId = raiseSuggestion({
          repositoryId: backendId,
          branchName: "feature/wallet-dev",
          target: { type: "feature", featureId: shared },
          kind: "cross-repo-pr-title",
        });

        const accepted = await service.acceptSuggestion(id);

        expect(accepted.suggestion.state).toBe("accepted");
        expect(accepted.member).toMatchObject({ featureId: shared, source: "manual" });
        expect(await featureOf("backend:feature/shared")).toBe(shared);

        const wallet = await featureOf("backend:feature/wallet");
        await service.link("backend:feature/wallet-dev", wallet, "main");
        await expect(service.acceptSuggestion(placedId)).rejects.toThrow(
          `backend:"feature/wallet-dev" was placed in ${wallet} by hand since this suggestion was made`,
        );
      });

      it("refuses to accept a suggestion into a feature the branch was manually unlinked from", async () => {
        const shared = await featureOf("portal:feature/shared");
        await service.unlink("backend:feature/d", shared);
        const id = raiseSuggestion({
          repositoryId: backendId,
          branchName: "feature/d",
          target: { type: "branch", repositoryId: backendId, branchName: "feature/login-uat" },
          kind: "same-pr-title",
        });
        // The target branch moves into the feature feature/d was unlinked from.
        await service.link("backend:feature/login-uat", shared, "main");

        await expect(service.acceptSuggestion(id)).rejects.toThrow(
          `backend:"feature/d" was manually unlinked from ${shared}`,
        );
      });

      it("refuses to accept a suggestion into a feature archived since", async () => {
        const doomed = await service.createFeature({ title: "Doomed", kind: "bug" });
        const id = raiseSuggestion({
          repositoryId: backendId,
          branchName: "feature/login-uat",
          target: { type: "feature", featureId: doomed.id },
          kind: "cross-repo-pr-title",
        });
        const before = await service.findFeature("backend:feature/login-uat");
        await service.archiveFeature(doomed.id);

        const refused = await service.acceptSuggestion(id).catch((error: unknown) => error);

        expect(refused).toBeInstanceOf(ConflictError);
        expect((refused as Error).message).toBe(
          `Suggestion ${id} links backend:"feature/login-uat" to ${doomed.id}, which is archived.`,
        );
        expect(await service.findFeature("backend:feature/login-uat")).toEqual(before);
      });
    });
  });
});
