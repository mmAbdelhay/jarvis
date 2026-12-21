import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";
import type { Action, ActionKind, ActionPlan, ActionStep } from "@jarvis/core/tracker";

import { runGit } from "../git/run.js";
import { listDeletedBranchRefs } from "../mirror/mirror-delete.js";
import { createMirror, fetchMirror, mirrorPath } from "../mirror/mirror-git.js";

import {
  DELETE_BRANCHES_KIND,
  deletePlannedBranch,
  RESTORE_BRANCH_KIND,
  restoreDeletedBranch,
  UserOnlyActionError,
} from "./guarded-delete.js";

// Step 2 adds the kinds to `ActionKind`; until then they are only names.
const deleteKind = DELETE_BRANCHES_KIND as ActionKind;
const restoreKind = RESTORE_BRANCH_KIND as ActionKind;

const planOf = (kind: ActionKind, steps: ActionStep[]): ActionPlan => ({
  planId: "plan-1",
  kind,
  target: {},
  state: "confirmed",
  steps,
  accounts: [],
  expectedConflicts: [],
  guard: [],
  refused: false,
  needsGuardOverride: false,
  preconditions: [],
  requestedBy: { type: "user" },
  createdAt: "2026-11-11T09:00:00.000Z",
  expiresAt: "2026-11-11T09:30:00.000Z",
});

const actionOf = (plan: ActionPlan): Action => ({
  actionId: "action-1",
  planId: plan.planId,
  kind: plan.kind,
  state: "running",
  requestedBy: { type: "user" },
  confirmedBy: { type: "user" },
  approvedBy: "user",
  needsGuardOverride: false,
  guardOverriddenAt: null,
  createdAt: "2026-11-11T09:01:00.000Z",
  updatedAt: "2026-11-11T09:01:00.000Z",
  approvalExpiresAt: null,
  decidedAt: "2026-11-11T09:01:00.000Z",
  startedAt: "2026-11-11T09:01:00.000Z",
  finishedAt: null,
  outcome: null,
  prePushShas: [],
  error: null,
});

