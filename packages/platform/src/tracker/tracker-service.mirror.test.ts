import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createFixtureRepo } from "./__fixtures__/index.js";
import type { FixtureRepo } from "./__fixtures__/index.js";
import type { Repository } from "@jarvis/core/tracker";

import { workProfile } from "./__fixtures__/test-database.js";

import { NotFoundError, ServiceClosedError } from "@jarvis/core/tracker";
import { runGit } from "./git/run.js";
import {
  FETCH_TIMEOUT_MILLISECONDS,
  getMirrorRemote,
  INITIAL_FETCH_TIMEOUT_MILLISECONDS,
} from "./mirror/mirror-git.js";
import { setRepositoryEnabled } from "./settings/repositories.js";
import { openDatabase } from "./store/database.js";
import { TrackerService } from "./tracker-service.js";

const exists = async (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

const rejectionOf = async (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {
      throw new Error("Expected the call to reject");
    },
    (error: unknown) => error,
  );

// createMirror never contacts the remote, so a test that needs it to fail switches this on.
const createFailure = vi.hoisted(() => ({ enabled: false }));
// Jarvis: the timeout each fetch was given, kept apart so PT's assertions stay as they are.
const fetchTimeouts = vi.hoisted(() => [] as number[]);

vi.mock("./mirror/mirror-git.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mirror/mirror-git.js")>();
  return {
    ...actual,
    createMirror: async (options: Parameters<typeof actual.createMirror>[0]) => {
      if (createFailure.enabled) {
        throw new Error("createMirror failed on purpose");
      }
      return actual.createMirror(options);
    },
    fetchMirror: (options: Parameters<typeof actual.fetchMirror>[0]) => {
      fetchTimeouts.push(options.timeoutMilliseconds);
      return actual.fetchMirror(options);
    },
  };
});

// Jarvis: PT's mirror-delete (restore refs) comes in P4. These stand in for its deletedBranchRef and
// listDeletedBranchRefs: a ref under the same prefix, and every ref left under it.
const DELETED_BRANCH_REF_PREFIX = "refs/tracker/deleted/";
const deletedBranchRef = (branch: string, sha: string) =>
  `${DELETED_BRANCH_REF_PREFIX}${Buffer.from(branch).toString("hex")}/${sha}`;
const listDeletedBranchRefs = async (mirror: string) =>
  (
    await runGit([
      `--git-dir=${mirror}`,
      "for-each-ref",
      "--format=%(refname)",
      DELETED_BRANCH_REF_PREFIX,
    ])
  )
    .split("\n")
    .filter((line) => line !== "");

// NaN for a missing timestamp, so any comparison with it fails.
const time = (value: string | undefined) => Date.parse(value ?? "");

