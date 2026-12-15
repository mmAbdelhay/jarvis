import { z } from "zod";

import type {
  ActionAccount,
  ActionNoteRole,
  ActionOutcome,
  ActionPlan,
  ActionStep,
  ChangeSetCommit,
  FeatureDetail,
  FeatureDetailMember,
  PullRequest,
  Repository,
  RepositoryEnvironmentStatus,
} from "@jarvis/core/tracker";

import { ConflictError, ServiceClosedError, SettingsValidationError } from "@jarvis/core/tracker";
import type { CreatePullRequestInput, GitHubClient, GitHubPullRequest } from "../github/client.js";
import { GitHubApiError } from "../github/errors.js";
import { platformOf, readCommitGraph } from "../mirror/commit-reads.js";
import { readMirrorBranchSha } from "../mirror/mirror-git.js";
import { listUnrelatedCommits, trialMerge, type UnrelatedCommit } from "../mirror/mirror-merge.js";
import {
  cherryPickCommits,
  type PickedCommit,
  type SkippedCommit,
} from "../mirror/mirror-worktree.js";
import { KEPT_TO_CONTINUE } from "../settings/action-conflicts.js";
import { objectIdSchema } from "@jarvis/core/tracker";

import { ActionFailedWithOutcome } from "./action-failure.js";
import type { ActionTools, TrackerCopyLink } from "./action-tools.js";
import type {
  ActionBranch,
  ActionExecuteContext,
  ActionExecutor,
  ActionPlanContext,
  ActionPlanDraft,
} from "./executors.js";
import { describeKeptConflict, recordKeptConflict } from "./kept-conflict.js";
import { actionWorktreeId } from "./worktree-sweep.js";

// --- What a confirmed plan carries to the run -------------------------------------------------

const commitSchema = z.strictObject({ sha: objectIdSchema, subject: z.string() });

const partSchema = z.strictObject({
  repositoryId: z.string().min(1),
  route: z.enum(["direct-pr", "copy"]),
  environmentBranch: z.string().min(1),
  environmentSha: objectIdSchema,
  /** The `main` member the PR or the copy comes from. */
  memberBranch: z.string().min(1),
  /** Null when the branch is gone from the remote (flow D). */
  memberSha: objectIdSchema.nullable(),
  copyBranch: z.string().min(1).nullable(),
  /** Copy route only: what to cherry-pick, oldest first. */
  commits: z.array(commitSchema),
  title: z.string().min(1),
  body: z.string(),
});

const sendDataSchema = z.strictObject({
  featureId: z.string().min(1),
  environment: z.string().min(1),
  parts: z.array(partSchema).min(1),
});

type SendPart = z.infer<typeof partSchema>;
type CommitLine = z.infer<typeof commitSchema>;
type SendData = z.infer<typeof sendDataSchema>;

// --- Pure rules --------------------------------------------------------------------------------

/** The copy branch's name from the settings pattern, e.g. `{branch}--{env}` → `fix-x--dev`. Pure. */
export const copyBranchName = (pattern: string, branch: string, environment: string): string =>
  pattern.replaceAll("{branch}", branch).replaceAll("{env}", environment);

/**
 * `wanted` in pick order, oldest first, from a `--topo-order` listing (children first) that holds
 * them all; a change set lists each merge's side after the merge, so its own order won't do. Pure.
 */
export const orderOldestFirst = (
  topoOrder: readonly string[],
  wanted: readonly string[],
): string[] => {
  const position = new Map(topoOrder.map((sha, i) => [sha, i]));
  const missing = wanted.filter((sha) => !position.has(sha));
  if (missing.length > 0) {
    throw new Error(
      `${missing.length} commit(s) of the change set aren't in the branch's history, so their order can't be told.`,
    );
  }
  return [...new Set(wanted)].toSorted(
    (first, second) => (position.get(second) ?? 0) - (position.get(first) ?? 0),
  );
};

export type HeadUsability = { usable: true } | { usable: false; reason: string };

/**
 * Whether a member can still be a PR's head (flow D): only a branch gone from the remote can't. A
 * merged or closed PR with the branch still there goes through the trial merge like any other. Pure.
 */
