// Stacks (docs/04 §6) on plain data: tree, per-node state, merge order, collapse and warnings.
import type {
  BranchPresenceOverall,
  ChangeSetCommit,
  EnvironmentStatusCommit,
  FeatureMember,
  PullRequest,
  PullRequestMergeableState,
  Repository,
  StackCollapse,
  StackEnvironmentWarning,
  StackMerge,
  StackNode,
  StackPresence,
  StackProblem,
  StackPullRequest,
  StackRebase,
  StackTree,
  TrackedBranch,
} from "../model.js";

import type { BranchChangeSetReading } from "./copy-drift.js";
import { pullRequestStatus } from "./environment-status.js";
import type { RepositoryEnvironmentKey } from "./roll-up.js";

/** Whether a branch's change set is present on another branch, or why that couldn't be read. */
export type BranchPresenceAnswer = BranchPresenceAnswerRead | BranchPresenceAnswerUnreadable;

interface BranchPresenceAnswerBase {
  repositoryId: string;
  branchName: string;
  /** The branch it was checked against: the node's parent, or its `main`. */
  againstBranch: string;
}

export interface BranchPresenceAnswerRead extends BranchPresenceAnswerBase {
  state: "read";
  overall: BranchPresenceOverall;
}

export interface BranchPresenceAnswerUnreadable extends BranchPresenceAnswerBase {
  state: "unreadable";
  detail: string;
}

export interface StackTreeInput {
  featureId: string;
  repository: Repository;
  /** The feature's members; its `main` and `stack` members in this repo are used. */
  members: readonly FeatureMember[];
  pullRequests: readonly PullRequest[];
  /** Change sets of the mains and stack nodes. */
  changeSets: readonly BranchChangeSetReading[];
  /** Each node against its parent branch (merged by presence) and against its main (collapse). */
  presence: readonly BranchPresenceAnswer[];
  /** The repo's tracked branches; a node's `deletedAt` can make it abandoned. Absent: none is. */
  branches?: readonly TrackedBranch[];
  /** The `owner/name` the last sync read, which follows a rename before the settings do. */
  syncedFullName?: string;
}

/** GitHub merges these; `blocked`, `behind`, `dirty`, `draft` and `unknown` it won't, or not yet. */
const MERGEABLE_STATES: ReadonlySet<PullRequestMergeableState> = new Set([
  "clean",
  "unstable",
  "has_hooks",
]);

const byText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

/** A child's own commits: its change set holds its parent's too (005 rule 5), so drop those by SHA. */
export const subtractParentCommits = (
  child: readonly ChangeSetCommit[],
  parent: readonly ChangeSetCommit[],
): ChangeSetCommit[] => {
  const parentShas = new Set(parent.map((each) => each.sha));
  return child.filter((each) => !parentShas.has(each.sha));
};

const listed = (each: ChangeSetCommit, branchName: string): EnvironmentStatusCommit => ({
  sha: each.sha,
  subject: each.subject,
  branchName,
});

type Readable =
  | { commits: ChangeSetCommit[]; headSha: string }
  | { unreadable: { branchName: string; detail: string } };

const readCommits = (input: StackTreeInput, branchName: string): Readable => {
  const repositoryId = input.repository.id;
  const unreadable = (detail: string): Readable => ({ unreadable: { branchName, detail } });
  const reading = input.changeSets.find(
    (each) => each.repositoryId === repositoryId && each.branchName === branchName,
  );
  if (reading === undefined) {
    return unreadable("not read");
  }
  if (reading.state === "unreadable") {
    return unreadable(reading.detail);
  }
  if (reading.changeSet.repositoryId !== repositoryId) {
    return unreadable("change set is for another repo");
  }
  if (reading.changeSet.branch !== branchName) {
    return unreadable("change set is for another branch");
  }
  return { commits: reading.changeSet.commits, headSha: reading.changeSet.headSha };
};

