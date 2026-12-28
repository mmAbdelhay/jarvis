import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createFixtureRepo, type FixtureRepo } from "../__fixtures__/index.js";
import type {
  EnvironmentStatusCommit,
  FeatureKind,
  MemberRole,
  PullRequest,
  RepositoryEnvironmentStatus,
  TargetEnvironments,
} from "@jarvis/core/tracker";

import { runGit } from "../git/run.js";
import { createChangeSetCache } from "../grouping/run-grouping.js";
import { trackRepositoryBranches } from "../identity/branch-tracking.js";
import { createMirror, fetchMirror } from "../mirror/mirror-git.js";
import { setManualMember } from "../settings/feature-members.js";
import { applyManualFeatureUpdate, createFeature, setFeatureHold } from "../settings/features.js";
import { upsertPullRequest } from "../settings/pull-requests.js";
import {
  insertRepository,
  replaceRepositoryEnvironments,
  setRepositoryEnabled,
  updateRepository,
} from "../settings/repositories.js";
import { upsertTrackedBranches } from "../settings/tracked-branches.js";
import {
  createPresenceCache,
  runStatus,
  type StatusRequest,
  type StatusResult,
} from "../status/run-status.js";
import {
  countGitCalls,
  createIdentityHarness,
  ENVIRONMENT_BRANCHES,
  type IdentityHarness,
  runWithGitHeld,
} from "../__fixtures__/identity-harness.js";

// Spec 007 scenarios 1-11 (docs/08 acceptance A-D, H and 5-8, 10) on real git with a temp store.
// PR rows are written straight to the store: no network, no GitHub.

const CASE_TIMEOUT = 120_000;
// Fixture commits are dated from 2026-01-01, so a few days later nothing is idle yet.
const SOON = new Date("2026-01-05T00:00:00Z");

interface MemberSpec {
  branch: string;
  role?: MemberRole;
  forEnvironment?: string;
  sourceBranch?: string;
  parentBranch?: string;
  repositoryId?: string;
}

interface FeatureOptions {
  kind?: FeatureKind;
  targets?: TargetEnvironments;
}

/** A second real repo with its own mirror, sharing the harness's store. */
interface ExtraRepository {
  id: string;
  repo: FixtureRepo;
  mirrorPath: string;
  sync(): Promise<void>;
  /** A commit adding `<name>.txt`. */
  c(name: string): Promise<string>;
}

interface Scene {
  h: IdentityHarness;
  run(changes?: Partial<StatusRequest>): Promise<StatusResult>;
  feature(title: string, members: readonly MemberSpec[], options?: FeatureOptions): string;
  pullRequest(number: number, headRef: string, changes?: Partial<PullRequest>): Promise<void>;
  addRepository(name: string, order?: number): Promise<ExtraRepository>;
  /** A repo enabled in the store whose mirror was never made. */
  addRepositoryWithoutMirror(name: string): string;
}

const createScene = async (): Promise<Scene> => {
  const h = await createIdentityHarness();
  setRepositoryEnabled(h.database, h.repositoryId, true);
  const workspace = await mkdtemp(join(tmpdir(), "tracker-status-"));
  const profileId = String(
    h.database.prepare("SELECT id FROM account_profiles LIMIT 1").get()?.id ?? "",
  );
  const mirrors = new Map([[h.repositoryId, h.mirrorPath]]);
  const extras: FixtureRepo[] = [];
  let syncs = 0;
  const scene: Scene = {
    h,
    run: (changes = {}) =>
      runStatus({
        database: h.database,
        mirrorPathOf: (id) => mirrors.get(id) ?? join(workspace, `${id}-no-such-mirror.git`),
        gitVersion: h.gitVersion,
        now: SOON,
        ...changes,
      }),
    feature(title, members, options = {}) {
      const at = new Date("2026-11-02T00:00:00Z");
      const { id } = createFeature(
        h.database,
        { source: "manual", title, kind: options.kind ?? "feature" },
        at,
      );
      if (options.targets !== undefined) {
        applyManualFeatureUpdate(h.database, id, { targetEnvironments: options.targets }, at);
      }
      for (const member of members) {
        setManualMember(
          h.database,
          {
            featureId: id,
            repositoryId: member.repositoryId ?? h.repositoryId,
            branchName: member.branch,
            role: member.role ?? "main",
            forEnvironment: member.forEnvironment ?? null,
            sourceBranch: member.sourceBranch ?? null,
            parentBranch: member.parentBranch ?? null,
          },
          at,
        );
      }
      return id;
    },
    async pullRequest(number, headRef, changes = {}) {
      upsertPullRequest(h.database, {
        repositoryId: h.repositoryId,
        number,
        title: `Change ${number}`,
        body: null,
        authorLogin: null,
        headRef,
        headSha: changes.headSha ?? (await h.rev(headRef)),
        headRepositoryFullName: "acme/backend",
        baseRef: "dev",
        state: "open",
        draft: false,
        mergeableState: "clean",
        checksState: "none",
        reviewState: "approved",
        mergeCommitSha: null,
        mergeMethodGuess: null,
        url: `https://github.com/acme/backend/pull/${number}`,
        labels: [],
        links: [],
        createdAt: "2026-01-02T10:00:00Z",
        updatedAt: "2026-01-02T11:00:00Z",
        mergedAt: null,
        closedAt: null,
        ...changes,
      });
    },
    async addRepository(name, order) {
      const repo = await createFixtureRepo({ initialBranch: "dev" });
      extras.push(repo);
      await repo.commit("R", { "cf.txt": "R" });
      await repo.git(["branch", "uat"]);
      await repo.git(["branch", "master"]);
      const { id } = insertRepository(h.database, {
        owner: "acme",
        name,
        label: name,
        accountProfileId: profileId,
        ...(order === undefined ? {} : { order }),
      });
      setRepositoryEnabled(h.database, id, true);
      const mirrorPath = join(workspace, `${name}.git`);
      await createMirror({
        path: mirrorPath,
        remoteUrl: repo.dir,
        refFormat: "files",
        committerName: "Tracker Bot",
        committerEmail: "bot@tracker.test",
      });
      mirrors.set(id, mirrorPath);
      return {
        id,
        repo,
        mirrorPath,
        async sync() {
          syncs += 1;
          await fetchMirror({ path: mirrorPath, timeoutMilliseconds: 60_000 });
          await trackRepositoryBranches({
            database: h.database,
            repositoryId: id,
            mirrorPath,
            environmentBranches: ENVIRONMENT_BRANCHES,
            exclusions: [],
            gitVersion: h.gitVersion,
            at: new Date(Date.parse("2026-11-01T00:00:00Z") + syncs * 60_000),
          });
        },
        c: (commitName) => repo.commit(commitName, { [`${commitName}.txt`]: commitName }),
      };
    },
    addRepositoryWithoutMirror(name) {
      const { id } = insertRepository(h.database, {
        owner: "acme",
        name,
        label: name,
        accountProfileId: profileId,
      });
      setRepositoryEnabled(h.database, id, true);
      return id;
    },
  };
  const dispose = async () => {
    await h.dispose();
    await Promise.all(extras.map((repo) => repo.dispose()));
    await rm(workspace, { recursive: true, force: true });
  };
  return Object.assign(scene, { dispose });
};

