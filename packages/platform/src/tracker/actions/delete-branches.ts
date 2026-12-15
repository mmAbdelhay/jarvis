import { z } from "zod";

import {
  type ActionBranchResult,
  type ActionBranchResultKind,
  type ActionOutcome,
  type ActionPlan,
  type ActionStep,
  type CleanupItem,
  type CleanupReason,
  type FeatureDetail,
  MAX_DELETE_BRANCHES,
  type Repository,
} from "@jarvis/core/tracker";

import {
  ConflictError,
  NotFoundError,
  ServiceClosedError,
  SettingsValidationError,
} from "@jarvis/core/tracker";
import type { GitHubClient } from "../github/client.js";
import { PushTransportError } from "../mirror/mirror-delete.js";
import { readMirrorBranchSha } from "../mirror/mirror-git.js";
import { UnknownPushOutcomeError } from "../mirror/mirror-push.js";
import type { ActionConflict } from "../settings/action-conflicts.js";
import { objectIdSchema } from "@jarvis/core/tracker";

import { ActionFailedWithOutcome } from "./action-failure.js";
import type { ActionTools } from "./action-tools.js";
import type {
  ActionExecuteContext,
  ActionExecutor,
  ActionPlanContext,
  ActionPlanDraft,
} from "./executors.js";
import { describeRefusal, evaluateForcePush } from "@jarvis/core/tracker";
import { UserOnlyActionError } from "./guarded-delete.js";
import { plural, short } from "./send-to-environment.js";

// --- What a confirmed plan carries to the run -------------------------------------------------

const plannedDeletionSchema = z.strictObject({
  branch: z.string().min(1),
  /** The mirror tip the plan showed: the delete's lease. */
  leaseSha: objectIdSchema,
  reasons: z.array(z.enum(["merged-everywhere", "inactive"])),
  lastAuthor: z.string().nullable(),
  idleDays: z.number().int().nullable(),
  unmergedCommits: z.number().int().nullable(),
  featureId: z.string().nullable(),
  /** "in F-0042 (active)": an active feature's member, which the screen leaves unselected. */
  activeFeatureMark: z.string().nullable(),
});

const deleteDataSchema = z.strictObject({
  repositoryId: z.string().min(1),
  /** The number the user types to confirm (decision 5): the branches the plan deletes. */
  expectedCount: z.number().int().positive(),
  branches: z.array(plannedDeletionSchema).min(1).max(MAX_DELETE_BRANCHES),
});

export type PlannedBranchDeletion = z.infer<typeof plannedDeletionSchema>;
type DeleteData = z.infer<typeof deleteDataSchema>;

/** How many branches a `delete-branches` plan deletes, for the typed confirmation; else undefined. */
export const plannedDeletionCount = (plan: Pick<ActionPlan, "kind" | "executorData">) => {
  if (plan.kind !== "delete-branches") {
    return undefined;
  }
  const parsed = deleteDataSchema.safeParse(plan.executorData);
  return parsed.success ? parsed.data.expectedCount : undefined;
};

// --- Judging each branch -----------------------------------------------------------------------

/** What the refusals read once per plan: the cleanup list, the guard's facts, conflicts, tips. */
export interface DeletionFacts {
  repository: Repository;
  cleanup: CleanupItem[];
  defaultBranch: string | undefined;
  conflicts: ActionConflict[];
  /** The cleanup items' features, by id; one gone since is left out. */
  features: Map<string, FeatureDetail>;
  /** Each asked branch's tip in the mirror; null when it isn't there. */
  tips: Map<string, string | null>;
}

