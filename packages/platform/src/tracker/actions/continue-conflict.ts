import { z } from "zod";

import type { ActionOutcome, ActionPlan, ActionStep, Repository } from "@jarvis/core/tracker";

import { ConflictError, ServiceClosedError, SettingsValidationError } from "@jarvis/core/tracker";
import { isAncestor, platformOf } from "../mirror/commit-reads.js";
import { readMirrorBranchSha } from "../mirror/mirror-git.js";
import {
  cherryPickCommits,
  commitResolution,
  hasSequencer,
  type KeptWorktreeState,
  listCommitsBetween,
  type PickedCommit,
  type RangeCommit,
  readCommitTree,
  readKeptWorktreeState,
  readWorktreeFingerprint,
  type SkippedCommit,
  writeIndexTree,
} from "../mirror/mirror-worktree.js";
import { type ActionConflict, KEPT_TO_CONTINUE } from "../settings/action-conflicts.js";
import { objectIdSchema } from "@jarvis/core/tracker";

import { ActionFailedWithOutcome } from "./action-failure.js";
import type { ActionTools } from "./action-tools.js";
import type {
  ActionBranch,
  ActionExecuteContext,
  ActionExecutor,
  ActionPlanContext,
  ActionPlanDraft,
} from "./executors.js";
import {
  type ConflictDetails,
  conflictDetailsSchema,
  describeKeptConflict,
  recordKeptConflict,
  trackPushedCopy,
} from "./kept-conflict.js";
import {
  describeLinkRefusal,
  describeOpened,
  describePicks,
  listCommits,
  openAndRecordPullRequest,
  plural,
  short,
} from "./send-to-environment.js";
import { actionWorktreeId } from "./worktree-sweep.js";

// --- What a confirmed plan carries to the run -------------------------------------------------

/**
 * Everything a continue pushes is pinned here by SHA (spec 019 review): the run builds the
 * resolution from `tree` on `head` and never reads the kept worktree's index or messages again.
 */
const continueDataSchema = z.strictObject({
  /** The action whose conflict this continues, and the repo of that part. */
  actionId: z.string().min(1),
  repositoryId: z.string().min(1),
  /** The kept worktree as planned: a confirmation or approval after it changed expires the plan. */
  worktreeFingerprint: z.string().min(1),
  /** `commit-pick`: the resolution is staged, the pick in progress. `committed`: done by hand. */
  resolution: z.enum(["commit-pick", "committed"]),
  /** The kept worktree's HEAD at planning: the resolution's parent, or the hand-made commit. */
  head: objectIdSchema,
  /** The resolved tree: the staged index (`commit-pick`), or the hand-made commit's tree. */
  tree: objectIdSchema,
});

type ContinueData = z.infer<typeof continueDataSchema>;

// --- Pure rules --------------------------------------------------------------------------------

export type ResolutionJudgement =
  | { resolved: true; resolution: ContinueData["resolution"] }
  | { resolved: false; reason: string };

/** What `judgeResolution` reads besides the worktree's state. */
export interface ResolutionReading {
  /** A multi-commit cherry-pick, revert or rebase left sequencer state there. */
  sequencer: boolean;
  /** The copy's base (its tip, or the environment SHA it was made from) is an ancestor of HEAD. */
  headDescendsFromBase: boolean;
  /** `worktreeHead..HEAD`, oldest first. */
  commitsSinceConflict: readonly RangeCommit[];
}

const describeRange = (commits: readonly RangeCommit[]): string =>
  commits
    .map(
      ({ sha, subject, parents }) =>
        `${short(sha)} ${subject}${parents.length > 1 ? " (a merge)" : ""}`,
    )
    .join("; ");

/**
 * Whether a kept conflict can be continued, and how. Nothing unmerged, unstaged or left by a
 * sequencer; then either the conflicted pick still in progress, on the HEAD the conflict left, with
 * its resolution staged, or exactly one ordinary commit made by hand on that HEAD. Either way HEAD
 * must build on the copy's base. Untracked files are ignored: nothing commits them. Pure.
 */
