import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo } from "./__fixtures__/index.js";
import type { FixtureRepo } from "./__fixtures__/index.js";
import type { AccountProfile, ActionEvent, ActionKind, Repository } from "@jarvis/core/tracker";

import { workProfile } from "./__fixtures__/test-database.js";

import { ActionFailedWithOutcome } from "./actions/action-failure.js";
import { type ActionExecutor, testNoopExecutor } from "./actions/executors.js";
import { IllegalActionTransitionError } from "@jarvis/core/tracker";
import { actionWorktreeId } from "./actions/worktree-sweep.js";
import { ConflictError } from "@jarvis/core/tracker";
import { GitError, runGit } from "./git/run.js";
import {
  closeActionConflict,
  getActionConflict,
  insertActionConflict,
} from "./settings/action-conflicts.js";
import { transitionAction } from "./settings/actions.js";
import { setRepositoryEnabled } from "./settings/repositories.js";
import { recordRepositorySettings } from "./settings/repository-sync.js";
import { openDatabase } from "./store/database.js";
import { TrackerService } from "./tracker-service.js";

const jane = { name: "Jane Doe", email: "jane@company.example" };
const sam = { name: "Sam Roe", email: "sam@company.example" };

// Test-only kinds, injected through `testing.actionExecutors`, never registered by the app.
const failKind = "test-fail" as ActionKind;
const rewriteKind = "test-rewrite" as ActionKind;
const returningKind = "test-returning" as ActionKind;
const unguardedPushKind = "test-unguarded-push" as ActionKind;
const misplacedNoteKind = "test-misplaced-note" as ActionKind;
const multiRepositoryKind = "test-multi-repository" as ActionKind;
const leakyKind = "test-leaky" as ActionKind;
const hangingKind = "test-hanging" as ActionKind;
const fastForwardKind = "test-fast-forward" as ActionKind;
const sweepingKind = "test-sweeping" as ActionKind;

// What a GitHub sync records, without one.
const recordDefaultBranch = (
  database: DatabaseSync,
  repositoryId: string,
  defaultBranch = "master",
) =>
  recordRepositorySettings(database, repositoryId, {
    fullName: "acme/backend",
    firstSyncWindowDays: 30,
    defaultBranch,
    allowMergeCommit: undefined,
    allowSquashMerge: undefined,
    allowRebaseMerge: undefined,
    deleteBranchOnMerge: undefined,
  });

// Each test opens a real store and runs real git against local bare repos: no network.
/** One case or one hook: each hook clones a remote and syncs a mirror. */
const CASE_TIMEOUT = 30_000;