export const headUsability = (
  member: Pick<FeatureDetailMember, "branchName" | "deletedAt">,
  memberSha: string | null,
): HeadUsability =>
  member.deletedAt !== null || memberSha === null
    ? { usable: false, reason: `${member.branchName} is gone from the remote` }
    : { usable: true };

export const short = (sha: string): string => sha.slice(0, 12);

const LISTED_COMMITS = 20;

/** `abc123 subject; …` with at most 20, then how many more. */
export const listCommits = (commits: readonly CommitLine[]): string => {
  const shown = commits
    .slice(0, LISTED_COMMITS)
    .map(({ sha, subject }) => `${short(sha)} ${subject}`);
  const more = commits.length - shown.length;
  return more > 0 ? `${shown.join("; ")}; and ${more} more` : shown.join("; ");
};

export const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

/** The member PR's title, else the feature's, with the environment. Pure. */
export const pullRequestTitle = (
  featureTitle: string,
  ownPullRequests: ReadonlyArray<Pick<PullRequest, "title" | "updatedAt">>,
  environment: string,
): string => {
  const latest = ownPullRequests.toSorted((first, second) =>
    second.updatedAt.localeCompare(first.updatedAt),
  )[0];
  const title = latest?.title.trim() ?? "";
  return `${title === "" ? featureTitle : title} → ${environment}`;
};

/** Names the feature and lists the commits; nothing local. Pure. */
export const pullRequestBody = (
  feature: Pick<FeatureDetail, "id" | "title">,
  environment: string,
  route: SendPart["route"],
  commits: readonly CommitLine[],
): string => {
  const heading =
    route === "copy" ? "Copied with `cherry-pick -x`, oldest first:" : "Its commits, oldest first:";
  return [
    `Sends ${feature.id} (${feature.title}) to ${environment}.`,
    "",
    heading,
    ...commits.map(({ sha, subject }) => `- ${short(sha)} ${subject}`),
    "",
    "Opened by Jarvis.",
  ].join("\n");
};

// --- Planning ----------------------------------------------------------------------------------

/** A repo part that can't be sent, with why, worded for the plan. */
class PartRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PartRefusal";
  }
}

interface PlannedPart {
  data: SendPart;
  steps: ActionStep[];
  dependsOn: ActionBranch[];
  rewrites: ActionBranch[];
}

interface PlanInput {
  feature: FeatureDetail;
  environment: string;
  cells: readonly RepositoryEnvironmentStatus[];
  copyBranchPattern: string;
  tools: ActionTools;
}

// For the PR body's list only; picks take the history's order (`orderOldestFirst`).
const oldestFirstOf = (commits: readonly ChangeSetCommit[]) =>
  commits.toReversed().map(({ sha, subject }) => ({ sha, subject }));

