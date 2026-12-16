import { describe, expect, it } from "vitest";

import type { ChangeSetCommit, CommitPresence } from "@jarvis/core/tracker";

import {
  decidePresence,
  findRevertedCommits,
  overallPresence,
  type PresenceEvidence,
} from "./presence.js";

// Plain names stand in for SHAs and patch-ids: the rules only compare them.
const AUTHORED = "2026-10-10T12:00:00.000Z";
const LATER = "2026-10-11T12:00:00.000Z";
const DAY_BEFORE = "2026-10-09T12:00:00.000Z";
const TOO_OLD = "2026-10-09T11:59:59.000Z";

const own = (sha: string, patchId: string | null = `p-${sha}`): ChangeSetCommit => ({
  sha,
  subject: sha,
  patchId,
  cherryPickedFrom: [],
  origin: "commit",
  authoredAt: AUTHORED,
});

const resolution = (sha: string): ChangeSetCommit => ({
  sha,
  subject: sha,
  patchId: `r-${sha}`,
  cherryPickedFrom: [],
  origin: "merge-resolution",
  authoredAt: AUTHORED,
});

const evidence = (changes: Partial<PresenceEvidence> = {}): PresenceEvidence => ({
  environmentCommits: new Set(),
  environmentPatchIds: new Map(),
  squashes: [],
  combinedDiffCommit: undefined,
  committedAt: new Map(["A", "X", "X1", "X2", "S", "T"].map((sha) => [sha, LATER])),
  revertedCommits: new Set(),
  ...changes,
});

