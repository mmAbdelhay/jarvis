import { z } from "zod";

import type {
  ActionAccount,
  ActionOutcome,
  ActionPlan,
  ActionStep,
  CopyDrift,
  FeatureDetail,
  Repository,
} from "@jarvis/core/tracker";

import { ConflictError, ServiceClosedError, SettingsValidationError } from "@jarvis/core/tracker";
import { platformOf, readCommitGraph } from "../mirror/commit-reads.js";
import { readMirrorBranchSha } from "../mirror/mirror-git.js";
import {
  cherryPickCommits,
  type PickedCommit,
  type SkippedCommit,
} from "../mirror/mirror-worktree.js";
import { KEPT_TO_CONTINUE } from "../settings/action-conflicts.js";
import { objectIdSchema } from "@jarvis/core/tracker";
import { sameEnvironment } from "@jarvis/core/tracker";

import { ActionFailedWithOutcome } from "./action-failure.js";
import type { ActionTools } from "./action-tools.js";
import type {
  ActionBranch,
  ActionExecuteContext,
  ActionExecutor,
  ActionPlanContext,
  ActionPlanDraft,
} from "./executors.js";
import { describeKeptConflict, recordKeptConflict, trackPushedCopy } from "./kept-conflict.js";
import {
  describeOpened,
  describePicks,
  describeSkipped,
  listCommits,
  openAndRecordPullRequest,
  orderOldestFirst,
  plural,
  pullRequestBody,
  pullRequestTitle,
  short,
} from "./send-to-environment.js";
import { actionWorktreeId } from "./worktree-sweep.js";

// --- What a confirmed plan carries to the run -------------------------------------------------

const commitSchema = z.strictObject({ sha: objectIdSchema, subject: z.string() });

const partSchema = z.strictObject({
  repositoryId: z.string().min(1),
  copyBranch: z.string().min(1),
  /** The copy's tip the picks go on: the fast-forward's lease. */
  copySha: objectIdSchema,
  sourceBranch: z.string().min(1),
  environmentBranch: z.string().min(1),
  environmentSha: objectIdSchema,
  /** The source commits the copy lacks, oldest first. */
  commits: z.array(commitSchema).min(1),
  title: z.string().min(1),
  body: z.string(),
  /** The copy's PR still open, which the push updates; null when a new one is opened. */
  openPullRequest: z.number().int().positive().nullable(),
});

const syncDataSchema = z.strictObject({
  featureId: z.string().min(1),
  environment: z.string().min(1),
  parts: z.array(partSchema).min(1),
});

type SyncPart = z.infer<typeof partSchema>;
type SyncData = z.infer<typeof syncDataSchema>;

// --- Planning ----------------------------------------------------------------------------------

/** A repo that isn't synced, with why, worded for the plan. */
class PartRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PartRefusal";
  }
}

interface PlannedPart {
  data: SyncPart;
  steps: ActionStep[];
  dependsOn: ActionBranch[];
  fastForward: ActionBranch;
}

/** The copy's PRs into its environment branch: the open one, the latest merged and closed ones. Pure. */
export const copyPullRequests = (
  feature: Pick<FeatureDetail, "pullRequests">,
  repositoryId: string,
  copyBranch: string,
  environmentBranch: string,
): { open: number | null; merged: number | null; closed: number | null } => {
  const own = feature.pullRequests
    .filter(
      (pull) =>
        pull.repositoryId === repositoryId &&
        pull.headRef === copyBranch &&
        pull.baseRef === environmentBranch,
    )
    .toSorted((first, second) => second.updatedAt.localeCompare(first.updatedAt));
  return {
    open: own.find(({ state }) => state === "open")?.number ?? null,
    merged: own.find(({ state }) => state === "merged")?.number ?? null,
    closed: own.find(({ state }) => state === "closed")?.number ?? null,
  };
};

