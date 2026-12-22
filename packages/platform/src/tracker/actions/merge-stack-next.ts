import { z } from "zod";

import type {
  ActionOutcome,
  ActionPlan,
  ActionStep,
  FeatureDetail,
  PullRequest,
  Repository,
  RepositorySyncStatus,
  StackNode,
  StackTree,
} from "@jarvis/core/tracker";

import { ConflictError, ServiceClosedError, SettingsValidationError } from "@jarvis/core/tracker";
import type { GitHubClient, GitHubMergeMethod, GitHubPullRequest } from "../github/client.js";
import { GitHubApiError, type GitHubMergeRefusalReason } from "../github/errors.js";
import {
  CommitReadError,
  type CommitReadOptions,
  isAncestor,
  mergeBases,
  platformOf,
} from "../mirror/commit-reads.js";
import { readMirrorBranchSha } from "../mirror/mirror-git.js";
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
import { plural, short } from "./send-to-environment.js";

// --- What a confirmed plan carries to the run -------------------------------------------------

/** A PR into a merged node, moved to the branch below it; its merge is a later plan. */
const retargetPartSchema = z.strictObject({
  step: z.literal("retarget"),
  repositoryId: z.string().min(1),
  branch: z.string().min(1),
  pullRequestNumber: z.number().int().positive(),
  /** The PR's base when planned; the retarget runs only while it still is. */
  baseBranch: z.string().min(1),
  intoBranch: z.string().min(1),
});

const mergePartSchema = z.strictObject({
  step: z.literal("merge"),
  repositoryId: z.string().min(1),
  branch: z.string().min(1),
  pullRequestNumber: z.number().int().positive(),
  /** The head SHA the merge is pinned to. */
  headSha: objectIdSchema,
  /** The PR's base, which it merges into. */
  intoBranch: z.string().min(1),
  /** The open PR of the node it merges into, read again at run time; null for a main. */
  parentPullRequestNumber: z.number().int().positive().nullable(),
  mergeMethod: z.enum(["merge", "squash", "rebase"]),
});

const partSchema = z.discriminatedUnion("step", [retargetPartSchema, mergePartSchema]);

const mergeDataSchema = z.strictObject({
  featureId: z.string().min(1),
  parts: z.array(partSchema).min(1),
});

type RetargetPart = z.infer<typeof retargetPartSchema>;
type MergePart = z.infer<typeof mergePartSchema>;
type StackPart = z.infer<typeof partSchema>;
type MergeData = z.infer<typeof mergeDataSchema>;

// --- Planning ----------------------------------------------------------------------------------

/** A repo with nothing to merge next, with why, worded for the plan. */
class PartRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PartRefusal";
  }
}

const METHOD_WORDS: Readonly<Record<GitHubMergeMethod, string>> = {
  merge: "a merge commit",
  squash: "a squash merge",
  rebase: "a rebase merge",
};

/**
 * The repo's merge method as the last sync read its settings: a merge commit where allowed (the
 * tracked repos' method, docs/05), else squash, else rebase. Undefined when none is known allowed.
 */
export const chooseMergeMethod = (
  status:
    | Pick<RepositorySyncStatus, "allowMergeCommit" | "allowSquashMerge" | "allowRebaseMerge">
    | undefined,
): GitHubMergeMethod | undefined => {
  if (status?.allowMergeCommit === true) {
    return "merge";
  }
  if (status?.allowSquashMerge === true) {
    return "squash";
  }
  return status?.allowRebaseMerge === true ? "rebase" : undefined;
};

/** The stored PRs a node's verdict reads: its open PR and the PRs its merged parents went in by. */
export type StackPullRequestFacts = Pick<PullRequest, "number" | "baseRef" | "mergeMethodGuess">;

/** A node's verdict: why it can't go now, or what goes: a retarget to `retargetTo`, else a merge. */
export interface NodeVerdict {
  blockers: string[];
  /** Its open PR's base. */
  base?: string;
  /** Set when its PR targets a merged node: the branch the PR moves to. */
  retargetTo?: string;
}

const nodeOf = (tree: StackTree, branch: string): StackNode | undefined =>
  tree.nodes.find((each) => each.branchName === branch);