describe("decidePresence", () => {
  it("matches by SHA first, reporting the commit itself", () => {
    const answer = decidePresence(
      [own("A")],
      evidence({
        environmentCommits: new Set(["A"]),
        environmentPatchIds: new Map([["p-A", ["X"]]]),
      }),
    );
    expect(answer).toEqual([{ sha: "A", state: "present", matchedBy: "sha", environmentSha: "A" }]);
  });

  it("matches by patch-id against the newest environment commit with it", () => {
    const answer = decidePresence(
      [own("A")],
      evidence({ environmentPatchIds: new Map([["p-A", ["X2", "X1"]]]) }),
    );
    expect(answer).toEqual([
      { sha: "A", state: "present", matchedBy: "patch-id", environmentSha: "X2" },
    ]);
  });

  it("reports an unmatched own commit as missing", () => {
    expect(decidePresence([own("A")], evidence())).toEqual([{ sha: "A", state: "missing" }]);
  });

  it("never takes a cherry-pick trailer as evidence", () => {
    const picked: ChangeSetCommit = { ...own("A"), cherryPickedFrom: ["X"] };
    expect(decidePresence([picked], evidence({ environmentCommits: new Set(["X"]) }))).toEqual([
      { sha: "A", state: "missing" },
    ]);
  });

  it("covers own commits through a verified squash PR, with its number and commit", () => {
    const answer = decidePresence(
      [own("B"), own("A")],
      evidence({ squashes: [{ number: 7, mergeCommitSha: "S", covered: new Set(["A", "B"]) }] }),
    );
    expect(answer).toEqual([
      {
        sha: "B",
        state: "present",
        matchedBy: "pull-request",
        environmentSha: "S",
        pullRequestNumber: 7,
      },
      {
        sha: "A",
        state: "present",
        matchedBy: "pull-request",
        environmentSha: "S",
        pullRequestNumber: 7,
      },
    ]);
  });

  it("leaves commits a squash PR did not hold as missing", () => {
    const answer = decidePresence(
      [own("C"), own("A")],
      evidence({ squashes: [{ number: 7, mergeCommitSha: "S", covered: new Set(["A"]) }] }),
    );
    expect(answer.map(({ state }) => state)).toEqual(["missing", "present"]);
  });

  it("prefers an individual match over the squash PR", () => {
    const answer = decidePresence(
      [own("B"), own("A")],
      evidence({
        environmentCommits: new Set(["A"]),
        squashes: [{ number: 7, mergeCommitSha: "S", covered: new Set(["A", "B"]) }],
      }),
    );
    expect(answer.map((commit) => commit.state === "present" && commit.matchedBy)).toEqual([
      "pull-request",
      "sha",
    ]);
  });

  it("covers every own commit through a combined-diff match", () => {
    const answer = decidePresence([own("B"), own("A")], evidence({ combinedDiffCommit: "S" }));
    expect(answer).toEqual([
      { sha: "B", state: "present", matchedBy: "combined-diff", environmentSha: "S" },
      { sha: "A", state: "present", matchedBy: "combined-diff", environmentSha: "S" },
    ]);
  });

  it("ignores a combined-diff match for a one-commit change set", () => {
    expect(decidePresence([own("A")], evidence({ combinedDiffCommit: "S" }))).toEqual([
      { sha: "A", state: "missing" },
    ]);
  });

  it("ignores a combined-diff match once a PR matched", () => {
    const answer = decidePresence(
      [own("C"), own("A")],
      evidence({
        squashes: [{ number: 7, mergeCommitSha: "S", covered: new Set(["A"]) }],
        combinedDiffCommit: "T",
      }),
    );
    expect(answer[0]).toEqual({ sha: "C", state: "missing" });
  });

  describe("a copy is never older than its original", () => {
    const datedAt = (date: string | undefined, sha = "X") => new Map([[sha, date]]);

    it("matches a copy committed up to a day before the own commit was authored", () => {
      const answer = decidePresence(
        [own("A")],
        evidence({
          environmentPatchIds: new Map([["p-A", ["X"]]]),
          committedAt: datedAt(DAY_BEFORE),
        }),
      );
      expect(answer).toEqual([
        { sha: "A", state: "present", matchedBy: "patch-id", environmentSha: "X" },
      ]);
    });

    it("skips an older copy for a newer one, and is missing with none", () => {
      const copies = new Map([["p-A", ["X2", "X1"]]]);
      const older = new Map([
        ["X2", TOO_OLD],
        ["X1", LATER],
      ]);
      expect(
        decidePresence([own("A")], evidence({ environmentPatchIds: copies, committedAt: older })),
      ).toEqual([{ sha: "A", state: "present", matchedBy: "patch-id", environmentSha: "X1" }]);
      expect(
        decidePresence(
          [own("A")],
          evidence({ environmentPatchIds: copies, committedAt: new Map([["X2", TOO_OLD]]) }),
        ),
      ).toEqual([{ sha: "A", state: "missing" }]);
    });

    it("does not match on an unreadable date, either side", () => {
      const copies = new Map([["p-A", ["X"]]]);
      expect(
        decidePresence(
          [own("A")],
          evidence({ environmentPatchIds: copies, committedAt: datedAt(undefined) }),
        ),
      ).toEqual([{ sha: "A", state: "missing" }]);
      expect(
        decidePresence(
          [{ ...own("A"), authoredAt: null }],
          evidence({ environmentPatchIds: copies }),
        ),
      ).toEqual([{ sha: "A", state: "missing" }]);
    });

    it("applies to the squash commit and the combined-diff commit", () => {
      const squash = { number: 7, mergeCommitSha: "S", covered: new Set(["A", "B"]) };
      expect(
        decidePresence(
          [own("B"), own("A")],
          evidence({ squashes: [squash], committedAt: datedAt(TOO_OLD, "S") }),
        ).map(({ state }) => state),
      ).toEqual(["missing", "missing"]);
      expect(
        decidePresence(
          [own("B"), own("A")],
          evidence({ combinedDiffCommit: "T", committedAt: datedAt(TOO_OLD, "T") }),
        ).map(({ state }) => state),
      ).toEqual(["missing", "missing"]);
    });
  });

  describe("a reverted match does not count", () => {
    it("falls past a reverted SHA match to a re-applied copy, and past a reverted copy", () => {
      const answer = decidePresence(
        [own("A"), own("B")],
        evidence({
          environmentCommits: new Set(["A"]),
          environmentPatchIds: new Map([
            ["p-A", ["X", "A"]],
            ["p-B", ["X2", "X1"]],
          ]),
          revertedCommits: new Set(["A", "X2"]),
        }),
      );
      expect(answer).toEqual([
        { sha: "A", state: "present", matchedBy: "patch-id", environmentSha: "X" },
        { sha: "B", state: "present", matchedBy: "patch-id", environmentSha: "X1" },
      ]);
    });

    it("applies to the squash commit and the combined-diff commit", () => {
      const squash = { number: 7, mergeCommitSha: "S", covered: new Set(["A", "B"]) };
      const reverted = new Set(["S", "T"]);
      expect(
        decidePresence(
          [own("B"), own("A")],
          evidence({ squashes: [squash], revertedCommits: reverted }),
        ).map(({ state }) => state),
      ).toEqual(["missing", "missing"]);
      expect(
        decidePresence(
          [own("B"), own("A")],
          evidence({ combinedDiffCommit: "T", revertedCommits: reverted }),
        ).map(({ state }) => state),
      ).toEqual(["missing", "missing"]);
    });
  });

  it("takes a merge resolution as present only by SHA, else unknown", () => {
    const covering = evidence({
      environmentPatchIds: new Map([["r-M", ["X"]]]),
      squashes: [{ number: 7, mergeCommitSha: "S", covered: new Set(["M", "A"]) }],
      combinedDiffCommit: "T",
    });
    expect(decidePresence([resolution("M"), own("A")], covering)[0]).toEqual({
      sha: "M",
      state: "unknown",
      reason: "unmatched-merge-resolution",
    });
    expect(
      decidePresence([resolution("M")], evidence({ environmentCommits: new Set(["M"]) })),
    ).toEqual([{ sha: "M", state: "present", matchedBy: "sha", environmentSha: "M" }]);
  });

  it("takes an empty commit as present only by SHA, else unknown", () => {
    const covering = evidence({
      squashes: [{ number: 7, mergeCommitSha: "S", covered: new Set(["E", "A"]) }],
    });
    expect(decidePresence([own("E", null), own("A")], covering)[0]).toEqual({
      sha: "E",
      state: "unknown",
      reason: "empty-commit",
    });
    expect(
      decidePresence([own("E", null)], evidence({ environmentCommits: new Set(["E"]) })),
    ).toEqual([{ sha: "E", state: "present", matchedBy: "sha", environmentSha: "E" }]);
  });
});

