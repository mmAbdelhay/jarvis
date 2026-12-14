import type { DatabaseSync } from "node:sqlite";

import { deleteCommitPatchIds } from "./commit-patch-ids.js";
import { inTransaction } from "./transaction.js";

// P1 holds only the wipe that updateRepository runs when a repo has become another one. The rest
// of PR Tracker's settings/tracked-branches.ts arrives with change identity (P2).

/** How many were deleted. Sync code goes through `wipeRepositoryChangeIdentity`, not this. */
export const deleteTrackedBranches = (database: DatabaseSync, repositoryId: string): number =>
  Number(
    database.prepare("DELETE FROM tracked_branches WHERE repository_id = ?").run(repositoryId)
      .changes,
  );

/**
 * Forgets a repo's branches and patch-ids when it has become a different repo, whose commits the
 * fork points don't belong to. Apart from `wipeRepositoryPullRequestData`, which also runs on a
 * changed sync window and a first sync: the repo is the same then, and fork points must survive.
 */
export const wipeRepositoryChangeIdentity = (
  database: DatabaseSync,
  repositoryId: string,
): void => {
  inTransaction(database, () => {
    deleteTrackedBranches(database, repositoryId);
    deleteCommitPatchIds(database, repositoryId);
  });
};
