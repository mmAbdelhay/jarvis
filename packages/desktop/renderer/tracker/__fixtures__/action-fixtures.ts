// Test builders for the Approvals screen, the plan dialog and the conflict panels (P4 T5): PR
// Tracker's renderer `testing/fake-tracker.ts` action builders, same defaults. Types only from
// the core, as every renderer module.
import type {
  Action,
  ActionConflictDetails,
  ActionPlan,
  ActivityEntry,
  DeletedBranch,
  ForcePushGuardResult,
} from "@jarvis/core/tracker";
import { type ActionHub, createActionHub } from "../action-hub.js";

/** Thirty minutes from now, so a plan built in a test is still fresh. */
export const inThirtyMinutes = (): string => new Date(Date.now() + 30 * 60_000).toISOString();

/** A guard result for backend's `feature/login`; `allowed` unless overridden. */
export const guardResult = (
  overrides: Partial<ForcePushGuardResult> = {},
): ForcePushGuardResult => ({
  repositoryId: "repo-backend",
  branch: "feature/login",
  verdict: "allowed",
  refusals: [],
  leaseSha: "1111111111111111111111111111111111111111",
  protectionKnown: true,
  teammateCommits: [],
  teammatePullRequests: [],
  teammateAuthors: [],
  ...overrides,
});

/** A teammate-branch guard result: Sam's commit and PR on backend's `feature/shared`. */
export const teammateGuard = (): ForcePushGuardResult =>
  guardResult({
    branch: "feature/shared",
    verdict: "teammate-branch",
    teammateCommits: [
      {
        sha: "2222222222222222222222222222222222222222",
        authorName: "Sam",
        authorEmail: "sam@example.com",
      },
    ],
    teammatePullRequests: [{ number: 42, authorLogin: "sam-dev" }],
    teammateAuthors: ["sam@example.com", "sam-dev"],
  });

/** A fresh one-step plan on backend, asked for by an agent, unless overridden. */
export const actionPlan = (overrides: Partial<ActionPlan> = {}): ActionPlan => ({
  planId: "plan-1",
  kind: "test-noop",
  target: { repositoryId: "repo-backend", branch: "feature/login" },
  state: "planned",
  steps: [
    {
      kind: "push",
      repositoryId: "repo-backend",
      branch: "feature/login",
      detail: "Push feature/login",
    },
  ],
  accounts: [
    {
      repositoryId: "repo-backend",
      githubLogin: "jane-work",
      commitName: "Jane Doe",
      commitEmail: "jane@example.com",
    },
  ],
  expectedConflicts: [],
  guard: [],
  refused: false,
  needsGuardOverride: false,
  preconditions: [],
  requestedBy: { type: "agent", name: "claude-code" },
  createdAt: "2026-11-10T10:00:00.000Z",
  expiresAt: inThirtyMinutes(),
  ...overrides,
});

/**
 * A send of F-0001 to dev as core words it: portal not sent, backend by a copy branch (with a
 * conflict, an unrelated-commit warning and a merge resolution not copied), mobile by a direct PR.
 */
export const sendPlan = (overrides: Partial<ActionPlan> = {}): ActionPlan =>
  actionPlan({
    kind: "send-to-environment",
    target: { featureId: "F-0001", environment: "dev" },
    requestedBy: { type: "user" },
    steps: [
      { kind: "note", note: "not-sent", detail: "Not sent: portal: already in dev." },
      {
        kind: "note",
        repositoryId: "repo-backend",
        branch: "feature/login",
        note: "reason",
        detail:
          "backend: merging feature/login into dev would conflict in src/login.ts, so it goes by a copy branch instead.",
      },
      {
        kind: "note",
        repositoryId: "repo-backend",
        branch: "feature/login",
        note: "warning",
        detail:
          "backend: warning: a PR from feature/login into dev would also bring 1 commit not part of F-0001: abc123abc123 Other work. The copy branch carries only F-0001's own commits.",
      },
      {
        kind: "note",
        repositoryId: "repo-backend",
        branch: "feature/login",
        note: "warning",
        detail:
          "backend: warning: not copied: 1 merge resolution in feature/login (def456def456 Merge dev). A cherry-pick can't carry what was changed while merging; check the copy for it.",
      },
      {
        kind: "create-branch",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        detail: "backend: create feature/login--dev from dev at 111111111111.",
      },
      {
        kind: "cherry-pick",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        detail:
          "backend: cherry-pick -x 2 commits of feature/login onto feature/login--dev, oldest first: 222222222222 Login form; 333333333333 Login tests.",
      },
      {
        kind: "push",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        detail:
          "backend: push feature/login--dev as a new branch; the push expects it to be absent.",
      },
      {
        kind: "open-pr",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        detail: 'backend: open a PR feature/login--dev → dev, "Login page → dev".',
      },
      {
        kind: "note",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        detail:
          "backend: link feature/login--dev to F-0001 as its dev copy (env-copy of feature/login).",
      },
      {
        kind: "open-pr",
        repositoryId: "repo-mobile",
        branch: "feature/login",
        detail:
          'mobile: open a PR feature/login → dev, "Login page → dev". It merges cleanly and brings only F-0001\'s commits.',
      },
    ],
    accounts: [
      {
        repositoryId: "repo-backend",
        githubLogin: "jane-work",
        commitName: "Jane Doe",
        commitEmail: "jane@example.com",
      },
      {
        repositoryId: "repo-mobile",
        githubLogin: "jane-work",
        commitName: "Jane Doe",
        commitEmail: "jane@example.com",
      },
    ],
    ...overrides,
  });