const isDone = (tree: StackTree, branch: string): boolean => {
  const node = nodeOf(tree, branch);
  return node !== undefined && (node.merged !== null || node.abandoned);
};

/** The node's parent, its parent and so on, up to a main, nearest first. */
const chainAbove = (tree: StackTree, node: StackNode): string[] => {
  const chain: string[] = [];
  let current = node.parentBranch;
  while (current !== null && !chain.includes(current)) {
    chain.push(current);
    if (tree.mainBranches.includes(current)) {
      break;
    }
    current = nodeOf(tree, current)?.parentBranch ?? null;
  }
  return chain;
};

/** GitHub's `mergeable_state` of the PR at its final base, in words; empty when it can merge. */
const mergeStateBlockers = (pull: NonNullable<StackNode["pullRequest"]>): string[] => {
  const reference = `PR #${pull.number}`;
  const blockers: string[] = [];
  if (pull.flags.includes("draft") || pull.mergeableState === "draft") {
    blockers.push(`${reference} is a draft`);
  }
  if (pull.mergeableState === "dirty") {
    blockers.push(`${reference} conflicts with its base`);
  }
  if (pull.mergeableState === "blocked") {
    const checks = pull.flags.includes("checks-failing");
    const reviews = pull.flags.includes("review-pending");
    if (checks) {
      blockers.push(`${reference}'s required checks are failing`);
    }
    if (reviews) {
      blockers.push(
        pull.reviewPending === "changes-requested"
          ? `${reference} has changes requested`
          : `${reference} isn't approved yet`,
      );
    }
    if (!checks && !reviews) {
      blockers.push(`${reference} is blocked by branch protection (required checks or reviews)`);
    }
  }
  if (pull.mergeableState === "behind") {
    blockers.push(`${reference} is behind its base; bring it up to date first`);
  }
  if (pull.mergeableState === "unknown") {
    blockers.push(`GitHub hadn't worked out whether ${reference} can merge; sync and plan again`);
  }
  return blockers;
};

/**
 * Where a PR into merged nodes moves: past every merged node, to the first node not merged or a
 * main. Each must be merged by a PR guessed a merge commit, so nothing needs a rebase; the direct
 * parent may be a squash too, as the node's own `parent-squashed` check already covers it. Pure.
 */
const retargetVerdict = (
  tree: StackTree,
  node: StackNode,
  base: string,
  pulls: readonly StackPullRequestFacts[],
): NodeVerdict => {
  let current: string | null = base;
  const seen = new Set<string>();
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const below = nodeOf(tree, current);
    if (below === undefined) {
      return tree.mainBranches.includes(current)
        ? { blockers: [], base, retargetTo: current }
        : { blockers: [`no branch below ${base} is left to retarget it to`], base };
    }
    if (below.merged === null) {
      return { blockers: [], base, retargetTo: current };
    }
    const merged = below.merged;
    const guess =
      merged.by === "pull-request"
        ? pulls.find((pull) => pull.number === merged.pullRequestNumber)?.mergeMethodGuess
        : undefined;
    const known =
      guess === "merge" || (guess === "squash-or-rebase" && current === node.parentBranch);
    if (!known) {
      return { blockers: [`can't tell how ${current} merged; sync or rebase first`], base };
    }
    current = below.parentBranch;
  }
  return { blockers: [`no branch below ${base} is left to retarget it to`], base };
};

/**
 * Whether a node goes next, from docs/04 §6's facts and its PR's `mergeable_state`. A PR into a
 * merged node gets a retarget, judged only on the stack: its mergeability against the old base
 * says nothing, so the merge is judged by a later plan against the new base. Pure.
 */