const planPart = async (input: PlanInput, repository: Repository): Promise<PlannedPart> => {
  const { feature, environment, cells, tools } = input;
  const { id: repositoryId, label } = repository;
  const cell = cells.find((each) => each.repositoryId === repositoryId);
  if (cell?.status === "in") {
    throw new PartRefusal(`${label}: already in ${environment}.`);
  }
  if (cell?.status === "held") {
    throw new PartRefusal(`${label}: held in ${environment}; release the hold first.`);
  }
  if (cell?.status === "blocked-by-stack") {
    throw new PartRefusal(
      `${label}: its stack isn't merged up yet, so it can't go to ${environment}.`,
    );
  }
  const mapped = repository.environments.find((each) => each.environment === environment);
  if (mapped === undefined) {
    throw new PartRefusal(`${label}: has no ${environment} environment.`);
  }
  const environmentBranch = mapped.branch;
  const mains = feature.members.filter(
    (member) => member.repositoryId === repositoryId && member.role === "main",
  );
  const [main] = mains;
  if (main === undefined || mains.length > 1) {
    throw new PartRefusal(
      mains.length === 0
        ? `${label}: ${feature.id} has no main branch here to send.`
        : `${label}: ${feature.id} has ${mains.length} main branches here; a send needs exactly one.`,
    );
  }
  const memberBranch = main.branchName;
  const heads = new Set([
    memberBranch,
    ...feature.members
      .filter(
        (member) =>
          member.repositoryId === repositoryId &&
          member.role === "env-copy" &&
          member.forEnvironment === environment,
      )
      .map(({ branchName }) => branchName),
  ]);
  const repositoryPulls = feature.pullRequests.filter((pull) => pull.repositoryId === repositoryId);
  const alreadyOpen = repositoryPulls.find(
    (pull) =>
      pull.state === "open" && pull.baseRef === environmentBranch && heads.has(pull.headRef),
  );
  if (alreadyOpen !== undefined) {
    throw new PartRefusal(
      `${label}: PR #${alreadyOpen.number} from ${alreadyOpen.headRef} into ${environmentBranch} is already open.`,
    );
  }

  const changeSet = await tools.getChangeSet(repositoryId, memberBranch);
  if (changeSet.commits.length === 0) {
    throw new PartRefusal(`${label}: ${memberBranch} has no commits of its own to send.`);
  }
  const { memberSha, environmentSha } = await tools.readMirror(repositoryId, async (path) => ({
    memberSha: await readMirrorBranchSha(path, memberBranch),
    environmentSha: await readMirrorBranchSha(path, environmentBranch),
  }));
  if (environmentSha === null) {
    throw new PartRefusal(
      `${label}: ${environmentBranch} isn't in the mirror; sync the repo first.`,
    );
  }
  const ownPulls = repositoryPulls.filter((pull) => pull.headRef === memberBranch);
  const title = pullRequestTitle(feature.title, ownPulls, environment);
  const copyable = changeSet.commits.filter(({ origin }) => origin === "commit");
  const resolutions = changeSet.commits.filter(({ origin }) => origin === "merge-resolution");
  const dependsOn: ActionBranch[] = [
    { repositoryId, branch: environmentBranch },
    { repositoryId, branch: memberBranch },
  ];

  // The route is judged on the change set, so it must be of the head the plan records.
  if (memberSha !== null && changeSet.headSha !== memberSha) {
    throw new PartRefusal(
      `${label}: ${memberBranch} moved since its last tracking (${short(changeSet.headSha)} → ${short(memberSha)}); sync the repo and plan again.`,
    );
  }
  const usability = headUsability(main, memberSha);
  const notes: ActionStep[] = [];
  const note = (detail: string, role: ActionNoteRole) => {
    notes.push({ kind: "note", repositoryId, branch: memberBranch, detail, note: role });
  };
  if (usability.usable && memberSha !== null) {
    const ownShas = changeSet.commits.map(({ sha }) => sha);
    const [merge, unrelated] = await tools.readMirror(repositoryId, (path) =>
      Promise.all([
        trialMerge(path, memberSha, { sha: environmentSha }, platformOf(tools)),
        listUnrelatedCommits(path, memberSha, { sha: environmentSha }, ownShas, platformOf(tools)),
      ]),
    );
    if (merge.clean && unrelated.commits.length === 0) {
      const commits = oldestFirstOf(changeSet.commits);
      return {
        data: {
          repositoryId,
          route: "direct-pr",
          environmentBranch,
          environmentSha,
          memberBranch,
          memberSha,
          copyBranch: null,
          commits: [],
          title,
          body: pullRequestBody(feature, environment, "direct-pr", commits),
        },
        steps: [
          {
            kind: "open-pr",
            repositoryId,
            branch: memberBranch,
            detail: `${label}: open a PR ${memberBranch} → ${environmentBranch}, "${title}". It merges cleanly and brings only ${feature.id}'s commits.`,
          },
        ],
        dependsOn,
        rewrites: [],
      };
    }
    if (!merge.clean) {
      note(
        `${label}: merging ${memberBranch} into ${environmentBranch} would conflict in ${merge.conflictingFiles.join(", ")}, so it goes by a copy branch instead.`,
        "reason",
      );
    }
    if (unrelated.commits.length > 0) {
      note(
        unrelatedWarning(label, memberBranch, environmentBranch, feature.id, unrelated.commits),
        "warning",
      );
    }
  } else if (!usability.usable) {
    note(
      `${label}: ${memberBranch} can't be a PR head (${usability.reason}), so the copy is made from its commits.`,
      "reason",
    );
  }

  if (copyable.length === 0) {
    throw new PartRefusal(
      `${label}: ${memberBranch}'s change set holds only merge resolutions, which a cherry-pick can't copy.`,
    );
  }
  const copyBranch = copyBranchName(input.copyBranchPattern, memberBranch, environment);
  if (copyBranch === memberBranch || copyBranch === environmentBranch) {
    throw new PartRefusal(
      `${label}: the copy branch pattern gives ${copyBranch}, which is the branch itself.`,
    );
  }
  const [remoteSha, mirrorSha] = await Promise.all([
    tools.readRemoteBranchSha(repositoryId, copyBranch),
    tools.readMirror(repositoryId, (path) => readMirrorBranchSha(path, copyBranch)),
  ]);
  if (remoteSha !== null || mirrorSha !== null) {
    throw new PartRefusal(
      `${label}: the copy branch ${copyBranch} already exists on the remote, so a new copy can't be made there.`,
    );
  }
  const topoOrder = await tools.readMirror(repositoryId, (path) =>
    readCommitGraph(path, [changeSet.headSha], [changeSet.forkPointSha], platformOf(tools)),
  );
  const subjects = new Map(copyable.map(({ sha, subject }) => [sha, subject]));
  const commits = orderOldestFirst(
    topoOrder.map(({ sha }) => sha),
    copyable.map(({ sha }) => sha),
  ).map((sha) => ({ sha, subject: subjects.get(sha) ?? "" }));
  if (resolutions.length > 0) {
    note(
      `${label}: warning: not copied: ${plural(resolutions.length, "merge resolution")} in ${memberBranch} (${listCommits(resolutions)}). A cherry-pick can't carry what was changed while merging; check the copy for it.`,
      "warning",
    );
  }
  const copy = { repositoryId, branch: copyBranch };
  return {
    data: {
      repositoryId,
      route: "copy",
      environmentBranch,
      environmentSha,
      memberBranch,
      memberSha,
      copyBranch,
      commits,
      title,
      body: pullRequestBody(feature, environment, "copy", commits),
    },
    steps: [
      ...notes,
      {
        kind: "create-branch",
        ...copy,
        detail: `${label}: create ${copyBranch} from ${environmentBranch} at ${short(environmentSha)}.`,
      },
      {
        kind: "cherry-pick",
        ...copy,
        detail: `${label}: cherry-pick -x ${plural(commits.length, "commit")} of ${memberBranch} onto ${copyBranch}, oldest first: ${listCommits(commits)}.`,
      },
      {
        kind: "push",
        ...copy,
        detail: `${label}: push ${copyBranch} as a new branch; the push expects it to be absent.`,
      },
      {
        kind: "open-pr",
        ...copy,
        detail: `${label}: open a PR ${copyBranch} → ${environmentBranch}, "${title}".`,
      },
      {
        kind: "note",
        ...copy,
        detail: `${label}: link ${copyBranch} to ${feature.id} as its ${environment} copy (env-copy of ${memberBranch}).`,
      },
    ],
    dependsOn: [...dependsOn, copy],
    rewrites: [copy],
  };
};

