// Copy drift (docs/04 §5) on plain data: what an env-copy lacks of its source, and the reverse.
import type {
  BranchPresence,
  ChangeSet,
  ChangeSetCommit,
  CopyDrift,
  CopyDriftUnknown,
  EnvironmentStatusCommit,
  FeatureMember,
  Repository,
} from "../model.js";

import { sameEnvironment } from "./environment-status.js";

/** A tracked branch's change set, or why it couldn't be read. */
export type BranchChangeSetReading = BranchChangeSetRead | BranchChangeSetUnreadable;

interface BranchChangeSetReadingBase {
  repositoryId: string;
  branchName: string;
}

export interface BranchChangeSetRead extends BranchChangeSetReadingBase {
  state: "read";
  changeSet: ChangeSet;
}

export interface BranchChangeSetUnreadable extends BranchChangeSetReadingBase {
  state: "unreadable";
  /** E.g. core's `ChangeSetUnavailableReason`. */
  detail: string;
}

export interface CopyDriftInput {
  /** The repos and their environment branches, which a presence answer must match. */
  repositories: readonly Repository[];
  /** The feature's members; every env-copy with an environment is checked. */
  members: readonly FeatureMember[];
  /** Change sets of the copies and their sources; a missing one reads as unreadable. */
  changeSets: readonly BranchChangeSetReading[];
  /** Each source's commits in its copy's environment, where read; without one, nothing is. */
  sourcePresence?: readonly BranchPresence[];
}

export type DriftLists = Pick<CopyDrift, "behind" | "onlyOnCopy" | "unknownCommits">;

const listed = (each: ChangeSetCommit, branchName: string): EnvironmentStatusCommit => ({
  sha: each.sha,
  subject: each.subject,
  branchName,
});

// Only ordinary commits with a diff can share a patch-id: a resolution's id names its parents.
const comparablePatchId = (each: ChangeSetCommit): string | null =>
  each.origin === "commit" ? each.patchId : null;

/**
 * A source commit is on the copy when the copy holds its SHA, an ordinary copy commit has its
 * non-null patch-id, or an ordinary copy commit's `cherryPickedFrom` names it (step 1's pairing:
 * only ordinary source commits, so a trailer is checked against the source's change set). Empty
 * commits and merge resolutions left over carry no comparable change: listed as unknown, never
 * drift. Copy leftovers are `onlyOnCopy`, except empty ones, which have nothing to send back.
 * A source commit `sourcePresence` finds present in the copy's environment is skipped: a copy
 * rebased onto, or recreated from, that environment no longer holds it, and needn't. `copyDrift`
 * passes only an answer read against the environment's current branch.
 */
export const driftBetween = (
  source: readonly ChangeSetCommit[],
  copy: readonly ChangeSetCommit[],
  sourceBranch: string,
  copyBranch: string,
  sourcePresence?: BranchPresence,
): DriftLists => {
  const inEnvironment = new Set(
    sourcePresence?.branch === sourceBranch
      ? sourcePresence.commits.filter((each) => each.state === "present").map((each) => each.sha)
      : [],
  );
  const copyShas = new Set(copy.map((each) => each.sha));
  const copyPatchIds = new Set(copy.flatMap((each) => comparablePatchId(each) ?? []));
  const ordinarySourceShas = new Set(
    source.filter((each) => each.origin === "commit").map((each) => each.sha),
  );
  const pickedSourceShas = new Set(
    copy
      .filter((each) => each.origin === "commit")
      .flatMap((each) => each.cherryPickedFrom.filter((from) => ordinarySourceShas.has(from))),
  );
  const sourceShas = new Set(source.map((each) => each.sha));
  const sourcePatchIds = new Set(source.flatMap((each) => comparablePatchId(each) ?? []));

  const result: DriftLists = { behind: [], onlyOnCopy: [], unknownCommits: [] };
  for (const each of source) {
    const patchId = comparablePatchId(each);
    const onCopy =
      copyShas.has(each.sha) ||
      (patchId !== null && copyPatchIds.has(patchId)) ||
      pickedSourceShas.has(each.sha);
    if (onCopy || inEnvironment.has(each.sha)) {
      continue;
    }
    if (each.origin === "merge-resolution") {
      result.unknownCommits.push({
        ...listed(each, sourceBranch),
        reason: "unmatched-merge-resolution",
      });
    } else if (each.patchId === null) {
      result.unknownCommits.push({ ...listed(each, sourceBranch), reason: "empty-commit" });
    } else {
      result.behind.push(listed(each, sourceBranch));
    }
  }
  for (const each of copy) {
    const patchId = comparablePatchId(each);
    const paired =
      sourceShas.has(each.sha) ||
      (patchId !== null && sourcePatchIds.has(patchId)) ||
      (each.origin === "commit" &&
        each.cherryPickedFrom.some((from) => ordinarySourceShas.has(from)));
    if (paired || (each.origin === "commit" && each.patchId === null)) {
      continue;
    }
    result.onlyOnCopy.push(listed(each, copyBranch));
  }
  return result;
};

