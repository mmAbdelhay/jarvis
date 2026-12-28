import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createFixtureRepo, startFakeHttpServer } from "./__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "./__fixtures__/index.js";
import type { MatrixRow } from "@jarvis/core/tracker";

import {
  createFakeGitHubRepository,
  type FakeGitHubRepository,
} from "./__fixtures__/fake-github-repository.js";
import { workProfile } from "./__fixtures__/test-database.js";

import { createMemorySecretStore } from "./accounts/secret-store.js";
import type { SecretStore } from "./accounts/secret-store.js";
import { runGit } from "./git/run.js";
import { setRepositoryEnabled } from "./settings/repositories.js";
import { readStatusSnapshot } from "./settings/status-snapshot.js";
import { openDatabase } from "./store/database.js";
import { TrackerService } from "./tracker-service.js";

// Counts status runs and lets a test hold one, as a slow run over a big repo's mirrors would be.
const status = vi.hoisted(() => ({
  calls: 0,
  before: undefined as (() => Promise<void>) | undefined,
}));

// Lets a test hold a sync inside its mirror lock, right after the fetch.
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
      return actual.runStatus(request);
    },
  };
});

const TOKEN = "ghp_coldStartServiceToken1234567890";
const START = new Date("2026-06-30T12:00:00.000Z");
const LATER = new Date("2026-07-01T09:00:00.000Z");
const UPDATED = "2026-06-20T00:00:00Z";

/** A promise the test resolves itself, to hold a run where a big repo would spend minutes. */
const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
};

/** Whether `promise` settles within a few event-loop turns; a held status run never does. */
const settlesSoon = async (promise: Promise<unknown>): Promise<boolean> => {
  let settled = false;
  void promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
  return settled;
};

const statusCells = (row: MatrixRow | undefined) =>
  Object.fromEntries(
    (row?.status?.environments ?? []).map((each) => [each.environment, each.status]),
  );