const planPart = async (
  feature: FeatureDetail,
  environment: string,
  drift: CopyDrift,
  repository: Repository,
  tools: ActionTools,
): Promise<PlannedPart> => {
  const { id: repositoryId, label } = repository;
  const { copyBranch, sourceBranch } = drift;
  // Checked first: a deleted copy's change set is unreadable too, which would say less.
  const copyMember = feature.members.find(
    (member) => member.repositoryId === repositoryId && member.branchName === copyBranch,
  );
  const copyInMirror = await tools.readMirror(repositoryId, (path) =>
    readMirrorBranchSha(path, copyBranch),
  );
  if ((copyMember !== undefined && copyMember.deletedAt !== null) || copyInMirror === null) {
    throw new PartRefusal(
      `${label}: the copy branch ${copyBranch} is gone; send ${sourceBranch ?? "it"} again instead.`,
    );
  }
  if (drift.unknown !== undefined || sourceBranch === null) {
    throw new PartRefusal(
      `${label}: how far ${copyBranch} is behind its source can't be told (${drift.unknown?.reason ?? "no source"}).`,
    );
  }
  if (drift.behind.length === 0) {
    throw new PartRefusal(`${label}: nothing to sync; ${copyBranch} has all of ${sourceBranch}.`);
  }
  const environmentBranch = repository.environments.find((each) =>
    sameEnvironment(each.environment, environment),
  )?.branch;
  if (environmentBranch === undefined) {
    throw new PartRefusal(`${label}: has no ${environment} environment.`);
  }
  const [copyChangeSet, sourceChangeSet] = await Promise.all([
    tools.getChangeSet(repositoryId, copyBranch),
    tools.getChangeSet(repositoryId, sourceBranch),
  ]);
  const { copySha, sourceSha, environmentSha } = await tools.readMirror(
    repositoryId,
    async (path) => ({
      copySha: await readMirrorBranchSha(path, copyBranch),
      sourceSha: await readMirrorBranchSha(path, sourceBranch),
      environmentSha: await readMirrorBranchSha(path, environmentBranch),
    }),
  );
  if (copySha === null) {
    throw new PartRefusal(`${label}: ${copyBranch} isn't in the mirror; sync the repo first.`);
  }
  if (environmentSha === null) {
    throw new PartRefusal(
      `${label}: ${environmentBranch} isn't in the mirror; sync the repo first.`,
    );
  }
  // The drift was read on these change sets, so they must be of the tips the plan records.
  if (copyChangeSet.headSha !== copySha || sourceChangeSet.headSha !== sourceSha) {
    throw new PartRefusal(
      `${label}: ${copyBranch} or ${sourceBranch} moved since its last tracking; sync the repo and plan again.`,
    );
  }
  const topoOrder = await tools.readMirror(repositoryId, (path) =>
    readCommitGraph(
      path,
      [sourceChangeSet.headSha],
      [sourceChangeSet.forkPointSha],
      platformOf(tools),
    ),
  );
  const subjects = new Map(drift.behind.map(({ sha, subject }) => [sha, subject]));
  const commits = orderOldestFirst(
    topoOrder.map(({ sha }) => sha),
    drift.behind.map(({ sha }) => sha),
  ).map((sha) => ({ sha, subject: subjects.get(sha) ?? "" }));
  const pulls = copyPullRequests(feature, repositoryId, copyBranch, environmentBranch);
  const ownPulls = feature.pullRequests.filter(
    (pull) => pull.repositoryId === repositoryId && pull.headRef === sourceBranch,
  );
  const title = pullRequestTitle(feature.title, ownPulls, environment);
  const copy = { repositoryId, branch: copyBranch };
  const steps: ActionStep[] = [
    {
      kind: "cherry-pick",
      ...copy,
      detail: `${label}: cherry-pick -x ${plural(commits.length, "commit")} of ${sourceBranch} that ${copyBranch} lacks onto it at ${short(copySha)}, oldest first: ${listCommits(commits)}.`,
    },
    {
      kind: "push",
      ...copy,
      fastForward: true,
      detail: `${label}: push ${copyBranch} fast-forward from ${short(copySha)}; the push expects it there.`,
    },
  ];
  if (pulls.open !== null) {
    steps.push({
      kind: "note",
      ...copy,
      detail: `${label}: PR #${pulls.open} ${copyBranch} → ${environmentBranch} stays open; the push adds the commits to it.`,
    });
  } else {
    if (pulls.merged !== null) {
      steps.push({
        kind: "note",
        ...copy,
        note: "warning",
        detail: `${label}: PR #${pulls.merged} ${copyBranch} → ${environmentBranch} is merged already, so a new PR is opened for the synced commits.`,
      });
    } else if (pulls.closed !== null) {
      steps.push({
        kind: "note",
        ...copy,
        note: "warning",
        detail: `${label}: PR #${pulls.closed} ${copyBranch} → ${environmentBranch} was closed without merging, so a new PR is opened; check why it was closed first.`,
      });
    }
    steps.push({
      kind: "open-pr",
      ...copy,
      detail: `${label}: open a PR ${copyBranch} → ${environmentBranch}, "${title}".`,
    });
  }
  return {
    data: {
      repositoryId,
      copyBranch,
      copySha,
      sourceBranch,
      environmentBranch,
      environmentSha,
      commits,
      title,
      body: pullRequestBody(feature, environment, "copy", commits),
      openPullRequest: pulls.open,
    },
    steps,
    dependsOn: [copy, { repositoryId, branch: sourceBranch }],
    fastForward: copy,
  };
};

