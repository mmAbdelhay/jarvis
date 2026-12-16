// Jarvis: the service builds its worktrees root once, as `<dataDirectory>/worktrees`, and its
// `platform` reaches every timed git run of an action (plan, confirm, run) and every push, delete,
// restore and worktree request it builds: process groups are POSIX only, so a timeout must stop a
// run the way the host OS allows. Real git on fixture repos with local bare remotes, GitHub from a
// fake server: no network. No PT counterpart.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Action, ActionPlan, Repository } from "@jarvis/core/tracker";

import { createFixtureRepo, startFakeHttpServer } from "./__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "./__fixtures__/index.js";
import {
  createFakeGitHubRepository,
  type FakeGitHubRepository,
  type FakeNewPull,
} from "./__fixtures__/fake-github-repository.js";
import { workProfile } from "./__fixtures__/test-database.js";
import { createMemorySecretStore } from "./accounts/secret-store.js";
import { plannedDeletionCount } from "./actions/delete-branches.js";
import { runGit } from "./git/run.js";
import { setRepositoryEnabled } from "./settings/repositories.js";
import { openDatabase } from "./store/database.js";
import { TrackerService } from "./tracker-service.js";

const gitFailures = () => `${seen.gitFailures.join("\n")}`;

// What each callee was handed, in call order; both guarded pushes count as "push".
const seen = vi.hoisted(() => ({
  timedGit: [] as Array<NodeJS.Platform | undefined>,
  // Failed git runs, so a wrong action state on another OS's CI says which command broke and why.
  gitFailures: [] as string[],
  requests: new Map<string, Array<{ platform: NodeJS.Platform | undefined; root?: string }>>(),
}));

const recordRequest = (callee: string, platform: NodeJS.Platform | undefined, root?: string) => {
  seen.requests.set(callee, [
    ...(seen.requests.get(callee) ?? []),
    root === undefined ? { platform } : { platform, root },
  ]);
};

// Records the platform of each timed run; the real git still runs.
vi.mock("./git/run.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./git/run.js")>();
  const record = (options: { timeoutMilliseconds?: number; platform?: NodeJS.Platform } = {}) => {
    if (options.timeoutMilliseconds !== undefined) {
      seen.timedGit.push(options.platform);
    }
  };
  return {
    ...actual,
    runGit: (...args: Parameters<typeof actual.runGit>) => {
      record(args[1]);
      return actual.runGit(...args).catch((error: unknown) => {
        seen.gitFailures.push(
          `git ${args[0].join(" ")} (cwd ${String(args[1]?.cwd)}): ${error instanceof Error ? error.message : String(error)}`,
        );
        throw error;
      });
    },
    runGitPipeline: (...args: Parameters<typeof actual.runGitPipeline>) => {
      record(args[2]);
      return actual.runGitPipeline(...args);
    },
  };
});

vi.mock("./actions/guarded-push.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./actions/guarded-push.js")>();
  return {
    ...actual,
    pushPlannedBranch: (...args: Parameters<typeof actual.pushPlannedBranch>) => {
      recordRequest("push", args[1].platform);
      return actual.pushPlannedBranch(...args);
    },
    pushRewrittenBranch: (...args: Parameters<typeof actual.pushRewrittenBranch>) => {
      recordRequest("push", args[1].platform);
      return actual.pushRewrittenBranch(...args);
    },
  };
});

vi.mock("./actions/guarded-delete.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./actions/guarded-delete.js")>();
  return {
    ...actual,
    deletePlannedBranch: (...args: Parameters<typeof actual.deletePlannedBranch>) => {
      recordRequest("deletePlannedBranch", args[2].platform);
      return actual.deletePlannedBranch(...args);
    },
    restoreDeletedBranch: (...args: Parameters<typeof actual.restoreDeletedBranch>) => {
      recordRequest("restoreDeletedBranch", args[2].platform);
      return actual.restoreDeletedBranch(...args);
    },
  };
});