/** A user's sync copy of F-0001's backend copy in dev, onto a copy whose PR is merged. */
export const syncCopyPlan = (overrides: Partial<ActionPlan> = {}): ActionPlan =>
  actionPlan({
    planId: "plan-sync",
    kind: "sync-copy",
    target: { featureId: "F-0001", environment: "dev", repositoryIds: ["repo-backend"] },
    requestedBy: { type: "user" },
    steps: [
      {
        kind: "cherry-pick",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        detail:
          "backend: cherry-pick -x 1 commit of feature/login that feature/login--dev lacks onto it at 333333333333, oldest first: 444444444444 Login tests.",
      },
      {
        kind: "push",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        fastForward: true,
        leaseSha: "3333333333333333333333333333333333333333",
        detail:
          "backend: push feature/login--dev fast-forward from 333333333333; the push expects it there.",
      },
      {
        kind: "note",
        note: "warning",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        detail:
          "backend: PR #31 feature/login--dev → dev is merged already, so a new PR is opened for the synced commits.",
      },
      {
        kind: "open-pr",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        detail: 'backend: open a PR feature/login--dev → dev, "Login page → dev".',
      },
    ],
    ...overrides,
  });

/** A user's continue of `action-1`'s conflict in backend. */
export const continuePlan = (overrides: Partial<ActionPlan> = {}): ActionPlan =>
  actionPlan({
    planId: "plan-continue",
    kind: "continue-conflict",
    target: { actionId: "action-1", repositoryId: "repo-backend" },
    requestedBy: { type: "user" },
    steps: [
      {
        kind: "note",
        note: "reason",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        detail:
          "backend: continues action action-1, stopped cherry-picking c0ffee123456 onto feature/login--dev (conflict in src/login.ts).",
      },
      {
        kind: "cherry-pick",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        detail: "backend: commit the pick of c0ffee123456 as resolved and staged.",
      },
      {
        kind: "push",
        repositoryId: "repo-backend",
        branch: "feature/login--dev",
        detail:
          "backend: push feature/login--dev as a new branch; the push expects it to be absent.",
      },
    ],
    ...overrides,
  });

/**
 * A user's merge next of F-0001's backend stack, as core words it: a draft skipped, a squash on a
 * repo without merge commits, and portal left out for deleting merged branches.
 */
export const mergeNextPlan = (overrides: Partial<ActionPlan> = {}): ActionPlan =>
  actionPlan({
    planId: "plan-merge",
    kind: "merge-stack-next",
    target: { featureId: "F-0001", repositoryIds: ["repo-backend"] },
    requestedBy: { type: "user" },
    steps: [
      {
        kind: "note",
        note: "not-sent",
        detail:
          "Not merged: portal: this repo deletes merged branches automatically; merging from the tracker would delete feature/login-p on GitHub; merge it on GitHub instead.",
      },
      {
        kind: "note",
        note: "reason",
        repositoryId: "repo-backend",
        detail: "backend: skipped earlier in merge order: feature/login-ui: PR #21 is a draft.",
      },
      {
        kind: "merge-pr",
        repositoryId: "repo-backend",
        branch: "feature/login-ok",
        detail:
          "backend: merge PR #22 feature/login-ok → feature/login with a squash, pinned to its head abcdef123456; GitHub refuses it if the head moves. No branch is deleted.",
      },
      {
        kind: "note",
        note: "warning",
        repositoryId: "repo-backend",
        detail: "backend: this repo disallows merge commits; squash will be used.",
      },
    ],
    ...overrides,
  });