const presenceOf = (
  input: StackTreeInput,
  branchName: string,
  againstBranch: string | null,
): BranchPresenceAnswer | undefined =>
  againstBranch === null
    ? undefined
    : input.presence.find(
        (each) =>
          each.repositoryId === input.repository.id &&
          each.branchName === branchName &&
          each.againstBranch === againstBranch,
      );

// `no-commits` can't say anything landed; an empty change set is never `in`.
const stackPresence = (answer: BranchPresenceAnswer | undefined): StackPresence => {
  if (answer === undefined || answer.state === "unreadable" || answer.overall === "no-commits") {
    return "unknown";
  }
  return answer.overall === "all" ? "present" : "not-present";
};

const byNumber = (left: PullRequest, right: PullRequest): number => left.number - right.number;

// A fork's PR names a branch of the fork, even when the name matches a member.
const repositoryPullRequests = (input: StackTreeInput): PullRequest[] => {
  const fullName = (
    input.syncedFullName ?? `${input.repository.owner}/${input.repository.name}`
  ).toLowerCase();
  return input.pullRequests
    .filter(
      (pull) =>
        pull.repositoryId === input.repository.id &&
        pull.headRepositoryFullName?.toLowerCase() === fullName,
    )
    .sort(byNumber);
};

/**
 * Depth per node by walking parent links (null when detached): a `main` parent gives depth 1, a
 * stack parent one more. A parent that's neither, or a loop, detaches the node and all under it.
 */
const placeNodes = (
  nodes: readonly FeatureMember[],
  mainBranches: ReadonlySet<string>,
): { depths: Map<string, number | null>; problems: StackProblem[] } => {
  const byBranch = new Map(nodes.map((each) => [each.branchName, each]));
  const depths = new Map<string, number | null>();
  const problems: StackProblem[] = [];
  for (const start of nodes) {
    const path: string[] = [];
    let current: string | undefined = start.branchName;
    while (current !== undefined && !depths.has(current)) {
      const cycleStart = path.indexOf(current);
      if (cycleStart !== -1) {
        const cycle = path.slice(cycleStart);
        problems.push({ kind: "cycle", branches: [...cycle].sort(byText) });
        for (const branch of cycle) {
          depths.set(branch, null);
        }
        break;
      }
      path.push(current);
      const parentBranch: string | null = byBranch.get(current)?.parentBranch ?? null;
      if (parentBranch !== null && mainBranches.has(parentBranch)) {
        depths.set(current, 1);
        break;
      }
      if (parentBranch === null || !byBranch.has(parentBranch)) {
        problems.push({ kind: "unknown-parent", branchName: current, parentBranch });
        depths.set(current, null);
        break;
      }
      current = parentBranch;
    }
    // Unwind from where the walk stopped: each node sits one below its parent, or is detached with it.
    let top = current === undefined ? null : (depths.get(current) ?? null);
    for (const branch of path.reverse()) {
      if (depths.has(branch)) {
        top = depths.get(branch) ?? null;
        continue;
      }
      top = top === null ? null : top + 1;
      depths.set(branch, top);
    }
  }
  problems.sort((left, right) => byText(problemKey(left), problemKey(right)));
  return { depths, problems };
};

const problemKey = (problem: StackProblem): string =>
  problem.kind === "cycle" ? (problem.branches[0] ?? "") : problem.branchName;

// A PR may be retargeted to an ancestor once the parent merged, so the chain is searched nearest first.
const pullRequestsUpChain = (
  pulls: readonly PullRequest[],
  node: FeatureMember,
  ancestors: readonly string[],
): PullRequest[] =>
  ancestors.flatMap((base) =>
    pulls.filter((pull) => pull.headRef === node.branchName && pull.baseRef === base),
  );

const toStackPullRequest = (found: PullRequest): StackPullRequest => ({
  ...pullRequestStatus(found),
  mergeableState: found.mergeableState,
});

const trackedBranch = (input: StackTreeInput, branchName: string): TrackedBranch | undefined =>
  input.branches?.find(
    (each) => each.repositoryId === input.repository.id && each.name === branchName,
  );