export const judgeResolution = (
  conflict: Pick<ActionConflict, "conflictSha" | "worktreeHead">,
  state: KeptWorktreeState,
  reading: ResolutionReading,
): ResolutionJudgement => {
  const refuse = (reason: string): ResolutionJudgement => ({ resolved: false, reason });
  if (reading.sequencer) {
    return refuse("a multi-commit cherry-pick, revert or rebase is in progress there");
  }
  if (state.unmergedFiles.length > 0) {
    return refuse(
      `still unmerged: ${state.unmergedFiles.join(", ")}; resolve them and stage them (git add)`,
    );
  }
  if (state.unstagedFiles.length > 0) {
    return refuse(
      `changes not staged: ${state.unstagedFiles.join(", ")}; stage them (git add) or undo them`,
    );
  }
  if (!reading.headDescendsFromBase) {
    return refuse("its HEAD no longer builds on the copy; abort this conflict and start again");
  }
  if (state.pickingSha !== null) {
    if (state.pickingSha !== conflict.conflictSha) {
      return refuse(`another cherry-pick (${short(state.pickingSha)}) is in progress there`);
    }
    return state.head === conflict.worktreeHead
      ? { resolved: true, resolution: "commit-pick" }
      : refuse(
          `its HEAD moved since the conflict (${short(conflict.worktreeHead)} → ${short(state.head)}); abort this conflict and start again`,
        );
  }
  if (state.hasStagedChanges) {
    return refuse("changes are staged but no cherry-pick is in progress; commit them or undo them");
  }
  if (state.head === conflict.worktreeHead) {
    return refuse(
      `the pick of ${short(conflict.conflictSha)} is neither in progress nor committed; abort this conflict and start again`,
    );
  }
  const [only, ...more] = reading.commitsSinceConflict;
  if (
    only === undefined ||
    more.length > 0 ||
    only.sha !== state.head ||
    only.parents.length !== 1 ||
    only.parents[0] !== conflict.worktreeHead
  ) {
    return refuse(
      `only the one resolution commit may follow the conflict, and it has ${plural(reading.commitsSinceConflict.length, "commit")}: ${describeRange(reading.commitsSinceConflict)}`,
    );
  }
  return { resolved: true, resolution: "committed" };
};

// --- Planning ----------------------------------------------------------------------------------

/** The one open conflict the target names, by repo or the action's only one, once its run stopped. */
const findConflict = async (
  tools: ActionTools,
  actionId: string,
  repository: Repository | undefined,
): Promise<ActionConflict> => {
  const action = await tools.getAction(actionId);
  if (action.state === "running") {
    throw new ConflictError(
      `Action ${actionId} is still running; its conflicts can be continued once it stops.`,
    );
  }
  const open = await tools.listOpenConflicts(actionId);
  if (repository !== undefined) {
    const found = open.find(({ repositoryId }) => repositoryId === repository.id);
    if (found === undefined) {
      throw new ConflictError(
        `Action ${actionId} has no open conflict in ${repository.label} to continue.`,
      );
    }
    return found;
  }
  const [only] = open;
  if (only === undefined) {
    throw new ConflictError(`Action ${actionId} has no open conflict to continue.`);
  }
  if (open.length > 1) {
    throw new SettingsValidationError(
      "target.repository",
      `Action ${actionId} has ${open.length} open conflicts; name the repo to continue`,
    );
  }
  return only;
};

const readDetails = (conflict: ActionConflict): ConflictDetails => {
  const parsed = conflictDetailsSchema.safeParse(conflict.details);
  if (!parsed.success) {
    throw new ConflictError(
      `The conflict of action ${conflict.actionId} doesn't hold what a continue needs; abort it and start again.`,
    );
  }
  return parsed.data;
};

interface KeptReading {
  state: KeptWorktreeState;
  reading: ResolutionReading;
  tree: string;
  headTree: string;
  fingerprint: string;
  environmentSha: string | null;
  copySha: string | null;
}

