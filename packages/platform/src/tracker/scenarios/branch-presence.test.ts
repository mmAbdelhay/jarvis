import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { BranchPresence, CommitPresence, PullRequest } from "@jarvis/core/tracker";

import { runGit } from "../git/run.js";
import { getCommitPatchIds, patchIdScheme } from "../settings/commit-patch-ids.js";
import { upsertPullRequest } from "../settings/pull-requests.js";
import {
  countGitCalls,
  createIdentityHarness,
  type IdentityHarness,
} from "../__fixtures__/identity-harness.js";

// Spec 005 scenarios 5-8 and the step 4 cases: presence of a change set in an environment branch,
// with real git against a fixture repo and PR rows written straight to the store.

const CASE_TIMEOUT = 60_000;

const inCase = (run: (h: IdentityHarness) => Promise<void>) => async () => {
  const harness = await createIdentityHarness();
  try {
    await run(harness);
  } finally {
    await harness.dispose();
  }
};

const describeCommit = (commit: CommitPresence) => {
  if (commit.state === "present") {
    return commit.matchedBy;
  }
  return commit.state === "unknown" ? commit.reason : "missing";
};

/** `subject:how`, in change-set order; merge resolutions as `res:<subject>`. */
const presenceOf = async (
  h: IdentityHarness,
  branch: string,
  environmentBranch: string,
): Promise<{ overall: string; commits: string[]; presence: BranchPresence }> => {
  const presence = await h.presence(branch, environmentBranch);
  const { commits } = await h.changeSet(branch);
  const names = new Map(
    commits.map(({ sha, subject, origin }) => [
      sha,
      origin === "merge-resolution" ? `res:${subject}` : subject,
    ]),
  );
  return {
    overall: presence.overall,
    commits: presence.commits.map((commit) => `${names.get(commit.sha)}:${describeCommit(commit)}`),
    presence,
  };
};

const mergedPullRequest = (
  h: IdentityHarness,
  changes: Pick<PullRequest, "number" | "headRef" | "headSha" | "baseRef" | "mergeCommitSha">,
) =>
  upsertPullRequest(h.database, {
    repositoryId: h.repositoryId,
    title: "Change",
    body: null,
    authorLogin: null,
    headRepositoryFullName: "acme/backend",
    state: "merged",
    draft: false,
    mergeableState: "unknown",
    checksState: "none",
    reviewState: "approved",
    mergeMethodGuess: "squash-or-rebase",
    url: `https://github.com/acme/backend/pull/${changes.number}`,
    labels: [],
    links: [],
    createdAt: "2026-10-28T10:00:00Z",
    updatedAt: "2026-10-28T11:00:00Z",
    mergedAt: "2026-10-28T11:00:00Z",
    closedAt: "2026-10-28T11:00:00Z",
    ...changes,
  });

const squashInto = async (h: IdentityHarness, target: string, branch: string, message: string) => {
  await h.sw(target);
  await h.repo.git(["merge", "--quiet", "--squash", branch]);
  await h.repo.git(["commit", "--quiet", "-m", message]);
  return h.rev("HEAD");
};