// A merge commit keeps the head in its base; a base rewritten without it dropped the merge.
const baseHoldsHead = (input: StackTreeInput, baseBranch: string, headSha: string): boolean => {
  const base = readCommits(input, baseBranch);
  return !("commits" in base) || base.commits.some((each) => each.sha === headSha);
};

/** A node's merge and the branch it went into: its parent, or the ancestor a retargeted PR named. */
interface FoundMerge {
  merge: StackMerge;
  into: string;
}

// An open PR up the chain, or a head that moved on, means the branch was reused after its merge.
const findMerge = (
  input: StackTreeInput,
  chainPulls: readonly PullRequest[],
  node: FeatureMember,
  headSha: string | null,
  ownCommits: readonly ChangeSetCommit[] | null,
): FoundMerge | null => {
  const byPull = chainPulls.some((pull) => pull.state === "open")
    ? undefined
    : chainPulls.find(
        (pull) =>
          pull.state === "merged" &&
          pull.headSha === headSha &&
          (pull.mergeMethodGuess !== "merge" || baseHoldsHead(input, pull.baseRef, pull.headSha)),
      );
  if (byPull !== undefined) {
    return {
      merge: { by: "pull-request", pullRequestNumber: byPull.number },
      into: byPull.baseRef,
    };
  }
  // Nothing of its own landed: presence of its parent's commits says nothing about it.
  if (node.parentBranch === null || (ownCommits !== null && ownCommits.length === 0)) {
    return null;
  }
  return stackPresence(presenceOf(input, node.branchName, node.parentBranch)) === "present"
    ? { merge: { by: "presence" }, into: node.parentBranch }
    : null;
};

// Deleted with nothing merged or open: given up, so it can't hold the stack back.
const isAbandoned = (
  input: StackTreeInput,
  chainPulls: readonly PullRequest[],
  node: FeatureMember,
): boolean => {
  const branch = trackedBranch(input, node.branchName);
  if (branch === undefined || branch.deletedAt === null) {
    return false;
  }
  return chainPulls.every((pull) => pull.state === "closed");
};

// Ordinary commits only: a merge resolution's patch-id names its parents (as in copy drift).
const comparablePatchId = (each: ChangeSetCommit): string | null =>
  each.origin === "commit" ? each.patchId : null;

/**
 * docs/04 §6 for a feature's `stack` members in one repo, rooted at its `main` members.
 * - PRs of a node: from the same repo, into its parent or an ancestor up to its main (a retarget),
 *   nearest ancestor first.
 * - Merged: a merged PR of the node whose head is the node's current change-set head (for a
 *   deleted, unreadable branch, its stored head), while none is open, and, if guessed `merge`,
 *   whose head is still in its base's change set when readable; else, for a node with own
 *   commits, a presence answer of the node against the parent branch reading `all`.
 * - Abandoned: its branch is deleted and it has no PR but closed ones. Shown, but left out of
 *   collapse, merge order and blocking.
 * - Needs rebase, only for an attached, unmerged node: `parent-squashed` when the parent's merged
 *   PR into its own parent was a squash or rebase and the node's change set still holds any of
 *   that PR's commits: its head SHA, or, for the PR it was found merged by, any of the parent's
 *   own commits while they read; `parent-moved` when the parent isn't merged and was rewritten: a node commit
 *   has a parent commit's non-null patch-id under another SHA. `parentAhead` lists the parent
 *   commits the node lacks by SHA, as information.
 * - On main: its answer against its main (or the only main), lifted to present when it's merged
 *   into a branch that is present on main, up the chain; nothing short of present lifts it.
 * - Collapse: every node not abandoned, detached ones too, on main.
 */
