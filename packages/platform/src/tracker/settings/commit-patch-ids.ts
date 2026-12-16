import type { DatabaseSync } from "node:sqlite";

// P1 holds only deleteCommitPatchIds, which wipeRepositoryChangeIdentity needs. The rest of PR
// Tracker's settings/commit-patch-ids.ts arrives with change identity (P2).

/** How many were deleted. Sync code goes through `wipeRepositoryChangeIdentity`, not this. */
export const deleteCommitPatchIds = (database: DatabaseSync, repositoryId: string): number =>
  Number(
    database.prepare("DELETE FROM commit_patch_ids WHERE repository_id = ?").run(repositoryId)
      .changes,
  );
