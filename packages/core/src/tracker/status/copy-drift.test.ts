import { describe, expect, it } from "vitest";

import type {
  BranchPresence,
  ChangeSetCommit,
  CommitPresence,
  FeatureMember,
  Repository,
} from "../model.js";

import { type BranchChangeSetReading, copyDrift, driftBetween } from "./copy-drift.js";

const member = (branchName: string, changes: Partial<FeatureMember> = {}): FeatureMember => ({
  featureId: "F-0001",
  repositoryId: "backend",
  branchName,
  role: "main",
  forEnvironment: null,
  sourceBranch: null,
  parentBranch: null,
  source: "auto",
  linkedAt: "2026-11-01T00:00:00Z",
  ...changes,
});

const copy = (
  branchName: string,
  forEnvironment: string | null = "dev",
  sourceBranch: string | null = "feature/x",
): FeatureMember => member(branchName, { role: "env-copy", forEnvironment, sourceBranch });

const commit = (sha: string, changes: Partial<ChangeSetCommit> = {}): ChangeSetCommit => ({
  sha,
  subject: `subject ${sha}`,
  patchId: `p-${sha}`,
  cherryPickedFrom: [],
  origin: "commit",
  authoredAt: "2026-11-01T00:00:00Z",
  ...changes,
});

// A cherry-pick: a new SHA with the same patch-id, and maybe a trailer.
const pick = (sha: string, of: string, trailer = false): ChangeSetCommit =>
  commit(sha, { patchId: `p-${of}`, cherryPickedFrom: trailer ? [of] : [] });

const read = (
  branchName: string,
  commits: ChangeSetCommit[],
  repositoryId = "backend",
): BranchChangeSetReading => ({
  repositoryId,
  branchName,
  state: "read",
  changeSet: {
    repositoryId,
    branch: branchName,
    headSha: commits.at(0)?.sha ?? "fork",
    forkPointSha: "fork",
    commits,
  },
});

const unreadable = (branchName: string, detail = "no-boundary"): BranchChangeSetReading => ({
  repositoryId: "backend",
  branchName,
  state: "unreadable",
  detail,
});

const shas = (commits: ReadonlyArray<{ sha: string }>): string[] => commits.map((each) => each.sha);

const SOURCE = "feature/x";
const COPY = "feature/x-dev";

const REPOSITORY: Repository = {
  id: "backend",
  workspaceId: "workspace-1",
  owner: "acme",
  name: "backend",
  label: "BE",
  accountProfileId: "work",
  environments: [
    { environment: "dev", branch: "dev" },
    { environment: "uat", branch: "uat" },
  ],
  enabled: true,
};

const present = (sha: string): CommitPresence => ({ sha, state: "present", matchedBy: "sha" });

const presence = (
  branch: string,
  commits: CommitPresence[],
  environment = "dev",
  repositoryId = "backend",
): BranchPresence => ({
  repositoryId,
  branch,
  environment,
  environmentBranch: environment,
  overall: commits.every((each) => each.state === "present") ? "all" : "some",
  commits,
});

