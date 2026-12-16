import { renameSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createFixtureRepo, startFakeHttpServer } from "../__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "../__fixtures__/index.js";
import {
  type Action,
  type ActionPlan,
  type ActionStep,
  manualRestoreCommand,
  type Repository,
} from "@jarvis/core/tracker";

import { createMemorySecretStore } from "../accounts/secret-store.js";
import { deleteBranchesExecutor, plannedDeletionCount } from "../actions/delete-branches.js";
import { type ActionExecutor, productionActionExecutors } from "../actions/executors.js";
import { restoreBranchExecutor } from "../actions/restore-branch.js";
import { USER_ONLY_REFUSAL } from "@jarvis/core/tracker";
import { ConflictError, SettingsValidationError } from "@jarvis/core/tracker";
import { runGit } from "../git/run.js";
import { listDeletedBranchRefs } from "../mirror/mirror-delete.js";
import { mirrorPath } from "../mirror/mirror-git.js";
import * as actionStore from "../settings/actions.js";
import { setRepositoryEnabled } from "../settings/repositories.js";
import { openDatabase } from "../store/database.js";
import { TrackerService } from "../tracker-service.js";
import {
  createFakeGitHubRepository,
  type FakeGitHubRepository,
  type FakeNewPull,
} from "../__fixtures__/fake-github-repository.js";
import { workProfile } from "../__fixtures__/test-database.js";

// Spec 021 step 2: delete stale branches and restore them (docs/05 "Archive / clean up branches",
// docs/04 §1). Real git on a fixture repo with a local bare remote, GitHub from a fake server: no
// network, and nothing is deleted outside this test's temp directory.

const CASE_TIMEOUT = 120_000;
const TOKEN = "ghp_branchCleanupToken123456789012345";
// Two months after the fixture's commits, so every branch without a PR is past the 30-day threshold.
const NOW = new Date("2026-03-01T12:00:00.000Z");
const PULL_TIME = "2026-01-05T00:00:00Z";
const ENVIRONMENTS = [
  { environment: "dev", branch: "dev" },
  { environment: "uat", branch: "uat" },
  { environment: "master", branch: "master" },
];

const DELETE = "delete-branches";
const RESTORE = "restore-branch";
const AGENT = { type: "agent", name: "claude" } as const;
const JANE = { name: "Jane Doe", email: "jane@company.example" };
const THREE = ["old-1", "old-2", "old-3"];

const byBranch = (left: { branch: string }, right: { branch: string }): number =>
  left.branch.localeCompare(right.branch);

/** Branches merged into dev, uat and master: stale for `merged-everywhere`. */
const MERGED = [
  "old-1",
  "old-2",
  "old-3",
  "with-pr",
  "pr-base",
  "copy-pr",
  "copy-src",
  "conflicted",
  "active-member",
  "moving",
  "racing-pr",
  "gone",
  "guarded",
] as const;

// Plans and runs one kept conflict, so a branch can have an open one (spec 019's record).
const CONFLICT_KIND = "test-conflict";

