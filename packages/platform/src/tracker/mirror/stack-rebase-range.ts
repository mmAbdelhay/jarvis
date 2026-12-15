import { validatedSha } from "./commit-reads.js";

/** What docs/04 §6 knows about a node needing a rebase, as `rebaseOnto` needs it. */
export type StackRebaseFacts =
  | {
      reason: "parent-squashed";
      nodeHeadSha: string;
      /** The head SHA of the parent's merged PR: the old parent tip the node still holds. */
      mergedParentHeadSha: string;
      /** The tip of the branch the parent's PR merged into, holding the squash commit now. */
      newBaseSha: string;
    }
  | {
      reason: "parent-moved";
      nodeHeadSha: string;
      /** The rewritten parent's current tip. */
      parentHeadSha: string;
      /** The newest stale parent copy in the node (`readOldParentTip`). */
      oldParentTipSha: string;
    };

/** The `rebase --onto <newBase> <upstream>` arguments: drop `upstream` and below, keep the rest. */
export interface StackRebaseRange {
  upstream: string;
  newBase: string;
}

/**
 * The range for a node's rebase. Pure.
 * - `parent-squashed`: drop up to the merged PR's head, which is everything the squash holds,
 *   and replay the rest onto the merge target's tip.
 * - `parent-moved`: drop up to the old parent tip in the node (its merge-base with the old
 *   parent), and replay the rest onto the parent's rewritten tip.
 * Throws `InvalidRevisionError` on a value that isn't a full SHA, and refuses an upstream equal to
 * the new base, as there is nothing to move.
 */
export const stackRebaseRange = (facts: StackRebaseFacts): StackRebaseRange => {
  validatedSha(facts.nodeHeadSha);
  const range =
    facts.reason === "parent-squashed"
      ? {
          upstream: validatedSha(facts.mergedParentHeadSha),
          newBase: validatedSha(facts.newBaseSha),
        }
      : {
          upstream: validatedSha(facts.oldParentTipSha),
          newBase: validatedSha(facts.parentHeadSha),
        };
  if (range.upstream === range.newBase) {
    throw new Error(`Nothing to rebase: the node already sits on ${range.newBase}.`);
  }
  return range;
};
