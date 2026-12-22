import { z } from "zod";

import type {
  ActionOutcome,
  ActionPlan,
  ActionStep,
  ChangeSet,
  FeatureDetail,
  Repository,
  StackNode,
} from "@jarvis/core/tracker";

import {
  ConflictError,
  NotFoundError,
  ServiceClosedError,
  SettingsValidationError,
} from "@jarvis/core/tracker";
import { isAncestor, mergeBases, platformOf } from "../mirror/commit-reads.js";
import { readMirrorBranchSha } from "../mirror/mirror-git.js";
import {
  AmendedParentCommitError,
  ChildHasMergesError,
  NoOwnCommitsError,
  OldParentTipError,
  OwnCommitBelowOldParentTipError,
  readOldParentTip,
  rebaseOnto,
  UpstreamNotAncestorError,
} from "../mirror/mirror-rebase.js";
import { listCommitsBetween } from "../mirror/mirror-worktree.js";
import { type StackRebaseFacts, stackRebaseRange } from "../mirror/stack-rebase-range.js";
import { objectIdSchema } from "@jarvis/core/tracker";

import { ActionFailedWithOutcome } from "./action-failure.js";
import type { ActionTools } from "./action-tools.js";
import type {
  ActionExecuteContext,
  ActionExecutor,
  ActionPlanContext,
  ActionPlanDraft,
} from "./executors.js";
import { listCommits, plural, short } from "./send-to-environment.js";
import { actionWorktreeId } from "./worktree-sweep.js";

// --- What a confirmed plan carries to the run -------------------------------------------------

const rebaseDataSchema = z.strictObject({
  featureId: z.string().min(1),
  repositoryId: z.string().min(1),
  branch: z.string().min(1),
  /** The node's head: the worktree's start and the push's lease. */
  headSha: objectIdSchema,
  /** The last commit left out: the node's commits above it are replayed. */
  upstream: objectIdSchema,
  newBase: objectIdSchema,
  newBaseBranch: z.string().min(1),
  /** How many commits the plan listed to replay. */
  replayed: z.number().int().positive(),
});

type RebaseData = z.infer<typeof rebaseDataSchema>;

// --- Planning ----------------------------------------------------------------------------------

/** The `main` a stack node's chain reaches, through its parents. Pure. */
export const stackMainOf = (
  members: FeatureDetail["members"],
  repositoryId: string,
  branch: string,
): string | undefined => {
  const inRepository = members.filter((member) => member.repositoryId === repositoryId);
  const seen = new Set<string>();
  let current: string | null = branch;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const member = inRepository.find((each) => each.branchName === current);
    if (member === undefined) {
      return undefined;
    }
    if (member.role === "main") {
      return member.branchName;
    }
    current = member.parentBranch;
  }
  return undefined;
};

/**
 * The node's commits that copy a rewritten parent commit: same patch-id, another SHA. Merge
 * resolutions don't count, as in docs/04 §6. Pure.
 */
export const staleParentCopies = (
  node: Pick<ChangeSet, "commits">,
  parent: Pick<ChangeSet, "commits">,
  rewrittenParentShas: readonly string[],
): string[] => {
  const rewritten = new Set(rewrittenParentShas);
  const parentShas = new Set(parent.commits.map(({ sha }) => sha));
  const patchIds = new Set(
    parent.commits.flatMap((each) =>
      rewritten.has(each.sha) && each.origin === "commit" && each.patchId !== null
        ? [each.patchId]
        : [],
    ),
  );
  return node.commits
    .filter(
      (each) =>
        each.origin === "commit" &&
        each.patchId !== null &&
        patchIds.has(each.patchId) &&
        !parentShas.has(each.sha),
    )
    .map(({ sha }) => sha);
};

/** What the plan rebases onto, and why. */
interface RebaseBasis {
  facts: StackRebaseFacts;
  newBaseBranch: string;
  reason: string;
}

const mirrorSha = (tools: ActionTools, repositoryId: string, branch: string) =>
  tools.readMirror(repositoryId, (path) => readMirrorBranchSha(path, branch));

/** A refusal of the plan, worded with what the old parent tip check found. */
const describeOldTipRefusal = (error: unknown): string | undefined => {
  if (error instanceof OldParentTipError) {
    return "the commit it was built on in its old parent can't be told";
  }
  if (error instanceof OwnCommitBelowOldParentTipError) {
    return `commits of its own sit among the old parent commits (${error.shas.map(short).join(", ")}), and a rebase would drop them`;
  }
  if (error instanceof AmendedParentCommitError) {
    return `it holds parent commits the parent since amended (${error.shas.map(short).join(", ")}), which a rebase would replay as its own`;
  }
  return undefined;
};

