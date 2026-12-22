// Status of one feature in one repo and environment (docs/04 §4), on plain data.
import type {
  BranchPresence,
  ChangeSet,
  ChangeSetCommitOrigin,
  CommitPresence,
  CopyDrift,
  EnvironmentStatus,
  EnvironmentStatusCommit,
  EnvironmentStatusPullRequest,
  EnvironmentStatusUnknown,
  FeatureHold,
  FeatureMember,
  PrOpenFlag,
  PullRequest,
  Repository,
  RepositoryEnvironmentStatus,
  TargetEnvironments,
} from "../model.js";

/** A member's change set and its presence in one environment, or why they couldn't be read. */
export type MemberReading = MemberReadingRead | MemberReadingUnreadable;

interface MemberReadingBase {
  repositoryId: string;
  branchName: string;
  environment: string;
}

export interface MemberReadingRead extends MemberReadingBase {
  state: "read";
  changeSet: ChangeSet;
  presence: BranchPresence;
}

export interface MemberReadingUnreadable extends MemberReadingBase {
  state: "unreadable";
  /** E.g. core's `ChangeSetUnavailableReason`. */
  detail: string;
}

/** What a direct merge of one branch into one environment branch would bring that isn't its own. */
export interface CarriedReading {
  repositoryId: string;
  branchName: string;
  environment: string;
  commits: EnvironmentStatusCommit[];
}

export interface RepositoryEnvironmentInput {
  repository: Repository;
  environment: string;
  targetEnvironments: TargetEnvironments;
  holds: readonly FeatureHold[];
  /** The feature's members; the relevant ones are picked here. */
  members: readonly FeatureMember[];
  readings: readonly MemberReading[];
  /** Read only for some mains and environments; only the relevant mains' count here. */
  carriedCommits?: readonly CarriedReading[];
  /** Any PRs; only open ones from a relevant member into this environment's branch count. */
  pullRequests: readonly PullRequest[];
  /** From the stack check (docs/04 §6): `main` still has unmerged stack children. */
  blockedByStack: boolean;
  copyDrift?: readonly CopyDrift[];
  /** The `owner/name` the last sync read, which follows a rename on GitHub before the settings do. */
  syncedFullName?: string;
}

/** The members whose changes make up the feature in one repo and environment. */
export interface RelevantMembers {
  mains: FeatureMember[];
  /** Env-copies made for this environment. */
  copies: FeatureMember[];
}

const FLAG_ORDER: readonly PrOpenFlag[] = ["conflict", "checks-failing", "review-pending", "draft"];

// Environment names are unique ignoring case, so a differently cased reference names the same one.
export const sameEnvironment = (left: string, right: string): boolean =>
  left.toLowerCase() === right.toLowerCase();

const byBranchName = (left: FeatureMember, right: FeatureMember): number =>
  left.branchName < right.branchName ? -1 : left.branchName > right.branchName ? 1 : 0;

export const isTargeted = (targets: TargetEnvironments, environment: string): boolean =>
  targets === "all" || targets.some((target) => sameEnvironment(target, environment));

export const findHold = (
  holds: readonly FeatureHold[],
  environment: string,
): FeatureHold | undefined => holds.find((hold) => sameEnvironment(hold.environment, environment));

/**
 * docs/04 §4 step 1: the env-copy for this environment and the `main`, whose change set always
 * counts (step 2). Every match is kept, so a second main or copy can only add commits to find.
 * Stack children count through their parent (step 2 of this spec), so not here.
 */
export const relevantMembers = (
  members: readonly FeatureMember[],
  repositoryId: string,
  environment: string,
): RelevantMembers => {
  const inRepository = members.filter((each) => each.repositoryId === repositoryId);
  return {
    mains: inRepository.filter((each) => each.role === "main").sort(byBranchName),
    copies: inRepository
      .filter(
        (each) =>
          each.role === "env-copy" &&
          each.forEnvironment !== null &&
          sameEnvironment(each.forEnvironment, environment),
      )
      .sort(byBranchName),
  };
};

export const sortFlags = (flags: Iterable<PrOpenFlag>): PrOpenFlag[] => {
  const found = new Set(flags);
  return FLAG_ORDER.filter((flag) => found.has(flag));
};

export const pullRequestStatus = (pull: PullRequest): EnvironmentStatusPullRequest => {
  const flags: PrOpenFlag[] = [];
  if (pull.mergeableState === "dirty") {
    flags.push("conflict");
  }
  if (pull.checksState === "failing") {
    flags.push("checks-failing");
  }
  const reviewPending =
    pull.reviewState === "pending" || pull.reviewState === "changes-requested"
      ? pull.reviewState
      : undefined;
  if (reviewPending !== undefined) {
    flags.push("review-pending");
  }
  if (pull.draft) {
    flags.push("draft");
  }
  return {
    number: pull.number,
    title: pull.title,
    url: pull.url,
    headRef: pull.headRef,
    flags,
    ...(reviewPending === undefined ? {} : { reviewPending }),
  };
};