export const stackTree = (input: StackTreeInput): StackTree => {
  const repositoryId = input.repository.id;
  const inRepository = input.members.filter((each) => each.repositoryId === repositoryId);
  const mainBranches = inRepository
    .filter((each) => each.role === "main")
    .map((each) => each.branchName)
    .sort(byText);
  const mainSet = new Set(mainBranches);
  const members = inRepository
    .filter((each) => each.role === "stack")
    .sort((left, right) => byText(left.branchName, right.branchName));
  const byBranch = new Map(members.map((each) => [each.branchName, each]));
  const { depths, problems } = placeNodes(members, mainSet);
  const depthOf = (branch: string): number | null => depths.get(branch) ?? null;
  const pulls = repositoryPullRequests(input);

  const childrenOf = (branch: string): string[] =>
    members
      .filter((each) => each.parentBranch === branch && depthOf(each.branchName) !== null)
      .map((each) => each.branchName);

  // The main a node's chain reaches; a detached node falls back to the only main, if one.
  const mainOf = (member: FeatureMember): string | null => {
    let current: FeatureMember | undefined = member;
    if (depthOf(member.branchName) === null) {
      return mainBranches.length === 1 ? (mainBranches[0] ?? null) : null;
    }
    while (current !== undefined && current.parentBranch !== null) {
      if (mainSet.has(current.parentBranch)) {
        return current.parentBranch;
      }
      current = byBranch.get(current.parentBranch);
    }
    return null;
  };

  const readParent = (member: FeatureMember): Readable | undefined =>
    member.parentBranch === null ? undefined : readCommits(input, member.parentBranch);
  // Null when either side can't be read.
  const ownCommitsOf = (member: FeatureMember): ChangeSetCommit[] | null => {
    const own = readCommits(input, member.branchName);
    const parent = readParent(member);
    return "commits" in own && parent !== undefined && "commits" in parent
      ? subtractParentCommits(own.commits, parent.commits)
      : null;
  };

  // The parent, its parent and so on up to the main, nearest first; stops at a gap or a loop.
  const ancestorsOf = (member: FeatureMember): string[] => {
    const chain: string[] = [];
    let current = member.parentBranch;
    while (current !== null && current !== member.branchName && !chain.includes(current)) {
      chain.push(current);
      if (mainSet.has(current)) {
        break;
      }
      current = byBranch.get(current)?.parentBranch ?? null;
    }
    return chain;
  };
  const chainPullsOf = (member: FeatureMember): PullRequest[] =>
    pullRequestsUpChain(pulls, member, ancestorsOf(member));

  // A deleted branch can't be read; its last stored head still names what its merged PR took.
  const mergeHeadOf = (member: FeatureMember): string | null => {
    const own = readCommits(input, member.branchName);
    if ("headSha" in own) {
      return own.headSha;
    }
    const branch = trackedBranch(input, member.branchName);
    return branch !== undefined && branch.deletedAt !== null ? branch.headSha : null;
  };

  const merges = new Map(
    members.map((each) => [
      each.branchName,
      findMerge(input, chainPullsOf(each), each, mergeHeadOf(each), ownCommitsOf(each)),
    ]),
  );

  // Present on main, or merged into a branch that is (mains are); attached nodes only, so no loop.
  const onMainCache = new Map<string, StackPresence>();
  const onMainOf = (member: FeatureMember): StackPresence => {
    const cached = onMainCache.get(member.branchName);
    if (cached !== undefined) {
      return cached;
    }
    const direct = stackPresence(presenceOf(input, member.branchName, mainOf(member)));
    let result: StackPresence = direct;
    const found = merges.get(member.branchName);
    if (direct !== "present" && found != null && depthOf(member.branchName) !== null) {
      const intoMember = byBranch.get(found.into);
      const intoOnMain: StackPresence = mainSet.has(found.into)
        ? "present"
        : intoMember === undefined
          ? "unknown"
          : onMainOf(intoMember);
      // Merged into a branch on main, its own reading may be a squash's leftovers; nothing less lifts it.
      if (intoOnMain === "present") {
        result = "present";
      }
    }
    onMainCache.set(member.branchName, result);
    return result;
  };

  // The base of each node's open PR, so merge order can tell a retargeted PR from one into a merged parent.
  const openBases = new Map<string, string>();

  const buildNode = (member: FeatureMember): StackNode => {
    const { branchName, parentBranch } = member;
    const depth = depthOf(branchName);
    const chainPulls = chainPullsOf(member);
    const open = chainPulls.find((pull) => pull.state === "open");
    if (open !== undefined) {
      openBases.set(branchName, open.baseRef);
    }
    const pullRequest = open === undefined ? null : toStackPullRequest(open);
    const merged = merges.get(branchName)?.merge ?? null;
    const node: StackNode = {
      branchName,
      parentBranch,
      depth,
      children: childrenOf(branchName),
      pullRequest,
      merged,
      abandoned: isAbandoned(input, chainPulls, member),
      needsRebase: null,
      parentAhead: [],
      conflict: pullRequest?.mergeableState === "dirty",
      mergeable:
        merged === null &&
        pullRequest !== null &&
        !pullRequest.flags.includes("draft") &&
        MERGEABLE_STATES.has(pullRequest.mergeableState),
      onMain: onMainOf(member),
      ownCommits: null,
    };
    const own = readCommits(input, branchName);
    const parent = readParent(member);
    const firstUnreadable =
      "unreadable" in own
        ? own
        : parent !== undefined && "unreadable" in parent
          ? parent
          : undefined;
    if (firstUnreadable !== undefined) {
      node.unreadable = firstUnreadable.unreadable;
    }
    if ("commits" in own && parent !== undefined && "commits" in parent) {
      node.ownCommits = subtractParentCommits(own.commits, parent.commits).map((each) =>
        listed(each, branchName),
      );
    }
    if (depth === null || merged !== null || parentBranch === null || !("commits" in own)) {
      return node;
    }
    const { needsRebase, parentAhead } = rebaseCheck(parentBranch, own.commits, parent);
    node.needsRebase = needsRebase;
    node.parentAhead = parentAhead;
    return node;
  };

  const rebaseCheck = (
    parentBranch: string,
    own: readonly ChangeSetCommit[],
    parent: Readable | undefined,
  ): { needsRebase: StackRebase | null; parentAhead: EnvironmentStatusCommit[] } => {
    const ownShas = new Set(own.map((each) => each.sha));
    const parentMember = byBranch.get(parentBranch);
    // A merged parent's branch no longer says where the node should sit; only a squash does.
    const parentMerge = merges.get(parentBranch);
    if (parentMember !== undefined && parentMerge != null) {
      // The PR's commits are the parent's own while its branch still reads at the merged head; a
      // node cut before the parent's last commits holds some of them but not the head.
      const parentOwnShas = new Set((ownCommitsOf(parentMember) ?? []).map((each) => each.sha));
      const holdsPullCommit = (pull: PullRequest): boolean =>
        ownShas.has(pull.headSha) ||
        (parentMerge.merge.by === "pull-request" &&
          parentMerge.merge.pullRequestNumber === pull.number &&
          [...parentOwnShas].some((sha) => ownShas.has(sha)));
      const squashed = chainPullsOf(parentMember).find(
        (pull) =>
          pull.state === "merged" &&
          pull.mergeMethodGuess === "squash-or-rebase" &&
          holdsPullCommit(pull),
      );
      return {
        needsRebase:
          squashed === undefined
            ? null
            : { reason: "parent-squashed", pullRequestNumber: squashed.number },
        parentAhead: [],
      };
    }
    if (parent === undefined || !("commits" in parent)) {
      return { needsRebase: null, parentAhead: [] };
    }
    const ahead = parent.commits.filter((each) => !ownShas.has(each.sha));
    // New parent commits need no rebase to merge; only a rewrite leaves the node on stale copies.
    // Limit: a child that cherry-picked a later parent commit reads as `parent-moved` too.
    const ownPatchIds = new Set(own.flatMap((each) => comparablePatchId(each) ?? []));
    const rewritten = ahead.filter((each) => {
      const patchId = comparablePatchId(each);
      return patchId !== null && ownPatchIds.has(patchId);
    });
    return {
      needsRebase:
        rewritten.length === 0
          ? null
          : {
              reason: "parent-moved",
              missingParentCommits: rewritten.map((each) => listed(each, parentBranch)),
            },
      parentAhead: ahead.map((each) => listed(each, parentBranch)),
    };
  };

  // Attached nodes depth-first from the mains, then detached ones by name.
  const ordered: StackNode[] = [];
  const visit = (branch: string): void => {
    for (const child of childrenOf(branch)) {
      const member = byBranch.get(child);
      if (member !== undefined) {
        ordered.push(buildNode(member));
        visit(child);
      }
    }
  };
  for (const main of mainBranches) {
    visit(main);
  }
  for (const member of members) {
    if (depthOf(member.branchName) === null) {
      ordered.push(buildNode(member));
    }
  }

  const nodeByBranch = new Map(ordered.map((each) => [each.branchName, each]));
  const mergeOrder = ordered
    .filter((each) => each.depth !== null && each.merged === null && !each.abandoned)
    .sort(
      (left, right) =>
        (right.depth ?? 0) - (left.depth ?? 0) || byText(left.branchName, right.branchName),
    )
    .map((each) => each.branchName);
  const isDone = (branch: string): boolean => {
    const each = nodeByBranch.get(branch);
    return each !== undefined && (each.merged !== null || each.abandoned);
  };
  // Merging into a merged branch, or before a rebase, would land in the wrong place.
  const nextMergeable =
    mergeOrder.find((branch) => {
      const each = nodeByBranch.get(branch);
      return (
        each?.mergeable &&
        each.needsRebase === null &&
        nodeByBranch.get(openBases.get(branch) ?? "")?.merged == null &&
        each.children.every(isDone)
      );
    }) ?? null;

  const counted = ordered.filter((each) => !each.abandoned);
  const collapse: StackCollapse = counted.some((each) => each.onMain === "not-present")
    ? "incomplete"
    : counted.some((each) => each.onMain === "unknown")
      ? "unknown"
      : "complete";

  const warnings: StackEnvironmentWarning[] =
    collapse === "complete" ? [] : environmentWarnings(input, pulls, mainSet);

  return {
    featureId: input.featureId,
    repositoryId,
    mainBranches,
    nodes: ordered,
    mergeOrder,
    nextMergeable,
    collapse,
    problems,
    warnings,
  };
};