const squashedBasis = async (
  feature: FeatureDetail,
  repository: Repository,
  node: StackNode,
  headSha: string,
  pullRequestNumber: number,
  tools: ActionTools,
): Promise<RebaseBasis> => {
  const merged = feature.pullRequests.find(
    (pull) => pull.repositoryId === repository.id && pull.number === pullRequestNumber,
  );
  if (merged === undefined) {
    throw new ConflictError(
      `${repository.label}: ${node.branchName}'s parent PR #${pullRequestNumber} isn't stored; sync and plan again.`,
    );
  }
  const newBaseSha = await mirrorSha(tools, repository.id, merged.baseRef);
  if (newBaseSha === null) {
    throw new ConflictError(
      `${repository.label}: ${merged.baseRef}, where PR #${pullRequestNumber} merged, isn't in the mirror; sync and plan again.`,
    );
  }
  // The new base must hold the squash, or the replayed commits would land without the parent's work.
  const mergeCommit = merged.mergeCommitSha;
  const holdsSquash =
    mergeCommit !== null &&
    (await tools
      .readMirror(repository.id, (path) =>
        isAncestor(path, mergeCommit, newBaseSha, platformOf(tools)),
      )
      .catch((error: unknown) => {
        if (error instanceof ServiceClosedError) {
          throw error;
        }
        return false;
      }));
  if (!holdsSquash) {
    throw new ConflictError(
      `${repository.label}: ${merged.baseRef} doesn't hold PR #${pullRequestNumber}'s merge commit${mergeCommit === null ? "" : ` ${short(mergeCommit)}`}; sync and plan again.`,
    );
  }
  // Where the node left the parent: the PR head itself, or, for a node cut before the parent's last
  // commits, the newest PR commit it holds. One answer or none.
  const bases = await tools
    .readMirror(repository.id, (path) =>
      mergeBases(path, headSha, merged.headSha, platformOf(tools)),
    )
    .catch((error: unknown) => {
      if (error instanceof ServiceClosedError) {
        throw error;
      }
      return [];
    });
  const [leftParentAt] = bases;
  if (bases.length !== 1 || leftParentAt === undefined) {
    throw new ConflictError(
      `${repository.label}: where ${node.branchName} left PR #${pullRequestNumber}'s commits can't be told; rebase it by hand.`,
    );
  }
  return {
    facts: {
      reason: "parent-squashed",
      nodeHeadSha: headSha,
      // The range's upstream: everything up to it is in the squash.
      mergedParentHeadSha: leftParentAt,
      newBaseSha,
    },
    newBaseBranch: merged.baseRef,
    reason: `its parent ${node.parentBranch ?? merged.headRef} was merged into ${merged.baseRef} by squash or rebase (PR #${pullRequestNumber}), so it still holds the old parent commits`,
  };
};

const movedBasis = async (
  feature: FeatureDetail,
  repository: Repository,
  node: StackNode,
  changeSet: ChangeSet,
  rewrittenParentShas: readonly string[],
  tools: ActionTools,
): Promise<RebaseBasis> => {
  const { label, id: repositoryId } = repository;
  const parentBranch = node.parentBranch;
  const main = stackMainOf(feature.members, repositoryId, node.branchName);
  if (parentBranch === null || main === undefined) {
    throw new ConflictError(`${label}: ${node.branchName}'s place in the stack can't be told.`);
  }
  const [parentChangeSet, parentHeadSha, mainSha] = await Promise.all([
    tools.getChangeSet(repositoryId, parentBranch),
    mirrorSha(tools, repositoryId, parentBranch),
    mirrorSha(tools, repositoryId, main),
  ]);
  if (parentHeadSha === null || mainSha === null) {
    throw new ConflictError(
      `${label}: ${parentHeadSha === null ? parentBranch : main} isn't in the mirror; sync and plan again.`,
    );
  }
  if (parentChangeSet.headSha !== parentHeadSha) {
    throw new ConflictError(
      `${label}: ${parentBranch} moved since its last tracking; sync and plan again.`,
    );
  }
  const staleCopyShas = staleParentCopies(changeSet, parentChangeSet, rewrittenParentShas);
  let oldParentTipSha: string;
  try {
    oldParentTipSha = await tools.readMirror(repositoryId, (mirrorPath) =>
      readOldParentTip({
        ...platformOf(tools),
        mirrorPath,
        headSha: changeSet.headSha,
        parentHeadSha,
        mainSha,
        staleCopyShas,
      }),
    );
  } catch (error) {
    const refusal = describeOldTipRefusal(error);
    if (refusal === undefined) {
      throw error;
    }
    throw new ConflictError(`${label}: ${node.branchName} can't be rebased: ${refusal}.`);
  }
  return {
    facts: {
      reason: "parent-moved",
      nodeHeadSha: changeSet.headSha,
      parentHeadSha,
      oldParentTipSha,
    },
    newBaseBranch: parentBranch,
    reason: `its parent ${parentBranch} was rewritten, so it sits on old copies of ${plural(staleCopyShas.length, "parent commit")}`,
  };
};

