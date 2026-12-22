import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type {
  Action,
  ActionPlan,
  AppSettings,
  ChangeSet,
  FeatureDetail,
  FeatureStatusReport,
  ForcePushGuardResult,
  Repository,
} from "@jarvis/core/tracker";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";
import type { GitHubClient } from "../github/client.js";
import { runGit } from "../git/run.js";
import { createMirror, fetchMirror, mirrorPath } from "../mirror/mirror-git.js";
import { readRemoteBranchSha } from "../mirror/mirror-push.js";
import { createWorktree, removeWorktree } from "../mirror/mirror-worktree.js";
import type { ActionConflict } from "../settings/action-conflicts.js";

import type { ActionTools } from "./action-tools.js";
import { continueConflictExecutor } from "./continue-conflict.js";
import type { ActionPlanDraft } from "./executors.js";
import { pushPlannedBranch, pushRewrittenBranch } from "./guarded-push.js";
import { parentCommitsHeld } from "./merge-stack-next.js";
import { rebaseStackChildExecutor } from "./rebase-stack-child.js";
import { sendToEnvironmentExecutor } from "./send-to-environment.js";

// Jarvis-only: `runGit` stops a timed-out command by process group off `win32`, so every timed git
// run of a planner or executor must get the host OS the service lends in `tools.platform`
// (plan.md rule 4). Real git against a local bare remote; GitHub is a stub, never the network.
const timedGitPlatforms = vi.hoisted(() => [] as Array<NodeJS.Platform | undefined>);

// Records the platform of each timed run; the real git still runs.
vi.mock("../git/run.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../git/run.js")>();
  return {
    ...actual,
    runGit: (...args: Parameters<typeof actual.runGit>) => {
      const [, options = {}] = args;
      if (options.timeoutMilliseconds !== undefined) {
        timedGitPlatforms.push(options.platform);
      }
      return actual.runGit(...args);
    },
  };
});