const unrelatedWarning = (
  label: string,
  memberBranch: string,
  environmentBranch: string,
  featureId: string,
  commits: readonly UnrelatedCommit[],
): string =>
  `${label}: warning: a PR from ${memberBranch} into ${environmentBranch} would also bring ${plural(commits.length, "commit")} not part of ${featureId}: ${listCommits(commits)}. The copy branch carries only ${featureId}'s own commits.`;

const requireTarget = (
  target: ActionPlanContext["target"],
): { featureId: string; environment: string } => {
  if (target.featureId === undefined) {
    throw new SettingsValidationError("target.feature", "Name the feature to send");
  }
  if (target.environment === undefined) {
    throw new SettingsValidationError("target.environment", "Name the environment to send it to");
  }
  return { featureId: target.featureId, environment: target.environment };
};

/** `planPart`, or why the repo isn't sent, always naming the repo. */
const planPartAlone = async (
  input: PlanInput,
  repositoryId: string,
): Promise<PlannedPart | string> => {
  let label = repositoryId;
  try {
    const repository = await input.tools.getRepository(repositoryId);
    label = repository.label;
    return await planPart(input, repository);
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    return error instanceof PartRefusal
      ? error.message
      : `${label}: ${input.tools.describeFailure(error)}`;
  }
};

