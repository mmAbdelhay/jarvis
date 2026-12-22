import type { ActionState } from "../model.js";

import { ConflictError } from "../errors.js";

/** The states an action starts in: waiting for the user, approved to run, or already stale. */
export const INITIAL_ACTION_STATES: readonly ActionState[] = [
  "awaiting-approval",
  "approved",
  "expired",
];

const TRANSITIONS: Readonly<Record<ActionState, readonly ActionState[]>> = {
  "awaiting-approval": ["approved", "rejected", "expired"],
  // The freshness check runs between approval and the start, so an approved action can still expire.
  approved: ["running", "expired"],
  running: ["succeeded", "failed", "conflict"],
  // A continue is its own plan and action (docs/05), so a conflict never runs again. Once no part is
  // open it ends continued (a part was continued), aborted (every part was) or failed.
  conflict: ["continued", "aborted", "failed"],
  succeeded: [],
  failed: [],
  aborted: [],
  continued: [],
  rejected: [],
  expired: [],
};

export const isFinalActionState = (state: ActionState): boolean => TRANSITIONS[state].length === 0;

/** The states an action can still leave: waiting, approved, running or in conflict. */
export const OPEN_ACTION_STATES: readonly ActionState[] = (
  Object.keys(TRANSITIONS) as ActionState[]
).filter((state) => !isFinalActionState(state));

export const canTransition = (from: ActionState, to: ActionState): boolean =>
  TRANSITIONS[from].includes(to);

/** An action can't move from its state to the asked one, e.g. approving a rejected action. */
export class IllegalActionTransitionError extends ConflictError {
  readonly from: ActionState;
  readonly to: ActionState;

  constructor(from: ActionState, to: ActionState) {
    super(`An action that is ${from} can't become ${to}.`);
    this.name = "IllegalActionTransitionError";
    this.from = from;
    this.to = to;
  }
}

export const assertTransition = (from: ActionState, to: ActionState): void => {
  if (!canTransition(from, to)) {
    throw new IllegalActionTransitionError(from, to);
  }
};