const inScene = (run: (scene: Scene) => Promise<void>) => async () => {
  const scene = (await createScene()) as Scene & { dispose(): Promise<void> };
  try {
    await run(scene);
  } finally {
    await scene.dispose();
  }
};

const cellOf = (
  result: StatusResult,
  featureId: string,
  environment: string,
  repositoryId?: string,
): RepositoryEnvironmentStatus | undefined => {
  const cell = result.statuses
    .find((each) => each.featureId === featureId)
    ?.environments.find((each) => each.environment === environment);
  return repositoryId === undefined
    ? cell?.repositories[0]
    : cell?.repositories.find((each) => each.repositoryId === repositoryId);
};

const rolledUp = (result: StatusResult, featureId: string) =>
  Object.fromEntries(
    (result.statuses.find((each) => each.featureId === featureId)?.environments ?? []).map(
      (each) => [each.environment, each.status],
    ),
  );

const subjects = (commits: readonly EnvironmentStatusCommit[] | undefined): string[] =>
  (commits ?? []).map((each) => each.subject);

const cherryPickX = async (h: IdentityHarness, sha: string): Promise<string> => {
  await h.repo.git(["cherry-pick", "-x", sha]);
  return h.rev("HEAD");
};

// A conflicting `-x` pick resolved by hand: the trailer stays, the patch-id doesn't match.
const conflictedPickX = async (h: IdentityHarness, sha: string): Promise<string> => {
  await expect(h.repo.git(["cherry-pick", "-x", sha])).rejects.toThrow();
  await writeFile(join(h.repo.dir, "cf.txt"), "resolved by hand\n");
  await h.repo.git(["add", "cf.txt"]);
  await h.repo.git(["-c", "core.editor=true", "cherry-pick", "--continue"]);
  return h.rev("HEAD");
};

const squashInto = async (h: IdentityHarness, target: string, branch: string, message: string) => {
  await h.sw(target);
  await h.repo.git(["merge", "--quiet", "--squash", branch]);
  await h.repo.git(["commit", "--quiet", "-m", message]);
  return h.rev("HEAD");
};

const merged = (changes: Partial<PullRequest>): Partial<PullRequest> => ({
  state: "merged",
  mergeableState: "unknown",
  mergedAt: "2026-01-02T12:00:00Z",
  closedAt: "2026-01-02T12:00:00Z",
  ...changes,
});