// A fork's PR names a branch of the fork, even when the name matches a member.
const openPullRequests = (
  input: RepositoryEnvironmentInput,
  environmentBranch: string,
  branchNames: ReadonlySet<string>,
): EnvironmentStatusPullRequest[] => {
  const fullName = (
    input.syncedFullName ?? `${input.repository.owner}/${input.repository.name}`
  ).toLowerCase();
  return input.pullRequests
    .filter(
      (pull) =>
        pull.repositoryId === input.repository.id &&
        pull.state === "open" &&
        pull.baseRef === environmentBranch &&
        branchNames.has(pull.headRef) &&
        pull.headRepositoryFullName?.toLowerCase() === fullName,
    )
    .sort((left, right) => left.number - right.number)
    .map(pullRequestStatus);
};

interface CheckedCommit {
  commit: EnvironmentStatusCommit;
  patchId: string | null;
  cherryPickedFrom: readonly string[];
  origin: ChangeSetCommitOrigin;
  presence: CommitPresence;
  /** Set when a main commit is present only through this pick SHA. */
  pairedThrough?: string;
}

type Combined = { commits: CheckedCommit[] } | { unknown: EnvironmentStatusUnknown };

const findReading = (
  input: RepositoryEnvironmentInput,
  member: FeatureMember,
): MemberReading | undefined =>
  input.readings.find(
    (reading) =>
      reading.repositoryId === member.repositoryId &&
      reading.branchName === member.branchName &&
      sameEnvironment(reading.environment, input.environment),
  );

// The outer labels only find the reading; what's inside must be about the same branch and place.
const labelProblem = (
  input: RepositoryEnvironmentInput,
  member: FeatureMember,
  reading: MemberReadingRead,
  environmentBranch: string,
): string | undefined => {
  const { changeSet, presence } = reading;
  if (changeSet.repositoryId !== member.repositoryId) {
    return "change set is for another repo";
  }
  if (presence.repositoryId !== member.repositoryId) {
    return "presence is for another repo";
  }
  if (changeSet.branch !== member.branchName) {
    return "change set is for another branch";
  }
  if (presence.branch !== member.branchName) {
    return "presence is for another branch";
  }
  if (!sameEnvironment(presence.environment, input.environment)) {
    return "presence is for another environment";
  }
  // Branch names are case-sensitive in git, unlike environment names.
  if (presence.environmentBranch !== environmentBranch) {
    return "presence is for another environment branch";
  }
  return undefined;
};

// One read gives both, so they agree; a commit without an answer makes the reading unusable.
const checkedCommits = (reading: MemberReadingRead): CheckedCommit[] | undefined => {
  const presenceBySha = new Map(reading.presence.commits.map((each) => [each.sha, each]));
  const checked: CheckedCommit[] = [];
  for (const commit of reading.changeSet.commits) {
    const presence = presenceBySha.get(commit.sha);
    if (presence === undefined) {
      return undefined;
    }
    checked.push({
      commit: { sha: commit.sha, subject: commit.subject, branchName: reading.branchName },
      patchId: commit.patchId,
      cherryPickedFrom: commit.cherryPickedFrom,
      origin: commit.origin,
      presence,
    });
  }
  return checked;
};

// A main commit not found itself takes its conflicted picks' answer: present only if all are.
const pairWithPicks = (main: CheckedCommit, picks: readonly CheckedCommit[]): CheckedCommit => {
  const [first] = picks;
  if (main.presence.state === "present" || first === undefined) {
    return main;
  }
  const sha = main.commit.sha;
  if (picks.some((pick) => pick.presence.state === "missing")) {
    return { ...main, presence: { sha, state: "missing" } };
  }
  const unknownPick = picks.find((pick) => pick.presence.state === "unknown");
  if (unknownPick !== undefined) {
    return { ...main, presence: { ...unknownPick.presence, sha } };
  }
  // Never true by now; it narrows the type.
  if (first.presence.state !== "present") {
    return main;
  }
  return {
    ...main,
    presence: {
      ...first.presence,
      sha,
      environmentSha: first.presence.environmentSha ?? first.commit.sha,
    },
    pairedThrough: first.commit.sha,
  };
};

/**
 * docs/04 §4 step 2: every main commit, plus the copies' own commits. A copy commit is the main's
 * (a cherry-pick) when it has a main commit's SHA or patch-id; that main commit's presence then
 * decides. A conflicted pick, whose `cherryPickedFrom` names an ordinary main change-set commit,
 * stands in for it: the main commit is present if it is itself, or if all its picks are. Trailers
 * naming anything else, merge resolutions included, are ignored. Anything
 * left on a copy, conflict fixes included, must be present too. An empty main is never `in`.
 */
