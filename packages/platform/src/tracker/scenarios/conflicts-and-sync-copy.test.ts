import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo, startFakeHttpServer } from "../__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "../__fixtures__/index.js";
import type { Action, ActionPlan, ActionTarget, Repository } from "@jarvis/core/tracker";

import { createMemorySecretStore, type SecretStore } from "../accounts/secret-store.js";
import { continueConflictExecutor } from "../actions/continue-conflict.js";
import {
  type ActionExecutor,
  productionActionExecutors,
  testNoopExecutor,
} from "../actions/executors.js";
import { actionWorktreeId } from "../actions/worktree-sweep.js";
import { ConflictError } from "@jarvis/core/tracker";
import { runGit } from "../git/run.js";
import { mirrorPath } from "../mirror/mirror-git.js";
import { closeActionConflict } from "../settings/action-conflicts.js";
import { setRepositoryEnabled } from "../settings/repositories.js";
import { openDatabase } from "../store/database.js";
import { TrackerService } from "../tracker-service.js";
import {
  createFakeGitHubRepository,
  type FakeGitHubRepository,
  type FakeNewPull,
} from "../__fixtures__/fake-github-repository.js";
import { workProfile } from "../__fixtures__/test-database.js";

// Spec 019 step 2: kept conflicts, continue, abort and sync copy (docs/05 "Send to environment"
// step 3, "Sync copy"; docs/07 flow A). Real git on fixture repos with local bare remotes, GitHub
// from a fake server: no network, nothing real is pushed or opened.

const CASE_TIMEOUT = 120_000;
const TOKEN = "ghp_conflictsAndSyncCopyToken123456789";
const NOW = new Date("2026-01-10T12:00:00.000Z");
const ENVIRONMENTS = [
  { environment: "dev", branch: "dev" },
  { environment: "uat", branch: "uat" },
  { environment: "master", branch: "master" },
];

const SEND = "send-to-environment";
const CONTINUE = "continue-conflict";
const SYNC = "sync-copy";
// Test-only: holds a repo's mirror lock, so a test can act between two steps of a run.
const HOLD = "test-hold";
const USER = { type: "user" } as const;
const AGENT = { type: "agent", name: "claude" } as const;

type Tip = "m0" | "d2" | "a2" | "a3" | "b1" | "b2" | "d1" | "dShared" | "c1" | "c2" | "c2Clash";

