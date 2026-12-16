import { describe, expect, it } from "vitest";

import type { TrackedBranchForkState } from "../settings/tracked-branches.js";

import {
  candidateSkipsOldHead,
  decideForkPoint,
  type ForkPointCandidate,
  type ForkPointFacts,
  planForkPoint,
} from "./fork-point.js";

const oldHead = "1".repeat(40);
const newHead = "2".repeat(40);
const recordedFork = "a".repeat(40);
const candidateSha = "b".repeat(40);

const candidate: ForkPointCandidate = { sha: candidateSha, forkedFrom: "dev" };

const previous = (changes: Partial<TrackedBranchForkState> = {}): TrackedBranchForkState => ({
  headSha: oldHead,
  forkPointSha: recordedFork,
  forkedFrom: "dev",
  deleted: false,
  ...changes,
});

const facts = (changes: Partial<ForkPointFacts> = {}): ForkPointFacts => ({
  oldHeadExists: true,
  oldHeadOnFirstParentLine: false,
  oldHeadIsAncestor: false,
  candidate,
  candidateAboveRecordedForkPoint: false,
  ...changes,
});

const setTo = (value: ForkPointCandidate | null) => ({
  action: "set",
  sha: value?.sha ?? null,
  forkedFrom: value?.forkedFrom ?? null,
});

const restartAt = (value: ForkPointCandidate | null) => ({
  action: "restart",
  sha: value?.sha ?? null,
  forkedFrom: value?.forkedFrom ?? null,
});

describe("decideForkPoint (rule 2)", () => {
  describe("first sight", () => {
    it("sets the derived candidate", () => {
      expect(decideForkPoint(undefined, newHead, facts())).toEqual(setTo(candidate));
    });

    it("sets none when no boundary was found", () => {
      expect(decideForkPoint(undefined, newHead, facts({ candidate: null }))).toEqual(setTo(null));
    });
  });

  describe("an unmoved head", () => {
    it("keeps the record", () => {
      expect(decideForkPoint(previous({ headSha: newHead }), newHead, facts())).toEqual({
        action: "keep",
      });
    });

    it("keeps the record of a deleted branch back at the same head", () => {
      expect(
        decideForkPoint(previous({ headSha: newHead, deleted: true }), newHead, facts()),
      ).toEqual({ action: "keep" });
    });

    it("keeps an unknown fork point unknown: nothing changed to derive from", () => {
      expect(
        decideForkPoint(previous({ headSha: newHead, forkPointSha: null }), newHead, facts()),
      ).toEqual({ action: "keep" });
    });
  });

  describe("derives again", () => {
    it("when the fork point is unknown, even with the old head on the line", () => {
      expect(
        decideForkPoint(
          previous({ forkPointSha: null, forkedFrom: null }),
          newHead,
          facts({ oldHeadOnFirstParentLine: true, oldHeadIsAncestor: true }),
        ),
      ).toEqual(setTo(candidate));
    });

    it("when the old head is the fork point (no own commits yet)", () => {
      expect(
        decideForkPoint(
          previous({ forkPointSha: oldHead }),
          newHead,
          facts({ oldHeadOnFirstParentLine: true, oldHeadIsAncestor: true }),
        ),
      ).toEqual(setTo(candidate));
    });

    it("when the old head is missing from the mirror", () => {
      expect(decideForkPoint(previous(), newHead, facts({ oldHeadExists: false }))).toEqual(
        setTo(candidate),
      );
    });

    it("when the stored head is unreadable", () => {
      expect(decideForkPoint(previous({ headSha: null }), newHead, facts())).toEqual(
        setTo(candidate),
      );
    });
  });

  describe("a moved head with a recorded fork point", () => {
    it("keeps it while the old head is on the new first-parent line", () => {
      expect(
        decideForkPoint(
          previous(),
          newHead,
          facts({ oldHeadOnFirstParentLine: true, oldHeadIsAncestor: true }),
        ),
      ).toEqual({ action: "keep" });
    });

    it("sets the re-derived candidate after a rewrite", () => {
      expect(decideForkPoint(previous(), newHead, facts())).toEqual(setTo(candidate));
    });

    it("sets the re-derived candidate when the old head came in on a side", () => {
      expect(decideForkPoint(previous(), newHead, facts({ oldHeadIsAncestor: true }))).toEqual(
        setTo(candidate),
      );
    });

    it("keeps it when the candidate lies on the old line above it (own commits reached a line)", () => {
      expect(
        decideForkPoint(previous(), newHead, facts({ candidateAboveRecordedForkPoint: true })),
      ).toEqual({ action: "keep" });
    });

    it("sets the candidate when it is the recorded fork point itself", () => {
      const same = { sha: recordedFork, forkedFrom: "uat" };
      expect(
        decideForkPoint(
          previous(),
          newHead,
          facts({ candidate: same, candidateAboveRecordedForkPoint: true }),
        ),
      ).toEqual(setTo(same));
    });

    it("records none when no boundary is left, never a stale one beside the new head", () => {
      expect(decideForkPoint(previous(), newHead, facts({ candidate: null }))).toEqual(setTo(null));
    });
  });

  describe("a name back after deletion (rule 2, restarting when the old head is off the line)", () => {
    const deleted = previous({ deleted: true });
    const recorded = { sha: recordedFork, forkedFrom: "dev" };

    it("keeps the record when the old head is on the new line", () => {
      expect(
        decideForkPoint(
          deleted,
          newHead,
          facts({ oldHeadOnFirstParentLine: true, oldHeadIsAncestor: true }),
        ),
      ).toEqual({ action: "keep" });
    });

    it("restarts at the re-derived candidate when the old head is not on the new line", () => {
      expect(decideForkPoint(deleted, newHead, facts({ oldHeadIsAncestor: true }))).toEqual(
        restartAt(candidate),
      );
    });

    it("restarts at the recorded fork point when the candidate lies on the old line above it", () => {
      expect(
        decideForkPoint(deleted, newHead, facts({ candidateAboveRecordedForkPoint: true })),
      ).toEqual(restartAt(recorded));
    });

    it("restarts at the candidate when it is the recorded fork point itself", () => {
      const same = { sha: recordedFork, forkedFrom: "uat" };
      expect(
        decideForkPoint(
          deleted,
          newHead,
          facts({ candidate: same, candidateAboveRecordedForkPoint: true }),
        ),
      ).toEqual(restartAt(same));
    });

    it("restarts with none when no boundary is left", () => {
      expect(decideForkPoint(deleted, newHead, facts({ candidate: null }))).toEqual(
        restartAt(null),
      );
    });

    it("restarts when the old head is missing", () => {
      expect(decideForkPoint(deleted, newHead, facts({ oldHeadExists: false }))).toEqual(
        restartAt(candidate),
      );
    });

    it("restarts when the old head is unreadable", () => {
      expect(decideForkPoint(previous({ deleted: true, headSha: null }), newHead, facts())).toEqual(
        restartAt(candidate),
      );
    });

    it("derives without restarting when it had no own commits and its old head is on the line", () => {
      expect(
        decideForkPoint(
          previous({ deleted: true, forkPointSha: oldHead }),
          newHead,
          facts({ oldHeadOnFirstParentLine: true, oldHeadIsAncestor: true }),
        ),
      ).toEqual(setTo(candidate));
    });
  });
});