/** A merge next that only retargets backend's PR #21 past its merged parent. */
export const retargetPlan = (overrides: Partial<ActionPlan> = {}): ActionPlan =>
  mergeNextPlan({
    planId: "plan-retarget",
    steps: [
      {
        kind: "retarget-pr",
        repositoryId: "repo-backend",
        branch: "feature/login-ui",
        detail:
          "backend: retarget PR #21 from `feature/login-api` to `feature/login`, as feature/login-api is merged; only while it still targets feature/login-api.",
      },
      {
        kind: "note",
        repositoryId: "repo-backend",
        branch: "feature/login-ui",
        detail:
          "backend: nothing is merged now: once GitHub has judged PR #21 against feature/login, then plan merge next again.",
      },
    ],
    ...overrides,
  });

/** A user's rebase of backend's `feature/login-ui` after its parent's squash, guard allowed. */
export const rebasePlan = (overrides: Partial<ActionPlan> = {}): ActionPlan =>
  actionPlan({
    planId: "plan-rebase",
    kind: "rebase-stack-child",
    target: { featureId: "F-0001", repositoryId: "repo-backend", branch: "feature/login-ui" },
    requestedBy: { type: "user" },
    steps: [
      {
        kind: "note",
        note: "reason",
        repositoryId: "repo-backend",
        branch: "feature/login-ui",
        detail:
          "backend: feature/login-ui needs a rebase: its parent feature/login-api's PR #20 was squash-merged.",
      },
      {
        kind: "rebase",
        repositoryId: "repo-backend",
        branch: "feature/login-ui",
        detail:
          "backend: rebase feature/login-ui onto feature/login at 999999999999 in a private worktree, replaying 1 commit above 888888888888, oldest first: 777777777777 UI change. Left out, as feature/login holds them in another form: 666666666666 API part.",
      },
      {
        kind: "push",
        repositoryId: "repo-backend",
        branch: "feature/login-ui",
        leaseSha: "5555555555555555555555555555555555555555",
        detail:
          "backend: force-push feature/login-ui with a lease at 555555555555; its old head is kept in the activity log to restore it.",
      },
    ],
    guard: [
      guardResult({
        branch: "feature/login-ui",
        leaseSha: "5555555555555555555555555555555555555555",
      }),
    ],
    ...overrides,
  });

/** An agent's request waiting for approval, for `plan-1`, unless overridden. */
export const action = (overrides: Partial<Action> = {}): Action => ({
  actionId: "action-1",
  planId: "plan-1",
  kind: "test-noop",
  state: "awaiting-approval",
  requestedBy: { type: "agent", name: "claude-code" },
  confirmedBy: { type: "agent", name: "claude-code" },
  approvedBy: null,
  needsGuardOverride: false,
  guardOverriddenAt: null,
  createdAt: "2026-11-10T10:05:00.000Z",
  updatedAt: "2026-11-10T10:05:00.000Z",
  approvalExpiresAt: "2026-11-11T10:05:00.000Z",
  decidedAt: null,
  startedAt: null,
  finishedAt: null,
  outcome: null,
  prePushShas: [],
  error: null,
  ...overrides,
});

/** `action-1`'s open conflict in backend, for F-0001 in dev, with its kept worktree, unless overridden. */
export const conflictDetails = (
  overrides: Partial<ActionConflictDetails> = {},
): ActionConflictDetails => ({
  actionId: "action-1",
  repositoryId: "repo-backend",
  featureId: "F-0001",
  environment: "dev",
  environmentBranch: "dev",
  copyBranch: "feature/login--dev",
  sourceBranch: "feature/login",
  conflictSha: "c0ffee1234567890c0ffee1234567890c0ffee12",
  conflictingFiles: ["src/login.ts", "src/session.ts"],
  remainingPicks: [{ sha: "beef001234567890beef001234567890beef0012", subject: "Login tests" }],
  state: "open",
  continuedBy: null,
  createdAt: "2026-11-10T10:06:00.000Z",
  closedAt: null,
  worktreePath: "/home/jane/.local/share/pr-tracker/worktrees/action-1-repo-backend",
  ...overrides,
});