describe("branch cleanup: delete and restore", { timeout: CASE_TIMEOUT }, () => {
  let fixture: FixtureRepo;
  const tips: Record<string, string> = {};
  const tip = (name: string): string => {
    const sha = tips[name];
    if (sha === undefined) {
      throw new Error(`No fixture tip ${name}`);
    }
    return sha;
  };
  let workspace: string;
  let dataDirectory: string;
  let server: FakeHttpServer;
  let github: FakeGitHubRepository;
  let service: TrackerService;
  let backend: Repository;

  const remote = (name = "backend") => join(workspace, "remotes", `acme-${name}.git`);
  const remoteGit = (args: readonly string[]) => runGit([`--git-dir=${remote()}`, ...args]);
  const remoteBranches = async () =>
    (await remoteGit(["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads/"]))
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.split(" ") as [string, string]);
  const remoteTip = async (branch: string) =>
    (await remoteBranches()).find(([name]) => name === branch)?.[1];
  const mirror = () => mirrorPath(join(dataDirectory, "mirrors"), backend.id);

  const pull = (input: Omit<FakeNewPull, "updatedAt"> & { updatedAt?: string }): FakeNewPull => ({
    createdAt: PULL_TIME,
    updatedAt: PULL_TIME,
    authorLogin: "jane-work",
    ...input,
  });

  const sync = async () => {
    expect((await service.syncRepository(backend.id)).outcome).toBe("synced");
  };

  const planDelete = (branches: string[], requestedBy?: { type: "agent"; name: string }) =>
    service.planAction(DELETE, { repository: "backend", branches }, requestedBy);

  const restoreTarget = (branch: string) => ({ repository: "backend", branch, sha: tip(branch) });

  const deletePlanSpy = vi.fn(deleteBranchesExecutor.plan);
  const restorePlanSpy = vi.fn(restoreBranchExecutor.plan);

  /** Confirms as the user, typing a delete's count, and waits for the run to end. */
  const run = async (made: ActionPlan): Promise<Action> => {
    const count = plannedDeletionCount(made);
    const started = await service.confirmPlan(made.planId, {
      by: "user",
      ...(count === undefined ? {} : { count }),
    });
    await service.waitForRunningActions();
    return service.getAction(started.actionId);
  };

  const stepFor = (plan: ActionPlan, branch: string): ActionStep | undefined =>
    plan.steps.find((step) => step.branch === branch);

  const tracked = async (branch: string) =>
    (await service.listTrackedBranches(backend.id, { includeDeleted: true })).find(
      ({ name }) => name === branch,
    );

  /** A test kind that keeps a conflict whose copy copies `conflicted`, then stops. */
  const conflictExecutor = (featureId: () => string): ActionExecutor => ({
    plan: () =>
      Promise.resolve({
        steps: [{ kind: "note", detail: "Keeps a conflict." }],
        repositoryIds: [],
        expectedConflicts: [],
        dependsOn: [],
        rewrites: [],
      }),
    execute: async (_plan, { actionId, tools }) => {
      await tools.recordConflict({
        actionId,
        repositoryId: backend.id,
        featureId: featureId(),
        environment: "uat",
        environmentBranch: "uat",
        environmentSha: tip("m0"),
        copyBranch: "conflicted--uat",
        copySha: null,
        sourceBranch: "conflicted",
        conflictSha: tip("conflicted"),
        conflictingFiles: ["conflicted.txt"],
        remainingPicks: [],
        details: {},
        worktreePath: join(dataDirectory, "worktrees", "kept-for-test"),
        worktreeHead: tip("m0"),
        worktreeFingerprint: "test",
      });
      return { summary: "Stopped on a conflict.", details: [] };
    },
  });

  beforeAll(async () => {
    const b = await createFixtureRepo();
    fixture = b;
    tips.m0 = await b.commit("initial", { "README.md": "hello\n" }, JANE);
    await b.branch("dev");
    await b.checkout("master");
    await b.branch("uat");
    /* eslint-disable no-await-in-loop -- one working copy: commits and merges go in order */
    for (const name of MERGED) {
      await b.checkout("master");
      await b.branch(name);
      tips[name] = await b.commit(`Work on ${name}`, { [`${name}.txt`]: `${name}\n` }, JANE);
      for (const environment of ["dev", "uat", "master"]) {
        await b.checkout(environment);
        await b.merge(name, `Merge ${name} into ${environment}`);
      }
    }
    /* eslint-enable no-await-in-loop */
    // Inactive, never merged: its commit is in no environment.
    await b.checkout("master");
    await b.branch("stale-work");
    tips["stale-work"] = await b.commit("Unshipped work", { "stale.txt": "stale\n" }, JANE);
    // Active work with an open PR into pr-base: never stale.
    await b.checkout("pr-base");
    await b.branch("child");
    tips.child = await b.commit("Child work", { "child.txt": "child\n" }, JANE);
    // A later tip of `moving`, reachable through a tag only, so it is never a tracked branch.
    await b.git(["switch", "--quiet", "--detach", tip("moving")]);
    tips.movingNext = await b.commit("Moved on", { "moving.txt": "moved\n" }, JANE);
    await b.git(["tag", "moving-next"]);
    await b.checkout("master");
  }, CASE_TIMEOUT);

  afterAll(async () => {
    await fixture.dispose();
  }, CASE_TIMEOUT);

  beforeEach(async () => {
    deletePlanSpy.mockClear();
    restorePlanSpy.mockClear();
    workspace = await mkdtemp(join(tmpdir(), "tracker-cleanup-"));
    dataDirectory = join(workspace, "data");
    await mkdir(join(workspace, "remotes"));
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote()]);
    server = await startFakeHttpServer();
    github = await createFakeGitHubRepository("acme", "backend", server);
    github.setPull(
      pull({ number: 10, title: "With PR", headRef: "with-pr", headSha: tip("with-pr") }),
    );
    github.setPull(
      pull({
        number: 11,
        title: "Child",
        headRef: "child",
        headSha: tip("child"),
        baseRef: "pr-base",
      }),
    );
    github.setPull(
      pull({
        number: 12,
        title: "Copy",
        headRef: "copy-pr",
        headSha: tip("copy-pr"),
        baseRef: "uat",
      }),
    );
    let conflictFeatureId = "";
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore: createMemorySecretStore(),
      githubBaseUrl: server.url,
      testing: {
        mirrorRemoteUrl: ({ name }) => remote(name),
        now: () => NOW,
        actionExecutors: new Map<string, ActionExecutor>([
          ...productionActionExecutors(),
          // The real planners, watched: an agent's refusal must come before either reads anything.
          [DELETE, { ...deleteBranchesExecutor, plan: (context) => deletePlanSpy(context) }],
          [RESTORE, { ...restoreBranchExecutor, plan: (context) => restorePlanSpy(context) }],
          [CONFLICT_KIND, conflictExecutor(() => conflictFeatureId)],
        ]),
      },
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
    const conflictFeature = await service.createFeature({
      title: "Conflicted work",
      kind: "feature",
      members: [{ member: "backend:conflicted" }],
    });
    conflictFeatureId = conflictFeature.id;
  }, CASE_TIMEOUT);

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      await service?.waitForRunningActions();
      service?.close();
      await server?.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, CASE_TIMEOUT);

  describe("delete", () => {
    it("deletes three merged-everywhere branches, keeps restore points and logs each SHA", async () => {
      const made = await planDelete(THREE);

      expect(made.requestedBy).toEqual({ type: "user" });
      expect(made.guard).toEqual([]);
      expect(plannedDeletionCount(made)).toBe(3);
      expect(
        made.steps.map(({ kind, repositoryId, branch, leaseSha }) => ({
          kind,
          repositoryId,
          branch,
          leaseSha,
        })),
      ).toEqual(
        THREE.map((branch) => ({
          kind: "delete-branch",
          repositoryId: backend.id,
          branch,
          leaseSha: tip(branch),
        })),
      );
      expect(stepFor(made, "old-1")?.detail).toMatch(
        /^Delete old-1 at [0-9a-f]{12} \(merged into every environment and inactive; last author Jane Doe; idle \d+ days/u,
      );

      const action = await run(made);

      expect(action.state).toBe("succeeded");
      expect(action.outcome?.summary).toBe("backend: deleted 3 of 3 branches.");
      expect(action.outcome?.branches?.map(({ branch, result }) => [branch, result])).toEqual(
        THREE.map((branch) => [branch, "deleted"]),
      );
      const deletedShas = THREE.map((branch) => ({
        repositoryId: backend.id,
        branch,
        sha: tip(branch),
      }));
      expect(action.prePushShas).toEqual(deletedShas);
      const names = (await remoteBranches()).map(([name]) => name);
      expect(names.filter((name) => THREE.includes(name))).toEqual([]);
      expect(names).toContain("with-pr");
      const trackedRows = await service.listTrackedBranches(backend.id, { includeDeleted: true });
      expect(
        trackedRows
          .filter(({ name }) => THREE.includes(name))
          .map(({ name, deletedAt }) => ({ name, deleted: deletedAt !== null })),
      ).toEqual(THREE.map((name) => ({ name, deleted: true })));
      const kept = await listDeletedBranchRefs(mirror());
      expect(kept.filter(({ branch }) => THREE.includes(branch)).sort(byBranch)).toEqual(
        THREE.map((branch) => ({ branch, sha: tip(branch) })),
      );
      const [last] = (await service.listActivity()).slice(-1);
      expect(last?.toState).toBe("succeeded");
      expect(last?.prePushShas).toEqual(deletedShas);
      const listed = await service.listDeletedBranches("backend");
      expect(listed.sort(byBranch)).toEqual(
        THREE.map((branch) => ({
          repositoryId: backend.id,
          repositoryLabel: "backend",
          branch,
          sha: tip(branch),
          deletedAt: NOW.toISOString(),
          deletedBy: { type: "user" },
          actionId: action.actionId,
          restorable: true,
        })),
      );
    });

    it("leaves each hard refusal out of the plan as a not-sent note with its reason", async () => {
      await service.createFeature({
        title: "Copy with a PR",
        kind: "feature",
        members: [
          { member: "backend:copy-src" },
          {
            member: "backend:copy-pr",
            role: "env-copy",
            forEnvironment: "uat",
            source: "copy-src",
          },
        ],
      });
      const kept = await run(await service.planAction(CONFLICT_KIND));
      expect(kept.state).toBe("conflict");

      const made = await planDelete([
        "old-1",
        "master",
        "dev",
        "with-pr",
        "pr-base",
        "copy-pr",
        "conflicted",
        "child",
      ]);

      expect(plannedDeletionCount(made)).toBe(1);
      expect(
        made.steps.filter(({ kind }) => kind === "delete-branch").map(({ branch }) => branch),
      ).toEqual(["old-1"]);
      const notes = made.steps.filter(({ kind }) => kind === "note");
      expect(notes.map(({ note }) => note)).toEqual(Array.from({ length: 7 }, () => "not-sent"));
      const noteFor = (branch: string) => notes.find((step) => step.branch === branch)?.detail;
      expect(noteFor("master")).toBe(
        "backend: master is not deleted: it is an environment branch; it is a protected branch.",
      );
      expect(noteFor("dev")).toBe("backend: dev is not deleted: it is an environment branch.");
      expect(noteFor("with-pr")).toBe("backend: with-pr is not deleted: it has an open PR (#10).");
      expect(noteFor("pr-base")).toBe(
        "backend: pr-base is not deleted: it is the base of an open PR (#11).",
      );
      expect(noteFor("copy-pr")).toBe(
        "backend: copy-pr is not deleted: it is a tracker copy with an open PR (#12).",
      );
      expect(noteFor("conflicted")).toBe(
        `backend: conflicted is not deleted: it has a kept conflict of action ${kept.actionId}; continue or abort it first.`,
      );
      expect(noteFor("child")).toMatch(
        /^backend: child is not deleted: it isn't on the cleanup list/u,
      );

      // The refusals the Cleanup screen shows before planning are the same.
      const checks = await service.checkBranchDeletions("backend");
      expect(checks.find(({ branchName }) => branchName === "with-pr")?.refusal).toBe(
        "it has an open PR (#10)",
      );
      expect(checks.find(({ branchName }) => branchName === "old-1")?.refusal).toBeNull();

      // Nothing left to delete: refused outright.
      await expect(planDelete(["master", "with-pr"])).rejects.toThrow(ConflictError);
    });

    it("skips a branch that got a PR or moved since the plan and reports one already gone", async () => {
      const made = await planDelete(["racing-pr", "moving", "gone", "old-1"]);
      expect(plannedDeletionCount(made)).toBe(4);

      github.setPull(
        pull({ number: 20, title: "Late", headRef: "racing-pr", headSha: tip("racing-pr") }),
      );
      await remoteGit(["update-ref", "refs/heads/moving", tip("movingNext")]);
      await remoteGit(["update-ref", "-d", "refs/heads/gone"]);

      const action = await run(made);

      expect(action.state).toBe("succeeded");
      expect(action.outcome?.summary).toBe(
        "backend: deleted 1 of 4 branches; 2 skipped, 1 already gone.",
      );
      const details = action.outcome?.details ?? [];
      expect(details).toHaveLength(4);
      expect(details[0]).toBe(
        "backend: racing-pr skipped: PR opened since the plan (#20); not deleted.",
      );
      expect(details[1]).toBe(
        `backend: moving skipped: it moved since the plan (no longer at ${tip("moving").slice(0, 12)}); not deleted.`,
      );
      expect(details[2]).toBe(
        "backend: gone was already gone from the remote, not deleted by the tracker.",
      );
      expect(details[3]).toBe(
        `backend: deleted old-1 at ${tip("old-1")}; it can be restored from the activity log.`,
      );
      // The same results, structured, for screens to read instead of the lines.
      expect(action.outcome?.branches).toEqual([
        {
          repositoryId: backend.id,
          branch: "racing-pr",
          sha: tip("racing-pr"),
          result: "skipped",
          reason: "PR opened since the plan (#20)",
        },
        {
          repositoryId: backend.id,
          branch: "moving",
          sha: tip("moving"),
          result: "skipped",
          reason: `it moved since the plan (no longer at ${tip("moving").slice(0, 12)})`,
        },
        {
          repositoryId: backend.id,
          branch: "gone",
          sha: tip("gone"),
          result: "already-gone",
          reason: "it was already gone from the remote",
        },
        {
          repositoryId: backend.id,
          branch: "old-1",
          sha: tip("old-1"),
          result: "deleted",
          reason: null,
        },
      ]);
      // Only what the tracker deleted is in the log and marked deleted.
      expect(action.prePushShas).toEqual([
        { repositoryId: backend.id, branch: "old-1", sha: tip("old-1") },
      ]);
      expect(await remoteTip("racing-pr")).toBe(tip("racing-pr"));
      expect(await remoteTip("moving")).toBe(tip("movingNext"));
      expect((await tracked("racing-pr"))?.deletedAt).toBeNull();
      const listed = await service.listDeletedBranches();
      expect(listed.map(({ branch }) => branch)).not.toContain("racing-pr");
      // Gone before the tracker got to it: its restore point is listed, with no who or when.
      expect(listed.find(({ branch }) => branch === "gone")).toEqual({
        repositoryId: backend.id,
        repositoryLabel: "backend",
        branch: "gone",
        sha: tip("gone"),
        deletedAt: null,
        deletedBy: null,
        actionId: null,
        restorable: true,
      });
    });

    // Skipped on Windows: a #!/bin/sh pre-receive hook with an exec bit.
    it.skipIf(process.platform === "win32")(
      "fails a delete the remote refuses and still deletes the rest",
      async () => {
        // Declines only the delete of `guarded`, as a protected branch would; writes nothing.
        const hook = join(remote(), "hooks", "pre-receive");
        await writeFile(
          hook,
          '#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = "refs/heads/guarded" ]; then\n    echo "protected branch hook declined" >&2\n    exit 1\n  fi\ndone\nexit 0\n',
        );
        await chmod(hook, 0o755);
        const made = await planDelete(["guarded", "old-1"]);
        expect(plannedDeletionCount(made)).toBe(2);

        const action = await run(made);

        expect(action.state).toBe("failed");
        expect(action.outcome?.summary).toBe("backend: deleted 1 of 2 branches; 1 failed.");
        const details = action.outcome?.details ?? [];
        expect(details).toHaveLength(2);
        expect(details[0]).toMatch(
          /^backend: guarded failed: the remote refused the delete \(.*pre-receive hook declined.*\)\.$/u,
        );
        expect(details[1]).toBe(
          `backend: deleted old-1 at ${tip("old-1")}; it can be restored from the activity log.`,
        );
        const guardedReason = action.outcome?.branches?.[0]?.reason ?? "";
        expect(guardedReason).toMatch(
          /^the remote refused the delete \(.*pre-receive hook declined/u,
        );
        expect(action.outcome?.branches).toEqual([
          {
            repositoryId: backend.id,
            branch: "guarded",
            sha: tip("guarded"),
            result: "failed",
            reason: guardedReason,
          },
          {
            repositoryId: backend.id,
            branch: "old-1",
            sha: tip("old-1"),
            result: "deleted",
            reason: null,
          },
        ]);
        expect(action.prePushShas).toEqual([
          { repositoryId: backend.id, branch: "old-1", sha: tip("old-1") },
        ]);
        expect(await remoteTip("guarded")).toBe(tip("guarded"));
        expect((await tracked("guarded"))?.deletedAt).toBeNull();
      },
    );

    it("skips a PR from a renamed repo whose head branch has the name", async () => {
      const made = await planDelete(["old-1", "old-2"]);
      github.setPull(
        pull({
          number: 21,
          title: "From the old name",
          headRef: "old-2",
          headSha: tip("old-2"),
          headRepository: "acme/backend-before-rename",
        }),
      );

      const action = await run(made);

      expect(action.state).toBe("succeeded");
      expect(action.outcome?.details[1]).toBe(
        "backend: old-2 skipped: PR opened since the plan (#21); not deleted.",
      );
      expect(await remoteTip("old-2")).toBe(tip("old-2"));
      // Asked exactly: by head and by base, open only.
      const asked = github.requests
        .map(({ path }) => path)
        .filter((path) => path.includes("/pulls?") && path.includes("old-2"));
      expect(asked).toEqual([
        expect.stringContaining("state=open&head=acme%3Aold-2&"),
        expect.stringContaining("state=open&base=old-2&"),
      ]);
    });

    it("skips a branch made an environment branch between plan and run, on its own", async () => {
      const made = await planDelete(["old-1", "old-2"]);
      await service.setRepositoryEnvironments(backend.id, [
        { environment: "dev", branch: "dev" },
        { environment: "uat", branch: "old-2" },
        { environment: "master", branch: "master" },
      ]);

      const action = await run(made);

      expect(action.state).toBe("succeeded");
      expect(action.outcome?.details).toEqual([
        `backend: deleted old-1 at ${tip("old-1")}; it can be restored from the activity log.`,
        "backend: old-2 skipped: it is an environment branch; not deleted.",
      ]);
      expect(await remoteTip("old-2")).toBe(tip("old-2"));
    });

    it("reports a delete as done when the store write after it fails", async () => {
      const made = await planDelete(["old-1"]);
      // A planted store failure on marking tracked branches deleted, in this test's own store.
      const database = openDatabase(dataDirectory);
      try {
        database.exec(`CREATE TRIGGER planted_failure BEFORE UPDATE OF deleted_at ON tracked_branches
          BEGIN SELECT RAISE(ABORT, 'planted store failure'); END`);
      } finally {
        database.close();
      }

      const action = await run(made);

      expect(action.state).toBe("succeeded");
      expect(action.outcome?.summary).toBe("backend: deleted 1 of 1 branch.");
      expect(action.outcome?.details[0]).toMatch(
        new RegExp(
          `^backend: deleted old-1 at ${tip("old-1")}, but the store couldn't record it \\(.*planted store failure.*\\); the mirror keeps the commit for a restore\\.$`,
          "u",
        ),
      );
      // The log entry is written first, on its own, so it survived.
      expect(action.prePushShas).toEqual([
        { repositoryId: backend.id, branch: "old-1", sha: tip("old-1") },
      ]);
      expect(await remoteTip("old-1")).toBeUndefined();
    });

    it("fails a delete stopped before its push, saying nothing was deleted", async () => {
      const made = await planDelete(["old-1"]);
      // Push config planted in this test's mirror: the delete refuses it before any push.
      await runGit([`--git-dir=${mirror()}`, "config", "push.default", "current"]);

      const action = await run(made);

      expect(action.state).toBe("failed");
      expect(action.outcome?.details[0]).toMatch(/^backend: old-1 failed; nothing was deleted: /u);
      expect(action.prePushShas).toEqual([]);
      expect(await remoteTip("old-1")).toBe(tip("old-1"));
    });

    it("reports an unknown outcome when the push fails in transit, keeping earlier deletions logged", async () => {
      const made = await planDelete(["old-1", "old-2"]);
      // The remote goes away (inside this test's temp dir) right before old-2's turn.
      github.beforeRequest(/head=acme%3Aold-2/u, () => {
        renameSync(remote(), `${remote()}-away`);
      });

      const action = await run(made);

      expect(action.state).toBe("failed");
      expect(action.outcome?.summary).toBe(
        "backend: deleted 1 of 2 branches; 1 with an unknown outcome.",
      );
      expect(action.outcome?.details[1]).toMatch(
        /^backend: old-2: the delete's outcome is unknown \(The push of refs\/heads\/old-2 failed, so it isn't known whether the remote changed\.\); check the remote before trying again\.$/u,
      );
      expect(action.prePushShas).toEqual([
        { repositoryId: backend.id, branch: "old-1", sha: tip("old-1") },
      ]);
      // The commit stays kept: the delete may have happened.
      expect(await listDeletedBranchRefs(mirror())).toEqual(
        expect.arrayContaining([{ branch: "old-2", sha: tip("old-2") }]),
      );
    });

    it("needs the typed count to confirm, leaving the plan open until it is right", async () => {
      const made = await planDelete(THREE);

      await expect(service.confirmPlan(made.planId, { by: "user" })).rejects.toThrow(
        SettingsValidationError,
      );
      await expect(service.confirmPlan(made.planId, { by: "user", count: 2 })).rejects.toThrow(
        /Type the number of branches/u,
      );
      expect((await service.getPlan(made.planId)).state).toBe("planned");
      expect(await service.listActions()).toEqual([]);
      expect(await remoteTip("old-1")).toBe(tip("old-1"));

      expect((await run(made)).state).toBe("succeeded");
    });

    it("refuses more than 50 branches in one plan", async () => {
      const many = Array.from({ length: 51 }, (_, i) => `old-${i + 1}`);
      await expect(planDelete(many)).rejects.toThrow(SettingsValidationError);
      await expect(planDelete(many)).rejects.toThrow(/At most 50 branches/u);
    });

    it("plans an inactive branch with unshipped commits, showing how many", async () => {
      // Grouping made it an active feature short of its targets, which keeps it off as inactive.
      const [own] = (await service.findFeature("backend:stale-work")).features;
      if (own !== undefined) {
        await service.archiveFeature(own.id);
      }
      const item = (await service.listCleanup({ repo: "backend" })).find(
        ({ branchName }) => branchName === "stale-work",
      );
      expect(item?.reasons).toEqual(["inactive"]);

      const made = await planDelete(["stale-work"]);

      expect(stepFor(made, "stale-work")).toMatchObject({
        kind: "delete-branch",
        leaseSha: tip("stale-work"),
      });
      expect(stepFor(made, "stale-work")?.detail).toMatch(/1 commit not in any environment/u);
      expect(made.executorData).toMatchObject({
        branches: [{ branch: "stale-work", unmergedCommits: 1 }],
      });
    });

    it("plans an active feature's member with its mark, and keeps it in the feature once deleted", async () => {
      const feature = await service.createFeature({
        title: "Still active",
        kind: "feature",
        members: [{ member: "backend:active-member" }],
      });
      const mark = `in ${feature.id} (active)`;

      const made = await planDelete(["active-member"]);

      expect(stepFor(made, "active-member")?.detail).toContain(mark);
      expect(made.executorData).toMatchObject({ branches: [{ activeFeatureMark: mark }] });
      expect(
        (await service.checkBranchDeletions("backend")).find(
          ({ branchName }) => branchName === "active-member",
        )?.activeFeatureMark,
      ).toBe(mark);

      expect((await run(made)).state).toBe("succeeded");

      const member = (await service.getFeature(feature.id)).members.find(
        ({ branchName }) => branchName === "active-member",
      );
      expect(member?.deletedAt).not.toBeNull();
    });
  });

  describe("restore", () => {
    const deleteBranches = async (branches: string[]) => {
      const action = await run(await planDelete(branches));
      expect(action.state).toBe("succeeded");
    };

    it("re-creates the branch at its SHA and tracks it again", async () => {
      await deleteBranches(["old-1"]);
      const [deleted] = await service.listDeletedBranches("backend");
      expect(deleted).toMatchObject({ branch: "old-1", sha: tip("old-1"), restorable: true });

      const made = await service.planAction(RESTORE, restoreTarget("old-1"));
      expect(made.steps).toHaveLength(1);
      expect(made.steps[0]).toMatchObject({
        kind: "create-branch",
        branch: "old-1",
        sha: tip("old-1"),
      });
      const action = await run(made);

      expect(action.state).toBe("succeeded");
      expect(action.prePushShas).toEqual([
        { repositoryId: backend.id, branch: "old-1", sha: null },
      ]);
      expect(await remoteTip("old-1")).toBe(tip("old-1"));
      expect(await tracked("old-1")).toMatchObject({ headSha: tip("old-1"), deletedAt: null });
      expect(await service.listDeletedBranches("backend")).toEqual([]);
    });

    it("refuses a name taken on the remote, at plan time or when it was taken after the plan", async () => {
      await deleteBranches(["old-2", "old-3"]);
      await remoteGit(["update-ref", "refs/heads/old-2", tip("m0")]);

      await expect(service.planAction(RESTORE, restoreTarget("old-2"))).rejects.toThrow(
        /has a branch named old-2 again/u,
      );

      const made = await service.planAction(RESTORE, restoreTarget("old-3"));
      await remoteGit(["update-ref", "refs/heads/old-3", tip("m0")]);
      const action = await run(made);

      expect(action.state).toBe("failed");
      expect(action.error).toMatch(/a branch named old-3 was created since the plan/u);
      expect(await remoteTip("old-3")).toBe(tip("m0"));
    });

    it("refuses with the manual command once the mirror was cloned again", async () => {
      await deleteBranches(["old-1"]);
      await rm(mirror(), { recursive: true, force: true });
      await sync();
      expect(await listDeletedBranchRefs(mirror())).toEqual([]);
      const listed = await service.listDeletedBranches("backend");
      expect(listed.map(({ branch, sha, restorable }) => ({ branch, sha, restorable }))).toEqual([
        { branch: "old-1", sha: tip("old-1"), restorable: false },
      ]);

      await expect(service.planAction(RESTORE, restoreTarget("old-1"))).rejects.toThrow(
        `if GitHub still has the commit (or your clone does, then the push alone), run in a clone: ${manualRestoreCommand("old-1", tip("old-1"))}`,
      );
      expect(manualRestoreCommand("old-1", tip("old-1"))).toBe(
        `git fetch origin '${tip("old-1")}' && git push --force-with-lease='refs/heads/old-1:' origin '${tip("old-1")}:refs/heads/old-1'`,
      );
    });

    it("reports a restore as done when the store write after it fails", async () => {
      await deleteBranches(["old-1"]);
      const made = await service.planAction(RESTORE, restoreTarget("old-1"));
      // A planted store failure on tracking the branch again, in this test's own store.
      const database = openDatabase(dataDirectory);
      try {
        database.exec(`CREATE TRIGGER planted_failure BEFORE UPDATE ON tracked_branches
          BEGIN SELECT RAISE(ABORT, 'planted store failure'); END`);
      } finally {
        database.close();
      }

      const action = await run(made);

      expect(action.state).toBe("succeeded");
      expect(action.outcome?.details[0]).toMatch(
        new RegExp(
          `^backend: re-created old-1 at ${tip("old-1")}, but the store couldn't record it \\(.*planted store failure.*\\); the next sync tracks it\\.$`,
          "u",
        ),
      );
      expect(action.prePushShas).toEqual([
        { repositoryId: backend.id, branch: "old-1", sha: null },
      ]);
      expect(await remoteTip("old-1")).toBe(tip("old-1"));
    });
  });

  describe("agents", () => {
    it("refuses an agent's plan of either kind before reading anything", async () => {
      await expect(planDelete(["old-1"], AGENT)).rejects.toThrow(/the user's own action/u);
      await expect(service.planAction(RESTORE, restoreTarget("old-1"), AGENT)).rejects.toThrow(
        /the user's own action/u,
      );
      // Not even the target is resolved: an unknown repo gets the same refusal, not a NotFoundError.
      await expect(
        service.planAction(DELETE, { repository: "no-such-repo", branches: ["x"] }, AGENT),
      ).rejects.toThrow(USER_ONLY_REFUSAL);
      expect(deletePlanSpy).not.toHaveBeenCalled();
      expect(restorePlanSpy).not.toHaveBeenCalled();
      expect(await remoteTip("old-1")).toBe(tip("old-1"));
      // The same planners do run for the user.
      await planDelete(["old-1"]);
      expect(deletePlanSpy).toHaveBeenCalledTimes(1);
    });

    it.each(["approveAction", "overrideGuard"] as const)(
      "refuses %s on a delete waiting for approval, however it got there",
      async (decide) => {
        const made = await planDelete(["old-1"]);
        // Never reachable through the service: planted in this test's own store.
        const database = openDatabase(dataDirectory);
        const at = NOW.toISOString();
        try {
          actionStore.insertAction(database, {
            actionId: "planted-action",
            planId: made.planId,
            kind: DELETE,
            state: "awaiting-approval",
            requestedBy: { type: "user" },
            confirmedBy: { type: "agent", name: "claude" },
            approvedBy: null,
            needsGuardOverride: decide === "overrideGuard",
            guardOverriddenAt: null,
            createdAt: at,
            updatedAt: at,
            approvalExpiresAt: "2026-03-02T12:00:00.000Z",
            decidedAt: null,
            startedAt: null,
            finishedAt: null,
            outcome: null,
            prePushShas: [],
            error: null,
          });
        } finally {
          database.close();
        }

        await expect(service[decide]("planted-action")).rejects.toThrow(USER_ONLY_REFUSAL);

        expect((await service.getAction("planted-action")).state).toBe("awaiting-approval");
        expect(await remoteTip("old-1")).toBe(tip("old-1"));
      },
    );

    it("refuses an agent's confirmation of the user's plan, which stays open for the user", async () => {
      const made = await planDelete(["old-1"]);

      await expect(
        service.confirmPlan(made.planId, { by: "agent", agentName: "claude" }),
      ).rejects.toThrow(/the user's own action/u);

      expect((await service.getPlan(made.planId)).state).toBe("planned");
      expect(await service.listActions()).toEqual([]);
      expect(await remoteTip("old-1")).toBe(tip("old-1"));
      expect((await run(made)).state).toBe("succeeded");
    });

    it("rejects an approval override for either kind, and ignores one stored anyway", async () => {
      await expect(
        service.updateApprovalOverrides({ byKind: { [DELETE]: "self" } }),
      ).rejects.toThrow(SettingsValidationError);
      await expect(
        service.updateApprovalOverrides({ byKind: { [RESTORE]: "self" } }),
      ).rejects.toThrow(SettingsValidationError);
      const database = openDatabase(dataDirectory);
      try {
        database
          .prepare("INSERT INTO action_kind_approval_modes (kind, mode) VALUES (?, ?)")
          .run(DELETE, "self");
      } finally {
        database.close();
      }
      expect((await service.getApprovalOverrides()).byKind).toEqual({});
    });
  });
});