const planSend = async ({ target, tools }: ActionPlanContext): Promise<ActionPlanDraft> => {
  const { featureId, environment } = requireTarget(target);
  const [feature, report, settings] = await Promise.all([
    tools.getFeature(featureId),
    tools.getFeatureStatus(featureId),
    tools.getSettings(),
  ]);
  const cells =
    report.status.environments.find((cell) => cell.environment === environment)?.repositories ?? [];
  const asked = target.repositoryIds;
  const stranger = asked?.find((repositoryId) => !feature.repositoryIds.includes(repositoryId));
  if (stranger !== undefined) {
    const { label } = await tools.getRepository(stranger);
    throw new SettingsValidationError(
      "target.repositories",
      `${label} isn't one of ${feature.id}'s repos`,
    );
  }
  // By default, every repo not yet in the environment and not held there.
  const repositoryIds =
    asked ??
    feature.repositoryIds.filter((repositoryId) => {
      const status = cells.find((cell) => cell.repositoryId === repositoryId)?.status;
      return status !== "in" && status !== "held";
    });
  if (repositoryIds.length === 0) {
    throw new ConflictError(
      `${feature.id} is already in ${environment}, or held there, in every repo.`,
    );
  }
  const input: PlanInput = {
    feature,
    environment,
    cells,
    copyBranchPattern: settings.copyBranchPattern,
    tools,
  };
  const planned: PlannedPart[] = [];
  const refusals: string[] = [];
  for (const repositoryId of repositoryIds) {
    // One repo at a time: each reads its own mirror, and the order is the repo list's.
    // eslint-disable-next-line no-await-in-loop
    const outcome = await planPartAlone(input, repositoryId);
    if (typeof outcome === "string") {
      refusals.push(outcome);
    } else {
      planned.push(outcome);
    }
  }
  if (planned.length === 0) {
    throw new ConflictError(`Nothing to send to ${environment}: ${refusals.join(" ")}`);
  }
  const data: SendData = {
    featureId: feature.id,
    environment,
    parts: planned.map((part) => part.data),
  };
  return {
    steps: [
      ...refusals.map(
        (detail): ActionStep => ({
          kind: "note",
          detail: `Not sent: ${detail}`,
          note: "not-sent",
        }),
      ),
      ...planned.flatMap((part) => part.steps),
    ],
    repositoryIds: planned.map((part) => part.data.repositoryId),
    expectedConflicts: [],
    dependsOn: planned.flatMap((part) => part.dependsOn),
    rewrites: planned.flatMap((part) => part.rewrites),
    executorData: data,
  };
};

// --- Running -----------------------------------------------------------------------------------

interface PartResult {
  succeeded: boolean;
  /** Stopped on a cherry-pick conflict whose worktree is kept for a continue or an abort. */
  conflict?: true;
  lines: string[];
}

const sameFullName = (fullName: string | null, repository: Repository): boolean =>
  fullName !== null &&
  fullName.toLowerCase() === `${repository.owner}/${repository.name}`.toLowerCase();

/** The open PR from `head` into `base` of the repo itself, if GitHub lists one. */
const findOpenPullRequest = async (
  client: GitHubClient,
  repository: Repository,
  head: string,
  base: string,
): Promise<GitHubPullRequest | undefined> => {
  const matches = (pull: {
    head: { ref: string; repositoryFullName: string | null };
    base: { ref: string };
  }) =>
    pull.head.ref === head &&
    pull.base.ref === base &&
    sameFullName(pull.head.repositoryFullName, repository);
  const listed = await client.listPullRequests(repository.owner, repository.name, {
    state: "open",
    stopWhen: matches,
  });
  const found = listed.notModified ? undefined : listed.data.find(matches);
  if (found === undefined) {
    return undefined;
  }
  const read = await client.getPullRequest(repository.owner, repository.name, found.number);
  return read.notModified ? undefined : read.data;
};

export interface OpenedPullRequest {
  pull: GitHubPullRequest;
  /** GitHub already had this PR open; nothing new was opened. */
  alreadyOpen: boolean;
}

/**
 * Opens the PR once. When GitHub's answer is lost (`outcomeUnknown`), it looks for the PR before
 * saying anything: never a blind retry, which could open it twice. When GitHub says one is already
 * open for this head and base, that one is the answer.
 */
