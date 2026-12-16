import { z } from "zod";

import { type ActionOutcome, type ActionPlan, manualRestoreCommand } from "@jarvis/core/tracker";

import { ConflictError, SettingsValidationError } from "@jarvis/core/tracker";
import {
  hasDeletedBranchRef,
  MissingRestoreRefError,
  PushTransportError,
} from "../mirror/mirror-delete.js";
import { UnknownPushOutcomeError } from "../mirror/mirror-push.js";
import { objectIdSchema } from "@jarvis/core/tracker";

import type { PlannedRestoreResult } from "./action-tools.js";
import type {
  ActionExecuteContext,
  ActionExecutor,
  ActionPlanContext,
  ActionPlanDraft,
} from "./executors.js";
import { UserOnlyActionError } from "./guarded-delete.js";
import { short } from "./send-to-environment.js";

const restoreDataSchema = z.strictObject({
  repositoryId: z.string().min(1),
  branch: z.string().min(1),
  sha: objectIdSchema,
});

// The command fetches the commit first, so it works only while GitHub (or the clone) still has it.
const BY_HAND =
  "To restore it by hand, if GitHub still has the commit (or your clone does, then the push alone), run in a clone:";

const planRestore = async ({
  target,
  repository,
  tools,
}: ActionPlanContext): Promise<ActionPlanDraft> => {
  const { branch, sha } = target;
  if (repository === undefined || branch === undefined || sha === undefined) {
    throw new SettingsValidationError(
      "target",
      "Name the repository, the branch and the SHA to restore",
    );
  }
  const kept = await tools.readMirror(repository.id, (mirrorPath) =>
    hasDeletedBranchRef(mirrorPath, branch, sha),
  );
  if (!kept) {
    throw new ConflictError(
      `The mirror no longer keeps ${branch} at ${short(sha)} (it was cloned again since the delete), so the app can't restore it. ${BY_HAND} ${manualRestoreCommand(branch, sha)}`,
    );
  }
  if ((await tools.readRemoteBranchSha(repository.id, branch)) !== null) {
    throw new ConflictError(
      `${repository.label} has a branch named ${branch} again, so restoring would overwrite it; nothing was planned.`,
    );
  }
  return {
    steps: [
      {
        kind: "create-branch",
        repositoryId: repository.id,
        branch,
        sha,
        detail: `Re-create ${branch} at ${short(sha)}, the commit it was deleted at, only while no branch has that name.`,
      },
    ],
    repositoryIds: [repository.id],
    expectedConflicts: [],
    dependsOn: [],
    rewrites: [],
    executorData: { repositoryId: repository.id, branch, sha },
  };
};

const executeRestore = async (
  plan: ActionPlan,
  { actionId, tools }: ActionExecuteContext,
): Promise<ActionOutcome> => {
  const parsed = restoreDataSchema.safeParse(plan.executorData);
  if (!parsed.success) {
    throw new Error("The plan's restore data can't be read, so nothing was restored.");
  }
  const { repositoryId, branch, sha } = parsed.data;
  const { label } = await tools.getRepository(repositoryId);
  const fail = (summary: string): never => {
    throw new Error(summary);
  };
  let result: PlannedRestoreResult;
  try {
    result = await tools.restoreDeletedBranch(actionId, { repositoryId, branch, sha });
  } catch (error) {
    if (error instanceof MissingRestoreRefError) {
      return fail(
        `${label}: the mirror no longer keeps ${branch} at ${short(sha)}; nothing was restored. ${BY_HAND} ${manualRestoreCommand(branch, sha)}`,
      );
    }
    // Only the push itself may have reached the remote; anything before it sent nothing.
    if (error instanceof PushTransportError || error instanceof UnknownPushOutcomeError) {
      return fail(
        `${label}: the restore of ${branch}'s outcome is unknown (${tools.describeFailure(error)}); check the remote before trying again.`,
      );
    }
    if (error instanceof UserOnlyActionError) {
      throw error;
    }
    return fail(
      `${label}: the restore of ${branch} failed; nothing was restored: ${tools.describeFailure(error)}`,
    );
  }
  switch (result.kind) {
    case "restored":
      return {
        summary: `${label}: restored ${branch} at ${short(sha)}.`,
        details: [
          result.recordFailure === undefined
            ? `${label}: re-created ${branch} at ${sha}; it is tracked again.`
            : `${label}: re-created ${branch} at ${sha}, but the store couldn't record it (${result.recordFailure}); the next sync tracks it.`,
        ],
      };
    case "name-taken":
      return fail(
        `${label}: a branch named ${branch} was created since the plan, so nothing was restored or overwritten.`,
      );
    case "rejected":
      return fail(`${label}: the remote refused to re-create ${branch} (${result.reason}).`);
    default:
      return fail(
        `${label}: the restore of ${branch}'s outcome is unknown; check the remote before trying again.`,
      );
  }
};

/** `restore-branch` (spec 021, decision 4): the user's own click only. */
export const restoreBranchExecutor: ActionExecutor = {
  plan: planRestore,
  execute: executeRestore,
};
