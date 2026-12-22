import type {
  BranchPresence,
  BranchPresenceOverall,
  ChangeSet,
  ChangeSetCommit,
  CommitPresence,
} from "@jarvis/core/tracker";

import { EnvironmentBranchUnreadableError } from "@jarvis/core/tracker";
import {
  CommitReadError,
  type CommitReadOptions,
  computeCombinedDiffPatchId,
  computeReversePatchIds,
  type DatedGraphCommit,
  type GraphCommit,
  mergeBases,
  readCommitGraph,
  readDatedCommitGraph,
} from "../mirror/commit-reads.js";
import { listMirrorBranches } from "../mirror/mirror-git.js";
import { listPullRequests } from "../settings/pull-requests.js";

import { type ChangeSetRequest, computeChangeSet, readPatchIds } from "./change-set.js";

/** Clock skew allowed between the machine that wrote a commit and the one that copied it. */
export const COPY_CLOCK_SKEW_MILLISECONDS = 24 * 60 * 60 * 1000;

/**
 * A merged PR the current branch head still contains, whose squash commit's patch-id equals the
 * combined diff of `merge-base(squash^, PR head)..PR head`.
 */
export interface PullRequestSquash {
  number: number;
  mergeCommitSha: string;
  /** The change-set commits the PR head reached when it was merged. */
  covered: ReadonlySet<string>;
}

/** What an environment holds that can match a change set, read from git and the stored PRs. */
export interface PresenceEvidence {
  /** Commits the environment tip reaches and the fork point doesn't. */
  environmentCommits: ReadonlySet<string>;
  /** Patch-id to those commits that have it (single-parent ones only), newest first. */
  environmentPatchIds: ReadonlyMap<string, readonly string[]>;
  squashes: readonly PullRequestSquash[];
  /** An environment commit whose patch-id equals the combined diff of `forkPoint..head`. */
  combinedDiffCommit: string | undefined;
  /** Committer date of each environment commit; an absent or undefined one never matches. */
  committedAt: ReadonlyMap<string, string | undefined>;
  /** Environment commits a newer environment commit reverts; none of them matches. */
  revertedCommits: ReadonlySet<string>;
}

const isNotOlder = (committedAt: string | undefined, authoredAt: string | null): boolean => {
  if (committedAt === undefined || authoredAt === null) {
    return false;
  }
  const committed = Date.parse(committedAt);
  const authored = Date.parse(authoredAt);
  return (
    !Number.isNaN(committed) &&
    !Number.isNaN(authored) &&
    committed >= authored - COPY_CLOCK_SKEW_MILLISECONDS
  );
};

/**
 * Rules 1 to 7 (specs/005 step 4) on plain data, one answer per change-set commit, in order.
 * A false "present" is the worst answer, so each fallback needs a matching diff, never a PR or a
 * trailer alone, from an environment commit no older than the own commit (less a day of skew).
 * No match counts, by SHA either, once a newer environment commit reverted it. Known limit from
 * patch-ids: a re-apply that fixed whitespace reads as missing (`--verbatim` keeps whitespace).
 */
export const decidePresence = (
  commits: readonly ChangeSetCommit[],
  evidence: PresenceEvidence,
): CommitPresence[] => {
  // Rule 4 only when no PR matched, and only where it adds something over a single patch-id.
  const combinedDiffCommit =
    evidence.squashes.length === 0 && commits.length > 1 ? evidence.combinedDiffCommit : undefined;
  const standing = (environmentSha: string) => !evidence.revertedCommits.has(environmentSha);
  return commits.map((commit): CommitPresence => {
    const { sha, patchId, origin } = commit;
    if (evidence.environmentCommits.has(sha) && standing(sha)) {
      return { sha, state: "present", matchedBy: "sha", environmentSha: sha };
    }
    // Conflict labels name the parents, so a resolution's id can't match across a rewrite.
    if (origin === "merge-resolution") {
      return { sha, state: "unknown", reason: "unmatched-merge-resolution" };
    }
    if (patchId === null) {
      return { sha, state: "unknown", reason: "empty-commit" };
    }
    const counts = (environmentSha: string) =>
      standing(environmentSha) &&
      isNotOlder(evidence.committedAt.get(environmentSha), commit.authoredAt);
    const copy = evidence.environmentPatchIds.get(patchId)?.find(counts);
    if (copy !== undefined) {
      return { sha, state: "present", matchedBy: "patch-id", environmentSha: copy };
    }
    const squash = evidence.squashes.find(
      ({ covered, mergeCommitSha }) => covered.has(sha) && counts(mergeCommitSha),
    );
    if (squash !== undefined) {
      return {
        sha,
        state: "present",
        matchedBy: "pull-request",
        environmentSha: squash.mergeCommitSha,
        pullRequestNumber: squash.number,
      };
    }
    if (combinedDiffCommit !== undefined && counts(combinedDiffCommit)) {
      return {
        sha,
        state: "present",
        matchedBy: "combined-diff",
        environmentSha: combinedDiffCommit,
      };
    }
    return { sha, state: "missing" };
  });
};