const openPullRequest = async (
  client: GitHubClient,
  repository: Repository,
  input: CreatePullRequestInput,
): Promise<OpenedPullRequest> => {
  try {
    return {
      pull: await client.createPullRequest(repository.owner, repository.name, input),
      alreadyOpen: false,
    };
  } catch (error) {
    if (!(error instanceof GitHubApiError)) {
      throw error;
    }
    if (error.kind === "pull-request-exists") {
      const open = await findOpenPullRequest(client, repository, input.head, input.base);
      if (open === undefined) {
        throw error;
      }
      return { pull: open, alreadyOpen: true };
    }
    if (!error.outcomeUnknown) {
      throw error;
    }
    const found = await findOpenPullRequest(client, repository, input.head, input.base).catch(
      () => undefined,
    );
    if (found !== undefined) {
      return { pull: found, alreadyOpen: false };
    }
    throw new Error(
      `GitHub didn't answer whether the PR ${input.head} → ${input.base} was opened, and none was found; check GitHub before trying again.`,
      { cause: error },
    );
  }
};

export const describeSkipped = (skipped: readonly SkippedCommit[]): string =>
  skipped
    .map(
      ({ sha, reason }) => `${short(sha)} (${reason === "empty" ? "already applied" : "a merge"})`,
    )
    .join(", ");

export const describePicks = (
  picked: readonly PickedCommit[],
  skipped: readonly SkippedCommit[],
): string =>
  `${plural(picked.length, "commit")} picked${skipped.length === 0 ? "" : `, skipped ${describeSkipped(skipped)}`}`;

type CopyRun =
  | { kind: "conflict"; sha: string; files: string[] }
  | { kind: "nothing-left"; skipped: SkippedCommit[] }
  | { kind: "lease-failed" | "rejected" }
  | { kind: "pushed"; headSha: string; picked: PickedCommit[]; skipped: SkippedCommit[] };

interface PartRun {
  part: SendPart;
  plan: ActionPlan;
  data: SendData;
  repository: Repository;
  account: ActionAccount;
  context: ActionExecuteContext;
}

/** Opens a non-draft PR `head → base` once (see `openPullRequest`) and stores it at once. */
export const openAndRecordPullRequest = async (
  tools: ActionTools,
  repository: Repository,
  input: { title: string; body: string; head: string; base: string },
): Promise<OpenedPullRequest> => {
  const client = await tools.githubClient(repository.id);
  const opened = await openPullRequest(client, repository, { ...input, draft: false });
  // Stored at once, so the matrix shows ⏳ before the next sync.
  await tools.recordPullRequest(repository.id, opened.pull);
  return opened;
};

const openAndRecord = ({ part, repository, context }: PartRun, head: string) =>
  openAndRecordPullRequest(context.tools, repository, {
    title: part.title,
    body: part.body,
    head,
    base: part.environmentBranch,
  });

export const describeOpened = (
  label: string,
  { pull, alreadyOpen }: OpenedPullRequest,
  head: string,
  base: string,
): string =>
  alreadyOpen
    ? `${label}: PR #${pull.number} ${head} → ${base} was already open: ${pull.url}`
    : `${label}: opened PR #${pull.number} ${head} → ${base}: ${pull.url}`;

const runDirect = async (run: PartRun): Promise<PartResult> => {
  const { part, repository, context } = run;
  const { label } = repository;
  // The PR's head is a live branch: open it only while the remote still has what was confirmed.
  const [memberOnRemote, environmentOnRemote] = await Promise.all([
    context.tools.readRemoteBranchSha(repository.id, part.memberBranch),
    context.tools.readRemoteBranchSha(repository.id, part.environmentBranch),
  ]);
  const moved = [
    ...(memberOnRemote === part.memberSha ? [] : [part.memberBranch]),
    ...(environmentOnRemote === part.environmentSha ? [] : [part.environmentBranch]),
  ];
  if (moved.length > 0) {
    return {
      succeeded: false,
      lines: [
        `${label}: failed: ${moved.join(" and ")} moved on the remote since the plan was made; nothing was opened. Sync and make a new plan.`,
      ],
    };
  }
  const opened = await openAndRecord(run, part.memberBranch);
  const lines = [describeOpened(label, opened, part.memberBranch, part.environmentBranch)];
  if (opened.pull.head.sha !== part.memberSha) {
    lines.push(
      `${label}: warning: PR #${opened.pull.number} heads ${short(opened.pull.head.sha)}, not the confirmed ${short(part.memberSha ?? "")}; check what it brings.`,
    );
  }
  return { succeeded: true, lines };
};