const planRebaseOf = async ({
  target,
  repository,
  tools,
}: ActionPlanContext): Promise<ActionPlanDraft> => {
  if (target.featureId === undefined) {
    throw new SettingsValidationError("target.feature", "Name the feature of the stack child");
  }
  // The service already asks a branch for its repo; checked here too, as this kind needs both.
  if (target.branch === undefined || repository === undefined) {
    throw new SettingsValidationError(
      "target.branch",
      "Name the stack child to rebase and its repo",
    );
  }
  const branch = target.branch;
  const { id: repositoryId, label } = repository;
  const [feature, report] = await Promise.all([
    tools.getFeature(target.featureId),
    tools.getFeatureStatus(target.featureId),
  ]);
  const node = report.stackTrees
    .find((tree) => tree.repositoryId === repositoryId)
    ?.nodes.find((each) => each.branchName === branch);
  if (node === undefined) {
    throw new ConflictError(`${label}: ${branch} isn't a stack node of ${feature.id}.`);
  }
  if (node.abandoned) {
    throw new ConflictError(`${label}: ${branch} was deleted; there's nothing to rebase.`);
  }
  // Unread, the flag can't be told: e.g. a branch fetched since its last tracking.
  if (node.unreadable !== undefined) {
    throw new ConflictError(
      `${label}: ${node.unreadable.branchName}'s change set couldn't be read (${node.unreadable.detail}); sync and plan again.`,
    );
  }
  const needsRebase = node.needsRebase;
  if (needsRebase === null) {
    throw new ConflictError(
      `${label}: ${branch} isn't flagged for a rebase (only a parent squashed or rewritten is).`,
    );
  }
  const [changeSet, headSha] = await Promise.all([
    tools.getChangeSet(repositoryId, branch),
    mirrorSha(tools, repositoryId, branch),
  ]);
  if (headSha === null || changeSet.headSha !== headSha) {
    throw new ConflictError(
      `${label}: ${branch} moved since its last tracking; sync and plan again.`,
    );
  }
  const basis =
    needsRebase.reason === "parent-squashed"
      ? await squashedBasis(
          feature,
          repository,
          node,
          headSha,
          needsRebase.pullRequestNumber,
          tools,
        )
      : await movedBasis(
          feature,
          repository,
          node,
          changeSet,
          needsRebase.missingParentCommits.map(({ sha }) => sha),
          tools,
        );
  let range: { upstream: string; newBase: string };
  try {
    range = stackRebaseRange(basis.facts);
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    throw new ConflictError(
      `${label}: ${branch} can't be rebased: ${tools.describeFailure(error)}`,
    );
  }
  if (range.upstream === headSha) {
    throw new ConflictError(
      `${label}: ${branch} has no commits of its own above its old parent, so there is nothing to rebase.`,
    );
  }
  const { replayed, dropped } = await tools.readMirror(repositoryId, async (path) => ({
    replayed: await listCommitsBetween(path, range.upstream, headSha, platformOf(tools)),
    dropped: await listCommitsBetween(path, range.newBase, range.upstream, platformOf(tools)),
  }));
  // Without --rebase-merges a merge would be flattened into what it brought in.
  const merges = replayed.filter(({ parents }) => parents.length > 1);
  if (merges.length > 0) {
    throw new ConflictError(
      `${label}: ${branch} holds ${plural(merges.length, "merge commit")} (${listCommits(merges)}), which a rebase would flatten; rebase it by hand.`,
    );
  }
  if (replayed.length === 0) {
    throw new ConflictError(
      `${label}: ${branch} has no commits of its own above its old parent, so there is nothing to rebase.`,
    );
  }
  const child = { repositoryId, branch };
  const droppedLine =
    dropped.length === 0
      ? ""
      : ` Left out, as ${basis.newBaseBranch} holds them in another form: ${listCommits(dropped)}.`;
  const steps: ActionStep[] = [
    {
      kind: "note",
      ...child,
      note: "reason",
      detail: `${label}: ${branch} needs a rebase: ${basis.reason}.`,
    },
    {
      kind: "rebase",
      ...child,
      detail: `${label}: rebase ${branch} onto ${basis.newBaseBranch} at ${short(range.newBase)} in a private worktree, replaying ${plural(replayed.length, "commit")} above ${short(range.upstream)}, oldest first: ${listCommits(replayed)}.${droppedLine}`,
    },
    {
      kind: "push",
      ...child,
      detail: `${label}: force-push ${branch} with a lease at ${short(headSha)}; its old head is kept in the activity log to restore it.`,
    },
  ];
  if (node.pullRequest !== null) {
    steps.push({
      kind: "note",
      ...child,
      detail: `${label}: PR #${node.pullRequest.number} stays open and gets the rebased commits.`,
    });
    // The squashed parent's branch is merged: the PR still names it until a retarget.
    if (needsRebase.reason === "parent-squashed" && node.parentBranch !== null) {
      steps.push({
        kind: "note",
        ...child,
        detail: `${label}: PR #${node.pullRequest.number} still targets ${node.parentBranch}; the next "Merge next" retargets it to ${basis.newBaseBranch}.`,
      });
    }
  }
  const data: RebaseData = {
    featureId: feature.id,
    repositoryId,
    branch,
    headSha,
    upstream: range.upstream,
    newBase: range.newBase,
    newBaseBranch: basis.newBaseBranch,
    replayed: replayed.length,
  };
  return {
    steps,
    repositoryIds: [repositoryId],
    expectedConflicts: [],
    dependsOn: [child, { repositoryId, branch: basis.newBaseBranch }],
    rewrites: [child],
    executorData: data,
  };
};

