import type { Action, ActionPlan, ActionStep } from "@jarvis/core/tracker";

import { platformOf } from "../mirror/commit-reads.js";
import {
  deleteRemoteBranch,
  type DeleteRemoteBranchResult,
  restoreRemoteBranch,
  type RestoreRemoteBranchResult,
} from "../mirror/mirror-delete.js";

import { DELETE_BRANCHES_KIND, RESTORE_BRANCH_KIND } from "@jarvis/core/tracker";

// Only these kinds reach the raw functions.
export { DELETE_BRANCHES_KIND, RESTORE_BRANCH_KIND };

/** One branch an executor deletes from its repo's remote, pinned to the plan's SHA. */
export interface PlannedDeletion {
  repositoryId: string;
  branch: string;
  mirrorPath: string;
  /** The repo's remote: the mirror's one remote URL must be exactly it. */
  remoteUrl: string;
  /** The tip the plan showed: the delete's lease. */
  expectedSha: string;
  baseEnvironment?: NodeJS.ProcessEnv | undefined;
  /** Jarvis: the host OS from the entry point, for the push's timed git runs. */
  platform?: NodeJS.Platform | undefined;
}

/** One deleted branch an executor re-creates at the commit a delete kept. */
export interface PlannedRestore {
  repositoryId: string;
  branch: string;
  mirrorPath: string;
  /** The repo's remote: the mirror's one remote URL must be exactly it. */
  remoteUrl: string;
  sha: string;
  baseEnvironment?: NodeJS.ProcessEnv | undefined;
  /** Jarvis: the host OS from the entry point, for the push's timed git runs. */
  platform?: NodeJS.Platform | undefined;
}

/** A delete or restore the confirmed plan doesn't hold, or not the user's own, so nothing is pushed. */
export class UserOnlyActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserOnlyActionError";
  }
}

// Deleting is the user's own click only (spec 021, decision 1): no agent request, confirmation or
// self-approval reaches the remote, and only a branch and SHA the confirmed plan lists.
const assertUsersOwnRun = (
  plan: ActionPlan,
  action: Action,
  kind: string,
  branch: string,
  listed: (step: ActionStep) => boolean,
): void => {
  const planKind: string = plan.kind;
  const usersOwn =
    planKind === kind &&
    action.kind === plan.kind &&
    action.planId === plan.planId &&
    plan.state === "confirmed" &&
    !plan.refused &&
    action.state === "running" &&
    plan.requestedBy.type === "user" &&
    action.requestedBy.type === "user" &&
    action.confirmedBy.type === "user" &&
    action.approvedBy === "user";
  if (!usersOwn) {
    throw new UserOnlyActionError(
      `Only the user's own confirmed request can delete or restore ${branch}; nothing was pushed.`,
    );
  }
  if (!plan.steps.some(listed)) {
    throw new UserOnlyActionError(
      `The confirmed plan doesn't list ${branch} at that commit; nothing was pushed.`,
    );
  }
};

/**
 * `deleteRemoteBranch` for a running `delete-branches` action the user asked for and confirmed,
 * whose plan has a `delete-branch` step for the repo and branch leased at `expectedSha`.
 * Holds no lock itself.
 * The service must pass the repo's own mirror path and remote URL, never the executor's, as `#checkedPush` does.
 */
export const deletePlannedBranch = async (
  plan: ActionPlan,
  action: Action,
  deletion: PlannedDeletion,
): Promise<DeleteRemoteBranchResult> => {
  assertUsersOwnRun(
    plan,
    action,
    DELETE_BRANCHES_KIND,
    deletion.branch,
    (step) =>
      step.kind === "delete-branch" &&
      step.repositoryId === deletion.repositoryId &&
      step.branch === deletion.branch &&
      step.leaseSha === deletion.expectedSha,
  );
  return deleteRemoteBranch({
    mirrorPath: deletion.mirrorPath,
    remoteUrl: deletion.remoteUrl,
    branch: deletion.branch,
    expectedSha: deletion.expectedSha,
    baseEnvironment: deletion.baseEnvironment,
    ...platformOf(deletion),
  });
};

/**
 * `restoreRemoteBranch` for a running `restore-branch` action the user asked for and confirmed,
 * whose plan has a `create-branch` step for the repo and branch at `sha`. Holds no lock itself.
 * The service must pass the repo's own mirror path and remote URL, never the executor's, as `#checkedPush` does.
 */
export const restoreDeletedBranch = async (
  plan: ActionPlan,
  action: Action,
  restore: PlannedRestore,
): Promise<RestoreRemoteBranchResult> => {
  assertUsersOwnRun(
    plan,
    action,
    RESTORE_BRANCH_KIND,
    restore.branch,
    (step) =>
      step.kind === "create-branch" &&
      step.repositoryId === restore.repositoryId &&
      step.branch === restore.branch &&
      step.sha === restore.sha,
  );
  return restoreRemoteBranch({
    mirrorPath: restore.mirrorPath,
    remoteUrl: restore.remoteUrl,
    branch: restore.branch,
    sha: restore.sha,
    baseEnvironment: restore.baseEnvironment,
    ...platformOf(restore),
  });
};
