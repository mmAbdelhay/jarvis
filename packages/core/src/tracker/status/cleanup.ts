// Stale tracked branches for the cleanup list (docs/04 §1), on plain data.
import type {
  BranchPresence,
  CleanupItem,
  CleanupReason,
  EnvironmentStatus,
  Feature,
  FeatureMember,
  FeatureStatus,
  PullRequest,
  Repository,
  TrackedBranch,
} from "../model.js";

import {
  type BranchActivity,
  branchLastActivity,
  idleFor,
  isOwnHead,
  knownTime,
  wholeDays,
} from "./activity.js";
import { type MemberReading, sameEnvironment } from "./environment-status.js";

export interface CleanupInput {
  /** Every repo, in the repo list's order. */
  repositories: readonly Repository[];
  /** Tracked branches; deleted ones are skipped. */
  branches: readonly TrackedBranch[];
  /** The last commit of each branch, from the mirror listing. */
  activity: readonly BranchActivity[];
  /** Each branch's change set and presence in each environment of its repo. */
  readings: readonly MemberReading[];
  pullRequests: readonly PullRequest[];
  /** To name the feature a stale branch is in. */
  members: readonly FeatureMember[];
  /** With `statuses`: an active feature short of a target keeps its members off as inactive. */
  features: ReadonlyArray<Pick<Feature, "id" | "state">>;
  statuses: readonly FeatureStatus[];
  now: Date;
  staleAfterDays: number;
  /** Repo id to the `owner/name` its last sync read, where known. */
  syncedFullNames?: Readonly<Record<string, string>>;
}

export const branchKey = (repositoryId: string, branchName: string): string =>
  `${repositoryId}\u0000${branchName}`;

/** The branches cleanup lists, which needs attention leaves out of unassigned (spec scenario 8). */
export const staleBranchKeys = (items: readonly CleanupItem[]): Set<string> =>
  new Set(items.map((each) => branchKey(each.repositoryId, each.branchName)));

// A feature with a target environment at one of these hasn't arrived everywhere it aims at yet.
const ARRIVED: ReadonlySet<EnvironmentStatus> = new Set(["in", "not-targeted"]);

const byText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Presence in each of the repo's environments, or undefined where it wasn't read for that branch. */
const environmentPresence = (
  repository: Repository,
  branchName: string,
  readings: readonly MemberReading[],
): Array<BranchPresence | undefined> =>
  repository.environments.map(({ environment, branch }) => {
    const found = readings.find(
      (each) =>
        each.repositoryId === repository.id &&
        each.branchName === branchName &&
        sameEnvironment(each.environment, environment),
    );
    // An answer against another branch than the environment maps to says nothing about it.
    return found?.state === "read" && found.presence.environmentBranch === branch
      ? found.presence
      : undefined;
  });

/**
 * Change-set commits definitely in no environment branch; one unknown anywhere may be there, so
 * it isn't counted. Null unless every environment was read.
 */
const unmergedCount = (presence: ReadonlyArray<BranchPresence | undefined>): number | null => {
  const read = presence.filter((each) => each !== undefined);
  if (read.length === 0 || read.length < presence.length) {
    return null;
  }
  const maybeSomewhere = new Set(
    read.flatMap((each) =>
      each.commits.filter((commit) => commit.state !== "missing").map((commit) => commit.sha),
    ),
  );
  return (read[0]?.commits ?? []).filter((commit) => !maybeSomewhere.has(commit.sha)).length;
};

/** Members of active features with a target environment not yet `in`. */
const unfinishedMemberKeys = (input: CleanupInput): Set<string> => {
  const unfinished = new Set(
    input.statuses
      .filter(
        (status) =>
          input.features.some((each) => each.id === status.featureId && each.state === "active") &&
          status.environments.some((each) => !ARRIVED.has(each.status)),
      )
      .map((status) => status.featureId),
  );
  return new Set(
    input.members
      .filter((each) => unfinished.has(each.featureId))
      .map((each) => branchKey(each.repositoryId, each.branchName)),
  );
};

const pullNumbers = (pulls: readonly PullRequest[]): number[] =>
  pulls.map((pull) => pull.number).sort((left, right) => left - right);