vi.mock("./mirror/mirror-worktree.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mirror/mirror-worktree.js")>();
  return {
    ...actual,
    createWorktree: (...args: Parameters<typeof actual.createWorktree>) => {
      recordRequest("createWorktree", args[0].platform, args[0].worktreesRoot);
      return actual.createWorktree(...args);
    },
    removeWorktree: (...args: Parameters<typeof actual.removeWorktree>) => {
      recordRequest("removeWorktree", args[0].platform, args[0].worktreesRoot);
      return actual.removeWorktree(...args);
    },
  };
});

const CASE_TIMEOUT = 120_000;
const TOKEN = "ghp_actionsPlatformToken1234567890123";
const PULL_TIME = "2026-01-05T00:00:00Z";
const CHANGED_TIME = "2026-01-07T00:00:00Z";
const JANE = { name: "Jane Doe", email: "jane@company.example" };
const ENVIRONMENTS = [
  { environment: "dev", branch: "dev" },
  { environment: "uat", branch: "uat" },
  { environment: "master", branch: "master" },
];

const pull = (input: Omit<FakeNewPull, "updatedAt"> & { updatedAt?: string }): FakeNewPull => ({
  createdAt: PULL_TIME,
  updatedAt: PULL_TIME,
  authorLogin: "jane-work",
  ...input,
});