describe("environment status scenarios", { timeout: CASE_TIMEOUT }, () => {
  it(
    "1. A: a master-based copy for dev drifts after a new source commit and clears once the copy picks it, conflicted -x pick included",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/a", "master");
      const a1 = await h.c("A1");
      const a2 = await h.c("A2");
      // A dev change to the shared file, so a later pick onto the copy conflicts.
      await h.sw("dev");
      await h.ce("D2");
      await h.nb("feature/a--dev", "dev");
      await cherryPickX(h, a1);
      await cherryPickX(h, a2);
      await h.sync();
      await h.sw("dev");
      await h.mg("Merge copy", "feature/a--dev");
      await h.sync();
      const id = scene.feature("Wallet", [
        { branch: "feature/a" },
        {
          branch: "feature/a--dev",
          role: "env-copy",
          forEnvironment: "dev",
          sourceBranch: "feature/a",
        },
      ]);

      const first = await scene.run();
      expect(rolledUp(first, id)).toEqual({ dev: "in", uat: "missing", master: "missing" });
      expect(first.copyDrift).toEqual([
        expect.objectContaining({ copyBranch: "feature/a--dev", environment: "dev", behind: [] }),
      ]);

      await h.sw("feature/a");
      await h.ce("A3");
      await h.sync();
      const drifting = await scene.run();
      expect(subjects(drifting.copyDrift[0]?.behind)).toEqual(["A3"]);
      expect(
        drifting.statuses[0]?.environments.find((each) => each.environment === "dev"),
      ).toMatchObject({ status: "partial", copyDrift: true });
      expect(subjects(cellOf(drifting, id, "dev")?.missingCommits)).toEqual(["A3"]);
      expect(drifting.needsAttention).toContainEqual(
        expect.objectContaining({ kind: "copy-drift", featureId: id, environment: "dev" }),
      );

      await h.sw("feature/a--dev");
      const pick = await conflictedPickX(h, await h.rev("feature/a"));
      await h.sync();
      const caughtUp = await scene.run();
      expect(caughtUp.copyDrift[0]).toMatchObject({ behind: [] });
      expect(caughtUp.copyDrift[0]?.unknown).toBeUndefined();
      expect(caughtUp.needsAttention.map((each) => each.kind)).not.toContain("copy-drift");

      await h.sw("dev");
      await h.mg("Merge copy again", "feature/a--dev");
      await h.sync();
      const landed = await scene.run();
      expect(rolledUp(landed, id)).toEqual({ dev: "in", uat: "missing", master: "missing" });
      expect(cellOf(landed, id, "dev")?.presentCommits).toContainEqual(
        expect.objectContaining({ subject: "A3", pairedThrough: pick }),
      );
    }),
  );

  it(
    "2. B: a dev-based branch sent to master shows the unrelated dev commits it would carry; a master-based one carries none",
    inScene(async (scene) => {
      const { h } = scene;
      await h.sw("dev");
      await h.c("D2");
      await h.nb("feature/from-dev", "dev");
      await h.c("FD1");
      await h.nb("feature/from-master", "master");
      await h.c("FM1");
      await h.sync();
      const fromDev = scene.feature("From dev", [{ branch: "feature/from-dev" }]);
      const fromMaster = scene.feature("From master", [{ branch: "feature/from-master" }]);

      const result = await scene.run();
      const devBased = cellOf(result, fromDev, "master");
      expect(devBased?.status).toBe("missing");
      expect(subjects(devBased?.carriedCommits)).toEqual(["D2", "D1"]);
      expect(devBased?.carriedCommits?.map((each) => each.branchName)).toEqual([
        "feature/from-dev",
        "feature/from-dev",
      ]);
      expect(cellOf(result, fromDev, "dev")?.carriedCommits).toEqual([]);
      expect(cellOf(result, fromMaster, "master")?.carriedCommits).toEqual([]);
      expect(cellOf(result, fromMaster, "dev")?.carriedCommits).toEqual([]);
    }),
  );

  it(
    "3. C: a three-level stack has its tree and merge order, warns while main has an environment PR, and flags the child after a squash of the bottom node",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/c", "dev");
      await h.c("C1");
      await h.nb("feature/c-s1");
      const s1 = await h.c("S1");
      await h.nb("feature/c-s2");
      await h.c("S2");
      await h.nb("feature/c-s3");
      await h.c("S3");
      await h.sync();
      const id = scene.feature("Stacked", [
        { branch: "feature/c" },
        { branch: "feature/c-s1", role: "stack", parentBranch: "feature/c" },
        { branch: "feature/c-s2", role: "stack", parentBranch: "feature/c-s1" },
        { branch: "feature/c-s3", role: "stack", parentBranch: "feature/c-s2" },
      ]);
      await scene.pullRequest(31, "feature/c");
      await scene.pullRequest(32, "feature/c-s1", { baseRef: "feature/c" });
      await scene.pullRequest(33, "feature/c-s2", { baseRef: "feature/c-s1" });
      await scene.pullRequest(34, "feature/c-s3", { baseRef: "feature/c-s2" });

      const before = await scene.run();
      const [tree] = before.stackTrees;
      expect(before.stackTrees).toHaveLength(1);
      expect(tree?.nodes.map((each) => [each.branchName, each.depth])).toEqual([
        ["feature/c-s1", 1],
        ["feature/c-s2", 2],
        ["feature/c-s3", 3],
      ]);
      // Leaf-first, as docs/04 §6 reads today (owner question in notes.md).
      expect(tree?.mergeOrder).toEqual(["feature/c-s3", "feature/c-s2", "feature/c-s1"]);
      expect(tree?.collapse).toBe("incomplete");
      expect(tree?.warnings).toEqual([
        expect.objectContaining({ environment: "dev", pullRequestNumber: 31, state: "open" }),
      ]);
      expect(cellOf(before, id, "dev")?.status).toBe("blocked-by-stack");
      expect(before.needsAttention).toContainEqual(
        expect.objectContaining({ kind: "blocked-by-stack", featureId: id, environment: "dev" }),
      );

      const squash = await squashInto(h, "feature/c", "feature/c-s1", "Squash S1 (#32)");
      await scene.pullRequest(
        32,
        "feature/c-s1",
        merged({
          baseRef: "feature/c",
          headSha: s1,
          mergeCommitSha: squash,
          mergeMethodGuess: "squash-or-rebase",
        }),
      );
      await h.sync();
      const after = await scene.run();
      const nodes = after.stackTrees[0]?.nodes ?? [];
      expect(nodes.find((each) => each.branchName === "feature/c-s1")?.merged).toEqual({
        by: "pull-request",
        pullRequestNumber: 32,
      });
      expect(nodes.find((each) => each.branchName === "feature/c-s2")?.needsRebase).toEqual({
        reason: "parent-squashed",
        pullRequestNumber: 32,
      });
      expect(after.stackTrees[0]?.mergeOrder).toEqual(["feature/c-s3", "feature/c-s2"]);
    }),
  );

  it(
    "4. D: a hotfix in master is flagged missing from dev and uat",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("hotfix/rates", "master");
      await h.c("H1");
      await h.sync();
      await h.sw("master");
      await h.mg("Merge hotfix", "hotfix/rates");
      await h.sync();
      const id = scene.feature("Rates", [{ branch: "hotfix/rates" }], { kind: "hotfix" });

      const result = await scene.run();
      expect(rolledUp(result, id)).toEqual({ dev: "missing", uat: "missing", master: "in" });
      const gaps = result.needsAttention.filter(
        (each) => each.kind === "promotion-gap" && each.featureId === id,
      );
      expect(gaps.map((each) => each.environment)).toEqual(["dev", "uat"]);
      expect(gaps).toEqual([
        expect.objectContaining({ status: "missing", inEnvironments: ["master"] }),
        expect.objectContaining({ status: "missing", inEnvironments: ["master"] }),
      ]);
    }),
  );

  it(
    "5. merge commit, squash and rebase each read in",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/merged", "dev");
      await h.c("M1");
      await h.c("M2");
      await h.nb("feature/squashed", "dev");
      await h.c("Q1");
      await h.c("Q2");
      await h.nb("feature/rebased", "dev");
      const r1 = await h.c("B1");
      const r2 = await h.c("B2");
      await h.sync();
      await h.sw("dev");
      await h.mg("Merge feature/merged", "feature/merged");
      const squashHead = await h.rev("feature/squashed");
      const squash = await squashInto(h, "dev", "feature/squashed", "Squash (#52)");
      await scene.pullRequest(
        52,
        "feature/squashed",
        merged({
          headSha: squashHead,
          mergeCommitSha: squash,
          mergeMethodGuess: "squash-or-rebase",
        }),
      );
      await h.cpick("dev", r1);
      const rebasedTip = await h.cpick("dev", r2);
      await scene.pullRequest(
        53,
        "feature/rebased",
        merged({ headSha: r2, mergeCommitSha: rebasedTip, mergeMethodGuess: "squash-or-rebase" }),
      );
      await h.sync();
      const mergedId = scene.feature("Merged", [{ branch: "feature/merged" }]);
      const squashedId = scene.feature("Squashed", [{ branch: "feature/squashed" }]);
      const rebasedId = scene.feature("Rebased", [{ branch: "feature/rebased" }]);

      const result = await scene.run();
      const matched = (id: string) =>
        [
          ...new Set(cellOf(result, id, "dev")?.presentCommits.map((each) => each.matchedBy)),
        ].sort();
      for (const id of [mergedId, squashedId, rebasedId]) {
        expect(cellOf(result, id, "dev")?.status).toBe("in");
      }
      expect(matched(mergedId)).toEqual(["sha"]);
      expect(matched(squashedId)).toEqual(["pull-request"]);
      expect(matched(rebasedId)).toEqual(["patch-id"]);
    }),
  );

  it(
    "6. partial: a copy missing one commit reads partial and lists it",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/p", "master");
      const p1 = await h.c("P1");
      await h.c("P2");
      await h.nb("feature/p--dev", "dev");
      await cherryPickX(h, p1);
      await h.sync();
      await h.sw("dev");
      await h.mg("Merge copy", "feature/p--dev");
      await h.sync();
      const id = scene.feature("Partial", [
        { branch: "feature/p" },
        { branch: "feature/p--dev", role: "env-copy", forEnvironment: "dev" },
      ]);

      const result = await scene.run();
      const cell = cellOf(result, id, "dev");
      expect(cell?.status).toBe("partial");
      expect(subjects(cell?.missingCommits)).toEqual(["P2"]);
      expect(subjects(cell?.presentCommits)).toEqual(["P1"]);
      expect(result.needsAttention).toContainEqual(
        expect.objectContaining({
          kind: "partial",
          featureId: id,
          environment: "dev",
          missingCommits: [expect.objectContaining({ subject: "P2" })],
        }),
      );
    }),
  );

  it(
    "7. multi-repo: the roll-up shows the worst repo with a correct breakdown, and portal ahead of backend warns about repo order",
    inScene(async (scene) => {
      const { h } = scene;
      updateRepository(h.database, h.repositoryId, { order: 1 });
      const portal = await scene.addRepository("portal", 2);
      await h.nb("feature/multi", "dev");
      await h.c("BK1");
      await h.sync();
      await portal.repo.git(["switch", "--quiet", "-c", "feature/multi"]);
      await portal.c("PT1");
      await portal.sync();
      await portal.repo.git(["switch", "--quiet", "dev"]);
      await portal.repo.merge("feature/multi", "Merge portal work");
      await portal.sync();
      const id = scene.feature("Multi", [
        { branch: "feature/multi" },
        { branch: "feature/multi", repositoryId: portal.id },
      ]);

      const result = await scene.run();
      const dev = result.statuses[0]?.environments.find((each) => each.environment === "dev");
      expect(dev?.status).toBe("missing");
      expect(dev?.repositories.map((each) => [each.repositoryId, each.status])).toEqual([
        [h.repositoryId, "missing"],
        [portal.id, "in"],
      ]);
      expect(result.needsAttention).toContainEqual(
        expect.objectContaining({
          kind: "repo-order",
          featureId: id,
          environment: "dev",
          inRepositoryIds: [portal.id],
          behindRepositoryIds: [h.repositoryId],
        }),
      );
    }),
  );

  // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
  it.skipIf(process.platform === "win32")(
    "8. stale cleanup: with ~100 branches, merged and abandoned ones land in cleanup, not in the matrix or unassigned; a second run reuses the cache",
    inScene(async (scene) => {
      const { h } = scene;
      const later = new Date("2026-03-01T00:00:00Z");
      const abandoned = Array.from({ length: 60 }, (_, i) => `old/${i}`);
      const finished = Array.from({ length: 30 }, (_, i) => `done/${i}`);
      const live = Array.from({ length: 10 }, (_, i) => `live/${i}`);
      /* eslint-disable no-await-in-loop -- one working copy: commits go in order */
      for (const name of abandoned) {
        await h.nb(name, "dev");
        await h.c(name.replace("/", "-"));
      }
      for (const name of finished) {
        await h.nb(name, "master");
        await h.c(name.replace("/", "-"));
      }
      for (const name of live) {
        await h.nb(name, "dev");
        await h.c(name.replace("/", "-"));
      }
      await h.sync();
      await h.sw("master");
      for (const name of finished) {
        await h.mg(`Merge ${name}`, name);
      }
      for (const [i, name] of live.entries()) {
        await scene.pullRequest(100 + i, name, { createdAt: "2026-02-25T10:00:00Z" });
      }
      /* eslint-enable no-await-in-loop */
      await h.ffto("uat", "master");
      await h.sw("dev");
      await h.mg("Merge master", "master");
      await h.sync();
      const id = scene.feature("Finished", [{ branch: "done/0" }]);
      const changeSetCache = createChangeSetCache();
      const presenceCache = createPresenceCache();

      const cold = await countGitCalls(() =>
        scene.run({ now: later, changeSetCache, presenceCache }),
      );
      const result = cold.result;
      expect(result.counts).toMatchObject({ branches: 100, unreadable: 0 });
      const cleanup = new Map(result.cleanup.map((each) => [each.branchName, each]));
      expect([...cleanup.keys()].sort()).toEqual([...abandoned, ...finished].sort());
      for (const name of finished) {
        expect(cleanup.get(name)?.reasons).toContain("merged-everywhere");
      }
      for (const name of abandoned) {
        expect(cleanup.get(name)).toMatchObject({ reasons: ["inactive"], unmergedCommits: 1 });
      }
      expect(cleanup.get("done/0")?.featureId).toBe(id);
      const unassigned = result.needsAttention.flatMap((each) =>
        each.kind === "unassigned" ? [each.branchName] : [],
      );
      expect(unassigned.sort()).toEqual([...live].sort());
      expect(result.statuses.map((each) => each.featureId)).toEqual([id]);
      expect(rolledUp(result, id)).toEqual({ dev: "in", uat: "in", master: "in" });
      expect(result.stateChanges).toEqual([
        expect.objectContaining({ featureId: id, from: "active", to: "done" }),
      ]);
      // Batched reads: a bounded number of processes per branch and environment, none per commit.
      expect(cold.calls.length).toBeLessThan(100 * 12);

      const warm = await countGitCalls(() =>
        scene.run({ now: later, changeSetCache, presenceCache }),
      );
      expect(warm.result.counts).toMatchObject({ changeSetsComputed: 0, presenceComputed: 0 });
      expect(warm.result.cleanup).toEqual(result.cleanup);
      expect(warm.result.statuses).toEqual(result.statuses);
      // One branch listing for the repo: tips, activity and every cache key come from it.
      expect(warm.calls).toHaveLength(1);
    }),
    // Building the 100 branches starts git hundreds of times: 30 s alone, minutes on a busy machine.
    400_000,
  );

  it(
    "9. H: a uat fix merged to uat is flagged missing from dev",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("fix/uat-rounding", "uat");
      await h.c("U1");
      await h.sync();
      await h.sw("uat");
      await h.mg("Merge uat fix", "fix/uat-rounding");
      await h.sync();
      const id = scene.feature("Rounding", [{ branch: "fix/uat-rounding" }], { kind: "bug" });

      const result = await scene.run();
      expect(rolledUp(result, id)).toEqual({ dev: "missing", uat: "in", master: "missing" });
      const gaps = result.needsAttention.filter(
        (each) => each.kind === "promotion-gap" && each.featureId === id,
      );
      expect(gaps).toEqual([
        expect.objectContaining({ environment: "dev", status: "missing", inEnvironments: ["uat"] }),
      ]);
    }),
  );

  it(
    "10. environment branches merged into a feature: not falsely partial",
    inScene(async (scene) => {
      const { h } = scene;
      await h.sw("master");
      await h.c("MS1");
      await h.nb("feature/e", "dev");
      await h.c("E1");
      await h.sw("dev");
      await h.c("D3");
      await h.sw("feature/e");
      await h.mg("Merge dev into feature", "dev");
      await h.mg("Merge master into feature", "master");
      await h.c("E2");
      await h.sync();
      await h.sw("dev");
      await h.mg("Merge feature e", "feature/e");
      await h.sync();
      const id = scene.feature("Merged-in", [{ branch: "feature/e" }]);

      const result = await scene.run();
      expect(rolledUp(result, id)).toEqual({ dev: "in", uat: "missing", master: "missing" });
      const uat = cellOf(result, id, "uat");
      expect(subjects(uat?.missingCommits).sort()).toEqual(["E1", "E2"]);
      expect(uat?.presentCommits).toEqual([]);
      expect(uat?.unknownCommits).toEqual([]);
    }),
  );

  it(
    "11. holds and targets: a held environment reads held, an untargeted one not-targeted",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/t", "dev");
      await h.c("T1");
      await h.sync();
      const id = scene.feature("Targets", [{ branch: "feature/t" }], { targets: ["dev", "uat"] });
      setFeatureHold(h.database, id, "uat", "waiting for QA", new Date("2026-11-02T00:00:00Z"));

      const result = await scene.run();
      expect(rolledUp(result, id)).toEqual({ dev: "missing", uat: "held", master: "not-targeted" });
      expect(cellOf(result, id, "uat")?.hold).toMatchObject({ note: "waiting for QA" });
    }),
  );

  it(
    "a read failure stays with its branch or repo: unknown cells with a reason, the rest read",
    inScene(async (scene) => {
      const { h } = scene;
      const portalId = scene.addRepositoryWithoutMirror("portal");
      await h.nb("feature/x", "dev");
      await h.c("X1");
      await h.sync();
      await h.sw("dev");
      await h.mg("Merge x", "feature/x");
      await h.sync();
      // Tracked without a fork point: no change set can be read for it.
      upsertTrackedBranches(
        h.database,
        h.repositoryId,
        [{ name: "feature/ghost", headSha: "a".repeat(40), forkPoint: { action: "keep" } }],
        new Date("2026-11-01T00:00:00Z"),
      );
      upsertTrackedBranches(
        h.database,
        portalId,
        [{ name: "feature/x", headSha: "b".repeat(40), forkPoint: { action: "keep" } }],
        new Date("2026-11-01T00:00:00Z"),
      );
      const both = scene.feature("Both repos", [
        { branch: "feature/x" },
        { branch: "feature/x", repositoryId: portalId },
      ]);
      const ghost = scene.feature("Ghost", [{ branch: "feature/ghost" }]);

      const result = await scene.run();
      expect(cellOf(result, both, "dev", h.repositoryId)?.status).toBe("in");
      expect(cellOf(result, both, "dev", portalId)).toMatchObject({
        status: "unknown",
        unknown: { reason: "unreadable", branchName: "feature/x", detail: "no-mirror" },
      });
      expect(rolledUp(result, both).dev).toBe("unknown");
      expect(cellOf(result, ghost, "dev")).toMatchObject({
        status: "unknown",
        unknown: { reason: "unreadable", branchName: "feature/ghost", detail: "no-boundary" },
      });
      expect(result.readProblems).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            repositoryId: portalId,
            branchName: null,
            detail: "no-mirror",
          }),
          expect.objectContaining({
            repositoryId: h.repositoryId,
            branchName: "feature/ghost",
            detail: "no-boundary",
          }),
        ]),
      );
      expect(result.counts.unreadable).toBeGreaterThan(0);
    }),
  );

  it(
    "a branch whose mirror tip moved past its tracked head reads unknown (head-moved), never in, until tracking catches up",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/moved", "dev");
      await h.c("V1");
      await h.sync();
      const id = scene.feature("Moved", [{ branch: "feature/moved" }]);
      await h.c("V2");
      await h.sw("dev");
      await h.mg("Merge moved", "feature/moved");
      // A mirror sync alone: tracking still holds V1 as the head.
      await fetchMirror({ path: h.mirrorPath, timeoutMilliseconds: 60_000 });

      const moved = await scene.run();
      for (const environment of ["dev", "uat", "master"]) {
        expect(cellOf(moved, id, environment)).toMatchObject({
          status: "unknown",
          unknown: { reason: "unreadable", branchName: "feature/moved", detail: "head-moved" },
        });
      }
      expect(moved.readProblems).toEqual([
        {
          repositoryId: h.repositoryId,
          branchName: "feature/moved",
          against: null,
          detail: "head-moved",
        },
      ]);

      await h.track();
      const caughtUp = await scene.run();
      expect(cellOf(caughtUp, id, "dev")?.status).toBe("in");
    }),
  );

  it(
    "a deleted member branch pushed again with a new commit reads unknown (head-moved), not in",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/back", "dev");
      const first = await h.c("R1");
      await h.sw("dev");
      await h.mg("Merge back", "feature/back");
      await h.sync();
      const id = scene.feature("Back", [{ branch: "feature/back" }]);
      await h.repo.git(["branch", "-D", "feature/back"]);
      await h.sync();
      expect(h.stored("feature/back")?.deletedAt).not.toBeNull();
      await h.repo.git(["switch", "--quiet", "-c", "feature/back", first]);
      await h.c("R2");
      // A mirror sync alone: tracking still holds the deleted R1 head.
      await fetchMirror({ path: h.mirrorPath, timeoutMilliseconds: 60_000 });

      const returned = await scene.run();
      expect(cellOf(returned, id, "dev")).toMatchObject({
        status: "unknown",
        unknown: { reason: "unreadable", branchName: "feature/back", detail: "head-moved" },
      });
    }),
  );

  it(
    "presence survives a merge to dev for uat and master, and recomputes for a new merged PR or an environment mapping change",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/p1", "dev");
      await h.c("PA1");
      await h.nb("feature/p2", "dev");
      await h.c("PB1");
      await h.sync();
      const first = scene.feature("P1", [{ branch: "feature/p1" }]);
      scene.feature("P2", [{ branch: "feature/p2" }]);
      const caches = {
        changeSetCache: createChangeSetCache(),
        presenceCache: createPresenceCache(),
      };

      const cold = await scene.run(caches);
      expect(cold.counts).toMatchObject({ presenceComputed: 6, presenceReused: 0 });

      await h.sw("dev");
      await h.mg("Merge p1", "feature/p1");
      await h.sync();
      const afterMerge = await scene.run(caches);
      expect(afterMerge.counts).toMatchObject({
        changeSetsComputed: 2,
        presenceComputed: 2,
        presenceReused: 4,
      });
      expect(cellOf(afterMerge, first, "dev")?.status).toBe("in");

      await scene.pullRequest(
        71,
        "feature/p2",
        merged({ baseRef: "uat", mergeCommitSha: await h.rev("uat") }),
      );
      const afterPull = await scene.run(caches);
      expect(afterPull.counts).toMatchObject({
        changeSetsComputed: 0,
        presenceComputed: 1,
        presenceReused: 5,
      });

      replaceRepositoryEnvironments(h.database, h.repositoryId, [
        { environment: "dev", branch: "dev" },
        { environment: "uat", branch: "master" },
        { environment: "master", branch: "master" },
      ]);
      const afterMapping = await scene.run(caches);
      expect(afterMapping.counts).toMatchObject({ presenceComputed: 2, presenceReused: 4 });
      expect(cellOf(afterMapping, first, "uat")?.environmentBranch).toBe("master");
    }),
  );

  // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
  it.skipIf(process.platform === "win32")(
    "a branch the run never reads moving meanwhile still lets the run fill its caches",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/f", "dev");
      await h.c("F1");
      await h.sync();
      scene.feature("F", [{ branch: "feature/f" }]);
      const caches = {
        changeSetCache: createChangeSetCache(),
        presenceCache: createPresenceCache(),
      };
      const devTip = await h.rev("dev");

      await runWithGitHeld(
        "cat-file",
        () => scene.run(caches),
        () => runGit([`--git-dir=${h.mirrorPath}`, "update-ref", "refs/heads/elsewhere", devTip]),
      );
      expect(caches.presenceCache.entries.size).toBe(3);
      const warm = await scene.run(caches);
      expect(warm.counts).toMatchObject({ changeSetsComputed: 0, presenceComputed: 0 });
    }),
  );

  // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
  it.skipIf(process.platform === "win32")(
    "a cancel through the signal stops the run and writes nothing but the patch-id cache",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/cancel", "dev");
      await h.c("K1");
      await h.sync();
      scene.feature("Cancel", [{ branch: "feature/cancel" }]);
      const dump = () =>
        h.database
          .prepare(
            `SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'commit_patch_ids' ORDER BY name`,
          )
          .all()
          .map(({ name }) => [name, h.database.prepare(`SELECT * FROM "${String(name)}"`).all()]);
      const before = dump();
      const caches = {
        changeSetCache: createChangeSetCache(),
        presenceCache: createPresenceCache(),
      };
      const controller = new AbortController();

      await expect(
        runWithGitHeld(
          "cat-file",
          () => scene.run({ ...caches, signal: controller.signal }),
          () => {
            controller.abort();
          },
        ),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(caches.changeSetCache.entries.size).toBe(0);
      expect(caches.presenceCache.entries.size).toBe(0);
      expect(dump()).toEqual(before);
    }),
  );

  it(
    "an environment mapped to a branch the mirror lacks makes only that check unknown, with one read problem for the repo",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/y", "dev");
      await h.c("Y1");
      await h.nb("feature/z", "dev");
      await h.c("Z1");
      await h.sync();
      await h.sw("dev");
      await h.mg("Merge y", "feature/y");
      await h.sync();
      replaceRepositoryEnvironments(h.database, h.repositoryId, [
        { environment: "dev", branch: "dev" },
        { environment: "uat", branch: "staging" },
        { environment: "master", branch: "master" },
      ]);
      const id = scene.feature("Y", [{ branch: "feature/y" }]);

      const result = await scene.run();
      expect(rolledUp(result, id)).toEqual({ dev: "in", uat: "unknown", master: "missing" });
      expect(cellOf(result, id, "uat")?.unknown).toEqual({
        reason: "unreadable",
        branchName: "feature/y",
        detail: "not-in-mirror",
      });
      expect(result.readProblems).toEqual([
        {
          repositoryId: h.repositoryId,
          branchName: null,
          against: "staging",
          detail: "not-in-mirror",
        },
      ]);
    }),
  );

  it(
    "a stack target the mirror lacks makes only that stack check unknown, with a read problem",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/st", "dev");
      await h.c("ST1");
      await h.sync();
      // Tracked, active, but in no mirror listing.
      upsertTrackedBranches(
        h.database,
        h.repositoryId,
        [{ name: "feature/gone-main", headSha: "c".repeat(40), forkPoint: { action: "keep" } }],
        new Date("2026-11-01T00:00:00Z"),
      );
      scene.feature("Ghost stack", [
        { branch: "feature/gone-main" },
        { branch: "feature/st", role: "stack", parentBranch: "feature/gone-main" },
      ]);

      const result = await scene.run();
      expect(result.stackTrees[0]?.nodes).toEqual([
        expect.objectContaining({ branchName: "feature/st", onMain: "unknown" }),
      ]);
      expect(result.stackTrees[0]?.collapse).toBe("unknown");
      expect(result.readProblems).toContainEqual({
        repositoryId: h.repositoryId,
        branchName: "feature/st",
        against: "feature/gone-main",
        detail: "not-in-mirror",
      });
    }),
  );

  it(
    "a stack node under a deleted parent is checked against the parent's stored head, and skipped without a read problem once that head is gone",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/dm", "dev");
      await h.c("DM1");
      await h.nb("feature/dm-s1");
      await h.c("DS1");
      await h.nb("feature/dm-s2");
      await h.c("DS2");
      await h.nb("feature/bm", "dev");
      await h.c("BM1");
      await h.nb("feature/bm-s1");
      await h.c("BS1");
      await h.nb("feature/bm-s2");
      await h.c("BS2");
      // Only the deleted parent holds this one, so a gc drops it.
      await h.sw("feature/bm-s1");
      await h.c("BS1b");
      await h.sync();
      scene.feature("Deleted parent", [
        { branch: "feature/dm" },
        { branch: "feature/dm-s1", role: "stack", parentBranch: "feature/dm" },
        { branch: "feature/dm-s2", role: "stack", parentBranch: "feature/dm-s1" },
      ]);
      scene.feature("Deleted parent, head gone", [
        { branch: "feature/bm" },
        { branch: "feature/bm-s1", role: "stack", parentBranch: "feature/bm" },
        { branch: "feature/bm-s2", role: "stack", parentBranch: "feature/bm-s1" },
      ]);
      await h.sw("dev");
      await h.repo.git(["branch", "-D", "feature/dm-s1", "feature/bm-s1"]);
      await h.sync();
      await h.pruneMirror();
      expect(h.stored("feature/dm-s1")?.deletedAt).not.toBeNull();
      expect(h.stored("feature/bm-s1")?.deletedAt).not.toBeNull();

      const result = await scene.run();
      expect(result.readProblems).toEqual([
        {
          repositoryId: h.repositoryId,
          branchName: "feature/bm-s1",
          against: null,
          detail: "head-missing",
        },
      ]);
    }),
  );

  it(
    "cleanup names the tip commit author",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("old/jane", "dev");
      await h.repo.commit(
        "J1",
        { "J1.txt": "J1" },
        { name: "Jane Roe", email: "jane@fixture.test" },
      );
      await h.sync();

      const result = await scene.run({ now: new Date("2026-03-01T00:00:00Z") });
      expect(result.cleanup).toEqual([
        expect.objectContaining({ branchName: "old/jane", lastAuthor: "Jane Roe" }),
      ]);
    }),
  );
});
