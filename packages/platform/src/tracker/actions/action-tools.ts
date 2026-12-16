import type {
  Action,
  ActionPlan,
  AppSettings,
  ChangeSet,
  CleanupItem,
  FeatureDetail,
  FeatureStatusReport,
  PullRequest,
  Repository,
  RepositorySyncStatus,
} from "@jarvis/core/tracker";

import type { GitHubClient, GitHubPullRequest } from "../github/client.js";
import type {
  DeleteRemoteBranchResult,
  RestoreRemoteBranchResult,
} from "../mirror/mirror-delete.js";
import type { FastForwardPushResult, PushBranchResult } from "../mirror/mirror-push.js";
import type { ActionConflict, NewActionConflict } from "../settings/action-conflicts.js";

import type { PlannedPush } from "./guarded-push.js";

/** A conflict to record; the store stamps its time. */
export type NewKeptConflict = Omit<NewActionConflict, "createdAt">;

/** One part's conflict: an action and a repo. */
export interface ConflictReference {
  actionId: string;
  repositoryId: string;
  worktreePath: string;
}

/** Who a worktree's commits are made by: the repo profile's identity, as the plan listed it. */
export interface WorktreeCommitter {
  name: string;
  email: string;
}

/** What a worktree's work gets: the paths stay inside core and never reach an outcome. */
export interface WorktreeSession {
  mirrorPath: string;
  worktreePath: string;
  /** For a push: the environment git and ssh start from. */
  baseEnvironment: NodeJS.ProcessEnv;
}

/** A copy branch the tracker just pushed, to track and link at once (docs/04 §3 "tracker-made copy"). */
export interface TrackerCopy {
  featureId: string;
  repositoryId: string;
  branch: string;
  headSha: string;
  /** The environment branch it was made from, and its SHA then: the copy's fork point. */
  environmentBranch: string;
  environmentSha: string;
  environment: string;
  /** The member it copies. */
  sourceBranch: string;
  detail: string;
}

/** A tracked branch an action pushed: from the tip the plan leased to the pushed one. */
export interface BranchHeadMove {
  repositoryId: string;
  branch: string;
  fromSha: string;
  headSha: string;
}

/** A tracked copy fast-forwarded by an action. */
export type CopyHeadMove = BranchHeadMove;

/** `refused`: the user's own placement or unlink of that branch stands, or its repo is in another workspace. */
export type TrackerCopyLink =
  | { linked: true }
  | { linked: false; reason: "manual-member" | "manually-unlinked" | "other-workspace" };

/**
 * What the service lends a kind's planner and executor, so they read and write through its checks
 * (mirror readiness, locks, the store) instead of reaching into it.
 */