describe("the action executors' platform option", { timeout: 60_000 }, () => {
  const platform = "linux" as const;
  const committer = { committerName: "Tracker Bot", committerEmail: "bot@tracker.test" };
  const now = new Date("2026-11-10T09:00:00Z");
  const sendActionId = "11111111-1111-4111-8111-111111111111";
  const continueActionId = "22222222-2222-4222-8222-222222222222";
  const rebaseActionId = "33333333-3333-4333-8333-333333333333";
  const repository: Repository = {
    id: "repo-1",
    workspaceId: "workspace-1",
    owner: "acme",
    name: "backend",
    label: "backend",
    accountProfileId: "profile-1",
    environments: [{ environment: "dev", branch: "dev" }],
    enabled: true,
  };
  let fixture: FixtureRepo;
  let workspace: string;
  let remote: string;
  let mirror: string;
  let worktreesRoot: string;
  const shas: Record<string, string> = {};
  const sha = (name: string) => shas[name] ?? "";
  const conflicts: ActionConflict[] = [];

  const platformsOf = async (run: () => Promise<unknown>) => {
    timedGitPlatforms.length = 0;
    await run();
    return [...new Set(timedGitPlatforms)];
  };

  const remoteTip = (branch: string) =>
    runGit([`--git-dir=${remote}`, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);

  const github = {
    createPullRequest: (
      _owner: string,
      _name: string,
      input: { head: string; base: string },
    ): Promise<unknown> =>
      Promise.resolve({
        number: 7,
        url: "https://github.test/acme/backend/pull/7",
        head: { ref: input.head, sha: sha("fix-y"), repositoryFullName: "acme/backend" },
        base: { ref: input.base },
      }),
  } as unknown as GitHubClient;

  const closeConflict = async (reference: { actionId: string; repositoryId: string }) => {
    const found = conflicts.find(
      (conflict) =>
        conflict.actionId === reference.actionId &&
        conflict.repositoryId === reference.repositoryId,
    );
    if (found !== undefined) {
      found.state = "continued";
      await removeWorktree({
        mirrorPath: mirror,
        worktreesRoot,
        path: found.worktreePath,
        platform,
      });
    }
  };

  // What the service lends, cut down to one repo's mirror and remote; the service's own git runs
  // pass the platform too, as T3's will.
  const tools = {
    platform,
    getFeature: () =>
      Promise.resolve({
        id: "F-0001",
        title: "Fix y",
        repositoryIds: [repository.id],
        members: [
          { repositoryId: repository.id, role: "main", branchName: "fix-y", deletedAt: null },
        ],
        pullRequests: [],
      } as unknown as FeatureDetail),
    getFeatureStatus: () =>
      Promise.resolve({ status: { environments: [] } } as unknown as FeatureStatusReport),
    getSettings: () => Promise.resolve({ copyBranchPattern: "{branch}--{env}" } as AppSettings),
    getRepository: () => Promise.resolve(repository),
    getChangeSet: () =>
      Promise.resolve({
        headSha: sha("more-y"),
        forkPointSha: sha("initial"),
        commits: [
          { sha: sha("more-y"), subject: "More y", origin: "commit" },
          { sha: sha("fix-y"), subject: "Fix y", origin: "commit" },
        ],
      } as unknown as ChangeSet),
    readMirror: (_repositoryId: string, read: (path: string) => Promise<unknown>) => read(mirror),
    readRemoteBranchSha: (_repositoryId: string, branch: string) =>
      readRemoteBranchSha(mirror, branch, { remoteUrl: remote, platform }),
    inWorktree: async (
      _repositoryId: string,
      worktree: {
        id: string;
        startSha: string;
        committer: { name: string; email: string };
        keep?: (result: unknown) => boolean;
      },
      work: (session: object) => Promise<unknown>,
    ) => {
      const path = await createWorktree({
        mirrorPath: mirror,
        worktreesRoot,
        id: worktree.id,
        startSha: worktree.startSha,
        committerName: worktree.committer.name,
        committerEmail: worktree.committer.email,
        platform,
      });
      let kept = false;
      try {
        const result = await work({
          mirrorPath: mirror,
          worktreePath: path,
          baseEnvironment: process.env,
        });
        kept = worktree.keep?.(result) === true;
        return result;
      } finally {
        if (!kept) {
          await removeWorktree({ mirrorPath: mirror, worktreesRoot, path, platform });
        }
      }
    },
    inKeptWorktree: (
      conflict: Pick<ActionConflict, "worktreePath">,
      work: (session: object) => Promise<unknown>,
    ) =>
      work({
        mirrorPath: mirror,
        worktreePath: conflict.worktreePath,
        baseEnvironment: process.env,
      }),
    recordConflict: async (
      conflict: Omit<ActionConflict, "state" | "continuedBy" | "closedAt" | "createdAt">,
      continues?: { actionId: string; repositoryId: string },
    ) => {
      if (continues !== undefined) {
        await closeConflict(continues);
      }
      conflicts.push({
        ...conflict,
        state: "open",
        continuedBy: null,
        createdAt: now.toISOString(),
        closedAt: null,
      });
    },
    listOpenConflicts: (actionId: string) =>
      Promise.resolve(
        conflicts.filter((conflict) => conflict.actionId === actionId && conflict.state === "open"),
      ),
    getAction: () => Promise.resolve({ state: "conflict" } as Action),
    runningContinueOf: () => Promise.resolve(undefined),
    removeClosedConflictWorktree: closeConflict,
    finishContinuedConflict: closeConflict,
    pushPlannedBranch: (plan: ActionPlan, push: Parameters<ActionTools["pushPlannedBranch"]>[1]) =>
      pushPlannedBranch(plan, { ...push, remoteUrl: remote, platform }),
    pushRewrittenBranch: (
      plan: ActionPlan,
      push: Parameters<ActionTools["pushRewrittenBranch"]>[1],
    ) => pushRewrittenBranch(plan, { ...push, remoteUrl: remote, platform }),
    sweepOrphanWorktrees: () => Promise.resolve(),
    githubClient: () => Promise.resolve(github),
    recordPullRequest: () => Promise.resolve(undefined),
    recordTrackerCopy: () => Promise.resolve({ linked: true }),
    recordCopyHead: () => Promise.resolve(true),
    recordRebasedHead: () => Promise.resolve(true),
    describeFailure: (error: unknown) => String(error),
  } as unknown as ActionTools;

  const guardFor = (branch: string, leaseSha: string | null): ForcePushGuardResult => ({
    repositoryId: repository.id,
    branch,
    verdict: "allowed",
    refusals: [],
    leaseSha,
    protectionKnown: true,
    teammateCommits: [],
    teammatePullRequests: [],
    teammateAuthors: [],
  });

  const confirmed = async (
    kind: ActionPlan["kind"],
    draft: Pick<ActionPlanDraft, "steps" | "dependsOn" | "rewrites" | "executorData">,
  ): Promise<ActionPlan> => ({
    planId: `plan-${kind}`,
    kind,
    target: {},
    state: "confirmed",
    steps: draft.steps,
    accounts: [
      {
        repositoryId: repository.id,
        githubLogin: "jane",
        commitName: "Jane",
        commitEmail: "jane@example.test",
      },
    ],
    expectedConflicts: [],
    guard: await Promise.all(
      draft.rewrites.map(async ({ branch }) =>
        guardFor(branch, await remoteTip(branch).catch(() => null)),
      ),
    ),
    refused: false,
    needsGuardOverride: false,
    preconditions: await Promise.all(
      draft.dependsOn.map(async ({ repositoryId, branch }) => ({
        repositoryId,
        branch,
        sha: await remoteTip(branch).catch(() => null),
      })),
    ),
    requestedBy: { type: "user" },
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 30 * 60 * 1000).toISOString(),
    executorData: draft.executorData,
  });

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    shas.initial = await fixture.commit("initial", {
      "README.md": "hello\n",
      "conf.txt": "base\n",
    });
    await fixture.branch("dev");
    shas.dev = await fixture.commit("dev", { "conf.txt": "dev\n" });
    await fixture.checkout("master");
    await fixture.branch("fix-y");
    shas["fix-y"] = await fixture.commit("Fix y", { "conf.txt": "fix\n" });
    shas["more-y"] = await fixture.commit("More y", { "b.txt": "b\n" });
    await fixture.checkout("master");
    await fixture.branch("parent");
    shas.parent = await fixture.commit("Parent", { "p.txt": "p\n" });
    await fixture.branch("child");
    shas.child = await fixture.commit("Child", { "c.txt": "c\n" });
    await fixture.checkout("master");
    workspace = await mkdtemp(join(tmpdir(), "tracker-executor-platform-"));
    remote = join(workspace, "remote.git");
    worktreesRoot = join(workspace, "data", "worktrees");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
    mirror = mirrorPath(join(workspace, "data", "mirrors"), repository.id);
    await createMirror({ path: mirror, remoteUrl: remote, ...committer });
    await fetchMirror({ path: mirror, timeoutMilliseconds: 60_000 });
  });

  afterAll(async () => {
    try {
      await fixture?.dispose();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("passes the given platform to every timed git run of a send, its continue and a rebase", async () => {
    let send: ActionPlan | undefined;
    const sendPlan = await platformsOf(async () => {
      const draft = await sendToEnvironmentExecutor.plan({
        target: { featureId: "F-0001", environment: "dev" },
        repository: undefined,
        now,
        tools,
      });
      send = await confirmed("send-to-environment", draft);
    });
    if (send === undefined) {
      throw new Error("no send plan");
    }
    // fix-y conflicts with dev, so the send goes by a copy branch whose first pick conflicts.
    expect(send.steps.map(({ kind }) => kind)).toContain("cherry-pick");

    const sendRun = await platformsOf(() =>
      sendToEnvironmentExecutor.execute(send as ActionPlan, {
        now: () => now,
        actionId: sendActionId,
        tools,
      }),
    );
    const [kept] = conflicts;
    expect(kept?.conflictingFiles).toEqual(["conf.txt"]);

    // The person resolves and stages it in the kept worktree, outside the tracker's timed runs.
    const keptPath = kept?.worktreePath ?? "";
    await writeFile(join(keptPath, "conf.txt"), "dev\nfix\n");
    await runGit(["-C", keptPath, "add", "conf.txt"]);

    let resume: ActionPlan | undefined;
    const continuePlan = await platformsOf(async () => {
      const draft = await continueConflictExecutor.plan({
        target: { actionId: sendActionId },
        repository,
        now,
        tools,
      });
      resume = await confirmed("continue-conflict", draft);
      expect(await continueConflictExecutor.staleReason?.(resume, tools)).toBeUndefined();
    });
    const continueRun = await platformsOf(() =>
      continueConflictExecutor.execute(resume as ActionPlan, {
        now: () => now,
        actionId: continueActionId,
        tools,
      }),
    );
    expect(await remoteTip("fix-y--dev")).toMatch(/^[0-9a-f]{40}$/u);

    const rebase = await confirmed("rebase-stack-child", {
      steps: [],
      dependsOn: [{ repositoryId: repository.id, branch: "child" }],
      rewrites: [{ repositoryId: repository.id, branch: "child" }],
      executorData: {
        featureId: "F-0001",
        repositoryId: repository.id,
        branch: "child",
        headSha: sha("child"),
        upstream: sha("parent"),
        newBase: sha("dev"),
        newBaseBranch: "dev",
        replayed: 1,
      },
    });
    const rebaseRun = await platformsOf(() =>
      rebaseStackChildExecutor.execute(rebase, {
        now: () => now,
        actionId: rebaseActionId,
        tools,
      }),
    );
    expect(await remoteTip("child")).not.toBe(sha("child"));

    const stackRead = await platformsOf(() =>
      parentCommitsHeld(mirror, sha("child"), sha("parent"), sha("dev"), { platform }),
    );

    expect(sendPlan).toEqual([platform]);
    expect(sendRun).toEqual([platform]);
    expect(continuePlan).toEqual([platform]);
    expect(continueRun).toEqual([platform]);
    expect(rebaseRun).toEqual([platform]);
    expect(stackRead).toEqual([platform]);
  });
});