const byText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

type Readable = { changeSet: ChangeSet } | { unknown: CopyDriftUnknown };

const readChangeSet = (
  changeSets: readonly BranchChangeSetReading[],
  repositoryId: string,
  branchName: string,
): Readable => {
  const unreadable = (detail: string): Readable => ({
    unknown: { reason: "unreadable", branchName, detail },
  });
  const reading = changeSets.find(
    (each) => each.repositoryId === repositoryId && each.branchName === branchName,
  );
  if (reading === undefined) {
    return unreadable("not read");
  }
  if (reading.state === "unreadable") {
    return unreadable(reading.detail);
  }
  // The outer labels only find the reading; the change set must be about the same branch.
  if (reading.changeSet.repositoryId !== repositoryId) {
    return unreadable("change set is for another repo");
  }
  if (reading.changeSet.branch !== branchName) {
    return unreadable("change set is for another branch");
  }
  return { changeSet: reading.changeSet };
};

const sourceOf = (
  copy: FeatureMember,
  members: readonly FeatureMember[],
): string | CopyDriftUnknown => {
  if (copy.sourceBranch !== null) {
    return copy.sourceBranch;
  }
  const mains = members.filter(
    (each) => each.role === "main" && each.repositoryId === copy.repositoryId,
  );
  const [only] = mains;
  if (only === undefined) {
    return { reason: "no-source", branchName: copy.branchName };
  }
  if (mains.length > 1) {
    return { reason: "several-sources", branchName: copy.branchName };
  }
  return only.branchName;
};

/**
 * docs/04 §5 for each env-copy with an environment, against its `sourceBranch`, else the one
 * `main` in its repo. A copy with no environment belongs to no status cell and is skipped. An
 * unreadable side or an unclear source gives empty lists and `unknown`, never a drift claim.
 * Sorted by repo, then copy branch.
 */
export const copyDrift = (input: CopyDriftInput): CopyDrift[] => {
  const copies = input.members
    .filter((each) => each.role === "env-copy" && each.forEnvironment !== null)
    .sort(
      (left, right) =>
        byText(left.repositoryId, right.repositoryId) || byText(left.branchName, right.branchName),
    );
  return copies.map((copy): CopyDrift => {
    const source = sourceOf(copy, input.members);
    const base = {
      repositoryId: copy.repositoryId,
      environment: copy.forEnvironment ?? "",
      copyBranch: copy.branchName,
      sourceBranch: typeof source === "string" ? source : null,
      behind: [],
      onlyOnCopy: [],
      unknownCommits: [],
    };
    if (typeof source !== "string") {
      return { ...base, unknown: source };
    }
    const sourceReading = readChangeSet(input.changeSets, copy.repositoryId, source);
    if ("unknown" in sourceReading) {
      return { ...base, unknown: sourceReading.unknown };
    }
    const copyReading = readChangeSet(input.changeSets, copy.repositoryId, copy.branchName);
    if ("unknown" in copyReading) {
      return { ...base, unknown: copyReading.unknown };
    }
    // An answer read against an old mapping says nothing about today's environment branch.
    const environmentBranch = input.repositories
      .find((each) => each.id === copy.repositoryId)
      ?.environments.find((each) => sameEnvironment(each.environment, base.environment))?.branch;
    const sourcePresence = input.sourcePresence?.find(
      (each) =>
        each.repositoryId === copy.repositoryId &&
        each.branch === source &&
        sameEnvironment(each.environment, base.environment) &&
        each.environmentBranch === environmentBranch,
    );
    return {
      ...base,
      ...driftBetween(
        sourceReading.changeSet.commits,
        copyReading.changeSet.commits,
        source,
        copy.branchName,
        sourcePresence,
      ),
    };
  });
};