/** Rule 8: `all` only when every commit is present, `none` when none is, even with unknown ones. */
export const overallPresence = (commits: readonly CommitPresence[]): BranchPresenceOverall => {
  if (commits.length === 0) {
    return "no-commits";
  }
  if (commits.every(({ state }) => state === "present")) {
    return "all";
  }
  return commits.some(({ state }) => state === "present") ? "some" : "none";
};

/** A change set's request, plus the environment to look in. */
export interface BranchPresenceRequest extends ChangeSetRequest {
  environment: string;
  /** The branch that environment maps to in this repo; compared in memory, never passed to git. */
  environmentBranch: string;
}

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

// Jarvis: the entry point's platform, for every timed git read.
const readOptionsOf = ({ platform }: ChangeSetRequest): CommitReadOptions => ({ platform });

const unreadableEnvironment = (request: BranchPresenceRequest, cause?: unknown) =>
  new EnvironmentBranchUnreadableError(request.repositoryId, request.environmentBranch, { cause });

const environmentTipOf = async (request: BranchPresenceRequest): Promise<string> => {
  const tip = (await listMirrorBranches(request.mirrorPath)).find(
    ({ name }) => name === request.environmentBranch,
  )?.sha;
  if (tip === undefined) {
    throw new EnvironmentBranchUnreadableError(request.repositoryId, request.environmentBranch, {
      reason: "not-in-mirror",
    });
  }
  return tip;
};

// Bounded to what the environment gained after the fork, so a long history costs nothing extra.
const readEnvironmentGraph = async (
  request: BranchPresenceRequest,
  tip: string,
  forkPoint: string,
): Promise<DatedGraphCommit[]> => {
  try {
    return await readDatedCommitGraph(
      request.mirrorPath,
      [tip],
      [forkPoint],
      readOptionsOf(request),
    );
  } catch (error) {
    if (error instanceof CommitReadError && error.kind === "missing-commit") {
      throw unreadableEnvironment(request, error);
    }
    throw error;
  }
};

// Through the cache, in one batch. Merges have no patch-id of their own.
const readEnvironmentPatchIds = async (
  request: BranchPresenceRequest,
  graph: readonly DatedGraphCommit[],
): Promise<{ byPatchId: Map<string, string[]>; bySha: Map<string, string | null> }> => {
  const singles = graph.filter(({ parents }) => parents.length < 2).map(({ sha }) => sha);
  const bySha = await readPatchIds(request, singles);
  const byPatchId = new Map<string, string[]>();
  // `singles` keeps the graph's topo order, so each list is newest first.
  for (const sha of singles) {
    const patchId = bySha.get(sha);
    if (patchId !== null && patchId !== undefined) {
      byPatchId.set(patchId, [...(byPatchId.get(patchId) ?? []), sha]);
    }
  }
  return { byPatchId, bySha };
};

/** The branch's own commits, `forkPoint..head`, as commit to parents. */
type OwnGraph = ReadonlyMap<string, readonly string[]>;

/** `start` and what it reaches within `graph` (commit to parents). */
const reachedFrom = (graph: ReadonlyMap<string, readonly string[]>, start: string): Set<string> => {
  const reached = new Set<string>();
  const pending = [start];
  for (let sha = pending.pop(); sha !== undefined; sha = pending.pop()) {
    const parents = graph.get(sha);
    if (parents !== undefined && !reached.has(sha)) {
      reached.add(sha);
      pending.push(...parents);
    }
  }
  return reached;
};

