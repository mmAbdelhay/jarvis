import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createFixtureRepo, startFakeHttpServer } from "./__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "./__fixtures__/index.js";
import type { PullRequest, Repository } from "@jarvis/core/tracker";

import {
  createFakeGitHubRepository,
  type FakeGitHubRepository,
  rateLimitedResponse,
} from "./__fixtures__/fake-github-repository.js";
import { workProfile } from "./__fixtures__/test-database.js";

import { createMemorySecretStore } from "./accounts/secret-store.js";
import { NotFoundError, ServiceClosedError, SettingsValidationError } from "@jarvis/core/tracker";
import { GitError, runGit } from "./git/run.js";
import { classifyFetchError } from "./mirror/mirror-errors.js";
import { CommandError } from "./process/run-command.js";
import { getPullRequest, upsertPullRequest } from "./settings/pull-requests.js";
import { setRepositoryEnabled } from "./settings/repositories.js";
import {
  recordRateLimitReset,
  recordRepositorySettings,
  recordSyncFailure,
} from "./settings/repository-sync.js";
import { openDatabase } from "./store/database.js";
import { createSyncScheduler } from "@jarvis/core/tracker";
import type { SyncSchedulerTimer } from "@jarvis/core/tracker";
import { TrackerService } from "./tracker-service.js";

const headFetchEnvironments = vi.hoisted(() => [] as unknown[]);
const mirrorFetch = vi.hoisted(() => ({ before: undefined as (() => void) | undefined }));
// Jarvis: the platform each fetch was given, kept apart so PT's assertions stay as they are.
const fetchPlatforms = vi.hoisted(() => [] as Array<[string, NodeJS.Platform | undefined]>);

vi.mock("./mirror/mirror-git.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mirror/mirror-git.js")>();
  return {
    ...actual,
    fetchMirror: (options: Parameters<typeof actual.fetchMirror>[0]) => {
      mirrorFetch.before?.();
      fetchPlatforms.push(["mirror", options.platform]);
      return actual.fetchMirror(options);
    },
    fetchMirrorPullRequestHead: (
      options: Parameters<typeof actual.fetchMirrorPullRequestHead>[0],
    ) => {
      headFetchEnvironments.push(options.baseEnvironment);
      fetchPlatforms.push(["head", options.platform]);
      return actual.fetchMirrorPullRequestHead(options);
    },
  };
});

const TOKEN = "ghp_serviceSyncToken1234567890";
const OTHER_TOKEN = "ghp_otherProfileToken1234567890";
const START = new Date("2026-06-30T12:00:00.000Z");
const UPDATED = "2026-06-20T00:00:00Z";
const SERVER_ERROR = { status: 500, body: { message: "Boom" } };
const UNAUTHORIZED = { status: 401, body: { message: "Bad credentials" } };
const backendSettingsPath = /^\/repos\/acme\/backend$/u;
const SSH_DENIED_STDERR =
  "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n";

// A row put straight in the store, for what the name guard must hide.
const storedPullRequest = (repositoryId: string): PullRequest => ({
  repositoryId,
  number: 99,
  title: "Left behind",
  body: null,
  authorLogin: null,
  headRef: "feature/left-behind",
  headSha: "abc123",
  headRepositoryFullName: null,
  baseRef: "master",
  state: "open",
  draft: false,
  mergeableState: "unknown",
  checksState: "none",
  reviewState: "pending",
  mergeCommitSha: null,
  mergeMethodGuess: null,
  url: "https://github.com/acme/backend/pull/99",
  labels: [],
  links: [],
  createdAt: UPDATED,
  updatedAt: UPDATED,
  mergedAt: null,
  closedAt: null,
});

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });

interface Gate {
  reached: Promise<void>;
  open: () => void;
  hold: () => Promise<void>;
}

const createGate = (): Gate => {
  let reach!: () => void;
  let open!: () => void;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    reached,
    open,
    hold: () => {
      reach();
      return opened;
    },
  };
};