/** Reads the kept worktree for a plan; whatever fails is told without paths or git output. */
const readKeptWorktree = async (
  tools: ActionTools,
  conflict: ActionConflict,
  label: string,
): Promise<KeptReading> => {
  const base = conflict.copySha ?? conflict.environmentSha;
  try {
    return await tools.inKeptWorktree(conflict, async ({ mirrorPath, worktreePath }) => {
      const where = { mirrorPath, worktreePath, ...platformOf(tools) };
      const sequencer = await hasSequencer(where);
      const state = await readKeptWorktreeState(where);
      const headTree = await readCommitTree(mirrorPath, state.head, platformOf(tools));
      // The staged resolution, pinned by its tree; unmerged files can't be written, nor are needed.
      const tree =
        state.pickingSha !== null && state.unmergedFiles.length === 0
          ? await writeIndexTree(where)
          : headTree;
      return {
        state,
        reading: {
          sequencer,
          headDescendsFromBase: await isAncestor(mirrorPath, base, state.head, platformOf(tools)),
          commitsSinceConflict:
            state.head === conflict.worktreeHead
              ? []
              : await listCommitsBetween(
                  mirrorPath,
                  conflict.worktreeHead,
                  state.head,
                  platformOf(tools),
                ),
        },
        tree,
        headTree,
        // Read last: what the plan pins is what the worktree held when it was read.
        fingerprint: await readWorktreeFingerprint(where),
        environmentSha: await readMirrorBranchSha(mirrorPath, conflict.environmentBranch),
        copySha: await readMirrorBranchSha(mirrorPath, conflict.copyBranch),
      };
    });
  } catch (error) {
    if (error instanceof ServiceClosedError || error instanceof ConflictError) {
      throw error;
    }
    throw new ConflictError(
      `${label}: the conflict's worktree can't be read (${tools.describeFailure(error)}); abort it.`,
    );
  }
};

