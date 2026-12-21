import { describe, expect, it } from "vitest";

import {
  type KeptWorktreeState,
  type RangeCommit,
  withCherryPickTrailer,
} from "../mirror/mirror-worktree.js";

import {
  continuedConflictOf,
  judgeResolution,
  type ResolutionReading,
} from "./continue-conflict.js";
import { picksAfter } from "./kept-conflict.js";

const conflictSha = "a".repeat(40);
const worktreeHead = "b".repeat(40);
const handCommit = "c".repeat(40);
const conflict = { conflictSha, worktreeHead };

const state = (overrides: Partial<KeptWorktreeState> = {}): KeptWorktreeState => ({
  head: worktreeHead,
  pickingSha: conflictSha,
  unmergedFiles: [],
  unstagedFiles: [],
  hasStagedChanges: true,
  ...overrides,
});

const reading = (overrides: Partial<ResolutionReading> = {}): ResolutionReading => ({
  sequencer: false,
  headDescendsFromBase: true,
  commitsSinceConflict: [],
  ...overrides,
});

const committedByHand = state({ head: handCommit, pickingSha: null, hasStagedChanges: false });
const oneCommit: RangeCommit = { sha: handCommit, parents: [worktreeHead], subject: "Resolved" };

describe("judgeResolution", () => {
  it("continues a pick in progress whose resolution is staged on the conflict HEAD", () => {
    expect(judgeResolution(conflict, state(), reading())).toEqual({
      resolved: true,
      resolution: "commit-pick",
    });
  });

  it("takes exactly one ordinary commit made by hand on the conflict HEAD", () => {
    expect(
      judgeResolution(conflict, committedByHand, reading({ commitsSinceConflict: [oneCommit] })),
    ).toEqual({ resolved: true, resolution: "committed" });
  });

  it.each([
    ["a sequencer", state(), reading({ sequencer: true }), /multi-commit cherry-pick/u],
    ["a file still unmerged", state({ unmergedFiles: ["x.txt"] }), reading(), /unmerged: x\.txt/u],
    ["changes not staged", state({ unstagedFiles: ["y.txt"] }), reading(), /not staged: y\.txt/u],
    [
      "another pick in progress",
      state({ pickingSha: "d".repeat(40) }),
      reading(),
      /another cherry-pick/u,
    ],
    [
      "a HEAD moved under the pick",
      state({ head: handCommit }),
      reading(),
      /HEAD moved since the conflict/u,
    ],
    [
      "staged changes with no pick",
      state({ pickingSha: null, head: handCommit }),
      reading(),
      /no cherry-pick is in progress/u,
    ],
    [
      "the pick aborted by hand",
      state({ pickingSha: null, hasStagedChanges: false }),
      reading(),
      /neither in progress nor committed/u,
    ],
    [
      "a HEAD off the copy",
      committedByHand,
      reading({ headDescendsFromBase: false, commitsSinceConflict: [oneCommit] }),
      /no longer builds on the copy/u,
    ],
    [
      "extra hand commits",
      committedByHand,
      reading({
        commitsSinceConflict: [
          { sha: "e".repeat(40), parents: [worktreeHead], subject: "First" },
          { ...oneCommit, parents: ["e".repeat(40)] },
        ],
      }),
      /only the one resolution commit .* 2 commits: e{12} First; c{12} Resolved/u,
    ],
    [
      "a hand merge",
      committedByHand,
      reading({
        commitsSinceConflict: [{ ...oneCommit, parents: [worktreeHead, "f".repeat(40)] }],
      }),
      /c{12} Resolved \(a merge\)/u,
    ],
  ])("refuses %s", (_name, read, extra, reason) => {
    const judged = judgeResolution(conflict, read, extra);
    expect(judged.resolved).toBe(false);
    expect(judged.resolved ? "" : judged.reason).toMatch(reason);
  });
});

describe("picksAfter", () => {
  it("lists the picks after the conflicted one, oldest first", () => {
    const picks = ["1", "2", "3"].map((digit) => ({ sha: digit.repeat(40), subject: digit }));
    expect(picksAfter(picks, "2".repeat(40))).toEqual([picks[2]]);
    expect(picksAfter(picks, "3".repeat(40))).toEqual([]);
  });
});

describe("continuedConflictOf", () => {
  it("names the conflict a continue plan finishes, and nothing for other kinds", () => {
    const executorData = {
      actionId: "action-1",
      repositoryId: "repo-1",
      worktreeFingerprint: "f".repeat(64),
      resolution: "commit-pick",
      head: worktreeHead,
      tree: handCommit,
    };
    expect(continuedConflictOf({ kind: "continue-conflict", executorData })).toEqual({
      actionId: "action-1",
      repositoryId: "repo-1",
    });
    expect(continuedConflictOf({ kind: "send-to-environment", executorData })).toBeUndefined();
  });
});

describe("withCherryPickTrailer", () => {
  const sha = "9".repeat(40);

  it("adds the trailer after a blank line under a plain message", () => {
    expect(withCherryPickTrailer("Fix a\n\nWhy it was broken.\n", sha)).toBe(
      `Fix a\n\nWhy it was broken.\n\n(cherry picked from commit ${sha})\n`,
    );
    // A subject alone is never a trailer block, even one shaped like a trailer.
    expect(withCherryPickTrailer("Fixes: the login", sha)).toBe(
      `Fixes: the login\n\n(cherry picked from commit ${sha})\n`,
    );
  });

  it("adds it straight under a closing trailer block, as cherry-pick -x does", () => {
    expect(withCherryPickTrailer("Fix a\n\nSigned-off-by: Dev <dev@example.com>\n", sha)).toBe(
      `Fix a\n\nSigned-off-by: Dev <dev@example.com>\n(cherry picked from commit ${sha})\n`,
    );
  });
});