// Each test opens a real store (an fsync per commit) and syncs real git mirrors: 5 s is too tight under load.
describe("TrackerService GitHub sync", { timeout: 30_000 }, () => {
  let fixture: FixtureRepo;
  let tip: string;
  let forkOnlyTip: string;
  let workspace: string;
  let dataDirectory: string;
  let server: FakeHttpServer;
  let backend: FakeGitHubRepository;
  let frontend: FakeGitHubRepository;
  let service: TrackerService;
  let secretStore: ReturnType<typeof createMemorySecretStore>;
  let profileId: string;
  let clock: Date;
  // Runs before each GitHub call; a test uses it to hold a call open or act in the middle of a run.
  let beforeFetch: ((url: string) => Promise<void> | void) | undefined;
  const baseEnvironment = { ...process.env, TRACKER_TEST_MARKER: "injected" };

  const remoteFor = ({ owner, name }: Pick<Repository, "owner" | "name">) =>
    join(workspace, "remotes", `${owner}-${name}.git`);

  const makeRemote = (name: string) =>
    runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remoteFor({ owner: "acme", name })]);

  const withDatabase = <Result>(
    work: (database: ReturnType<typeof openDatabase>) => Result,
  ): Result => {
    const database = openDatabase(dataDirectory);
    try {
      return work(database);
    } finally {
      database.close();
    }
  };

  const setEnabled = (id: string, enabled: boolean) => {
    withDatabase((database) => setRepositoryEnabled(database, id, enabled));
  };

  const addRepository = async (
    name: string,
    { enabled = true, remote = true, accountProfileId = profileId } = {},
  ) => {
    const repository = await service.addRepository({
      owner: "acme",
      name,
      label: name,
      accountProfileId,
    });
    if (remote) {
      await makeRemote(name);
    }
    if (enabled) {
      setEnabled(repository.id, true);
    }
    return repository;
  };

  // The fakes share a server, so its log holds both repos' requests.
  const paths = (fake: FakeGitHubRepository) => {
    const prefix = fake === backend ? "/repos/acme/backend" : "/repos/acme/frontend";
    return fake
      .takeRequests()
      .map(({ path }) => path)
      .filter((path) => path.startsWith(prefix));
  };

  const storedNumbers = async (id: string) =>
    (await service.listPullRequests(id)).map(({ number }) => number).sort((a, b) => a - b);

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    tip = await fixture.commit("initial", { "README.md": "hello\n" });
    await fixture.branch("fork-work");
    forkOnlyTip = await fixture.commit("fork work", { "fork.txt": "fork\n" });
    await fixture.checkout("master");
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-service-sync-"));
    dataDirectory = join(workspace, "data");
    await mkdir(join(workspace, "remotes"));
    clock = START;
    beforeFetch = undefined;
    mirrorFetch.before = undefined;
    headFetchEnvironments.length = 0;
    fetchPlatforms.length = 0;
    secretStore = createMemorySecretStore();
    server = await startFakeHttpServer();
    backend = await createFakeGitHubRepository("acme", "backend", server);
    frontend = await createFakeGitHubRepository("acme", "frontend", server);
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore,
      githubBaseUrl: server.url,
      baseEnvironment,
      fetch: async (input, init) => {
        await beforeFetch?.(input instanceof Request ? input.url : input.toString());
        return globalThis.fetch(input, init);
      },
      testing: { mirrorRemoteUrl: remoteFor, now: () => clock },
    });
    profileId = (await service.addAccountProfile({ ...workProfile, tokenSource: "keychain" })).id;
    await service.setProfileToken(profileId, TOKEN);
  });

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      service?.close();
      await server?.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  describe("syncRepository", () => {
    it("fetches the mirror first, then stores the PRs and settings, with GET only", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      let mirrorDoneAtFirstCall: string | undefined;
      beforeFetch = async () => {
        beforeFetch = undefined;
        mirrorDoneAtFirstCall = (await service.getMirrorStatus(repository.id))?.lastSuccessAt;
      };

      const result = await service.syncRepository(repository.id);

      expect(mirrorDoneAtFirstCall).toBeDefined();
      expect(result).toMatchObject({
        repositoryId: repository.id,
        outcome: "synced",
        mirror: { outcome: "synced" },
        github: { outcome: "synced", counts: { written: 1 } },
      });
      expect(await storedNumbers(repository.id)).toEqual([1]);
      expect(await service.listRepositoryBranches(repository.id)).not.toEqual([]);
      const overview = await service.getSyncStatus(repository.id);
      expect(overview.status).toMatchObject({
        fullName: "acme/backend",
        defaultBranch: "master",
        updatedAtWatermark: UPDATED,
        lastSuccessAt: START.toISOString(),
      });
      expect(new Set(backend.requests.map(({ method }) => method))).toEqual(new Set(["GET"]));
    });

    it("uses the token of the repo’s own profile and never returns it", async () => {
      const other = await service.addAccountProfile({
        ...workProfile,
        label: "other",
        githubLogin: "jane-other",
        tokenSource: "keychain",
      });
      await service.setProfileToken(other.id, OTHER_TOKEN);
      const first = await addRepository("backend");
      const second = await addRepository("frontend", { accountProfileId: other.id });
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      frontend.setPull({ number: 2, headSha: tip, updatedAt: UPDATED });

      const results = [
        await service.syncRepository(first.id),
        await service.syncRepository(second.id),
      ];

      const authorization = (prefix: string) => [
        ...new Set(
          server.requests
            .filter(({ path }) => path.startsWith(prefix))
            .map(({ headers }) => headers.authorization),
        ),
      ];
      expect(authorization("/repos/acme/backend")).toEqual([`Bearer ${TOKEN}`]);
      expect(authorization("/repos/acme/frontend")).toEqual([`Bearer ${OTHER_TOKEN}`]);
      const reported = JSON.stringify([
        results,
        await service.getSyncStatus(),
        await service.listPullRequests(first.id),
      ]);
      expect(reported).not.toContain(TOKEN);
      expect(reported).not.toContain(OTHER_TOKEN);
    });

    it("holds the per-repo lock, so a mirror sync of the same repo waits for the whole run", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      const gate = createGate();
      beforeFetch = () => gate.hold();

      const running = service.syncRepository(repository.id);
      await gate.reached;
      let mirrorFinished = false;
      const mirror = service.syncRepositoryMirror(repository.id).then((result) => {
        mirrorFinished = true;
        return result;
      });
      await wait(100);

      expect(mirrorFinished).toBe(false);

      beforeFetch = undefined;
      gate.open();
      await running;
      expect((await mirror).outcome).toBe("synced");
    });

    it("a mirror failure does not stop the GitHub part, and the result reports both", async () => {
      const repository = await addRepository("backend", { remote: false });
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });

      const result = await service.syncRepository(repository.id);

      expect(result.mirror.outcome).toBe("failed");
      expect(result.mirror.message).toBeTruthy();
      expect(result.github.outcome).toBe("synced");
      expect(result.outcome).toBe("partial");
      expect(result.message).toContain("mirror");
      expect(await storedNumbers(repository.id)).toEqual([1]);
    });

    it("reports a GitHub failure with a good mirror as the GitHub outcome", async () => {
      const repository = await addRepository("backend");
      backend.failOn(backendSettingsPath, SERVER_ERROR);

      const result = await service.syncRepository(repository.id);

      expect(result).toMatchObject({
        outcome: "failed",
        mirror: { outcome: "synced" },
        github: { outcome: "failed" },
      });
      expect(result.message).toBeTruthy();
    });

    it("represents a partial GitHub run", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      backend.setPull({ number: 2, headSha: tip, updatedAt: UPDATED });
      backend.failOn(/\/pulls\/1$/u, SERVER_ERROR);

      const result = await service.syncRepository(repository.id);

      expect(result).toMatchObject({
        outcome: "partial",
        github: { outcome: "partial", failedPullRequests: [1] },
      });
    });

    it("fetches a missing PR head with real git, using the injected environment", async () => {
      const repository = await addRepository("backend");
      const remote = remoteFor(repository);
      await runGit([`--git-dir=${remote}`, "update-ref", "refs/pull/7/head", forkOnlyTip]);
      await runGit([`--git-dir=${remote}`, "update-ref", "-d", "refs/heads/fork-work"]);
      backend.setPull({ number: 7, headSha: forkOnlyTip, updatedAt: UPDATED });

      const result = await service.syncRepository(repository.id);

      expect(result.github).toMatchObject({ outcome: "synced", counts: { headsFetched: 1 } });
      expect(headFetchEnvironments).toEqual([baseEnvironment]);
      const mirror = join(dataDirectory, "mirrors", `${repository.id}.git`);
      const head = await runGit([`--git-dir=${mirror}`, "rev-parse", "refs/pull/7/head"]);
      expect(head.trim()).toBe(forkOnlyTip);
    });

    // Jarvis: the platform comes from the entry point; a timed-out git fetch is stopped with it.
    it("passes its platform to the mirror fetch and the PR head fetch", async () => {
      service.close();
      service = await TrackerService.open({
        platform: "win32",
        dataDirectory,
        secretStore,
        githubBaseUrl: server.url,
        baseEnvironment,
        testing: { mirrorRemoteUrl: remoteFor, now: () => clock },
      });
      const repository = await addRepository("backend");
      const remote = remoteFor(repository);
      await runGit([`--git-dir=${remote}`, "update-ref", "refs/pull/7/head", forkOnlyTip]);
      await runGit([`--git-dir=${remote}`, "update-ref", "-d", "refs/heads/fork-work"]);
      backend.setPull({ number: 7, headSha: forkOnlyTip, updatedAt: UPDATED });

      const result = await service.syncRepository(repository.id);

      expect(result.github).toMatchObject({ outcome: "synced", counts: { headsFetched: 1 } });
      expect(fetchPlatforms).toEqual([
        ["mirror", "win32"],
        ["head", "win32"],
      ]);
    });

    it("reads the first-sync window from the settings", async () => {
      const repository = await addRepository("backend");
      await service.updateSettings({ firstSyncWindowDays: 7 });
      backend.setPull({
        number: 1,
        headSha: tip,
        state: "closed",
        updatedAt: UPDATED,
        closedAt: UPDATED,
      });

      await service.syncRepository(repository.id);

      // Closed ten days before the clock, so outside a seven-day window.
      expect(await storedNumbers(repository.id)).toEqual([]);
    });

    it("skips a disabled repo with a reason and keeps its stored PRs", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      await service.syncRepository(repository.id);
      setEnabled(repository.id, false);
      backend.takeRequests();

      const result = await service.syncRepository(repository.id);

      expect(result.outcome).toBe("skipped");
      expect(result.mirror.outcome).toBe("skipped");
      expect(result.github.outcome).toBe("skipped");
      expect(result.message).toContain("disabled");
      expect(paths(backend)).toEqual([]);
      expect(await storedNumbers(repository.id)).toEqual([1]);
    });

    it("rejects an unknown id or a bad one as other methods do", async () => {
      await expect(service.syncRepository("missing")).rejects.toBeInstanceOf(NotFoundError);
      await expect(service.syncRepository("")).rejects.toBeInstanceOf(SettingsValidationError);
    });

    it("rejects after close", async () => {
      const repository = await addRepository("backend");
      service.close();
      await expect(service.syncRepository(repository.id)).rejects.toBeInstanceOf(
        ServiceClosedError,
      );
    });

    it("rejects with ServiceClosedError when the service closes in the middle of a run", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      const gate = createGate();
      beforeFetch = () => gate.hold();

      const running = service.syncRepository(repository.id);
      await gate.reached;
      service.close();
      gate.open();

      await expect(running).rejects.toBeInstanceOf(ServiceClosedError);
    });

    it("rejects with NotFoundError when the repo is removed in the middle of a run", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      const gate = createGate();
      beforeFetch = () => gate.hold();

      const running = service.syncRepository(repository.id);
      await gate.reached;
      await service.removeRepository(repository.id);
      gate.open();

      await expect(running).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe("syncAllRepositories", () => {
    it("syncs every enabled repo one at a time and reports disabled ones as skipped", async () => {
      const first = await addRepository("backend");
      const second = await addRepository("frontend");
      const off = await addRepository("disabled-repo", { enabled: false, remote: false });
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      frontend.setPull({ number: 2, headSha: tip, updatedAt: UPDATED });
      let running = 0;
      let mostAtOnce = 0;
      beforeFetch = async () => {
        running += 1;
        mostAtOnce = Math.max(mostAtOnce, running);
        await wait(1);
        running -= 1;
      };

      const results = await service.syncAllRepositories();

      expect(
        Object.fromEntries(results.map(({ repositoryId, outcome }) => [repositoryId, outcome])),
      ).toEqual({ [first.id]: "synced", [second.id]: "synced", [off.id]: "skipped" });
      expect(mostAtOnce).toBe(1);
      expect(await storedNumbers(first.id)).toEqual([1]);
      expect(await storedNumbers(second.id)).toEqual([2]);
    });

    it("one repo failing does not stop the others", async () => {
      const first = await addRepository("backend");
      const second = await addRepository("frontend");
      frontend.setPull({ number: 2, headSha: tip, updatedAt: UPDATED });
      backend.failOn(backendSettingsPath, SERVER_ERROR);

      const results = await service.syncAllRepositories();

      expect(results.map(({ outcome }) => outcome)).toEqual(["failed", "synced"]);
      expect(results[0]?.repositoryId).toBe(first.id);
      expect(await storedNumbers(second.id)).toEqual([2]);
    });

    it("leaves out a repo removed while it ran and still syncs the rest", async () => {
      const first = await addRepository("backend");
      const second = await addRepository("frontend");
      frontend.setPull({ number: 2, headSha: tip, updatedAt: UPDATED });
      const gate = createGate();
      beforeFetch = (url) => (url.includes("/acme/backend") ? gate.hold() : undefined);

      const running = service.syncAllRepositories();
      await gate.reached;
      await service.removeRepository(first.id);
      gate.open();
      const results = await running;

      expect(results.map(({ repositoryId }) => repositoryId)).toEqual([second.id]);
    });

    it("rejects when the service closes in the middle", async () => {
      await addRepository("backend");
      const gate = createGate();
      beforeFetch = () => gate.hold();

      const running = service.syncAllRepositories();
      await gate.reached;
      service.close();
      gate.open();

      await expect(running).rejects.toBeInstanceOf(ServiceClosedError);
    });
  });

  describe("account problem", () => {
    it("shows a 401 per repo, pointing at repo check, and the repo stays enabled", async () => {
      const repository = await addRepository("backend");
      backend.failOn(backendSettingsPath, UNAUTHORIZED);

      const result = await service.syncRepository(repository.id);

      expect(result.outcome).toBe("account-problem");
      expect(result.message).toContain("repo check");
      expect(result.message).toContain("run the repo check again in Settings → Tracker");
      const overview = await service.getSyncStatus(repository.id);
      expect(overview.accountProblem?.message).toContain("repo check");
      expect(overview.enabled).toBe(true);
      expect((await service.findRepository("backend")).enabled).toBe(true);
    });

    it("treats a token that cannot be read as an account problem", async () => {
      const repository = await addRepository("backend");
      // Clearing the token also disables the repo; a token lost later would leave it enabled.
      await service.clearProfileToken(profileId);
      setEnabled(repository.id, true);

      const result = await service.syncRepository(repository.id);

      expect(result.outcome).toBe("account-problem");
      expect((await service.getSyncStatus(repository.id)).accountProblem).toBeDefined();
      expect((await service.findRepository("backend")).enabled).toBe(true);
    });

    it("treats gh failing to run as an account problem and asks for the profile’s login", async () => {
      const calls: string[][] = [];
      const ghService = await TrackerService.open({
        platform: process.platform,
        dataDirectory: join(workspace, "gh-data"),
        githubBaseUrl: server.url,
        commandRunner: (_command, args) => {
          calls.push([...args]);
          return Promise.reject(new CommandError("gh", "not-found", "gh was not found."));
        },
        testing: { mirrorRemoteUrl: remoteFor, now: () => clock },
      });
      try {
        const profile = await ghService.addAccountProfile(workProfile);
        const repository = await ghService.addRepository({
          owner: "acme",
          name: "backend",
          label: "backend",
          accountProfileId: profile.id,
        });
        await makeRemote("backend");
        const database = openDatabase(join(workspace, "gh-data"));
        setRepositoryEnabled(database, repository.id, true);
        database.close();

        const result = await ghService.syncRepository(repository.id);

        expect(result.outcome).toBe("account-problem");
        expect(calls.flat()).toContain("jane-work");
      } finally {
        ghService.close();
      }
    });

    it.each<[string, CommandError]>([
      ["timing out", new CommandError("gh", "timeout", "gh did not finish in time.")],
      ["failing to spawn", new CommandError("gh", "failed", "gh could not be started.")],
    ])("treats gh %s as an account problem", async (_how, error) => {
      const ghService = await TrackerService.open({
        platform: process.platform,
        dataDirectory: join(workspace, "gh-data"),
        githubBaseUrl: server.url,
        commandRunner: () => Promise.reject(error),
        testing: { mirrorRemoteUrl: remoteFor, now: () => clock },
      });
      try {
        const profile = await ghService.addAccountProfile(workProfile);
        const repository = await ghService.addRepository({
          owner: "acme",
          name: "backend",
          label: "backend",
          accountProfileId: profile.id,
        });
        await makeRemote("backend");
        const database = openDatabase(join(workspace, "gh-data"));
        setRepositoryEnabled(database, repository.id, true);
        database.close();

        const result = await ghService.syncRepository(repository.id);

        expect(result.outcome).toBe("account-problem");
        expect(result.message).toContain(`gh could not run: ${error.message}`);
        const overview = await ghService.getSyncStatus(repository.id);
        expect(overview.accountProblem?.message).toContain("gh could not run");
      } finally {
        ghService.close();
      }
    });

    it.each([
      ["403", { status: 403, body: { message: "Forbidden" } }],
      ["404", { status: 404, body: { message: "Not Found" } }],
    ])("shows a %s on the repo, and a later good run clears it", async (_status, response) => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      backend.failOn(backendSettingsPath, response);

      const result = await service.syncRepository(repository.id);

      expect(result.outcome).toBe("account-problem");
      const failing = await service.getSyncStatus(repository.id);
      expect(failing.accountProblem?.message).toContain("repo check");
      expect(failing.enabled).toBe(true);

      const later = await service.syncRepository(repository.id);

      expect(later.outcome).toBe("synced");
      const cleared = await service.getSyncStatus(repository.id);
      expect(cleared.accountProblem).toBeUndefined();
      expect(cleared.status?.lastError).toBeUndefined();
    });

    it("keeps the token out of a bad-credentials failure", async () => {
      const repository = await addRepository("backend");
      backend.failOn(backendSettingsPath, {
        status: 401,
        body: { message: `Bad credentials for ${TOKEN}` },
      });

      const result = await service.syncRepository(repository.id);

      expect(result.outcome).toBe("account-problem");
      const reported = JSON.stringify([result, await service.getSyncStatus(repository.id)]);
      expect(reported).not.toContain(TOKEN);
    });

    it("keeps the token out of a network failure, even if fetch quotes it", async () => {
      const repository = await addRepository("backend");
      beforeFetch = () => {
        throw new TypeError(`fetch failed: invalid header Bearer ${TOKEN}`);
      };

      const result = await service.syncRepository(repository.id);

      expect(result.github).toMatchObject({ outcome: "failed", kind: "network" });
      const reported = JSON.stringify([result, await service.getSyncStatus(repository.id)]);
      expect(reported).toContain("could not reach GitHub");
      expect(reported).not.toContain(TOKEN);
    });

    it("a sync never enables a disabled repo", async () => {
      const repository = await addRepository("backend", { enabled: false });

      await service.syncRepository(repository.id);

      expect((await service.getSyncStatus(repository.id)).enabled).toBe(false);
    });

    it("a generic failure is not shown as an account problem", async () => {
      const repository = await addRepository("backend");
      backend.failOn(backendSettingsPath, SERVER_ERROR);

      await service.syncRepository(repository.id);

      const overview = await service.getSyncStatus(repository.id);
      expect(overview.accountProblem).toBeUndefined();
      expect(overview.status?.lastError).toBeDefined();
    });
  });

  describe("getSyncStatus", () => {
    it("reports one repo or all of them, even before any sync", async () => {
      const first = await addRepository("backend");
      const second = await addRepository("frontend", { enabled: false, remote: false });

      expect(await service.getSyncStatus(first.id)).toEqual({
        repositoryId: first.id,
        label: "backend",
        owner: "acme",
        name: "backend",
        enabled: true,
      });
      expect((await service.getSyncStatus()).map(({ repositoryId }) => repositoryId)).toEqual([
        first.id,
        second.id,
      ]);
    });

    it("rejects an unknown id", async () => {
      await expect(service.getSyncStatus("missing")).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe("listPullRequests", () => {
    it("filters by state and rejects an unknown filter", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      backend.setPull({
        number: 2,
        headSha: tip,
        state: "closed",
        updatedAt: UPDATED,
        closedAt: UPDATED,
      });
      await service.syncRepository(repository.id);

      const open = await service.listPullRequests(repository.id, { state: "open" });
      expect(open.map(({ number }) => number)).toEqual([1]);
      await expect(
        service.listPullRequests(repository.id, { state: "nope" } as never),
      ).rejects.toBeInstanceOf(SettingsValidationError);
      await expect(service.listPullRequests("missing")).rejects.toBeInstanceOf(NotFoundError);
    });

    it("serves nothing after a rename, even if old rows were left behind", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      await service.syncRepository(repository.id);

      // The rename itself wipes rows, so the guard is tested with rows whose name no longer matches.
      withDatabase((database) =>
        recordRepositorySettings(database, repository.id, {
          fullName: "someone-else/other",
          firstSyncWindowDays: 90,
          defaultBranch: "master",
          allowMergeCommit: undefined,
          allowSquashMerge: undefined,
          allowRebaseMerge: undefined,
          deleteBranchOnMerge: undefined,
        }),
      );

      expect(await service.listPullRequests(repository.id)).toEqual([]);
    });

    it("serves nothing after a real rename", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      await service.syncRepository(repository.id);

      await service.updateRepository(repository.id, { name: "renamed" });
      // The rename wiped the rows; one back in the store shows it's the name check that hides it.
      withDatabase((database) => {
        upsertPullRequest(database, storedPullRequest(repository.id));
        expect(getPullRequest(database, repository.id, 99)).toBeDefined();
      });

      expect(await service.listPullRequests(repository.id)).toEqual([]);
    });

    it("keeps serving after a case-only rename", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      await service.syncRepository(repository.id);

      await service.updateRepository(repository.id, { owner: "ACME", name: "Backend" });

      expect(await storedNumbers(repository.id)).toEqual([1]);
    });

    it("is empty for a repo never synced", async () => {
      const repository = await addRepository("backend");
      withDatabase((database) => {
        upsertPullRequest(database, storedPullRequest(repository.id));
        expect(getPullRequest(database, repository.id, 99)).toBeDefined();
      });

      expect(await service.listPullRequests(repository.id)).toEqual([]);
    });
  });

  describe("rate limits", () => {
    const rateLimit = () => {
      backend.failOn(backendSettingsPath, rateLimitedResponse({ "retry-after": "60" }));
    };

    const setFailure = (id: string, kind: string, resetAt: Date) => {
      withDatabase((database) => {
        recordSyncFailure(database, id, { at: clock, kind, message: "an old failure" });
        recordRateLimitReset(database, id, resetAt);
      });
    };

    it("skips only the GitHub half until the reset: the mirror still fetches, then it resumes", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      rateLimit();

      const limited = await service.syncRepository(repository.id);
      expect(limited.outcome).toBe("rate-limited");
      const resetAt = new Date(START.getTime() + 60 * 1000).toISOString();
      expect(limited.github).toMatchObject({ resetAt });
      expect((await service.getSyncStatus(repository.id)).rateLimitedUntil).toBe(resetAt);
      backend.takeRequests();
      let mirrorFetches = 0;
      mirrorFetch.before = () => {
        mirrorFetches += 1;
      };

      clock = new Date(START.getTime() + 30 * 1000);
      const waiting = await service.syncRepository(repository.id);

      expect(waiting.outcome).toBe("rate-limited");
      expect(waiting.github).toMatchObject({ resetAt, counts: { written: 0 } });
      expect(waiting.mirror.outcome).toBe("synced");
      expect(mirrorFetches).toBe(1);
      expect(paths(backend)).toEqual([]);

      clock = new Date(START.getTime() + 61 * 1000);
      const resumed = await service.syncRepository(repository.id);

      expect(resumed.outcome).toBe("synced");
      expect(await storedNumbers(repository.id)).toEqual([1]);
      expect((await service.getSyncStatus(repository.id)).rateLimitedUntil).toBeUndefined();
    });

    it("syncAllRepositories honours it for that repo and still syncs the others", async () => {
      const first = await addRepository("backend");
      const second = await addRepository("frontend");
      frontend.setPull({ number: 2, headSha: tip, updatedAt: UPDATED });
      rateLimit();
      await service.syncRepository(first.id);
      backend.takeRequests();

      const results = await service.syncAllRepositories();

      expect(results.map(({ outcome }) => outcome)).toEqual(["rate-limited", "synced"]);
      expect(paths(backend)).toEqual([]);
      expect(await storedNumbers(second.id)).toEqual([2]);
    });

    it("ignores a reset left behind by another kind of failure", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      await service.syncRepository(repository.id);
      setFailure(repository.id, "network", new Date(START.getTime() + 30 * 60 * 1000));
      backend.takeRequests();

      expect((await service.getSyncStatus(repository.id)).rateLimitedUntil).toBeUndefined();
      const result = await service.syncRepository(repository.id);

      expect(result.outcome).toBe("synced");
      expect(paths(backend)).not.toEqual([]);
    });

    it("ignores a rate limit whose reset has passed", async () => {
      const repository = await addRepository("backend");
      setFailure(repository.id, "rate-limited", new Date(START.getTime() - 1000));

      expect((await service.syncRepository(repository.id)).outcome).toBe("synced");
    });

    it("ignores a reset further away than GitHub can ask for, as after a clock change", async () => {
      const repository = await addRepository("backend");
      setFailure(repository.id, "rate-limited", new Date(START.getTime() + 48 * 60 * 60 * 1000));

      expect((await service.syncRepository(repository.id)).outcome).toBe("synced");
    });

    it("a disabled repo reads as skipped even while rate limited", async () => {
      const repository = await addRepository("backend", { enabled: false });
      setFailure(repository.id, "rate-limited", new Date(START.getTime() + 1000));

      expect((await service.syncRepository(repository.id)).outcome).toBe("skipped");
    });

    describe("when the token or account changes", () => {
      const RESET = new Date(START.getTime() + 30 * 60 * 1000);

      const limitedRepository = async () => {
        const repository = await addRepository("backend");
        setFailure(repository.id, "rate-limited", RESET);
        return repository;
      };

      const resetOf = async (id: string) =>
        (await service.getSyncStatus(id)).status?.rateLimitResetAt;

      const expectCleared = async (id: string) => {
        expect(await resetOf(id)).toBeUndefined();
        expect((await service.getSyncStatus(id)).rateLimitedUntil).toBeUndefined();
        // Only the wait goes: what the last attempt said stays until the next run.
        expect((await service.getSyncStatus(id)).status?.lastError?.kind).toBe("rate-limited");
      };

      const addOtherProfile = () =>
        service.addAccountProfile({
          ...workProfile,
          label: "other",
          githubLogin: "jane-other",
          tokenSource: "keychain",
        });

      it("a pasted token clears it for that profile’s repos only", async () => {
        const repository = await limitedRepository();
        const other = await addOtherProfile();
        const unrelated = await addRepository("frontend", { accountProfileId: other.id });
        setFailure(unrelated.id, "rate-limited", RESET);

        await service.setProfileToken(profileId, OTHER_TOKEN);

        await expectCleared(repository.id);
        expect(await resetOf(unrelated.id)).toBe(RESET.toISOString());
      });

      it("removing the token clears it", async () => {
        const repository = await limitedRepository();

        await service.clearProfileToken(profileId);

        await expectCleared(repository.id);
      });

      it("moving the repo to another profile clears it", async () => {
        const repository = await limitedRepository();
        const other = await addOtherProfile();

        await service.updateRepository(repository.id, { accountProfileId: other.id });

        await expectCleared(repository.id);
      });

      it("a new login on the profile clears it", async () => {
        const repository = await limitedRepository();

        await service.updateAccountProfile(profileId, { githubLogin: "jane-new" });

        await expectCleared(repository.id);
      });

      it.each<[string, () => Promise<unknown>]>([
        [
          "a case-only login edit",
          () => service.updateAccountProfile(profileId, { githubLogin: "Jane-Work" }),
        ],
        [
          "a commit name edit",
          () => service.updateAccountProfile(profileId, { commitName: "J. Doe" }),
        ],
      ])("%s keeps it", async (_change, change) => {
        const repository = await limitedRepository();

        await change();

        expect(await resetOf(repository.id)).toBe(RESET.toISOString());
      });

      it("repo edits that keep its profile keep it", async () => {
        const repository = await limitedRepository();

        await service.updateRepository(repository.id, {
          label: "renamed-label",
          accountProfileId: profileId,
        });

        expect(await resetOf(repository.id)).toBe(RESET.toISOString());
      });

      it("clearing a gh profile’s leftover pasted token keeps it: gh’s token is unchanged", async () => {
        const ghProfile = await service.addAccountProfile({ ...workProfile, label: "gh-work" });
        const repository = await addRepository("backend", { accountProfileId: ghProfile.id });
        setFailure(repository.id, "rate-limited", RESET);

        await service.clearProfileToken(ghProfile.id);

        expect(await resetOf(repository.id)).toBe(RESET.toISOString());
      });

      it("a sync right after a new token calls GitHub instead of waiting", async () => {
        const repository = await limitedRepository();
        await service.setProfileToken(profileId, OTHER_TOKEN);
        setEnabled(repository.id, true);

        const result = await service.syncRepository(repository.id);

        expect(result.outcome).toBe("synced");
        expect(paths(backend)).not.toEqual([]);
      });
    });
  });

  describe("a failing mirror in the overview", () => {
    const denyMirrorFetch = () => {
      mirrorFetch.before = () => {
        throw classifyFetchError(new GitError(["fetch"], 128, SSH_DENIED_STDERR));
      };
    };

    it("shows while GitHub succeeds, and a later good fetch clears it", async () => {
      const repository = await addRepository("backend", { remote: false });
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });

      const result = await service.syncRepository(repository.id);

      expect(result.github.outcome).toBe("synced");
      const failing = await service.getSyncStatus(repository.id);
      expect(failing.mirrorProblem?.kind).toBe("failed");
      expect(failing.mirrorProblem?.message).toBeTruthy();
      expect(failing.accountProblem).toBeUndefined();
      expect(failing.status?.lastError).toBeUndefined();

      await makeRemote("backend");
      await service.syncRepository(repository.id);

      expect((await service.getSyncStatus(repository.id)).mirrorProblem).toBeUndefined();
    });

    it("SSH denied is also an account problem, until a good fetch", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      await service.syncRepository(repository.id);
      denyMirrorFetch();

      const result = await service.syncRepository(repository.id);

      expect(result.github.outcome).toBe("synced");
      const denied = await service.getSyncStatus(repository.id);
      expect(denied.mirrorProblem?.kind).toBe("ssh-denied");
      expect(denied.accountProblem?.message).toContain("repo check");

      mirrorFetch.before = undefined;
      await service.syncRepository(repository.id);

      const fixed = await service.getSyncStatus(repository.id);
      expect(fixed.mirrorProblem).toBeUndefined();
      expect(fixed.accountProblem).toBeUndefined();
    });

    it("with both failing, the account problem is GitHub’s and the mirror’s still shows", async () => {
      const repository = await addRepository("backend");
      backend.failOn(backendSettingsPath, UNAUTHORIZED);
      denyMirrorFetch();

      await service.syncRepository(repository.id);

      const overview = await service.getSyncStatus(repository.id);
      expect(overview.accountProblem?.message).toContain("rejected the token");
      expect(overview.mirrorProblem?.kind).toBe("ssh-denied");
    });

    it("a rename drops it: it was about the old remote", async () => {
      const repository = await addRepository("backend");
      denyMirrorFetch();
      await service.syncRepository(repository.id);
      expect((await service.getSyncStatus(repository.id)).mirrorProblem?.kind).toBe("ssh-denied");

      await service.updateRepository(repository.id, { name: "renamed" });

      const overview = await service.getSyncStatus(repository.id);
      expect(overview.mirrorProblem).toBeUndefined();
      expect(overview.accountProblem).toBeUndefined();
    });
  });

  describe("the overview after a rename", () => {
    it("drops the old account problem, error and name", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      await service.syncRepository(repository.id);
      backend.failOn(backendSettingsPath, UNAUTHORIZED);
      await service.syncRepository(repository.id);
      expect((await service.getSyncStatus(repository.id)).accountProblem).toBeDefined();

      await service.updateRepository(repository.id, { name: "renamed" });

      const overview = await service.getSyncStatus(repository.id);
      expect(overview.accountProblem).toBeUndefined();
      expect(overview.status).toBeDefined();
      expect(overview.status?.lastError).toBeUndefined();
      expect(overview.status?.fullName).toBeUndefined();
    });

    it("keeps the rate-limit wait", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      await service.syncRepository(repository.id);
      const resetAt = new Date(START.getTime() + 60 * 1000);
      withDatabase((database) => {
        recordSyncFailure(database, repository.id, {
          at: clock,
          kind: "rate-limited",
          message: "limited",
        });
        recordRateLimitReset(database, repository.id, resetAt);
      });

      await service.updateRepository(repository.id, { name: "renamed" });

      const overview = await service.getSyncStatus(repository.id);
      expect(overview.rateLimitedUntil).toBe(resetAt.toISOString());
      expect(overview.status?.lastError).toEqual({ kind: "rate-limited", message: "limited" });
      expect(overview.status?.fullName).toBeUndefined();
    });

    it("drops a first-sync problem from before any name was stored", async () => {
      const repository = await addRepository("backend");
      backend.failOn(backendSettingsPath, UNAUTHORIZED);
      await service.syncRepository(repository.id);
      const failing = await service.getSyncStatus(repository.id);
      expect(failing.status?.fullName).toBeUndefined();
      expect(failing.accountProblem).toBeDefined();

      await service.updateRepository(repository.id, { name: "renamed" });

      const overview = await service.getSyncStatus(repository.id);
      expect(overview.accountProblem).toBeUndefined();
      expect(overview.status?.lastError).toBeUndefined();
    });

    describe("when the next sync fails under the new name", () => {
      const renamedSettingsPath = /^\/repos\/acme\/renamed$/u;

      const syncThenRename = async () => {
        const repository = await addRepository("backend");
        backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
        await service.syncRepository(repository.id);
        await service.updateRepository(repository.id, { name: "renamed" });
        setEnabled(repository.id, true);
        await makeRemote("renamed");
        const renamed = await createFakeGitHubRepository("acme", "renamed", server);
        return { repository, renamed };
      };

      it.each([
        ["401", UNAUTHORIZED],
        ["404", { status: 404, body: { message: "Not Found" } }],
      ])(
        "shows a %s on the settings read, though the stored name is old",
        async (_label, answer) => {
          const { repository, renamed } = await syncThenRename();
          renamed.failOn(renamedSettingsPath, answer);

          const result = await service.syncRepository(repository.id);

          expect(result.outcome).toBe("account-problem");
          const overview = await service.getSyncStatus(repository.id);
          expect(overview.accountProblem?.message).toContain("repo check");
          expect(overview.status?.lastError?.kind).toBe("account-problem");
          expect(overview.status?.fullName).toBeUndefined();
        },
      );

      it("shows SSH denied on the new remote as an account problem", async () => {
        const { repository, renamed } = await syncThenRename();
        renamed.failOn(renamedSettingsPath, SERVER_ERROR);
        mirrorFetch.before = () => {
          throw classifyFetchError(new GitError(["fetch"], 128, SSH_DENIED_STDERR));
        };

        await service.syncRepository(repository.id);

        const overview = await service.getSyncStatus(repository.id);
        expect(overview.mirrorProblem?.kind).toBe("ssh-denied");
        expect(overview.accountProblem?.message).toContain("repo check");
      });
    });

    it("a case-only rename keeps everything", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      await service.syncRepository(repository.id);
      backend.failOn(backendSettingsPath, UNAUTHORIZED);
      await service.syncRepository(repository.id);

      await service.updateRepository(repository.id, { owner: "ACME", name: "Backend" });

      const overview = await service.getSyncStatus(repository.id);
      expect(overview.accountProblem).toBeDefined();
      expect(overview.status?.fullName).toBe("acme/backend");
    });
  });

  describe("cancelling", () => {
    it("an aborted run keeps the watermark and list ETag and records no failure; a later run recovers", async () => {
      const first = await addRepository("backend");
      const second = await addRepository("frontend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: "2026-06-20T00:00:03Z" });
      backend.setPull({ number: 2, headSha: tip, updatedAt: "2026-06-20T00:00:02Z" });
      frontend.setPull({ number: 3, headSha: tip, updatedAt: UPDATED });
      const controller = new AbortController();
      // After the newest PR's first read: it finishes, and nothing after it starts.
      backend.beforeRequest(/\/pulls\/1$/u, () => {
        controller.abort();
      });

      const results = await service.syncAllRepositories({ signal: controller.signal });

      expect(results.map(({ outcome }) => outcome)).toEqual(["cancelled", "cancelled"]);
      expect(results[1]?.mirror.outcome).toBe("skipped");
      expect(paths(frontend)).toEqual([]);
      const overview = await service.getSyncStatus(first.id);
      expect(overview.status?.updatedAtWatermark).toBeUndefined();
      expect(overview.status?.lastSuccessAt).toBeUndefined();
      expect(overview.status?.lastError).toBeUndefined();
      expect(await storedNumbers(first.id)).toEqual([1]);
      backend.takeRequests();

      const later = await service.syncAllRepositories();

      expect(later.map(({ outcome }) => outcome)).toEqual(["synced", "synced"]);
      expect(await storedNumbers(first.id)).toEqual([1, 2]);
      expect(await storedNumbers(second.id)).toEqual([3]);
      expect((await service.getSyncStatus(first.id)).status?.updatedAtWatermark).toBe(
        "2026-06-20T00:00:03Z",
      );
    });

    it("an already aborted signal does nothing at all", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });

      const result = await service.syncRepository(repository.id, {
        signal: AbortSignal.abort(),
      });

      expect(result.outcome).toBe("cancelled");
      expect(result.mirror.outcome).toBe("skipped");
      expect(paths(backend)).toEqual([]);
      expect(await service.getMirrorStatus(repository.id)).toBeUndefined();
    });

    it("a stop during the mirror fetch lets it finish and skips the GitHub part", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      const controller = new AbortController();
      mirrorFetch.before = () => {
        controller.abort();
      };

      const result = await service.syncRepository(repository.id, { signal: controller.signal });

      expect(result.outcome).toBe("cancelled");
      expect(result.mirror.outcome).toBe("synced");
      expect(result.github.outcome).toBe("cancelled");
      expect(paths(backend)).toEqual([]);
    });
  });

  describe("with the scheduler", () => {
    const noTimer: SyncSchedulerTimer = { set: () => undefined, clear: () => undefined };
    const listRequests = () =>
      server.requests.filter(({ path }) => path.startsWith("/repos/acme/backend/pulls?"));

    it("a refresh during a run joins it: one run, and it ends with that run", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      const gate = createGate();
      beforeFetch = () => gate.hold();
      const scheduler = createSyncScheduler({ service, timer: noTimer });

      scheduler.start();
      await gate.reached;
      const refresh = scheduler.requestRefresh();
      beforeFetch = undefined;
      gate.open();
      const cycle = await refresh;

      expect(cycle).toMatchObject({
        outcome: "completed",
        results: [{ repositoryId: repository.id, outcome: "synced" }],
      });
      // First sync lists open PRs once and all PRs once.
      expect(listRequests()).toHaveLength(2);
      await scheduler.stop();
    });

    it("stop in the middle of a run ends it as cancelled, with no failure recorded", async () => {
      const repository = await addRepository("backend");
      backend.setPull({ number: 1, headSha: tip, updatedAt: UPDATED });
      backend.setPull({ number: 2, headSha: tip, updatedAt: "2026-06-19T00:00:00Z" });
      const gate = createGate();
      beforeFetch = (url) => (url.endsWith("/pulls/1") ? gate.hold() : undefined);
      const scheduler = createSyncScheduler({ service, timer: noTimer });

      scheduler.start();
      const refresh = scheduler.requestRefresh();
      await gate.reached;
      const stopping = scheduler.stop();
      gate.open();
      await stopping;

      expect((await refresh).results[0]?.outcome).toBe("cancelled");
      const { status } = await service.getSyncStatus(repository.id);
      expect(status?.updatedAtWatermark).toBeUndefined();
      expect(status?.lastError).toBeUndefined();
      expect(await storedNumbers(repository.id)).toEqual([1]);
    });
  });
});