const planContinue = async ({
  target,
  repository: named,
  tools,
}: ActionPlanContext): Promise<ActionPlanDraft> => {
  if (target.actionId === undefined) {
    throw new SettingsValidationError(
      "target.action",
      "Name the action whose conflict to continue",
    );
  }
  const conflict = await findConflict(tools, target.actionId, named);
  const running = await tools.runningContinueOf(conflict.actionId, conflict.repositoryId);
  if (running !== undefined) {
    throw new ConflictError(
      `A continue of action ${conflict.actionId}'s conflict is running (action ${running}); wait for it to finish.`,
    );
  }
  const details = readDetails(conflict);
  const repository = named ?? (await tools.getRepository(conflict.repositoryId));
  const { label } = repository;
  const read = await readKeptWorktree(tools, conflict, label);
  const judged = judgeResolution(conflict, read.state, read.reading);
  if (!judged.resolved) {
    throw new ConflictError(`${label}: the conflict isn't resolved yet: ${judged.reason}.`);
  }
  // The copy must be as the conflict recorded it: the push's lease builds on it.
  if (read.copySha !== conflict.copySha) {
    throw new ConflictError(
      `${label}: ${conflict.copyBranch} changed since the conflict; abort this conflict and start again.`,
    );
  }
  if (conflict.copySha === null) {
    const remoteSha = await tools.readRemoteBranchSha(repository.id, conflict.copyBranch);
    if (remoteSha !== null) {
      throw new ConflictError(
        `${label}: the copy branch ${conflict.copyBranch} appeared on the remote since the conflict; abort this conflict.`,
      );
    }
  }

  const copy: ActionBranch = { repositoryId: repository.id, branch: conflict.copyBranch };
  const environment: ActionBranch = {
    repositoryId: repository.id,
    branch: conflict.environmentBranch,
  };
  const remaining = conflict.remainingPicks;
  const steps: ActionStep[] = [
    {
      kind: "note",
      ...copy,
      note: "reason",
      detail: `${label}: continues action ${conflict.actionId}, stopped cherry-picking ${short(conflict.conflictSha)} onto ${conflict.copyBranch} (conflict in ${conflict.conflictingFiles.join(", ")}).`,
    },
  ];
  // A new copy's PR goes into the environment branch: if it moved, say so (a sync copy's PR exists).
  if (conflict.copySha === null && read.environmentSha !== conflict.environmentSha) {
    steps.push({
      kind: "note",
      ...environment,
      note: "warning",
      detail: `${label}: ${conflict.environmentBranch} moved since the conflict; the PR may show conflicts.`,
    });
  }
  if (judged.resolution === "committed") {
    steps.push({
      kind: "note",
      ...copy,
      detail: `${label}: keep the resolution committed by hand in the worktree: ${describeRange(read.reading.commitsSinceConflict)}.`,
    });
  } else if (read.tree === read.headTree) {
    steps.push({
      kind: "note",
      ...copy,
      detail: `${label}: the staged resolution changes nothing, so the pick of ${short(conflict.conflictSha)} is skipped.`,
    });
  } else {
    steps.push({
      kind: "cherry-pick",
      ...copy,
      detail: `${label}: commit the pick of ${short(conflict.conflictSha)} as resolved and staged (tree ${short(read.tree)}), with its -x trailer and original author.`,
    });
  }
  if (remaining.length > 0) {
    steps.push({
      kind: "cherry-pick",
      ...copy,
      detail: `${label}: cherry-pick -x the ${plural(remaining.length, "commit")} left onto ${conflict.copyBranch}, oldest first: ${listCommits(remaining)}.`,
    });
  }
  steps.push(
    conflict.copySha === null
      ? {
          kind: "push",
          ...copy,
          detail: `${label}: push ${conflict.copyBranch} as a new branch; the push expects it to be absent.`,
        }
      : {
          kind: "push",
          ...copy,
          fastForward: true,
          detail: `${label}: push ${conflict.copyBranch} fast-forward from ${short(conflict.copySha)}; the push expects it there.`,
        },
  );
  if (details.openPullRequest === null) {
    steps.push({
      kind: "open-pr",
      ...copy,
      detail: `${label}: open a PR ${conflict.copyBranch} → ${conflict.environmentBranch}, "${details.title}".`,
    });
  } else {
    steps.push({
      kind: "note",
      ...copy,
      detail: `${label}: PR #${details.openPullRequest} ${conflict.copyBranch} → ${conflict.environmentBranch} stays open; the push adds the commits to it.`,
    });
  }
  if (details.kind === "send") {
    steps.push({
      kind: "note",
      ...copy,
      detail: `${label}: link ${conflict.copyBranch} to ${conflict.featureId} as its ${conflict.environment} copy (env-copy of ${conflict.sourceBranch}).`,
    });
  }
  const data: ContinueData = {
    actionId: conflict.actionId,
    repositoryId: repository.id,
    worktreeFingerprint: read.fingerprint,
    resolution: judged.resolution,
    head: read.state.head,
    tree: read.tree,
  };
  return {
    steps,
    repositoryIds: [repository.id],
    expectedConflicts: [],
    // A sync copy's PR already exists, so its environment branch doesn't matter to the plan.
    dependsOn: conflict.copySha === null ? [environment, copy] : [copy],
    rewrites: conflict.copySha === null ? [copy] : [],
    fastForwards: conflict.copySha === null ? [] : [copy],
    executorData: data,
  };
};

// --- Running -----------------------------------------------------------------------------------

const readData = (plan: ActionPlan): ContinueData => {
  const parsed = continueDataSchema.safeParse(plan.executorData);
  if (!parsed.success) {
    throw new Error("The plan doesn't hold a readable continue; make a new plan.");
  }
  return parsed.data;
};

const openConflictOf = async (
  tools: ActionTools,
  data: ContinueData,
): Promise<ActionConflict | undefined> =>
  (await tools.listOpenConflicts(data.actionId)).find(
    ({ repositoryId }) => repositoryId === data.repositoryId,
  );