export const readDeletionFacts = async (
  tools: ActionTools,
  repository: Repository,
  branches: readonly string[],
): Promise<DeletionFacts> => {
  const cleanup = await tools.listCleanup(repository.id);
  const syncStatus = await tools.getRepositorySyncStatus(repository.id);
  const conflicts = await tools.listRepositoryOpenConflicts(repository.id);
  const featureIds = [
    ...new Set(
      cleanup
        .filter((item) => branches.includes(item.branchName))
        .flatMap(({ featureId }) => (featureId === null ? [] : [featureId])),
    ),
  ];
  const found = await Promise.all(
    featureIds.map((featureId) =>
      tools.getFeature(featureId).catch((error: unknown) => {
        // Deleted since the status run: the branch is then in no feature.
        if (error instanceof NotFoundError) {
          return undefined;
        }
        throw error;
      }),
    ),
  );
  const features = new Map<string, FeatureDetail>(
    found.flatMap((feature) => (feature === undefined ? [] : [[feature.id, feature] as const])),
  );
  const tipList = await tools.readMirror(repository.id, (mirrorPath) =>
    Promise.all(branches.map((branch) => readMirrorBranchSha(mirrorPath, branch))),
  );
  return {
    repository,
    cleanup,
    defaultBranch: syncStatus?.defaultBranch,
    conflicts,
    features,
    tips: new Map(branches.map((branch, i) => [branch, tipList[i] ?? null])),
  };
};

/** One asked branch: why it is left out, or what its delete step carries. */
export type DeletionVerdict =
  | { deletable: false; refusal: string }
  | { deletable: true; deletion: PlannedBranchDeletion };

const pullList = (numbers: readonly number[]): string =>
  numbers.map((number) => `#${number}`).join(", ");

/** The force-push guard's refusals: environment, default and protected branches. Pure. */
const guardRefusal = (facts: DeletionFacts, branch: string): string | undefined => {
  const { repository } = facts;
  // A delete rewrites nothing of a teammate's, so only the refusals apply.
  const guard = evaluateForcePush({
    repositoryId: repository.id,
    branch,
    leaseSha: facts.tips.get(branch) ?? null,
    environmentBranches: repository.environments.map(({ branch: name }) => name),
    // Sync doesn't read GitHub branch protection yet, so the default branch counts as protected.
    protectedBranches: undefined,
    defaultBranch: facts.defaultBranch,
    myIdentities: [],
    commits: [],
    openPullRequests: [],
    fastForward: true,
  });
  return guard.refusals.length > 0 ? guard.refusals.map(describeRefusal).join("; ") : undefined;
};

const conflictRefusal = (facts: DeletionFacts, branch: string): string | undefined => {
  const conflict = facts.conflicts.find(
    (each) => each.copyBranch === branch || each.sourceBranch === branch,
  );
  return conflict === undefined
    ? undefined
    : `it has a kept conflict of action ${conflict.actionId}; continue or abort it first`;
};

/**
 * The refusals the store and mirror can tell again at run time, before each delete: guard
 * (environment, default, protected) and kept conflicts. GitHub's PRs are re-read on their own. Pure.
 */
export const localRefusal = (facts: DeletionFacts, branch: string): string | undefined =>
  guardRefusal(facts, branch) ?? conflictRefusal(facts, branch);

