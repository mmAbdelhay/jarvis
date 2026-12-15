import { EnvironmentBranchUnreadableError } from "@jarvis/core/tracker";
import {
  CommitReadError,
  type CommitReadOptions,
  listAncestryPath,
  listFirstParentLine,
  listFirstParentLineAbove,
  searchFirstParentLine,
} from "../mirror/commit-reads.js";
import type { ForkPointDecision, TrackedBranchForkState } from "../settings/tracked-branches.js";

/** A fork point the rule found, with the environment branch it came from when only one holds it. */
export interface ForkPointCandidate {
  sha: string;
  forkedFrom: string | null;
}

/** The git facts `decideForkPoint` needs, read beforehand, so the rule itself is plain data. */
export interface ForkPointFacts {
  /** Whether the mirror still has the stored head. */
  oldHeadExists: boolean;
  /** Whether the stored head is on the new head's first-parent line. */
  oldHeadOnFirstParentLine: boolean;
  /** Whether the stored head is an ancestor of the new head. */
  oldHeadIsAncestor: boolean;
  /**
   * Rule 1 on the new head, skipping line commits that contain the old head exactly when
   * `candidateSkipsOldHead` says so. Null when no environment line was reached.
   */
  candidate: ForkPointCandidate | null;
  /** Whether `candidate` is on the stored head's first-parent line above the recorded fork point. */
  candidateAboveRecordedForkPoint: boolean;
}

/** `keep`: nothing to read. `derive`: rule 1 only. `compare`: the old head's facts too. */
export type ForkPointPlan = "keep" | "derive" | "compare";

const unmoved = (previous: TrackedBranchForkState, newHead: string) => previous.headSha === newHead;

// Rule 2's "derive" clauses: nothing recorded to compare the new head with.
const derivesPlainly = (previous: TrackedBranchForkState, oldHeadExists: boolean) =>
  previous.headSha === null ||
  previous.forkPointSha === null ||
  previous.headSha === previous.forkPointSha ||
  !oldHeadExists;

/** Which reads `decideForkPoint` will need. A deleted branch compares, to tell a return from a reuse. */
export const planForkPoint = (
  previous: TrackedBranchForkState | undefined,
  newHead: string,
  oldHeadExists: boolean,
): ForkPointPlan => {
  if (previous === undefined) {
    return "derive";
  }
  if (unmoved(previous, newHead)) {
    return "keep";
  }
  if (previous.headSha === null || !oldHeadExists) {
    return "derive";
  }
  return previous.deleted || !derivesPlainly(previous, oldHeadExists) ? "compare" : "derive";
};

/**
 * Rule 2's refinement: re-deriving after the old head came in on a merge's side, line commits that
 * contain it would put own commits below the fork point. Only on the re-derive path, deleted rows
 * included: a branch with no own commits derives plainly.
 */
export const candidateSkipsOldHead = (
  previous: TrackedBranchForkState | undefined,
  newHead: string,
  facts: Pick<ForkPointFacts, "oldHeadExists" | "oldHeadOnFirstParentLine" | "oldHeadIsAncestor">,
): boolean =>
  previous !== undefined &&
  !unmoved(previous, newHead) &&
  !derivesPlainly(previous, facts.oldHeadExists) &&
  !facts.oldHeadOnFirstParentLine &&
  facts.oldHeadIsAncestor;

const setTo = (
  action: "set" | "restart",
  candidate: ForkPointCandidate | null,
): ForkPointDecision => ({
  action,
  sha: candidate?.sha ?? null,
  forkedFrom: candidate?.forkedFrom ?? null,
});

// Rule 2 for a moved head, the same for a deleted row as for a tracked one.
const followRuleTwo = (
  previous: TrackedBranchForkState,
  facts: ForkPointFacts,
  oldHeadOnLine: boolean,
): ForkPointDecision => {
  if (derivesPlainly(previous, facts.oldHeadExists)) {
    return setTo("set", facts.candidate);
  }
  if (oldHeadOnLine) {
    return { action: "keep" };
  }
  if (
    facts.candidate !== null &&
    facts.candidate.sha !== previous.forkPointSha &&
    facts.candidateAboveRecordedForkPoint
  ) {
    return { action: "keep" };
  }
  return setTo("set", facts.candidate);
};

/**
 * Rule 2 (specs/005 notes, "Fork-point and change-set rule"). Keep while the old head stays on
 * the new head's first-parent line; re-derive after a rewrite, unless the new candidate is own
 * work that reached an environment line. A deleted row follows the same rule; when its old head
 * is off the new line, the decision becomes a `restart`, which only starts first seen again.
 */
export const decideForkPoint = (
  previous: TrackedBranchForkState | undefined,
  newHead: string,
  facts: ForkPointFacts,
): ForkPointDecision => {
  if (previous === undefined) {
    return setTo("set", facts.candidate);
  }
  if (unmoved(previous, newHead)) {
    return { action: "keep" };
  }
  const oldHeadOnLine =
    previous.headSha !== null && facts.oldHeadExists && facts.oldHeadOnFirstParentLine;
  const decision = followRuleTwo(previous, facts, oldHeadOnLine);
  if (!previous.deleted || oldHeadOnLine) {
    return decision;
  }
  // `keep` only follows a recorded fork point, so restarting writes that same pair back.
  return decision.action === "keep"
    ? { action: "restart", sha: previous.forkPointSha, forkedFrom: previous.forkedFrom }
    : { ...decision, action: "restart" };
};