describe("TrackerService action platform", { timeout: CASE_TIMEOUT }, () => {
  let fixture: FixtureRepo | undefined;
  let workspace: string;
  let dataDirectory: string;
  let server: FakeHttpServer | undefined;
  let github: FakeGitHubRepository;
  let service: TrackerService | undefined;
  let backend: Repository;

  const remote = () => join(workspace, "remotes", "acme-backend.git");
  const remoteGit = (args: readonly string[]) => runGit([`--git-dir=${remote()}`, ...args]);
  const remoteTip = (branch: string) => remoteGit(["rev-parse", `refs/heads/${branch}`]);

  const open = (): TrackerService => {
    if (service === undefined) {
      throw new Error("No service");
    }
    return service;
  };

  // The fake opens a PR at the head the remote has, as GitHub would.
  const refreshFakeBranches = async () => {
    const output = await remoteGit([
      "for-each-ref",
      "--format=%(refname:short) %(objectname)",
      "refs/heads",
    ]);
    github.branches = Object.fromEntries(
      output
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(" ") as [string, string]),
    );
  };

  /** A service on a bare clone of `repo`, its one repo synced; the recordings start empty. */
  const start = async (repo: FixtureRepo, now: Date, pulls: FakeNewPull[] = []) => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-actions-platform-"));
    dataDirectory = join(workspace, "data");
    await mkdir(join(workspace, "remotes"));
    await runGit(["clone", "--quiet", "--bare", "--", repo.dir, remote()]);
    server = await startFakeHttpServer();
    github = await createFakeGitHubRepository("acme", "backend", server);
    for (const each of pulls) {
      github.setPull(each);
    }
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore: createMemorySecretStore(),
      githubBaseUrl: server.url,
      fetch: async (input, init) => {
        if (init?.method === "POST") {
          await refreshFakeBranches();
        }
        return globalThis.fetch(input, init);
      },
      testing: { mirrorRemoteUrl: remote, now: () => now },
    });
    const profile = await service.addAccountProfile({ ...workProfile, tokenSource: "keychain" });
    await service.setProfileToken(profile.id, TOKEN);
    const added = await service.addRepository({
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: profile.id,
    });
    backend = await service.setRepositoryEnvironments(added.id, ENVIRONMENTS);
    // Enabling goes through an access check, which needs ssh; set it through a second connection.
    const database = openDatabase(dataDirectory);
    try {
      setRepositoryEnabled(database, backend.id, true);
    } finally {
      database.close();
    }
    await sync();
    seen.timedGit.length = 0;
    seen.requests.clear();
  };

  const sync = async () => {
    expect((await open().syncRepository(backend.id)).outcome).toBe("synced");
  };

  const featureOf = async (reference: string): Promise<string> => {
    const [feature] = (await open().findFeature(reference)).features;
    if (feature === undefined) {
      throw new Error(`No feature for ${reference}`);
    }
    return feature.id;
  };

  /** Confirms as the user, typing a delete's count, and waits for the run to end. */
  const run = async (made: ActionPlan): Promise<Action> => {
    const count = plannedDeletionCount(made);
    const started = await open().confirmPlan(made.planId, {
      by: "user",
      ...(count === undefined ? {} : { count }),
    });
    await open().waitForRunningActions();
    return open().getAction(started.actionId);
  };

  /** Every timed git run and every request since the last check had the service's platform. */
  const expectPlatformEverywhere = (callees: readonly string[]) => {
    expect(seen.timedGit.length).toBeGreaterThan(0);
    expect(new Set(seen.timedGit)).toEqual(new Set([process.platform]));
    for (const callee of callees) {
      const calls = seen.requests.get(callee) ?? [];
      expect(calls.length, callee).toBeGreaterThan(0);
      expect(new Set(calls.map(({ platform }) => platform)), callee).toEqual(
        new Set([process.platform]),
      );
    }
    // Every worktree the service made or removed is directly under <dataDirectory>/worktrees.
    for (const callee of ["createWorktree", "removeWorktree"]) {
      for (const { root } of seen.requests.get(callee) ?? []) {
        expect(root, callee).toBe(join(dataDirectory, "worktrees"));
      }
    }
    seen.timedGit.length = 0;
    seen.requests.clear();
  };

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      await service?.waitForRunningActions();
      service?.close();
      service = undefined;
      await server?.close();
      server = undefined;
      await fixture?.dispose();
      fixture = undefined;
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, CASE_TIMEOUT);

  it("sends by a copy and syncs the copy with its platform, in <dataDirectory>/worktrees", async () => {
    const b = await createFixtureRepo();
    fixture = b;
    await b.commit("initial", { "README.md": "hello\n", "shared.txt": "base\n" });
    await b.branch("dev");
    await b.commit("Dev shared", { "shared.txt": "dev\n" });
    await b.checkout("master");
    await b.branch("uat");
    await b.checkout("master");
    // Master changes shared.txt too, so a master-based branch's trial merge into dev conflicts.
    await b.commit("Master shared", { "shared.txt": "master\n" });
    await b.branch("fix-c");
    await b.commit("Fix c", { "c.txt": "c1\n" });
    // A later tip of fix-c, reachable through a tag only, so it is never a tracked branch.
    const c2 = await b.commit("Fix c more", { "c.txt": "c2\n" });
    await b.git(["tag", "fix-c-next"]);
    await b.git(["reset", "--quiet", "--hard", "HEAD^"]);
    await b.checkout("master");
    await start(b, new Date("2026-01-10T12:00:00.000Z"));
    const featureId = await featureOf("backend:fix-c");

    const sent = await run(
      await open().planAction("send-to-environment", { feature: featureId, environment: "dev" }),
    );

    expect(sent.state, `${sent.error ?? ""}\n${gitFailures()}`).toBe("succeeded");
    expect(await remoteTip("fix-c--dev")).toMatch(/^[0-9a-f]{40}$/u);
    expectPlatformEverywhere(["createWorktree", "push"]);

    await remoteGit(["update-ref", "refs/heads/fix-c", c2]);
    await sync();
    seen.timedGit.length = 0;
    seen.requests.clear();
    const synced = await run(
      await open().planAction("sync-copy", { feature: featureId, environment: "dev" }),
    );

    expect(synced.state, `${synced.error ?? ""}\n${gitFailures()}`).toBe("succeeded");
    expectPlatformEverywhere(["createWorktree", "push"]);
  });

  it("plans and runs a stack child's rebase with its platform", async () => {
    const b = await createFixtureRepo();
    fixture = b;
    await b.commit("initial", { "README.md": "hello\n" }, JANE);
    await b.branch("dev");
    await b.commit("Dev work", { "dev.txt": "dev\n" }, JANE);
    await b.checkout("master");
    await b.branch("uat");
    await b.checkout("dev");
    await b.branch("feat-main");
    const fm1 = await b.commit("Feature main", { "main.txt": "main\n" }, JANE);
    await b.branch("feat-a");
    await b.commit("Feature a one", { "a.txt": "a\n" }, JANE);
    const a2 = await b.commit("Feature a two", { "a2.txt": "a2\n" }, JANE);
    await b.branch("feat-b");
    const b1 = await b.commit("Feature b", { "b.txt": "b\n" }, JANE);
    // feat-a squashed into feat-main, reachable through a tag only.
    await b.git(["switch", "--quiet", "--detach", fm1]);
    const squash = await b.commit("Feature a (#2)", { "a.txt": "a\n", "a2.txt": "a2\n" }, JANE);
    await b.git(["tag", "squash-a"]);
    await b.checkout("master");
    await start(b, new Date("2026-01-10T12:00:00.000Z"), [
      pull({ number: 1, title: "Feature main", headRef: "feat-main", headSha: fm1 }),
      pull({ number: 2, title: "Feature a", headRef: "feat-a", headSha: a2, baseRef: "feat-main" }),
      pull({ number: 3, title: "Feature b", headRef: "feat-b", headSha: b1, baseRef: "feat-a" }),
    ]);
    // feat-a squash-merged into feat-main by hand.
    await remoteGit(["update-ref", "refs/heads/feat-main", squash]);
    github.setPull(
      pull({
        number: 2,
        state: "closed",
        mergedAt: CHANGED_TIME,
        closedAt: CHANGED_TIME,
        updatedAt: CHANGED_TIME,
        mergeCommitSha: squash,
      }),
    );
    await sync();
    const featureId = await featureOf("backend:feat-b");
    seen.timedGit.length = 0;
    seen.requests.clear();

    const made = await open().planAction("rebase-stack-child", {
      feature: featureId,
      repository: "backend",
      branch: "feat-b",
    });
    expect(made.refused).toBe(false);
    const action = await run(made);

    expect(action.state, `${action.error ?? ""}\n${gitFailures()}`).toBe("succeeded");
    expect(await remoteGit(["rev-parse", `${await remoteTip("feat-b")}^`])).toBe(squash);
    expectPlatformEverywhere(["createWorktree", "push"]);
  });

  it("deletes a branch and restores it with its platform", async () => {
    const b = await createFixtureRepo();
    fixture = b;
    await b.commit("initial", { "README.md": "hello\n" }, JANE);
    await b.branch("dev");
    await b.checkout("master");
    await b.branch("uat");
    await b.checkout("master");
    await b.branch("old-1");
    const old = await b.commit("Work on old-1", { "old-1.txt": "old-1\n" }, JANE);
    for (const environment of ["dev", "uat", "master"]) {
      // One working copy: merges go in order.
      await b.checkout(environment);
      await b.merge("old-1", `Merge old-1 into ${environment}`);
    }
    await b.checkout("master");
    // Two months after the fixture's commits: past the 30-day idle threshold.
    await start(b, new Date("2026-03-01T12:00:00.000Z"));

    const deleted = await run(
      await open().planAction("delete-branches", { repository: "backend", branches: ["old-1"] }),
    );

    expect(deleted.state, `${deleted.error ?? ""}\n${gitFailures()}`).toBe("succeeded");
    expect(await remoteGit(["for-each-ref", "refs/heads/old-1"])).toBe("");
    expectPlatformEverywhere(["deletePlannedBranch"]);

    const restored = await run(
      await open().planAction("restore-branch", {
        repository: "backend",
        branch: "old-1",
        sha: old,
      }),
    );

    expect(restored.state, `${restored.error ?? ""}\n${gitFailures()}`).toBe("succeeded");
    expect(await remoteTip("old-1")).toBe(old);
    expectPlatformEverywhere(["restoreDeletedBranch"]);
  });
});