/** Decision 3's hard refusals, then the lease. Pure, on what `readDeletionFacts` read. */
export const judgeDeletion = (facts: DeletionFacts, branch: string): DeletionVerdict => {
  const refuse = (refusal: string): DeletionVerdict => ({ deletable: false, refusal });
  const { repository } = facts;
  const tip = facts.tips.get(branch) ?? null;
  const guarded = guardRefusal(facts, branch);
  if (guarded !== undefined) {
    return refuse(guarded);
  }
  const item = facts.cleanup.find((each) => each.branchName === branch);
  if (item === undefined) {
    return refuse("it isn't on the cleanup list (not merged everywhere, nor inactive)");
  }
  const feature = item.featureId === null ? undefined : facts.features.get(item.featureId);
  const isCopy = feature?.members.some(
    (member) =>
      member.repositoryId === repository.id &&
      member.branchName === branch &&
      member.role === "env-copy",
  );
  const copyPulls = (feature?.pullRequests ?? []).filter(
    (pull) =>
      pull.repositoryId === repository.id && pull.headRef === branch && pull.state === "open",
  );
  if (isCopy === true && copyPulls.length > 0) {
    return refuse(
      `it is a tracker copy with an open PR (${pullList(copyPulls.map(({ number }) => number))})`,
    );
  }
  if (item.openPullRequestNumbers.length > 0) {
    return refuse(`it has an open PR (${pullList(item.openPullRequestNumbers)})`);
  }
  if (item.openPullRequestsInto.length > 0) {
    return refuse(`it is the base of an open PR (${pullList(item.openPullRequestsInto)})`);
  }
  const conflicted = conflictRefusal(facts, branch);
  if (conflicted !== undefined) {
    return refuse(conflicted);
  }
  if (tip === null) {
    return refuse("it isn't in the mirror any more; sync, then plan again");
  }
  if (tip !== item.headSha) {
    return refuse("it moved since the cleanup list was read; sync, then plan again");
  }
  return {
    deletable: true,
    deletion: {
      branch,
      leaseSha: tip,
      reasons: item.reasons,
      lastAuthor: item.lastAuthor,
      idleDays: item.idleDays,
      unmergedCommits: item.unmergedCommits,
      featureId: item.featureId,
      activeFeatureMark:
        feature?.state === "active" && item.featureId !== null
          ? `in ${item.featureId} (active)`
          : null,
    },
  };
};

// --- Planning ----------------------------------------------------------------------------------

const REASON_WORDS: Readonly<Record<CleanupReason, string>> = {
  "merged-everywhere": "merged into every environment",
  inactive: "inactive",
};

const describeDeletion = (deletion: PlannedBranchDeletion): string => {
  const parts = [
    deletion.reasons.map((reason) => REASON_WORDS[reason]).join(" and "),
    `last author ${deletion.lastAuthor ?? "unknown"}`,
    `idle ${deletion.idleDays === null ? "unknown" : plural(deletion.idleDays, "day")}`,
  ];
  if (deletion.unmergedCommits === null) {
    parts.push("commits not in any environment unknown");
  } else if (deletion.unmergedCommits > 0) {
    parts.push(`${plural(deletion.unmergedCommits, "commit")} not in any environment`);
  }
  if (deletion.activeFeatureMark !== null) {
    parts.push(deletion.activeFeatureMark);
  } else if (deletion.featureId !== null) {
    parts.push(`in ${deletion.featureId}`);
  }
  return `Delete ${deletion.branch} at ${short(deletion.leaseSha)} (${parts.join("; ")}), only while it is still there.`;
};

const planDeletion = async ({
  target,
  repository,
  tools,
}: ActionPlanContext): Promise<ActionPlanDraft> => {
  if (repository === undefined || target.branches === undefined) {
    throw new SettingsValidationError("target", "Name the repository and the branches to delete");
  }
  const branches = [...new Set(target.branches)];
  if (branches.length > MAX_DELETE_BRANCHES) {
    throw new SettingsValidationError(
      "target.branches",
      `At most ${MAX_DELETE_BRANCHES} branches in one plan; delete the rest in another`,
    );
  }
  const facts = await readDeletionFacts(tools, repository, branches);
  const steps: ActionStep[] = [];
  const deletions: PlannedBranchDeletion[] = [];
  const refusals: string[] = [];
  for (const branch of branches) {
    const verdict = judgeDeletion(facts, branch);
    if (verdict.deletable) {
      deletions.push(verdict.deletion);
      steps.push({
        kind: "delete-branch",
        repositoryId: repository.id,
        branch,
        leaseSha: verdict.deletion.leaseSha,
        detail: describeDeletion(verdict.deletion),
      });
    } else {
      refusals.push(`${branch}: ${verdict.refusal}`);
      steps.push({
        kind: "note",
        note: "not-sent",
        repositoryId: repository.id,
        branch,
        detail: `${repository.label}: ${branch} is not deleted: ${verdict.refusal}.`,
      });
    }
  }
  if (deletions.length === 0) {
    throw new ConflictError(
      `None of the branches can be deleted in ${repository.label}. ${refusals.join(". ")}.`,
    );
  }
  const data: DeleteData = {
    repositoryId: repository.id,
    expectedCount: deletions.length,
    branches: deletions,
  };
  return {
    steps,
    repositoryIds: [repository.id],
    expectedConflicts: [],
    // Each delete is pinned to its own lease and runs on its own (decision 5), so one branch
    // moving skips it alone instead of expiring the whole plan.
    dependsOn: [],
    rewrites: [],
    executorData: data,
  };
};