export const judgeNode = (
  tree: StackTree,
  node: StackNode,
  pulls: readonly StackPullRequestFacts[],
): NodeVerdict => {
  const blockers: string[] = [];
  const waiting = node.children.filter((child) => !isDone(tree, child));
  if (waiting.length > 0) {
    blockers.push(
      waiting.length === 1
        ? `its child ${waiting.join(", ")} isn't merged yet`
        : `its children ${waiting.join(", ")} aren't merged yet`,
    );
  }
  if (node.needsRebase?.reason === "parent-squashed") {
    blockers.push(
      `it needs a rebase: its parent's PR #${node.needsRebase.pullRequestNumber} was squashed`,
    );
  } else if (node.needsRebase?.reason === "parent-moved") {
    blockers.push("it needs a rebase: its parent was rewritten");
  }
  // A merged parent's branch may be deleted and its commits gone; the plan's mirror check decides.
  const parentGone =
    node.unreadable?.branchName === node.parentBranch &&
    node.parentBranch !== null &&
    nodeOf(tree, node.parentBranch)?.merged?.by === "pull-request";
  if (node.unreadable !== undefined && !parentGone) {
    blockers.push(
      `${node.unreadable.branchName}'s change set couldn't be read; sync and plan again`,
    );
  }
  const stackPull = node.pullRequest;
  if (stackPull === null) {
    return { blockers: [...blockers, "it has no open PR into its parent"] };
  }
  const reference = `PR #${stackPull.number}`;
  const base = pulls.find((pull) => pull.number === stackPull.number)?.baseRef;
  if (base === undefined) {
    return { blockers: [...blockers, `${reference} isn't stored; sync and plan again`] };
  }
  // A PR past its parent is only right once everything between is merged.
  const chain = chainAbove(tree, node);
  const at = chain.indexOf(base);
  const between = at === -1 ? chain.slice(0, 1) : chain.slice(0, at);
  const openBetween = between.find((branch) => !isDone(tree, branch));
  if (openBetween !== undefined || at === -1) {
    return {
      blockers: [
        ...blockers,
        `${reference} targets ${base} but its parent ${openBetween ?? node.parentBranch ?? base} isn't merged`,
      ],
      base,
    };
  }
  if (nodeOf(tree, base)?.merged != null) {
    const retarget = retargetVerdict(tree, node, base, pulls);
    return { ...retarget, blockers: [...blockers, ...retarget.blockers] };
  }
  return { blockers: [...blockers, ...mergeStateBlockers(stackPull)], base };
};

interface PlannedPart {
  data: StackPart;
  steps: ActionStep[];
  dependsOn: ActionBranch[];
}

const openPullOf = (
  feature: Pick<FeatureDetail, "pullRequests">,
  repositoryId: string,
  node: StackNode,
): PullRequest | undefined =>
  node.pullRequest === null
    ? undefined
    : feature.pullRequests.find(
        (pull) =>
          pull.repositoryId === repositoryId &&
          pull.number === node.pullRequest?.number &&
          pull.state === "open",
      );

const planRetarget = (
  label: string,
  next: StackNode,
  pull: PullRequest,
  intoBranch: string,
  repositoryId: string,
): PlannedPart => {
  const node = { repositoryId, branch: next.branchName };
  return {
    data: {
      step: "retarget",
      repositoryId,
      branch: next.branchName,
      pullRequestNumber: pull.number,
      baseBranch: pull.baseRef,
      intoBranch,
    },
    steps: [
      {
        kind: "retarget-pr",
        ...node,
        detail: `${label}: retarget PR #${pull.number} from \`${pull.baseRef}\` to \`${intoBranch}\`, as ${pull.baseRef} is merged; only while it still targets ${pull.baseRef}.`,
      },
      {
        kind: "note",
        ...node,
        detail: `${label}: nothing is merged now: once GitHub has judged PR #${pull.number} against ${intoBranch}, then plan merge next again.`,
      },
    ],
    dependsOn: [node, { repositoryId, branch: intoBranch }],
  };
};

/**
 * Whether a child still holds commits of its parent's merged PR that `targetSha` lacks: `held`
 * when where it left the PR's line (their merge-base) isn't in the target, as after a squash;
 * `unknown` when git can't tell, e.g. the PR head is gone from the mirror. Read-only.
 */
export const parentCommitsHeld = async (
  path: string,
  childHeadSha: string,
  parentHeadSha: string,
  targetSha: string,
  // Jarvis: the host OS from the entry point, for the timed git reads.
  options: CommitReadOptions = {},
): Promise<"clear" | "held" | "unknown"> => {
  try {
    const [base, ...others] = await mergeBases(path, childHeadSha, parentHeadSha, options);
    if (base === undefined) {
      return "clear";
    }
    if (others.length > 0) {
      return "unknown";
    }
    return (await isAncestor(path, base, targetSha, options)) ? "clear" : "held";
  } catch (error) {
    if (error instanceof CommitReadError) {
      return "unknown";
    }
    throw error;
  }
};