describe("TrackerService cold start", { timeout: 60_000 }, () => {
  let fixture: FixtureRepo;
  let landedDev = "";

  beforeAll(async () => {
    fixture = await createFixtureRepo({ initialBranch: "dev" });
    await fixture.commit("R", { "R.txt": "R" });
    await fixture.git(["branch", "uat"]);
    await fixture.git(["branch", "master"]);
    await fixture.branch("feature/wallet");
    await fixture.commit("W1", { "W1.txt": "W1" });
    await fixture.checkout("dev");
    await fixture.branch("landed/dev");
    landedDev = await fixture.merge("feature/wallet");
    await fixture.checkout("dev");
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  let root: string;
  let dataDirectory: string;
  let remote: string;
  let server: FakeHttpServer;
  let backend: FakeGitHubRepository;
  let secretStore: SecretStore;
  const clock = { now: START };
  let service: TrackerService;

  /** As the app opens it: keeping the snapshot. The CLI leaves `keepStatusSnapshot` unset. */
  const openService = (keepStatusSnapshot = true) =>
    TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore,
      githubBaseUrl: server.url,
      keepStatusSnapshot,
      testing: { mirrorRemoteUrl: () => remote, now: () => clock.now },
    });

  const storedSnapshot = () => {
    const database = openDatabase(dataDirectory);
    try {
      return readStatusSnapshot(database);
    } finally {
      database.close();
    }
  };

  const environmentsOf = (row: MatrixRow | undefined) =>
    (row?.status?.environments ?? []).map(({ environment }) => environment);

  /** Closes the app and opens it again on the same store: every in-memory cache is gone. */
  const relaunch = async () => {
    service.close();
    service = await openService();
  };

  beforeEach(async () => {
    status.calls = 0;
    status.before = undefined;
    tracking.before = undefined;
    clock.now = START;
    root = await mkdtemp(join(tmpdir(), "tracker-service-cold-start-"));
    dataDirectory = join(root, "data");
    await mkdir(join(root, "remotes"));
    remote = join(root, "remotes", "acme-backend.git");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
    await runGit(["update-ref", "-d", "refs/heads/landed/dev"], { cwd: remote });
    server = await startFakeHttpServer();
    backend = await createFakeGitHubRepository("acme", "backend", server);
    backend.setPull({
      number: 7,
      title: "Wallet limits",
      state: "open",
      headRef: "feature/wallet",
      headSha: await runGit(["rev-parse", "feature/wallet"], { cwd: remote }),
      baseRef: "dev",
      updatedAt: UPDATED,
    });
    secretStore = createMemorySecretStore();
    service = await openService();
    const profileId = (await service.addAccountProfile({ ...workProfile, tokenSource: "keychain" }))
      .id;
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
  });

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      status.before = undefined;
      tracking.before = undefined;
      service?.close();
      await server?.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("has no snapshot before any status run", async () => {
    expect(await service.getMatrixSnapshot()).toBeNull();
  });

  it("cause: after a relaunch, getMatrix waits for a full status run over the mirrors", async () => {
    await service.syncAllRepositories();
    await relaunch();
    status.calls = 0;
    const held = gate();
    status.before = () => held.opened;

    const matrix = service.getMatrix();

    // The kept status lived in memory only, so the first read after a relaunch runs status again.
    await expect.poll(() => status.calls, { timeout: 5_000 }).toBe(1);
    expect(await settlesSoon(matrix)).toBe(false);
    held.open();
    expect((await matrix).length).toBeGreaterThan(0);
  });

  it("after a relaunch, gives the last computed matrix at once, labelled with when it ran", async () => {
    await service.syncAllRepositories();
    const before = await service.getMatrix();
    await relaunch();
    status.calls = 0;
    // Held for good: the snapshot must not need it.
    status.before = () => gate().opened;
    backend.takeRequests();

    const snapshot = await service.getMatrixSnapshot();

    expect(status.calls).toBe(0);
    expect(snapshot?.asOf).toBe(START.toISOString());
    expect(snapshot?.rows).toEqual(before);
    expect(backend.takeRequests()).toEqual([]);
  });

  it("filters the snapshot as getMatrix filters", async () => {
    await service.syncAllRepositories();
    await relaunch();

    const snapshot = await service.getMatrixSnapshot({ text: "nothing-matches-this" });

    expect(snapshot).toEqual({ rows: [], asOf: START.toISOString() });
  });

  it("is not blocked by a running sync: neither its fetch, under the mirror lock, nor its status run", async () => {
    await service.syncAllRepositories();
    await relaunch();

    const inFetch = gate();
    const fetchReached = gate();
    tracking.before = async () => {
      tracking.before = undefined;
      fetchReached.open();
      await inFetch.opened;
    };
    const inStatus = gate();
    const statusReached = gate();
    status.before = async () => {
      status.before = undefined;
      statusReached.open();
      await inStatus.opened;
    };
    const sync = service.syncAllRepositories();

    await fetchReached.opened;
    expect(await settlesSoon(service.getMatrixSnapshot())).toBe(true);
    inFetch.open();
    await statusReached.opened;
    const duringStatus = service.getMatrixSnapshot();
    expect(await settlesSoon(duringStatus)).toBe(true);
    expect((await duringStatus)?.asOf).toBe(START.toISOString());
    inStatus.open();
    await sync;
  });

  it("moves to the new data once the background sync has run", async () => {
    await service.syncAllRepositories();
    await relaunch();
    const wallet = (await service.getFeature("backend:feature/wallet")).id;
    const before = await service.getMatrixSnapshot();
    expect(statusCells(before?.rows.find((row) => row.feature.id === wallet)).dev).toBe("pr-open");

    await runGit(["update-ref", "refs/heads/dev", landedDev], { cwd: remote });
    clock.now = LATER;
    await service.syncAllRepositories();

    const after = await service.getMatrixSnapshot();
    expect(after?.asOf).toBe(LATER.toISOString());
    expect(statusCells(after?.rows.find((row) => row.feature.id === wallet)).dev).toBe("in");
    expect(after?.rows).toEqual(await service.getMatrix());
  });

  it("writes no snapshot from a service opened without keepStatusSnapshot, as the CLI opens it", async () => {
    service.close();
    service = await openService(false);

    await service.syncAllRepositories();
    expect((await service.getMatrix()).length).toBeGreaterThan(0);

    expect(storedSnapshot()).toBeUndefined();
    expect(await service.getMatrixSnapshot()).toBeNull();
  });

  it("writes the snapshot from a service opened with keepStatusSnapshot", async () => {
    await service.syncAllRepositories();

    expect(storedSnapshot()?.computedAt).toBe(START.toISOString());
  });

  it("leaves out cells of an environment removed after the snapshot", async () => {
    await service.syncAllRepositories();
    const wallet = (await service.getFeature("backend:feature/wallet")).id;
    await relaunch();
    expect(environmentsOf((await service.getMatrixSnapshot())?.rows[0])).toEqual([
      "dev",
      "uat",
      "master",
    ]);
    status.before = () => gate().opened;

    await service.updateEnvironments(
      (await service.listEnvironments()).filter(({ name }) => name !== "uat"),
    );
    const snapshot = await service.getMatrixSnapshot();

    const row = snapshot?.rows.find((each) => each.feature.id === wallet);
    expect(environmentsOf(row)).toEqual(["dev", "master"]);
    expect(statusCells(row)).toEqual({ dev: "pr-open", master: "missing" });
    expect(await service.getMatrixSnapshot({ status: "pr-open" })).toMatchObject({
      rows: [{ feature: { id: wallet } }],
    });
  });

  it("shows no status for a feature archived after the snapshot, and no row for one deleted", async () => {
    const archived = await service.createFeature({ title: "To archive", kind: "bug" });
    const deleted = await service.createFeature({ title: "To delete", kind: "bug" });
    await service.syncAllRepositories();
    const before = (await service.getMatrixSnapshot())?.rows.map(({ feature }) => feature.id);
    expect(before).toEqual(expect.arrayContaining([archived.id, deleted.id]));
    await relaunch();
    status.before = () => gate().opened;

    await service.archiveFeature(archived.id);
    const database = openDatabase(dataDirectory);
    try {
      database.prepare("DELETE FROM features WHERE id = ?").run(deleted.id);
    } finally {
      database.close();
    }

    const ids = (await service.getMatrixSnapshot())?.rows.map(({ feature }) => feature.id);
    expect(ids).not.toContain(archived.id);
    expect(ids).not.toContain(deleted.id);
    const archivedRows = (await service.getMatrixSnapshot({ state: "archived" }))?.rows;
    expect(archivedRows?.find(({ feature }) => feature.id === archived.id)?.status).toBeNull();
    expect(archivedRows?.map(({ feature }) => feature.id)).not.toContain(deleted.id);
  });
});