export const describeLinkRefusal = (
  label: string,
  copyBranch: string,
  featureId: string,
  link: TrackerCopyLink,
): string[] => {
  if (link.linked) {
    return [];
  }
  return [
    link.reason === "manual-member"
      ? `${label}: ${copyBranch} isn't linked to ${featureId}: you placed it in another feature, and it stays there as you set it.`
      : `${label}: ${copyBranch} isn't linked to ${featureId}: you unlinked it from there, and it stays unlinked as you set it.`,
  ];
};

/** The copy's guard entry, as the plan was confirmed: a new branch the guard allowed. */
const copyIsGuarded = (plan: ActionPlan, part: SendPart): boolean =>
  plan.guard.some(
    (result) =>
      result.repositoryId === part.repositoryId &&
      result.branch === part.copyBranch &&
      result.verdict === "allowed" &&
      result.leaseSha === null,
  );

const runCopy = async (run: PartRun): Promise<PartResult> => {
  const { part, plan, data, repository, account, context } = run;
  const { label } = repository;
  const copyBranch = part.copyBranch;
  // Defence in depth: a push the confirmed guard didn't allow as a new branch never runs.
  if (copyBranch === null || !copyIsGuarded(plan, part)) {
    return {
      succeeded: false,
      lines: [
        `${label}: failed: the plan's force-push guard didn't allow the copy branch as a new branch; nothing was pushed.`,
      ],
    };
  }
  const committer = { name: account.commitName, email: account.commitEmail };
  const result = await context.tools.inWorktree(
    repository.id,
    {
      id: actionWorktreeId(context.actionId, repository.id),
      startSha: part.environmentSha,
      committer,
      // A recorded conflict keeps its worktree for a continue or an abort (docs/05 step 3).
      keep: (run: CopyRun) => run.kind === "conflict",
    },
    async (session): Promise<CopyRun> => {
      const { mirrorPath, worktreePath, baseEnvironment } = session;
      const picks = await cherryPickCommits({
        ...platformOf(context.tools),
        mirrorPath,
        worktreePath,
        shas: part.commits.map(({ sha }) => sha),
        committerName: committer.name,
        committerEmail: committer.email,
        keepConflict: true,
      });
      if (picks.conflict) {
        await recordKeptConflict({
          tools: context.tools,
          actionId: context.actionId,
          session,
          repositoryId: repository.id,
          featureId: data.featureId,
          environment: data.environment,
          environmentBranch: part.environmentBranch,
          environmentSha: part.environmentSha,
          copyBranch,
          copySha: null,
          sourceBranch: part.memberBranch,
          conflictSha: picks.sha,
          files: picks.files,
          picks: part.commits,
          details: { kind: "send", title: part.title, body: part.body, openPullRequest: null },
        });
        return { kind: "conflict", sha: picks.sha, files: picks.files };
      }
      const last = picks.picked.at(-1);
      if (last === undefined) {
        return { kind: "nothing-left", skipped: picks.skipped };
      }
      // Through the plan's guard entry: a new branch, so the lease expects it absent.
      const pushed = await context.tools.pushRewrittenBranch(plan, {
        repositoryId: repository.id,
        branch: copyBranch,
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
      lines: [describeKeptConflict(label, result.sha, copyBranch, result.files)],
    };
  }
  if (result.kind === "nothing-left") {
    return {
      succeeded: false,
      lines: [
        `${label}: failed: every commit is already in ${part.environmentBranch} (skipped ${describeSkipped(result.skipped)}); nothing was pushed.`,
      ],
    };
  }
  if (result.kind !== "pushed") {
    return {
      succeeded: false,
      lines: [
        result.kind === "lease-failed"
          ? `${label}: failed: ${copyBranch} appeared on the remote before the push; nothing was pushed.`
          : `${label}: failed: the remote refused the push of ${copyBranch}; nothing was pushed.`,
      ],
    };
  }
  const lines = [
    `${label}: pushed ${copyBranch} (${describePicks(result.picked, result.skipped)}).`,
  ];
  try {
    const link = await context.tools.recordTrackerCopy({
      featureId: data.featureId,
      repositoryId: repository.id,
      branch: copyBranch,
      headSha: result.headSha,
      environmentBranch: part.environmentBranch,
      environmentSha: part.environmentSha,
      environment: data.environment,
      sourceBranch: part.memberBranch,
      detail: `Copy of ${part.memberBranch} made by the tracker for ${data.environment}`,
    });
    lines.push(...describeLinkRefusal(label, copyBranch, data.featureId, link));
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    lines.push(
      `${label}: couldn't link ${copyBranch} to ${data.featureId} yet (${context.tools.describeFailure(error)}); the next sync groups it.`,
    );
  }
  try {
    const opened = await openAndRecord(run, copyBranch);
    lines.push(describeOpened(label, opened, copyBranch, part.environmentBranch));
    return { succeeded: true, lines };
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    lines.push(
      `${label}: failed: ${copyBranch} is pushed, but opening its PR failed: ${context.tools.describeFailure(error)} The branch stays on GitHub; open its PR there.`,
    );
    return { succeeded: false, lines };
  }
};

const runPart = async (
  part: SendPart,
  plan: ActionPlan,
  data: SendData,
  context: ActionExecuteContext,
): Promise<PartResult> => {
  const repository = await context.tools.getRepository(part.repositoryId);
  const recorded = (branch: string) =>
    plan.preconditions.find(
      (precondition) =>
        precondition.repositoryId === part.repositoryId && precondition.branch === branch,
    )?.sha;
  // The freshness check passed on the preconditions; the route was chosen on these SHAs.
  if (
    recorded(part.environmentBranch) !== part.environmentSha ||
    recorded(part.memberBranch) !== part.memberSha
  ) {
    return {
      succeeded: false,
      lines: [
        `${repository.label}: failed: ${part.memberBranch} or ${part.environmentBranch} moved while the plan was made; make a new plan.`,
      ],
    };
  }
  const account = plan.accounts.find(({ repositoryId }) => repositoryId === part.repositoryId);
  if (account === undefined) {
    return {
      succeeded: false,
      lines: [`${repository.label}: failed: the plan names no account for this repo.`],
    };
  }
  const run: PartRun = { part, plan, data, repository, account, context };
  return part.route === "direct-pr" ? runDirect(run) : runCopy(run);
};

/** `runPart`, turning anything it throws into that part's failure, so the other parts still run. */
const runPartAlone = async (
  part: SendPart,
  plan: ActionPlan,
  data: SendData,
  context: ActionExecuteContext,
): Promise<PartResult> => {
  try {
    return await runPart(part, plan, data, context);
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    const label = await context.tools
      .getRepository(part.repositoryId)
      .then(({ label: found }) => found)
      .catch(() => part.repositoryId);
    return {
      succeeded: false,
      lines: [`${label}: failed: ${context.tools.describeFailure(error)}`],
    };
  }
};

const executeSend = async (
  plan: ActionPlan,
  context: ActionExecuteContext,
): Promise<ActionOutcome> => {
  const parsed = sendDataSchema.safeParse(plan.executorData);
  if (!parsed.success) {
    throw new Error("The plan doesn't hold a readable send; make a new plan.");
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
  const stopped =
    conflicts === 0
      ? ""
      : ` ${conflicts} of ${plural(results.length, "repo")} stopped on a conflict${KEPT_TO_CONTINUE}`;
  if (failed === 0) {
    // With a conflict recorded, the run ends in `conflict`, not `succeeded`.
    return {
      summary:
        conflicts === 0
          ? `Sent ${data.featureId} to ${data.environment} in ${plural(results.length, "repo")}.`
          : `Sending ${data.featureId} to ${data.environment}:${stopped}`,
      details,
    };
  }
  const summary = `Sending ${data.featureId} to ${data.environment} failed in ${failed} of ${plural(results.length, "repo")}.${stopped}`;
  throw new ActionFailedWithOutcome(
    [summary, ...details.filter((line) => line.includes(": failed: "))].join(" "),
    { summary, details },
  );
};

/** Send to environment (docs/05): a PR `member → env branch`, or a copy branch and its PR. */
export const sendToEnvironmentExecutor: ActionExecutor = {
  plan: planSend,
  execute: executeSend,
};