/**
 * Refuses a node whose direct parent merged by a PR while the node still holds commits of that PR
 * the branch it would go into lacks: the backstop for a squash the stack flag can't see, e.g. a
 * parent branch deleted since.
 */
const assertParentLeft = async (
  tree: StackTree,
  node: StackNode,
  pulls: readonly PullRequest[],
  targetBranch: string,
  repository: Repository,
  tools: ActionTools,
): Promise<void> => {
  const { parentBranch } = node;
  const merged = parentBranch === null ? undefined : nodeOf(tree, parentBranch)?.merged;
  if (parentBranch === null || merged?.by !== "pull-request") {
    return;
  }
  const { label } = repository;
  const parentPull = pulls.find((pull) => pull.number === merged.pullRequestNumber);
  if (parentPull === undefined) {
    throw new PartRefusal(
      `${label}: ${parentBranch}'s merged PR #${merged.pullRequestNumber} isn't stored; sync and plan again.`,
    );
  }
  const held = await tools.readMirror(repository.id, async (path) => {
    const [childHead, targetTip] = await Promise.all([
      readMirrorBranchSha(path, node.branchName),
      readMirrorBranchSha(path, targetBranch),
    ]);
    return childHead === null || targetTip === null
      ? "unknown"
      : parentCommitsHeld(path, childHead, parentPull.headSha, targetTip, platformOf(tools));
  });
  if (held === "held") {
    throw new PartRefusal(
      `${label}: ${node.branchName} still holds ${parentBranch}'s commits that were squashed; rebase it first.`,
    );
  }
  if (held === "unknown") {
    throw new PartRefusal(
      `${label}: whether ${node.branchName} still holds ${parentBranch}'s merged commits can't be told; rebase it by hand or merge it on GitHub.`,
    );
  }
};

const planPart = async (
  feature: FeatureDetail,
  tree: StackTree,
  repository: Repository,
  tools: ActionTools,
): Promise<PlannedPart> => {
  const { id: repositoryId, label } = repository;
  const nodes = tree.mergeOrder.flatMap((branch) => nodeOf(tree, branch) ?? []);
  if (nodes.length === 0) {
    throw new PartRefusal(`${label}: every node of the stack is merged; nothing is next.`);
  }
  const pulls = feature.pullRequests.filter((pull) => pull.repositoryId === repositoryId);
  const judged = nodes.map((node) => ({ node, verdict: judgeNode(tree, node, pulls) }));
  // Leaf-first: the first in merge order with nothing in its way (docs/04 §6).
  const at = judged.findIndex(({ verdict }) => verdict.blockers.length === 0);
  const describe = (list: typeof judged) =>
    list
      .map(({ node, verdict }) => `${node.branchName}: ${verdict.blockers.join("; ")}`)
      .join(". ");
  const chosen = judged[at];
  if (chosen === undefined) {
    throw new PartRefusal(`${label}: nothing can merge next. ${describe(judged)}.`);
  }
  const next = chosen.node;
  const skipped = judged.slice(0, at);
  const skippedNotes: ActionStep[] =
    skipped.length === 0
      ? []
      : [
          {
            kind: "note",
            repositoryId,
            note: "reason",
            detail: `${label}: skipped earlier in merge order: ${describe(skipped)}.`,
          },
        ];
  const pull = openPullOf(feature, repositoryId, next);
  if (pull === undefined) {
    throw new PartRefusal(
      `${label}: ${next.branchName}'s open PR isn't stored; sync and plan again.`,
    );
  }
  await assertParentLeft(
    tree,
    next,
    pulls,
    chosen.verdict.retargetTo ?? pull.baseRef,
    repository,
    tools,
  );
  if (chosen.verdict.retargetTo !== undefined) {
    const retarget = planRetarget(label, next, pull, chosen.verdict.retargetTo, repositoryId);
    return { ...retarget, steps: [...skippedNotes, ...retarget.steps] };
  }
  const settings = await tools.getRepositorySyncStatus(repositoryId);
  // The owner's rule: nothing is ever deleted on GitHub, and GitHub would delete the merged branch.
  if (settings?.deleteBranchOnMerge === true) {
    throw new PartRefusal(
      `${label}: this repo deletes merged branches automatically; merging from the tracker would delete ${next.branchName} on GitHub; merge it on GitHub instead.`,
    );
  }
  const method = chooseMergeMethod(settings);
  if (method === undefined) {
    throw new PartRefusal(
      `${label}: the repo allows none of merge, squash or rebase, as far as its last sync read; sync with an account that can push and plan again.`,
    );
  }
  const mirrorHead = await tools.readMirror(repositoryId, (path) =>
    readMirrorBranchSha(path, next.branchName),
  );
  if (mirrorHead !== pull.headSha) {
    throw new PartRefusal(
      `${label}: ${next.branchName} isn't at PR #${pull.number}'s head ${short(pull.headSha)} in the mirror; sync and plan again.`,
    );
  }
  const node = { repositoryId, branch: next.branchName };
  const steps: ActionStep[] = [
    ...skippedNotes,
    {
      kind: "merge-pr",
      ...node,
      detail: `${label}: merge PR #${pull.number} ${next.branchName} → ${pull.baseRef} with ${METHOD_WORDS[method]}, pinned to its head ${short(pull.headSha)}; GitHub refuses it if the head moves. No branch is deleted.`,
    },
  ];
  if (method !== "merge") {
    steps.push({
      kind: "note",
      ...node,
      note: "warning",
      detail: `${label}: this repo disallows merge commits; ${method} will be used.`,
    });
  }
  return {
    data: {
      step: "merge",
      repositoryId,
      branch: next.branchName,
      pullRequestNumber: pull.number,
      headSha: pull.headSha,
      intoBranch: pull.baseRef,
      parentPullRequestNumber: nodeOf(tree, pull.baseRef)?.pullRequest?.number ?? null,
      mergeMethod: method,
    },
    steps,
    dependsOn: [node, { repositoryId, branch: pull.baseRef }],
  };
};