/** The repo's one copy for the environment, from the feature's drift; refused otherwise. */
const driftOf = (
  drifts: readonly CopyDrift[],
  repository: Repository,
  environment: string,
): CopyDrift => {
  const own = drifts.filter((drift) => drift.repositoryId === repository.id);
  const [only] = own;
  if (only === undefined) {
    throw new PartRefusal(`${repository.label}: has no ${environment} copy to sync.`);
  }
  if (own.length > 1) {
    throw new PartRefusal(
      `${repository.label}: has ${own.length} ${environment} copies; a sync needs exactly one.`,
    );
  }
  return only;
};

const planSync = async ({ target, tools }: ActionPlanContext): Promise<ActionPlanDraft> => {
  if (target.featureId === undefined) {
    throw new SettingsValidationError("target.feature", "Name the feature whose copy to sync");
  }
  if (target.environment === undefined) {
    throw new SettingsValidationError("target.environment", "Name the environment of the copy");
  }
  const environment = target.environment;
  const [feature, report] = await Promise.all([
    tools.getFeature(target.featureId),
    tools.getFeatureStatus(target.featureId),
  ]);
  const drifts = report.copyDrift.filter((drift) =>
    sameEnvironment(drift.environment, environment),
  );
  const asked = target.repositoryIds;
  const stranger = asked?.find((repositoryId) => !feature.repositoryIds.includes(repositoryId));
  if (stranger !== undefined) {
    const { label } = await tools.getRepository(stranger);
    throw new SettingsValidationError(
      "target.repositories",
      `${label} isn't one of ${feature.id}'s repos`,
    );
  }
  const repositoryIds = asked ?? [...new Set(drifts.map(({ repositoryId }) => repositoryId))];
  if (repositoryIds.length === 0) {
    throw new ConflictError(`${feature.id} has no ${environment} copy to sync.`);
  }
  const planned: PlannedPart[] = [];
  const refusals: string[] = [];
  for (const repositoryId of repositoryIds) {
    let label = repositoryId;
    try {
      // One repo at a time, in the repo list's order.
      // eslint-disable-next-line no-await-in-loop
      const repository = await tools.getRepository(repositoryId);
      label = repository.label;
      const drift = driftOf(drifts, repository, environment);
      // eslint-disable-next-line no-await-in-loop
      planned.push(await planPart(feature, environment, drift, repository, tools));
    } catch (error) {
      if (error instanceof ServiceClosedError) {
        throw error;
      }
      refusals.push(
        error instanceof PartRefusal ? error.message : `${label}: ${tools.describeFailure(error)}`,
      );
    }
  }
  if (planned.length === 0) {
    throw new ConflictError(`Nothing to sync in ${environment}: ${refusals.join(" ")}`);
  }
  const data: SyncData = {
    featureId: feature.id,
    environment,
    parts: planned.map((part) => part.data),
  };
  return {
    steps: [
      ...refusals.map(
        (detail): ActionStep => ({
          kind: "note",
          detail: `Not synced: ${detail}`,
          note: "not-sent",
        }),
      ),
      ...planned.flatMap((part) => part.steps),
    ],
    repositoryIds: planned.map((part) => part.data.repositoryId),
    expectedConflicts: [],
    dependsOn: planned.flatMap((part) => part.dependsOn),
    rewrites: [],
    fastForwards: planned.map((part) => part.fastForward),
    executorData: data,
  };
};