describe("TrackerService actions", { timeout: CASE_TIMEOUT }, () => {
  let fixture: FixtureRepo;
  const tips: Record<string, string> = {};
  let workspace: string;
  let dataDirectory: string;
  let remote: string;
  let service: TrackerService;
  let profile: AccountProfile;
  let repository: Repository;
  let second: Repository;
  let clock: Date;
  let executed: string[];

  const countingNoop: ActionExecutor = {
    plan: (context) => testNoopExecutor.plan(context),
    execute: (plan, context) => {
      executed.push(plan.planId);
      return testNoopExecutor.execute(plan, context);
    },
  };

  const failing: ActionExecutor = {
    plan: (context) => testNoopExecutor.plan(context),
    execute: (plan) => {
      executed.push(plan.planId);
      return Promise.reject(new Error("The test action failed on purpose."));
    },
  };

  // Force-pushes the target branch, so the guard has something to judge. Changes nothing either.
  const rewriting: ActionExecutor = {
    plan: ({ repository: target, target: { branch } }) => {
      if (target === undefined || branch === undefined) {
        return Promise.reject(new Error("needs a repository and a branch"));
      }
      const ref = { repositoryId: target.id, branch };
      return Promise.resolve({
        steps: [{ kind: "push", ...ref, detail: `Force-push ${branch}.` }],
        repositoryIds: [target.id],
        expectedConflicts: [],
        dependsOn: [ref],
        rewrites: [ref],
      });
    },
    execute: (plan) => {
      executed.push(plan.planId);
      return Promise.resolve({ summary: "Pretended to push.", details: [] });
    },
  };

  // Moves the target branch forward only, so the guard judges it without a teammate check.
  let fastForwardShape: "listed" | "in-rewrites" | "in-both" = "listed";
  const fastForwarding: ActionExecutor = {
    plan: ({ repository: target, target: { branch } }) => {
      if (target === undefined || branch === undefined) {
        return Promise.reject(new Error("needs a repository and a branch"));
      }
      const ref = { repositoryId: target.id, branch };
      return Promise.resolve({
        steps: [
          { kind: "push", ...ref, fastForward: true, detail: `Fast-forward ${branch}.` } as const,
        ],
        repositoryIds: [target.id],
        expectedConflicts: [],
        dependsOn: [ref],
        rewrites: fastForwardShape === "listed" ? [] : [ref],
        fastForwards: fastForwardShape === "in-rewrites" ? [] : [ref],
      });
    },
    execute: (plan) => {
      executed.push(plan.planId);
      return Promise.resolve({ summary: "Pretended to fast-forward.", details: [] });
    },
  };

  // Sweeps orphan worktrees as a real run does before making its own.
  const sweeping: ActionExecutor = {
    plan: (context) => testNoopExecutor.plan(context),
    execute: async (plan, context) => {
      await context.tools.sweepOrphanWorktrees(context.actionId);
      executed.push(plan.planId);
      return { summary: "Swept.", details: [] };
    },
  };

  // Returns whatever the test puts in `returned`, to try outcomes the store can't hold.
  let returned: unknown;
  const returning: ActionExecutor = {
    plan: (context) => testNoopExecutor.plan(context),
    execute: (plan) => {
      executed.push(plan.planId);
      return Promise.resolve(returned as never);
    },
  };

  // Runs until the test lets it go, so a test can close the store mid-run, as a crash would.
  let releaseHanging: () => void = () => undefined;
  const hanging: ActionExecutor = {
    plan: (context) => testNoopExecutor.plan(context),
    execute: () =>
      new Promise((resolve) => {
        releaseHanging = () => {
          resolve({ summary: "Too late.", details: [] });
        };
      }),
  };

  // Throws whatever the test puts in `thrown`, to see what reaches the log and agents.
  let thrown = new Error("unset");
  const leaky: ActionExecutor = {
    plan: (context) => testNoopExecutor.plan(context),
    execute: () => Promise.reject(thrown),
  };

  // A planner bug: it pushes a branch without listing it in rewrites.
  const unguardedPush: ActionExecutor = {
    plan: ({ repository: target }) =>
      Promise.resolve({
        steps: [
          { kind: "push", repositoryId: target?.id ?? "", branch: "dev", detail: "Push dev." },
        ],
        repositoryIds: [target?.id ?? ""],
        expectedConflicts: [],
        dependsOn: [],
        rewrites: [],
      }),
    execute: () => Promise.resolve({ summary: "Must never run.", details: [] }),
  };

  // A planner bug: a note's role on a step that isn't a note.
  const misplacedNote: ActionExecutor = {
    plan: ({ repository: target }) =>
      Promise.resolve({
        steps: [
          {
            kind: "open-pr",
            repositoryId: target?.id ?? "",
            branch: "dev",
            detail: "Open a PR.",
            note: "warning",
          },
        ],
        repositoryIds: [target?.id ?? ""],
        expectedConflicts: [],
        dependsOn: [],
        rewrites: [],
      }),
    execute: () => Promise.resolve({ summary: "Must never run.", details: [] }),
  };

  // Notes on two repos, listing only the first in `repositoryIds`.
  const multiRepository: ActionExecutor = {
    plan: ({ repository: target }) =>
      Promise.resolve({
        steps: [
          { kind: "note", repositoryId: target?.id ?? "", detail: "Read the first repo." },
          { kind: "note", repositoryId: second.id, detail: "Read the second repo." },
        ],
        repositoryIds: [target?.id ?? ""],
        expectedConflicts: [],
        dependsOn: [],
        rewrites: [],
      }),
    execute: (plan) => {
      executed.push(plan.planId);
      return Promise.resolve({ summary: "Read both.", details: [] });
    },
  };

  const advance = (minutes: number) => {
    clock = new Date(clock.getTime() + minutes * 60_000);
  };

  const remoteGit = (args: readonly string[]) => runGit([`--git-dir=${remote}`, ...args]);

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    tips.master = await fixture.commit("initial", { "README.md": "hello\n" });
    await fixture.branch("dev");
    tips.dev = await fixture.commit("dev work", { "dev.txt": "dev\n" });
    await fixture.checkout("master");
    await fixture.branch("feature/login");
    tips.login = await fixture.commit("login", { "login.txt": "login\n" }, jane);
    await fixture.branch("feature/login-sam");
    tips.loginSam = await fixture.commit("sam on login", { "sam.txt": "sam\n" }, sam);
    await fixture.checkout("master");
    await fixture.branch("feature/shared");
    tips.shared = await fixture.commit("shared", { "shared.txt": "shared\n" }, sam);
    await fixture.checkout("master");
  }, CASE_TIMEOUT);

  afterAll(async () => {
    await fixture.dispose();
  }, CASE_TIMEOUT);

  beforeEach(async () => {
    executed = [];
    fastForwardShape = "listed";
    clock = new Date("2026-11-10T09:00:00.000Z");
    workspace = await mkdtemp(join(tmpdir(), "tracker-service-actions-"));
    dataDirectory = join(workspace, "data");
    remote = join(workspace, "remote.git");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      testing: {
        mirrorRemoteUrl: () => remote,
        now: () => clock,
        actionExecutors: new Map([
          ["test-noop", countingNoop],
          [failKind, failing],
          [rewriteKind, rewriting],
          [returningKind, returning],
          [unguardedPushKind, unguardedPush],
          [misplacedNoteKind, misplacedNote],
          [multiRepositoryKind, multiRepository],
          [leakyKind, leaky],
          [hangingKind, hanging],
          [fastForwardKind, fastForwarding],
          [sweepingKind, sweeping],
        ]),
      },
    });
    profile = await service.addAccountProfile(workProfile);
    repository = await service.addRepository({
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: profile.id,
    });
    second = await service.addRepository({
      owner: "acme",
      name: "frontend",
      label: "frontend",
      accountProfileId: profile.id,
    });
    // Enabling goes through an access check, and the default branch through a GitHub sync, so the
    // test sets both through a second connection.
    const database = openDatabase(dataDirectory);
    try {
      setRepositoryEnabled(database, repository.id, true);
      recordDefaultBranch(database, repository.id);
    } finally {
      database.close();
    }
    expect((await service.syncRepositoryMirror(repository.id)).outcome).toBe("synced");
  }, CASE_TIMEOUT);

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      await service?.waitForRunningActions();
      service?.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, CASE_TIMEOUT);

  const planLogin = (kind: ActionKind = "test-noop", branch = "feature/login") =>
    service.planAction(kind, { repository: "backend", branch }, { type: "agent", name: "claude" });

  it("plans without running anything, recording the branch SHA and the account", async () => {
    const plan = await planLogin();

    expect(plan).toMatchObject({
      kind: "test-noop",
      state: "planned",
      target: { repositoryId: repository.id, branch: "feature/login" },
      preconditions: [{ repositoryId: repository.id, branch: "feature/login", sha: tips.login }],
      accounts: [
        {
          repositoryId: repository.id,
          githubLogin: "jane-work",
          commitName: "Jane Doe",
          commitEmail: "jane@company.example",
        },
      ],
      refused: false,
      needsGuardOverride: false,
      requestedBy: { type: "agent", name: "claude" },
      createdAt: "2026-11-10T09:00:00.000Z",
      expiresAt: "2026-11-10T09:30:00.000Z",
    });
    expect(await service.getPlan(plan.planId)).toEqual(plan);
    expect(await service.listActions()).toEqual([]);
    expect(executed).toEqual([]);
  });

  it("takes a target's repos by id as well as by label, so the app never depends on a label", async () => {
    const byId = await service.planAction("test-noop", {
      repository: repository.id,
      branch: "feature/login",
      repositories: [repository.id, "backend"],
    });

    expect(byId.target).toMatchObject({
      repositoryId: repository.id,
      repositoryIds: [repository.id],
    });
    await expect(
      service.planAction("test-noop", { repository: "no-such-repo", branch: "feature/login" }),
    ).rejects.toThrow(/No repository labelled or named/u);
  });

  it("refuses an unknown action kind", async () => {
    await expect(service.planAction("push-everything")).rejects.toThrow(
      /There is no action kind "push-everything"/u,
    );
  });

  it("expires the plan when a branch it was made from moved, and runs nothing", async () => {
    const plan = await planLogin();
    await remoteGit(["update-ref", "refs/heads/feature/login", tips.master ?? ""]);
    await service.syncRepositoryMirror(repository.id);

    const action = await service.confirmPlan(plan.planId, { by: "user" });
    await service.waitForRunningActions();

    expect(action.state, action.error ?? "").toBe("expired");
    expect(action.error).toContain("A branch it was made from moved: feature/login");
    expect((await service.getPlan(plan.planId)).state).toBe("expired");
    expect(executed).toEqual([]);
    await expect(service.confirmPlan(plan.planId, { by: "user" })).rejects.toThrow(
      /has expired; make a new plan/u,
    );
  });

  it("expires a plan after 30 minutes", async () => {
    const plan = await planLogin();
    advance(30);

    const action = await service.confirmPlan(plan.planId, { by: "user" });

    expect(action.state, action.error ?? "").toBe("expired");
    expect(action.error).toContain("It expired at 2026-11-10T09:30:00.000Z");
    expect(executed).toEqual([]);
  });

  it("expires an approval request after 24 hours", async () => {
    const plan = await planLogin();
    const waiting = await service.confirmPlan(plan.planId, { by: "agent", agentName: "claude" });
    expect(waiting.approvalExpiresAt).toBe("2026-11-11T09:00:00.000Z");
    advance(24 * 60);

    expect(await service.getAction(waiting.actionId)).toMatchObject({
      state: "expired",
      decidedAt: "2026-11-11T09:00:00.000Z",
      error: "No one answered the approval request by 2026-11-11T09:00:00.000Z.",
    });
    await expect(service.approveAction(waiting.actionId)).rejects.toThrow(
      IllegalActionTransitionError,
    );
    expect(executed).toEqual([]);
  });

  it("runs the user own confirmation at once and logs who asked and who approved", async () => {
    const plan = await planLogin();

    const action = await service.confirmPlan(plan.planId, { by: "user" });
    expect(action).toMatchObject({
      state: "running",
      approvedBy: "user",
      requestedBy: { type: "agent", name: "claude" },
      confirmedBy: { type: "user" },
    });
    await service.waitForRunningActions();

    expect(await service.getAction(action.actionId)).toMatchObject({
      state: "succeeded",
      outcome: { summary: "The test action ran; nothing was changed." },
      finishedAt: "2026-11-10T09:00:00.000Z",
    });
    expect(executed).toEqual([plan.planId]);
    await expect(service.confirmPlan(plan.planId, { by: "user" })).rejects.toThrow(
      /already confirmed as action/u,
    );
  });

  it("makes an agent wait for the user under user mode, then runs on approval", async () => {
    const events: ActionEvent[] = [];
    service.onActionEvent((event) => {
      events.push(event);
    });
    const plan = await planLogin();

    const waiting = await service.confirmPlan(plan.planId, { by: "agent", agentName: "claude" });
    expect(waiting).toMatchObject({
      state: "awaiting-approval",
      approvedBy: null,
      requestedBy: { type: "agent", name: "claude" },
    });
    expect(executed).toEqual([]);
    expect(await service.listActions("awaiting-approval")).toEqual([waiting]);

    advance(5);
    const approved = await service.approveAction(waiting.actionId);
    expect(approved).toMatchObject({ state: "running", approvedBy: "user" });
    await service.waitForRunningActions();

    expect((await service.getAction(waiting.actionId)).state).toBe("succeeded");
    expect(executed).toEqual([plan.planId]);
    expect(events.filter(({ type }) => type === "approval-requested")).toEqual([
      { type: "approval-requested", action: waiting },
    ]);
    expect(
      (await service.listActivity()).map(({ fromState, toState, approvedBy, requestedBy }) => ({
        fromState,
        toState,
        approvedBy,
        requestedBy,
      })),
    ).toEqual([
      {
        fromState: null,
        toState: "awaiting-approval",
        approvedBy: null,
        requestedBy: waiting.requestedBy,
      },
      {
        fromState: "awaiting-approval",
        toState: "approved",
        approvedBy: "user",
        requestedBy: waiting.requestedBy,
      },
      {
        fromState: "approved",
        toState: "running",
        approvedBy: "user",
        requestedBy: waiting.requestedBy,
      },
      {
        fromState: "running",
        toState: "succeeded",
        approvedBy: "user",
        requestedBy: waiting.requestedBy,
      },
    ]);
    expect((await service.listActivity()).every(({ steps }) => steps.length === 2)).toBe(true);
    expect(await service.listActivity("2026-11-10T09:05:00Z")).toHaveLength(3);
  });

  it("rejects an action, and nothing runs", async () => {
    const plan = await planLogin();
    const waiting = await service.confirmPlan(plan.planId, { by: "agent" });

    const rejected = await service.rejectAction(waiting.actionId);

    expect(rejected).toMatchObject({ state: "rejected", decidedAt: "2026-11-10T09:00:00.000Z" });
    await expect(service.approveAction(waiting.actionId)).rejects.toThrow(ConflictError);
    expect(executed).toEqual([]);
  });

  it("lets a reject win over an approve still checking the branches", async () => {
    const plan = await planLogin();
    const waiting = await service.confirmPlan(plan.planId, { by: "agent" });

    const approving = service.approveAction(waiting.actionId);
    const rejected = await service.rejectAction(waiting.actionId);

    await expect(approving).rejects.toThrow("An action that is rejected can't become approved.");
    expect(rejected.state, rejected.error ?? "").toBe("rejected");
    expect((await service.getAction(waiting.actionId)).state).toBe("rejected");
    expect(executed).toEqual([]);
  });

  it("runs an agent confirmation under self mode, globally or by an override", async () => {
    await service.updateSettings({ agentWriteApproval: "self" });
    const first = await service.confirmPlan((await planLogin()).planId, { by: "agent" });
    expect(first).toMatchObject({ state: "running", approvedBy: "self" });

    await service.updateSettings({ agentWriteApproval: "user" });
    await service.updateApprovalOverrides({ byKind: { "test-noop": "self" } });
    const second = await service.confirmPlan((await planLogin()).planId, { by: "agent" });
    expect(second).toMatchObject({ state: "running", approvedBy: "self" });

    await service.updateApprovalOverrides({
      byKind: { "test-noop": null },
      byRepository: { [repository.id]: "self" },
    });
    expect(await service.getApprovalOverrides()).toEqual({
      byRepository: { [repository.id]: "self" },
      byKind: {},
    });
    const third = await service.confirmPlan((await planLogin()).planId, { by: "agent" });
    expect(third.state, third.error ?? "").toBe("running");
    await service.waitForRunningActions();

    expect(executed).toHaveLength(3);
  });

  it("records a failed run with its error in the activity log", async () => {
    const plan = await planLogin(failKind);

    await service.confirmPlan(plan.planId, { by: "user" });
    await service.waitForRunningActions();

    const [action] = await service.listActions();
    expect(action).toMatchObject({
      state: "failed",
      error: "The test action failed on purpose.",
      outcome: null,
    });
    expect((await service.listActivity()).at(-1)).toMatchObject({
      kind: failKind,
      fromState: "running",
      toState: "failed",
      error: "The test action failed on purpose.",
    });
  });

  it("keeps local paths and git output out of what a failed run records", async () => {
    const runLeaky = async () => {
      const plan = await planLogin(leakyKind);
      const started = await service.confirmPlan(plan.planId, { by: "user" });
      await service.waitForRunningActions();
      return service.getAction(started.actionId);
    };

    thrown = new Error(`Couldn't remove ${join(dataDirectory, "worktrees", "abc")}: busy`);
    expect((await runLeaky()).error).toBe("Couldn't remove <local path>");

    thrown = new GitError(
      [`--git-dir=${join(dataDirectory, "mirrors", "r.git")}`, "push"],
      128,
      `fatal: '${remote}' does not appear to be a git repository`,
    );
    expect((await runLeaky()).error).toBe("A git command failed.");

    thrown = new ActionFailedWithOutcome(`Failed in ${workspace}`, {
      summary: "Failed in 1 of 2 repos.",
      details: [`backend: kept ${join(dataDirectory, "worktrees", "x")}`, '"Fix: fatal: crash"'],
    });
    const partial = await runLeaky();
    expect(partial).toMatchObject({
      state: "failed",
      error: "Failed in <local path>",
      outcome: {
        summary: "Failed in 1 of 2 repos.",
        details: ["backend: kept <local path>", '"Fix: fatal: crash"'],
      },
    });
    const logged = JSON.stringify(await service.listActivity());
    expect(logged).not.toContain(workspace);
  });

  it("fails an action a crash left running when the store opens with recovery, never without it", async () => {
    const plan = await planLogin(hangingKind);
    const started = await service.confirmPlan(plan.planId, { by: "user" });
    expect(started.state, started.error ?? "").toBe("running");
    // The process goes away mid-run: the store keeps the action `running`.
    service.close();
    releaseHanging();
    const options = {
      platform: process.platform,
      dataDirectory,
      testing: {
        mirrorRemoteUrl: () => remote,
        now: () => clock,
        actionExecutors: new Map([[hangingKind, hanging]]),
      },
    };

    // PT's CLI opened the store without recovery (D11 drops the CLI; the option stays).
    const withoutRecovery = await TrackerService.open(options);
    expect((await withoutRecovery.getAction(started.actionId)).state).toBe("running");
    withoutRecovery.close();
    advance(5);
    service = await TrackerService.open({ ...options, recoverInterruptedActions: true });

    expect(await service.getAction(started.actionId)).toMatchObject({
      state: "failed",
      finishedAt: clock.toISOString(),
      error:
        "The app stopped while this ran; check GitHub for what was pushed or opened before trying again.",
    });
    expect((await service.listActivity()).at(-1)).toMatchObject({
      actionId: started.actionId,
      fromState: "running",
      toState: "failed",
    });
  });

  it("keeps local paths and git output out of a stored outcome", async () => {
    returned = {
      summary: `Done in ${join(dataDirectory, "worktrees", "abc")}`,
      details: ["backend: conflicts in docs/hint: x.md", "pushed copy"],
    };
    const plan = await planLogin(returningKind);

    await service.confirmPlan(plan.planId, { by: "user" });
    await service.waitForRunningActions();

    const [action] = await service.listActions();
    expect(action?.outcome).toEqual({
      summary: "Done in <local path>",
      details: ["backend: conflicts in docs/hint: x.md", "pushed copy"],
    });
  });

  it("refuses a plan that force-pushes an environment branch, with no way to confirm it", async () => {
    const plan = await planLogin(rewriteKind, "dev");

    expect(plan.refused).toBe(true);
    expect(plan.guard).toMatchObject([
      { branch: "dev", verdict: "refused", refusals: ["environment-branch"], leaseSha: tips.dev },
    ]);
    await expect(service.confirmPlan(plan.planId, { by: "agent" })).rejects.toThrow(
      /dev \(it is an environment branch\); the force-push guard refuses that/u,
    );
    await expect(service.confirmPlan(plan.planId, { by: "user" })).rejects.toThrow(
      /the force-push guard refuses that/u,
    );

    // Only the first attempt is logged, as an action that never ran.
    const [refused] = await service.listActions();
    expect(refused).toMatchObject({
      state: "expired",
      approvedBy: null,
      requestedBy: { type: "agent", name: "claude" },
      confirmedBy: { type: "agent" },
      error: expect.stringContaining("the force-push guard refuses that") as unknown,
    });
    expect(await service.listActions()).toHaveLength(1);
    expect(await service.listActivity()).toMatchObject([
      { actionId: refused?.actionId, fromState: null, toState: "expired" },
    ]);
    expect(executed).toEqual([]);
  });

  it("lets the user own branch through the guard, with the lease on the push step", async () => {
    const plan = await planLogin(rewriteKind, "feature/login");

    expect(plan).toMatchObject({ refused: false, needsGuardOverride: false });
    expect(plan.steps).toEqual([
      expect.objectContaining({ kind: "push", branch: "feature/login", leaseSha: tips.login }),
    ]);
    const action = await service.confirmPlan(plan.planId, { by: "user" });
    expect(action.prePushShas).toEqual([
      { repositoryId: repository.id, branch: "feature/login", sha: tips.login },
    ]);
  });

  it("runs a teammate branch only on the user override, never on an approval", async () => {
    await service.updateSettings({ agentWriteApproval: "self" });
    const plan = await planLogin(rewriteKind, "feature/shared");
    expect(plan.needsGuardOverride).toBe(true);
    expect(plan.guard[0]).toMatchObject({
      verdict: "teammate-branch",
      teammateAuthors: ["sam@company.example"],
      teammateCommits: [{ sha: tips.shared, authorName: "Sam Roe" }],
    });

    // Self mode doesn't let the agent through.
    const waiting = await service.confirmPlan(plan.planId, { by: "agent" });
    expect(waiting).toMatchObject({ state: "awaiting-approval", needsGuardOverride: true });
    await expect(service.approveAction(waiting.actionId)).rejects.toThrow(
      /only the force-push guard override can run it/u,
    );

    const overridden = await service.overrideGuard(waiting.actionId);
    await service.waitForRunningActions();

    expect(overridden).toMatchObject({
      state: "running",
      approvedBy: "user",
      guardOverriddenAt: "2026-11-10T09:00:00.000Z",
    });
    expect((await service.getAction(waiting.actionId)).state).toBe("succeeded");
    expect(executed).toEqual([plan.planId]);
  });

  it("makes even the user own confirmation of a teammate branch wait for the override", async () => {
    const plan = await planLogin(rewriteKind, "feature/shared");

    const action = await service.confirmPlan(plan.planId, { by: "user" });

    expect(action.state, action.error ?? "").toBe("awaiting-approval");
    await expect(service.overrideGuard((await planLoginAction()).actionId)).rejects.toThrow(
      /no teammate-branch warning to override/u,
    );
    expect(executed).toEqual([]);
  });

  const planLoginAction = async () =>
    service.confirmPlan((await planLogin()).planId, { by: "agent" });

  const withDatabase = (work: (database: DatabaseSync) => void) => {
    const database = openDatabase(dataDirectory);
    try {
      work(database);
    } finally {
      database.close();
    }
  };

  it.each([
    ["a string", "done"],
    ["a BigInt the store could not write", { summary: "done", details: [], count: 1n }],
  ])("fails an action whose executor returns %s", async (_name, value) => {
    returned = value;
    const events: ActionEvent[] = [];
    service.onActionEvent((event) => {
      events.push(event);
    });
    const plan = await planLogin(returningKind);

    const action = await service.confirmPlan(plan.planId, { by: "user" });
    await service.waitForRunningActions();

    const finished = await service.getAction(action.actionId);
    expect(finished).toMatchObject({ state: "failed", outcome: null });
    expect(finished.error).toMatch(/^The action returned an outcome that can't be stored: /u);
    expect((await service.listActivity()).at(-1)).toMatchObject({ toState: "failed" });
    expect(events.at(-1)).toEqual({ type: "action-changed", action: finished });
  });

  it("stores the action failed when its outcome cannot be recorded", async () => {
    const events: ActionEvent[] = [];
    service.onActionEvent((event) => {
      events.push(event);
    });
    withDatabase((database) => {
      database.exec(`CREATE TRIGGER test_full_disk BEFORE UPDATE OF state ON actions
        WHEN NEW.state = 'succeeded' BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`);
    });
    const plan = await planLogin();

    const action = await service.confirmPlan(plan.planId, { by: "user" });
    await service.waitForRunningActions();

    const finished = await service.getAction(action.actionId);
    expect(finished).toMatchObject({
      state: "failed",
      error: "Couldn't record the outcome: the disk is full",
    });
    expect((await service.listActivity()).at(-1)).toMatchObject({
      fromState: "running",
      toState: "failed",
      error: "Couldn't record the outcome: the disk is full",
    });
    expect(events.at(-1)).toEqual({ type: "action-changed", action: finished });
  });

  it("refuses a planner that pushes a branch it did not give the guard", async () => {
    await expect(planLogin(unguardedPushKind)).rejects.toThrow(
      /push step on dev without listing it in rewrites/u,
    );
    expect(await service.listActions()).toEqual([]);
  });

  it("refuses a planner that gives a note role to a step that is not a note", async () => {
    await expect(planLogin(misplacedNoteKind)).rejects.toThrow(/open-pr step a note role/u);
    expect(await service.listActions()).toEqual([]);
  });

  it("lists every repo a plan touches, and waits when one of them is in user mode", async () => {
    await service.updateSettings({ agentWriteApproval: "self" });
    await service.updateApprovalOverrides({ byRepository: { [second.id]: "user" } });

    const plan = await planLogin(multiRepositoryKind);
    expect(plan.accounts.map(({ repositoryId }) => repositoryId)).toEqual([
      repository.id,
      second.id,
    ]);
    const waiting = await service.confirmPlan(plan.planId, { by: "agent" });

    expect(waiting.state, waiting.error ?? "").toBe("awaiting-approval");
    await service.updateApprovalOverrides({ byRepository: { [second.id]: null } });
    const running = await service.confirmPlan((await planLogin(multiRepositoryKind)).planId, {
      by: "agent",
    });
    expect(running).toMatchObject({ state: "running", approvedBy: "self" });
  });

  it("refuses any rewrite while the default branch is unknown before a GitHub sync", async () => {
    withDatabase((database) => {
      setRepositoryEnabled(database, second.id, true);
    });
    expect((await service.syncRepositoryMirror(second.id)).outcome).toBe("synced");

    const plan = await service.planAction(rewriteKind, {
      repository: "frontend",
      branch: "feature/login",
    });

    expect(plan).toMatchObject({ refused: true });
    expect(plan.guard).toMatchObject([
      { verdict: "refused", refusals: ["default-branch-unknown"], protectionKnown: false },
    ]);
    await expect(service.confirmPlan(plan.planId, { by: "user" })).rejects.toThrow(
      /default branch isn't known until a GitHub sync/u,
    );
  });

  it("refuses a rewrite of the default branch, protected while protection is unknown", async () => {
    await service.setRepositoryEnvironments(repository.id, [{ environment: "dev", branch: "dev" }]);

    const plan = await planLogin(rewriteKind, "master");

    expect(plan.refused).toBe(true);
    expect(plan.guard).toMatchObject([
      { branch: "master", verdict: "refused", refusals: ["protected-branch"] },
    ]);
  });

  it("leaves the default branch history out of the teammate check", async () => {
    // No mapped environment branch is in the mirror, so only the default branch bounds the read.
    await service.setRepositoryEnvironments(repository.id, [
      { environment: "dev", branch: "missing-dev" },
    ]);

    const plan = await planLogin(rewriteKind, "feature/login");

    expect(plan.guard).toMatchObject([{ verdict: "allowed", teammateCommits: [] }]);
  });

  it("expires an approval when the guard now sees a teammate it did not show the user", async () => {
    const plan = await planLogin(rewriteKind, "feature/login");
    expect(plan.needsGuardOverride).toBe(false);
    const waiting = await service.confirmPlan(plan.planId, { by: "agent" });
    await service.updateAccountProfile(profile.id, { myIdentities: ["jane-work"] });
    advance(1);

    const expired = await service.approveAction(waiting.actionId);

    expect(expired).toMatchObject({ state: "expired", decidedAt: "2026-11-10T09:01:00.000Z" });
    expect(expired.error).toContain(
      "The force-push guard's answer got worse: feature/login now has work by jane@company.example",
    );
    expect((await service.listActivity()).at(-1)).toMatchObject({
      fromState: "awaiting-approval",
      toState: "expired",
    });
    expect(executed).toEqual([]);
  });

  it("expires an approval when a teammate commit lands on the branch after the plan", async () => {
    const plan = await planLogin(rewriteKind, "feature/login");
    const waiting = await service.confirmPlan(plan.planId, { by: "agent" });
    await remoteGit(["update-ref", "refs/heads/feature/login", tips.loginSam ?? ""]);
    await service.syncRepositoryMirror(repository.id);

    const expired = await service.approveAction(waiting.actionId);

    expect(expired.state, expired.error ?? "").toBe("expired");
    expect(expired.error).toContain("A branch it was made from moved: feature/login");
    expect(executed).toEqual([]);
  });

  it("expires a confirmation when the branch became an environment branch after the plan", async () => {
    const plan = await planLogin(rewriteKind, "feature/login");
    await service.setRepositoryEnvironments(repository.id, [
      { environment: "dev", branch: "feature/login" },
    ]);

    const action = await service.confirmPlan(plan.planId, { by: "user" });

    expect(action.state, action.error ?? "").toBe("expired");
    expect(action.error).toContain(
      "it would now refuse feature/login (it is an environment branch)",
    );
    expect((await service.getPlan(plan.planId)).state).toBe("expired");
    expect(executed).toEqual([]);
  });

  it("expires an override when the guard now refuses the branch", async () => {
    const plan = await planLogin(rewriteKind, "feature/shared");
    const waiting = await service.confirmPlan(plan.planId, { by: "user" });
    await service.setRepositoryEnvironments(repository.id, [
      { environment: "dev", branch: "feature/shared" },
    ]);

    const expired = await service.overrideGuard(waiting.actionId);

    expect(expired).toMatchObject({ state: "expired", guardOverriddenAt: null });
    expect(expired.error).toContain("it would now refuse feature/shared");
    expect(executed).toEqual([]);
  });

  it("makes an agent confirming a teammate branch wait, whatever the approval modes say", async () => {
    await service.updateSettings({ agentWriteApproval: "self" });
    await service.updateApprovalOverrides({
      byRepository: { [repository.id]: "self" },
      byKind: { "test-noop": "self" },
    });
    const plan = await planLogin(rewriteKind, "feature/shared");

    const waiting = await service.confirmPlan(plan.planId, { by: "agent", agentName: "claude" });

    expect(waiting).toMatchObject({ state: "awaiting-approval", approvedBy: null });
    expect(executed).toEqual([]);
  });

  it("refuses to override the guard on an action with no teammate warning", async () => {
    const waiting = await planLoginAction();

    await expect(service.overrideGuard(waiting.actionId)).rejects.toThrow(
      /no teammate-branch warning to override; approve it instead/u,
    );
    expect(await service.getAction(waiting.actionId)).toMatchObject({
      state: "awaiting-approval",
      guardOverriddenAt: null,
    });
  });

  it("lets the action kind override win over the repo override", async () => {
    await service.updateApprovalOverrides({
      byRepository: { [repository.id]: "user" },
      byKind: { "test-noop": "self" },
    });
    expect((await planLoginAction()).state).toBe("running");

    await service.updateApprovalOverrides({
      byRepository: { [repository.id]: "self" },
      byKind: { "test-noop": "user" },
    });
    expect((await planLoginAction()).state).toBe("awaiting-approval");
  });

  it("approves just before the 24 hours run out, but not at exactly 24 hours", async () => {
    const late = await planLoginAction();
    const onTime = await planLoginAction();

    clock = new Date(Date.parse("2026-11-11T09:00:00.000Z") - 1);
    expect((await service.approveAction(onTime.actionId)).state).toBe("running");

    clock = new Date("2026-11-11T09:00:00.000Z");
    await expect(service.approveAction(late.actionId)).rejects.toThrow(
      "An action that is expired can't become approved.",
    );
  });

  it("lets exactly one of two concurrent confirmations win", async () => {
    const plan = await planLogin();

    const results = await Promise.allSettled([
      service.confirmPlan(plan.planId, { by: "user" }),
      service.confirmPlan(plan.planId, { by: "agent" }),
    ]);
    await service.waitForRunningActions();

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const [lost] = results.filter((result) => result.status === "rejected");
    expect(lost?.reason).toBeInstanceOf(ConflictError);
    expect((lost?.reason as Error | undefined)?.message).toMatch(/already confirmed/);
    const actions = await service.listActions();
    expect(actions.filter(({ planId }) => planId === plan.planId)).toHaveLength(1);
    expect(executed.length).toBeLessThanOrEqual(1);
  });

  it("refuses to plan, confirm, approve or override once it stops accepting actions", async () => {
    const plan = await planLogin();
    const waiting = await service.confirmPlan((await planLogin()).planId, { by: "agent" });

    service.stopAcceptingActions();

    const shuttingDown = "The tracker is shutting down; try again after it restarts.";
    await expect(planLogin()).rejects.toThrow(shuttingDown);
    await expect(service.confirmPlan(plan.planId, { by: "user" })).rejects.toThrow(shuttingDown);
    await expect(service.approveAction(waiting.actionId)).rejects.toThrow(shuttingDown);
    await expect(service.overrideGuard(waiting.actionId)).rejects.toThrow(shuttingDown);
    await service.waitForRunningActions();
    expect(executed).toEqual([]);
    expect((await service.getPlan(plan.planId)).state).toBe("planned");
    expect((await service.rejectAction(waiting.actionId)).state).toBe("rejected");
  });

  it("takes actions again once it resumes accepting them (a hand-over to jarvisd that failed)", async () => {
    service.stopAcceptingActions();
    await expect(planLogin()).rejects.toThrow("The tracker is shutting down");

    service.resumeAcceptingActions();

    const plan = await planLogin();
    const action = await service.confirmPlan(plan.planId, { by: "user" });
    await service.waitForRunningActions();
    expect(executed).toEqual([plan.planId]);
    expect((await service.getAction(action.actionId)).state).toBe("succeeded");
  });

  it("refuses a confirmation still reading the branches when it stops accepting actions", async () => {
    const plan = await planLogin();

    const confirming = service.confirmPlan(plan.planId, { by: "user" });
    service.stopAcceptingActions();

    await expect(confirming).rejects.toThrow("The tracker is shutting down");
    await service.waitForRunningActions();
    expect(executed).toEqual([]);
  });

  it("waits for a run that started just before it stopped accepting actions", async () => {
    let finish: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const slow: ActionExecutor = {
      plan: (context) => testNoopExecutor.plan(context),
      execute: async (plan, context) => {
        await finished;
        executed.push(plan.planId);
        return testNoopExecutor.execute(plan, context);
      },
    };
    service.close();
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      testing: {
        mirrorRemoteUrl: () => remote,
        now: () => clock,
        actionExecutors: new Map([["test-noop", slow]]),
      },
    });
    const plan = await planLogin();
    const action = await service.confirmPlan(plan.planId, { by: "user" });
    expect(action.state, action.error ?? "").toBe("running");

    service.stopAcceptingActions();
    let waited = false;
    const waiting = service.waitForRunningActions().then(() => {
      waited = true;
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(waited).toBe(false);

    finish();
    await waiting;
    expect(executed).toEqual([plan.planId]);
    expect((await service.getAction(action.actionId)).state).toBe("succeeded");
  });

  describe("fast-forward pushes", () => {
    it("passes a teammate's branch with no teammate verdict and the lease on its step", async () => {
      await service.updateSettings({ agentWriteApproval: "self" });

      const plan = await planLogin(fastForwardKind, "feature/shared");

      expect(plan).toMatchObject({ refused: false, needsGuardOverride: false });
      expect(plan.guard).toEqual([
        expect.objectContaining({
          branch: "feature/shared",
          verdict: "allowed",
          leaseSha: tips.shared,
          fastForward: true,
          teammateCommits: [],
          teammatePullRequests: [],
          teammateAuthors: [],
        }),
      ]);
      expect(plan.steps).toEqual([
        expect.objectContaining({ kind: "push", fastForward: true, leaseSha: tips.shared }),
      ]);
      // An agent's own confirmation runs it: there is no override to wait for.
      const action = await service.confirmPlan(plan.planId, { by: "agent" });
      expect(action).toMatchObject({
        state: "running",
        approvedBy: "self",
        prePushShas: [{ repositoryId: repository.id, branch: "feature/shared", sha: tips.shared }],
      });
      await service.waitForRunningActions();
      expect(executed).toEqual([plan.planId]);
    });

    it("still refuses environment, protected and default-branch-unknown branches", async () => {
      const environment = await planLogin(fastForwardKind, "dev");
      expect(environment.refused).toBe(true);
      expect(environment.guard).toMatchObject([
        { verdict: "refused", refusals: ["environment-branch"], fastForward: true },
      ]);
      await expect(service.confirmPlan(environment.planId, { by: "user" })).rejects.toThrow(
        /the force-push guard refuses that/u,
      );

      await service.setRepositoryEnvironments(repository.id, [
        { environment: "dev", branch: "dev" },
      ]);
      const protectedPlan = await planLogin(fastForwardKind, "master");
      expect(protectedPlan.guard).toMatchObject([
        { verdict: "refused", refusals: ["protected-branch"] },
      ]);

      withDatabase((database) => {
        setRepositoryEnabled(database, second.id, true);
      });
      expect((await service.syncRepositoryMirror(second.id)).outcome).toBe("synced");
      const unknown = await service.planAction(fastForwardKind, {
        repository: "frontend",
        branch: "feature/login",
      });
      expect(unknown.guard).toMatchObject([
        { verdict: "refused", refusals: ["default-branch-unknown"] },
      ]);
      expect(executed).toEqual([]);
    });

    it("judges it again as a fast-forward at approval: a new refusal expires it, a teammate never does", async () => {
      const plan = await planLogin(fastForwardKind, "feature/login");
      const waiting = await service.confirmPlan(plan.planId, { by: "agent" });
      expect(waiting.state, waiting.error ?? "").toBe("awaiting-approval");
      // As a force-push this would now be a teammate branch the user wasn't shown.
      await service.updateAccountProfile(profile.id, { myIdentities: ["someone-else"] });

      const approved = await service.approveAction(waiting.actionId);
      await service.waitForRunningActions();
      expect(approved.state, approved.error ?? "").toBe("running");
      expect(executed).toEqual([plan.planId]);

      const second = await planLogin(fastForwardKind, "feature/login");
      const waitingAgain = await service.confirmPlan(second.planId, { by: "agent" });
      await service.setRepositoryEnvironments(repository.id, [
        { environment: "dev", branch: "feature/login" },
      ]);
      const expired = await service.approveAction(waitingAgain.actionId);
      expect(expired.state, expired.error ?? "").toBe("expired");
      expect(expired.error).toContain("The force-push guard's answer got worse");
    });

    it.each([
      ["listed in rewrites only", "in-rewrites", /without listing it in fastForwards/u],
      ["listed as both", "in-both", /both rewritten and fast-forwarded/u],
    ] as const)("refuses a planner whose fast-forward is %s", async (_name, shape, message) => {
      fastForwardShape = shape;
      await expect(planLogin(fastForwardKind, "feature/login")).rejects.toThrow(message);
      expect(await service.listActions()).toEqual([]);
    });

    it("refuses a fast-forward of a branch that isn't on the remote", async () => {
      await expect(planLogin(fastForwardKind, "feature/none")).rejects.toThrow(
        /fast-forwards feature\/none, which isn't on the remote/u,
      );
    });
  });

  describe("kept conflict worktrees", () => {
    const holdingKind = "test-holding" as ActionKind;
    let holding: Promise<void> = Promise.resolve();
    let letGo: () => void = () => undefined;
    let held: () => void = () => undefined;
    // Holds the repo's mirror lock in a worktree of its own until the test lets go.
    const holder: ActionExecutor = {
      plan: (context) => testNoopExecutor.plan(context),
      execute: async (_plan, context) => {
        const released = new Promise<void>((resolve) => {
          letGo = resolve;
        });
        await context.tools.inWorktree(
          repository.id,
          {
            id: actionWorktreeId(context.actionId, repository.id),
            startSha: tips.dev ?? "",
            committer: { name: "Jane Doe", email: "jane@company.example" },
          },
          async () => {
            held();
            await released;
          },
        );
        return { summary: "Held the lock.", details: [] };
      },
    };

    // Record a part's conflict, as a copy pick does, then return or throw.
    const recordReturnKind = "test-record-return" as ActionKind;
    const recordThrowKind = "test-record-throw" as ActionKind;
    const recordConflictOf = async (context: Parameters<ActionExecutor["execute"]>[1]) => {
      const { createdAt: _createdAt, ...conflict } = keptConflict(context.actionId);
      await context.tools.recordConflict(conflict);
    };
    const recordingThenReturning: ActionExecutor = {
      plan: (context) => testNoopExecutor.plan(context),
      execute: async (_plan, context) => {
        await recordConflictOf(context);
        return { summary: "Stopped on a conflict.", details: ["backend: conflict: login.txt"] };
      },
    };
    const recordingThenThrowing: ActionExecutor = {
      plan: (context) => testNoopExecutor.plan(context),
      execute: async (_plan, context) => {
        await recordConflictOf(context);
        throw new ActionFailedWithOutcome("Another part failed.", {
          summary: "One part failed, one stopped on a conflict.",
          details: ["portal: failed: on purpose"],
        });
      },
    };

    // Removes a closed conflict's worktree, naming the one in `removeTarget`.
    const removeClosedKind = "test-remove-closed" as ActionKind;
    let removeTarget = { actionId: "", repositoryId: "", worktreePath: "" };
    const removingClosed: ActionExecutor = {
      plan: (context) => testNoopExecutor.plan(context),
      execute: async (_plan, context) => {
        await context.tools.removeClosedConflictWorktree(removeTarget);
        return { summary: "Removed.", details: [] };
      },
    };

    const reopen = async (recoverInterruptedActions: boolean, directory = dataDirectory) => {
      service = await TrackerService.open({
        platform: process.platform,
        dataDirectory: directory,
        recoverInterruptedActions,
        testing: {
          mirrorRemoteUrl: () => remote,
          now: () => clock,
          actionExecutors: new Map([
            [hangingKind, hanging],
            [sweepingKind, sweeping],
            [holdingKind, holder],
            [recordReturnKind, recordingThenReturning],
            [recordThrowKind, recordingThenThrowing],
            [removeClosedKind, removingClosed],
          ]),
        },
      });
    };

    it("removes a closed conflict's worktree at its stored path, never the caller's, and not while kept", async () => {
      const closed = await crashMidRun();
      const conflict = keptConflict(closed);
      withDatabase((database) => {
        insertActionConflict(database, conflict);
        transitionAction(database, closed, "running", "conflict", clock.toISOString());
        closeActionConflict(database, closed, repository.id, {
          state: "aborted",
          at: clock.toISOString(),
        });
      });
      const decoy = join(dataDirectory, "worktrees", "decoy");
      await mkdir(conflict.worktreePath, { recursive: true });
      await mkdir(decoy, { recursive: true });
      await reopen(false);

      removeTarget = { actionId: closed, repositoryId: repository.id, worktreePath: decoy };
      const removal = await service.confirmPlan((await planLogin(removeClosedKind)).planId, {
        by: "user",
      });
      await service.waitForRunningActions();

      expect(await service.getAction(removal.actionId)).toMatchObject({ state: "succeeded" });
      expect(await entries()).toEqual(["decoy"]);

      // Another open record keeps that path now: nothing is removed.
      await mkdir(conflict.worktreePath, { recursive: true });
      const holding = await service.confirmPlan((await planLogin(hangingKind)).planId, {
        by: "user",
      });
      withDatabase((database) => {
        insertActionConflict(database, {
          ...keptConflict(holding.actionId),
          worktreePath: conflict.worktreePath,
        });
      });
      const refused = await service.confirmPlan((await planLogin(removeClosedKind)).planId, {
        by: "user",
      });
      releaseHanging();
      await service.waitForRunningActions();

      expect(await service.getAction(refused.actionId)).toMatchObject({
        state: "failed",
        error: "That worktree is kept by an open conflict.",
      });
      expect(await entries()).toEqual(
        [actionWorktreeId(closed, repository.id), "decoy"].toSorted(),
      );
    });

    it("ends a run that recorded a conflict and returned in conflict, never stuck running", async () => {
      service.close();
      await reopen(false);

      const started = await service.confirmPlan((await planLogin(recordReturnKind)).planId, {
        by: "user",
      });
      await service.waitForRunningActions();

      expect(await service.getAction(started.actionId)).toMatchObject({
        state: "conflict",
        finishedAt: null,
        error: null,
        outcome: { summary: "Stopped on a conflict.", details: ["backend: conflict: login.txt"] },
      });
      withDatabase((database) => {
        expect(getActionConflict(database, started.actionId, repository.id)?.state).toBe("open");
      });
    });

    it("ends a run that recorded a conflict and threw in conflict, keeping its error", async () => {
      service.close();
      await reopen(false);

      const started = await service.confirmPlan((await planLogin(recordThrowKind)).planId, {
        by: "user",
      });
      await service.waitForRunningActions();

      expect(await service.getAction(started.actionId)).toMatchObject({
        state: "conflict",
        finishedAt: null,
        error: "Another part failed.",
        outcome: { summary: "One part failed, one stopped on a conflict." },
      });

      // The user's abort closes the part and, with nothing left open, ends the action.
      const aborted = await service.abortConflict(started.actionId, repository.id, {
        type: "user",
      });
      expect(aborted).toMatchObject({ state: "aborted" });
      const log = (await service.listActivity()).filter(
        ({ actionId }) => actionId === started.actionId,
      );
      expect(log.map(({ fromState, toState }) => `${fromState}→${toState}`)).toEqual([
        "null→approved",
        "approved→running",
        "running→conflict",
        "conflict→conflict",
        "conflict→aborted",
      ]);
      expect(log[3]?.outcome?.summary).toBe("backend: the conflict was aborted by the user.");
    });

    it("reads conflicts without the worktree's path for agents, with it for the user, and aborts the only one unnamed", async () => {
      service.close();
      await reopen(false);

      const started = await service.confirmPlan((await planLogin(recordReturnKind)).planId, {
        by: "user",
      });
      await service.waitForRunningActions();
      const { worktreePath } = keptConflict(started.actionId);

      const summaries = await service.listActionConflicts(started.actionId);
      expect(summaries).toEqual([
        expect.objectContaining({
          actionId: started.actionId,
          repositoryId: repository.id,
          copyBranch: "feature/login--dev",
          conflictingFiles: ["login.txt"],
          remainingPicks: [],
          state: "open",
          continuedBy: null,
          closedAt: null,
        }),
      ]);
      expect(JSON.stringify(summaries)).not.toContain(worktreePath);
      expect(JSON.stringify(summaries)).not.toMatch(/worktree|fingerprint|details/iu);
      expect(await service.listActionConflicts()).toEqual(summaries);
      expect(await service.listConflictDetails()).toEqual([{ ...summaries[0], worktreePath }]);

      const aborted = await service.abortConflict(started.actionId, undefined, { type: "user" });
      expect(aborted).toMatchObject({ state: "aborted" });
      expect(await service.listActionConflicts()).toEqual([]);
      expect(await service.listConflictDetails(started.actionId)).toEqual([
        expect.objectContaining({ state: "aborted", worktreePath: null }),
      ]);
      await expect(
        service.abortConflict(started.actionId, undefined, { type: "user" }),
      ).rejects.toThrow(`Action ${started.actionId} has no open conflict to abort.`);
      await expect(service.listActionConflicts("missing")).rejects.toThrow(/action/iu);
    });

    // No branch, so confirming reads no mirror and the sweep starts at once.
    const sweepNow = async () =>
      service.confirmPlan(
        (await service.planAction(sweepingKind, { repository: "backend" })).planId,
        {
          by: "user",
        },
      );

    // A run the process lost, as a crash leaves it: `running` in the store, no one running it.
    const crashMidRun = async () => {
      const started = await service.confirmPlan((await planLogin(hangingKind)).planId, {
        by: "user",
      });
      service.close();
      releaseHanging();
      return started.actionId;
    };

    const keptConflict = (actionId: string) => {
      const worktreePath = join(
        dataDirectory,
        "worktrees",
        actionWorktreeId(actionId, repository.id),
      );
      return {
        actionId,
        repositoryId: repository.id,
        featureId: "F-0001",
        environment: "dev",
        environmentBranch: "dev",
        environmentSha: tips.dev ?? "",
        copyBranch: "feature/login--dev",
        copySha: null,
        sourceBranch: "feature/login",
        conflictSha: tips.login ?? "",
        conflictingFiles: ["login.txt"],
        remainingPicks: [],
        details: {},
        worktreePath,
        worktreeHead: tips.dev ?? "",
        worktreeFingerprint: "f".repeat(64),
        createdAt: clock.toISOString(),
      };
    };

    const entries = async () => (await readdir(join(dataDirectory, "worktrees"))).toSorted();

    it("keeps a conflict, its record and its worktree across restarts, crash recovery and sweeps", async () => {
      const actionId = await crashMidRun();
      const conflict = keptConflict(actionId);
      withDatabase((database) => {
        insertActionConflict(database, conflict);
        transitionAction(database, actionId, "running", "conflict", clock.toISOString());
      });
      await mkdir(conflict.worktreePath, { recursive: true });
      await writeFile(join(conflict.worktreePath, "login.txt"), "resolved by hand\n");
      const orphan = actionWorktreeId("0b7c3c1e-8d5a-4f0e-9a51-2a6f1c3b9d10", repository.id);
      await mkdir(join(dataDirectory, "worktrees", orphan));

      await reopen(true);
      expect(await service.getAction(actionId)).toMatchObject({ state: "conflict" });
      const sweep = await service.confirmPlan((await planLogin(sweepingKind)).planId, {
        by: "user",
      });
      await service.waitForRunningActions();
      expect((await service.getAction(sweep.actionId)).state).toBe("succeeded");

      // The orphan went; the kept worktree and the user's resolution in it stayed.
      expect(await entries()).toEqual([actionWorktreeId(actionId, repository.id)]);
      expect(await readFile(join(conflict.worktreePath, "login.txt"), "utf8")).toBe(
        "resolved by hand\n",
      );
      service.close();
      await reopen(true);
      expect(await service.getAction(actionId)).toMatchObject({ state: "conflict" });

      // Once the conflict is closed, its worktree is an orphan like any other.
      withDatabase((database) => {
        closeActionConflict(database, actionId, repository.id, {
          state: "aborted",
          at: clock.toISOString(),
        });
      });
      await service.confirmPlan((await planLogin(sweepingKind)).planId, { by: "user" });
      await service.waitForRunningActions();
      expect(await entries()).toEqual([]);
    });

    it("stops a run that recorded a conflict before a crash in conflict, listing the parts not run", async () => {
      const conflicted = await crashMidRun();
      // The plan's only part is backend; the conflict is on another repo, so backend never ran.
      withDatabase((database) => {
        insertActionConflict(database, {
          ...keptConflict(conflicted),
          repositoryId: second.id,
          worktreePath: join(dataDirectory, "worktrees", actionWorktreeId(conflicted, second.id)),
        });
      });
      await reopen(false);
      const plain = await crashMidRun();
      advance(5);

      await reopen(true);

      expect(await service.getAction(conflicted)).toMatchObject({
        state: "conflict",
        finishedAt: null,
        error: "The app stopped mid-run; the conflict is kept, continue or abort it.",
        outcome: {
          summary: "The app stopped mid-run; the conflict is kept, continue or abort it.",
          details: [
            "backend: unknown, the app stopped mid-run; check GitHub before sending it again.",
          ],
        },
      });
      expect(await service.getAction(plain)).toMatchObject({ state: "failed" });
      withDatabase((database) => {
        expect(getActionConflict(database, conflicted, second.id)?.state).toBe("open");
      });
    });

    it("leaves a worktree whose conflict is recorded while the sweep waits for its mirror lock", async () => {
      // A run the store still has `running` that no process runs: an orphan, until it records.
      const claimed = await crashMidRun();
      await reopen(false);
      const conflict = keptConflict(claimed);
      await mkdir(conflict.worktreePath, { recursive: true });
      await writeFile(join(conflict.worktreePath, "login.txt"), "resolved by hand\n");
      holding = new Promise<void>((resolve) => {
        held = resolve;
      });
      await service.confirmPlan((await service.planAction(holdingKind, {})).planId, { by: "user" });
      await holding;

      await sweepNow();
      // The sweep found the worktree unclaimed and now queues on the lock the holder has.
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
      withDatabase((database) => {
        insertActionConflict(database, conflict);
      });
      letGo();
      await service.waitForRunningActions();

      expect(await readFile(join(conflict.worktreePath, "login.txt"), "utf8")).toBe(
        "resolved by hand\n",
      );
    });

    // Skipped on Windows: symbolic links.
    it.skipIf(process.platform === "win32")(
      "keeps a worktree by name when the data directory is opened through a symlink",
      async () => {
        const claimed = await crashMidRun();
        const conflict = keptConflict(claimed);
        withDatabase((database) => {
          insertActionConflict(database, conflict);
          transitionAction(database, claimed, "running", "conflict", clock.toISOString());
        });
        await mkdir(conflict.worktreePath, { recursive: true });
        const linked = join(workspace, "data-link");
        await symlink(dataDirectory, linked);

        await reopen(true, linked);
        await sweepNow();
        await service.waitForRunningActions();

        expect(await entries()).toEqual([actionWorktreeId(claimed, repository.id)]);
      },
    );
  });
});