const cleanupDetail = (
  reasons: readonly CleanupReason[],
  idleDays: number | null,
  unmergedCommits: number | null,
  openPullRequestsInto: readonly number[],
): string => {
  const parts: string[] = [];
  if (reasons.includes("merged-everywhere")) {
    parts.push("merged into every environment");
  }
  if (reasons.includes("inactive")) {
    const idle = `no activity for ${idleDays ?? "?"} days`;
    parts.push(reasons.includes("merged-everywhere") ? idle : `${idle}, no open PR`);
  }
  if (openPullRequestsInto.length > 0) {
    const numbers = openPullRequestsInto.map((number) => `#${number}`).join(", ");
    parts.push(`open ${openPullRequestsInto.length === 1 ? "PR" : "PRs"} into it: ${numbers}`);
  }
  if (unmergedCommits === null) {
    parts.push("unmerged commits unknown");
  } else if (unmergedCommits > 0) {
    parts.push(`${plural(unmergedCommits, "commit")} in no environment`);
  }
  return parts.join("; ");
};

/**
 * docs/04 §1: stale when its own change set is `all` in every environment branch of its repo
 * (works for branches in no feature, which have no targets), or when its latest activity (tip
 * commit, or its own PRs' creation, merge or close) is `staleAfterDays` or more ago with no open
 * PR from or into it, unless it belongs to an active feature short of a target environment. An
 * unknown date is never old.
 */
export const cleanupItems = (input: CleanupInput): CleanupItem[] => {
  const repositoryIndex = new Map(input.repositories.map((each, i) => [each.id, i]));
  const unfinished = unfinishedMemberKeys(input);
  const items: CleanupItem[] = [];
  for (const branch of input.branches) {
    const repository = input.repositories.find((each) => each.id === branch.repositoryId);
    if (repository === undefined || branch.deletedAt !== null) {
      continue;
    }
    const presence = environmentPresence(repository, branch.name, input.readings);
    // An empty change set has nothing to merge yet, so a new branch isn't cleaned up for it.
    const merged = presence.length > 0 && presence.every((each) => each?.overall === "all");

    const activity = input.activity.find(
      (each) => each.repositoryId === branch.repositoryId && each.branchName === branch.name,
    );
    const lastCommit = knownTime(activity?.lastCommitAt);
    const syncedFullName = input.syncedFullNames?.[repository.id];
    const lastActivity = branchLastActivity({
      repository,
      branchName: branch.name,
      activity: input.activity,
      pullRequests: input.pullRequests,
      syncedFullName,
    });
    const open = input.pullRequests.filter(
      (pull) => pull.repositoryId === repository.id && pull.state === "open",
    );
    const fromBranch = open.filter(
      (pull) => pull.headRef === branch.name && isOwnHead(pull, repository, syncedFullName),
    );
    const intoBranch = open.filter((pull) => pull.baseRef === branch.name);
    const inactive =
      lastActivity !== null &&
      idleFor(lastActivity, input.now, input.staleAfterDays) &&
      fromBranch.length === 0 &&
      intoBranch.length === 0 &&
      !unfinished.has(branchKey(repository.id, branch.name));

    const reasons: CleanupReason[] = [
      ...(merged ? (["merged-everywhere"] as const) : []),
      ...(inactive ? (["inactive"] as const) : []),
    ];
    if (reasons.length === 0) {
      continue;
    }
    const idleDays = lastActivity === null ? null : wholeDays(lastActivity, input.now);
    const unmergedCommits = merged ? 0 : unmergedCount(presence);
    const openPullRequestsInto = pullNumbers(intoBranch);
    items.push({
      repositoryId: repository.id,
      branchName: branch.name,
      headSha: branch.headSha,
      reasons,
      lastCommitAt: lastCommit === null ? null : new Date(lastCommit).toISOString(),
      idleDays,
      lastAuthor: activity?.lastAuthor ?? null,
      featureId:
        input.members.find(
          (each) => each.repositoryId === repository.id && each.branchName === branch.name,
        )?.featureId ?? null,
      unmergedCommits,
      openPullRequestNumbers: pullNumbers(fromBranch),
      openPullRequestsInto,
      detail: cleanupDetail(reasons, idleDays, unmergedCommits, openPullRequestsInto),
    });
  }
  return items.sort(
    (left, right) =>
      (repositoryIndex.get(left.repositoryId) ?? 0) -
        (repositoryIndex.get(right.repositoryId) ?? 0) || byText(left.branchName, right.branchName),
  );
};
