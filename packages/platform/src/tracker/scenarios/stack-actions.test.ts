import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo, startFakeHttpServer } from "../__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "../__fixtures__/index.js";
import type { Action, ActionPlan, Repository, StackNode } from "@jarvis/core/tracker";

import { createMemorySecretStore } from "../accounts/secret-store.js";
import { ConflictError } from "@jarvis/core/tracker";
import { runGit } from "../git/run.js";
import { mirrorPath } from "../mirror/mirror-git.js";
import { setRepositoryEnabled } from "../settings/repositories.js";
import { openDatabase } from "../store/database.js";
import { TrackerService } from "../tracker-service.js";
import {
  createFakeGitHubRepository,
  type FakeGitHubRepository,
  type FakeNewPull,
} from "../__fixtures__/fake-github-repository.js";
import { workProfile } from "../__fixtures__/test-database.js";

// Spec 020 step 3: merge next in stack and rebase stack child (docs/05 "Merge next in stack",
// "Force-push guard"; docs/04 §6; docs/07 flows C and G). Real git on a fixture repo with a local
// bare remote, GitHub from a fake server: no network, nothing real is merged or pushed.

const CASE_TIMEOUT = 120_000;
const TOKEN = "ghp_stackActionsToken12345678901234";
const NOW = new Date("2026-01-10T12:00:00.000Z");
const PULL_TIME = "2026-01-05T00:00:00Z";
const CHANGED_TIME = "2026-01-07T00:00:00Z";
const ENVIRONMENTS = [
  { environment: "dev", branch: "dev" },
  { environment: "uat", branch: "uat" },
  { environment: "master", branch: "master" },
];

const MERGE = "merge-stack-next";
const REBASE = "rebase-stack-child";
const AGENT = { type: "agent", name: "claude" } as const;
const JANE = { name: "Jane Doe", email: "jane@company.example" };
const TOM = { name: "Tom Mate", email: "tom@company.example" };

type Tip =
  | "m0"
  | "d1"
  | "fm1"
  | "a1"
  | "a2"
  | "b1"
  | "b2Teammate"
  | "side"
  | "bMerge"
  | "squash"
  | "mainClash"
  | "mergeA"
  | "fm2"
  | "a1Moved"
  | "a2Moved"
  | "a2Amended"
  | "ownUnder"
  | "bOverOwn"
  | "c1"
  | "a3"
  | "squash3"
  | "a2Prime"
  | "squashPrime";

