import type { UserOnlyActionKind } from "../model.js";

/** The kinds that delete and restore branches (spec 021). */
export const DELETE_BRANCHES_KIND = "delete-branches";
export const RESTORE_BRANCH_KIND = "restore-branch";

/** Kinds no agent may plan, confirm or approve, and no approval override covers (decision 1). */
export const USER_ONLY_ACTION_KINDS: readonly UserOnlyActionKind[] = [
  DELETE_BRANCHES_KIND,
  RESTORE_BRANCH_KIND,
];

export const isUserOnlyActionKind = (kind: string): kind is UserOnlyActionKind =>
  (USER_ONLY_ACTION_KINDS as readonly string[]).includes(kind);

/** Why an agent's plan, confirmation or approval of a user-only kind is refused. */
export const USER_ONLY_REFUSAL =
  "Deleting and restoring branches is the user's own action in Jarvis; an agent can't plan, confirm or approve it.";
