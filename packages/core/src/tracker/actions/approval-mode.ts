import type { ActionKind, ApprovalMode, ApprovalOverrides } from "../model.js";

import { isUserOnlyActionKind } from "./user-only-kinds.js";

export interface ApprovalModeInput {
  /** `agentWriteApproval`. */
  global: ApprovalMode;
  overrides: ApprovalOverrides;
  kind: ActionKind;
  /** Every repo the plan acts on. */
  repositoryIds: readonly string[];
  /** The plan rewrites a teammate's branch. */
  needsGuardOverride: boolean;
}

/**
 * Who approves an agent's confirmed plan (docs/05 "Who approves agent writes"): the global setting,
 * then the repo's override, then the action kind's, the most specific winning. A plan over several
 * repos needs the user if any repo does. A force-push guard override is always the user's.
 */
export const resolveApprovalMode = ({
  global,
  overrides,
  kind,
  repositoryIds,
  needsGuardOverride,
}: ApprovalModeInput): ApprovalMode => {
  // A user-only kind's mode is the user's whatever the store holds (spec 021, decision 1).
  if (needsGuardOverride || isUserOnlyActionKind(kind)) {
    return "user";
  }
  const kindMode = overrides.byKind[kind];
  if (kindMode !== undefined) {
    return kindMode;
  }
  const repositoryModes = repositoryIds.map(
    (repositoryId) => overrides.byRepository[repositoryId] ?? global,
  );
  if (repositoryModes.length === 0) {
    return global;
  }
  return repositoryModes.includes("user") ? "user" : "self";
};