/**
 * The commits in `reverseIdOf` that a newer commit of `graph` reverts: one whose patch-id is their
 * reverse patch-id and that reaches them. An older one can't revert them, so a re-apply stands.
 * A revert among `ownCommits` cancels inside the branch, so it reverts nothing here.
 */
export const findRevertedCommits = (
  graph: readonly GraphCommit[],
  patchIdOf: ReadonlyMap<string, string | null>,
  reverseIdOf: ReadonlyMap<string, string>,
  ownCommits: ReadonlySet<string> = new Set(),
): Set<string> => {
  const parentsOf = new Map(graph.map(({ sha, parents }) => [sha, parents]));
  const withPatchId = new Map<string, string[]>();
  for (const { sha } of graph) {
    const patchId = ownCommits.has(sha) ? undefined : patchIdOf.get(sha);
    if (patchId !== null && patchId !== undefined) {
      withPatchId.set(patchId, [...(withPatchId.get(patchId) ?? []), sha]);
    }
  }
  const reachCache = new Map<string, Set<string>>();
  const reaches = (from: string, target: string) => {
    let reached = reachCache.get(from);
    if (reached === undefined) {
      reached = reachedFrom(parentsOf, from);
      reachCache.set(from, reached);
    }
    return reached.has(target);
  };
  const reverted = new Set<string>();
  for (const [sha, reverseId] of reverseIdOf) {
    if (
      (withPatchId.get(reverseId) ?? []).some((revert) => revert !== sha && reaches(revert, sha))
    ) {
      reverted.add(sha);
    }
  }
  return reverted;
};

/** Commits of `graph` (children first) that a newer single-parent commit outside `ignored` reaches. */
const belowASingleParentCommit = (
  graph: readonly GraphCommit[],
  ignored: ReadonlySet<string>,
): Set<string> => {
  const below = new Set<string>();
  for (const { sha, parents } of graph) {
    if ((parents.length < 2 && !ignored.has(sha)) || below.has(sha)) {
      for (const parent of parents) {
        below.add(parent);
      }
    }
  }
  return below;
};

// Merged-in environment work can cancel own changes in a combined diff.
const firstParentLineHasMerge = (graph: OwnGraph, head: string): boolean => {
  for (
    let parents = graph.get(head);
    parents !== undefined;
    parents = graph.get(parents[0] ?? "")
  ) {
    if (parents.length > 1) {
      return true;
    }
  }
  return false;
};

interface MatchedSquash extends PullRequestSquash {
  headSha: string;
}

/**
 * Rule 3. A PR merged with a merge commit needs nothing here: that commit reaches the PR head, so
 * rule 1 already found its commits by SHA. A squash or rebase leaves one parent; its commits count
 * only if the branch still contains the PR head and the merge commit's diff equals what the PR
 * added over its base, `merge-base(squash^, PR head)..PR head`, as a whole (a squash). Failing
 * that, the base can be the head of an earlier squash PR from the same branch, when that squash is
 * in `squash^` and that head in this PR's head; the PR then covers only what came after. A rebase
 * merge fails that test unless it had one commit, and is left to rule 2's commit-by-commit match.
 */