/** `planRebaseOf`, with a failure it didn't word itself (e.g. git's) cleaned for agents. */
const planRebase = async (context: ActionPlanContext): Promise<ActionPlanDraft> => {
  try {
    return await planRebaseOf(context);
  } catch (error) {
    if (
      error instanceof ConflictError ||
      error instanceof SettingsValidationError ||
      error instanceof NotFoundError ||
      error instanceof ServiceClosedError
    ) {
      throw error;
    }
    const label = context.repository?.label ?? "The repo";
    throw new ConflictError(
      `${label}: the rebase couldn't be planned: ${context.tools.describeFailure(error)}`,
    );
  }
};

// --- Running -----------------------------------------------------------------------------------

type RebaseRun =
  | { kind: "conflict"; files: string[] }
  | { kind: "lease-failed" }
  | { kind: "rejected" }
  | { kind: "pushed"; headSha: string; picked: number };

/** A refusal `rebaseOnto` makes before rebasing anything, in fixed words; undefined for others. */
const describeRebaseRefusal = (error: unknown): string | undefined => {
  if (error instanceof NoOwnCommitsError) {
    return "it has no commits of its own to replay";
  }
  if (error instanceof ChildHasMergesError) {
    return "it holds merge commits a rebase would flatten";
  }
  if (error instanceof UpstreamNotAncestorError) {
    return "the old parent commit isn't in it any more";
  }
  return undefined;
};

const trackRebasedHead = async (
  tools: ActionTools,
  label: string,
  move: { repositoryId: string; branch: string; fromSha: string; headSha: string },
): Promise<string[]> => {
  const later = "the next sync tracks its new head";
  try {
    return (await tools.recordRebasedHead(move))
      ? []
      : [`${label}: ${move.branch} moved in the tracker since the plan; ${later}.`];
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    return [
      `${label}: couldn't track ${move.branch}'s new head (${tools.describeFailure(error)}); ${later}.`,
    ];
  }
};

const fail = (summary: string, line: string): never => {
  throw new ActionFailedWithOutcome(`${summary} ${line}`, { summary, details: [line] });
};