// Each test opens a real store (an fsync per commit) and runs real git: 5 s is too tight under load.
describe("TrackerService mirrors", { timeout: 30_000 }, () => {
  let fixture: FixtureRepo;
  const tips: Record<string, string> = {};
  let workspace: string;
  let dataDirectory: string;
  let service: TrackerService;
  let profileId: string;

  // Each repo's stand-in remote is a local bare repo named after its owner/name.
  const remoteFor = (repository: Pick<Repository, "owner" | "name">) =>
    join(workspace, "remotes", `${repository.owner}-${repository.name}.git`);

  // A repo's remote URL override is an SSH url, so every override maps to one local stand-in.
  const overrideRemote = () => join(workspace, "remotes", "override.git");

  const effectiveRemote = (repository: Repository) =>
    repository.remoteUrl === undefined ? remoteFor(repository) : overrideRemote();

  const openService = () =>
    TrackerService.open({
      platform: process.platform,
      dataDirectory,
      testing: { mirrorRemoteUrl: effectiveRemote },
    });

  const makeRemote = async (owner: string, name: string) => {
    const path = remoteFor({ owner, name });
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, path]);
    return path;
  };

  const remoteGit = (remote: string, args: readonly string[]) =>
    runGit([`--git-dir=${remote}`, ...args]);

  const mirrorDirectory = (repositoryId: string) =>
    join(dataDirectory, "mirrors", `${repositoryId}.git`);

  // Enabling isn't public yet, so the test flips it through a second connection.
  const setEnabled = (id: string, enabled: boolean): void => {
    const database = openDatabase(dataDirectory);
    try {
      setRepositoryEnabled(database, id, enabled);
    } finally {
      database.close();
    }
  };

  const addRepository = async (name: string, { enabled = true, remote = true } = {}) => {
    const repository = await service.addRepository({
      owner: "acme",
      name,
      label: name,
      accountProfileId: profileId,
    });
    if (remote) {
      await makeRemote("acme", name);
    }
    if (enabled) {
      setEnabled(repository.id, true);
    }
    return repository;
  };

  const branchNames = async (repositoryId: string) =>
    (await service.listRepositoryBranches(repositoryId)).map(({ name }) => name).sort();

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    tips.master = await fixture.commit("initial", { "README.md": "hello\n" });
    await fixture.branch("dev");
    tips.dev = await fixture.commit("dev work", { "dev.txt": "dev\n" });
    await fixture.branch("feature/login-page");
    tips["feature/login-page"] = await fixture.commit("login", { "login.txt": "login\n" });
    await fixture.checkout("master");
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-service-mirror-"));
    dataDirectory = join(workspace, "data");
    service = await openService();
    profileId = (await service.addAccountProfile(workProfile)).id;
  });

  afterEach(async () => {
    createFailure.enabled = false;
    fetchTimeouts.length = 0;
    service.close();
    await rm(workspace, { recursive: true, force: true });
  });

  describe("first sync", () => {
    it("clones the repo into <data>/mirrors/<id>.git and records the time and branch count", async () => {
      const repository = await addRepository("backend");
      const before = new Date().toISOString();

      const result = await service.syncRepositoryMirror(repository.id);

      expect(result).toMatchObject({ repositoryId: repository.id, outcome: "synced" });
      expect(result.message).toBeUndefined();
      expect(result.status).toMatchObject({
        repositoryId: repository.id,
        remoteUrl: remoteFor(repository),
        branchCount: 3,
      });
      expect(result.status?.lastSuccessAt).toBeDefined();
      expect(time(result.status?.lastSuccessAt)).toBeGreaterThanOrEqual(time(before));
      expect(result.status?.lastError).toBeUndefined();
      expect(await exists(mirrorDirectory(repository.id))).toBe(true);
      expect(await service.getMirrorStatus(repository.id)).toEqual(result.status);
    });

    it("lists the mirrored branches with their head SHA and commit time", async () => {
      const repository = await addRepository("backend");
      await service.syncRepositoryMirror(repository.id);

      const branches = await service.listRepositoryBranches(repository.id);

      expect(branches.map(({ name, sha }) => [name, sha]).sort()).toEqual(
        [
          ["dev", tips.dev],
          ["feature/login-page", tips["feature/login-page"]],
          ["master", tips.master],
        ].sort(),
      );
      for (const branch of branches) {
        expect(new Date(branch.committedAt).toISOString()).toBe(branch.committedAt);
      }
    });

    it("sets the profile commit identity in the mirror and refreshes it when the profile changes", async () => {
      const repository = await addRepository("backend");
      await service.syncRepositoryMirror(repository.id);
      const config = (key: string) =>
        runGit([`--git-dir=${mirrorDirectory(repository.id)}`, "config", "--get", key]);
      expect(await config("user.name")).toBe(workProfile.commitName);
      expect(await config("user.email")).toBe(workProfile.commitEmail);

      await service.updateAccountProfile(profileId, {
        commitName: "Jane Q. Doe",
        commitEmail: "jane.q@company.example",
      });
      expect((await service.syncRepositoryMirror(repository.id)).outcome).toBe("synced");

      expect(await config("user.name")).toBe("Jane Q. Doe");
      expect(await config("user.email")).toBe("jane.q@company.example");
    });
  });

  describe("next sync", () => {
    it("picks up new, moved and deleted branches and records the new time", async () => {
      const repository = await addRepository("backend");
      const first = await service.syncRepositoryMirror(repository.id);
      const remote = remoteFor(repository);
      await remoteGit(remote, ["branch", "hotfix/urgent", "master"]);
      await remoteGit(remote, ["update-ref", "refs/heads/dev", tips.master!]);
      await remoteGit(remote, ["update-ref", "-d", "refs/heads/feature/login-page"]);

      const second = await service.syncRepositoryMirror(repository.id);

      expect(second.outcome).toBe("synced");
      expect(second.status?.branchCount).toBe(3);
      expect(second.status?.createdAt).toBe(first.status?.createdAt);
      expect(time(second.status?.lastSuccessAt)).toBeGreaterThanOrEqual(
        time(first.status?.lastSuccessAt),
      );
      const branches = await service.listRepositoryBranches(repository.id);
      expect(branches.map(({ name, sha }) => [name, sha]).sort()).toEqual(
        [
          ["dev", tips.master],
          ["hotfix/urgent", tips.master],
          ["master", tips.master],
        ].sort(),
      );
    });
  });

  describe("disabled repo", () => {
    it("is skipped with a reason and its mirror stays untouched", async () => {
      const repository = await addRepository("backend");
      const synced = await service.syncRepositoryMirror(repository.id);
      setEnabled(repository.id, false);
      await remoteGit(remoteFor(repository), ["branch", "not-fetched", "master"]);

      const result = await service.syncRepositoryMirror(repository.id);

      expect(result.outcome).toBe("skipped");
      expect(result.message).toMatch(/account check/u);
      expect(result.status).toEqual(synced.status);
      expect(await service.getMirrorStatus(repository.id)).toEqual(synced.status);
      expect(await branchNames(repository.id)).toEqual(["dev", "feature/login-page", "master"]);
    });

    it("is skipped without creating a mirror when it has none", async () => {
      const repository = await addRepository("backend", { enabled: false });

      const result = await service.syncRepositoryMirror(repository.id);

      expect(result).toMatchObject({ outcome: "skipped" });
      expect(result.status).toBeUndefined();
      expect(await exists(mirrorDirectory(repository.id))).toBe(false);
    });
  });

  describe("remote changed", () => {
    it("discards the old mirror and clones the new remote", async () => {
      const repository = await addRepository("backend");
      await remoteGit(remoteFor(repository), ["branch", "only-in-old", "master"]);
      const first = await service.syncRepositoryMirror(repository.id);
      expect(await branchNames(repository.id)).toContain("only-in-old");
      await makeRemote("acme", "backend-renamed");

      const { repository: renamed } = await service.updateRepository(repository.id, {
        name: "backend-renamed",
      });
      // A rename disables the repo until its account check passes (001); this test is about the mirror.
      setEnabled(repository.id, true);
      const second = await service.syncRepositoryMirror(repository.id);

      expect(second.outcome).toBe("synced");
      expect(second.status?.remoteUrl).toBe(remoteFor(renamed));
      expect(second.status?.remoteUrl).not.toBe(first.status?.remoteUrl);
      expect(second.status?.branchCount).toBe(3);
      expect(await branchNames(repository.id)).toEqual(["dev", "feature/login-page", "master"]);
      const mirrorRemote = await runGit([
        `--git-dir=${mirrorDirectory(repository.id)}`,
        "config",
        "--get",
        "remote.origin.url",
      ]);
      expect(mirrorRemote).toBe(remoteFor(renamed));
    });

    it("lists no branches from the old repo after a rename disables it", async () => {
      const repository = await addRepository("backend");
      await service.syncRepositoryMirror(repository.id);

      await service.updateRepository(repository.id, { name: "other" });
      const result = await service.syncRepositoryMirror(repository.id);

      expect(result.outcome).toBe("skipped");
      const error = await rejectionOf(service.listRepositoryBranches(repository.id));
      expect(error).toBeInstanceOf(NotFoundError);
      expect(error).toMatchObject({ entity: "mirror", id: repository.id });
      expect((error as Error).message).toMatch(/out of date.*mirror sync/u);
    });

    it("refuses branches after a remote URL override changes until the mirror is synced again", async () => {
      const repository = await addRepository("backend");
      await service.syncRepositoryMirror(repository.id);
      const override = overrideRemote();
      await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, override]);
      await remoteGit(override, ["branch", "only-in-override", "master"]);

      await service.updateRepository(repository.id, {
        remoteUrl: "git@github-work:acme/backend-fork.git",
      });
      // Override changes don't disable the repo today; enable it anyway so the sync below runs.
      setEnabled(repository.id, true);

      const error = await rejectionOf(service.listRepositoryBranches(repository.id));
      expect(error).toBeInstanceOf(NotFoundError);
      expect(error).toMatchObject({ entity: "mirror" });

      expect((await service.syncRepositoryMirror(repository.id)).outcome).toBe("synced");
      expect(await branchNames(repository.id)).toContain("only-in-override");

      await service.updateRepository(repository.id, { remoteUrl: null });
      setEnabled(repository.id, true);
      await expect(service.listRepositoryBranches(repository.id)).rejects.toMatchObject({
        entity: "mirror",
      });
      expect((await service.syncRepositoryMirror(repository.id)).outcome).toBe("synced");
      expect(await branchNames(repository.id)).not.toContain("only-in-override");
    });

    it("forgets the old success when the new remote cannot be fetched", async () => {
      const repository = await addRepository("backend");
      const first = await service.syncRepositoryMirror(repository.id);

      await service.updateRepository(repository.id, { name: "missing" });
      setEnabled(repository.id, true);
      const result = await service.syncRepositoryMirror(repository.id);

      expect(result.outcome).toBe("failed");
      const status = await service.getMirrorStatus(repository.id);
      expect(status?.remoteUrl).toBe(remoteFor({ owner: "acme", name: "missing" }));
      expect(status?.lastSuccessAt).toBeUndefined();
      expect(status?.branchCount).toBeUndefined();
      expect(status?.createdAt).not.toBe(first.status?.createdAt);
      await expect(service.listRepositoryBranches(repository.id)).rejects.toMatchObject({
        entity: "mirror",
      });
    });

    it("keeps no status when the re-clone itself fails after the old mirror was deleted", async () => {
      const repository = await addRepository("backend");
      await service.syncRepositoryMirror(repository.id);
      await makeRemote("acme", "backend-renamed");
      await service.updateRepository(repository.id, { name: "backend-renamed" });
      setEnabled(repository.id, true);
      createFailure.enabled = true;

      const result = await service.syncRepositoryMirror(repository.id);

      expect(result.outcome).toBe("failed");
      expect(result.message).toMatch(/on purpose/u);
      expect(result.status).toBeUndefined();
      expect(await service.getMirrorStatus(repository.id)).toBeUndefined();
      expect(await exists(mirrorDirectory(repository.id))).toBe(false);
      await expect(service.listRepositoryBranches(repository.id)).rejects.toMatchObject({
        entity: "mirror",
      });

      createFailure.enabled = false;
      expect((await service.syncRepositoryMirror(repository.id)).outcome).toBe("synced");
    });
  });

  describe("repo removed", () => {
    it("deletes its mirror directory", async () => {
      const repository = await addRepository("backend");
      const other = await addRepository("portal");
      await service.syncRepositoryMirror(repository.id);
      await service.syncRepositoryMirror(other.id);

      await service.removeRepository(repository.id);

      expect(await exists(mirrorDirectory(repository.id))).toBe(false);
      expect(await exists(mirrorDirectory(other.id))).toBe(true);
    });

    it("succeeds for a repo that never had a mirror", async () => {
      const repository = await addRepository("backend", { remote: false });

      await expect(service.removeRepository(repository.id)).resolves.toBeUndefined();
    });
  });

  describe("failure", () => {
    it("keeps the previous mirror and its last good fetch, and stores the error", async () => {
      const repository = await addRepository("backend");
      const synced = await service.syncRepositoryMirror(repository.id);
      const remote = remoteFor(repository);
      await rename(remote, `${remote}.moved`);

      const result = await service.syncRepositoryMirror(repository.id);

      expect(result.outcome).toBe("failed");
      expect(result.message).toMatch(/git .*fetch/u);
      expect(result.status).toMatchObject({
        lastSuccessAt: synced.status?.lastSuccessAt,
        branchCount: 3,
        createdAt: synced.status?.createdAt,
        lastError: { kind: "failed", message: result.message },
      });
      expect(time(result.status?.lastAttemptAt)).toBeGreaterThanOrEqual(
        time(synced.status?.lastSuccessAt),
      );
      expect(await service.getMirrorStatus(repository.id)).toEqual(result.status);
      expect(await exists(mirrorDirectory(repository.id))).toBe(true);
      expect(await branchNames(repository.id)).toEqual(["dev", "feature/login-page", "master"]);

      await rename(`${remote}.moved`, remote);
      const recovered = await service.syncRepositoryMirror(repository.id);
      expect(recovered.outcome).toBe("synced");
      expect(recovered.status?.lastError).toBeUndefined();
    });

    it("reports a first sync whose remote is missing as failed and lists no branches", async () => {
      const repository = await addRepository("backend", { remote: false });

      const result = await service.syncRepositoryMirror(repository.id);

      expect(result.outcome).toBe("failed");
      expect(result.status?.lastSuccessAt).toBeUndefined();
      expect(result.status?.lastError?.kind).toBe("failed");
      const error = await rejectionOf(service.listRepositoryBranches(repository.id));
      expect(error).toBeInstanceOf(NotFoundError);
      expect(error).toMatchObject({ entity: "mirror" });
    });
  });

  describe("branches", () => {
    it("rejects with a mirror NotFoundError that says to sync first before any sync", async () => {
      const repository = await addRepository("backend");

      const error = await rejectionOf(service.listRepositoryBranches(repository.id));

      expect(error).toBeInstanceOf(NotFoundError);
      expect(error).toMatchObject({ entity: "mirror", id: repository.id });
      expect((error as Error).message).toMatch(/sync/u);
      expect(await service.getMirrorStatus(repository.id)).toBeUndefined();
    });

    it("maps a git failure while listing to the mirror NotFoundError", async () => {
      const repository = await addRepository("backend");
      await service.syncRepositoryMirror(repository.id);
      // Still a healthy-looking bare repo, but for-each-ref can't read the branch tips: what a
      // sync deleting the mirror between the readiness check and the listing looks like.
      const objects = join(mirrorDirectory(repository.id), "objects");
      await rm(objects, { recursive: true, force: true });
      await mkdir(objects);

      const error = await rejectionOf(service.listRepositoryBranches(repository.id));

      expect(error).toBeInstanceOf(NotFoundError);
      expect(error).toMatchObject({ entity: "mirror", id: repository.id });
      expect((error as Error).message).toMatch(/mirror sync/u);
    });

    it("rejects unknown repositories on every mirror method", async () => {
      const errors = await Promise.all(
        [
          service.syncRepositoryMirror("nope"),
          service.getMirrorStatus("nope"),
          service.listRepositoryBranches("nope"),
        ].map(rejectionOf),
      );
      for (const error of errors) {
        expect(error).toBeInstanceOf(NotFoundError);
        expect(error).toMatchObject({ entity: "repository" });
      }
    });
  });

  describe("broken mirrors", () => {
    it("clones again a mirror with a second remote URL, dropping its restore refs", async () => {
      const repository = await addRepository("backend");
      const first = await service.syncRepositoryMirror(repository.id);
      const mirror = mirrorDirectory(repository.id);
      const decoy = join(workspace, "remotes", "decoy.git");
      await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, decoy]);
      await remoteGit(decoy, ["branch", "only-in-decoy", "master"]);
      // The decoy first: `config --get` still reads the right URL, last, so only the count tells.
      await runGit([`--git-dir=${mirror}`, "config", "--replace-all", "remote.origin.url", decoy]);
      await runGit([
        `--git-dir=${mirror}`,
        "config",
        "--add",
        "remote.origin.url",
        remoteFor(repository),
      ]);
      expect(await getMirrorRemote(mirror)).toBe(remoteFor(repository));
      await runGit([
        `--git-dir=${mirror}`,
        "update-ref",
        deletedBranchRef("gone", tips.master!),
        tips.master!,
      ]);

      const second = await service.syncRepositoryMirror(repository.id);

      expect(second.outcome).toBe("synced");
      expect(second.status?.createdAt).not.toBe(first.status?.createdAt);
      expect(
        (await runGit([`--git-dir=${mirror}`, "config", "--get-all", "remote.origin.url"])).split(
          "\n",
        ),
      ).toEqual([remoteFor(repository)]);
      expect(await branchNames(repository.id)).toEqual(["dev", "feature/login-page", "master"]);
      // Not carried over: a re-clone can be of another repo.
      expect(await listDeletedBranchRefs(mirror)).toEqual([]);
    });

    it("clones again over a half-made mirror directory", async () => {
      const repository = await addRepository("backend");
      const first = await service.syncRepositoryMirror(repository.id);
      await rm(join(mirrorDirectory(repository.id), "config"));

      const second = await service.syncRepositoryMirror(repository.id);

      expect(second.outcome).toBe("synced");
      expect(second.status?.createdAt).not.toBe(first.status?.createdAt);
      expect(await branchNames(repository.id)).toEqual(["dev", "feature/login-page", "master"]);
    });

    it("replaces a leftover directory that has no stored state", async () => {
      const repository = await addRepository("backend");
      await mkdir(mirrorDirectory(repository.id), { recursive: true });
      await writeFile(join(mirrorDirectory(repository.id), "junk"), "left over\n");

      const result = await service.syncRepositoryMirror(repository.id);

      expect(result.outcome).toBe("synced");
      expect(await exists(join(mirrorDirectory(repository.id), "junk"))).toBe(false);
      expect(await branchNames(repository.id)).toEqual(["dev", "feature/login-page", "master"]);
    });
  });

  // Jarvis: PT has no test for the timeout choice (#syncMirror); a first clone can take far longer.
  describe("fetch timeout", () => {
    it("gives a first fetch 30 minutes, a later one 10, and a re-clone 30 again", async () => {
      const repository = await addRepository("backend");
      await makeRemote("acme", "backend-renamed");

      await service.syncRepositoryMirror(repository.id);
      await service.syncRepositoryMirror(repository.id);
      await service.updateRepository(repository.id, { name: "backend-renamed" });
      setEnabled(repository.id, true);
      await service.syncRepositoryMirror(repository.id);

      expect(fetchTimeouts).toEqual([
        INITIAL_FETCH_TIMEOUT_MILLISECONDS,
        FETCH_TIMEOUT_MILLISECONDS,
        INITIAL_FETCH_TIMEOUT_MILLISECONDS,
      ]);
    });

    it("keeps the first-fetch timeout until a fetch has succeeded", async () => {
      const repository = await addRepository("backend", { remote: false });

      expect((await service.syncRepositoryMirror(repository.id)).outcome).toBe("failed");
      await makeRemote("acme", "backend");
      expect((await service.syncRepositoryMirror(repository.id)).outcome).toBe("synced");

      expect(fetchTimeouts).toEqual([
        INITIAL_FETCH_TIMEOUT_MILLISECONDS,
        INITIAL_FETCH_TIMEOUT_MILLISECONDS,
      ]);
    });
  });

  describe("concurrency", () => {
    it("runs two syncs of one repo one after the other, cloning once", async () => {
      const repository = await addRepository("backend");

      const [first, second] = await Promise.all([
        service.syncRepositoryMirror(repository.id),
        service.syncRepositoryMirror(repository.id),
      ]);

      expect(first.outcome).toBe("synced");
      expect(second.outcome).toBe("synced");
      // A second clone would have replaced the state's creation time.
      expect(second.status?.createdAt).toBe(first.status?.createdAt);
      expect(time(second.status?.lastSuccessAt)).toBeGreaterThanOrEqual(
        time(first.status?.lastSuccessAt),
      );
    });
  });

  describe("syncAllMirrors", () => {
    it("reports every repo: synced, skipped or failed, without rejecting", async () => {
      const synced = await addRepository("backend");
      const disabled = await addRepository("portal", { enabled: false });
      const broken = await addRepository("mobile", { remote: false });

      const results = await service.syncAllMirrors();

      const byId = Object.fromEntries(results.map((result) => [result.repositoryId, result]));
      expect(results).toHaveLength(3);
      expect(byId[synced.id]?.outcome).toBe("synced");
      expect(byId[disabled.id]?.outcome).toBe("skipped");
      expect(byId[broken.id]?.outcome).toBe("failed");
      expect(byId[broken.id]?.message).toBeDefined();
    });

    it("returns an empty list without repositories", async () => {
      expect(await service.syncAllMirrors()).toEqual([]);
    });
  });

  describe("close", () => {
    it("rejects a sync running at close with ServiceClosedError and records nothing", async () => {
      const repository = await addRepository("backend");
      service.close();
      service = await TrackerService.open({
        platform: process.platform,
        dataDirectory,
        testing: {
          mirrorRemoteUrl: (target) => {
            // Closes while the sync's git commands run, after it has read the store.
            setImmediate(() => {
              service.close();
            });
            return remoteFor(target);
          },
        },
      });

      const error = await rejectionOf(service.syncRepositoryMirror(repository.id));

      expect(error).toBeInstanceOf(ServiceClosedError);
      const reopened = await openService();
      try {
        expect(await reopened.getMirrorStatus(repository.id)).toBeUndefined();
      } finally {
        reopened.close();
      }
    });

    it("rejects every mirror method after close", async () => {
      const repository = await addRepository("backend");
      service.close();

      const errors = await Promise.all(
        [
          service.syncRepositoryMirror(repository.id),
          service.syncAllMirrors(),
          service.getMirrorStatus(repository.id),
          service.listRepositoryBranches(repository.id),
        ].map(rejectionOf),
      );
      for (const error of errors) {
        expect(error).toBeInstanceOf(ServiceClosedError);
      }
    });
  });
});