const environmentWarnings = (
  input: StackTreeInput,
  pulls: readonly PullRequest[],
  mainBranches: ReadonlySet<string>,
): StackEnvironmentWarning[] =>
  pulls.flatMap((pull): StackEnvironmentWarning[] => {
    const mapping = input.repository.environments.find((each) => each.branch === pull.baseRef);
    if (
      mapping === undefined ||
      !mainBranches.has(pull.headRef) ||
      (pull.state !== "open" && pull.state !== "merged")
    ) {
      return [];
    }
    return [
      {
        environment: mapping.environment,
        environmentBranch: mapping.branch,
        pullRequestNumber: pull.number,
        state: pull.state,
        headRef: pull.headRef,
      },
    ];
  });

/**
 * docs/04 §4 step 5 in the shape `featureStatus` takes: every environment of each repo whose
 * stack is `incomplete`. An `unknown` collapse doesn't block, so it can't hide `partial` or
 * `pr-open`; the tree's `collapse` and each node's `onMain` show it instead.
 */
export const blockedByStack = (
  trees: readonly StackTree[],
  repositories: readonly Repository[],
): RepositoryEnvironmentKey[] =>
  trees.flatMap((tree) => {
    const repository = repositories.find((each) => each.id === tree.repositoryId);
    if (repository === undefined || tree.nodes.length === 0 || tree.collapse !== "incomplete") {
      return [];
    }
    return repository.environments.map((each) => ({
      repositoryId: tree.repositoryId,
      environment: each.environment,
    }));
  });