/** Which environment branches' first-parent lines hold each commit, read once per sync. */
export interface EnvironmentLines {
  holders: ReadonlyMap<string, readonly string[]>;
}

export interface EnvironmentTip {
  /** The environment branch's name: compared in memory only, never passed to git. */
  name: string;
  sha: string;
}

/**
 * One full first-parent walk per environment branch, held as one map for every branch's walk. A
 * tip that isn't a commit throws `EnvironmentBranchUnreadableError` naming that branch.
 */
export const readEnvironmentLines = async (
  path: string,
  repositoryId: string,
  tips: readonly EnvironmentTip[],
  options: CommitReadOptions = {},
): Promise<EnvironmentLines> => {
  const lines = await Promise.all(
    tips.map(({ name, sha }) =>
      listFirstParentLine(path, sha, options).catch((error: unknown) => {
        if (error instanceof CommitReadError && error.kind === "missing-commit") {
          throw new EnvironmentBranchUnreadableError(repositoryId, name, { cause: error });
        }
        throw error;
      }),
    ),
  );
  const holders = new Map<string, string[]>();
  tips.forEach(({ name }, i) => {
    for (const sha of lines[i]?.commits ?? []) {
      const names = holders.get(sha);
      if (names === undefined) {
        holders.set(sha, [name]);
      } else if (!names.includes(name)) {
        names.push(name);
      }
    }
  });
  return { holders };
};

// Several lines holding it can't tell the source apart; a stored PR base could fill it later.
const candidateAt = (lines: EnvironmentLines, sha: string): ForkPointCandidate => {
  const names = lines.holders.get(sha) ?? [];
  return { sha, forkedFrom: names.length === 1 ? (names[0] ?? null) : null };
};

/** Rule 1: the first commit on `head`'s first-parent line that an environment line holds. */
const findCandidate = async (
  path: string,
  head: string,
  lines: EnvironmentLines,
  skipped: ReadonlySet<string>,
  options: CommitReadOptions,
): Promise<ForkPointCandidate | null> => {
  // With no environment line there is nothing to find, and the walk would run to the root.
  if (lines.holders.size === 0) {
    return null;
  }
  const { match } = await searchFirstParentLine(
    path,
    head,
    (sha) => lines.holders.has(sha) && !skipped.has(sha),
    options,
  );
  return match === undefined ? null : candidateAt(lines, match);
};

// The recorded fork point is on the old head's line, so the walk ends at it at the latest.
const isAboveOnLine = async (
  path: string,
  oldHead: string,
  candidate: string,
  recordedFork: string,
  options: CommitReadOptions,
): Promise<boolean> => {
  const { match } = await searchFirstParentLine(
    path,
    oldHead,
    (sha) => sha === candidate || sha === recordedFork,
    options,
  );
  return match === candidate;
};

const NO_FACTS: ForkPointFacts = {
  oldHeadExists: false,
  oldHeadOnFirstParentLine: false,
  oldHeadIsAncestor: false,
  candidate: null,
  candidateAboveRecordedForkPoint: false,
};

/**
 * Reads the facts rule 2 needs for one branch and decides. Usually one short read: a page of the
 * first-parent walk, or `old..new`. `oldHeadExists` comes from one batched check for all branches.
 */
export const decideBranchForkPoint = async (
  path: string,
  lines: EnvironmentLines,
  previous: TrackedBranchForkState | undefined,
  newHead: string,
  oldHeadExists: boolean,
  options: CommitReadOptions = {},
): Promise<ForkPointDecision> => {
  const plan = planForkPoint(previous, newHead, oldHeadExists);
  if (plan === "keep") {
    return { action: "keep" };
  }
  const oldHead = previous?.headSha ?? null;
  if (plan === "derive" || oldHead === null || previous === undefined) {
    const candidate = await findCandidate(path, newHead, lines, new Set(), options);
    return decideForkPoint(previous, newHead, { ...NO_FACTS, oldHeadExists, candidate });
  }
  const { stop } = await listFirstParentLineAbove(path, newHead, oldHead, options);
  if (stop === oldHead) {
    const onLine = { oldHeadExists, oldHeadOnFirstParentLine: true, oldHeadIsAncestor: true };
    // A branch with no own commits re-derives even then; otherwise this keeps without more reads.
    const candidate = derivesPlainly(previous, oldHeadExists)
      ? await findCandidate(path, newHead, lines, new Set(), options)
      : null;
    return decideForkPoint(previous, newHead, { ...NO_FACTS, ...onLine, candidate });
  }
  const descendants = await listAncestryPath(path, oldHead, newHead, options);
  const offLine = {
    oldHeadExists,
    oldHeadOnFirstParentLine: false,
    oldHeadIsAncestor: descendants.length > 0,
  };
  const skipped = candidateSkipsOldHead(previous, newHead, offLine)
    ? new Set(descendants)
    : new Set<string>();
  const candidate = await findCandidate(path, newHead, lines, skipped, options);
  const recordedFork = previous.forkPointSha;
  const candidateAboveRecordedForkPoint =
    candidate !== null &&
    recordedFork !== null &&
    candidate.sha !== recordedFork &&
    (await isAboveOnLine(path, oldHead, candidate.sha, recordedFork, options));
  return decideForkPoint(previous, newHead, {
    ...offLine,
    candidate,
    candidateAboveRecordedForkPoint,
  });
};
