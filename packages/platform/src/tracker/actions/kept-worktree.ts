import type { CommitReadOptions } from "../mirror/commit-reads.js";
import { readWorktreeFingerprint } from "../mirror/mirror-worktree.js";
import type { ActionConflict } from "../settings/action-conflicts.js";

/**
 * Whether a conflict's kept worktree is exactly as the conflict left it (spec 019 decision 2: an
 * agent may abort only then). Anything that can't be read, a missing worktree included, counts as
 * changed: only a proven-untouched worktree lets an agent throw work away.
 */
export const isKeptWorktreeUnchanged = async (
  conflict: Pick<ActionConflict, "worktreePath" | "worktreeFingerprint">,
  mirrorPath: string,
  // Jarvis: the host OS from the entry point, for the fingerprint's timed git reads.
  options: CommitReadOptions = {},
): Promise<boolean> => {
  try {
    const now = await readWorktreeFingerprint({
      mirrorPath,
      worktreePath: conflict.worktreePath,
      ...options,
    });
    return now === conflict.worktreeFingerprint;
  } catch {
    return false;
  }
};
