import { describe, expect, it } from "vitest";

import type { ActionState } from "../model.js";

import { ConflictError } from "../errors.js";

import {
  assertTransition,
  canTransition,
  IllegalActionTransitionError,
  isFinalActionState,
} from "./state-machine.js";

const states: ActionState[] = [
  "awaiting-approval",
  "approved",
  "running",
  "conflict",
  "succeeded",
  "failed",
  "aborted",
  "continued",
  "rejected",
  "expired",
];

const allowed: Array<[ActionState, ActionState]> = [
  ["awaiting-approval", "approved"],
  ["awaiting-approval", "rejected"],
  ["awaiting-approval", "expired"],
  ["approved", "running"],
  ["approved", "expired"],
  ["running", "succeeded"],
  ["running", "failed"],
  ["running", "conflict"],
  ["conflict", "continued"],
  ["conflict", "aborted"],
  ["conflict", "failed"],
];

describe("action state machine", () => {
  it("allows exactly the documented transitions", () => {
    for (const from of states) {
      for (const to of states) {
        const expected = allowed.some(([left, right]) => left === from && right === to);
        expect(canTransition(from, to), `${from} → ${to}`).toBe(expected);
      }
    }
  });

  it("treats succeeded, failed, aborted, continued, rejected and expired as final, never conflict", () => {
    expect(states.filter(isFinalActionState)).toEqual([
      "succeeded",
      "failed",
      "aborted",
      "continued",
      "rejected",
      "expired",
    ]);
  });

  it("never runs a conflicted action again: a continue is a new action", () => {
    expect(canTransition("conflict", "running")).toBe(false);
    expect(canTransition("conflict", "succeeded")).toBe(false);
    expect(canTransition("running", "aborted")).toBe(false);
    expect(canTransition("running", "continued")).toBe(false);
  });

  it("refuses an illegal transition with a conflict naming both states", () => {
    expect(() => {
      assertTransition("rejected", "approved");
    }).toThrow(IllegalActionTransitionError);
    expect(() => {
      assertTransition("awaiting-approval", "running");
    }).toThrow("An action that is awaiting-approval can't become running.");
    expect(new IllegalActionTransitionError("expired", "running")).toBeInstanceOf(ConflictError);
  });

  it("lets a running action neither be rejected nor expire", () => {
    expect(canTransition("running", "rejected")).toBe(false);
    expect(canTransition("running", "expired")).toBe(false);
  });
});
