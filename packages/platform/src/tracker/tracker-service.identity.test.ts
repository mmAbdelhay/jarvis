import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createFixtureRepo, startFakeHttpServer } from "./__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "./__fixtures__/index.js";
import type { CommitPresence, Repository } from "@jarvis/core/tracker";

import {
  createFakeGitHubRepository,
  type FakeGitHubRepository,
} from "./__fixtures__/fake-github-repository.js";
import { workProfile } from "./__fixtures__/test-database.js";

import { createMemorySecretStore } from "./accounts/secret-store.js";
import { ChangeSetUnavailableError, NotFoundError } from "@jarvis/core/tracker";
import { runGit } from "./git/run.js";
import { setRepositoryEnabled } from "./settings/repositories.js";
import { openDatabase } from "./store/database.js";
import { TrackerService } from "./tracker-service.js";

const tracking = vi.hoisted(() => ({
  calls: 0,
  before: undefined as (() => Promise<void> | void) | undefined,
}));

// Runs inside a change-set read, after its mirror checks and before any git: where a sync can land.
const reading = vi.hoisted(() => ({
  before: undefined as (() => Promise<void> | void) | undefined,
}));

// Holds a re-clone after it starts and before it deletes the old mirror.
const recloning = vi.hoisted(() => ({
  started: undefined as (() => void) | undefined,
  gate: undefined as Promise<void> | undefined,
}));

vi.mock("./identity/change-set.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./identity/change-set.js")>();
  return {
    ...actual,
    computeChangeSet: async (request: Parameters<typeof actual.computeChangeSet>[0]) => {
      const before = reading.before;
      reading.before = undefined;
      await before?.();
      return actual.computeChangeSet(request);
    },
  };
});

vi.mock("./mirror/mirror-git.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mirror/mirror-git.js")>();
  return {
    ...actual,
    deleteMirror: async (...parameters: Parameters<typeof actual.deleteMirror>) => {
      if (recloning.gate !== undefined) {
        recloning.started?.();
        await recloning.gate;
      }
      return actual.deleteMirror(...parameters);
    },
  };
});

vi.mock("./identity/branch-tracking.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./identity/branch-tracking.js")>();
  return {
    ...actual,
    trackRepositoryBranches: async (
      request: Parameters<typeof actual.trackRepositoryBranches>[0],
    ) => {
      tracking.calls += 1;
      await tracking.before?.();
      return actual.trackRepositoryBranches(request);
    },
  };
});

const TOKEN = "ghp_identityServiceToken1234567890";
const START = new Date("2026-06-30T12:00:00.000Z");
const UPDATED = "2026-06-20T00:00:00Z";
const FEATURE_BRANCHES = [
  "feature/merged",
  "feature/orphan",
  "feature/picked",
  "feature/plain",
  "feature/squashed",
];

const describeCommit = (commit: CommitPresence): string => {
  if (commit.state === "present") {
    return commit.matchedBy === "pull-request"
      ? `PR #${commit.pullRequestNumber}`
      : commit.matchedBy;
  }
  return commit.state === "unknown" ? commit.reason : "missing";
};

