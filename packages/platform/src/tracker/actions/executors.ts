import type {
  ActionExpectedConflict,
  ActionKind,
  ActionOutcome,
  ActionPlan,
  ActionStep,
  Repository,
  ResolvedActionTarget,
} from "@jarvis/core/tracker";

import type { ActionTools } from "./action-tools.js";
import { continueConflictExecutor } from "./continue-conflict.js";
import { deleteBranchesExecutor } from "./delete-branches.js";
import { mergeStackNextExecutor } from "./merge-stack-next.js";
import { rebaseStackChildExecutor } from "./rebase-stack-child.js";
import { restoreBranchExecutor } from "./restore-branch.js";
import { sendToEnvironmentExecutor } from "./send-to-environment.js";
import { syncCopyExecutor } from "./sync-copy.js";

/** A branch a plan depends on or rewrites. */
export interface ActionBranch {
  repositoryId: string;
  branch: string;
}

/** What a kind's planner sees: the target with its references resolved. */
export interface ActionPlanContext {
  target: ResolvedActionTarget;
  /** The target's repo, when it names one. */
  repository: Repository | undefined;
  now: Date;
  tools: ActionTools;
}

/**
 * What a kind's planner returns. The service reads the SHAs of `dependsOn` and runs the force-push
 * guard over `rewrites`; a planner only reads, through `tools`, and never writes to git or GitHub.
 */
export interface ActionPlanDraft {
  steps: ActionStep[];
  /** Every repo the plan acts on; each one's account is listed in the plan. */
  repositoryIds: string[];
  expectedConflicts: ActionExpectedConflict[];
  /** Branches whose SHAs, recorded now, must be unchanged when the plan runs. */
  dependsOn: ActionBranch[];
  /**
   * Branches the plan pushes; each must also be in `dependsOn`, for its lease. A new branch is one
   * whose recorded SHA is null: its push expects it absent, and the guard has no teammate to check.
   */
  rewrites: ActionBranch[];
  /**
   * Branches the plan pushes fast-forward only, never in `rewrites`: each must exist and be in
   * `dependsOn`, for the lease, and its push step is marked `fastForward`. The guard still refuses
   * environment and protected branches but has no teammate check, as nothing is rewritten. The
   * executor pushes with `pushFastForward`, which refuses a new tip that doesn't contain the old.
   */
  fastForwards?: ActionBranch[];
  /** Stored with the plan and handed back to `execute` as `plan.executorData`. */
  executorData?: unknown;
}

export interface ActionExecuteContext {
  now: () => Date;
  actionId: string;
  tools: ActionTools;
}

/** One action kind: how it plans and how it runs a confirmed plan. */
export interface ActionExecutor {
  plan: (context: ActionPlanContext) => Promise<ActionPlanDraft>;
  /**
   * Throws to fail the action; the message goes to the activity log, cleaned of local paths and git
   * output. Throw `ActionFailedWithOutcome` (`action-failure`) to fail it and still say what was done.
   * A run that recorded a conflict with `tools.recordConflict` stops in `conflict`, however it ends.
   */
  execute: (plan: ActionPlan, context: ActionExecuteContext) => Promise<ActionOutcome>;
  /**
   * Why the plan can no longer run for a reason the branch SHAs don't show (e.g. a kept worktree
   * changed since planning), or undefined. Asked with the branches at confirmation and approval.
   */
  staleReason?: (plan: ActionPlan, tools: ActionTools) => Promise<string | undefined>;
}

export type ActionExecutorRegistry = ReadonlyMap<string, ActionExecutor>;

/** The test kind: plans note steps and runs by recording success. No git, no GitHub, nothing written. */
export const testNoopExecutor: ActionExecutor = {
  plan: ({ target, repository }) => {
    const steps: ActionStep[] = [{ kind: "note", detail: "A test action: nothing will change." }];
    const dependsOn: ActionBranch[] = [];
    if (repository !== undefined && target.branch !== undefined) {
      steps.push({
        kind: "note",
        repositoryId: repository.id,
        branch: target.branch,
        detail: `Would read ${repository.label}:${target.branch}, and stop if it moves before running.`,
      });
      dependsOn.push({ repositoryId: repository.id, branch: target.branch });
    }
    return Promise.resolve({
      steps,
      repositoryIds: repository === undefined ? [] : [repository.id],
      expectedConflicts: [],
      dependsOn,
      rewrites: [],
    });
  },
  execute: () =>
    Promise.resolve({ summary: "The test action ran; nothing was changed.", details: [] }),
};

/**
 * What the app registers; never a test-only kind, which tests inject through
 * `testing.actionExecutors`.
 */
export const productionActionExecutors = (): Map<ActionKind, ActionExecutor> =>
  new Map<ActionKind, ActionExecutor>([
    ["send-to-environment", sendToEnvironmentExecutor],
    ["continue-conflict", continueConflictExecutor],
    ["sync-copy", syncCopyExecutor],
    ["merge-stack-next", mergeStackNextExecutor],
    ["rebase-stack-child", rebaseStackChildExecutor],
    ["delete-branches", deleteBranchesExecutor],
    ["restore-branch", restoreBranchExecutor],
  ]);
