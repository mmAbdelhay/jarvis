// Times and activity shared by cleanup, auto done and needs attention, on plain data.
import type { FeatureMember, PullRequest, Repository } from "../model.js";

export const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

/** A tracked branch's last commit, as the mirror listing gives it. */
export interface BranchActivity {
  repositoryId: string;
  branchName: string;
  /** The tip's committer date; the listing gives an unreadable one as the epoch. */
  lastCommitAt: string | null;
  lastAuthor?: string | null;
}

/** Milliseconds, or null for a missing, unreadable or epoch time: unknown is never old. */
export const knownTime = (value: string | null | undefined): number | null => {
  if (value === null || value === undefined) {
    return null;
  }
  const time = new Date(value).getTime();
  // The mirror listing writes an unreadable date as the epoch (005), so nothing at or before it is real.
  return Number.isNaN(time) || time <= 0 ? null : time;
};

/** Whole days from `since` to `now`; negative when `since` is in the future. */
export const wholeDays = (since: number, now: Date): number =>
  Math.floor((now.getTime() - since) / DAY_MILLISECONDS);

/** `days` or more have passed since `since`. */
export const idleFor = (since: number, now: Date, days: number): boolean =>
  now.getTime() - since >= days * DAY_MILLISECONDS;

// A fork's PR names a branch of the fork, even when the name matches one here.
export const isOwnHead = (
  pull: PullRequest,
  repository: Repository,
  syncedFullName: string | undefined,
): boolean =>
  pull.repositoryId === repository.id &&
  pull.headRepositoryFullName?.toLowerCase() ===
    (syncedFullName ?? `${repository.owner}/${repository.name}`).toLowerCase();

export interface BranchActivityInput {
  repository: Repository;
  branchName: string;
  activity: readonly BranchActivity[];
  pullRequests: readonly PullRequest[];
  syncedFullName?: string | undefined;
}

/**
 * Latest known activity on one branch: its tip commit, and its own PRs' creation, merge or close
 * (not `updatedAt`, which a comment on a long-merged PR moves). Null when none is known.
 */
export const branchLastActivity = (input: BranchActivityInput): number | null => {
  const commit = input.activity.find(
    (each) => each.repositoryId === input.repository.id && each.branchName === input.branchName,
  );
  const times = [knownTime(commit?.lastCommitAt)];
  for (const pull of input.pullRequests) {
    if (
      pull.headRef === input.branchName &&
      isOwnHead(pull, input.repository, input.syncedFullName)
    ) {
      times.push(knownTime(pull.createdAt), knownTime(pull.mergedAt), knownTime(pull.closedAt));
    }
  }
  const known = times.filter((each) => each !== null);
  return known.length > 0 ? Math.max(...known) : null;
};

export interface FeatureActivityInput {
  featureId: string;
  /** Any features' members; only this feature's are read. */
  members: readonly FeatureMember[];
  repositories: readonly Repository[];
  activity: readonly BranchActivity[];
  pullRequests: readonly PullRequest[];
  /** Repo id to the `owner/name` its last sync read, where known. */
  syncedFullNames?: Readonly<Record<string, string>> | undefined;
}

/** Latest known activity on a feature's members (`branchLastActivity` of each); null when none is known. */
export const featureLastActivity = (input: FeatureActivityInput): number | null => {
  const times: number[] = [];
  for (const member of input.members) {
    const repository = input.repositories.find((each) => each.id === member.repositoryId);
    if (member.featureId !== input.featureId || repository === undefined) {
      continue;
    }
    const time = branchLastActivity({
      repository,
      branchName: member.branchName,
      activity: input.activity,
      pullRequests: input.pullRequests,
      syncedFullName: input.syncedFullNames?.[repository.id],
    });
    if (time !== null) {
      times.push(time);
    }
  }
  return times.length > 0 ? Math.max(...times) : null;
};