const planMerge = async ({ target, tools }: ActionPlanContext): Promise<ActionPlanDraft> => {
  if (target.featureId === undefined) {
    throw new SettingsValidationError("target.feature", "Name the feature whose stack to merge");
  }
  const [feature, report] = await Promise.all([
    tools.getFeature(target.featureId),
    tools.getFeatureStatus(target.featureId),
  ]);
  const asked =
    target.repositoryIds ?? (target.repositoryId === undefined ? undefined : [target.repositoryId]);
  const stranger = asked?.find((repositoryId) => !feature.repositoryIds.includes(repositoryId));
  if (stranger !== undefined) {
    const { label } = await tools.getRepository(stranger);
    throw new SettingsValidationError(
      "target.repositories",
      `${label} isn't one of ${feature.id}'s repos`,
    );
  }
  const repositoryIds = asked ?? report.stackTrees.map(({ repositoryId }) => repositoryId);
  if (repositoryIds.length === 0) {
    throw new ConflictError(`${feature.id} has no stack to merge.`);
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
      const tree = report.stackTrees.find((each) => each.repositoryId === repositoryId);
      if (tree === undefined) {
        throw new PartRefusal(`${label}: ${feature.id} has no stack there.`);
      }
      // eslint-disable-next-line no-await-in-loop
      planned.push(await planPart(feature, tree, repository, tools));
    } catch (error) {
      if (error instanceof ServiceClosedError) {
        throw error;
      }
      refusals.push(
        error instanceof PartRefusal ? error.message : `${label}: ${tools.describeFailure(error)}`,
      );
    }
  }
  const notMerged = refusals.map((detail) => `Not merged: ${detail}`);
  if (planned.length === 0) {
    throw new ConflictError(`Nothing to merge next in ${feature.id}. ${notMerged.join(" ")}`);
  }
  const data: MergeData = { featureId: feature.id, parts: planned.map((part) => part.data) };
  return {
    steps: [
      ...notMerged.map((detail): ActionStep => ({ kind: "note", detail, note: "not-sent" })),
      ...planned.flatMap((part) => part.steps),
    ],
    repositoryIds: planned.map((part) => part.data.repositoryId),
    expectedConflicts: [],
    dependsOn: planned.flatMap((part) => part.dependsOn),
    rewrites: [],
    executorData: data,
  };
};

// --- Running -----------------------------------------------------------------------------------

interface PartResult {
  succeeded: boolean;
  lines: string[];
}