describe("TrackerService change identity", { timeout: 60_000 }, () => {
  let fixture: FixtureRepo;
  let root: string;
  let squashSha: string;
  let squashedHead: string;
  let workspace: string;
  let dataDirectory: string;
  let server: FakeHttpServer;
  let backend: FakeGitHubRepository;
  let service: TrackerService;
  let profileId: string;
  // Replaces the remote a repo's mirror is cloned from; keyed by `owner/name`.
  let remoteOverrides: Map<string, string>;

  const subjects = new Map<string, string>();

  const remoteFor = ({ owner, name }: Pick<Repository, "owner" | "name">) =>
    remoteOverrides.get(`${owner}/${name}`) ?? join(workspace, "remotes", `${owner}-${name}.git`);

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

  const commit = async (message: string) => {
    const sha = await fixture.commit(message, { [`${message}.txt`]: `${message}\n` });
    subjects.set(sha, message);
    return sha;
  };

  const addRepository = async ({ remote = true, enabled = true } = {}) => {
    const repository = await service.addRepository({
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: profileId,
    });
    if (remote) {
      await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remoteFor(repository)]);
    }
    if (enabled) {
      withDatabase((database) => setRepositoryEnabled(database, repository.id, true));
    }
    return repository;
  };

  const syncedRepository = async () => {
    const repository = await addRepository();
    const run = await service.syncRepository(repository.id);
    expect(run.tracking.outcome).toBe("tracked");
    return repository;
  };

  const presence = async (repositoryId: string, branch: string, environment: string) => {
    const answer = await service.getBranchPresence(repositoryId, branch, environment);
    return {
      overall: answer.overall,
      commits: answer.commits.map(
        (entry) => `${subjects.get(entry.sha) ?? entry.sha}:${describeCommit(entry)}`,
      ),
    };
  };

  beforeAll(async () => {
    fixture = await createFixtureRepo({ initialBranch: "dev" });
    root = await commit("R");
    await fixture.git(["branch", "uat"]);
    await fixture.git(["branch", "master"]);
    // Merged into dev with a merge commit.
    await fixture.branch("feature/merged");
    await commit("A1");
    await commit("A2");
    await fixture.checkout("dev");
    await fixture.merge("feature/merged", "Merge feature/merged");
    // Cherry-picked into dev.
    await fixture.branch("feature/picked");
    const b1 = await commit("B1");
    const b2 = await commit("B2");
    await fixture.checkout("dev");
    await fixture.cherryPick(b1);
    await fixture.cherryPick(b2);
    // Squashed into dev through PR #7.
    await fixture.branch("feature/squashed");
    await commit("C1");
    squashedHead = await commit("C2");
    await fixture.checkout("dev");
    await fixture.git(["merge", "--quiet", "--squash", "feature/squashed"]);
    await fixture.git(["commit", "--quiet", "-m", "Squash C (#7)"]);
    squashSha = await fixture.git(["rev-parse", "HEAD"]);
    // In no environment.
    await fixture.branch("feature/plain");
    await commit("P1");
    // No shared history with any environment, so no fork point.
    await fixture.git(["checkout", "--quiet", "--orphan", "feature/orphan"]);
    await commit("O1");
    await fixture.checkout("dev");
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-service-identity-"));
    dataDirectory = join(workspace, "data");
    await mkdir(join(workspace, "remotes"));
    remoteOverrides = new Map();
    tracking.calls = 0;
    tracking.before = undefined;
    reading.before = undefined;
    recloning.started = undefined;
    recloning.gate = undefined;
    server = await startFakeHttpServer();
    backend = await createFakeGitHubRepository("acme", "backend", server);
    backend.setPull({
      number: 7,
      state: "closed",
      headRef: "feature/squashed",
      headSha: squashedHead,
      baseRef: "dev",
      mergeCommitSha: squashSha,
      mergedAt: UPDATED,
      closedAt: UPDATED,
      updatedAt: UPDATED,
    });
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore: createMemorySecretStore(),
      githubBaseUrl: server.url,
      testing: { mirrorRemoteUrl: remoteFor, now: () => START },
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

  describe("branch tracking in a repo sync", () => {
    it("records the branches after the mirror fetch, and reports it next to mirror and GitHub", async () => {
      const repository = await addRepository();

      const run = await service.syncRepository(repository.id);

      expect(run).toMatchObject({
        outcome: "synced",
        mirror: { outcome: "synced" },
        tracking: { outcome: "tracked", counts: { tracked: 5, markedDeleted: 0, unreadable: 0 } },
        github: { outcome: "synced" },
      });
      const branches = await service.listTrackedBranches(repository.id);
      expect(branches.map(({ name }) => name)).toEqual(FEATURE_BRANCHES);
      // R is on every environment line, so which one it forked from can't be told.
      expect(branches.find(({ name }) => name === "feature/merged")).toMatchObject({
        forkPointSha: root,
        forkedFrom: null,
        deletedAt: null,
      });
      expect(branches.find(({ name }) => name === "feature/plain")).toMatchObject({
        forkPointSha: squashSha,
        forkedFrom: "dev",
      });
      expect(branches.find(({ name }) => name === "feature/orphan")?.forkPointSha).toBeNull();
    });

    it("lists deleted branches only when asked", async () => {
      const repository = await syncedRepository();
      await runGit([
        `--git-dir=${remoteFor(repository)}`,
        "update-ref",
        "-d",
        "refs/heads/feature/plain",
      ]);

      await service.syncRepository(repository.id);

      const active = await service.listTrackedBranches(repository.id);
      expect(active.map(({ name }) => name)).not.toContain("feature/plain");
      const all = await service.listTrackedBranches(repository.id, { includeDeleted: true });
      expect(all.find(({ name }) => name === "feature/plain")?.deletedAt).not.toBeNull();
    });

    it("a tracking failure does not fail the sync, and shows in the sync status until one succeeds", async () => {
      const repository = await addRepository();
      tracking.before = () => {
        throw new Error("tracking broke");
      };

      const run = await service.syncRepository(repository.id);

      expect(run).toMatchObject({
        outcome: "synced",
        mirror: { outcome: "synced" },
        tracking: { outcome: "failed", message: "tracking broke" },
        github: { outcome: "synced" },
      });
      expect(run.message).toBeUndefined();
      expect((await service.getSyncStatus(repository.id)).trackingProblem).toEqual({
        message: "tracking broke",
        at: START.toISOString(),
      });

      tracking.before = undefined;
      expect((await service.syncRepository(repository.id)).tracking.outcome).toBe("tracked");
      expect((await service.getSyncStatus(repository.id)).trackingProblem).toBeUndefined();
    });

    it("is skipped when the mirror fetch failed", async () => {
      const repository = await addRepository({ remote: false });

      const run = await service.syncRepository(repository.id);

      expect(run.mirror.outcome).toBe("failed");
      expect(run.tracking.outcome).toBe("skipped");
      expect(run.tracking.message).toContain("mirror fetch failed");
      expect(tracking.calls).toBe(0);
    });

    it("is skipped for a disabled repo", async () => {
      const repository = await addRepository({ enabled: false });

      const run = await service.syncRepository(repository.id);

      expect(run.tracking.outcome).toBe("skipped");
      expect(run.tracking.message).toContain("disabled");
      expect(tracking.calls).toBe(0);
    });

    it("does not run on a mirror sync alone", async () => {
      const repository = await addRepository();

      expect((await service.syncRepositoryMirror(repository.id)).outcome).toBe("synced");

      expect(tracking.calls).toBe(0);
      expect(await service.listTrackedBranches(repository.id)).toEqual([]);
    });

    it("writes nothing for the old repo when it is renamed during the run", async () => {
      const repository = await addRepository();
      tracking.before = async () => {
        await service.updateRepository(repository.id, { name: "renamed" });
      };

      const run = await service.syncRepository(repository.id);

      expect(run.tracking.outcome).toBe("skipped");
      expect(run.tracking.message).toContain("renamed");
      expect(await service.listTrackedBranches(repository.id, { includeDeleted: true })).toEqual(
        [],
      );
    });

    it("writes nothing when the repo’s remote changes during the run", async () => {
      const repository = await addRepository();
      tracking.before = () => {
        remoteOverrides.set("acme/backend", join(workspace, "remotes", "elsewhere.git"));
      };

      const run = await service.syncRepository(repository.id);

      expect(run.tracking.outcome).toBe("skipped");
      expect(run.tracking.message).toContain("remote");
      remoteOverrides.clear();
      expect(await service.listTrackedBranches(repository.id, { includeDeleted: true })).toEqual(
        [],
      );
    });

    it("writes nothing and reports it skipped when the run is cancelled during tracking", async () => {
      const repository = await addRepository();
      const controller = new AbortController();
      tracking.before = () => {
        controller.abort();
      };

      const run = await service.syncRepository(repository.id, { signal: controller.signal });

      expect(run.tracking).toEqual({
        outcome: "skipped",
        message: "The sync was stopped before it finished; the next sync picks up from here.",
      });
      expect(await service.listTrackedBranches(repository.id, { includeDeleted: true })).toEqual(
        [],
      );
      expect((await service.getSyncStatus(repository.id)).trackingProblem).toBeUndefined();
    });

    it("does not show a tracking failure for the old name after a rename", async () => {
      const repository = await addRepository();
      tracking.before = () => {
        throw new Error("tracking broke");
      };
      expect((await service.syncRepository(repository.id)).tracking.outcome).toBe("failed");

      await service.updateRepository(repository.id, { name: "renamed" });

      expect((await service.getSyncStatus(repository.id)).trackingProblem).toBeUndefined();
    });
  });

  describe("a sync landing during a change-set read", () => {
    const mirrorOf = (repositoryId: string) =>
      join(dataDirectory, "mirrors", `${repositoryId}.git`);

    // An unhealthy mirror is re-cloned from the same remote by the next mirror sync.
    const breakMirrorConfig = (repositoryId: string) =>
      runGit([
        `--git-dir=${mirrorOf(repositoryId)}`,
        "config",
        "--unset-all",
        "remote.origin.fetch",
      ]);

    it("fails as an out-of-date mirror when a same-remote re-clone finished mid-read", async () => {
      const repository = await syncedRepository();
      reading.before = async () => {
        await breakMirrorConfig(repository.id);
        expect((await service.syncRepositoryMirror(repository.id)).outcome).toBe("synced");
      };

      await expect(service.getChangeSet(repository.id, "feature/merged")).rejects.toMatchObject({
        name: "NotFoundError",
        entity: "mirror",
      });
      expect(reading.before).toBeUndefined();
      // The fresh mirror serves the next read.
      expect((await service.getChangeSet(repository.id, "feature/merged")).commits).toHaveLength(2);
    });

    it("fails as an out-of-date mirror when a re-clone is still running as the read ends", async () => {
      const repository = await syncedRepository();
      let release = () => {};
      recloning.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        recloning.started = resolve;
      });
      let sync: Promise<unknown> = Promise.resolve();
      reading.before = async () => {
        await breakMirrorConfig(repository.id);
        sync = service.syncRepositoryMirror(repository.id);
        await started;
      };

      const read = service.getChangeSet(repository.id, "feature/merged");

      await expect(read).rejects.toMatchObject({ name: "NotFoundError", entity: "mirror" });
      release();
      await sync;
    });

    it("reports the repo missing when it is removed mid-read", async () => {
      const repository = await syncedRepository();
      reading.before = async () => {
        await service.removeRepository(repository.id);
      };

      await expect(service.getChangeSet(repository.id, "feature/merged")).rejects.toMatchObject({
        name: "NotFoundError",
        entity: "repository",
      });
    });

    it("fails as an out-of-date mirror when the repo is renamed mid-read", async () => {
      const repository = await syncedRepository();
      reading.before = async () => {
        await service.updateRepository(repository.id, { name: "renamed" });
      };

      await expect(service.getChangeSet(repository.id, "feature/merged")).rejects.toMatchObject({
        name: "NotFoundError",
        entity: "mirror",
      });
    });
  });

  describe("getChangeSet", () => {
    it("gives a merged branch its own commits, newest first, from the recorded fork point", async () => {
      const repository = await syncedRepository();

      const changeSet = await service.getChangeSet(repository.id, "feature/merged");

      expect(changeSet).toMatchObject({
        repositoryId: repository.id,
        branch: "feature/merged",
        forkPointSha: root,
      });
      expect(changeSet.commits.map(({ subject, origin }) => `${subject}:${origin}`)).toEqual([
        "A2:commit",
        "A1:commit",
      ]);
    });

    it("rejects an unknown repo, an unknown branch and a branch with no fork point with typed errors", async () => {
      const repository = await syncedRepository();

      await expect(service.getChangeSet("nope", "feature/merged")).rejects.toMatchObject({
        name: "NotFoundError",
        entity: "repository",
      });
      const unknownBranch = service.getChangeSet(repository.id, "feature/none");
      await expect(unknownBranch).rejects.toBeInstanceOf(NotFoundError);
      await expect(unknownBranch).rejects.toMatchObject({ entity: "tracked branch" });
      const orphan = service.getChangeSet(repository.id, "feature/orphan");
      await expect(orphan).rejects.toBeInstanceOf(ChangeSetUnavailableError);
      await expect(orphan).rejects.toMatchObject({ reason: "no-boundary" });
      // Environment branches aren't tracked.
      await expect(service.getChangeSet(repository.id, "dev")).rejects.toMatchObject({
        entity: "tracked branch",
      });
    });

    it("serves nothing after a rename", async () => {
      const repository = await syncedRepository();
      await service.updateRepository(repository.id, { name: "renamed" });

      await expect(service.getChangeSet(repository.id, "feature/merged")).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(
        service.getBranchPresence(repository.id, "feature/merged", "dev"),
      ).rejects.toBeInstanceOf(NotFoundError);
      expect(await service.listTrackedBranches(repository.id)).toEqual([]);
    });

    it("serves nothing from a mirror of another remote", async () => {
      const repository = await syncedRepository();
      remoteOverrides.set("acme/backend", join(workspace, "remotes", "elsewhere.git"));

      await expect(service.getChangeSet(repository.id, "feature/merged")).rejects.toMatchObject({
        name: "NotFoundError",
        entity: "mirror",
      });
      await expect(
        service.getBranchPresence(repository.id, "feature/merged", "dev"),
      ).rejects.toMatchObject({ entity: "mirror" });
    });
  });

  describe("getBranchPresence", () => {
    it("matches a merge by SHA, a cherry-pick by patch-id and a squash through the stored PR", async () => {
      const repository = await syncedRepository();

      expect(await presence(repository.id, "feature/merged", "dev")).toEqual({
        overall: "all",
        commits: ["A2:sha", "A1:sha"],
      });
      expect(await presence(repository.id, "feature/picked", "dev")).toEqual({
        overall: "all",
        commits: ["B2:patch-id", "B1:patch-id"],
      });
      expect(await presence(repository.id, "feature/squashed", "dev")).toEqual({
        overall: "all",
        commits: ["C2:PR #7", "C1:PR #7"],
      });
      expect(await presence(repository.id, "feature/plain", "dev")).toEqual({
        overall: "none",
        commits: ["P1:missing"],
      });
      expect(await presence(repository.id, "feature/merged", "uat")).toEqual({
        overall: "none",
        commits: ["A2:missing", "A1:missing"],
      });
    });

    it("gives the change set and its presence from one read", async () => {
      const repository = await syncedRepository();

      const answer = await service.getChangeSetWithPresence(repository.id, "feature/picked", "dev");

      expect(answer.changeSet).toEqual(await service.getChangeSet(repository.id, "feature/picked"));
      expect(answer.presence).toEqual(
        await service.getBranchPresence(repository.id, "feature/picked", "dev"),
      );
      expect(answer.presence.commits.map(({ sha }) => sha)).toEqual(
        answer.changeSet.commits.map(({ sha }) => sha),
      );
    });

    it("maps the global environment through the repo’s mapping", async () => {
      const repository = await syncedRepository();
      await service.setRepositoryEnvironments(repository.id, [
        { environment: "dev", branch: "uat" },
        { environment: "uat", branch: "dev" },
        { environment: "master", branch: "master" },
      ]);
      // The new mapping changes which branches are environment branches; track with it.
      await service.syncRepository(repository.id);

      const answer = await service.getBranchPresence(repository.id, "feature/merged", "uat");

      expect(answer).toMatchObject({
        environment: "uat",
        environmentBranch: "dev",
        overall: "all",
      });
    });

    it("rejects an unknown environment, and one the repo has no branch for, with typed errors", async () => {
      const repository = await syncedRepository();
      await service.setRepositoryEnvironments(repository.id, [
        { environment: "dev", branch: "dev" },
        { environment: "master", branch: "master" },
      ]);

      const unknown = service.getBranchPresence(repository.id, "feature/merged", "qa");
      await expect(unknown).rejects.toBeInstanceOf(NotFoundError);
      await expect(unknown).rejects.toMatchObject({ entity: "environment" });
      const unmapped = service.getBranchPresence(repository.id, "feature/merged", "uat");
      await expect(unmapped).rejects.toMatchObject({ entity: "environment" });
      await expect(unmapped).rejects.toThrow("backend has no uat environment");
      await expect(
        service.getBranchPresence(repository.id, "feature/none", "dev"),
      ).rejects.toMatchObject({ entity: "tracked branch" });
    });
  });
});
