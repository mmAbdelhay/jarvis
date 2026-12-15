import type { ActionPlan, ForcePushGuardResult } from "@jarvis/core/tracker";

import { platformOf } from "../mirror/commit-reads.js";
import {
  type FastForwardPushResult,
  pushBranch,
  type PushBranchResult,
  pushFastForward,
} from "../mirror/mirror-push.js";

/** One branch an executor pushes, from a worktree session of its repo's mirror. */
export interface PlannedPush {
  repositoryId: string;
  branch: string;
  mirrorPath: string;
  /** The commit to push, e.g. the worktree's HEAD. */
  sourceSha: string;
  baseEnvironment?: NodeJS.ProcessEnv | undefined;
  /** The repo's remote, which the service sets: the mirror's one remote URL must be exactly it. */
  remoteUrl?: string | undefined;
  /** Jarvis: the host OS from the entry point, for the push's timed git runs. */
  platform?: NodeJS.Platform | undefined;
}

/** The push isn't the one the confirmed plan's guard judged, so nothing is pushed. */
export class UnguardedPushError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnguardedPushError";
  }
}

/** The plan's guard entry for the branch, which the push must follow exactly. */
const guardEntryFor = (plan: ActionPlan, push: PlannedPush): ForcePushGuardResult => {
  const entry = plan.guard.find(
    ({ repositoryId, branch }) => repositoryId === push.repositoryId && branch === push.branch,
  );
  if (entry === undefined) {
    throw new UnguardedPushError(
      `The plan's force-push guard didn't judge ${push.branch}; nothing was pushed.`,
    );
  }
  if (entry.verdict === "refused") {
    throw new UnguardedPushError(
      `The plan's force-push guard refused ${push.branch}; nothing was pushed.`,
    );
  }
  return entry;
};

/**
 * The rewrite path: `--force-with-lease` at the guard's lease. Refuses, before any git, a branch
 * the plan only fast-forwards, so a fast-forward can never turn into a rewrite.
 */
export const pushRewrittenBranch = async (
  plan: ActionPlan,
  push: PlannedPush,
): Promise<PushBranchResult> => {
  const entry = guardEntryFor(plan, push);
  if (entry.fastForward === true) {
    throw new UnguardedPushError(
      `The plan only fast-forwards ${push.branch}, so it can't be pushed as a rewrite; nothing was pushed.`,
    );
  }
  return pushBranch({
    mirrorPath: push.mirrorPath,
    sourceSha: push.sourceSha,
    branch: push.branch,
    expectedSha: entry.leaseSha,
    baseEnvironment: push.baseEnvironment,
    remoteUrl: push.remoteUrl,
    ...platformOf(push),
  });
};

/** Pushes as the plan's guard judged the branch: `pushFastForward` for a fast-forward, else a rewrite. */
export const pushPlannedBranch = async (
  plan: ActionPlan,
  push: PlannedPush,
): Promise<FastForwardPushResult> => {
  const entry = guardEntryFor(plan, push);
  if (entry.fastForward !== true) {
    return pushRewrittenBranch(plan, push);
  }
  if (entry.leaseSha === null) {
    throw new UnguardedPushError(
      `The plan fast-forwards ${push.branch} without a lease; nothing was pushed.`,
    );
  }
  return pushFastForward({
    mirrorPath: push.mirrorPath,
    sourceSha: push.sourceSha,
    branch: push.branch,
    expectedSha: entry.leaseSha,
    baseEnvironment: push.baseEnvironment,
    remoteUrl: push.remoteUrl,
    ...platformOf(push),
  });
};