/** GitHub's 405 reasons in fixed words; its own text is never kept (step 1). */
const REFUSAL_WORDS: Readonly<Record<GitHubMergeRefusalReason, string>> = {
  draft: "the PR is a draft",
  "method-not-allowed": "the repo doesn't allow this merge method",
  checks: "required checks haven't passed",
  reviews: "required reviews are missing",
  behind: "its head is behind its base and must be brought up to date",
  conflict: "it conflicts with its base",
  other: "GitHub says it is not mergeable",
};

const readPullRequest = async (
  client: GitHubClient,
  repository: Repository,
  number: number,
): Promise<GitHubPullRequest> => {
  const answer = await client.getPullRequest(repository.owner, repository.name, number);
  if (answer.notModified) {
    throw new Error(`GitHub answered "not modified" for PR #${number} without a cached copy.`);
  }
  return answer.data;
};

/** A read that fails says nothing either way; the caller words that. */
const readPullRequestOrNothing = (
  client: GitHubClient,
  repository: Repository,
  number: number,
): Promise<GitHubPullRequest | undefined> =>
  readPullRequest(client, repository, number).catch((error: unknown) => {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    return undefined;
  });

/** Why the PR, read again right before merging, can't be merged as planned; undefined when it can. */
const runTimeRefusal = (fresh: GitHubPullRequest, part: MergePart): string | undefined => {
  const reference = `PR #${part.pullRequestNumber}`;
  if (fresh.mergedAt !== null) {
    return `${reference} is already merged`;
  }
  if (fresh.state === "closed") {
    return `${reference} is closed`;
  }
  if (fresh.head.sha !== part.headSha) {
    return `${reference}'s head moved from ${short(part.headSha)} to ${short(fresh.head.sha)} since the plan; make a new plan`;
  }
  if (fresh.base.ref !== part.intoBranch) {
    return `${reference}'s base moved from ${part.intoBranch} to ${fresh.base.ref} since the plan; make a new plan`;
  }
  if (fresh.draft) {
    return `${reference} is a draft`;
  }
  if (fresh.mergeableState === "dirty") {
    return `${reference} conflicts with its base`;
  }
  if (fresh.mergeableState === "blocked") {
    return `${reference} is blocked by required checks or reviews`;
  }
  if (fresh.mergeableState === "behind") {
    return `${reference} is behind its base`;
  }
  return fresh.mergeable === false ? `GitHub says ${reference} is not mergeable` : undefined;
};

const describeMergeError = (error: unknown, tools: ActionTools, reference: string): string => {
  if (error instanceof GitHubApiError) {
    if (error.kind === "not-mergeable") {
      return `GitHub refused to merge ${reference}: ${REFUSAL_WORDS[error.refusalReason ?? "other"]}`;
    }
    if (error.kind === "head-moved") {
      return `GitHub refused to merge ${reference}: its head moved since it was read`;
    }
    if (error.kind === "validation-failed") {
      return `GitHub refused the merge input for ${reference}`;
    }
  }
  return `merging ${reference} failed: ${tools.describeFailure(error)}`;
};

/** Stores the PR as GitHub has it now, so the stack view moves on without a sync. */
const recordFresh = async (
  tools: ActionTools,
  client: GitHubClient,
  repository: Repository,
  number: number,
  known?: GitHubPullRequest,
): Promise<string[]> => {
  try {
    const pull = known ?? (await readPullRequest(client, repository, number));
    await tools.recordPullRequest(repository.id, pull);
    return [];
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    return [`${repository.label}: PR #${number} couldn't be stored again; the next sync shows it.`];
  }
};