const combineReadings = (
  input: RepositoryEnvironmentInput,
  relevant: RelevantMembers,
  environmentBranch: string,
): Combined => {
  // Every reading first, so an unreadable member is named before an empty one.
  const readings: Array<{ member: FeatureMember; checked: CheckedCommit[] }> = [];
  for (const member of [...relevant.mains, ...relevant.copies]) {
    const reading = findReading(input, member);
    const unreadable = (detail: string): Combined => ({
      unknown: { reason: "unreadable", branchName: member.branchName, detail },
    });
    if (reading === undefined) {
      return unreadable("not read");
    }
    if (reading.state === "unreadable") {
      return unreadable(reading.detail);
    }
    const problem = labelProblem(input, member, reading, environmentBranch);
    if (problem !== undefined) {
      return unreadable(problem);
    }
    const checked = checkedCommits(reading);
    if (checked === undefined) {
      return unreadable("presence does not match the change set");
    }
    readings.push({ member, checked });
  }
  const commits: CheckedCommit[] = [];
  // Where each main commit sits in `commits`, so a conflicted pick can stand in for it.
  const mainIndexBySha = new Map<string, number>();
  // A merge resolution is no commit anyone picks, so a trailer never pairs with one.
  const pairableIndexBySha = new Map<string, number>();
  const mainPatchIds = new Set<string>();
  const seen = new Set<string>();
  for (const { member, checked } of readings) {
    if (member.role !== "main") {
      continue;
    }
    if (checked.length === 0) {
      return { unknown: { reason: "no-commits", branchName: member.branchName } };
    }
    for (const each of checked) {
      if (each.patchId !== null) {
        mainPatchIds.add(each.patchId);
      }
      if (!seen.has(each.commit.sha)) {
        seen.add(each.commit.sha);
        mainIndexBySha.set(each.commit.sha, commits.length);
        if (each.origin === "commit") {
          pairableIndexBySha.set(each.commit.sha, commits.length);
        }
        commits.push(each);
      }
    }
  }
  const picksByIndex = new Map<number, CheckedCommit[]>();
  // Picks hold their place in copy order; a missing one stays listed only beside a present pick.
  const pickIndexes = new Map<CheckedCommit, number[]>();
  for (const { member, checked } of readings) {
    if (member.role === "main") {
      continue;
    }
    for (const each of checked) {
      const { sha } = each.commit;
      if (mainIndexBySha.has(sha)) {
        continue;
      }
      const pairedIndexes = each.cherryPickedFrom.flatMap((from) => {
        const index = pairableIndexBySha.get(from);
        return index === undefined ? [] : [index];
      });
      if (pairedIndexes.length > 0) {
        for (const index of pairedIndexes) {
          picksByIndex.set(index, [...(picksByIndex.get(index) ?? []), each]);
        }
        if (!seen.has(sha)) {
          seen.add(sha);
          pickIndexes.set(each, pairedIndexes);
          commits.push(each);
        }
        continue;
      }
      if (each.patchId !== null && mainPatchIds.has(each.patchId)) {
        continue;
      }
      if (!seen.has(sha)) {
        seen.add(sha);
        commits.push(each);
      }
    }
  }
  for (const [index, picks] of picksByIndex) {
    const main = commits[index];
    if (main !== undefined) {
      commits[index] = pairWithPicks(main, picks);
    }
  }
  // Alone, a missing pick adds nothing to its missing main; beside a present one it says which.
  const listed = commits.filter((each) => {
    const indexes = pickIndexes.get(each);
    return (
      indexes === undefined ||
      (each.presence.state === "missing" &&
        indexes.some(
          (index) =>
            commits[index]?.presence.state === "missing" &&
            (picksByIndex.get(index) ?? []).some((pick) => pick.presence.state === "present"),
        ))
    );
  });
  const first = readings[0];
  if (listed.length === 0 && first !== undefined) {
    return { unknown: { reason: "no-commits", branchName: first.member.branchName } };
  }
  return { commits: listed };
};

// Every relevant main's carried commits, once each; undefined when none was read here.
// A commit another relevant member brings is the feature's own, not carried.
const carriedFor = (
  input: RepositoryEnvironmentInput,
  relevant: RelevantMembers,
): EnvironmentStatusCommit[] | undefined => {
  const found = relevant.mains.flatMap((main) =>
    (input.carriedCommits ?? []).filter(
      (each) =>
        each.repositoryId === main.repositoryId &&
        each.branchName === main.branchName &&
        sameEnvironment(each.environment, input.environment),
    ),
  );
  if (found.length === 0) {
    return undefined;
  }
  const seen = new Set<string>();
  for (const member of [...relevant.mains, ...relevant.copies]) {
    const reading = findReading(input, member);
    if (reading?.state === "read") {
      for (const commit of reading.changeSet.commits) {
        seen.add(commit.sha);
      }
    }
  }
  return found.flatMap(({ commits }) =>
    commits.filter((commit) => !seen.has(commit.sha) && seen.add(commit.sha)),
  );
};