const CHANGED_SINCE_PLAN =
  "The conflict's worktree changed since the plan was made; make a new plan.";

const SEQUENCER_IN_PROGRESS =
  "A multi-commit cherry-pick, revert or rebase is in progress in the conflict's worktree; finish or quit it, then make a new plan.";

type Resolution =
  | { kind: "sequencer" }
  | { kind: "closed" }
  | { kind: "ready"; sha: string; picked: PickedCommit[]; skipped: SkippedCommit[] };

type ContinueRun =
  | { kind: "conflict"; sha: string; files: string[] }
  | { kind: "nothing-left" }
  | { kind: "lease-failed" | "rejected" | "not-fast-forward" }
  | { kind: "pushed"; headSha: string; picked: PickedCommit[]; skipped: SkippedCommit[] };

const failedPush = (label: string, copyBranch: string, kind: ContinueRun["kind"]): string => {
  const why =
    kind === "lease-failed"
      ? `${copyBranch} changed on the remote since the plan was made`
      : kind === "not-fast-forward"
        ? `the new ${copyBranch} doesn't build on its current tip`
        : `the remote refused the push of ${copyBranch}`;
  return `${label}: failed: ${why}; nothing was pushed. The conflict stays open with its worktree as it was: continue it again or abort it.`;
};