const runRetarget = async (
  part: RetargetPart,
  repository: Repository,
  client: GitHubClient,
  tools: ActionTools,
): Promise<PartResult> => {
  const { label } = repository;
  const reference = `PR #${part.pullRequestNumber}`;
  const again = "plan merge next again";
  const fresh = await readPullRequest(client, repository, part.pullRequestNumber);
  const recorded = () => recordFresh(tools, client, repository, part.pullRequestNumber, fresh);
  if (fresh.mergedAt !== null || fresh.state === "closed") {
    return {
      succeeded: false,
      lines: [
        `${label}: not retargeted: ${reference} is ${fresh.mergedAt === null ? "closed" : "already merged"}.`,
        ...(await recorded()),
      ],
    };
  }
  // A repo that deletes merged branches may have retargeted it already (step 1 note).
  if (fresh.base.ref === part.intoBranch) {
    return {
      succeeded: true,
      lines: [
        `${label}: ${reference} already targets ${part.intoBranch}; no retarget needed. Next, ${again}.`,
        ...(await recorded()),
      ],
    };
  }
  if (fresh.base.ref !== part.baseBranch) {
    return {
      succeeded: false,
      lines: [
        `${label}: not retargeted: ${reference}'s base moved from ${part.baseBranch} to ${fresh.base.ref} since the plan; make a new plan.`,
        ...(await recorded()),
      ],
    };
  }
  try {
    const moved = await client.updatePullRequestBase(
      repository.owner,
      repository.name,
      part.pullRequestNumber,
      part.intoBranch,
    );
    return {
      succeeded: true,
      lines: [
        `${label}: retargeted ${reference} from ${part.baseBranch} to ${part.intoBranch}. Once GitHub has judged it there, ${again}.`,
        ...(await recordFresh(tools, client, repository, part.pullRequestNumber, moved)),
      ],
    };
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    if (!(error instanceof GitHubApiError) || !error.outcomeUnknown) {
      return {
        succeeded: false,
        lines: [
          `${label}: not retargeted: retargeting ${reference} to ${part.intoBranch} failed: ${tools.describeFailure(error)}`,
        ],
      };
    }
    // One read decides; the retarget is never sent again.
    const after = await readPullRequestOrNothing(client, repository, part.pullRequestNumber);
    if (after?.base.ref === part.intoBranch) {
      return {
        succeeded: true,
        lines: [
          `${label}: retargeted ${reference} from ${part.baseBranch} to ${part.intoBranch}; GitHub's answer was unclear, and reading the PR again shows the new base. Once GitHub has judged it there, ${again}.`,
          ...(await recordFresh(tools, client, repository, part.pullRequestNumber, after)),
        ],
      };
    }
    return {
      succeeded: false,
      lines: [
        `${label}: unknown: GitHub didn't confirm retargeting ${reference} to ${part.intoBranch}, and it doesn't read as retargeted now. It was not sent again; check its base on GitHub before trying again.`,
      ],
    };
  }
};

/**
 * After a merge whose outcome is unknown: one read of the PR decides, and the merge is never sent
 * again (step 1 note).
 */
const settleUnknownMerge = async (
  tools: ActionTools,
  client: GitHubClient,
  repository: Repository,
  part: MergePart,
): Promise<PartResult> => {
  const { label } = repository;
  const reference = `PR #${part.pullRequestNumber}`;
  const after = await readPullRequestOrNothing(client, repository, part.pullRequestNumber);
  if (after !== undefined && after.mergedAt !== null && after.head.sha === part.headSha) {
    const commit = after.mergeCommitSha === null ? "" : ` (${short(after.mergeCommitSha)})`;
    return {
      succeeded: true,
      lines: [
        `${label}: merged ${reference} ${part.branch} → ${part.intoBranch}${commit}; GitHub's answer was unclear, and reading the PR again shows it merged.`,
        ...(await recordFresh(tools, client, repository, part.pullRequestNumber, after)),
      ],
    };
  }
  return {
    succeeded: false,
    lines: [
      `${label}: unknown: GitHub didn't confirm the merge of ${reference}, and it doesn't read as merged now. It was not sent again; check GitHub before trying again.`,
    ],
  };
};