describe("driftBetween", () => {
  it("finds no drift when the copy holds every source commit by SHA or patch-id", () => {
    const drift = driftBetween(
      [commit("a"), commit("b")],
      [commit("a"), pick("b2", "b")],
      SOURCE,
      COPY,
    );
    expect(drift.behind).toEqual([]);
    expect(drift.onlyOnCopy).toEqual([]);
    expect(drift.unknownCommits).toEqual([]);
  });

  it("lists a source commit missing from the copy as behind, with the commit object", () => {
    const drift = driftBetween([commit("a"), commit("b")], [pick("a2", "a")], SOURCE, COPY);
    expect(drift.behind).toEqual([{ sha: "b", subject: "subject b", branchName: SOURCE }]);
  });

  it("lists copy commits paired with no source commit as onlyOnCopy", () => {
    const drift = driftBetween([commit("a")], [pick("a2", "a"), commit("fix")], SOURCE, COPY);
    expect(drift.behind).toEqual([]);
    expect(drift.onlyOnCopy).toEqual([{ sha: "fix", subject: "subject fix", branchName: COPY }]);
  });

  it("pairs a conflicted pick through its -x trailer even with a different patch-id", () => {
    const conflicted = commit("b2", { patchId: "p-resolved", cherryPickedFrom: ["b"] });
    const drift = driftBetween(
      [commit("a"), commit("b")],
      [pick("a2", "a"), conflicted],
      SOURCE,
      COPY,
    );
    expect(drift.behind).toEqual([]);
    expect(drift.onlyOnCopy).toEqual([]);
  });

  it("ignores a trailer naming a SHA outside the source change set", () => {
    const stray = commit("c2", { patchId: "p-other", cherryPickedFrom: ["elsewhere"] });
    const drift = driftBetween([commit("a"), commit("b")], [pick("a2", "a"), stray], SOURCE, COPY);
    expect(shas(drift.behind)).toEqual(["b"]);
    expect(shas(drift.onlyOnCopy)).toEqual(["c2"]);
  });

  it("never pairs a trailer with a source merge resolution", () => {
    const resolution = commit("m", { origin: "merge-resolution", patchId: "p-m" });
    const naming = commit("x", { patchId: "p-x", cherryPickedFrom: ["m"] });
    const drift = driftBetween([commit("a"), resolution], [pick("a2", "a"), naming], SOURCE, COPY);
    expect(shas(drift.onlyOnCopy)).toEqual(["x"]);
    expect(drift.unknownCommits).toEqual([
      { sha: "m", subject: "subject m", branchName: SOURCE, reason: "unmatched-merge-resolution" },
    ]);
  });

  it("never pairs a copy merge resolution through its trailer", () => {
    const resolution = commit("m", { origin: "merge-resolution", cherryPickedFrom: ["b"] });
    const drift = driftBetween(
      [commit("a"), commit("b")],
      [pick("a2", "a"), resolution],
      SOURCE,
      COPY,
    );
    expect(shas(drift.behind)).toEqual(["b"]);
    expect(shas(drift.onlyOnCopy)).toEqual(["m"]);
  });

  it("does not list a source commit already in the copy environment as behind", () => {
    // The copy was merged to dev, then rebased onto dev with only the new pick.
    const source = [commit("x2"), commit("x1")];
    const rebasedCopy = [pick("c2", "x2", true)];
    expect(shas(driftBetween(source, rebasedCopy, SOURCE, COPY).behind)).toEqual(["x1"]);
    const drift = driftBetween(
      source,
      rebasedCopy,
      SOURCE,
      COPY,
      presence(SOURCE, [present("x1"), { sha: "x2", state: "missing" }]),
    );
    expect(drift.behind).toEqual([]);
    expect(drift.onlyOnCopy).toEqual([]);
  });

  it("ignores a presence answer about another branch", () => {
    const drift = driftBetween(
      [commit("x2"), commit("x1")],
      [pick("c2", "x2")],
      SOURCE,
      COPY,
      presence("feature/other", [present("x1")]),
    );
    expect(shas(drift.behind)).toEqual(["x1"]);
  });

  it("pairs merge resolutions only by SHA, never by patch-id", () => {
    const resolution = commit("m", { origin: "merge-resolution", patchId: "p-m" });
    const samePatch = commit("m2", { origin: "merge-resolution", patchId: "p-m" });
    const bySha = driftBetween([commit("a"), resolution], [commit("a"), resolution], SOURCE, COPY);
    expect(bySha.unknownCommits).toEqual([]);
    expect(bySha.onlyOnCopy).toEqual([]);
    const byPatch = driftBetween([resolution], [samePatch], SOURCE, COPY);
    expect(shas(byPatch.unknownCommits)).toEqual(["m"]);
    expect(shas(byPatch.onlyOnCopy)).toEqual(["m2"]);
  });

  it("lists an unmatched empty source commit as unknown, not behind, and skips empty copy commits", () => {
    const empty = commit("e", { patchId: null });
    const emptyOnCopy = commit("e2", { patchId: null });
    const drift = driftBetween([commit("a"), empty], [pick("a2", "a"), emptyOnCopy], SOURCE, COPY);
    expect(drift.behind).toEqual([]);
    expect(drift.onlyOnCopy).toEqual([]);
    expect(drift.unknownCommits).toEqual([
      { sha: "e", subject: "subject e", branchName: SOURCE, reason: "empty-commit" },
    ]);
  });

  it("pairs an empty source commit by SHA or by a -x trailer, never by a null patch-id", () => {
    const empty = commit("e", { patchId: null });
    expect(driftBetween([empty], [empty], SOURCE, COPY).unknownCommits).toEqual([]);
    const pickedEmpty = commit("e2", { patchId: null, cherryPickedFrom: ["e"] });
    expect(driftBetween([empty], [pickedEmpty], SOURCE, COPY).unknownCommits).toEqual([]);
    const otherEmpty = commit("e3", { patchId: null });
    expect(shas(driftBetween([empty], [otherEmpty], SOURCE, COPY).unknownCommits)).toEqual(["e"]);
  });

  it("keeps change-set order in every list", () => {
    const drift = driftBetween(
      [commit("c"), commit("a"), commit("b")],
      [commit("z"), commit("y")],
      SOURCE,
      COPY,
    );
    expect(shas(drift.behind)).toEqual(["c", "a", "b"]);
    expect(shas(drift.onlyOnCopy)).toEqual(["z", "y"]);
  });
});