describe("findRevertedCommits", () => {
  // Newest first: R2 re-applies, R reverts, C is the copy, B sits on a side line.
  const graph = [
    { sha: "R2", parents: ["R"] },
    { sha: "R", parents: ["M"] },
    { sha: "M", parents: ["C", "B"] },
    { sha: "C", parents: ["D"] },
    { sha: "B", parents: ["D"] },
    { sha: "D", parents: [] },
  ];
  const forward = new Map<string, string | null>([
    ["R2", "p-c"],
    ["R", "p-reverse-c"],
    ["M", null],
    ["C", "p-c"],
    ["B", "p-b"],
    ["D", "p-d"],
  ]);

  it("marks a commit a newer commit reverts, never a newer one an older commit reverts", () => {
    const reverse = new Map([
      ["C", "p-reverse-c"],
      ["R2", "p-reverse-c"],
    ]);
    expect(findRevertedCommits(graph, forward, reverse)).toEqual(new Set(["C"]));
  });

  it("needs the revert to reach the commit, not just to exist", () => {
    const sideRevert = new Map([["B", "p-reverse-b"]]);
    const withSide = new Map([...forward, ["C", "p-reverse-b"]]);
    expect(findRevertedCommits(graph, withSide, sideRevert)).toEqual(new Set());
  });

  it("marks nothing without reverse patch-ids", () => {
    expect(findRevertedCommits(graph, forward, new Map())).toEqual(new Set());
  });

  it("ignores a revert that is one of the own commits", () => {
    const reverse = new Map([["C", "p-reverse-c"]]);
    expect(findRevertedCommits(graph, forward, reverse, new Set(["R", "C"]))).toEqual(new Set());
  });
});

describe("overallPresence", () => {
  const present: CommitPresence = { sha: "A", state: "present", matchedBy: "sha" };
  const missing: CommitPresence = { sha: "B", state: "missing" };
  const unknown: CommitPresence = { sha: "C", state: "unknown", reason: "empty-commit" };

  it.each([
    [[], "no-commits"],
    [[present], "all"],
    [[present, present], "all"],
    [[missing], "none"],
    [[present, missing], "some"],
    [[present, unknown], "some"],
    [[present, missing, unknown], "some"],
    [[unknown], "none"],
    [[missing, unknown], "none"],
  ] as const)("%j reads %s", (commits, overall) => {
    expect(overallPresence(commits)).toBe(overall);
  });
});