describe("branch presence scenarios", { timeout: CASE_TIMEOUT }, () => {
  describe("spec scenarios", () => {
    // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
    it.skipIf(process.platform === "win32")(
      "5. merged with a merge commit: all present by SHA, a PR row changes nothing",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        const f2 = await h.c("F2");
        await h.sync();
        await h.sw("dev");
        const merge = await h.mg("Merge F", "F");
        mergedPullRequest(h, {
          number: 5,
          headRef: "F",
          headSha: f2,
          baseRef: "dev",
          mergeCommitSha: merge,
        });
        await h.sync();

        const { overall, commits, presence } = await presenceOf(h, "F", "dev");
        expect(overall).toBe("all");
        expect(commits).toEqual(["F2:sha", "F1:sha"]);
        expect(presence.commits).toEqual([
          { sha: f2, state: "present", matchedBy: "sha", environmentSha: f2 },
          { sha: f1, state: "present", matchedBy: "sha", environmentSha: f1 },
        ]);
        expect(presence).toMatchObject({ environment: "dev", environmentBranch: "dev" });
        expect((await presenceOf(h, "F", "uat")).overall).toBe("none");
        // The main path adds the branch list and the environment graph to the change set; F2 is an
        // own commit, so its reverting F1 would cancel inside the branch and needs no check.
        const changeSet = await countGitCalls(() => h.changeSet("F"));
        const withPresence = await countGitCalls(() => h.presence("F", "dev"));
        expect(withPresence.calls.length - changeSet.calls.length).toBe(2);
        // With one commit, too.
        await h.nb("G", "dev");
        await h.c("G1");
        await h.sw("dev");
        await h.mg("Merge G", "G");
        await h.sync();
        await h.changeSet("G");
        const oneCommit = await countGitCalls(() => h.changeSet("G"));
        const oneWithPresence = await countGitCalls(() => h.presence("G", "dev"));
        expect(oneWithPresence.result.overall).toBe("all");
        expect(oneWithPresence.calls.length - oneCommit.calls.length).toBe(2);
      }),
    );

    it(
      "6. cherry-picked: present by patch-id, pointing at the copies",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        const f2 = await h.c("F2");
        await h.sync();
        await h.sw("dev");
        const copy1 = await h.repo.cherryPick(f1);
        const copy2 = await h.repo.cherryPick(f2);
        await h.sync();

        const { overall, presence } = await presenceOf(h, "F", "dev");
        expect(overall).toBe("all");
        expect(presence.commits).toEqual([
          { sha: f2, state: "present", matchedBy: "patch-id", environmentSha: copy2 },
          { sha: f1, state: "present", matchedBy: "patch-id", environmentSha: copy1 },
        ]);
      }),
    );

    it(
      "6. a cherry-pick trailer naming an environment commit is reported, never used",
      inCase(async (h) => {
        await h.nb("H");
        const h1 = await h.c("H1");
        await h.sw("dev");
        await h.nb("G");
        await h.repo.cherryPick(h1);
        // Same trailer, different change.
        await h.repo.commit("H1", { "H1.txt": "changed\n" });
        await h.repo.git(["reset", "--quiet", "--soft", "HEAD~2"]);
        await h.repo.git(["commit", "--quiet", "-m", `H1\n\n(cherry picked from commit ${h1})`]);
        await h.sync();
        await h.sw("dev");
        await h.mg("Merge H", "H");
        await h.sync();

        const { commits: changeSet } = await h.changeSet("G");
        expect(changeSet.map(({ cherryPickedFrom }) => cherryPickedFrom)).toEqual([[h1]]);
        const { overall, commits } = await presenceOf(h, "G", "dev");
        expect(overall).toBe("none");
        expect(commits).toEqual(["H1:missing"]);
      }),
    );

    it(
      "7. squashed through a merged PR: present through the PR, later commits missing",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        const head = await h.c("F3");
        await h.sync();
        await h.sw("dev");
        await h.c("D2");
        const squash = await squashInto(h, "dev", "F", "Squash F (#7)");
        mergedPullRequest(h, {
          number: 7,
          headRef: "F",
          headSha: head,
          baseRef: "dev",
          mergeCommitSha: squash,
        });
        await h.sync();

        const { overall, commits, presence } = await presenceOf(h, "F", "dev");
        expect(overall).toBe("all");
        expect(commits).toEqual(["F3:pull-request", "F2:pull-request", "F1:pull-request"]);
        expect(presence.commits[0]).toMatchObject({
          environmentSha: squash,
          pullRequestNumber: 7,
        });

        // Work after the squash isn't in it.
        await h.sw("F");
        await h.c("F4");
        await h.sync();
        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "some",
          commits: ["F4:missing", "F3:pull-request", "F2:pull-request", "F1:pull-request"],
        });
      }),
    );

    it(
      "7. squashed with no PR: present by the combined diff",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        await h.sync();
        await h.sw("dev");
        await h.c("D2");
        const squash = await squashInto(h, "dev", "F", "Squash F");
        await h.sync();

        const { overall, commits, presence } = await presenceOf(h, "F", "dev");
        expect(overall).toBe("all");
        expect(commits).toEqual(["F2:combined-diff", "F1:combined-diff"]);
        expect(presence.commits[0]).toEqual(expect.objectContaining({ environmentSha: squash }));
        expect(presence.commits[0]).not.toHaveProperty("pullRequestNumber");
      }),
    );

    it(
      "7. a merged PR whose squash diff does not match is not enough",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        const head = await h.c("F2");
        await h.sync();
        await h.sw("dev");
        const squash = await h.repo.commit("Squash F (#8)", {
          "F1.txt": "F1",
          "F2.txt": "something else",
        });
        mergedPullRequest(h, {
          number: 8,
          headRef: "F",
          headSha: head,
          baseRef: "dev",
          mergeCommitSha: squash,
        });
        await h.sync();

        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "none",
          commits: ["F2:missing", "F1:missing"],
        });
      }),
    );

    it(
      "7. a squash PR into another base, or from another branch, is not this branch through a PR",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        const head = await h.c("F2");
        await h.sync();
        const squash = await squashInto(h, "dev", "F", "Squash F (#9)");
        const pr = { headSha: head, mergeCommitSha: squash };
        mergedPullRequest(h, { number: 9, headRef: "F", baseRef: "uat", ...pr });
        mergedPullRequest(h, { number: 10, headRef: "other", baseRef: "dev", ...pr });
        await h.sync();

        // Only the combined diff finds it.
        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "all",
          commits: ["F2:combined-diff", "F1:combined-diff"],
        });
      }),
    );

    it(
      "8. partial: lists exactly the missing commit",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        const f2 = await h.c("F2");
        const f3 = await h.c("F3");
        await h.sync();
        await h.cpick("dev", f1);
        await h.cpick("dev", f3);
        await h.sync();

        const { overall, commits, presence } = await presenceOf(h, "F", "dev");
        expect(overall).toBe("some");
        expect(commits).toEqual(["F3:patch-id", "F2:missing", "F1:patch-id"]);
        expect(presence.commits.filter(({ state }) => state === "missing")).toEqual([
          { sha: f2, state: "missing" },
        ]);
      }),
    );
  });

  describe("step 4 cases", () => {
    it(
      "acceptance 15: dev merged in twice, then the feature merged to uat, reads no false partial",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sw("dev");
        await h.c("D2");
        await h.sw("F");
        await h.mg("M1", "dev");
        await h.c("F2");
        await h.sw("dev");
        await h.c("D3");
        await h.sw("F");
        await h.mg("M2", "dev");
        await h.c("F3");
        await h.sync();
        await h.sw("uat");
        await h.mg("Merge F to uat", "F");
        await h.sync();

        expect(await presenceOf(h, "F", "uat")).toMatchObject({
          overall: "all",
          commits: ["F3:sha", "F2:sha", "F1:sha"],
        });
        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "none",
          commits: ["F3:missing", "F2:missing", "F1:missing"],
        });
        expect((await presenceOf(h, "F", "master")).overall).toBe("none");
      }),
    );

    it(
      "an unknown merge resolution makes it some with a present commit, none without, never all",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.ce("F1");
        await h.sw("dev");
        await h.ce("D2");
        await h.sw("F");
        await h.mgc("M1", "dev");
        await h.sync();
        await h.cpick("uat", f1);
        await h.sync();

        expect(await presenceOf(h, "F", "uat")).toMatchObject({
          overall: "some",
          commits: ["res:M1:unmatched-merge-resolution", "F1:patch-id"],
        });
        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "none",
          commits: ["res:M1:unmatched-merge-resolution", "F1:missing"],
        });
        // Merged with its resolution: the merge commit itself is reachable.
        await h.sw("master");
        await h.mg("Merge F to master", "F");
        await h.sync();
        expect(await presenceOf(h, "F", "master")).toMatchObject({
          overall: "all",
          commits: ["res:M1:sha", "F1:sha"],
        });
      }),
    );

    it(
      "an empty commit is present only by SHA, else unknown",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        await h.repo.commit("Empty", {});
        await h.sync();
        await h.cpick("dev", f1);
        await h.sync();

        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "some",
          commits: ["Empty:empty-commit", "F1:patch-id"],
        });
        await h.sw("uat");
        await h.mg("Merge F to uat", "F");
        await h.sync();
        expect((await presenceOf(h, "F", "uat")).commits).toEqual(["Empty:sha", "F1:sha"]);
      }),
    );

    it(
      "an empty change set reads no-commits",
      inCase(async (h) => {
        await h.nb("F");
        await h.sync();

        const presence = await h.presence("F", "dev");
        expect(presence).toMatchObject({ overall: "no-commits", commits: [] });
      }),
    );

    it(
      "a re-apply that only fixed whitespace reads as missing (known limit, --verbatim)",
      inCase(async (h) => {
        await h.nb("F");
        await h.repo.commit("W", { "w.txt": "    z()\n" });
        await h.sync();
        await h.sw("dev");
        await h.repo.commit("W", { "w.txt": "z()\n" });
        await h.sync();

        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "none",
          commits: ["W:missing"],
        });
      }),
    );

    it(
      "a cherry-pick the environment then reverted reads missing",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        await h.sync();
        const copy = await h.cpick("dev", f1);
        await h.repo.git(["revert", "--no-edit", copy]);
        await h.sync();

        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "none",
          commits: ["F1:missing"],
        });
      }),
    );

    it(
      "a cached patch-id from a commit the environment no longer reaches does not count",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        await h.sync();
        await h.sw("dev");
        const before = await h.rev("dev");
        const copy = await h.repo.cherryPick(f1);
        await h.sync();
        expect((await presenceOf(h, "F", "dev")).commits).toEqual(["F1:patch-id"]);

        // dev rewound; the copy stays in the mirror on another branch, and in the cache.
        await h.repo.git(["branch", "elsewhere", copy]);
        await h.repo.git(["reset", "--quiet", "--hard", before]);
        await h.sync();
        const scheme = patchIdScheme(h.gitVersion);
        expect(getCommitPatchIds(h.database, h.repositoryId, scheme, [copy]).get(copy)).toEqual(
          expect.objectContaining({ kind: "patch" }),
        );
        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "none",
          commits: ["F1:missing"],
        });
        expect((await presenceOf(h, "F", "elsewhere")).commits).toEqual(["F1:patch-id"]);
      }),
    );

    it(
      "an environment branch the mirror does not have is a typed error",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();

        await expect(h.presence("F", "staging")).rejects.toMatchObject({
          name: "EnvironmentBranchUnreadableError",
          branch: "staging",
          reason: "not-in-mirror",
          message:
            'Environment branch "staging" is not in the mirror; check the repo\'s environment mapping.',
        });
      }),
    );

    it(
      "an environment branch whose tip is not a commit is a typed error of its own",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sync();
        const blob = await runGit([`--git-dir=${h.mirrorPath}`, "hash-object", "-w", "--stdin"], {
          input: "not a commit\n",
        });
        // Straight to the file: git refuses to point a branch at anything but a commit.
        await mkdir(join(h.mirrorPath, "refs", "heads"), { recursive: true });
        await writeFile(join(h.mirrorPath, "refs", "heads", "uat"), `${blob}\n`);

        await expect(h.presence("F", "uat")).rejects.toMatchObject({
          name: "EnvironmentBranchUnreadableError",
          branch: "uat",
          reason: "not-a-commit",
        });
      }),
    );
  });

  describe("presence bounds", () => {
    // Authored three days after the fixture's other commits, past the day of clock skew allowed.
    const commitAuthoredLater = async (h: IdentityHarness, message: string, file: string) => {
      await writeFile(join(h.repo.dir, file), "feature x\n");
      await h.repo.git(["add", file]);
      await h.repo.git(["commit", "--quiet", "--date=@1767517200 +0000", "-m", message]);
      return h.rev("HEAD");
    };

    it(
      "an environment copy older than the own commit does not match, off the fork line",
      inCase(async (h) => {
        await h.sw("dev");
        const old = await h.repo.commit("X old", { "x.txt": "feature x\n" });
        await h.repo.git(["revert", "--no-edit", old]);
        await h.sw("master");
        await h.nb("hotfix");
        await commitAuthoredLater(h, "X again", "x.txt");
        await h.sync();

        expect(await presenceOf(h, "hotfix", "dev")).toMatchObject({
          overall: "none",
          commits: ["X again:missing"],
        });
      }),
    );

    it(
      "a change the environment made and reverted before the fork does not match",
      inCase(async (h) => {
        await h.sw("dev");
        const old = await h.repo.commit("X old", { "x.txt": "feature x\n" });
        await h.repo.git(["revert", "--no-edit", old]);
        await h.nb("F");
        await h.repo.commit("X again", { "x.txt": "feature x\n" });
        await h.sync();

        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "none",
          commits: ["X again:missing"],
        });
      }),
    );

    it(
      "a merged PR whose head the branch no longer contains does not count",
      inCase(async (h) => {
        await h.nb("F");
        const a = await h.repo.commit("A add", { "a.txt": "a\n" });
        await h.repo.git(["revert", "--no-edit", a]);
        const head = await h.c("B");
        await h.sync();
        const squash = await squashInto(h, "dev", "F", "Squash F (#4)");
        mergedPullRequest(h, {
          number: 4,
          headRef: "F",
          headSha: head,
          baseRef: "dev",
          mergeCommitSha: squash,
        });
        await h.sw("F");
        await h.repo.git(["reset", "--quiet", "--hard", a]);
        await h.sync();

        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "none",
          commits: ["A add:missing"],
        });
      }),
    );

    it(
      "a merged PR whose head the mirror lacks, or is not a full SHA, does not count",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        const head = await h.c("F2");
        await h.sync();
        const squash = await squashInto(h, "dev", "F", "Squash F (#11)");
        const pr = { headRef: "F", baseRef: "dev", mergeCommitSha: squash };
        mergedPullRequest(h, { number: 11, headSha: "e".repeat(40), ...pr });
        mergedPullRequest(h, { number: 12, headSha: head.slice(0, 12), ...pr });
        await h.sync();

        // Only the combined diff finds it.
        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "all",
          commits: ["F2:combined-diff", "F1:combined-diff"],
        });
      }),
    );

    it(
      "no combined-diff match when the first-parent line has a merge",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.repo.commit("F1 add", { "f.txt": "f\n" });
        await h.repo.git(["revert", "--no-edit", f1]);
        await h.sw("dev");
        await h.c("D2");
        await h.sw("F");
        await h.mg("M1", "dev");
        await h.sync();

        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "none",
          commits: [`Revert "F1 add":missing`, "F1 add:missing"],
        });
      }),
    );

    // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
    it.skipIf(process.platform === "win32")(
      "a squashed PR of a branch that merged the environment in matches from the merge base",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.sw("dev");
        await h.c("D2");
        await h.sw("F");
        await h.mg("M1", "dev");
        const head = await h.c("F2");
        await h.sync();
        const squash = await squashInto(h, "dev", "F", "Squash F (#3)");
        mergedPullRequest(h, {
          number: 3,
          headRef: "F",
          headSha: head,
          baseRef: "dev",
          mergeCommitSha: squash,
        });
        await h.sync();

        const { overall, commits, presence } = await presenceOf(h, "F", "dev");
        expect(overall).toBe("all");
        expect(commits).toEqual(["F2:pull-request", "F1:pull-request"]);
        expect(presence.commits[0]).toMatchObject({ environmentSha: squash, pullRequestNumber: 3 });
        // Patch-ids cached: branch list, environment graph, own graph, merge-base, diff, patch-id.
        const changeSet = await countGitCalls(() => h.changeSet("F"));
        const withPresence = await countGitCalls(() => h.presence("F", "dev"));
        expect(withPresence.calls.length - changeSet.calls.length).toBe(6);
      }),
    );

    it(
      "a second squash PR from a branch that continued after its first squash matches too",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("A");
        const firstHead = await h.c("B");
        await h.sync();
        const firstSquash = await squashInto(h, "dev", "F", "Squash F (#3)");
        mergedPullRequest(h, {
          number: 3,
          headRef: "F",
          headSha: firstHead,
          baseRef: "dev",
          mergeCommitSha: firstSquash,
        });
        await h.sw("F");
        await h.c("C1");
        const secondHead = await h.c("C2");
        await h.sync();
        const secondSquash = await squashInto(h, "dev", "F", "Squash F (#5)");
        mergedPullRequest(h, {
          number: 5,
          headRef: "F",
          headSha: secondHead,
          baseRef: "dev",
          mergeCommitSha: secondSquash,
        });
        await h.sync();

        const { overall, commits, presence } = await presenceOf(h, "F", "dev");
        expect(overall).toBe("all");
        expect(commits).toEqual([
          "C2:pull-request",
          "C1:pull-request",
          "B:pull-request",
          "A:pull-request",
        ]);
        expect(
          presence.commits.map(
            (commit) => "pullRequestNumber" in commit && commit.pullRequestNumber,
          ),
        ).toEqual([5, 5, 3, 3]);
      }),
    );
  });

  describe("reverts", () => {
    it(
      "an environment change reverted after the copy does not match, even authored the same day",
      inCase(async (h) => {
        await h.sw("dev");
        const old = await h.repo.commit("X old", { "x.txt": "feature x\n" });
        await h.repo.git(["revert", "--no-edit", old]);
        await h.sw("master");
        await h.nb("hotfix");
        await h.repo.commit("X again", { "x.txt": "feature x\n" });
        await h.sync();

        expect(await presenceOf(h, "hotfix", "dev")).toMatchObject({
          overall: "none",
          commits: ["X again:missing"],
        });
      }),
    );

    it(
      "a commit merged by SHA and then reverted reads missing, and present once re-applied",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        await h.c("F2");
        await h.sync();
        await h.sw("dev");
        await h.mg("Merge F", "F");
        await h.repo.git(["revert", "--no-edit", f1]);
        const revert = await h.rev("HEAD");
        await h.sync();

        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "some",
          commits: ["F2:sha", "F1:missing"],
        });

        await h.repo.git(["revert", "--no-edit", revert]);
        const reapplied = await h.rev("HEAD");
        await h.sync();
        const { overall, commits, presence } = await presenceOf(h, "F", "dev");
        expect(overall).toBe("all");
        expect(commits).toEqual(["F2:sha", "F1:patch-id"]);
        expect(presence.commits[1]).toMatchObject({ environmentSha: reapplied });
      }),
    );

    it(
      "a cherry-pick reverted and then re-applied reads present again",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        await h.sync();
        const copy = await h.cpick("dev", f1);
        await h.repo.git(["revert", "--no-edit", copy]);
        await h.repo.git(["revert", "--no-edit", "HEAD"]);
        const reapplied = await h.rev("HEAD");
        await h.sync();

        const { overall, presence } = await presenceOf(h, "F", "dev");
        expect(overall).toBe("all");
        expect(presence.commits).toEqual([
          { sha: f1, state: "present", matchedBy: "patch-id", environmentSha: reapplied },
        ]);
      }),
    );

    it(
      "a reverted squash, with or without its PR, reads missing",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        const head = await h.c("F2");
        await h.sync();
        const squash = await squashInto(h, "dev", "F", "Squash F (#7)");
        await h.repo.git(["revert", "--no-edit", squash]);
        await h.sync();

        // No PR row: the combined diff would match the squash.
        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "none",
          commits: ["F2:missing", "F1:missing"],
        });
        mergedPullRequest(h, {
          number: 7,
          headRef: "F",
          headSha: head,
          baseRef: "dev",
          mergeCommitSha: squash,
        });
        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "none",
          commits: ["F2:missing", "F1:missing"],
        });
      }),
    );

    // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
    it.skipIf(process.platform === "win32")(
      "a branch that reverts its own commit, merged by merge commit, reads all at 2 processes",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        await h.repo.git(["revert", "--no-edit", f1]);
        await h.sync();
        await h.sw("dev");
        await h.mg("Merge F", "F");
        await h.sync();

        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "all",
          commits: ['Revert "F1":sha', "F1:sha"],
        });
        const changeSet = await countGitCalls(() => h.changeSet("F"));
        const withPresence = await countGitCalls(() => h.presence("F", "dev"));
        expect(withPresence.calls.length - changeSet.calls.length).toBe(2);
      }),
    );

    it(
      "a branch that reverts its own commit, then dev reverts that revert: F1 stands, the revert not",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        await h.repo.git(["revert", "--no-edit", f1]);
        const f2 = await h.rev("HEAD");
        await h.sync();
        await h.sw("dev");
        await h.mg("Merge F", "F");
        await h.repo.git(["revert", "--no-edit", f2]);
        await h.sync();

        // dev's revert is outside the change set, so it still undoes the branch's own revert.
        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "some",
          commits: ['Revert "F1":missing', "F1:sha"],
        });
      }),
    );

    it(
      "a branch that reverts its own commit still reads an environment revert of it",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.repo.commit("F1", { "f1.txt": "one\n" });
        await h.repo.git(["revert", "--no-edit", f1]);
        await h.repo.commit("F1 again", { "f1.txt": "one\n" });
        await h.sync();
        await h.sw("dev");
        await h.mg("Merge F", "F");
        await h.repo.git(["revert", "--no-edit", f1]);
        await h.sync();

        // The environment's revert undoes both carriers of the change; the own revert stands.
        expect(await presenceOf(h, "F", "dev")).toMatchObject({
          overall: "some",
          commits: ["F1 again:missing", 'Revert "F1":sha', "F1:missing"],
        });
      }),
    );

    // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
    it.skipIf(process.platform === "win32")(
      "checks a SHA match for reverts only when the environment has a newer single-parent commit",
      inCase(async (h) => {
        await h.nb("F");
        await h.c("F1");
        await h.c("F2");
        await h.sync();
        await h.sw("dev");
        await h.mg("Merge F", "F");
        await h.c("D2");
        await h.sync();
        await h.changeSet("F");

        const first = await countGitCalls(() => h.presence("F", "dev"));
        const again = await countGitCalls(() => h.presence("F", "dev"));
        expect(first.result.overall).toBe("all");
        // Change set 4, branch list and graph 2, environment patch-ids 4 (then cached), and one
        // reverse patch-id pipeline of 2.
        expect(first.calls).toHaveLength(12);
        expect(again.calls).toHaveLength(8);
      }),
    );
  });

  describe("batching", () => {
    // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
    it.skipIf(process.platform === "win32")(
      "costs the same processes for a long environment as a short one, fewer once cached",
      inCase(async (h) => {
        await h.nb("F");
        const f1 = await h.c("F1");
        const f2 = await h.c("F2");
        await h.ffto("uat", "dev");
        // One work tree, so one git command at a time.
        /* eslint-disable no-await-in-loop */
        for (let i = 0; i < 3; i++) {
          await h.c(`U${i}`);
        }
        await h.cpick("uat", f1);
        await h.cpick("uat", f2);
        await h.sw("dev");
        for (let i = 0; i < 40; i++) {
          await h.c(`L${i}`);
        }
        /* eslint-enable no-await-in-loop */
        await h.cpick("dev", f1);
        await h.cpick("dev", f2);
        await h.sync();
        await h.changeSet("F");

        const short = await countGitCalls(() => h.presence("F", "uat"));
        const long = await countGitCalls(() => h.presence("F", "dev"));
        expect(short.result.overall).toBe("all");
        expect(long.result.overall).toBe("all");
        expect(long.calls).toHaveLength(short.calls.length);
        const again = await countGitCalls(() => h.presence("F", "dev"));
        // 4 for the change set, 2 for the branch list and the environment graph, 4 for the
        // environment's patch-ids, which the cache then answers, and 2 for the reverse patch-ids
        // of the copy that has a newer commit above it.
        expect(long.calls).toHaveLength(12);
        expect(again.calls).toHaveLength(8);
      }),
    );
  });
});