describe("planForkPoint", () => {
  it("derives a new branch", () => {
    expect(planForkPoint(undefined, newHead, true)).toBe("derive");
  });

  it("keeps an unmoved head with no reads", () => {
    expect(planForkPoint(previous({ headSha: newHead }), newHead, true)).toBe("keep");
  });

  it.each([
    ["an unknown fork point", previous({ forkPointSha: null }), true],
    ["the old head at the fork point", previous({ forkPointSha: oldHead }), true],
    ["a missing old head", previous(), false],
    ["an unreadable old head", previous({ headSha: null }), true],
  ])("derives with %s", (_label, state, exists) => {
    expect(planForkPoint(state, newHead, exists)).toBe("derive");
  });

  it("compares a moved head with a recorded fork point", () => {
    expect(planForkPoint(previous(), newHead, true)).toBe("compare");
  });

  it.each([
    ["an unknown fork point", previous({ deleted: true, forkPointSha: null })],
    ["no own commits", previous({ deleted: true, forkPointSha: oldHead })],
    ["a recorded fork point", previous({ deleted: true })],
  ])("compares a deleted branch with %s, to tell a return from a reused name", (_label, state) => {
    expect(planForkPoint(state, newHead, true)).toBe("compare");
  });

  it.each([
    ["a missing old head", previous({ deleted: true }), false],
    ["an unreadable old head", previous({ deleted: true, headSha: null }), true],
  ])("derives a deleted branch with %s", (_label, state, exists) => {
    expect(planForkPoint(state, newHead, exists)).toBe("derive");
  });

  it("keeps a deleted branch back at the same head with no reads", () => {
    expect(planForkPoint(previous({ deleted: true, headSha: newHead }), newHead, true)).toBe(
      "keep",
    );
  });
});

describe("candidateSkipsOldHead", () => {
  const lineFacts = (changes: Partial<ForkPointFacts> = {}) => facts(changes);

  it.each([
    ["a tracked branch", previous()],
    ["a deleted branch, like any other", previous({ deleted: true })],
  ])("skips for %s when the old head is an ancestor off the new line", (_label, state) => {
    expect(candidateSkipsOldHead(state, newHead, lineFacts({ oldHeadIsAncestor: true }))).toBe(
      true,
    );
  });

  it.each([
    ["a new branch", undefined, lineFacts({ oldHeadIsAncestor: true })],
    ["an old head that is no ancestor", previous(), lineFacts()],
    [
      "an old head on the line",
      previous(),
      lineFacts({ oldHeadIsAncestor: true, oldHeadOnFirstParentLine: true }),
    ],
    [
      "an unknown fork point",
      previous({ forkPointSha: null }),
      lineFacts({ oldHeadIsAncestor: true }),
    ],
    [
      "an old head at the fork point",
      previous({ forkPointSha: oldHead }),
      lineFacts({ oldHeadIsAncestor: true }),
    ],
    [
      "a missing old head",
      previous(),
      lineFacts({ oldHeadIsAncestor: true, oldHeadExists: false }),
    ],
  ])("derives plainly for %s", (_label, state, given) => {
    expect(candidateSkipsOldHead(state, newHead, given)).toBe(false);
  });
});