describe("kept conflicts, continue, abort and sync copy", { timeout: CASE_TIMEOUT }, () => {
  let backendFixture: FixtureRepo;
  let portalFixture: FixtureRepo;
  const tips = {} as Record<Tip, string>;
  let workspace: string;
  let dataDirectory: string;
  let server: FakeHttpServer;
  let backendGitHub: FakeGitHubRepository;
  let portalGitHub: FakeGitHubRepository;
  let secretStore: SecretStore;
  let service: TrackerService;
  let backend: Repository;
  let portal: Repository;

  const remoteOf = (name: string) => join(workspace, "remotes", `acme-${name}.git`);
  const remoteGit = (name: string, args: readonly string[]) =>
    runGit([`--git-dir=${remoteOf(name)}`, ...args]);
  const remoteTip = async (name: string, branch: string): Promise<string | null> => {
    const output = await remoteGit(name, [
      "for-each-ref",
      "--format=%(objectname)",
      `refs/heads/${branch}`,
    ]);
    return output === "" ? null : output;
  };

  // The fake opens a PR at the head the remote has, as GitHub would.
  const refreshFakeBranches = async () => {
    const fakes = [
      ["backend", backendGitHub],
      ["portal", portalGitHub],
    ] as const;
    await Promise.all(
      fakes.map(async ([name, fake]) => {
        const output = await remoteGit(name, [
          "for-each-ref",
          "--format=%(refname:short) %(objectname)",
          "refs/heads",
        ]);
        fake.branches = Object.fromEntries(
          output
            .split("\n")
            .filter(Boolean)
            .map((line) => line.split(" ") as [string, string]),
        );
      }),
    );
  };

  // A test may hold a PR's POST, e.g. to stop the app between a push and its PR.
  let beforePost: ((url: string) => Promise<void>) | undefined;

  /** A promise and the function that resolves it. */
  const signal = () => {
    let fire: () => void = () => undefined;
    const fired = new Promise<void>((resolve) => {
      fire = resolve;
    });
    return { fired, fire };
  };

  // Holds backend's mirror lock in a worktree of its own, running its queued step while held.
  interface HolderTurn {
    step: () => Promise<void>;
    done: () => void;
  }
  const whileHeld: HolderTurn[] = [];
  const holder: ActionExecutor = {
    plan: (context) => testNoopExecutor.plan(context),
    execute: async (_plan, context) => {
      const turn = whileHeld.shift();
      try {
        await context.tools.inWorktree(
          backend.id,
          {
            id: actionWorktreeId(context.actionId, backend.id),
            startSha: tips.d2,
            committer: { name: "Jane Doe", email: "jane@company.example" },
          },
          turn?.step ?? (() => Promise.resolve()),
        );
        return { summary: "Held the lock.", details: [] };
      } finally {
        turn?.done();
      }
    },
  };

  /**
   * Starts a holder whose time with the lock is `step`. The lock queues on the call, so once this
   * resolves the holder is in the queue; `held` says it has the lock, `done` that its run ended.
   */
  const queueHolder = async (step: () => Promise<void>) => {
    const held = signal();
    const done = signal();
    whileHeld.push({
      step: async () => {
        held.fire();
        await step();
      },
      done: done.fire,
    });
    await service.confirmPlan((await service.planAction(HOLD, {})).planId, { by: "user" });
    return { held: held.fired, done: done.fired };
  };

  /** A lock holder's step that keeps the lock until `release` is called. */
  const holdUntilReleased = () => {
    const { fired, fire } = signal();
    return { released: fired, release: fire };
  };

  // The real continue, watched: when its confirmation's worktree check queues on the mirror lock,
  // and when a run of it ends, however it ends.
  let staleCheckQueued = signal();
  let continueSettled = signal();
  const watchedContinue: ActionExecutor = {
    plan: (context) => continueConflictExecutor.plan(context),
    execute: async (plan, context) => {
      try {
        return await continueConflictExecutor.execute(plan, context);
      } finally {
        continueSettled.fire();
      }
    },
    staleReason: (plan, tools) =>
      continueConflictExecutor.staleReason?.(plan, {
        ...tools,
        inKeptWorktree: (conflict, work) => {
          // The lock queues on the call, so it is queued once this returns.
          const queued = tools.inKeptWorktree(conflict, work);
          staleCheckQueued.fire();
          return queued;
        },
      }) ?? Promise.resolve(undefined),
  };

  const openService = async (recoverInterruptedActions = false) => {
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore,
      githubBaseUrl: server.url,
      recoverInterruptedActions,
      fetch: async (input, init) => {
        if (init?.method === "POST") {
          await refreshFakeBranches();
          if (beforePost !== undefined) {
            await beforePost(input instanceof Request ? input.url : String(input));
          }
        }
        return globalThis.fetch(input, init);
      },
      testing: {
        mirrorRemoteUrl: ({ name }) => remoteOf(name),
        now: () => NOW,
        actionExecutors: new Map([
          ...productionActionExecutors(),
          [CONTINUE, watchedContinue],
          [HOLD, holder],
        ]),
      },
    });
  };

  const featureOf = async (reference: string): Promise<string> => {
    const found = await service.findFeature(reference);
    const [feature] = found.features;
    if (feature === undefined) {
      throw new Error(`No feature for ${reference}`);
    }
    return feature.id;
  };

  const plan = (
    kind: string,
    target: ActionTarget,
    requestedBy?: Parameters<TrackerService["planAction"]>[2],
  ) => service.planAction(kind, target, requestedBy);

  /** Confirms as the user and waits for the run to end. */
  const run = async (made: ActionPlan): Promise<Action> => {
    const started = await service.confirmPlan(made.planId, { by: "user" });
    await service.waitForRunningActions();
    return service.getAction(started.actionId);
  };

  const send = async (reference: string, environment = "dev") =>
    run(await plan(SEND, { feature: await featureOf(reference), environment }));

  const continueConflict = async (actionId: string, repository = "backend") =>
    run(await plan(CONTINUE, { action: actionId, repository }));

  const worktreeOf = (actionId: string, repository: Repository = backend) =>
    join(dataDirectory, "worktrees", actionWorktreeId(actionId, repository.id));

  /** What a person does in the kept worktree: write the resolution and stage it. */
  const resolve = async (worktree: string, file: string, content: string) => {
    await writeFile(join(worktree, file), content);
    await runGit(["add", "--", file], { cwd: worktree });
  };

  /** git as a person runs it in the kept worktree. */
  const inWorktree = (worktree: string, args: readonly string[]) => runGit(args, { cwd: worktree });

  /** A file in the worktree's own git directory, such as MERGE_MSG. */
  const gitPathOf = async (worktree: string, name: string) =>
    resolvePath(worktree, await inWorktree(worktree, ["rev-parse", "--git-path", name]));

  /** A new commit on top of `parent` in a remote, for moving its branches forward. */
  const remoteCommitOn = async (name: string, parent: string, message: string) =>
    remoteGit(name, [
      "-c",
      "user.name=Teammate",
      "-c",
      "user.email=teammate@company.example",
      "commit-tree",
      `${parent}^{tree}`,
      "-p",
      parent,
      "-m",
      message,
    ]);

  const worktreeEntries = async () =>
    readdir(join(dataDirectory, "worktrees")).catch(() => [] as string[]);

  const mirrorWorktrees = async (repository: Repository) => {
    const output = await runGit([
      `--git-dir=${mirrorPath(join(dataDirectory, "mirrors"), repository.id)}`,
      "worktree",
      "list",
      "--porcelain",
    ]);
    return output.split("\n").filter((line) => line.startsWith("worktree "));
  };

  const subjectsOnCopy = async (copy: string) =>
    (await remoteGit("backend", ["log", "--format=%s", `dev..${copy}`])).split("\n");

  const driftOf = async (featureId: string, copyBranch: string) => {
    const report = await service.getFeatureStatus(featureId);
    return report.copyDrift.find((drift) => drift.copyBranch === copyBranch);
  };

  /** The feature's backend cell in dev, as the matrix shows it. */
  const devCellOf = async (featureId: string) => {
    const report = await service.getFeatureStatus(featureId);
    const cell = report.status.environments.find(({ environment }) => environment === "dev");
    return { status: cell?.status, flags: cell?.flags, copyDrift: cell?.copyDrift };
  };

  const movedFixC = async (to: string) => {
    await remoteGit("backend", ["update-ref", "refs/heads/fix-c", to]);
    expect((await service.syncRepository(backend.id)).outcome).toBe("synced");
  };

  beforeAll(async () => {
    const b = await createFixtureRepo();
    backendFixture = b;
    tips.m0 = await b.commit("initial", {
      "README.md": "hello\n",
      "shared.txt": "base\n",
      "other.txt": "base\n",
    });
    await b.branch("dev");
    await b.commit("Dev shared", { "shared.txt": "dev\n" });
    tips.d2 = await b.commit("Dev other", { "other.txt": "dev\n" });
    await b.checkout("master");
    await b.branch("uat");
    await b.checkout("master");
    // Master changes shared.txt too, so a master-based branch's trial merge into dev conflicts.
    await b.commit("Master shared", { "shared.txt": "master\n" });
    // A: its second pick conflicts with dev's shared.txt; the first and third are clean.
    await b.branch("fix-a");
    await b.commit("Fix a one", { "a.txt": "a\n" });
    tips.a2 = await b.commit("Fix a shared", { "shared.txt": "fix-a\n" });
    tips.a3 = await b.commit("Fix a three", { "a3.txt": "3\n" });
    // B: both picks conflict, one after the other.
    await b.checkout("master");
    await b.branch("fix-b");
    tips.b1 = await b.commit("Fix b shared", { "shared.txt": "fix-b\n" });
    tips.b2 = await b.commit("Fix b other", { "other.txt": "fix-b\n" });
    // D: signed off, so its messages end in a trailer block; the second pick conflicts.
    await b.checkout("master");
    await b.branch("fix-d");
    tips.d1 = await b.commit("Fix d one\n\nSigned-off-by: Dev <dev@example.com>", {
      "d.txt": "d\n",
    });
    tips.dShared = await b.commit("Fix d shared\n\nSigned-off-by: Dev <dev@example.com>", {
      "shared.txt": "fix-d\n",
    });
    // C: a clean copy to sync, with a clean next commit and a clashing one, off the remote at first.
    await b.checkout("master");
    await b.branch("fix-c");
    tips.c1 = await b.commit("Fix c", { "c.txt": "c1\n" });
    await b.branch("fix-c-next");
    tips.c2 = await b.commit("Fix c more", { "c.txt": "c2\n" });
    await b.git(["switch", "--quiet", "-c", "fix-c-clash", tips.c1]);
    tips.c2Clash = await b.commit("Fix c shared", { "shared.txt": "fix-c\n" });
    await b.checkout("master");

    // Portal's half of A: from dev, merging cleanly, so a direct PR.
    const p = await createFixtureRepo();
    portalFixture = p;
    await p.commit("initial", { "p.txt": "base\n" });
    await p.branch("dev");
    await p.commit("Dev p", { "pdev.txt": "d\n" });
    await p.branch("fix-a");
    await p.commit("Portal fix a", { "pa.txt": "a\n" });
    await p.checkout("master");
  }, CASE_TIMEOUT);

  afterAll(async () => {
    await backendFixture.dispose();
    await portalFixture.dispose();
  }, CASE_TIMEOUT);

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-conflicts-"));
    dataDirectory = join(workspace, "data");
    await mkdir(join(workspace, "remotes"));
    await runGit(["clone", "--quiet", "--bare", "--", backendFixture.dir, remoteOf("backend")]);
    await runGit(["clone", "--quiet", "--bare", "--", portalFixture.dir, remoteOf("portal")]);
    // Their commits stay in the remote; a test moves fix-c onto one to make drift.
    await remoteGit("backend", ["branch", "-D", "fix-c-next", "fix-c-clash"]);
    server = await startFakeHttpServer();
    backendGitHub = await createFakeGitHubRepository("acme", "backend", server);
    portalGitHub = await createFakeGitHubRepository("acme", "portal", server);
    secretStore = createMemorySecretStore();
    await openService();
    const profile = await service.addAccountProfile({ ...workProfile, tokenSource: "keychain" });
    await service.setProfileToken(profile.id, TOKEN);
    const add = async (name: string) => {
      const added = await service.addRepository({
        owner: "acme",
        name,
        label: name,
        accountProfileId: profile.id,
      });
      return service.setRepositoryEnvironments(added.id, ENVIRONMENTS);
    };
    backend = await add("backend");
    portal = await add("portal");
    // Enabling goes through an access check, which needs ssh; set it through a second connection.
    const database = openDatabase(dataDirectory);
    try {
      setRepositoryEnabled(database, backend.id, true);
      setRepositoryEnabled(database, portal.id, true);
    } finally {
      database.close();
    }
    for (const repository of [backend, portal]) {
      // One at a time, as the app syncs.
      // eslint-disable-next-line no-await-in-loop
      expect((await service.syncRepository(repository.id)).outcome).toBe("synced");
    }
  }, CASE_TIMEOUT);

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      beforePost = undefined;
      whileHeld.length = 0;
      await service?.waitForRunningActions();
      service?.close();
      await server?.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, CASE_TIMEOUT);

  describe("a conflict in send to environment", () => {
    it("keeps the worktree, then a continue after a hand resolution pushes, opens and links", async () => {
      const featureId = await featureOf("backend:fix-a");

      const sent = await send("backend:fix-a");

      expect(sent.state, sent.error ?? "").toBe("conflict");
      expect(sent.finishedAt).toBeNull();
      expect(sent.outcome?.details).toEqual([
        `backend: conflict: cherry-picking ${tips.a2.slice(0, 12)} onto fix-a--dev conflicts in shared.txt; nothing was pushed. The worktree is kept: resolve and stage it there, then continue, or abort.`,
      ]);
      expect(await worktreeEntries()).toEqual([actionWorktreeId(sent.actionId, backend.id)]);
      expect(await remoteTip("backend", "fix-a--dev")).toBeNull();
      expect(backendGitHub.createdPulls).toEqual([]);
      expect(JSON.stringify(sent)).not.toContain(workspace);

      // Not resolved yet: the file is still unmerged.
      await expect(plan(CONTINUE, { action: sent.actionId })).rejects.toThrow(
        /isn't resolved yet: still unmerged: shared\.txt/u,
      );
      await resolve(worktreeOf(sent.actionId), "shared.txt", "resolved\n");

      const continuing = await plan(CONTINUE, { action: sent.actionId, repository: "backend" });

      expect(continuing.steps.map(({ kind }) => kind)).toEqual([
        "note",
        "cherry-pick",
        "cherry-pick",
        "push",
        "open-pr",
        "note",
      ]);
      expect(continuing.steps[1]?.detail).toMatch(
        new RegExp(`commit the pick of ${tips.a2.slice(0, 12)} as resolved and staged`, "u"),
      );
      expect(continuing.steps[2]?.detail).toContain(tips.a3.slice(0, 12));
      expect(continuing.guard).toEqual([
        expect.objectContaining({ branch: "fix-a--dev", verdict: "allowed", leaseSha: null }),
      ]);
      expect(continuing.preconditions).toEqual(
        expect.arrayContaining([
          { repositoryId: backend.id, branch: "dev", sha: tips.d2 },
          { repositoryId: backend.id, branch: "fix-a--dev", sha: null },
        ]),
      );

      const continued = await run(continuing);

      expect(continued.state, continued.error ?? "").toBe("succeeded");
      const copyTip = await remoteTip("backend", "fix-a--dev");
      expect(await subjectsOnCopy("fix-a--dev")).toEqual([
        "Fix a three",
        "Fix a shared",
        "Fix a one",
      ]);
      expect(await remoteGit("backend", ["show", `${copyTip ?? ""}~1:shared.txt`])).toBe(
        "resolved",
      );
      expect(
        await remoteGit("backend", ["log", "-1", "--format=%B", `${copyTip ?? ""}~1`]),
      ).toContain(`(cherry picked from commit ${tips.a2})`);
      expect(backendGitHub.createdPulls).toEqual([
        expect.objectContaining({ headRef: "fix-a--dev", headSha: copyTip, baseRef: "dev" }),
      ]);
      const detail = await service.getFeature(featureId);
      expect(detail.members).toContainEqual(
        expect.objectContaining({
          branchName: "fix-a--dev",
          role: "env-copy",
          sourceBranch: "fix-a",
        }),
      );
      expect(await service.getAction(sent.actionId)).toMatchObject({ state: "continued" });
      expect(await worktreeEntries()).toEqual([]);
      expect(await mirrorWorktrees(backend)).toHaveLength(1);
      expect(JSON.stringify(continued)).not.toContain(workspace);
    });

    it("stops a continue on the next conflict, then finishes with a second continue", async () => {
      const sent = await send("backend:fix-b");
      expect(sent.state, sent.error ?? "").toBe("conflict");
      const worktree = worktreeOf(sent.actionId);
      await resolve(worktree, "shared.txt", "resolved\n");

      const first = await continueConflict(sent.actionId);

      expect(first.state, first.error ?? "").toBe("conflict");
      expect(first.outcome?.details).toEqual([
        expect.stringContaining(
          `cherry-picking ${tips.b2.slice(0, 12)} onto fix-b--dev conflicts in other.txt`,
        ),
      ]);
      // The first conflict passed to the continue, so the original is done with; the continue's
      // own worktree is kept, the person's earlier one removed.
      expect(await service.getAction(sent.actionId)).toMatchObject({ state: "continued" });
      expect(await worktreeEntries()).toEqual([actionWorktreeId(first.actionId, backend.id)]);
      expect(await remoteTip("backend", "fix-b--dev")).toBeNull();
      // The original has nothing open left; the continue's own conflict is what goes on.
      await expect(plan(CONTINUE, { action: sent.actionId })).rejects.toThrow(
        /no open conflict to continue/u,
      );
      // It holds the person's first resolution, so an agent can't throw it away, even untouched.
      await expect(service.abortConflict(first.actionId, "backend", AGENT)).rejects.toThrow(
        /stopped a continue.*only the user can abort it/u,
      );

      await resolve(worktreeOf(first.actionId), "other.txt", "resolved\n");
      const second = await continueConflict(first.actionId);

      expect(second.state, second.error ?? "").toBe("succeeded");
      expect(await subjectsOnCopy("fix-b--dev")).toEqual(["Fix b other", "Fix b shared"]);
      expect(await service.getAction(first.actionId)).toMatchObject({ state: "continued" });
      expect(backendGitHub.createdPulls).toHaveLength(1);
      expect(await worktreeEntries()).toEqual([]);
    });

    it("ends a multi-repo send with one conflict and one direct PR continued after a continue", async () => {
      const featureId = await featureOf("backend:fix-a");
      await service.link("portal:fix-a", featureId, "main");

      const sent = await send("backend:fix-a");

      expect(sent.state, sent.error ?? "").toBe("conflict");
      expect(sent.outcome?.details).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^backend: conflict: /u),
          expect.stringMatching(/^portal: opened PR #\d+ fix-a → dev: /u),
        ]),
      );
      expect(portalGitHub.createdPulls).toHaveLength(1);

      await resolve(worktreeOf(sent.actionId), "shared.txt", "resolved\n");
      const continued = await continueConflict(sent.actionId);

      expect(continued.state, continued.error ?? "").toBe("succeeded");
      expect(await service.getAction(sent.actionId)).toMatchObject({ state: "continued" });
      expect(backendGitHub.createdPulls).toHaveLength(1);
    });

    it("keeps a conflict across a restart, past the sweep, and continues it afterwards", async () => {
      const sent = await send("backend:fix-a");
      await resolve(worktreeOf(sent.actionId), "shared.txt", "resolved\n");
      service.close();

      await openService(true);
      expect(await service.getAction(sent.actionId)).toMatchObject({ state: "conflict" });
      // Another send sweeps orphan worktrees first; the kept one stays.
      expect((await send("backend:fix-c")).state).toBe("succeeded");
      expect(await worktreeEntries()).toEqual([actionWorktreeId(sent.actionId, backend.id)]);

      const continued = await continueConflict(sent.actionId);

      expect(continued.state, continued.error ?? "").toBe("succeeded");
      expect(await remoteTip("backend", "fix-a--dev")).not.toBeNull();
      expect(await service.getAction(sent.actionId)).toMatchObject({ state: "continued" });
    });
  });

  describe("what a continue pushes", () => {
    it("pushes the resolution as planned despite a git add and a MERGE_MSG edit after the confirmation", async () => {
      const sent = await send("backend:fix-a");
      const worktree = worktreeOf(sent.actionId);
      await resolve(worktree, "shared.txt", "resolved\n");
      const made = await plan(CONTINUE, { action: sent.actionId });
      const first = holdUntilReleased();
      await (await queueHolder(() => first.released)).held;
      // The confirmation's worktree check queues behind the holder; the tamperer queues next, so
      // it changes the worktree after the check passed and before the run reads anything.
      staleCheckQueued = signal();
      const confirming = service.confirmPlan(made.planId, { by: "user" });
      await staleCheckQueued.fired;
      let tampered = false;
      await queueHolder(async () => {
        await resolve(worktree, "shared.txt", "changed after the confirmation\n");
        await writeFile(await gitPathOf(worktree, "MERGE_MSG"), "Tampered message\n");
        tampered = true;
      });
      first.release();
      const started = await confirming;
      expect(started.state, started.error ?? "").toBe("running");
      await service.waitForRunningActions();

      expect(tampered).toBe(true);
      expect(await service.getAction(started.actionId)).toMatchObject({ state: "succeeded" });
      const copyTip = await remoteTip("backend", "fix-a--dev");
      const resolution = `${copyTip ?? ""}~1`;
      expect(await remoteGit("backend", ["show", `${resolution}:shared.txt`])).toBe("resolved");
      expect(await remoteGit("backend", ["log", "-1", "--format=%B", resolution])).toBe(
        `Fix a shared\n\n(cherry picked from commit ${tips.a2})`,
      );
      expect(await remoteGit("backend", ["log", "-1", "--format=%an|%cn", resolution])).toBe(
        "Fixture Dev|Jane Doe",
      );
      // Both worktrees went: the person's and the run's own.
      expect(await worktreeEntries()).toEqual([]);
    });

    it("plans without touching the person's index, even with their index.lock in place", async () => {
      const sent = await send("backend:fix-a");
      const worktree = worktreeOf(sent.actionId);
      await resolve(worktree, "shared.txt", "resolved\n");
      const index = await gitPathOf(worktree, "index");
      const before = await readFile(index);
      // As a person's git leaves it mid-command, or after a crash.
      await writeFile(`${index}.lock`, "");

      const made = await plan(CONTINUE, { action: sent.actionId });

      expect(made.steps.some(({ kind }) => kind === "cherry-pick")).toBe(true);
      expect((await readFile(index)).equals(before)).toBe(true);
      expect(await readFile(`${index}.lock`, "utf8")).toBe("");
      await rm(`${index}.lock`);
      expect((await run(made)).state).toBe("succeeded");
    });

    it("follows cherry-pick -x for the trailer under a Signed-off-by block", async () => {
      const sent = await send("backend:fix-d");
      await resolve(worktreeOf(sent.actionId), "shared.txt", "resolved\n");

      expect((await continueConflict(sent.actionId)).state).toBe("succeeded");

      const copyTip = await remoteTip("backend", "fix-d--dev");
      // The resolution, made by commit-tree, matches the clean pick git made before it.
      expect(await remoteGit("backend", ["log", "-1", "--format=%B", copyTip ?? ""])).toBe(
        `Fix d shared\n\nSigned-off-by: Dev <dev@example.com>\n(cherry picked from commit ${tips.dShared})`,
      );
      expect(await remoteGit("backend", ["log", "-1", "--format=%B", `${copyTip ?? ""}~1`])).toBe(
        `Fix d one\n\nSigned-off-by: Dev <dev@example.com>\n(cherry picked from commit ${tips.d1})`,
      );
    });

    it("refuses a second continue of a conflict while one runs, and expires one planned before", async () => {
      const sent = await send("backend:fix-a");
      await resolve(worktreeOf(sent.actionId), "shared.txt", "resolved\n");
      const firstPlan = await plan(CONTINUE, { action: sent.actionId });
      const secondPlan = await plan(CONTINUE, { action: sent.actionId });
      const first = holdUntilReleased();
      await (await queueHolder(() => first.released)).held;
      staleCheckQueued = signal();
      const confirming = service.confirmPlan(firstPlan.planId, { by: "user" });
      await staleCheckQueued.fired;
      // The run then waits behind a second holder, so it is surely still running below.
      const second = holdUntilReleased();
      const holderTwo = await queueHolder(() => second.released);
      first.release();
      const running = await confirming;
      expect(running.state, running.error ?? "").toBe("running");
      await holderTwo.held;

      await expect(plan(CONTINUE, { action: sent.actionId })).rejects.toThrow(
        new RegExp(`A continue of action ${sent.actionId}'s conflict is running`, "u"),
      );
      second.release();
      await service.waitForRunningActions();
      expect(await service.getAction(running.actionId)).toMatchObject({ state: "succeeded" });

      // A plan made before the first ran can't run now: it expires, pushing nothing.
      const late = await run(secondPlan);
      // The copy branch it expected absent now exists, so it can't run.
      expect(late.state, late.error ?? "").toBe("expired");
      expect(late.error).toMatch(
        /The plan can no longer run\. A branch it was made from moved: fix-a--dev/u,
      );
      expect(await subjectsOnCopy("fix-a--dev")).toHaveLength(3);
    });

    it("re-checks under the lock that the conflict is still open before building anything", async () => {
      const sent = await send("backend:fix-a");
      await resolve(worktreeOf(sent.actionId), "shared.txt", "resolved\n");
      const made = await plan(CONTINUE, { action: sent.actionId });
      const first = holdUntilReleased();
      await (await queueHolder(() => first.released)).held;
      staleCheckQueued = signal();
      const confirming = service.confirmPlan(made.planId, { by: "user" });
      await staleCheckQueued.fired;
      // Queued after the confirmation's check and before the run: the conflict closes meanwhile.
      await queueHolder(() => {
        const database = openDatabase(dataDirectory);
        try {
          closeActionConflict(database, sent.actionId, backend.id, {
            state: "aborted",
            at: NOW.toISOString(),
          });
        } finally {
          database.close();
        }
        return Promise.resolve();
      });
      first.release();
      const started = await confirming;
      expect(started.state, started.error ?? "").toBe("running");
      await service.waitForRunningActions();

      const ended = await service.getAction(started.actionId);
      expect(ended.state, ended.error ?? "").toBe("failed");
      expect(ended.error).toMatch(/conflict closed while this continue waited/u);
      expect(await remoteTip("backend", "fix-a--dev")).toBeNull();
    });

    it("refuses a continue whose HEAD moved under the pick in progress", async () => {
      const sent = await send("backend:fix-a");
      const worktree = worktreeOf(sent.actionId);
      await resolve(worktree, "shared.txt", "resolved\n");
      // Still picking, but on another HEAD than the conflict left.
      await inWorktree(worktree, ["update-ref", "--no-deref", "HEAD", "HEAD~1"]);

      await expect(plan(CONTINUE, { action: sent.actionId })).rejects.toThrow(
        /HEAD moved since the conflict/u,
      );
    });

    it("refuses a continue while a sequencer is in progress, at planning and at confirmation", async () => {
      const sent = await send("backend:fix-a");
      const worktree = worktreeOf(sent.actionId);
      await resolve(worktree, "shared.txt", "resolved\n");
      const made = await plan(CONTINUE, { action: sent.actionId });
      const sequencer = await gitPathOf(worktree, "sequencer");
      await mkdir(sequencer);

      await expect(plan(CONTINUE, { action: sent.actionId })).rejects.toThrow(
        /multi-commit cherry-pick, revert or rebase is in progress/u,
      );
      const refused = await run(made);
      expect(refused.state, refused.error ?? "").toBe("expired");
      expect(refused.error).toMatch(/multi-commit cherry-pick, revert or rebase/u);
      expect(await remoteTip("backend", "fix-a--dev")).toBeNull();
    });

    it("takes one resolution commit made by hand, listed in the plan, and refuses more", async () => {
      const sent = await send("backend:fix-a");
      const worktree = worktreeOf(sent.actionId);
      await resolve(worktree, "shared.txt", "resolved\n");
      await inWorktree(worktree, ["commit", "--quiet", "--no-edit"]);
      const handCommit = await inWorktree(worktree, ["rev-parse", "HEAD"]);

      const made = await plan(CONTINUE, { action: sent.actionId });

      expect(made.steps.map(({ detail }) => detail)).toContain(
        `backend: keep the resolution committed by hand in the worktree: ${handCommit.slice(0, 12)} Fix a shared.`,
      );

      await writeFile(join(worktree, "extra.txt"), "extra\n");
      await inWorktree(worktree, ["add", "extra.txt"]);
      await inWorktree(worktree, ["commit", "--quiet", "-m", "Something else"]);
      await expect(plan(CONTINUE, { action: sent.actionId })).rejects.toThrow(
        /only the one resolution commit may follow the conflict, and it has 2 commits: .*Fix a shared; .*Something else/u,
      );
      expect((await run(made)).state).toBe("expired");

      // Back to the one commit: it is pushed as it is, the remaining pick on top.
      await inWorktree(worktree, ["update-ref", "--no-deref", "HEAD", handCommit]);
      await inWorktree(worktree, ["rm", "--quiet", "--cached", "extra.txt"]);
      await rm(join(worktree, "extra.txt"));
      const continued = await continueConflict(sent.actionId);
      expect(continued.state, continued.error ?? "").toBe("succeeded");
      const copyTip = await remoteTip("backend", "fix-a--dev");
      expect(await remoteGit("backend", ["rev-parse", `${copyTip ?? ""}~1`])).toBe(handCommit);
    });

    it("keeps the conflict open after a failed push, and a second continue then works", async () => {
      const sent = await send("backend:fix-a");
      await resolve(worktreeOf(sent.actionId), "shared.txt", "resolved\n");
      const made = await plan(CONTINUE, { action: sent.actionId });
      // Someone pushes the copy branch first: the push's absent lease fails.
      await remoteGit("backend", ["branch", "fix-a--dev", tips.d2]);

      const failed = await run(made);

      expect(failed.state, failed.error ?? "").toBe("failed");
      expect(failed.outcome?.details).toEqual([
        "backend: failed: fix-a--dev changed on the remote since the plan was made; nothing was pushed. The conflict stays open with its worktree as it was: continue it again or abort it.",
      ]);
      expect(await service.getAction(sent.actionId)).toMatchObject({ state: "conflict" });
      expect(await worktreeEntries()).toEqual([actionWorktreeId(sent.actionId, backend.id)]);

      await remoteGit("backend", ["branch", "-D", "fix-a--dev"]);
      const continued = await continueConflict(sent.actionId);

      expect(continued.state, continued.error ?? "").toBe("succeeded");
      expect(await subjectsOnCopy("fix-a--dev")).toEqual([
        "Fix a three",
        "Fix a shared",
        "Fix a one",
      ]);
    });

    it("warns, and still continues, when the environment branch moved since the conflict", async () => {
      const sent = await send("backend:fix-a");
      await resolve(worktreeOf(sent.actionId), "shared.txt", "resolved\n");
      const later = await remoteCommitOn("backend", tips.d2, "Later dev work");
      await remoteGit("backend", ["update-ref", "refs/heads/dev", later]);
      expect((await service.syncRepository(backend.id)).outcome).toBe("synced");

      const made = await plan(CONTINUE, { action: sent.actionId });

      expect(made.steps.find(({ note }) => note === "warning")?.detail).toBe(
        "backend: dev moved since the conflict; the PR may show conflicts.",
      );
      expect((await run(made)).state).toBe("succeeded");
    });

    it("tells a worktree that can't be read without its path or git's output", async () => {
      const sent = await send("backend:fix-a");
      const worktree = worktreeOf(sent.actionId);
      await rm(join(worktree, ".git"));

      const error = await plan(CONTINUE, { action: sent.actionId }).then(
        () => undefined,
        (failure: unknown) => failure,
      );

      expect(error).toBeInstanceOf(ConflictError);
      expect(String(error)).toMatch(/the conflict's worktree can't be read .*; abort it\./u);
      expect(String(error)).not.toContain(workspace);
      expect(String(error)).not.toMatch(/fatal:/u);
    });
  });

  describe("a crash mid-continue", () => {
    it("before the push: the continue fails at restart, nothing is pushed, a new continue works", async () => {
      const sent = await send("backend:fix-a");
      await resolve(worktreeOf(sent.actionId), "shared.txt", "resolved\n");
      const made = await plan(CONTINUE, { action: sent.actionId });
      const first = holdUntilReleased();
      const holderOne = await queueHolder(() => first.released);
      await holderOne.held;
      staleCheckQueued = signal();
      continueSettled = signal();
      const confirming = service.confirmPlan(made.planId, { by: "user" });
      await staleCheckQueued.fired;
      // A second holder queues ahead of the run, which then waits for the lock until the crash.
      const second = holdUntilReleased();
      const holderTwo = await queueHolder(() => second.released);
      first.release();
      const started = await confirming;
      await holderOne.done;
      await holderTwo.held;
      service.close();
      second.release();
      // Both runs of the closed service end before the app "restarts".
      await continueSettled.fired;
      await holderTwo.done;

      await openService(true);

      expect(await service.getAction(started.actionId)).toMatchObject({ state: "failed" });
      expect(await service.getAction(sent.actionId)).toMatchObject({ state: "conflict" });
      expect(await remoteTip("backend", "fix-a--dev")).toBeNull();
      const continued = await continueConflict(sent.actionId);
      expect(continued.state, continued.error ?? "").toBe("succeeded");
      expect(await subjectsOnCopy("fix-a--dev")).toHaveLength(3);
      expect(backendGitHub.createdPulls).toHaveLength(1);
    });

    it("after the push: the conflict is done with, so nothing can push the copy twice", async () => {
      const sent = await send("backend:fix-a");
      await resolve(worktreeOf(sent.actionId), "shared.txt", "resolved\n");
      const made = await plan(CONTINUE, { action: sent.actionId });
      let crash: () => void = () => undefined;
      let reached: () => void = () => undefined;
      const atPost = new Promise<void>((resolve) => {
        reached = resolve;
      });
      beforePost = () => {
        reached();
        return new Promise<void>((_resolve, reject) => {
          crash = () => {
            reject(new Error("The app stopped."));
          };
        });
      };

      continueSettled = signal();
      const started = await service.confirmPlan(made.planId, { by: "user" });
      await atPost;
      const pushed = await remoteTip("backend", "fix-a--dev");
      service.close();
      beforePost = undefined;
      crash();
      await continueSettled.fired;

      await openService(true);

      expect(pushed).not.toBeNull();
      expect(await service.getAction(started.actionId)).toMatchObject({ state: "failed" });
      expect(await service.getAction(sent.actionId)).toMatchObject({ state: "continued" });
      await expect(plan(CONTINUE, { action: sent.actionId })).rejects.toThrow(
        /no open conflict to continue/u,
      );
      await expect(send("backend:fix-a")).rejects.toThrow(/already exists on the remote/u);
      expect(await remoteTip("backend", "fix-a--dev")).toBe(pushed);
      expect(backendGitHub.createdPulls).toEqual([]);
    });
  });

  describe("while the owning send still runs", () => {
    it("refuses a continue and an abort until every part has stopped", async () => {
      const featureId = await featureOf("backend:fix-a");
      await service.link("portal:fix-a", featureId, "main");
      let reached: () => void = () => undefined;
      const atPortalPost = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const portalHeld = holdUntilReleased();
      beforePost = async (url) => {
        if (url.includes("/repos/acme/portal/")) {
          reached();
          await portalHeld.released;
        }
      };

      // Backend conflicts first; portal's PR then waits, so the send is still running.
      const started = await service.confirmPlan(
        (await plan(SEND, { feature: featureId, environment: "dev" })).planId,
        { by: "user" },
      );
      await atPortalPost;
      await resolve(worktreeOf(started.actionId), "shared.txt", "resolved\n");

      await expect(plan(CONTINUE, { action: started.actionId })).rejects.toThrow(
        /is still running; its conflicts can be continued once it stops/u,
      );
      await expect(service.abortConflict(started.actionId, "backend", USER)).rejects.toThrow(
        /is still running; its conflicts can be aborted once it stops/u,
      );

      portalHeld.release();
      await service.waitForRunningActions();
      expect(await service.getAction(started.actionId)).toMatchObject({ state: "conflict" });
      expect((await continueConflict(started.actionId)).state).toBe("succeeded");
    });
  });

  describe("abort", () => {
    // Skipped on Windows: symbolic links.
    it.skipIf(process.platform === "win32")(
      "tells a worktree that can't be removed without its path",
      async () => {
        const sent = await send("backend:fix-a");
        const worktree = worktreeOf(sent.actionId);
        // Not a directory any more: removal refuses to follow a symbolic link.
        await rm(worktree, { recursive: true, force: true });
        await mkdir(join(workspace, "elsewhere"));
        await symlink(join(workspace, "elsewhere"), worktree);

        const error = await service.abortConflict(sent.actionId, "backend", USER).then(
          () => undefined,
          (failure: unknown) => failure,
        );

        expect(error).toBeInstanceOf(ConflictError);
        expect(String(error)).toMatch(/the conflict's worktree can't be removed/iu);
        expect(String(error)).not.toContain(workspace);
        expect(await service.getAction(sent.actionId)).toMatchObject({ state: "conflict" });
      },
    );

    it("the user's abort pushes nothing, removes the worktree and ends the action aborted", async () => {
      const sent = await send("backend:fix-a");

      const aborted = await service.abortConflict(sent.actionId, "backend", USER);

      expect(aborted.state, aborted.error ?? "").toBe("aborted");
      expect(aborted.finishedAt).not.toBeNull();
      expect(aborted.outcome?.summary).toMatch(
        /: 1 of 1 repo stopped on a conflict; aborted, nothing of it was pushed\.$/u,
      );
      expect(aborted.outcome?.summary).not.toMatch(/kept to continue/u);
      expect(await worktreeEntries()).toEqual([]);
      expect(await mirrorWorktrees(backend)).toHaveLength(1);
      expect(await remoteTip("backend", "fix-a--dev")).toBeNull();
      expect(backendGitHub.createdPulls).toEqual([]);
      await expect(plan(CONTINUE, { action: sent.actionId })).rejects.toThrow(
        /no open conflict to continue/u,
      );
      await expect(service.abortConflict(sent.actionId, "backend", USER)).rejects.toThrow(
        /already aborted/u,
      );
    });

    it("refuses an agent's abort after a hand edit, and allows it while the worktree is unchanged", async () => {
      const edited = await send("backend:fix-a");
      await writeFile(join(worktreeOf(edited.actionId), "shared.txt"), "half done\n");

      await expect(service.abortConflict(edited.actionId, "backend", AGENT)).rejects.toThrow(
        /only the user can abort it now/u,
      );
      expect(await service.getAction(edited.actionId)).toMatchObject({ state: "conflict" });
      expect(await worktreeEntries()).toEqual([actionWorktreeId(edited.actionId, backend.id)]);
      expect((await service.abortConflict(edited.actionId, "backend", USER)).state).toBe("aborted");

      const untouched = await send("backend:fix-b");
      const aborted = await service.abortConflict(untouched.actionId, backend.id, AGENT);

      expect(aborted.state, aborted.error ?? "").toBe("aborted");
      expect(await worktreeEntries()).toEqual([]);
      const log = await service.listActivity();
      expect(log.map(({ outcome }) => outcome?.summary)).toContain(
        "backend: the conflict was aborted by an agent (claude).",
      );
    });
  });

  describe("continue approval", () => {
    it("waits for the user on an agent's continue when its send needs the user, even under self", async () => {
      await service.updateSettings({ agentWriteApproval: "self" });
      await service.updateApprovalOverrides({ byKind: { "send-to-environment": "user" } });
      const sent = await send("backend:fix-a");
      await resolve(worktreeOf(sent.actionId), "shared.txt", "resolved\n");

      const made = await plan(CONTINUE, { action: sent.actionId }, AGENT);
      const waiting = await service.confirmPlan(made.planId, { by: "agent", agentName: "claude" });
      await service.waitForRunningActions();

      expect(waiting.state, waiting.error ?? "").toBe("awaiting-approval");
      expect(await remoteTip("backend", "fix-a--dev")).toBeNull();

      // With no override on send, self approval runs the agent's continue.
      await service.updateApprovalOverrides({ byKind: { "send-to-environment": null } });
      await service.rejectAction(waiting.actionId);
      const again = await plan(CONTINUE, { action: sent.actionId }, AGENT);
      const ran = await service.confirmPlan(again.planId, { by: "agent", agentName: "claude" });
      expect(ran.state, ran.error ?? "").toBe("running");
      await service.waitForRunningActions();
      expect(await service.getAction(ran.actionId)).toMatchObject({ state: "succeeded" });
    });

    it("waits for the user on an agent's continue, and expires when the worktree changes", async () => {
      const agent = { type: "agent", name: "claude" } as const;
      const sent = await send("backend:fix-a");
      const worktree = worktreeOf(sent.actionId);
      await resolve(worktree, "shared.txt", "resolved\n");

      const made = await plan(CONTINUE, { action: sent.actionId }, agent);
      const waiting = await service.confirmPlan(made.planId, { by: "agent", agentName: "claude" });
      await service.waitForRunningActions();

      expect(waiting.state, waiting.error ?? "").toBe("awaiting-approval");
      expect(await remoteTip("backend", "fix-a--dev")).toBeNull();

      // Changed after planning: the approval finds the plan stale and runs nothing.
      await writeFile(join(worktree, "notes.txt"), "later edit\n");
      const expired = await service.approveAction(waiting.actionId);
      expect(expired.state, expired.error ?? "").toBe("expired");
      expect(expired.error).toMatch(/worktree changed since the plan was made/u);

      const again = await plan(CONTINUE, { action: sent.actionId }, agent);
      const queued = await service.confirmPlan(again.planId, { by: "agent" });
      expect(queued.state, queued.error ?? "").toBe("awaiting-approval");
      await service.approveAction(queued.actionId);
      await service.waitForRunningActions();

      expect(await service.getAction(queued.actionId)).toMatchObject({ state: "succeeded" });
      expect(await remoteTip("backend", "fix-a--dev")).not.toBeNull();
    });
  });

  describe("sync copy", () => {
    const sendFixC = async () => {
      const featureId = await featureOf("backend:fix-c");
      const sent = await send("backend:fix-c");
      expect(sent.state, sent.error ?? "").toBe("succeeded");
      const copyTip = await remoteTip("backend", "fix-c--dev");
      if (copyTip === null) {
        throw new Error("The copy was not pushed.");
      }
      return { featureId, copyTip };
    };

    it("fast-forwards the copy with what its source got since, and the drift clears", async () => {
      const { featureId, copyTip } = await sendFixC();
      await movedFixC(tips.c2);
      expect((await driftOf(featureId, "fix-c--dev"))?.behind.map(({ sha }) => sha)).toEqual([
        tips.c2,
      ]);

      const made = await plan(SYNC, { feature: featureId, environment: "dev" });

      expect(made.steps.map(({ kind }) => kind)).toEqual(["cherry-pick", "push", "note"]);
      expect(made.steps[1]).toMatchObject({ fastForward: true, leaseSha: copyTip });
      expect(made.steps[2]?.detail).toMatch(/PR #\d+ fix-c--dev → dev stays open/u);
      expect(made.guard).toEqual([
        expect.objectContaining({ branch: "fix-c--dev", verdict: "allowed", fastForward: true }),
      ]);

      const synced = await run(made);

      expect(synced.state, synced.error ?? "").toBe("succeeded");
      const newTip = await remoteTip("backend", "fix-c--dev");
      expect(await remoteGit("backend", ["rev-parse", `${newTip ?? ""}^`])).toBe(copyTip);
      expect(await remoteGit("backend", ["log", "-1", "--format=%B", newTip ?? ""])).toContain(
        `(cherry picked from commit ${tips.c2})`,
      );
      expect(backendGitHub.createdPulls).toHaveLength(1);
      expect(synced.prePushShas).toEqual([
        { repositoryId: backend.id, branch: "fix-c--dev", sha: copyTip },
      ]);

      expect((await service.syncRepository(backend.id)).outcome).toBe("synced");
      expect((await driftOf(featureId, "fix-c--dev"))?.behind).toEqual([]);
      await expect(plan(SYNC, { feature: featureId, environment: "dev" })).rejects.toThrow(
        /nothing to sync/u,
      );
    });

    it("tracks the synced copy at once: with no sync, the cell reads as before the drift", async () => {
      const { featureId } = await sendFixC();
      const beforeDrift = await devCellOf(featureId);
      await movedFixC(tips.c2);
      expect((await devCellOf(featureId)).copyDrift).toBe(true);

      const synced = await run(await plan(SYNC, { feature: featureId, environment: "dev" }));

      expect(synced.state, synced.error ?? "").toBe("succeeded");
      expect(synced.outcome?.details).not.toContainEqual(expect.stringMatching(/next sync/u));
      expect(await devCellOf(featureId)).toEqual(beforeDrift);
      expect(await driftOf(featureId, "fix-c--dev")).toMatchObject({ behind: [] });
      expect((await driftOf(featureId, "fix-c--dev"))?.unknown).toBeUndefined();
    });

    it("keeps a sync conflict and continues it with a fast-forward onto the open PR", async () => {
      const { featureId, copyTip } = await sendFixC();
      await movedFixC(tips.c2Clash);

      const synced = await run(await plan(SYNC, { feature: featureId, environment: "dev" }));

      expect(synced.state, synced.error ?? "").toBe("conflict");
      expect(synced.outcome?.details).toEqual([
        expect.stringContaining(`cherry-picking ${tips.c2Clash.slice(0, 12)} onto fix-c--dev`),
      ]);
      expect(await remoteTip("backend", "fix-c--dev")).toBe(copyTip);
      await resolve(worktreeOf(synced.actionId), "shared.txt", "resolved\n");
      // The copy's PR exists, so dev moving on doesn't matter to the continue.
      const later = await remoteCommitOn("backend", tips.d2, "Later dev work");
      await remoteGit("backend", ["update-ref", "refs/heads/dev", later]);
      expect((await service.syncRepository(backend.id)).outcome).toBe("synced");

      const continuing = await plan(CONTINUE, { action: synced.actionId });

      expect(continuing.steps.find(({ kind }) => kind === "push")).toMatchObject({
        fastForward: true,
        leaseSha: copyTip,
      });
      expect(continuing.steps.some(({ kind }) => kind === "open-pr")).toBe(false);
      expect(continuing.steps.some(({ note }) => note === "warning")).toBe(false);
      expect(continuing.preconditions.map(({ branch }) => branch)).toEqual(["fix-c--dev"]);

      const continued = await run(continuing);

      expect(continued.state, continued.error ?? "").toBe("succeeded");
      const newTip = await remoteTip("backend", "fix-c--dev");
      expect(await remoteGit("backend", ["rev-parse", `${newTip ?? ""}^`])).toBe(copyTip);
      expect(backendGitHub.createdPulls).toHaveLength(1);
      expect(await service.getAction(synced.actionId)).toMatchObject({ state: "continued" });
      expect(await worktreeEntries()).toEqual([]);
      // Tracked by the continue itself, with no sync since.
      expect((await driftOf(featureId, "fix-c--dev"))?.unknown).toBeUndefined();
      expect((await devCellOf(featureId)).status).not.toBe("unknown");
    });

    it("opens a new PR, with a note, when the copy’s PR is merged already", async () => {
      const { featureId, copyTip } = await sendFixC();
      const [opened] = backendGitHub.createdPulls;
      if (opened === undefined) {
        throw new Error("No PR was opened.");
      }
      // Merged by fast-forwarding dev onto the copy, after the fake opened it, so a sync sees it.
      const mergedAt = new Date(Date.parse(opened.updatedAt) + 60_000).toISOString();
      await remoteGit("backend", ["update-ref", "refs/heads/dev", copyTip]);
      backendGitHub.setPull({
        ...(opened as FakeNewPull),
        state: "closed",
        mergedAt,
        closedAt: mergedAt,
        updatedAt: mergedAt,
        mergeCommitSha: copyTip,
      });
      await movedFixC(tips.c2);

      const made = await plan(SYNC, { feature: featureId, environment: "dev" });

      expect(made.steps.find(({ note }) => note === "warning")?.detail).toMatch(
        /PR #\d+ fix-c--dev → dev is merged already, so a new PR is opened/u,
      );
      expect(made.steps.at(-1)?.kind).toBe("open-pr");

      const synced = await run(made);

      expect(synced.state, synced.error ?? "").toBe("succeeded");
      expect(backendGitHub.createdPulls).toHaveLength(2);
      expect(backendGitHub.createdPulls[1]).toMatchObject({
        headRef: "fix-c--dev",
        baseRef: "dev",
      });
    });

    it("pushes nothing when the copy moved on the remote after planning", async () => {
      const { featureId, copyTip } = await sendFixC();
      await movedFixC(tips.c2);
      const made = await plan(SYNC, { feature: featureId, environment: "dev" });
      // Someone else moves the copy; the mirror doesn't know yet, so only the lease can tell.
      await remoteGit("backend", ["update-ref", "refs/heads/fix-c--dev", tips.d2]);

      const synced = await run(made);

      expect(synced.state, synced.error ?? "").toBe("failed");
      expect(synced.error).toMatch(/fix-c--dev moved on the remote since the plan was made/u);
      expect(await remoteTip("backend", "fix-c--dev")).toBe(tips.d2);
      expect(await remoteTip("backend", "fix-c--dev")).not.toBe(copyTip);
      expect(await worktreeEntries()).toEqual([]);
    });

    it("refuses a sync with no drift", async () => {
      const { featureId } = await sendFixC();

      await expect(plan(SYNC, { feature: featureId, environment: "dev" })).rejects.toThrow(
        /Nothing to sync in dev: backend: nothing to sync/u,
      );
    });

    it('says "Not synced" for a repo it leaves out of a plan', async () => {
      const { featureId } = await sendFixC();
      await service.link("portal:fix-a", featureId, "main");
      await movedFixC(tips.c2);

      const made = await plan(SYNC, {
        feature: featureId,
        environment: "dev",
        repositories: ["backend", "portal"],
      });

      expect(made.steps[0]).toMatchObject({
        kind: "note",
        note: "not-sent",
        detail: "Not synced: portal: has no dev copy to sync.",
      });
    });

    it("tells a copy branch deleted after its PR merged to send again instead", async () => {
      const { featureId, copyTip } = await sendFixC();
      const [opened] = backendGitHub.createdPulls;
      if (opened === undefined) {
        throw new Error("No PR was opened.");
      }
      const mergedAt = new Date(Date.parse(opened.updatedAt) + 60_000).toISOString();
      await remoteGit("backend", ["update-ref", "refs/heads/dev", copyTip]);
      await remoteGit("backend", ["branch", "-D", "fix-c--dev"]);
      backendGitHub.setPull({
        ...(opened as FakeNewPull),
        state: "closed",
        mergedAt,
        closedAt: mergedAt,
        updatedAt: mergedAt,
        mergeCommitSha: copyTip,
      });
      await movedFixC(tips.c2);

      await expect(plan(SYNC, { feature: featureId, environment: "dev" })).rejects.toThrow(
        /backend: the copy branch fix-c--dev is gone; send fix-c again instead\./u,
      );
    });

    it("notes a PR closed without merging before it opens a new one", async () => {
      const { featureId } = await sendFixC();
      const [opened] = backendGitHub.createdPulls;
      if (opened === undefined) {
        throw new Error("No PR was opened.");
      }
      const closedAt = new Date(Date.parse(opened.updatedAt) + 60_000).toISOString();
      backendGitHub.setPull({
        ...(opened as FakeNewPull),
        state: "closed",
        closedAt,
        updatedAt: closedAt,
      });
      await movedFixC(tips.c2);

      const made = await plan(SYNC, { feature: featureId, environment: "dev" });

      expect(made.steps.find(({ note }) => note === "warning")?.detail).toMatch(
        /PR #\d+ fix-c--dev → dev was closed without merging, so a new PR is opened/u,
      );
      expect(made.steps.at(-1)?.kind).toBe("open-pr");
    });
  });
});
