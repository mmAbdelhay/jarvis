import { describe, expect, it } from "vitest";

import { InvalidRevisionError } from "./commit-reads.js";
import { stackRebaseRange } from "./stack-rebase-range.js";

const node = "a".repeat(40);
const mergedHead = "b".repeat(40);
const baseTip = "c".repeat(40);
const parentTip = "d".repeat(40);
const oldTip = "e".repeat(40);

describe("stackRebaseRange", () => {
  it("after a squash, drops up to the merged PR's head and goes onto the merge target", () => {
    expect(
      stackRebaseRange({
        reason: "parent-squashed",
        nodeHeadSha: node,
        mergedParentHeadSha: mergedHead,
        newBaseSha: baseTip,
      }),
    ).toEqual({ upstream: mergedHead, newBase: baseTip });
  });

  it("after a rewrite, drops up to the old parent tip and goes onto the parent's new tip", () => {
    expect(
      stackRebaseRange({
        reason: "parent-moved",
        nodeHeadSha: node,
        parentHeadSha: parentTip,
        oldParentTipSha: oldTip,
      }),
    ).toEqual({ upstream: oldTip, newBase: parentTip });
  });

  it("refuses a value that is not a full SHA", () => {
    expect(() =>
      stackRebaseRange({
        reason: "parent-squashed",
        nodeHeadSha: node,
        mergedParentHeadSha: "HEAD",
        newBaseSha: baseTip,
      }),
    ).toThrow(InvalidRevisionError);
    expect(() =>
      stackRebaseRange({
        reason: "parent-moved",
        nodeHeadSha: "abc",
        parentHeadSha: parentTip,
        oldParentTipSha: oldTip,
      }),
    ).toThrow(InvalidRevisionError);
  });

  it("refuses an upstream equal to the new base", () => {
    expect(() =>
      stackRebaseRange({
        reason: "parent-moved",
        nodeHeadSha: node,
        parentHeadSha: parentTip,
        oldParentTipSha: parentTip,
      }),
    ).toThrow(/Nothing to rebase/u);
  });
});