describe("stack actions: merge next and rebase child", { timeout: CASE_TIMEOUT }, () => {
  let fixture: FixtureRepo;
  const tips = {} as Record<Tip, string>;
  let workspace: string;
  let dataDirectory: string;
  let server: FakeHttpServer;
  let github: FakeGitHubRepository;
  let service: TrackerService;
  let backend: Repository;
  let featureId: string;
  let profileId: string;

  const remote = (name = "backend") => join(workspace, "remotes", `acme-${name}.git`);
  const remoteGit = (args: readonly string[]) => runGit([`--git-dir=${remote()}`, ...args]);
  const remoteTip = (branch: string) => remoteGit(["rev-parse", `refs/heads/${branch}`]);
  const setRemoteBranch = (branch: string, sha: string) =>
    remoteGit(["update-ref", `refs/heads/${branch}`, sha]);

  const pull = (input: Omit<FakeNewPull, "updatedAt"> & { updatedAt?: string }): FakeNewPull => ({
    createdAt: PULL_TIME,
    updatedAt: PULL_TIME,
    authorLogin: "jane-work",
    ...input,
  });

  const sync = async () => {
    expect((await service.syncRepository(backend.id)).outcome).toBe("synced");
  };

  const stackTree = async () => {
    const [tree] = (await service.getFeatureStatus(featureId)).stackTrees;
    if (tree === undefined) {
      throw new Error("No stack tree");
    }
    return tree;
  };

  const nodeOf = async (branch: string): Promise<StackNode | undefined> =>
    (await stackTree()).nodes.find((each) => each.branchName === branch);

  /** Confirms as the user and waits for the run to end. */
  const run = async (made: ActionPlan): Promise<Action> => {
    const started = await service.confirmPlan(made.planId, { by: "user" });
    await service.waitForRunningActions();
    return service.getAction(started.actionId);
  };

  const mergeRequests = () =>
    github.requests.filter(({ method, path }) => method === "PUT" && path.endsWith("/merge"));

  const worktreeEntries = async () =>
    readdir(join(dataDirectory, "worktrees")).catch(() => [] as string[]);

  const mirrorWorktrees = async () => {
    const output = await runGit([
      `--git-dir=${mirrorPath(join(dataDirectory, "mirrors"), backend.id)}`,
      "worktree",
      "list",
      "--porcelain",
    ]);
    return output.split("\n").filter((line) => line.startsWith("worktree "));
  };

  /** feat-a's PR #2 merged into feat-main by hand, with `mergeCommit` now on feat-main's line. */
  const mergeFeatAByHand = async (mergeCommit: string, featMainTip = mergeCommit) => {
    await setRemoteBranch("feat-main", featMainTip);
    github.setPull(
      pull({
        number: 2,
        state: "closed",
        mergedAt: CHANGED_TIME,
        closedAt: CHANGED_TIME,
        updatedAt: CHANGED_TIME,
        mergeCommitSha: mergeCommit,
      }),
    );
    await sync();
  };

  /** feat-b moved to `sha` on the remote, with its PR following it. */
  const moveFeatB = async (sha: string) => {
    await setRemoteBranch("feat-b", sha);
    github.setPull(pull({ number: 3, headSha: sha, updatedAt: CHANGED_TIME }));
  };

  const planMerge = (requestedBy?: Parameters<TrackerService["planAction"]>[2]) =>
    service.planAction(MERGE, { feature: featureId }, requestedBy);

  const planRebase = (requestedBy?: Parameters<TrackerService["planAction"]>[2]) =>
    service.planAction(
      REBASE,
      { feature: featureId, repository: "backend", branch: "feat-b" },
      requestedBy,
    );

  beforeAll(async () => {
    const b = await createFixtureRepo();
    fixture = b;
    tips.m0 = await b.commit("initial", { "README.md": "hello\n" }, JANE);
    await b.branch("dev");
    tips.d1 = await b.commit("Dev work", { "dev.txt": "dev\n" }, JANE);
    await b.checkout("master");
    await b.branch("uat");
    await b.checkout("dev");
    // Flow C: feat-main from dev, feat-a on it, feat-b on feat-a.
    await b.branch("feat-main");
    tips.fm1 = await b.commit("Feature main", { "main.txt": "main\n" }, JANE);
    await b.branch("feat-a");
    tips.a1 = await b.commit("Feature a one", { "a.txt": "a\n" }, JANE);
    tips.a2 = await b.commit("Feature a two", { "a2.txt": "a2\n" }, JANE);
    await b.branch("feat-b");
    tips.b1 = await b.commit("Feature b", { "b.txt": "b\n" }, JANE);
    // Later states, reachable through tags only so they are never tracked branches.
    const tagAt = async (name: string) => b.git(["tag", name]);
    const detachAt = async (sha: string) => b.git(["switch", "--quiet", "--detach", sha]);
    // Flow G: a teammate's commit on top of feat-b.
    await detachAt(tips.b1);
    tips.b2Teammate = await b.commit("Teammate work on b", { "b-tom.txt": "tom\n" }, TOM);
    await tagAt("teammate-b2");
    // feat-b with a merge in it.
    await detachAt(tips.a2);
    tips.side = await b.commit("Side work", { "side.txt": "side\n" }, JANE);
    await tagAt("side");
    await detachAt(tips.b1);
    await b.git(["merge", "--quiet", "--no-ff", "-m", "Merge side", tips.side]);
    tips.bMerge = await b.git(["rev-parse", "HEAD"]);
    await tagAt("b-merge");
    // feat-a squashed into feat-main, then feat-main touching feat-b's file.
    await detachAt(tips.fm1);
    tips.squash = await b.commit("Feature a (#2)", { "a.txt": "a\n", "a2.txt": "a2\n" }, JANE);
    await tagAt("squash-a");
    tips.mainClash = await b.commit("Main touches b", { "b.txt": "main\n" }, JANE);
    await tagAt("main-clash");
    // feat-a merged into feat-main with a merge commit.
    await detachAt(tips.fm1);
    await b.git(["merge", "--quiet", "--no-ff", "-m", "Merge feat-a (#2)", tips.a2]);
    tips.mergeA = await b.git(["rev-parse", "HEAD"]);
    await tagAt("merge-a");
    // feat-main moves on and feat-a is rebased onto it: feat-a rewritten.
    await detachAt(tips.fm1);
    tips.fm2 = await b.commit("Feature main more", { "main2.txt": "more\n" }, JANE);
    await tagAt("main-2");
    tips.a1Moved = await b.cherryPick(tips.a1);
    tips.a2Moved = await b.cherryPick(tips.a2);
    await tagAt("a-moved");
    // feat-a rewritten with its second commit amended: same author and date, other content.
    const a2Date = await b.git(["log", "-1", "--format=%ad", "--date=raw", tips.a2]);
    await detachAt(tips.a1Moved);
    await writeFile(join(b.dir, "a2.txt"), "a2 amended\n");
    await b.git(["add", "--all"]);
    await b.git([
      "commit",
      "--quiet",
      `--author=${JANE.name} <${JANE.email}>`,
      `--date=${a2Date}`,
      "-m",
      "Feature a two",
    ]);
    tips.a2Amended = await b.git(["rev-parse", "HEAD"]);
    await tagAt("a-amended");
    // feat-b with an own commit under its copy of feat-a's second commit.
    await detachAt(tips.a1);
    tips.ownUnder = await b.commit("Own work under a two", { "x.txt": "x\n" }, JANE);
    await b.cherryPick(tips.a2);
    tips.bOverOwn = await b.commit("Feature b over own work", { "b.txt": "b\n" }, JANE);
    await tagAt("b-over-own");
    // feat-a gains a commit after feat-b was cut, then all three are squashed into feat-main.
    await detachAt(tips.a2);
    tips.a3 = await b.commit("Feature a three", { "a3.txt": "a3\n" }, JANE);
    await tagAt("a-three");
    await detachAt(tips.fm1);
    tips.squash3 = await b.commit(
      "Feature a (#2)",
      { "a.txt": "a\n", "a2.txt": "a2\n", "a3.txt": "a3\n" },
      JANE,
    );
    await tagAt("squash-a3");
    // feat-a's second commit amended after feat-b was cut, then squashed.
    await detachAt(tips.a1);
    tips.a2Prime = await b.commit("Feature a two", { "a2.txt": "a2 again\n" }, JANE);
    await tagAt("a-two-prime");
    await detachAt(tips.fm1);
    tips.squashPrime = await b.commit(
      "Feature a (#2)",
      { "a.txt": "a\n", "a2.txt": "a2 again\n" },
      JANE,
    );
    await tagAt("squash-a-prime");
    // feat-c: a sibling of feat-b on feat-a.
    await detachAt(tips.a2);
    tips.c1 = await b.commit("Feature c", { "c.txt": "c\n" }, JANE);
    await tagAt("c-one");
    await b.checkout("master");
  }, CASE_TIMEOUT);

  afterAll(async () => {
    await fixture.dispose();
  }, CASE_TIMEOUT);

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-stack-"));
    dataDirectory = join(workspace, "data");
    await mkdir(join(workspace, "remotes"));
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote()]);
    server = await startFakeHttpServer();
    github = await createFakeGitHubRepository("acme", "backend", server);
    github.setPull(
      pull({ number: 1, title: "Feature main", headRef: "feat-main", headSha: tips.fm1 }),
    );
    github.setPull(
      pull({
        number: 2,
        title: "Feature a",
        headRef: "feat-a",
        headSha: tips.a2,
        baseRef: "feat-main",
      }),
    );
    github.setPull(
      pull({
        number: 3,
        title: "Feature b",
        headRef: "feat-b",
        headSha: tips.b1,
        baseRef: "feat-a",
      }),
    );
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore: createMemorySecretStore(),
      githubBaseUrl: server.url,
      testing: { mirrorRemoteUrl: ({ name }) => remote(name), now: () => NOW },
    });
    const profile = await service.addAccountProfile({ ...workProfile, tokenSource: "keychain" });
    await service.setProfileToken(profile.id, TOKEN);
    profileId = profile.id;
    const added = await service.addRepository({
      owner: "acme",
      name: "backend",
      label: "backend",
      accountProfileId: profile.id,
    });
    backend = await service.setRepositoryEnvironments(added.id, ENVIRONMENTS);
    // Enabling goes through an access check, which needs ssh; set it through a second connection.
    const database = openDatabase(dataDirectory);
    try {
      setRepositoryEnabled(database, backend.id, true);
    } finally {
      database.close();
    }
    await sync();
    const [feature] = (await service.findFeature("backend:feat-b")).features;
    if (feature === undefined) {
      throw new Error("feat-b has no feature");
    }
    featureId = feature.id;
  }, CASE_TIMEOUT);

  afterEach(async () => {
    // rm runs even when beforeEach failed before the service existed.
    try {
      await service?.waitForRunningActions();
      service?.close();
      await server?.close();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  }, CASE_TIMEOUT);

  describe("merge next", () => {
    it("C: merges leaf-first, one plan per node, and the stack view moves on without a sync", async () => {
      const before = await stackTree();
      expect(before.mainBranches).toEqual(["feat-main"]);
      expect(before.mergeOrder).toEqual(["feat-b", "feat-a"]);
      expect(before.nextMergeable).toBe("feat-b");

      const first = await planMerge();

      expect(first.steps).toEqual([
        expect.objectContaining({ kind: "merge-pr", repositoryId: backend.id, branch: "feat-b" }),
      ]);
      expect(first.steps[0]?.detail).toMatch(
        /merge PR #3 feat-b → feat-a with a merge commit, pinned to its head [0-9a-f]{12}/u,
      );
      expect(first.guard).toEqual([]);
      expect(first.preconditions).toEqual(
        expect.arrayContaining([
          { repositoryId: backend.id, branch: "feat-b", sha: tips.b1 },
          { repositoryId: backend.id, branch: "feat-a", sha: tips.a2 },
        ]),
      );

      const merged = await run(first);

      expect(merged).toMatchObject({ state: "succeeded", prePushShas: [] });
      expect(github.mergedPulls).toEqual([
        expect.objectContaining({ number: 3, sha: tips.b1, mergeMethod: "merge" }),
      ]);
      expect(merged.outcome?.details[0]).toMatch(
        /merged PR #3 feat-b → feat-a with a merge commit/u,
      );
      // Stored at once: the next node is feat-a, with no sync in between.
      const moved = await stackTree();
      expect((await nodeOf("feat-b"))?.merged).toEqual({
        by: "pull-request",
        pullRequestNumber: 3,
      });
      expect(moved.mergeOrder).toEqual(["feat-a"]);
      expect(moved.nextMergeable).toBe("feat-a");

      // Never chained: the second merge is its own plan.
      const second = await planMerge();
      expect(second.steps).toEqual([
        expect.objectContaining({ kind: "merge-pr", branch: "feat-a" }),
      ]);
      expect((await run(second)).state).toBe("succeeded");

      expect(github.mergedPulls.map(({ number }) => number)).toEqual([3, 2]);
      expect((await stackTree()).mergeOrder).toEqual([]);
      await expect(planMerge()).rejects.toThrow(/every node of the stack is merged/u);
      // Nothing deleted: both branches are still on the remote.
      expect(await remoteTip("feat-b")).toBe(tips.b1);
      expect(await remoteTip("feat-a")).toBe(tips.a2);
    });

    const reasons: Array<[string, () => void, RegExp]> = [
      [
        "a draft",
        () => {
          github.setPull(
            pull({ number: 3, draft: true, mergeableState: "draft", updatedAt: CHANGED_TIME }),
          );
        },
        /feat-b: PR #3 is a draft\. feat-a: its child feat-b isn't merged yet/u,
      ],
      [
        "a conflict",
        () => {
          github.setPull(
            pull({ number: 3, mergeable: false, mergeableState: "dirty", updatedAt: CHANGED_TIME }),
          );
        },
        /feat-b: PR #3 conflicts with its base/u,
      ],
      [
        "failing required checks",
        () => {
          github.setPull(pull({ number: 3, mergeableState: "blocked", updatedAt: CHANGED_TIME }));
          github.setCheckRuns(tips.b1, [
            { name: "ci", status: "completed", conclusion: "failure" },
          ]);
          github.setReviews(3, [
            { user: { login: "bob" }, state: "APPROVED", submitted_at: CHANGED_TIME },
          ]);
        },
        /feat-b: PR #3's required checks are failing\./u,
      ],
      [
        "missing reviews",
        () => {
          github.setPull(pull({ number: 3, mergeableState: "blocked", updatedAt: CHANGED_TIME }));
          github.setCheckRuns(tips.b1, [
            { name: "ci", status: "completed", conclusion: "success" },
          ]);
        },
        /feat-b: PR #3 isn't approved yet\./u,
      ],
      [
        "a head behind its base",
        () => {
          github.setPull(pull({ number: 3, mergeableState: "behind", updatedAt: CHANGED_TIME }));
        },
        /feat-b: PR #3 is behind its base/u,
      ],
    ];

    it.each(reasons)("refuses with the reason when the next node is %s", async (_, set, reason) => {
      set();
      await sync();

      const refused = planMerge();

      await expect(refused).rejects.toBeInstanceOf(ConflictError);
      await expect(refused).rejects.toThrow(reason);
      await expect(refused).rejects.toThrow(
        /^Nothing to merge next in F-\d+\. Not merged: backend: nothing can merge next\./u,
      );
      expect(mergeRequests()).toEqual([]);
    });

    it("refuses a node whose parent was squashed: it needs a rebase first", async () => {
      await mergeFeatAByHand(tips.squash);

      await expect(planMerge()).rejects.toThrow(
        /feat-b: it needs a rebase: its parent's PR #2 was squashed/u,
      );
    });

    it("retargets a PR into a node merged by hand in its own plan, and merges in the next once judged", async () => {
      await mergeFeatAByHand(tips.mergeA);
      expect((await nodeOf("feat-a"))?.merged).toEqual({
        by: "pull-request",
        pullRequestNumber: 2,
      });
      expect((await stackTree()).nextMergeable).toBeNull();

      const made = await planMerge();

      expect(made.steps.map(({ kind }) => kind)).toEqual(["retarget-pr", "note"]);
      expect(made.steps[0]?.detail).toMatch(/retarget PR #3 from `feat-a` to `feat-main`/u);
      expect(made.steps[1]?.detail).toMatch(/nothing is merged now: .*then plan merge next again/u);

      const action = await run(made);

      expect(action.state).toBe("succeeded");
      expect(action.outcome?.summary).toMatch(
        /Retargeted the next PR .*; plan merge next again\./u,
      );
      expect(github.retargetedPulls).toEqual([{ number: 3, from: "feat-a", to: "feat-main" }]);
      expect(mergeRequests()).toEqual([]);
      // Stored at once, with GitHub's verdict against the new base still unknown.
      await expect(planMerge()).rejects.toThrow(
        /GitHub hadn't worked out whether PR #3 can merge/u,
      );

      // GitHub has judged it against feat-main; after the fake's retarget, which stamps the clock.
      const judgedAt = new Date(Date.now() + 60_000).toISOString();
      github.setPull(
        pull({ number: 3, mergeable: true, mergeableState: "clean", updatedAt: judgedAt }),
      );
      await sync();
      const merge = await planMerge();

      expect(merge.steps).toEqual([
        expect.objectContaining({ kind: "merge-pr", branch: "feat-b" }),
      ]);
      expect(merge.steps[0]?.detail).toMatch(/merge PR #3 feat-b → feat-main/u);
      expect((await run(merge)).state).toBe("succeeded");
      expect(github.mergedPulls).toEqual([expect.objectContaining({ number: 3, sha: tips.b1 })]);
    });

    it("skips a retarget GitHub already made, as a repo with auto-delete does", async () => {
      await mergeFeatAByHand(tips.mergeA);
      const made = await planMerge();
      github.setPull(pull({ number: 3, baseRef: "feat-main", updatedAt: CHANGED_TIME }));

      const action = await run(made);

      expect(action.state).toBe("succeeded");
      expect(github.retargetedPulls).toEqual([]);
      expect(action.outcome?.details).toEqual([
        "backend: PR #3 already targets feat-main; no retarget needed. Next, plan merge next again.",
      ]);
      expect(mergeRequests()).toEqual([]);
    });

    it("a retarget with an unknown outcome is not sent again, and one GitHub refuses fails", async () => {
      await mergeFeatAByHand(tips.mergeA);
      github.failNextRetarget("server-error");

      const unknown = await run(await planMerge());

      expect(unknown.state).toBe("failed");
      expect(unknown.outcome?.details).toEqual([
        "backend: unknown: GitHub didn't confirm retargeting PR #3 to feat-main, and it doesn't read as retargeted now. It was not sent again; check its base on GitHub before trying again.",
      ]);
      expect(github.requests.filter(({ method }) => method === "PATCH")).toHaveLength(1);

      github.failNextRetarget("invalid");
      const refused = await run(await planMerge());

      expect(refused.state).toBe("failed");
      expect(refused.outcome?.details[0]).toMatch(
        /^backend: not retargeted: retargeting PR #3 to feat-main failed: /u,
      );
      expect(github.retargetedPulls).toEqual([]);
    });

    it("refuses a retarget when the parent's merge method is unknown", async () => {
      // The merge commit isn't in the mirror, so the sync can't guess the method.
      await mergeFeatAByHand("d".repeat(40), tips.mergeA);

      await expect(planMerge()).rejects.toThrow(
        /feat-b: can't tell how feat-a merged; sync or rebase first/u,
      );
    });

    it("refuses a PR on its grandparent while its parent is open", async () => {
      await service.link("backend:feat-b", featureId, "stack", { parent: "feat-a" });
      github.setPull(pull({ number: 3, baseRef: "feat-main", updatedAt: CHANGED_TIME }));
      await sync();

      await expect(planMerge()).rejects.toThrow(
        /feat-b: PR #3 targets feat-main but its parent feat-a isn't merged/u,
      );
    });

    it("refuses at run time when the parent merged after the plan, sending nothing", async () => {
      const made = await planMerge();
      github.setPull(
        pull({
          number: 2,
          state: "closed",
          mergedAt: CHANGED_TIME,
          closedAt: CHANGED_TIME,
          updatedAt: CHANGED_TIME,
          mergeCommitSha: tips.mergeA,
        }),
      );

      const action = await run(made);

      expect(action.state).toBe("failed");
      expect(action.outcome?.details[0]).toBe(
        "backend: not merged: feat-a's PR #2 is merged now; nothing was sent. Sync and plan again.",
      );
      expect(mergeRequests()).toEqual([]);
    });

    it("refuses at run time when the base moved to an unrelated branch", async () => {
      const made = await planMerge();
      github.setPull(pull({ number: 3, baseRef: "dev", updatedAt: CHANGED_TIME }));

      const action = await run(made);

      expect(action.state).toBe("failed");
      expect(action.error).toMatch(/PR #3's base moved from feat-a to dev since the plan/u);
      expect(mergeRequests()).toEqual([]);
    });

    it("refuses to merge in a repo that deletes merged branches", async () => {
      github.settings.delete_branch_on_merge = true;
      await sync();

      await expect(planMerge()).rejects.toThrow(
        /backend: this repo deletes merged branches automatically; merging from the tracker would delete feat-b on GitHub; merge it on GitHub instead\./u,
      );
    });

    it("warns when the repo disallows merge commits, and merges with its method", async () => {
      github.settings.allow_merge_commit = false;
      await sync();

      const made = await planMerge();

      expect(made.steps).toContainEqual(
        expect.objectContaining({
          kind: "note",
          note: "warning",
          detail: "backend: this repo disallows merge commits; squash will be used.",
        }),
      );
      expect((await run(made)).state).toBe("succeeded");
      expect(github.mergedPulls).toEqual([expect.objectContaining({ mergeMethod: "squash" })]);
    });

    it("names the nodes skipped earlier in merge order, and why", async () => {
      await setRemoteBranch("feat-c", tips.c1);
      github.setPull(pull({ number: 4, headRef: "feat-c", headSha: tips.c1, baseRef: "feat-a" }));
      github.setPull(
        pull({ number: 3, draft: true, mergeableState: "draft", updatedAt: CHANGED_TIME }),
      );
      await sync();

      const made = await planMerge();

      expect(made.steps.map(({ kind }) => kind)).toEqual(["note", "merge-pr"]);
      expect(made.steps[0]).toMatchObject({
        note: "reason",
        detail: "backend: skipped earlier in merge order: feat-b: PR #3 is a draft.",
      });
      expect(made.steps[1]).toMatchObject({ branch: "feat-c" });
    });

    it("a multi-repo feature merges in one repo and says why not in the other", async () => {
      await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote("portal")]);
      const portalGitHub = await createFakeGitHubRepository("acme", "portal", server);
      portalGitHub.setPull(
        pull({ number: 1, headRef: "feat-main", headSha: tips.fm1, baseRef: "dev" }),
      );
      portalGitHub.setPull(
        pull({ number: 2, headRef: "feat-a", headSha: tips.a2, baseRef: "feat-main" }),
      );
      portalGitHub.setPull(
        pull({
          number: 3,
          headRef: "feat-b",
          headSha: tips.b1,
          baseRef: "feat-a",
          draft: true,
          mergeableState: "draft",
        }),
      );
      const added = await service.addRepository({
        owner: "acme",
        name: "portal",
        label: "portal",
        accountProfileId: profileId,
      });
      const portal = await service.setRepositoryEnvironments(added.id, ENVIRONMENTS);
      const database = openDatabase(dataDirectory);
      try {
        setRepositoryEnabled(database, portal.id, true);
      } finally {
        database.close();
      }
      expect((await service.syncRepository(portal.id)).outcome).toBe("synced");
      await service.link("portal:feat-main", featureId, "main");
      await service.link("portal:feat-a", featureId, "stack", { parent: "feat-main" });
      await service.link("portal:feat-b", featureId, "stack", { parent: "feat-a" });

      const made = await planMerge();

      expect(made.steps).toEqual([
        expect.objectContaining({
          kind: "note",
          note: "not-sent",
          detail: expect.stringMatching(
            /^Not merged: portal: nothing can merge next\. feat-b: PR #3 is a draft/u,
          ) as unknown,
        }),
        expect.objectContaining({ kind: "merge-pr", repositoryId: backend.id }),
      ]);
      expect((await run(made)).state).toBe("succeeded");
      expect(github.mergedPulls).toEqual([expect.objectContaining({ number: 3 })]);
      expect(portalGitHub.mergedPulls).toEqual([]);
    });

    it("refuses at run time when the head moved after the plan, merging nothing", async () => {
      const made = await planMerge();
      github.setPull(pull({ number: 3, headSha: "c".repeat(40), updatedAt: CHANGED_TIME }));

      const action = await run(made);

      expect(action.state).toBe("failed");
      expect(action.error).toMatch(/PR #3's head moved from [0-9a-f]{12} to cccccccccccc/u);
      expect(mergeRequests()).toEqual([]);
      expect(github.mergedPulls).toEqual([]);
    });

    it("reports GitHub refusing the merge in fixed words", async () => {
      const made = await planMerge();
      github.failNextMerge("checks");

      const action = await run(made);

      expect(action.state).toBe("failed");
      expect(action.outcome?.details).toEqual([
        "backend: not merged: GitHub refused to merge PR #3: required checks haven't passed.",
      ]);
    });

    it("an outcome-unknown merge found merged on re-read succeeds, sent once", async () => {
      const made = await planMerge();
      // GitHub merges, then the answer is lost.
      github.beforeRequest(/\/pulls\/3\/merge$/u, () => {
        github.setPull(
          pull({
            number: 3,
            state: "closed",
            mergedAt: CHANGED_TIME,
            closedAt: CHANGED_TIME,
            updatedAt: CHANGED_TIME,
            mergeCommitSha: "e".repeat(40),
          }),
        );
      });
      github.failOn(/\/pulls\/3\/merge$/u, { status: 502, body: { message: "Server Error" } });

      const action = await run(made);

      expect(action.state).toBe("succeeded");
      expect(action.outcome?.details[0]).toMatch(
        /merged PR #3 feat-b → feat-a \(eeeeeeeeeeee\); GitHub's answer was unclear, and reading the PR again shows it merged/u,
      );
      expect(mergeRequests()).toHaveLength(1);
      expect((await nodeOf("feat-b"))?.merged).toEqual({
        by: "pull-request",
        pullRequestNumber: 3,
      });
    });

    it("an outcome-unknown merge not merged on re-read fails as unknown, sent once", async () => {
      const made = await planMerge();
      github.failOn(/\/pulls\/3\/merge$/u, { status: 502, body: { message: "Server Error" } });

      const action = await run(made);

      expect(action.state).toBe("failed");
      expect(action.outcome?.details).toEqual([
        "backend: unknown: GitHub didn't confirm the merge of PR #3, and it doesn't read as merged now. It was not sent again; check GitHub before trying again.",
      ]);
      expect(mergeRequests()).toHaveLength(1);
    });

    it("an agent's merge under user approval waits for the user", async () => {
      const made = await planMerge(AGENT);

      const waiting = await service.confirmPlan(made.planId, { by: "agent", agentName: "claude" });

      expect(waiting.state).toBe("awaiting-approval");
      await service.waitForRunningActions();
      expect(mergeRequests()).toEqual([]);

      await service.approveAction(waiting.actionId);
      await service.waitForRunningActions();

      expect((await service.getAction(waiting.actionId)).state).toBe("succeeded");
      expect(github.mergedPulls).toEqual([expect.objectContaining({ number: 3 })]);
    });
  });

  describe("rebase child", () => {
    it("C after a squash: flags the child, rebases it onto the base, pushes with a lease and clears the flag", async () => {
      await mergeFeatAByHand(tips.squash);
      expect((await nodeOf("feat-b"))?.needsRebase).toEqual({
        reason: "parent-squashed",
        pullRequestNumber: 2,
      });

      const made = await planRebase();

      expect(made.refused).toBe(false);
      expect(made.needsGuardOverride).toBe(false);
      expect(made.guard).toEqual([
        expect.objectContaining({ branch: "feat-b", verdict: "allowed", leaseSha: tips.b1 }),
      ]);
      expect(made.steps.map(({ kind }) => kind)).toEqual([
        "note",
        "rebase",
        "push",
        "note",
        "note",
      ]);
      expect(made.steps[4]?.detail).toBe(
        'backend: PR #3 still targets feat-a; the next "Merge next" retargets it to feat-main.',
      );
      const rebase = made.steps[1]?.detail ?? "";
      expect(rebase).toMatch(/rebase feat-b onto feat-main at [0-9a-f]{12} in a private worktree/u);
      expect(rebase).toContain(`replaying 1 commit above ${tips.a2.slice(0, 12)}`);
      expect(rebase).toContain(`${tips.b1.slice(0, 12)} Feature b`);
      // The old parent commits the squash holds are listed as left out.
      expect(rebase).toContain(`${tips.a2.slice(0, 12)} Feature a two`);
      expect(rebase).toContain(`${tips.a1.slice(0, 12)} Feature a one`);
      expect(made.steps[2]).toMatchObject({ kind: "push", leaseSha: tips.b1 });

      const action = await run(made);

      expect(action.state).toBe("succeeded");
      const pushed = await remoteTip("feat-b");
      expect(pushed).not.toBe(tips.b1);
      expect(await remoteGit(["rev-parse", `${pushed}^`])).toBe(tips.squash);
      expect(action.prePushShas).toEqual([
        { repositoryId: backend.id, branch: "feat-b", sha: tips.b1 },
      ]);
      expect(action.outcome?.details[0]).toContain(`Its old head was ${tips.b1}`);
      const logged = (await service.listActivity()).filter(
        (entry) => entry.actionId === action.actionId && entry.toState === "succeeded",
      );
      expect(logged).toEqual([
        expect.objectContaining({
          prePushShas: [{ repositoryId: backend.id, branch: "feat-b", sha: tips.b1 }],
        }),
      ]);
      // Tracked at once: the flag clears with no sync.
      expect((await nodeOf("feat-b"))?.needsRebase).toBeNull();
      expect(await worktreeEntries()).toEqual([]);
      expect(await mirrorWorktrees()).toHaveLength(1);
      // As the note said: merge next now retargets the PR off the squashed parent.
      const next = await planMerge();
      expect(next.steps[0]?.detail).toMatch(/retarget PR #3 from `feat-a` to `feat-main`/u);
    });

    /** feat-a at `head`, squash-merged by PR #2 as `squash`, which feat-main now holds. */
    const squashFeatAAt = async (head: string, squash: string) => {
      await setRemoteBranch("feat-a", head);
      await setRemoteBranch("feat-main", squash);
      github.setPull(
        pull({
          number: 2,
          headSha: head,
          state: "closed",
          mergedAt: CHANGED_TIME,
          closedAt: CHANGED_TIME,
          updatedAt: CHANGED_TIME,
          mergeCommitSha: squash,
        }),
      );
      await sync();
    };

    it("a child cut before the parent’s last commit: flagged, rebased past what it holds, then retargeted", async () => {
      await squashFeatAAt(tips.a3, tips.squash3);
      expect((await nodeOf("feat-b"))?.needsRebase).toEqual({
        reason: "parent-squashed",
        pullRequestNumber: 2,
      });
      // Retargeting it now would bring a1 and a2 into feat-main a second time.
      await expect(planMerge()).rejects.toThrow(
        /feat-b: it needs a rebase: its parent's PR #2 was squashed/u,
      );

      const made = await planRebase();

      const rebase = made.steps[1]?.detail ?? "";
      expect(rebase).toContain(`replaying 1 commit above ${tips.a2.slice(0, 12)}`);
      expect(rebase).toContain(
        `Left out, as feat-main holds them in another form: ${tips.a1.slice(0, 12)} Feature a one; ${tips.a2.slice(0, 12)} Feature a two.`,
      );
      expect(rebase).not.toContain("Feature a three");
      expect((await run(made)).state).toBe("succeeded");
      const pushed = await remoteTip("feat-b");
      expect(await remoteGit(["rev-parse", `${pushed}^`])).toBe(tips.squash3);
      expect((await nodeOf("feat-b"))?.needsRebase).toBeNull();

      const next = await planMerge();
      expect(next.steps[0]?.detail).toMatch(/retarget PR #3 from `feat-a` to `feat-main`/u);
    });

    it("an amended parent commit, squashed: the child is flagged and nothing can merge it twice", async () => {
      await squashFeatAAt(tips.a2Prime, tips.squashPrime);

      expect((await nodeOf("feat-b"))?.needsRebase).toEqual({
        reason: "parent-squashed",
        pullRequestNumber: 2,
      });
      await expect(planMerge()).rejects.toThrow(/feat-b: it needs a rebase/u);
      expect(github.requests.filter(({ method }) => method !== "GET")).toEqual([]);
    });

    it("refuses a squash whose merge commit isn't on the base", async () => {
      await mergeFeatAByHand(tips.b1, tips.squash);
      expect((await nodeOf("feat-b"))?.needsRebase).toMatchObject({ reason: "parent-squashed" });

      await expect(planRebase()).rejects.toThrow(
        /backend: feat-main doesn't hold PR #2's merge commit [0-9a-f]{12}; sync and plan again\./u,
      );
    });

    it("fails on the lease when the remote moved after the plan, pushing nothing", async () => {
      await mergeFeatAByHand(tips.squash);
      const made = await planRebase();
      await setRemoteBranch("feat-b", tips.b2Teammate);

      const action = await run(made);

      expect(action.state).toBe("failed");
      expect(action.outcome?.details).toEqual([
        "backend: failed: feat-b moved on the remote since the plan was made; nothing was pushed. Sync and make a new plan.",
      ]);
      expect(await remoteTip("feat-b")).toBe(tips.b2Teammate);
      expect(await worktreeEntries()).toEqual([]);
    });

    /** feat-main moved on and feat-a rewritten to `featATip`, then synced. */
    const rewriteFeatA = async (featATip: string) => {
      await setRemoteBranch("feat-main", tips.fm2);
      await setRemoteBranch("feat-a", featATip);
      github.setPull(pull({ number: 2, headSha: featATip, updatedAt: CHANGED_TIME }));
      await sync();
      expect((await nodeOf("feat-b"))?.needsRebase).toMatchObject({ reason: "parent-moved" });
    };

    it("parent-moved: refuses an own commit under the old parent tip", async () => {
      await moveFeatB(tips.bOverOwn);
      await rewriteFeatA(tips.a2Moved);

      await expect(planRebase()).rejects.toThrow(
        new RegExp(
          `feat-b can't be rebased: commits of its own sit among the old parent commits \\(${tips.ownUnder.slice(0, 12)}\\)`,
          "u",
        ),
      );
    });

    it("parent-moved: refuses a parent commit the parent since amended", async () => {
      await rewriteFeatA(tips.a2Amended);

      await expect(planRebase()).rejects.toThrow(
        new RegExp(
          `feat-b can't be rebased: it holds parent commits the parent since amended \\(${tips.a2.slice(0, 12)}\\)`,
          "u",
        ),
      );
    });

    it("parent-moved: refuses when the parent moved since its last tracking", async () => {
      await rewriteFeatA(tips.a2Moved);
      // Fetched but not tracked: the mirror is ahead of what the tracker read.
      await setRemoteBranch("feat-a", tips.a1Moved);
      await service.syncRepositoryMirror(backend.id);
      expect((await nodeOf("feat-b"))?.unreadable).toEqual({
        branchName: "feat-a",
        detail: "head-moved",
      });

      await expect(planRebase()).rejects.toThrow(
        "backend: feat-a's change set couldn't be read (head-moved); sync and plan again.",
      );
    });

    it("refuses the default branch, which counts as protected", async () => {
      await mergeFeatAByHand(tips.squash);
      github.settings.default_branch = "feat-b";
      await sync();

      const made = await planRebase();

      expect(made.refused).toBe(true);
      expect(made.guard).toEqual([
        expect.objectContaining({ branch: "feat-b", refusals: ["protected-branch"] }),
      ]);
      await expect(service.confirmPlan(made.planId, { by: "user" })).rejects.toBeInstanceOf(
        ConflictError,
      );
      expect(await remoteTip("feat-b")).toBe(tips.b1);
    });

    it("parent-moved: rebases onto the rewritten parent, leaving the stale copies out", async () => {
      await setRemoteBranch("feat-main", tips.fm2);
      await setRemoteBranch("feat-a", tips.a2Moved);
      github.setPull(pull({ number: 2, headSha: tips.a2Moved, updatedAt: CHANGED_TIME }));
      await sync();
      expect((await nodeOf("feat-b"))?.needsRebase).toMatchObject({ reason: "parent-moved" });

      const made = await planRebase();

      expect(made.steps[1]?.detail).toMatch(/rebase feat-b onto feat-a at [0-9a-f]{12}/u);
      expect(made.steps[1]?.detail).toContain(`replaying 1 commit above ${tips.a2.slice(0, 12)}`);

      const action = await run(made);

      expect(action.state).toBe("succeeded");
      const pushed = await remoteTip("feat-b");
      expect(await remoteGit(["rev-parse", `${pushed}^`])).toBe(tips.a2Moved);
      expect((await nodeOf("feat-b"))?.needsRebase).toBeNull();
    });

    it("a rebase conflict stops cleanly: nothing pushed, files listed, worktree removed", async () => {
      await mergeFeatAByHand(tips.squash, tips.mainClash);
      const made = await planRebase();

      const action = await run(made);

      expect(action.state).toBe("failed");
      expect(action.outcome?.details).toEqual([
        "backend: stopped: rebasing feat-b onto feat-main conflicts in b.txt; nothing was pushed and the worktree was removed. Rebase it by hand.",
      ]);
      expect(await remoteTip("feat-b")).toBe(tips.b1);
      expect(await worktreeEntries()).toEqual([]);
      expect(await mirrorWorktrees()).toHaveLength(1);
    });

    it("G: a teammate's child waits for the user's override; approval alone is refused", async () => {
      await moveFeatB(tips.b2Teammate);
      await mergeFeatAByHand(tips.squash);

      const made = await planRebase(AGENT);

      expect(made.needsGuardOverride).toBe(true);
      expect(made.guard).toEqual([
        expect.objectContaining({
          branch: "feat-b",
          verdict: "teammate-branch",
          teammateAuthors: [TOM.email],
        }),
      ]);
      const waiting = await service.confirmPlan(made.planId, { by: "agent", agentName: "claude" });
      expect(waiting).toMatchObject({ state: "awaiting-approval", needsGuardOverride: true });
      await expect(service.approveAction(waiting.actionId)).rejects.toThrow(
        /only the force-push guard override can run it/u,
      );
      expect(await remoteTip("feat-b")).toBe(tips.b2Teammate);

      await service.overrideGuard(waiting.actionId);
      await service.waitForRunningActions();

      const action = await service.getAction(waiting.actionId);
      expect(action).toMatchObject({ state: "succeeded", approvedBy: "user" });
      expect(action.guardOverriddenAt).not.toBeNull();
      const pushed = await remoteTip("feat-b");
      expect(await remoteGit(["rev-list", "--count", `${tips.squash}..${pushed}`])).toBe("2");
    });

    it("refuses an environment branch, with no override", async () => {
      await mergeFeatAByHand(tips.squash);
      // uat mapped to the child, as a typo in the settings could.
      await service.setRepositoryEnvironments(backend.id, [
        { environment: "dev", branch: "dev" },
        { environment: "uat", branch: "feat-b" },
        { environment: "master", branch: "master" },
      ]);

      const made = await planRebase();

      expect(made.refused).toBe(true);
      expect(made.guard).toEqual([
        expect.objectContaining({
          branch: "feat-b",
          verdict: "refused",
          refusals: ["environment-branch"],
        }),
      ]);
      await expect(service.confirmPlan(made.planId, { by: "user" })).rejects.toBeInstanceOf(
        ConflictError,
      );
      expect(await remoteTip("feat-b")).toBe(tips.b1);
    });

    it("refuses a child holding a merge at plan time", async () => {
      await moveFeatB(tips.bMerge);
      await mergeFeatAByHand(tips.squash);

      await expect(planRebase()).rejects.toThrow(
        /feat-b holds 1 merge commit \([0-9a-f]{12} Merge side\), which a rebase would flatten/u,
      );
    });

    it("refuses a node that isn't flagged", async () => {
      await expect(planRebase()).rejects.toThrow(/feat-b isn't flagged for a rebase/u);
    });

    it("plans a rebase with the feature given as repo:branch, as the MCP tool sends it", async () => {
      await mergeFeatAByHand(tips.squash);

      const made = await service.planAction(
        REBASE,
        { feature: "backend:feat-b", repository: "backend", branch: "feat-b" },
        AGENT,
      );

      expect(made.target).toEqual({
        featureId,
        repositoryId: backend.id,
        branch: "feat-b",
      });
      expect(made.requestedBy).toEqual(AGENT);
      expect(made.steps.map(({ kind }) => kind)).toEqual([
        "note",
        "rebase",
        "push",
        "note",
        "note",
      ]);
      expect(made.guard).toEqual([
        expect.objectContaining({ branch: "feat-b", verdict: "allowed", leaseSha: tips.b1 }),
      ]);
    });

    it("refuses an abandoned node in plain words: its branch is gone", async () => {
      await mergeFeatAByHand(tips.squash);
      await remoteGit(["update-ref", "-d", "refs/heads/feat-b"]);
      github.setPull(
        pull({
          number: 3,
          title: "Feature b",
          headRef: "feat-b",
          headSha: tips.b1,
          baseRef: "feat-a",
          state: "closed",
          closedAt: CHANGED_TIME,
          updatedAt: CHANGED_TIME,
        }),
      );
      await sync();
      expect((await nodeOf("feat-b"))?.abandoned).toBe(true);

      await expect(planRebase()).rejects.toThrow(
        "backend: feat-b was deleted; there's nothing to rebase.",
      );
    });
  });
});