const findSquashes = async (
  request: BranchPresenceRequest,
  graph: readonly DatedGraphCommit[],
  environmentPatchIdOf: ReadonlyMap<string, string | null>,
  ownGraph: () => Promise<OwnGraph>,
): Promise<PullRequestSquash[]> => {
  const parentsOf = new Map(graph.map(({ sha, parents }) => [sha, parents]));
  const candidates = listPullRequests(request.database, request.repositoryId, {
    state: "merged",
  }).flatMap(({ number, headRef, baseRef, headSha, mergeCommitSha }) => {
    const mergePatchId =
      mergeCommitSha === null ? undefined : (environmentPatchIdOf.get(mergeCommitSha) ?? undefined);
    // Exactly one: a root commit has a patch-id too, but no parent to find the PR's base from.
    const parents = mergeCommitSha === null ? undefined : parentsOf.get(mergeCommitSha);
    const base = parents?.length === 1 ? parents[0] : undefined;
    return headRef === request.branch &&
      baseRef === request.environmentBranch &&
      mergeCommitSha !== null &&
      base !== undefined &&
      mergePatchId !== undefined &&
      FULL_SHA.test(headSha)
      ? [{ number, headSha, mergeCommitSha, mergePatchId, base }]
      : [];
  });
  if (candidates.length === 0) {
    return [];
  }
  // A head the branch no longer contains (reset, or lost from the mirror) isn't in this graph.
  const own = await ownGraph();
  // Oldest squash first (the graph is newest first), so a later PR can start from an earlier one.
  const age = new Map(graph.map(({ sha }, index) => [sha, index]));
  const oldestFirst = candidates.toSorted(
    (a, b) => (age.get(b.mergeCommitSha) ?? 0) - (age.get(a.mergeCommitSha) ?? 0),
  );
  const matchesSquash = async (from: string, headSha: string, mergePatchId: string) =>
    (await computeCombinedDiffPatchId(
      request.mirrorPath,
      from,
      headSha,
      readOptionsOf(request),
    )) === mergePatchId;
  const squashes: MatchedSquash[] = [];
  // Usually one; each costs a merge-base and a diff, and they share the mirror, so one at a time.
  /* eslint-disable no-await-in-loop */
  for (const { number, headSha, mergeCommitSha, mergePatchId, base } of oldestFirst) {
    if (own.has(headSha)) {
      const reached = reachedFrom(own, headSha);
      // Criss-cross bases make the PR's base ambiguous, so it can't count.
      const bases = await mergeBases(request.mirrorPath, base, headSha, readOptionsOf(request));
      const [prBase] = bases;
      let covered: Set<string> | undefined =
        bases.length === 1 &&
        prBase !== undefined &&
        (await matchesSquash(prBase, headSha, mergePatchId))
          ? reached
          : undefined;
      // A branch that went on after an earlier squash PR: this one squashed only what came after.
      if (covered === undefined) {
        const environmentBefore = reachedFrom(parentsOf, base);
        const earlier = squashes.findLast(
          (squash) =>
            environmentBefore.has(squash.mergeCommitSha) &&
            squash.headSha !== headSha &&
            reached.has(squash.headSha),
        );
        if (
          earlier !== undefined &&
          (await matchesSquash(earlier.headSha, headSha, mergePatchId))
        ) {
          const before = reachedFrom(own, earlier.headSha);
          covered = new Set([...reached].filter((sha) => !before.has(sha)));
        }
      }
      if (covered !== undefined) {
        squashes.push({ number, mergeCommitSha, covered, headSha });
      }
    }
  }
  /* eslint-enable no-await-in-loop */
  return squashes.map(({ number, mergeCommitSha, covered }) => ({
    number,
    mergeCommitSha,
    covered,
  }));
};

/**
 * Presence of an already computed change set in one environment. Git processes per call: 2 when
 * every own commit is found by SHA and no single-parent environment commit is newer than them
 * (branch list, one bounded graph read with dates), plus up to 4 to compute uncached environment
 * patch-ids in one batch, up to 2 batches of 2 for the reverse patch-ids of matches a newer commit
 * could revert, 1 for the branch's own graph once a PR candidate or the combined diff needs it, 3
 * per PR candidate whose head the branch contains (merge-base, diff, patch-id) and 2 more when it
 * needs an earlier squash PR's head as its base, and 2 for the combined diff. None grows with the
 * number of commits or the length of the environment branch. A caller that already listed the
 * branches passes `environmentTip` (the environment branch's SHA there) and saves the branch list.
 */