const runMerge = async (
  part: MergePart,
  repository: Repository,
  client: GitHubClient,
  tools: ActionTools,
): Promise<PartResult> => {
  const { label } = repository;
  const reference = `PR #${part.pullRequestNumber}`;
  // Merging into a node that merged meanwhile would land where no one planned.
  if (part.parentPullRequestNumber !== null) {
    const parent = await readPullRequest(client, repository, part.parentPullRequestNumber);
    if (parent.mergedAt !== null || parent.state === "closed") {
      return {
        succeeded: false,
        lines: [
          `${label}: not merged: ${part.intoBranch}'s PR #${part.parentPullRequestNumber} is ${parent.mergedAt === null ? "closed" : "merged"} now; nothing was sent. Sync and plan again.`,
          ...(await recordFresh(tools, client, repository, part.parentPullRequestNumber, parent)),
        ],
      };
    }
  }
  const fresh = await readPullRequest(client, repository, part.pullRequestNumber);
  const refusal = runTimeRefusal(fresh, part);
  if (refusal !== undefined) {
    // What GitHub says now beats the stored copy, e.g. a PR merged by hand meanwhile.
    return {
      succeeded: false,
      lines: [
        `${label}: not merged: ${refusal}.`,
        ...(await recordFresh(tools, client, repository, part.pullRequestNumber, fresh)),
      ],
    };
  }
  try {
    await client.mergePullRequest(repository.owner, repository.name, part.pullRequestNumber, {
      sha: part.headSha,
      mergeMethod: part.mergeMethod,
    });
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    if (error instanceof GitHubApiError && error.outcomeUnknown) {
      return settleUnknownMerge(tools, client, repository, part);
    }
    return {
      succeeded: false,
      lines: [`${label}: not merged: ${describeMergeError(error, tools, reference)}.`],
    };
  }
  return {
    succeeded: true,
    lines: [
      `${label}: merged ${reference} ${part.branch} → ${part.intoBranch} with ${METHOD_WORDS[part.mergeMethod]} at ${short(part.headSha)}. No branch was deleted.`,
      ...(await recordFresh(tools, client, repository, part.pullRequestNumber)),
    ],
  };
};

/** One part, turning anything it throws into that part's failure, so the other parts still run. */
const runPartAlone = async (
  part: StackPart,
  context: ActionExecuteContext,
): Promise<PartResult> => {
  const { tools } = context;
  try {
    const repository = await tools.getRepository(part.repositoryId);
    const client = await tools.githubClient(repository.id);
    return part.step === "retarget"
      ? await runRetarget(part, repository, client, tools)
      : await runMerge(part, repository, client, tools);
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    const label = await tools
      .getRepository(part.repositoryId)
      .then(({ label: found }) => found)
      .catch(() => part.repositoryId);
    const outcome = part.step === "retarget" ? "not retargeted" : "not merged";
    return { succeeded: false, lines: [`${label}: ${outcome}: ${tools.describeFailure(error)}`] };
  }
};

const executeMerge = async (
  plan: ActionPlan,
  context: ActionExecuteContext,
): Promise<ActionOutcome> => {
  const parsed = mergeDataSchema.safeParse(plan.executorData);
  if (!parsed.success) {
    throw new Error("The plan doesn't hold a readable merge; make a new plan.");
  }
  const data = parsed.data;
  const results: PartResult[] = [];
  for (const part of data.parts) {
    // One repo at a time; each part runs, and fails, on its own.
    // eslint-disable-next-line no-await-in-loop
    results.push(await runPartAlone(part, context));
  }
  const failed = results.filter(({ succeeded }) => !succeeded).length;
  const details = results.flatMap(({ lines }) => lines);
  const total = plural(results.length, "repo");
  const retargetOnly = data.parts.every(({ step }) => step === "retarget");
  const what = retargetOnly ? "Retargeting the next PR" : "Merging the next node";
  if (failed === 0) {
    return {
      summary: retargetOnly
        ? `Retargeted the next PR of ${data.featureId}'s stack in ${total}; plan merge next again.`
        : `Merged the next node of ${data.featureId}'s stack in ${total}.`,
      details,
    };
  }
  const summary = `${what} of ${data.featureId}'s stack failed in ${failed} of ${total}.`;
  const failures = details.filter((line) =>
    /: (?:not merged|not retargeted|unknown): /u.test(line),
  );
  throw new ActionFailedWithOutcome([summary, ...failures].join(" "), { summary, details });
};

/**
 * Merge next in stack (docs/05): merges the next node of a feature's stack, leaf-first (docs/04
 * §6), into its parent with the repo's merge method, pinned to the head SHA the plan showed. One
 * node per plan, never chained. A PR into a node merged by hand with a merge commit is retargeted
 * by its own plan first; its merge is planned again once GitHub judged it against the new base.
 * Never deletes a branch, and refuses a repo that would (spec 020 decision 3).
 */
export const mergeStackNextExecutor: ActionExecutor = {
  plan: planMerge,
  execute: executeMerge,
};