/** One activity line: `action-1` created awaiting approval, unless overridden. */
export const activityEntry = (overrides: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: 1,
  actionId: "action-1",
  planId: "plan-1",
  kind: "test-noop",
  at: "2026-11-10T10:05:00.000Z",
  fromState: null,
  toState: "awaiting-approval",
  requestedBy: { type: "agent", name: "claude-code" },
  confirmedBy: { type: "agent", name: "claude-code" },
  approvedBy: null,
  steps: [],
  outcome: null,
  prePushShas: [],
  error: null,
  ...overrides,
});

/** A promise the test settles by hand, to look at loading states in between. */
export const deferred = <Value>() => {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

/** The route's action hub for a screen test that makes no action calls: every read answers empty. */
export const emptyActionHub = (): ActionHub =>
  createActionHub({
    trackerListActions: async () => ({ ok: true, value: [] }),
    trackerGetPlan: async () => ({ ok: false, error: { kind: "not-found", message: "No plan." } }),
    trackerListActivity: async () => ({ ok: true, value: [] }),
    trackerListConflictDetails: async () => ({ ok: true, value: [] }),
  });

/** Backend's `feature/old`, deleted by the user's `action-9` and restorable, unless overridden. */
export const deletedBranch = (overrides: Partial<DeletedBranch> = {}): DeletedBranch => ({
  repositoryId: "repo-backend",
  repositoryLabel: "backend",
  branch: "feature/old",
  sha: "0123456789abcdef0123456789abcdef01234567",
  deletedAt: "2026-11-11T09:00:00.000Z",
  deletedBy: { type: "user" },
  actionId: "action-9",
  restorable: true,
  ...overrides,
});

/** A user's delete of backend's `feature/old` and `feature/older`, as core plans it. */
export const deletePlan = (overrides: Partial<ActionPlan> = {}): ActionPlan =>
  actionPlan({
    planId: "plan-delete",
    kind: "delete-branches",
    target: { repositoryId: "repo-backend", branches: ["feature/old", "feature/older"] },
    requestedBy: { type: "user" },
    steps: [
      {
        kind: "delete-branch",
        repositoryId: "repo-backend",
        branch: "feature/old",
        leaseSha: "0123456789abcdef0123456789abcdef01234567",
        detail:
          "Delete feature/old at 0123456789ab (inactive; last author Jane Doe; idle 64 days; 2 commits not in any environment), only while it is still there.",
      },
      {
        kind: "delete-branch",
        repositoryId: "repo-backend",
        branch: "feature/older",
        leaseSha: "fedcba9876543210fedcba9876543210fedcba98",
        detail:
          "Delete feature/older at fedcba987654 (merged into every environment; last author Sam Roe; idle 90 days; in F-0042 (active)), only while it is still there.",
      },
      {
        kind: "note",
        note: "not-sent",
        repositoryId: "repo-backend",
        branch: "feature/busy",
        detail: "backend: feature/busy is not deleted: it has an open PR (#12).",
      },
    ],
    executorData: {
      repositoryId: "repo-backend",
      expectedCount: 2,
      branches: [
        {
          branch: "feature/old",
          leaseSha: "0123456789abcdef0123456789abcdef01234567",
          reasons: ["inactive"],
          lastAuthor: "Jane Doe",
          idleDays: 64,
          unmergedCommits: 2,
          featureId: null,
          activeFeatureMark: null,
        },
        {
          branch: "feature/older",
          leaseSha: "fedcba9876543210fedcba9876543210fedcba98",
          reasons: ["merged-everywhere"],
          lastAuthor: "Sam Roe",
          idleDays: 90,
          unmergedCommits: 0,
          featureId: "F-0042",
          activeFeatureMark: "in F-0042 (active)",
        },
      ],
    },
    ...overrides,
  });

/** A user's restore of backend's `feature/old` at the SHA it was deleted at. */
export const restorePlan = (overrides: Partial<ActionPlan> = {}): ActionPlan =>
  actionPlan({
    planId: "plan-restore",
    kind: "restore-branch",
    target: {
      repositoryId: "repo-backend",
      branch: "feature/old",
      sha: "0123456789abcdef0123456789abcdef01234567",
    },
    requestedBy: { type: "user" },
    steps: [
      {
        kind: "create-branch",
        repositoryId: "repo-backend",
        branch: "feature/old",
        sha: "0123456789abcdef0123456789abcdef01234567",
        detail:
          "Re-create feature/old at 0123456789ab, the commit it was deleted at, only while no branch has that name.",
      },
    ],
    ...overrides,
  });