// --- Running -----------------------------------------------------------------------------------

interface PartResult {
  succeeded: boolean;
  conflict?: true;
  lines: string[];
}

type SyncRun =
  | { kind: "conflict"; sha: string; files: string[] }
  | { kind: "nothing-left"; skipped: SkippedCommit[] }
  | { kind: "lease-failed" | "rejected" | "not-fast-forward" }
  | { kind: "pushed"; headSha: string; picked: PickedCommit[]; skipped: SkippedCommit[] };

const failedPushLine = (label: string, copyBranch: string, kind: SyncRun["kind"]): string => {
  if (kind === "lease-failed") {
    return `${label}: failed: ${copyBranch} moved on the remote since the plan was made; nothing was pushed. Sync and make a new plan.`;
  }
  if (kind === "not-fast-forward") {
    return `${label}: failed: the synced ${copyBranch} doesn't build on its tip; nothing was pushed.`;
  }
  return `${label}: failed: the remote refused the push of ${copyBranch}; nothing was pushed.`;
};

const runPart = async (
  part: SyncPart,
  plan: ActionPlan,
  data: SyncData,
  account: ActionAccount,
  context: ActionExecuteContext,
): Promise<PartResult> => {
  const { tools } = context;
  const repository = await tools.getRepository(part.repositoryId);
  const { label } = repository;
  const lease = plan.preconditions.find(
    (precondition) =>
      precondition.repositoryId === part.repositoryId && precondition.branch === part.copyBranch,
  )?.sha;
  if (lease !== part.copySha) {
    return {
      succeeded: false,
      lines: [
        `${label}: failed: ${part.copyBranch} moved while the plan was made; make a new plan.`,
      ],
    };
  }
  const committer = { name: account.commitName, email: account.commitEmail };
  const result = await tools.inWorktree(
    repository.id,
    {
      id: actionWorktreeId(context.actionId, repository.id),
      startSha: part.copySha,
      committer,
      keep: (run: SyncRun) => run.kind === "conflict",
    },
    async (session): Promise<SyncRun> => {
      const { mirrorPath, worktreePath, baseEnvironment } = session;
      const picks = await cherryPickCommits({
        ...platformOf(tools),
        mirrorPath,
        worktreePath,
        shas: part.commits.map(({ sha }) => sha),
        committerName: committer.name,
        committerEmail: committer.email,
        keepConflict: true,
      });
      if (picks.conflict) {
        await recordKeptConflict({
          tools,
          actionId: context.actionId,
          session,
          repositoryId: repository.id,
          featureId: data.featureId,
          environment: data.environment,
          environmentBranch: part.environmentBranch,
          environmentSha: part.environmentSha,
          copyBranch: part.copyBranch,
          copySha: part.copySha,
          sourceBranch: part.sourceBranch,
          conflictSha: picks.sha,
          files: picks.files,
          picks: part.commits,
          details: {
            kind: "sync",
            title: part.title,
            body: part.body,
            openPullRequest: part.openPullRequest,
          },
        });
        return { kind: "conflict", sha: picks.sha, files: picks.files };
      }
      const last = picks.picked.at(-1);
      if (last === undefined) {
        return { kind: "nothing-left", skipped: picks.skipped };
      }
      // Fast-forward only, with the lease at the copy's planned tip (spec 019 decision 4).
      const pushed = await tools.pushPlannedBranch(plan, {
        repositoryId: repository.id,
        branch: part.copyBranch,
        mirrorPath,
        sourceSha: last.newSha,
        baseEnvironment,
      });
      return pushed.kind === "pushed"
        ? { kind: "pushed", headSha: last.newSha, picked: picks.picked, skipped: picks.skipped }
        : { kind: pushed.kind };
    },
  );
  if (result.kind === "conflict") {
    return {
      succeeded: false,
      conflict: true,
      lines: [describeKeptConflict(label, result.sha, part.copyBranch, result.files)],
    };
  }
  if (result.kind === "nothing-left") {
    return {
      succeeded: false,
      lines: [
        `${label}: failed: every commit is already on ${part.copyBranch} (skipped ${describeSkipped(result.skipped)}); nothing was pushed.`,
      ],
    };
  }
  if (result.kind !== "pushed") {
    return { succeeded: false, lines: [failedPushLine(label, part.copyBranch, result.kind)] };
  }
  const lines = [
    `${label}: pushed ${part.copyBranch} (${describePicks(result.picked, result.skipped)}).`,
    ...(await trackPushedCopy(tools, label, {
      repositoryId: repository.id,
      branch: part.copyBranch,
      fromSha: part.copySha,
      headSha: result.headSha,
    })),
  ];
  if (part.openPullRequest !== null) {
    lines.push(
      `${label}: PR #${part.openPullRequest} ${part.copyBranch} → ${part.environmentBranch} has the synced commits.`,
    );
    return { succeeded: true, lines };
  }
  try {
    const opened = await openAndRecordPullRequest(tools, repository, {
      title: part.title,
      body: part.body,
      head: part.copyBranch,
      base: part.environmentBranch,
    });
    lines.push(describeOpened(label, opened, part.copyBranch, part.environmentBranch));
    return { succeeded: true, lines };
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    lines.push(
      `${label}: failed: ${part.copyBranch} is pushed, but opening its PR failed: ${tools.describeFailure(error)} The branch stays on GitHub; open its PR there.`,
    );
    return { succeeded: false, lines };
  }
};