describe("copyDrift", () => {
  const main = member(SOURCE);

  it("compares each env-copy with its source branch and labels the environment", () => {
    const result = copyDrift({
      repositories: [REPOSITORY],
      members: [main, copy(COPY, "dev")],
      changeSets: [read(SOURCE, [commit("b"), commit("a")]), read(COPY, [pick("a2", "a")])],
    });
    expect(result).toEqual([
      {
        repositoryId: "backend",
        environment: "dev",
        copyBranch: COPY,
        sourceBranch: SOURCE,
        behind: [{ sha: "b", subject: "subject b", branchName: SOURCE }],
        onlyOnCopy: [],
        unknownCommits: [],
      },
    ]);
  });

  it("falls back to the feature main in that repo when the copy has no source branch", () => {
    const result = copyDrift({
      repositories: [REPOSITORY],
      members: [member("feature/main"), copy(COPY, "dev", null)],
      changeSets: [read("feature/main", [commit("a")]), read(COPY, [])],
    });
    expect(result[0]?.sourceBranch).toBe("feature/main");
    expect(shas(result[0]?.behind ?? [])).toEqual(["a"]);
  });

  it("makes no claim when the source can not be told", () => {
    const none = copyDrift({
      repositories: [REPOSITORY],
      members: [copy(COPY, "dev", null)],
      changeSets: [read(COPY, [])],
    });
    expect(none[0]).toMatchObject({
      sourceBranch: null,
      behind: [],
      unknown: { reason: "no-source", branchName: COPY },
    });
    const several = copyDrift({
      repositories: [REPOSITORY],
      members: [member("feature/a"), member("feature/b"), copy(COPY, "dev", null)],
      changeSets: [
        read("feature/a", [commit("a")]),
        read("feature/b", [commit("b")]),
        read(COPY, []),
      ],
    });
    expect(several[0]).toMatchObject({
      sourceBranch: null,
      behind: [],
      unknown: { reason: "several-sources", branchName: COPY },
    });
  });

  it("makes no claim when either side is unreadable, and says which and why", () => {
    const sourceUnreadable = copyDrift({
      repositories: [REPOSITORY],
      members: [main, copy(COPY)],
      changeSets: [unreadable(SOURCE, "head-missing"), read(COPY, [commit("fix")])],
    });
    expect(sourceUnreadable[0]).toMatchObject({
      behind: [],
      onlyOnCopy: [],
      unknown: { reason: "unreadable", branchName: SOURCE, detail: "head-missing" },
    });
    const copyUnreadable = copyDrift({
      repositories: [REPOSITORY],
      members: [main, copy(COPY)],
      changeSets: [read(SOURCE, [commit("a")])],
    });
    expect(copyUnreadable[0]).toMatchObject({
      behind: [],
      unknown: { reason: "unreadable", branchName: COPY, detail: "not read" },
    });
  });

  it("treats a change set labelled for another branch or repo as unreadable", () => {
    const relabel = (repositoryId: string, branch: string): BranchChangeSetReading => ({
      repositoryId: "backend",
      branchName: SOURCE,
      state: "read",
      changeSet: {
        repositoryId,
        branch,
        headSha: "a",
        forkPointSha: "fork",
        commits: [commit("a")],
      },
    });
    const result = copyDrift({
      repositories: [REPOSITORY],
      members: [main, copy(COPY)],
      changeSets: [relabel("backend", "feature/other"), read(COPY, [])],
    });
    expect(result[0]?.unknown).toEqual({
      reason: "unreadable",
      branchName: SOURCE,
      detail: "change set is for another branch",
    });
    const otherRepository = copyDrift({
      repositories: [REPOSITORY],
      members: [main, copy(COPY)],
      changeSets: [relabel("portal", SOURCE), read(COPY, [])],
    });
    expect(otherRepository[0]?.unknown?.detail).toBe("change set is for another repo");
  });

  it("skips copies with no environment and members of other repos stay apart", () => {
    const result = copyDrift({
      repositories: [REPOSITORY],
      members: [
        main,
        copy("feature/x-unknown", null),
        member(SOURCE, { repositoryId: "portal" }),
        { ...copy(COPY, "uat"), repositoryId: "portal" },
      ],
      changeSets: [read(SOURCE, [commit("p")], "portal"), read(COPY, [], "portal")],
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ repositoryId: "portal", environment: "uat" });
    expect(shas(result[0]?.behind ?? [])).toEqual(["p"]);
  });

  it("shows drift after a new source commit and clears it once the copy picks it, -x conflict included", () => {
    const before = copyDrift({
      repositories: [REPOSITORY],
      members: [main, copy(COPY)],
      changeSets: [read(SOURCE, [commit("a")]), read(COPY, [pick("a2", "a")])],
    });
    expect(before[0]?.behind).toEqual([]);

    const afterNewCommit = copyDrift({
      repositories: [REPOSITORY],
      members: [main, copy(COPY)],
      changeSets: [read(SOURCE, [commit("b"), commit("a")]), read(COPY, [pick("a2", "a")])],
    });
    expect(shas(afterNewCommit[0]?.behind ?? [])).toEqual(["b"]);

    const conflictedPick = commit("b2", { patchId: "p-resolved", cherryPickedFrom: ["b"] });
    const afterPick = copyDrift({
      repositories: [REPOSITORY],
      members: [main, copy(COPY)],
      changeSets: [
        read(SOURCE, [commit("b"), commit("a")]),
        read(COPY, [conflictedPick, pick("a2", "a")]),
      ],
    });
    expect(afterPick[0]?.behind).toEqual([]);
    expect(afterPick[0]?.onlyOnCopy).toEqual([]);
  });

  it("uses the source's presence in the copy's own environment only", () => {
    const changeSets = [read(SOURCE, [commit("x2"), commit("x1")]), read(COPY, [pick("c2", "x2")])];
    const inDev = copyDrift({
      repositories: [REPOSITORY],
      members: [main, copy(COPY, "dev")],
      changeSets,
      sourcePresence: [presence(SOURCE, [present("x1")], "dev")],
    });
    expect(inDev[0]?.behind).toEqual([]);
    const elsewhere = copyDrift({
      repositories: [REPOSITORY],
      members: [main, copy(COPY, "dev")],
      changeSets,
      sourcePresence: [
        presence(SOURCE, [present("x1")], "uat"),
        presence(SOURCE, [present("x1")], "dev", "portal"),
      ],
    });
    expect(shas(elsewhere[0]?.behind ?? [])).toEqual(["x1"]);
  });

  it("ignores a presence answer read for another branch than the current mapping (D6)", () => {
    const changeSets = [read(SOURCE, [commit("x2"), commit("x1")]), read(COPY, [pick("c1", "x1")])];
    const stale = copyDrift({
      repositories: [REPOSITORY],
      members: [main, copy(COPY, "dev")],
      changeSets,
      sourcePresence: [
        { ...presence(SOURCE, [present("x2")], "DEV"), environmentBranch: "old-dev" },
      ],
    });
    expect(shas(stale[0]?.behind ?? [])).toEqual(["x2"]);
    const unmapped = copyDrift({
      repositories: [{ ...REPOSITORY, environments: [] }],
      members: [main, copy(COPY, "dev")],
      changeSets,
      sourcePresence: [presence(SOURCE, [present("x2")], "dev")],
    });
    expect(shas(unmapped[0]?.behind ?? [])).toEqual(["x2"]);
  });

  it("is deterministic whatever the input order", () => {
    const members = [main, copy("feature/x-uat", "uat"), copy(COPY, "dev")];
    const changeSets = [
      read(SOURCE, [commit("a")]),
      read(COPY, []),
      read("feature/x-uat", [pick("a2", "a")]),
    ];
    const forward = copyDrift({ repositories: [REPOSITORY], members, changeSets });
    const backward = copyDrift({
      repositories: [REPOSITORY],
      members: [...members].reverse(),
      changeSets: [...changeSets].reverse(),
    });
    expect(backward).toEqual(forward);
    expect(forward.map((each) => each.copyBranch)).toEqual([COPY, "feature/x-uat"]);
  });
});