export const findBranchPresence = async (
  request: BranchPresenceRequest,
  changeSet: ChangeSet,
  environmentTip?: string,
): Promise<BranchPresence> => {
  const answer = (commits: CommitPresence[]): BranchPresence => ({
    repositoryId: request.repositoryId,
    branch: request.branch,
    environment: request.environment,
    environmentBranch: request.environmentBranch,
    overall: overallPresence(commits),
    commits,
  });
  if (changeSet.commits.length === 0) {
    return answer([]);
  }
  const tip = environmentTip ?? (await environmentTipOf(request));
  const graph = await readEnvironmentGraph(request, tip, changeSet.forkPointSha);
  const evidence: PresenceEvidence = {
    environmentCommits: new Set(graph.map(({ sha }) => sha)),
    environmentPatchIds: new Map(),
    squashes: [],
    combinedDiffCommit: undefined,
    committedAt: new Map(graph.map(({ sha, committedAt }) => [sha, committedAt])),
    revertedCommits: new Set(),
  };
  const unmatched = () =>
    decidePresence(changeSet.commits, evidence).some(
      ({ sha, state }) =>
        state === "missing" &&
        changeSet.commits.some((commit) => commit.sha === sha && commit.origin === "commit"),
    );
  // Only a newer single-parent commit can revert one; a merge has no patch-id to be a revert, and
  // an own commit's revert cancels inside the branch.
  const singleParent = new Set(
    graph.flatMap(({ sha, parents }) => (parents.length < 2 ? [sha] : [])),
  );
  const ownCommits = new Set(changeSet.commits.map(({ sha }) => sha));
  const belowASingle = belowASingleParentCommit(graph, ownCommits);
  const checked = new Set<string>();
  const revertible = (sha: string) =>
    singleParent.has(sha) && belowASingle.has(sha) && !checked.has(sha);
  const ownInEnvironment = changeSet.commits.flatMap(({ sha }) =>
    evidence.environmentCommits.has(sha) ? [sha] : [],
  );
  // The main path, merge commits, ends here: everything matched by SHA, with nothing above to undo it.
  if (!unmatched() && !ownInEnvironment.some(revertible)) {
    return answer(decidePresence(changeSet.commits, evidence));
  }
  const { byPatchId, bySha } = await readEnvironmentPatchIds(request, graph);
  evidence.environmentPatchIds = byPatchId;
  const reverseIds = new Map<string, string>();
  // One batch per stage: every environment commit that stage could match, not only the first.
  const rejectReverted = async (candidates: readonly string[]) => {
    const pending = [...new Set(candidates.filter(revertible))];
    if (pending.length === 0) {
      return;
    }
    for (const [sha, reverseId] of await computeReversePatchIds(
      request.mirrorPath,
      pending,
      readOptionsOf(request),
    )) {
      reverseIds.set(sha, reverseId);
    }
    for (const sha of pending) {
      checked.add(sha);
    }
    evidence.revertedCommits = findRevertedCommits(graph, bySha, reverseIds, ownCommits);
  };
  await rejectReverted([
    ...ownInEnvironment,
    ...changeSet.commits.flatMap(({ patchId, origin }) =>
      origin === "commit" && patchId !== null ? (byPatchId.get(patchId) ?? []) : [],
    ),
  ]);
  let own: OwnGraph | undefined;
  const ownGraph = async (): Promise<OwnGraph> => {
    own ??= new Map(
      (
        await readCommitGraph(
          request.mirrorPath,
          [changeSet.headSha],
          [changeSet.forkPointSha],
          readOptionsOf(request),
        )
      ).map(({ sha, parents }) => [sha, parents]),
    );
    return own;
  };
  if (unmatched()) {
    evidence.squashes = await findSquashes(request, graph, bySha, ownGraph);
  }
  if (
    evidence.squashes.length === 0 &&
    changeSet.commits.length > 1 &&
    unmatched() &&
    !firstParentLineHasMerge(await ownGraph(), changeSet.headSha)
  ) {
    const combined = await computeCombinedDiffPatchId(
      request.mirrorPath,
      changeSet.forkPointSha,
      changeSet.headSha,
      readOptionsOf(request),
    );
    evidence.combinedDiffCommit = combined === undefined ? undefined : byPatchId.get(combined)?.[0];
  }
  await rejectReverted([
    ...evidence.squashes.map(({ mergeCommitSha }) => mergeCommitSha),
    ...(evidence.combinedDiffCommit === undefined ? [] : [evidence.combinedDiffCommit]),
  ]);
  return answer(decidePresence(changeSet.commits, evidence));
};

/**
 * Which of a branch's change-set commits have reached one environment branch, and how each
 * matched. Throws `computeChangeSet`'s typed errors, and `EnvironmentBranchUnreadableError` when
 * the environment branch isn't in the mirror.
 */
export const computeBranchPresence = async (
  request: BranchPresenceRequest,
): Promise<BranchPresence> => findBranchPresence(request, await computeChangeSet(request));