const executeRebase = async (
  plan: ActionPlan,
  context: ActionExecuteContext,
): Promise<ActionOutcome> => {
  const parsed = rebaseDataSchema.safeParse(plan.executorData);
  if (!parsed.success) {
    throw new Error("The plan doesn't hold a readable rebase; make a new plan.");
  }
  const data = parsed.data;
  const { tools } = context;
  const repository = await tools.getRepository(data.repositoryId);
  const { label } = repository;
  const summary = `Rebasing ${data.branch} of ${data.featureId}'s stack failed.`;
  const account = plan.accounts.find(({ repositoryId }) => repositoryId === data.repositoryId);
  if (account === undefined) {
    return fail(summary, `${label}: failed: the plan names no account for this repo.`);
  }
  const lease = plan.preconditions.find(
    (precondition) =>
      precondition.repositoryId === data.repositoryId && precondition.branch === data.branch,
  )?.sha;
  if (lease !== data.headSha) {
    return fail(
      summary,
      `${label}: failed: ${data.branch} moved while the plan was made; make a new plan.`,
    );
  }
  await tools.sweepOrphanWorktrees(context.actionId);
  const committer = { name: account.commitName, email: account.commitEmail };
  let result: RebaseRun;
  try {
    // Never kept: a rebase conflict stops cleanly and removes the worktree (spec 020 decision 4).
    result = await tools.inWorktree(
      repository.id,
      {
        id: actionWorktreeId(context.actionId, repository.id),
        startSha: data.headSha,
        committer,
      },
      async ({ mirrorPath, worktreePath, baseEnvironment }): Promise<RebaseRun> => {
        const rebased = await rebaseOnto({
          ...platformOf(tools),
          mirrorPath,
          worktreePath,
          headSha: data.headSha,
          newBase: data.newBase,
          upstream: data.upstream,
          committerName: committer.name,
          committerEmail: committer.email,
        });
        if (rebased.conflict) {
          return { kind: "conflict", files: rebased.files };
        }
        // The guard entry the user saw decides the push: leased at the planned head, never a refused branch.
        const pushed = await tools.pushRewrittenBranch(plan, {
          repositoryId: repository.id,
          branch: data.branch,
          mirrorPath,
          sourceSha: rebased.newSha,
          baseEnvironment,
        });
        if (pushed.kind === "pushed") {
          return { kind: "pushed", headSha: rebased.newSha, picked: rebased.picked };
        }
        return pushed.kind === "lease-failed" ? { kind: "lease-failed" } : { kind: "rejected" };
      },
    );
  } catch (error) {
    const refusal = describeRebaseRefusal(error);
    if (refusal === undefined) {
      throw error;
    }
    return fail(
      summary,
      `${label}: failed: ${data.branch} can't be rebased: ${refusal}; nothing was pushed.`,
    );
  }
  if (result.kind === "conflict") {
    return fail(
      summary,
      `${label}: stopped: rebasing ${data.branch} onto ${data.newBaseBranch} conflicts in ${result.files.join(", ")}; nothing was pushed and the worktree was removed. Rebase it by hand.`,
    );
  }
  if (result.kind === "lease-failed") {
    return fail(
      summary,
      `${label}: failed: ${data.branch} moved on the remote since the plan was made; nothing was pushed. Sync and make a new plan.`,
    );
  }
  if (result.kind === "rejected") {
    return fail(
      summary,
      `${label}: failed: the remote refused the push of ${data.branch}; nothing was pushed.`,
    );
  }
  return {
    summary: `Rebased ${data.branch} of ${data.featureId}'s stack onto ${data.newBaseBranch}.`,
    details: [
      `${label}: rebased ${data.branch} onto ${data.newBaseBranch} at ${short(data.newBase)} (${plural(result.picked, "commit")} replayed) and pushed it with a lease: ${short(data.headSha)} → ${short(result.headSha)}. Its old head was ${data.headSha}; push that back to restore it.`,
      ...(await trackRebasedHead(tools, label, {
        repositoryId: repository.id,
        branch: data.branch,
        fromSha: data.headSha,
        headSha: result.headSha,
      })),
    ],
  };
};

/**
 * Rebase stack child (docs/05 "Merge next in stack", docs/04 §6): a node flagged `parent-squashed`
 * or `parent-moved` is rebased onto its new base in a private worktree and force-pushed with a
 * lease at its planned head, under the full force-push guard. A conflict stops cleanly: nothing is
 * pushed and the worktree is removed (spec 020 decision 4).
 */
export const rebaseStackChildExecutor: ActionExecutor = {
  plan: planRebase,
  execute: executeRebase,
};