const environmentBranchOf = (repository: Repository, environment: string): string => {
  const mapping = repository.environments.find((each) =>
    sameEnvironment(each.environment, environment),
  );
  if (mapping === undefined) {
    throw new Error(
      `Repository ${repository.id} has no environment ${JSON.stringify(environment)}.`,
    );
  }
  return mapping.branch;
};

/**
 * docs/04 §4 steps 4-5, checked in this order: `not-targeted`, `missing` for a repo with no
 * relevant member yet, `unknown` (unreadable, no commits, or unknown commits beside present
 * ones), `in`, `blocked-by-stack`, `partial`, `pr-open`, `missing`. A hold turns any of these but
 * `not-targeted` and `in` into `held`.
 * `partial` beats `pr-open` (docs/04 lists it first, and it's first in needs attention); the PR
 * and its flags stay on any status. Carried commits go on every status but those two.
 */
export const repositoryEnvironmentStatus = (
  input: RepositoryEnvironmentInput,
): RepositoryEnvironmentStatus => {
  const environmentBranch = environmentBranchOf(input.repository, input.environment);
  const relevant = relevantMembers(input.members, input.repository.id, input.environment);
  const members = [...relevant.mains, ...relevant.copies];
  const pullRequests = openPullRequests(
    input,
    environmentBranch,
    new Set(members.map((each) => each.branchName)),
  );
  const result: RepositoryEnvironmentStatus = {
    repositoryId: input.repository.id,
    environment: input.environment,
    environmentBranch,
    status: "missing",
    flags: sortFlags(pullRequests.flatMap((each) => each.flags)),
    pullRequests,
    members,
    presentCommits: [],
    missingCommits: [],
    unknownCommits: [],
    copyDrift: (input.copyDrift ?? []).filter(
      (drift) =>
        drift.repositoryId === input.repository.id &&
        sameEnvironment(drift.environment, input.environment),
    ),
  };
  const withStatus = (status: EnvironmentStatus): RepositoryEnvironmentStatus => ({
    ...result,
    status,
  });

  if (!isTargeted(input.targetEnvironments, input.environment)) {
    return withStatus("not-targeted");
  }
  // A change already there reads `in`; a hold only explains why one isn't.
  const hold = findHold(input.holds, input.environment);
  const carriedCommits = carriedFor(input, relevant);
  const carried = carriedCommits === undefined ? {} : { carriedCommits };
  const notIn = (
    status: EnvironmentStatus,
    unknown?: EnvironmentStatusUnknown,
  ): RepositoryEnvironmentStatus =>
    hold !== undefined
      ? { ...withStatus("held"), hold, ...carried }
      : { ...withStatus(status), ...(unknown === undefined ? {} : { unknown }), ...carried };
  // docs/03: a repo still without a branch counts as missing.
  if (members.length === 0) {
    return notIn("missing");
  }

  const combined = combineReadings(input, relevant, environmentBranch);
  if ("unknown" in combined) {
    return notIn("unknown", combined.unknown);
  }
  for (const { commit, presence, pairedThrough } of combined.commits) {
    if (presence.state === "present") {
      result.presentCommits.push({
        ...commit,
        matchedBy: presence.matchedBy,
        ...(presence.environmentSha === undefined
          ? {}
          : { environmentSha: presence.environmentSha }),
        ...(presence.pullRequestNumber === undefined
          ? {}
          : { pullRequestNumber: presence.pullRequestNumber }),
        ...(pairedThrough === undefined ? {} : { pairedThrough }),
      });
    } else if (presence.state === "missing") {
      result.missingCommits.push(commit);
    } else {
      result.unknownCommits.push({ ...commit, reason: presence.reason });
    }
  }
  // With nothing present, unknown commits can't lift it above missing (005's presence `none`).
  const firstUnknown = result.unknownCommits[0];
  if (firstUnknown !== undefined && result.presentCommits.length > 0) {
    return notIn("unknown", { reason: "unknown-commits", branchName: firstUnknown.branchName });
  }
  if (result.missingCommits.length === 0 && firstUnknown === undefined) {
    return withStatus("in");
  }
  if (input.blockedByStack) {
    return notIn("blocked-by-stack");
  }
  if (result.presentCommits.length > 0) {
    return notIn("partial");
  }
  return notIn(pullRequests.length > 0 ? "pr-open" : "missing");
};