// --- Running -----------------------------------------------------------------------------------

/**
 * Open PRs from or into the branch on GitHub now, re-read just before its delete (decision 3): one
 * query by `head` (`owner:branch`) and one by `base`. Any PR whose head branch has that name
 * counts, whatever its repo (a renamed one, a fork): a needless skip is safe, a delete isn't.
 */
const openPullsTouching = async (
  client: GitHubClient,
  repository: Repository,
  branch: string,
): Promise<number[]> => {
  const read = async (filter: { head: string } | { base: string }) => {
    const answer = await client.listPullRequests(repository.owner, repository.name, {
      state: "open",
      ...filter,
    });
    if (answer.notModified) {
      throw new Error("GitHub's answer about open PRs couldn't be read.");
    }
    return answer.data;
  };
  const pulls = [
    ...(await read({ head: `${repository.owner}:${branch}` })),
    ...(await read({ base: branch })),
  ];
  // Filtered again, in case a client ignored a filter: only this branch's PRs count.
  const numbers = pulls
    .filter(
      (pull) => pull.state === "open" && (pull.head.ref === branch || pull.base.ref === branch),
    )
    .map(({ number }) => number);
  return [...new Set(numbers)].sort((left, right) => left - right);
};

/** A failure before any branch was touched: nothing was deleted, and the outcome says so. */
const failedBeforeAnyDelete = (summary: string): never => {
  throw new ActionFailedWithOutcome(summary, { summary, details: [], branches: [] });
};

