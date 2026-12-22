import type { DatabaseSync } from "node:sqlite";

import { CommitReadError, findMissingCommits } from "../mirror/commit-reads.js";
import { listMirrorBranches } from "../mirror/mirror-git.js";
import { deleteCommitPatchIdsOfOtherSchemes, patchIdScheme } from "../settings/commit-patch-ids.js";
import {
  listForkPointStates,
  markTrackedBranchesDeleted,
  type TrackedBranchDeletion,
  type TrackedBranchSighting,
  writeTrackedBranchSightings,
} from "../settings/tracked-branches.js";
import { inTransaction } from "../settings/transaction.js";

import {
  decideBranchForkPoint,
  type EnvironmentLines,
  planForkPoint,
  readEnvironmentLines,
} from "./fork-point.js";

/**
 * A `branch_exclusions` glob: `*` matches any run of characters and `?` any one, `/` included, so
 * `dependabot/*` covers `dependabot/npm_and_yarn/x`. `**` is the same as `*`. Everything else is
 * literal. Case-sensitive, like git's branch names. An empty pattern matches nothing.
 */
export const matchesBranchPattern = (name: string, pattern: string): boolean => {
  if (pattern === "") {
    return false;
  }
  // Two pointers over code points, not a regex: a regex took seconds to backtrack on `*a*a*a…b`.
  const characters = [...name];
  const glob = [...pattern];
  let nameAt = 0;
  let globAt = 0;
  // The last `*` seen, and where in the name its run began; -1 until there is one.
  let starAt = -1;
  let starNameAt = 0;
  while (nameAt < characters.length) {
    const wanted = glob[globAt];
    if (wanted === "*") {
      starAt = globAt;
      starNameAt = nameAt;
      globAt += 1;
    } else if (wanted !== undefined && (wanted === "?" || wanted === characters[nameAt])) {
      nameAt += 1;
      globAt += 1;
    } else if (starAt === -1) {
      return false;
    } else {
      // Let the last `*` take one more character and retry the rest from there.
      starNameAt += 1;
      nameAt = starNameAt;
      globAt = starAt + 1;
    }
  }
  while (glob[globAt] === "*") {
    globAt += 1;
  }
  return globAt === glob.length;
};

export const isExcludedBranch = (name: string, patterns: readonly string[]): boolean =>
  patterns.some((pattern) => matchesBranchPattern(name, pattern));

export interface TrackBranchesRequest {
  database: DatabaseSync;
  repositoryId: string;
  mirrorPath: string;
  /** The repo's environment branch names; compared in memory, never passed to git. */
  environmentBranches: readonly string[];
  /** `branch_exclusions` globs from the app settings. */
  exclusions: readonly string[];
  /** Picks the patch-id scheme; other schemes are pruned with the run's writes. */
  gitVersion: string;
  at: Date;
  /** Checked between branches and before the write; once aborted, rejects with its reason and writes nothing. */
  signal?: AbortSignal | undefined;
  /**
   * Runs first inside the write transaction; a throw writes nothing. The service re-checks the
   * repo's identity here, so a rename during the run can't store the old repo's branches.
   */
  beforeWrite?: () => void;
  /** Jarvis: the host OS, from the entry point, for every timed git read (see `CommitReadOptions`). */
  platform?: NodeJS.Platform | undefined;
}

export interface TrackBranchesResult {
  /** Branches found that are neither environment branches nor excluded. */
  tracked: number;
  written: number;
  /** Sightings skipped because another process moved the row on since it was read. */
  skippedStale: number;
  markedDeleted: number;
  /** Branches whose tip couldn't be read as a commit; left as stored. */
  unreadable: string[];
}

/**
 * Records a repo's branches after a mirror fetch: one listing, one batched check of the old heads,
 * one first-parent walk per environment branch when some branch needs a fork point derived or
 * compared, then usually one short read per branch whose head moved. An unchanged repo costs the
 * listing alone. Sightings, deletions and the patch-id pruning are written in one transaction,
 * and nothing at all when an environment tip isn't a commit (`EnvironmentBranchUnreadableError`).
 * Names stay in memory and SQL: git only ever gets SHAs.
 */
export const trackRepositoryBranches = async (
  request: TrackBranchesRequest,
): Promise<TrackBranchesResult> => {
  const { database, repositoryId, mirrorPath } = request;
  const readOptions = { platform: request.platform };
  const branches = await listMirrorBranches(mirrorPath);
  const environments = new Set(request.environmentBranches);
  const tracked = branches.filter(
    ({ name }) => !environments.has(name) && !isExcludedBranch(name, request.exclusions),
  );
  const states = listForkPointStates(database, repositoryId);
  const oldHeads = tracked.flatMap(({ name, sha }) => {
    const headSha = states.get(name)?.headSha ?? null;
    return headSha === null || headSha === sha ? [] : [headSha];
  });
  const missing = new Set(await findMissingCommits(mirrorPath, oldHeads, readOptions));
  const oldHeadExists = (name: string) => {
    const headSha = states.get(name)?.headSha ?? null;
    return headSha !== null && !missing.has(headSha);
  };
  const needsLines = tracked.some(
    ({ name, sha }) => planForkPoint(states.get(name), sha, oldHeadExists(name)) !== "keep",
  );
  const lines: EnvironmentLines = needsLines
    ? await readEnvironmentLines(
        mirrorPath,
        repositoryId,
        branches.filter(({ name }) => environments.has(name)),
        readOptions,
      )
    : { holders: new Map() };

  const sightings: TrackedBranchSighting[] = [];
  const unreadable: string[] = [];
  for (const { name, sha } of tracked) {
    request.signal?.throwIfAborted();
    const previous = states.get(name);
    const oldHead = previous?.headSha ?? null;
    try {
      // One at a time: a sync shouldn't take every core, and most branches need no read at all.
      // eslint-disable-next-line no-await-in-loop
      const forkPoint = await decideBranchForkPoint(
        mirrorPath,
        lines,
        previous,
        sha,
        oldHeadExists(name),
        readOptions,
      );
      sightings.push({ name, headSha: sha, forkPoint, expectedHeadSha: oldHead });
    } catch (error) {
      // A tip that isn't a commit mustn't cost every other branch its sighting.
      if (!(error instanceof CommitReadError) || error.kind !== "missing-commit") {
        throw error;
      }
      unreadable.push(name);
    }
  }

  // Against what's tracked, not listed: a branch since excluded or made an environment branch goes too.
  const trackedNames = new Set(tracked.map(({ name }) => name));
  // An empty listing is more likely a broken fetch than a repo with no branches at all.
  const gone: TrackedBranchDeletion[] =
    branches.length === 0
      ? []
      : [...states].flatMap(([name, state]) =>
          state.deleted || trackedNames.has(name) ? [] : [{ name, expectedHeadSha: state.headSha }],
        );
  request.signal?.throwIfAborted();
  return inTransaction(database, () => {
    request.beforeWrite?.();
    deleteCommitPatchIdsOfOtherSchemes(database, repositoryId, patchIdScheme(request.gitVersion));
    const { written, skippedStale } = writeTrackedBranchSightings(
      database,
      repositoryId,
      sightings,
      request.at,
    );
    const markedDeleted = markTrackedBranchesDeleted(database, repositoryId, gone, request.at);
    return { tracked: tracked.length, written, skippedStale, markedDeleted, unreadable };
  });
};