const executeContinue = async (
  plan: ActionPlan,
  context: ActionExecuteContext,
): Promise<ActionOutcome> => {
  const { tools } = context;
  const data = readData(plan);
  const conflict = await openConflictOf(tools, data);
  if (conflict === undefined) {
    throw new Error(
      `Action ${data.actionId}'s conflict is no longer open (continued or aborted); nothing was done.`,
    );
  }
  const details = readDetails(conflict);
  const repository = await tools.getRepository(conflict.repositoryId);
  const { label } = repository;
  const account = plan.accounts.find(({ repositoryId }) => repositoryId === repository.id);
  if (account === undefined) {
    throw new Error(`${label}: the plan names no account for this repo.`);
  }
  const committer = { name: account.commitName, email: account.commitEmail };
  const reference = {
    actionId: conflict.actionId,
    repositoryId: conflict.repositoryId,
    worktreePath: conflict.worktreePath,
  };

  // The resolution commit, from the pinned tree and HEAD only: nothing staged or written in the
  // kept worktree since the plan can change it.
  const resolution = await tools.inKeptWorktree(
    conflict,
    async ({ mirrorPath, worktreePath }): Promise<Resolution> => {
      // Asked again under the lock: a continue or an abort may have closed it meanwhile.
      if (
        !(await tools.listOpenConflicts(conflict.actionId)).some(
          ({ repositoryId }) => repositoryId === conflict.repositoryId,
        )
      ) {
        return { kind: "closed" };
      }
      if (await hasSequencer({ ...platformOf(tools), mirrorPath, worktreePath })) {
        return { kind: "sequencer" };
      }
      if (data.resolution === "committed") {
        if ((await readCommitTree(mirrorPath, data.head, platformOf(tools))) !== data.tree) {
          throw new Error(CHANGED_SINCE_PLAN);
        }
        return {
          kind: "ready",
          sha: data.head,
          picked: [{ sourceSha: conflict.conflictSha, newSha: data.head }],
          skipped: [],
        };
      }
      if ((await readCommitTree(mirrorPath, data.head, platformOf(tools))) === data.tree) {
        return {
          kind: "ready",
          sha: data.head,
          picked: [],
          skipped: [{ sha: conflict.conflictSha, reason: "empty" }],
        };
      }
      const sha = await commitResolution({
        ...platformOf(tools),
        mirrorPath,
        tree: data.tree,
        parent: data.head,
        pickedSha: conflict.conflictSha,
        committerName: committer.name,
        committerEmail: committer.email,
      });
      return {
        kind: "ready",
        sha,
        picked: [{ sourceSha: conflict.conflictSha, newSha: sha }],
        skipped: [],
      };
    },
  );
  if (resolution.kind === "closed") {
    throw new Error(
      `Action ${data.actionId}'s conflict closed while this continue waited (continued or aborted); nothing was done.`,
    );
  }
  if (resolution.kind === "sequencer") {
    throw new Error(SEQUENCER_IN_PROGRESS);
  }

  // The picks left run in a private worktree of this action's own, never in the person's.
  const result = await tools.inWorktree(
    repository.id,
    {
      id: actionWorktreeId(context.actionId, repository.id),
      startSha: resolution.sha,
      committer,
      keep: (run: ContinueRun) => run.kind === "conflict",
    },
    async (session): Promise<ContinueRun> => {
      const picks = await cherryPickCommits({
        ...platformOf(tools),
        mirrorPath: session.mirrorPath,
        worktreePath: session.worktreePath,
        shas: conflict.remainingPicks.map(({ sha }) => sha),
        committerName: committer.name,
        committerEmail: committer.email,
        keepConflict: true,
      });
      if (picks.conflict) {
        // This action's own conflict, in this worktree; the earlier one closes `continued`.
        await recordKeptConflict({
          tools,
          actionId: context.actionId,
          session,
          repositoryId: conflict.repositoryId,
          featureId: conflict.featureId,
          environment: conflict.environment,
          environmentBranch: conflict.environmentBranch,
          environmentSha: conflict.environmentSha,
          copyBranch: conflict.copyBranch,
          copySha: conflict.copySha,
          sourceBranch: conflict.sourceBranch,
          conflictSha: picks.sha,
          files: picks.files,
          picks: conflict.remainingPicks,
          details,
          continues: reference,
        });
        return { kind: "conflict", sha: picks.sha, files: picks.files };
      }
      // The SHA this run computed, never a HEAD read back.
      const head = picks.picked.at(-1)?.newSha ?? resolution.sha;
      if (head === (conflict.copySha ?? conflict.environmentSha)) {
        return { kind: "nothing-left" };
      }
      // Through the plan's guard entry: a new branch with an absent lease, or a fast-forward.
      const pushed = await tools.pushPlannedBranch(plan, {
        repositoryId: conflict.repositoryId,
        branch: conflict.copyBranch,
        mirrorPath: session.mirrorPath,
        sourceSha: head,
        baseEnvironment: session.baseEnvironment,
      });
      return pushed.kind === "pushed"
        ? {
            kind: "pushed",
            headSha: head,
            picked: [...resolution.picked, ...picks.picked],
            skipped: [...resolution.skipped, ...picks.skipped],
          }
        : { kind: pushed.kind };
    },
  );

  const summary = `Continuing action ${conflict.actionId} in ${label}`;
  if (result.kind === "conflict") {
    // The earlier conflict is closed; its worktree goes, this action's own is kept.
    await tools.removeClosedConflictWorktree(reference).catch(() => undefined);
    return {
      summary: `${summary} stopped on another conflict${KEPT_TO_CONTINUE}`,
      details: [describeKeptConflict(label, result.sha, conflict.copyBranch, result.files)],
    };
  }
  if (result.kind === "nothing-left") {
    throw new Error(
      `${label}: nothing to push: every pick is already on ${conflict.copyBranch}'s base; abort the conflict.`,
    );
  }
  if (result.kind !== "pushed") {
    const line = failedPush(label, conflict.copyBranch, result.kind);
    throw new ActionFailedWithOutcome(`${summary} failed. ${line}`, {
      summary: `${summary} failed; the conflict stays open.`,
      details: [line],
    });
  }

  const lines = [
    `${label}: pushed ${conflict.copyBranch} (${describePicks(result.picked, result.skipped)}).`,
  ];
  // Pushed: the conflict is done with, whatever the link and the PR do next.
  await tools.finishContinuedConflict(reference, context.actionId);
  if (details.kind === "send") {
    try {
      const link = await tools.recordTrackerCopy({
        featureId: conflict.featureId,
        repositoryId: conflict.repositoryId,
        branch: conflict.copyBranch,
        headSha: result.headSha,
        environmentBranch: conflict.environmentBranch,
        environmentSha: conflict.environmentSha,
        environment: conflict.environment,
        sourceBranch: conflict.sourceBranch,
        detail: `Copy of ${conflict.sourceBranch} made by the tracker for ${conflict.environment}`,
      });
      lines.push(...describeLinkRefusal(label, conflict.copyBranch, conflict.featureId, link));
    } catch (error) {
      if (error instanceof ServiceClosedError) {
        throw error;
      }
      lines.push(
        `${label}: couldn't link ${conflict.copyBranch} to ${conflict.featureId} yet (${tools.describeFailure(error)}); the next sync groups it.`,
      );
    }
  } else if (conflict.copySha !== null) {
    // A sync's copy was tracked before; its fast-forward moves the tracked head on.
    lines.push(
      ...(await trackPushedCopy(tools, label, {
        repositoryId: conflict.repositoryId,
        branch: conflict.copyBranch,
        fromSha: conflict.copySha,
        headSha: result.headSha,
      })),
    );
  }
  if (details.openPullRequest !== null) {
    lines.push(
      `${label}: PR #${details.openPullRequest} ${conflict.copyBranch} → ${conflict.environmentBranch} has the new commits.`,
    );
    return { summary: `${summary}: done.`, details: lines };
  }
  try {
    const opened = await openAndRecordPullRequest(tools, repository, {
      title: details.title,
      body: details.body,
      head: conflict.copyBranch,
      base: conflict.environmentBranch,
    });
    lines.push(describeOpened(label, opened, conflict.copyBranch, conflict.environmentBranch));
    return { summary: `${summary}: done.`, details: lines };
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    const line = `${label}: failed: ${conflict.copyBranch} is pushed, but opening its PR failed: ${tools.describeFailure(error)} The branch stays on GitHub; open its PR there.`;
    lines.push(line);
    throw new ActionFailedWithOutcome(`${summary} failed. ${line}`, {
      summary: `${summary} failed after the push.`,
      details: lines,
    });
  }
};