export interface ActionTools {
  /**
   * Jarvis: the host OS from the entry point. Every timed git run of a planner or executor gets it
   * (`runGit` stops a timed-out command by process group off `win32`).
   */
  platform?: NodeJS.Platform | undefined;
  getFeature: (featureId: string) => Promise<FeatureDetail>;
  getFeatureStatus: (featureId: string) => Promise<FeatureStatusReport>;
  getRepository: (repositoryId: string) => Promise<Repository>;
  getSettings: () => Promise<AppSettings>;
  getChangeSet: (repositoryId: string, branch: string) => Promise<ChangeSet>;
  /** Runs `read` on the repo's mirror once it is synced from the repo's current remote. */
  readMirror: <Result>(
    repositoryId: string,
    read: (mirrorPath: string) => Promise<Result>,
  ) => Promise<Result>;
  /** The branch's tip on the repo's remote, or null when it has none. Network, read-only. */
  readRemoteBranchSha: (repositoryId: string, branch: string) => Promise<string | null>;
  /**
   * Holds the repo's mirror lock, makes a worktree at `startSha` in `<data dir>/worktrees/<id>`,
   * runs `work` and removes the worktree whatever `work` did, unless `keep` says to keep it for the
   * result `work` returned (a conflict `work` recorded with `recordConflict`). A throw always removes it.
   */
  inWorktree: <Result>(
    repositoryId: string,
    worktree: {
      id: string;
      startSha: string;
      committer: WorktreeCommitter;
      keep?: (result: Result) => boolean;
    },
    work: (session: WorktreeSession) => Promise<Result>,
  ) => Promise<Result>;
  /**
   * Holds the repo's mirror lock and runs `work` in a conflict's kept worktree, once it is checked
   * to be a worktree directly in `<data dir>/worktrees`. Never removes it.
   */
  inKeptWorktree: <Result>(
    conflict: Pick<ActionConflict, "repositoryId" | "worktreePath">,
    work: (session: WorktreeSession) => Promise<Result>,
  ) => Promise<Result>;
  /**
   * Records a part's conflict, open, for the running action, keeping its worktree past the run.
   * With `continues`, that earlier open conflict closes `continued` in the same write and its
   * action settles once none of its parts is open. The new conflict lives in the continue's own
   * private worktree; the earlier one's worktree is then removed with `removeClosedConflictWorktree`.
   */
  recordConflict: (conflict: NewKeptConflict, continues?: ConflictReference) => Promise<void>;
  /** The action's conflicts still open, oldest first. */
  listOpenConflicts: (actionId: string) => Promise<ActionConflict[]>;
  /** An action as stored, e.g. to tell whether a conflict's run has stopped. */
  getAction: (actionId: string) => Promise<Action>;
  /** The id of a running continue of that conflict, if one is running. */
  runningContinueOf: (actionId: string, repositoryId: string) => Promise<string | undefined>;
  /**
   * Removes a closed conflict's worktree, at the path its record stores (never the caller's), e.g.
   * the one a continue took over before stopping on its own conflict. Refuses while the record, or
   * any other open record, keeps that worktree.
   */
  removeClosedConflictWorktree: (conflict: ConflictReference) => Promise<void>;
  /**
   * After a continue pushed: closes the conflict `continued` by `continuedBy`, settles its action
   * once none of its parts is open, then removes the kept worktree (a failed removal goes to the
   * next sweep).
   */
  finishContinuedConflict: (conflict: ConflictReference, continuedBy: string) => Promise<void>;
  /**
   * Pushes a branch exactly as the confirmed plan's guard judged it: fast-forward only for a branch
   * the plan fast-forwards, a leased rewrite otherwise. Inside `inWorktree`, which holds the lock.
   * `push.mirrorPath` must be the mirror of `push.repositoryId`, or nothing is pushed.
   */
  pushPlannedBranch: (plan: ActionPlan, push: PlannedPush) => Promise<FastForwardPushResult>;
  /** The rewrite path only: refuses a branch the plan fast-forwards, before any git. */
  pushRewrittenBranch: (plan: ActionPlan, push: PlannedPush) => Promise<PushBranchResult>;
  /**
   * Removes worktrees no running action owns, left behind by a crash. Never fails the caller.
   * Never call it inside `inWorktree` or `inKeptWorktree`: it takes the mirror lock, which isn't
   * reentrant, so it would wait on itself.
   */
  sweepOrphanWorktrees: (currentActionId: string) => Promise<void>;
  /** A client on the repo profile's own token. */
  githubClient: (repositoryId: string) => Promise<GitHubClient>;
  /** Stores a PR as a sync would, so the matrix shows it before the next sync. */
  recordPullRequest: (
    repositoryId: string,
    pull: GitHubPullRequest,
  ) => Promise<PullRequest | undefined>;
  /**
   * Tracks a pushed copy branch and links it as the feature's `env-copy`, with strong evidence;
   * not linked when the user placed it elsewhere or unlinked it since it was pushed.
   */
  recordTrackerCopy: (copy: TrackerCopy) => Promise<TrackerCopyLink>;
  /**
   * Tracks a copy's new head after the action's fast-forward push, keeping its fork point and first
   * seen, so its status reads the push without waiting for a sync. Only while the tracked head is
   * still `fromSha`; false when something else moved it, which the next sync then reads.
   */
  recordCopyHead: (copy: CopyHeadMove) => Promise<boolean>;
  /**
   * Tracks a rebased branch's new head after the action's leased force-push, deciding its fork
   * point as a sync would for a rewrite, so its stack flag clears without waiting for a sync. Only
   * while the tracked head is still `fromSha`; false when something else moved it.
   */
  recordRebasedHead: (move: BranchHeadMove) => Promise<boolean>;
  /** The repo's GitHub settings as the last sync stored them (merge methods, auto-delete). */
  getRepositorySyncStatus: (repositoryId: string) => Promise<RepositorySyncStatus | undefined>;
  /** An error as plans, outcomes and agents may show it: no local path, no git output. */
  describeFailure: (error: unknown) => string;
  /** The repo's stale branches (docs/04 §1), as `listCleanup` lists them. */
  listCleanup: (repositoryId: string) => Promise<CleanupItem[]>;
  /** Every open kept conflict in the repo, of any action. */
  listRepositoryOpenConflicts: (repositoryId: string) => Promise<ActionConflict[]>;
  /**
   * Deletes one branch of the running action's stored plan, as `guarded-delete` allows only for the
   * user's own confirmed `delete-branches` plan, on the repo's own mirror and remote, under its
   * lock. On `deleted` the tracked branch is marked deleted (members kept) and the branch and SHA
   * join the action's `prePushShas`.
   */
  deletePlannedBranch: (
    actionId: string,
    deletion: BranchDeletion,
  ) => Promise<PlannedDeletionResult>;
  /**
   * Re-creates a deleted branch of the running action's stored `restore-branch` plan, as
   * `guarded-delete` allows, under the mirror lock. On `restored` the branch is tracked again at
   * that SHA, as a sync would track it, and joins the action's `prePushShas` (absent before).
   */
  restoreDeletedBranch: (actionId: string, restore: BranchRestore) => Promise<PlannedRestoreResult>;
}

/**
 * The remote's answer, with `recordFailure` when the remote did change but the store write after
 * it failed: still `deleted` or `restored`, never a failure.
 */
export type PlannedDeletionResult = DeleteRemoteBranchResult & { recordFailure?: string };
export type PlannedRestoreResult = RestoreRemoteBranchResult & { recordFailure?: string };

/** One branch a delete executor asks for; the service adds the mirror, remote and environment. */
export interface BranchDeletion {
  repositoryId: string;
  branch: string;
  /** The step's lease: the tip the plan showed. */
  expectedSha: string;
}

/** One branch a restore executor asks for; the service adds the mirror, remote and environment. */
export interface BranchRestore {
  repositoryId: string;
  branch: string;
  sha: string;
}