describe("deletes and restores only what the user's own confirmed plan lists", () => {
  let fixture: FixtureRepo;
  let workspace: string;
  let remote: string;
  let mirror: string;
  let featureSha = "";
  let otherSha = "";

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    otherSha = await fixture.commit("initial", { "README.md": "hello\n" });
    await fixture.branch("feature");
    featureSha = await fixture.commit("feature", { "a.txt": "a\n" });
    await fixture.checkout("master");
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-guarded-delete-"));
    remote = join(workspace, "remote.git");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
    mirror = mirrorPath(join(workspace, "mirrors"), "repo-1");
    await createMirror({
      path: mirror,
      remoteUrl: remote,
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });
    await fetchMirror({ path: mirror, timeoutMilliseconds: 60_000 });
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const remoteTip = (branch: string) =>
    runGit([
      `--git-dir=${remote}`,
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]).catch(() => null);

  const deleteStep = (changes: Partial<ActionStep> = {}): ActionStep => ({
    kind: "delete-branch",
    repositoryId: "repo-1",
    branch: "feature",
    leaseSha: featureSha,
    detail: "Delete feature",
    ...changes,
  });
  const restoreStep = (changes: Partial<ActionStep> = {}): ActionStep => ({
    kind: "create-branch",
    repositoryId: "repo-1",
    branch: "feature",
    sha: featureSha,
    detail: "Restore feature",
    ...changes,
  });
  const deletePlan = () => planOf(deleteKind, [deleteStep()]);
  const restorePlan = () => planOf(restoreKind, [restoreStep()]);
  const deletion = () => ({
    repositoryId: "repo-1",
    branch: "feature",
    mirrorPath: mirror,
    remoteUrl: remote,
    expectedSha: featureSha,
  });
  const restore = () => ({
    repositoryId: "repo-1",
    branch: "feature",
    mirrorPath: mirror,
    remoteUrl: remote,
    sha: featureSha,
  });
  const runDelete = (plan: ActionPlan, action = actionOf(plan)) =>
    deletePlannedBranch(plan, action, deletion());
  const runRestore = (plan: ActionPlan, action = actionOf(plan)) =>
    restoreDeletedBranch(plan, action, restore());

  it("deletes and restores for the user", async () => {
    expect(await runDelete(deletePlan())).toEqual({ kind: "deleted" });
    expect(await remoteTip("feature")).toBeNull();
    expect(await runRestore(restorePlan())).toEqual({ kind: "restored" });
    expect(await remoteTip("feature")).toBe(featureSha);
  });

  type Change = (plan: ActionPlan) => [ActionPlan, Action];
  const withPlan =
    (changes: Partial<ActionPlan>): Change =>
    (plan) => {
      const changed = { ...plan, ...changes };
      return [changed, actionOf(changed)];
    };
  const withAction =
    (changes: Partial<Action>): Change =>
    (plan) => [plan, { ...actionOf(plan), ...changes }];

  it.each<[string, Change]>([
    ["an agent asked for the plan", withPlan({ requestedBy: { type: "agent" } })],
    ["the action says an agent asked", withAction({ requestedBy: { type: "agent", name: "bot" } })],
    ["an agent confirmed it", withAction({ confirmedBy: { type: "agent" } })],
    ["the agent approved itself", withAction({ approvedBy: "self" })],
    ["nobody approved it", withAction({ approvedBy: null })],
    ["the action is not running", withAction({ state: "awaiting-approval" })],
    ["the action is for another plan", withAction({ planId: "plan-2" })],
    ["the plan is refused", withPlan({ refused: true })],
    ["the plan is not confirmed", withPlan({ state: "planned" })],
    ["the plan is of another kind", withPlan({ kind: "sync-copy" })],
  ])("refuses before any git when %s", async (_why, change) => {
    await expect(runDelete(...change(deletePlan()))).rejects.toBeInstanceOf(UserOnlyActionError);
    expect(await remoteTip("feature")).toBe(featureSha);
    expect(await listDeletedBranchRefs(mirror)).toEqual([]);

    await runDelete(deletePlan());
    await expect(runRestore(...change(restorePlan()))).rejects.toBeInstanceOf(UserOnlyActionError);
    expect(await remoteTip("feature")).toBeNull();
  });

  it("refuses a restore plan run as a delete, and the other way round", async () => {
    await expect(runDelete(restorePlan())).rejects.toBeInstanceOf(UserOnlyActionError);
    await runDelete(deletePlan());
    await expect(runRestore(planOf(deleteKind, [restoreStep()]))).rejects.toBeInstanceOf(
      UserOnlyActionError,
    );
    expect(await remoteTip("feature")).toBeNull();
  });

  it.each<[string, Partial<ActionStep>]>([
    ["another branch", { branch: "master" }],
    ["another repo", { repositoryId: "repo-2" }],
    ["another SHA", { leaseSha: otherSha }],
    ["a step of another kind", { kind: "push" }],
  ])("refuses a delete the plan lists only for %s", async (_why, changes) => {
    await expect(
      runDelete(planOf(deleteKind, [deleteStep(changes), { kind: "note", detail: "x" }])),
    ).rejects.toBeInstanceOf(UserOnlyActionError);
    expect(await remoteTip("feature")).toBe(featureSha);
    expect(await listDeletedBranchRefs(mirror)).toEqual([]);
  });

  it.each<[string, Partial<ActionStep>]>([
    ["another branch", { branch: "master" }],
    ["another repo", { repositoryId: "repo-2" }],
    ["another SHA", { sha: otherSha }],
    ["a step of another kind", { kind: "push" }],
  ])("refuses a restore the plan lists only for %s", async (_why, changes) => {
    await runDelete(deletePlan());
    await expect(runRestore(planOf(restoreKind, [restoreStep(changes)]))).rejects.toBeInstanceOf(
      UserOnlyActionError,
    );
    expect(await remoteTip("feature")).toBeNull();
  });
});