/** Why a confirmed continue can't run: its conflict closed, or its worktree changed since. */
const continueStaleReason = async (
  plan: ActionPlan,
  tools: ActionTools,
): Promise<string | undefined> => {
  const data = readData(plan);
  const conflict = await openConflictOf(tools, data);
  if (conflict === undefined) {
    return `Action ${data.actionId}'s conflict is no longer open (continued or aborted).`;
  }
  const now = await tools
    .inKeptWorktree(conflict, async ({ mirrorPath, worktreePath }) =>
      (await hasSequencer({ ...platformOf(tools), mirrorPath, worktreePath }))
        ? SEQUENCER_IN_PROGRESS
        : readWorktreeFingerprint({ ...platformOf(tools), mirrorPath, worktreePath }),
    )
    .catch(() => undefined);
  if (now === SEQUENCER_IN_PROGRESS) {
    return now;
  }
  return now === data.worktreeFingerprint ? undefined : CHANGED_SINCE_PLAN;
};

/** The conflict a confirmed continue plan finishes, or undefined for any other plan. Pure. */
export const continuedConflictOf = (
  plan: Pick<ActionPlan, "kind" | "executorData">,
): { actionId: string; repositoryId: string } | undefined => {
  if (plan.kind !== "continue-conflict") {
    return undefined;
  }
  const parsed = continueDataSchema.safeParse(plan.executorData);
  return parsed.success
    ? { actionId: parsed.data.actionId, repositoryId: parsed.data.repositoryId }
    : undefined;
};

/**
 * Continue (docs/05 "Send to environment" step 3): after a kept conflict is resolved in its
 * worktree, commits the pinned resolution, picks what's left in a private worktree, pushes the
 * SHA it computed and opens or notes the PR, as its own plan.
 */
export const continueConflictExecutor: ActionExecutor = {
  plan: planContinue,
  execute: executeContinue,
  staleReason: continueStaleReason,
};