const executeDeletion = async (
  plan: ActionPlan,
  { actionId, tools }: ActionExecuteContext,
): Promise<ActionOutcome> => {
  const parsed = deleteDataSchema.safeParse(plan.executorData);
  if (!parsed.success) {
    throw new Error("The plan's delete data can't be read, so nothing was deleted.");
  }
  const repository = await tools.getRepository(parsed.data.repositoryId);
  const steps = plan.steps.filter(
    (step) => step.kind === "delete-branch" && step.repositoryId === repository.id,
  );
  const planned = steps.flatMap(({ branch }) => (branch === undefined ? [] : [branch]));
  // Read once, now: a branch that became an environment branch or got a kept conflict since the
  // plan is refused again below, on its own.
  const facts = await readDeletionFacts(tools, repository, planned).catch((error: unknown) => {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    return failedBeforeAnyDelete(
      `${repository.label}: the branches couldn't be checked again before deleting (${tools.describeFailure(error)}); nothing was deleted.`,
    );
  });
  const client = await tools.githubClient(repository.id).catch((error: unknown) => {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    return failedBeforeAnyDelete(
      `${repository.label}: GitHub couldn't be reached before deleting (${tools.describeFailure(error)}); nothing was deleted.`,
    );
  });
  const label = repository.label;
  const branches: ActionBranchResult[] = [];
  const details: string[] = [];
  /** One branch's result: the structured record screens read, and its line for people. */
  const record = (
    branch: string,
    sha: string,
    result: ActionBranchResultKind,
    reason: string | null,
    line: string,
  ) => {
    branches.push({ repositoryId: repository.id, branch, sha, result, reason });
    details.push(line);
  };
  const skip = (branch: string, sha: string, reason: string) => {
    record(branch, sha, "skipped", reason, `${label}: ${branch} skipped: ${reason}; not deleted.`);
  };
  for (const step of steps) {
    const { branch, leaseSha } = step;
    if (branch === undefined || leaseSha === undefined) {
      continue;
    }
    const refusal = localRefusal(facts, branch);
    if (refusal !== undefined) {
      skip(branch, leaseSha, refusal);
      continue;
    }
    let opened: number[];
    try {
      // One branch at a time: GitHub is re-read right before each delete, not once for all.
      // eslint-disable-next-line no-await-in-loop
      opened = await openPullsTouching(client, repository, branch);
    } catch (error) {
      const reason = `GitHub couldn't be asked for open PRs (${tools.describeFailure(error)})`;
      const line = `${label}: ${branch} failed: ${reason}; not deleted.`;
      record(branch, leaseSha, "failed", reason, line);
      continue;
    }
    if (opened.length > 0) {
      skip(branch, leaseSha, `PR opened since the plan (${pullList(opened)})`);
      continue;
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      const result = await tools.deletePlannedBranch(actionId, {
        repositoryId: repository.id,
        branch,
        expectedSha: leaseSha,
      });
      switch (result.kind) {
        case "deleted":
          record(
            branch,
            leaseSha,
            "deleted",
            null,
            result.recordFailure === undefined
              ? `${label}: deleted ${branch} at ${leaseSha}; it can be restored from the activity log.`
              : `${label}: deleted ${branch} at ${leaseSha}, but the store couldn't record it (${result.recordFailure}); the mirror keeps the commit for a restore.`,
          );
          break;
        case "lease-failed":
          skip(branch, leaseSha, `it moved since the plan (no longer at ${short(leaseSha)})`);
          break;
        case "already-gone":
          record(
            branch,
            leaseSha,
            "already-gone",
            "it was already gone from the remote",
            `${label}: ${branch} was already gone from the remote, not deleted by the tracker.`,
          );
          break;
        case "rejected": {
          const reason = `the remote refused the delete (${result.reason})`;
          record(branch, leaseSha, "failed", reason, `${label}: ${branch} failed: ${reason}.`);
          break;
        }
        default:
          record(
            branch,
            leaseSha,
            "unknown",
            "check the remote before trying again",
            `${label}: ${branch}: the delete's outcome is unknown; check the remote before trying again.`,
          );
      }
    } catch (error) {
      if (error instanceof UserOnlyActionError) {
        throw error;
      }
      // Only the push itself may have reached the remote; anything before it sent nothing.
      if (error instanceof UnknownPushOutcomeError || error instanceof PushTransportError) {
        const reason = `${tools.describeFailure(error)}; check the remote before trying again`;
        record(
          branch,
          leaseSha,
          "unknown",
          reason,
          `${label}: ${branch}: the delete's outcome is unknown (${tools.describeFailure(error)}); check the remote before trying again.`,
        );
      } else {
        const reason = `nothing was deleted: ${tools.describeFailure(error)}`;
        record(branch, leaseSha, "failed", reason, `${label}: ${branch} failed; ${reason}`);
      }
    }
  }
  const count = (result: ActionBranchResultKind) =>
    branches.filter((each) => each.result === result).length;
  const others = [
    count("skipped") > 0 ? `${count("skipped")} skipped` : undefined,
    count("already-gone") > 0 ? `${count("already-gone")} already gone` : undefined,
    count("failed") > 0 ? `${count("failed")} failed` : undefined,
    count("unknown") > 0 ? `${count("unknown")} with an unknown outcome` : undefined,
  ].filter((part) => part !== undefined);
  const asked = `${steps.length} ${steps.length === 1 ? "branch" : "branches"}`;
  const summary = `${label}: deleted ${count("deleted")} of ${asked}${others.length === 0 ? "" : `; ${others.join(", ")}`}.`;
  if (count("failed") + count("unknown") > 0) {
    throw new ActionFailedWithOutcome(summary, { summary, details, branches });
  }
  return { summary, details, branches };
};

/** `delete-branches` (docs/05 "Archive / clean up branches"): the user's own click only. */
export const deleteBranchesExecutor: ActionExecutor = {
  plan: planDeletion,
  execute: executeDeletion,
};