/** `runPart`, turning anything it throws into that part's failure, so the other parts still run. */
const runPartAlone = async (
  part: SyncPart,
  plan: ActionPlan,
  data: SyncData,
  context: ActionExecuteContext,
): Promise<PartResult> => {
  const label = await context.tools
    .getRepository(part.repositoryId)
    .then(({ label: found }) => found)
    .catch(() => part.repositoryId);
  const account = plan.accounts.find(({ repositoryId }) => repositoryId === part.repositoryId);
  if (account === undefined) {
    return {
      succeeded: false,
      lines: [`${label}: failed: the plan names no account for this repo.`],
    };
  }
  try {
    return await runPart(part, plan, data, account, context);
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    return {
      succeeded: false,
      lines: [`${label}: failed: ${context.tools.describeFailure(error)}`],
    };
  }
};

const executeSync = async (
  plan: ActionPlan,
  context: ActionExecuteContext,
): Promise<ActionOutcome> => {
  const parsed = syncDataSchema.safeParse(plan.executorData);
  if (!parsed.success) {
    throw new Error("The plan doesn't hold a readable sync; make a new plan.");
  }
  const data = parsed.data;
  await context.tools.sweepOrphanWorktrees(context.actionId);
  const results: PartResult[] = [];
  for (const part of data.parts) {
    // One repo at a time; each part runs, and fails, on its own.
    // eslint-disable-next-line no-await-in-loop
    results.push(await runPartAlone(part, plan, data, context));
  }
  const conflicts = results.filter(({ conflict }) => conflict === true).length;
  const failed = results.filter(
    ({ succeeded, conflict }) => !succeeded && conflict !== true,
  ).length;
  const details = results.flatMap(({ lines }) => lines);
  const total = plural(results.length, "repo");
  const stopped =
    conflicts === 0 ? "" : ` ${conflicts} of ${total} stopped on a conflict${KEPT_TO_CONTINUE}`;
  if (failed === 0) {
    return {
      summary:
        conflicts === 0
          ? `Synced ${data.featureId}'s ${data.environment} copy in ${total}.`
          : `Syncing ${data.featureId}'s ${data.environment} copy:${stopped}`,
      details,
    };
  }
  const summary = `Syncing ${data.featureId}'s ${data.environment} copy failed in ${failed} of ${total}.${stopped}`;
  throw new ActionFailedWithOutcome(
    [summary, ...details.filter((line) => line.includes(": failed: "))].join(" "),
    { summary, details },
  );
};

/**
 * Sync copy (docs/05): picks the source commits an env copy lacks (its `copy-drift`, docs/04 §5)
 * onto it and pushes fast-forward only, with the lease at the copy's planned tip.
 */
export const syncCopyExecutor: ActionExecutor = {
  plan: planSync,
  execute: executeSync,
};
