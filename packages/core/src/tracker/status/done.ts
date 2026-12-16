// Auto `done` and reopening (spec 007 decision 2), on plain data.
import type {
  EnvironmentStatus,
  Feature,
  FeatureMember,
  FeatureStateChange,
  FeatureStatus,
  PullRequest,
  Repository,
  StackTree,
} from "../model.js";

import {
  type BranchActivity,
  featureLastActivity,
  idleFor,
  isOwnHead,
  knownTime,
} from "./activity.js";

export interface AutoDoneInput {
  /**
   * `doneAt` is when a `done` feature became done. Not `updatedAt`: title refreshes and manual
   * edits move that, which would hide a reopen.
   */
  features: ReadonlyArray<Pick<Feature, "id" | "state"> & { doneAt?: string | null }>;
  statuses: readonly FeatureStatus[];
  /** Every feature's members, deleted branches included. */
  members: readonly FeatureMember[];
  /** The last commit of each branch, from the mirror listing. */
  activity: readonly BranchActivity[];
  pullRequests: readonly PullRequest[];
  /** Every feature's stack trees; one not `complete` keeps its feature from `done`. */
  stackTrees: readonly StackTree[];
  repositories: readonly Repository[];
  now: Date;
  doneAfterDays: number;
  /** Repo id to the `owner/name` its last sync read, where known. */
  syncedFullNames?: Readonly<Record<string, string>>;
}

// What a cell may read while the feature still counts as `in` everywhere; `unknown` never does.
const DONE_CELLS: ReadonlySet<EnvironmentStatus> = new Set(["in", "not-targeted"]);
// `unknown` alone doesn't reopen: a lost read mustn't flip a finished feature back and forth.
const KEEPS_DONE: ReadonlySet<EnvironmentStatus> = new Set(["in", "not-targeted", "unknown"]);

const lastActivity = (input: AutoDoneInput, featureId: string): number | null =>
  featureLastActivity({ ...input, featureId });

/**
 * Work still under way: an open own-repo PR from or into a member, or a stack not known to be
 * merged.
 */
const stillInFlight = (input: AutoDoneInput, featureId: string): boolean =>
  input.stackTrees.some((tree) => tree.featureId === featureId && tree.collapse !== "complete") ||
  input.members.some((member) => {
    const repository = input.repositories.find((each) => each.id === member.repositoryId);
    return (
      member.featureId === featureId &&
      repository !== undefined &&
      input.pullRequests.some(
        (pull) =>
          pull.state === "open" &&
          (pull.headRef === member.branchName || pull.baseRef === member.branchName) &&
          isOwnHead(pull, repository, input.syncedFullNames?.[repository.id]),
      )
    );
  });

/**
 * Spec 007 decision 2. An `active` feature `in` every target environment (`not-targeted` cells
 * aside, at least one `in`) with no activity for `doneAfterDays`, no open PR from a member and
 * every stack `complete` becomes `done`. A `done` one reopens on a definite gap, on activity
 * newer than `doneAt`, or on work in flight; with `doneAt` known, changing `doneAfterDays` alone
 * reopens nothing. Unknown activity changes nothing. `archived` is never touched, and the store
 * has no manual `done` to respect (archive is the only manual state).
 */
export const featureStateChanges = (input: AutoDoneInput): FeatureStateChange[] => {
  const changes: FeatureStateChange[] = [];
  for (const feature of input.features) {
    const status = input.statuses.find((each) => each.featureId === feature.id);
    if (status === undefined || feature.state === "archived") {
      continue;
    }
    const cells = status.environments.map((each) => each.status);
    const last = lastActivity(input, feature.id);
    const lastActivityAt = last === null ? null : new Date(last).toISOString();

    if (feature.state === "active") {
      const inEverywhere = cells.every((each) => DONE_CELLS.has(each)) && cells.includes("in");
      const idle = last !== null && idleFor(last, input.now, input.doneAfterDays);
      if (inEverywhere && idle && !stillInFlight(input, feature.id)) {
        changes.push({
          featureId: feature.id,
          from: "active",
          to: "done",
          reason: "in-everywhere-and-idle",
          lastActivityAt,
        });
      }
    } else if (!cells.every((each) => KEEPS_DONE.has(each))) {
      changes.push({
        featureId: feature.id,
        from: "done",
        to: "active",
        reason: "no-longer-in",
        lastActivityAt,
      });
    } else {
      // Without a known `doneAt`, recent activity reopens it, so a missing value never freezes it.
      const doneAt = knownTime(feature.doneAt);
      const newActivity =
        last !== null &&
        (doneAt === null ? !idleFor(last, input.now, input.doneAfterDays) : last > doneAt);
      const reason = newActivity
        ? "new-activity"
        : stillInFlight(input, feature.id)
          ? "in-flight"
          : null;
      if (reason !== null) {
        changes.push({ featureId: feature.id, from: "done", to: "active", reason, lastActivityAt });
      }
    }
  }
  return changes;
};
