import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo, startFakeHttpServer } from "../__fixtures__/index.js";
import type { FakeHttpServer, FixtureRepo } from "../__fixtures__/index.js";
import type { Action, ActionPlan, ActionTarget, Repository } from "@jarvis/core/tracker";

import { createMemorySecretStore } from "../accounts/secret-store.js";
import { actionWorktreeId } from "../actions/worktree-sweep.js";
import { ConflictError } from "@jarvis/core/tracker";
import { runGit } from "../git/run.js";
import { mirrorPath } from "../mirror/mirror-git.js";
import { unlinkManually } from "../settings/feature-members.js";
import { setRepositoryEnabled } from "../settings/repositories.js";
import { openDatabase } from "../store/database.js";
import { TrackerService } from "../tracker-service.js";
import {
  createFakeGitHubRepository,
  type FakeGitHubRepository,
  type FakeNewPull,
} from "../__fixtures__/fake-github-repository.js";
import { workProfile } from "../__fixtures__/test-database.js";

// Spec 018 step 3: send to environment (docs/05, docs/07 flows A, B, D, F, H; docs/08 acceptance
// A, B, D, H and multi-repo). Real git on fixture repos with local bare remotes, GitHub from a fake
// server: no network, nothing real is pushed or opened.

const CASE_TIMEOUT = 120_000;
const TOKEN = "ghp_sendToEnvironmentToken1234567890";
// Fixture commits are dated from 2026-01-01, so the PRs below fall inside the first-sync window.
const NOW = new Date("2026-01-10T12:00:00.000Z");
const PULL_TIME = "2026-01-05T00:00:00Z";
const MERGED_TIME = "2026-01-06T00:00:00Z";
const ENVIRONMENTS = [
  { environment: "dev", branch: "dev" },
  { environment: "uat", branch: "uat" },
  { environment: "master", branch: "master" },
];

const SEND = "send-to-environment";

type Tip =
  | "m0"
  | "d1"
  | "d2"
  | "u1"
  | "m1"
  | "fixX"
  | "featRes"
  | "featResMerge"
  | "hotfix"
  | "hotfixMerge"
  | "featB"
  | "direct"
  | "wallet"
  | "fixZ"
  | "fixZMerge"
  | "portalWallet"
  | "featQ"
  | "devTip";

/** A PR for the fake, its times defaulting to inside the first-sync window. */
interface PullInput extends Omit<FakeNewPull, "updatedAt"> {
  updatedAt?: string;
}

describe("send to environment", { timeout: CASE_TIMEOUT }, () => {
  let backendFixture: FixtureRepo;
  let portalFixture: FixtureRepo;
  const tips = {} as Record<Tip, string>;
  let workspace: string;
  let dataDirectory: string;
  let server: FakeHttpServer;
  let backendGitHub: FakeGitHubRepository;
  let portalGitHub: FakeGitHubRepository;
  let service: TrackerService;
  let backend: Repository;
  let portal: Repository;

  const remoteOf = (name: string) => join(workspace, "remotes", `acme-${name}.git`);
  const remoteGit = (name: string, args: readonly string[]) =>
    runGit([`--git-dir=${remoteOf(name)}`, ...args]);
  const remoteTip = async (name: string, branch: string): Promise<string | null> => {
    const output = await remoteGit(name, [
      "for-each-ref",
      "--format=%(objectname)",
      `refs/heads/${branch}`,
    ]);
    return output === "" ? null : output;
  };

  // The fake opens a PR at the head the remote has, as GitHub would.
  const refreshFakeBranches = async () => {
    const fakes = [
      ["backend", backendGitHub],
      ["portal", portalGitHub],
    ] as const;
    await Promise.all(
      fakes.map(async ([name, fake]) => {
        const output = await remoteGit(name, [
          "for-each-ref",
          "--format=%(refname:short) %(objectname)",
          "refs/heads",
        ]);
        fake.branches = Object.fromEntries(
          output
            .split("\n")
            .filter(Boolean)
            .map((line) => line.split(" ") as [string, string]),
        );
      }),
    );
  };

  const pull = (input: PullInput): FakeNewPull => ({
    createdAt: PULL_TIME,
    updatedAt: PULL_TIME,
    ...input,
  });

  const merged = (input: PullInput): FakeNewPull =>
    pull({
      state: "closed",
      mergedAt: MERGED_TIME,
      closedAt: MERGED_TIME,
      updatedAt: MERGED_TIME,
      ...input,
    });

  const featureOf = async (reference: string): Promise<string> => {
    const found = await service.findFeature(reference);
    const [feature] = found.features;
    if (feature === undefined) {
      throw new Error(`No feature for ${reference}`);
    }
    return feature.id;
  };

  const plan = (target: ActionTarget, requestedBy?: Parameters<TrackerService["planAction"]>[2]) =>
    service.planAction(SEND, target, requestedBy);

  /** Confirms as the user and waits for the run to end. */
  const run = async (made: ActionPlan): Promise<Action> => {
    const started = await service.confirmPlan(made.planId, { by: "user" });
    await service.waitForRunningActions();
    return service.getAction(started.actionId);
  };

  const unlinkCount = (branchName: string): number => {
    const database = openDatabase(dataDirectory);
    try {
      const row = database
        .prepare("SELECT count(*) AS total FROM manual_unlinks WHERE branch_name = ?")
        .get(branchName);
      return Number(row?.total);
    } finally {
      database.close();
    }
  };

  const worktreeEntries = async () =>
    readdir(join(dataDirectory, "worktrees")).catch(() => [] as string[]);

  const mirrorWorktrees = async (repository: Repository) => {
    const output = await runGit([
      `--git-dir=${mirrorPath(join(dataDirectory, "mirrors"), repository.id)}`,
      "worktree",
      "list",
      "--porcelain",
    ]);
    return output.split("\n").filter((line) => line.startsWith("worktree "));
  };

  const cell = async (featureId: string, environment: string, repository: Repository) => {
    const report = await service.getFeatureStatus(featureId);
    return report.status.environments
      .find((each) => each.environment === environment)
      ?.repositories.find((each) => each.repositoryId === repository.id);
  };

  beforeAll(async () => {
    const b = await createFixtureRepo();
    backendFixture = b;
    tips.m0 = await b.commit("initial", { "README.md": "hello\n", "shared.txt": "base\n" });
    await b.branch("dev");
    tips.d1 = await b.commit("Dev work", { "dev.txt": "dev\n" });
    tips.d2 = await b.commit("Dev changes shared", { "shared.txt": "dev\n" });
    await b.checkout("master");
    await b.branch("uat");
    tips.u1 = await b.commit("UAT work", { "uat.txt": "uat\n" });
    await b.checkout("master");
    tips.m1 = await b.commit("Master changes shared", { "shared.txt": "master\n" });
    // A: from master; its own commit is clean to pick, but master's shared.txt conflicts with dev's.
    await b.branch("fix-x");
    tips.fixX = await b.commit("Fix x", { "fix-x.txt": "x\n" });
    // A merge resolution: dev merged in by hand, resolving shared.txt.
    await b.checkout("master");
    await b.branch("feat-res");
    tips.featRes = await b.commit("Feature res", { "res.txt": "r\n" });
    await b.git(["merge", "--no-ff", "-m", "Merge dev into feat-res", "dev"]).catch(() => "");
    await writeFile(join(b.dir, "shared.txt"), "resolved\n");
    await b.git(["add", "shared.txt"]);
    await b.git(["commit", "--quiet", "--no-edit"]);
    tips.featResMerge = await b.git(["rev-parse", "HEAD"]);
    // D: a hotfix from master, merged into master.
    await b.checkout("master");
    await b.branch("hotfix/y");
    tips.hotfix = await b.commit("Hotfix y", { "hotfix.txt": "y\n" });
    await b.checkout("master");
    tips.hotfixMerge = await b.merge("hotfix/y", "Merge hotfix/y");
    // B: from dev, with dev's own commits under it.
    await b.checkout("dev");
    await b.branch("feat-b");
    tips.featB = await b.commit("Feature b", { "feat-b.txt": "b\n" });
    // Direct: from dev, nothing else under it.
    await b.checkout("dev");
    await b.branch("feat-direct");
    tips.direct = await b.commit("Direct feature", { "direct.txt": "d\n" });
    // F, backend half: from dev.
    await b.checkout("dev");
    await b.branch("wallet");
    tips.wallet = await b.commit("Wallet limits", { "wallet.txt": "w\n" });
    // Merged into dev with its branch kept: sent to uat it still merges cleanly, so a direct PR.
    await b.git(["switch", "--quiet", "-c", "feat-q", tips.m0]);
    tips.featQ = await b.commit("Feature q", { "q.txt": "q\n" });
    await b.checkout("dev");
    tips.devTip = await b.merge("feat-q", "Merge feat-q");
    // H: a UAT fix from uat, merged into uat.
    await b.checkout("uat");
    await b.branch("fix/z");
    tips.fixZ = await b.commit("Fix z", { "fix-z.txt": "z\n" });
    await b.checkout("uat");
    tips.fixZMerge = await b.merge("fix/z", "Merge fix/z");
    await b.checkout("master");

    // F, portal half: its one commit changes what dev and uat each changed, so a pick onto uat conflicts.
    const p = await createFixtureRepo();
    portalFixture = p;
    await p.commit("initial", { "c.txt": "base\n" });
    await p.branch("dev");
    await p.commit("Dev c", { "c.txt": "dev\n" });
    await p.checkout("master");
    await p.branch("uat");
    await p.commit("UAT c", { "c.txt": "uat\n" });
    await p.checkout("dev");
    await p.branch("wallet");
    tips.portalWallet = await p.commit("Wallet limits UI", { "c.txt": "wallet\n" });
    await p.checkout("master");
  }, CASE_TIMEOUT);

  afterAll(async () => {
    await backendFixture.dispose();
    await portalFixture.dispose();
  }, CASE_TIMEOUT);

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-send-"));
    dataDirectory = join(workspace, "data");
    await mkdir(join(workspace, "remotes"));
    await runGit(["clone", "--quiet", "--bare", "--", backendFixture.dir, remoteOf("backend")]);
    await runGit(["clone", "--quiet", "--bare", "--", portalFixture.dir, remoteOf("portal")]);
    server = await startFakeHttpServer();
    backendGitHub = await createFakeGitHubRepository("acme", "backend", server);
    portalGitHub = await createFakeGitHubRepository("acme", "portal", server);
    backendGitHub.setPull(
      pull({
        number: 1,
        title: "Fix the x bug",
        headRef: "fix-x",
        headSha: tips.fixX,
        baseRef: "master",
      }),
    );
    backendGitHub.setPull(
      merged({
        number: 2,
        title: "Hotfix y",
        headRef: "hotfix/y",
        headSha: tips.hotfix,
        baseRef: "master",
        mergeCommitSha: tips.hotfixMerge,
      }),
    );
    backendGitHub.setPull(
      merged({
        number: 3,
        title: "Fix z in UAT",
        headRef: "fix/z",
        headSha: tips.fixZ,
        baseRef: "uat",
        mergeCommitSha: tips.fixZMerge,
      }),
    );
    backendGitHub.setPull(
      pull({
        number: 4,
        title: "Feature b",
        headRef: "feat-b",
        headSha: tips.featB,
        baseRef: "dev",
      }),
    );
    backendGitHub.setPull(
      merged({
        number: 5,
        title: "Feature q",
        headRef: "feat-q",
        headSha: tips.featQ,
        baseRef: "dev",
        mergeCommitSha: tips.devTip,
      }),
    );
    service = await TrackerService.open({
      platform: process.platform,
      dataDirectory,
      secretStore: createMemorySecretStore(),
      githubBaseUrl: server.url,
      fetch: async (input, init) => {
        if (init?.method === "POST") {
          await refreshFakeBranches();
        }
        return globalThis.fetch(input, init);
      },
      testing: { mirrorRemoteUrl: ({ name }) => remoteOf(name), now: () => NOW },
    });
    const profile = await service.addAccountProfile({ ...workProfile, tokenSource: "keychain" });
    await service.setProfileToken(profile.id, TOKEN);
    const add = async (name: string) => {
      const added = await service.addRepository({
        owner: "acme",
        name,
        label: name,
        accountProfileId: profile.id,
      });
      return service.setRepositoryEnvironments(added.id, ENVIRONMENTS);
    };
    backend = await add("backend");
    portal = await add("portal");
    // Enabling goes through an access check, which needs ssh; set it through a second connection.
    const database = openDatabase(dataDirectory);
    try {
      setRepositoryEnabled(database, backend.id, true);
      setRepositoryEnabled(database, portal.id, true);
    } finally {
      database.close();
    }
    for (const repository of [backend, portal]) {
      // One at a time, as the app syncs.
      // eslint-disable-next-line no-await-in-loop
      expect((await service.syncRepository(repository.id)).outcome).toBe("synced");
    }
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

  it("plans and opens a direct PR when the member merges cleanly and brings nothing else", async () => {
    const featureId = await featureOf("backend:feat-direct");

    const made = await plan({ feature: featureId, environment: "dev" });

    expect(made.steps).toEqual([
      expect.objectContaining({ kind: "open-pr", repositoryId: backend.id, branch: "feat-direct" }),
    ]);
    expect(made.guard).toEqual([]);
    expect(made.preconditions).toEqual(
      expect.arrayContaining([
        { repositoryId: backend.id, branch: "dev", sha: tips.devTip },
        { repositoryId: backend.id, branch: "feat-direct", sha: tips.direct },
      ]),
    );
    expect(made.accounts).toEqual([
      expect.objectContaining({ repositoryId: backend.id, githubLogin: "jane-work" }),
    ]);
    const branchesBefore = await remoteGit("backend", ["for-each-ref", "refs/heads"]);

    const action = await run(made);

    expect(action).toMatchObject({ state: "succeeded", prePushShas: [] });
    expect(backendGitHub.createdPulls).toEqual([
      expect.objectContaining({
        headRef: "feat-direct",
        baseRef: "dev",
        // No PR of its own: the feature's title, which grouping took from the branch name.
        title: "feat-direct → dev",
        draft: false,
      }),
    ]);
    expect(backendGitHub.createdPulls[0]?.body).toContain(`Sends ${featureId}`);
    // No push: the member is the PR's head.
    expect(await remoteGit("backend", ["for-each-ref", "refs/heads"])).toBe(branchesBefore);
    expect(action.outcome?.details).toEqual([
      expect.stringMatching(/^backend: opened PR #6 feat-direct → dev: https:\/\/github\.com\//u),
    ]);
    // Stored at once: the matrix shows ⏳ without a sync.
    expect(await cell(featureId, "dev", backend)).toMatchObject({ status: "pr-open" });
  });

  it("A: a master-based fix whose dev trial merge conflicts goes by a copy from dev", async () => {
    const featureId = await featureOf("backend:fix-x");
    // Left by a crash: swept before the run. A name the tracker didn't make stays.
    const orphan = actionWorktreeId("0b7c3c1e-8d5a-4f0e-9a51-2a6f1c3b9d10", backend.id);
    await mkdir(join(dataDirectory, "worktrees", orphan), { recursive: true });
    await writeFile(join(dataDirectory, "worktrees", orphan, "left.txt"), "left\n");
    await mkdir(join(dataDirectory, "worktrees", "not-ours"));

    const made = await plan({ feature: featureId, environment: "dev" });

    expect(made.refused).toBe(false);
    expect(made.steps.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining(["create-branch", "cherry-pick", "push", "open-pr"]),
    );
    expect(made.steps.find(({ note }) => note === "reason")?.detail).toMatch(
      /merging fix-x into dev would conflict in shared\.txt/u,
    );
    expect(made.steps.find(({ kind }) => kind === "cherry-pick")?.detail).toContain(
      tips.fixX.slice(0, 12),
    );
    // A new branch: the guard judges it, with an absent lease and no teammate to look for.
    expect(made.guard).toEqual([
      expect.objectContaining({ branch: "fix-x--dev", verdict: "allowed", leaseSha: null }),
    ]);
    expect(made.preconditions).toContainEqual({
      repositoryId: backend.id,
      branch: "fix-x--dev",
      sha: null,
    });

    const action = await run(made);

    expect(action.state).toBe("succeeded");
    expect(action.prePushShas).toEqual([
      { repositoryId: backend.id, branch: "fix-x--dev", sha: null },
    ]);
    const copyTip = await remoteTip("backend", "fix-x--dev");
    expect(copyTip).not.toBeNull();
    expect(await remoteGit("backend", ["rev-parse", `${copyTip}^`])).toBe(tips.devTip);
    expect(await remoteGit("backend", ["log", "-1", "--format=%B", copyTip ?? ""])).toContain(
      `(cherry picked from commit ${tips.fixX})`,
    );
    // Committed as the repo's profile; the author stays the original one.
    expect(await remoteGit("backend", ["log", "-1", "--format=%cn <%ce>|%an", copyTip ?? ""])).toBe(
      "Jane Doe <jane@company.example>|Fixture Dev",
    );
    expect(backendGitHub.createdPulls).toEqual([
      expect.objectContaining({
        headRef: "fix-x--dev",
        headSha: copyTip,
        baseRef: "dev",
        title: "Fix the x bug → dev",
      }),
    ]);
    // Linked and stored at once, with strong tracker-made evidence.
    const detail = await service.getFeature(featureId);
    expect(detail.members).toContainEqual(
      expect.objectContaining({
        branchName: "fix-x--dev",
        role: "env-copy",
        forEnvironment: "dev",
        sourceBranch: "fix-x",
        headSha: copyTip,
      }),
    );
    expect(detail.evidence).toContainEqual(
      expect.objectContaining({
        branchName: "fix-x--dev",
        kind: "tracker-copy",
        confidence: "strong",
      }),
    );
    expect(await cell(featureId, "dev", backend)).toMatchObject({ status: "pr-open" });
    // The run's worktree is gone, and so is the orphan; the stranger stays.
    expect(await worktreeEntries()).toEqual(["not-ours"]);
    expect(await mirrorWorktrees(backend)).toHaveLength(1);
    // Nothing local in what agents read.
    expect(JSON.stringify(action)).not.toContain(workspace);
  });

  it("B: a dev-based branch sent to master warns of dev commits and copies only its own", async () => {
    const featureId = await featureOf("backend:feat-b");

    const made = await plan({ feature: featureId, environment: "master" });

    const warning = made.steps.find(({ note }) => note === "warning")?.detail;
    expect(warning).toMatch(/would also bring 2 commits not part of F-\d+:/u);
    expect(warning).toContain(tips.d1.slice(0, 12));
    expect(warning).toContain(tips.d2.slice(0, 12));

    const action = await run(made);

    expect(action.state).toBe("succeeded");
    const copyTip = await remoteTip("backend", "feat-b--master");
    const carried = await remoteGit("backend", [
      "rev-list",
      `${tips.hotfixMerge}..${copyTip ?? ""}`,
    ]);
    expect(carried.split("\n")).toHaveLength(1);
    expect(await remoteGit("backend", ["log", "-1", "--format=%s", copyTip ?? ""])).toBe(
      "Feature b",
    );
  });

  it("D: a hotfix merged to master, its branch deleted, goes to dev by a copy of its commits", async () => {
    const featureId = await featureOf("backend:hotfix/y");
    await remoteGit("backend", ["branch", "-D", "hotfix/y"]);
    await service.syncRepository(backend.id);

    const made = await plan({ feature: featureId, environment: "dev" });

    expect(made.steps[0]?.detail).toBe(
      "backend: hotfix/y can't be a PR head (hotfix/y is gone from the remote), so the copy is made from its commits.",
    );
    expect(made.steps[0]?.note).toBe("reason");
    expect(made.preconditions).toContainEqual({
      repositoryId: backend.id,
      branch: "hotfix/y",
      sha: null,
    });
    const action = await run(made);

    expect(action.state).toBe("succeeded");
    const copyTip = await remoteTip("backend", "hotfix/y--dev");
    expect(await remoteGit("backend", ["log", "-1", "--format=%B", copyTip ?? ""])).toContain(
      `(cherry picked from commit ${tips.hotfix})`,
    );
    expect(backendGitHub.createdPulls).toEqual([
      expect.objectContaining({
        headRef: "hotfix/y--dev",
        baseRef: "dev",
        title: "Hotfix y → dev",
      }),
    ]);
    expect(await cell(featureId, "dev", backend)).toMatchObject({ status: "pr-open" });
  });

  it("H: a UAT fix merged to uat, its branch kept, warns of uat commits and goes to dev by a copy", async () => {
    const featureId = await featureOf("backend:fix/z");

    const made = await plan({ feature: featureId, environment: "dev" });

    const warning = made.steps.find(({ note }) => note === "warning")?.detail;
    expect(warning).toMatch(/a PR from fix\/z into dev would also bring 1 commit/u);
    expect(warning).toContain(tips.u1.slice(0, 12));
    const action = await run(made);

    expect(action.state).toBe("succeeded");
    const copyTip = await remoteTip("backend", "fix/z--dev");
    expect(await remoteGit("backend", ["rev-parse", `${copyTip ?? ""}^`])).toBe(tips.devTip);
    expect(await remoteGit("backend", ["log", "-1", "--format=%s", copyTip ?? ""])).toBe("Fix z");
    expect(backendGitHub.createdPulls[0]).toMatchObject({ title: "Fix z in UAT → dev" });
  });

  it("F: one plan across two repos; a pick conflict stops that part, kept, and the other is done", async () => {
    const featureId = await featureOf("backend:wallet");
    await service.link("portal:wallet", featureId, "main");

    const made = await plan({ feature: featureId, environment: "uat" });

    expect(made.accounts.map(({ repositoryId }) => repositoryId).sort()).toEqual(
      [backend.id, portal.id].sort(),
    );
    expect(made.guard.map(({ branch }) => branch)).toEqual(["wallet--uat", "wallet--uat"]);

    const action = await run(made);

    expect(action.state).toBe("conflict");
    expect(action.error).toBeNull();
    expect(action.outcome?.summary).toMatch(/1 of 2 repos stopped on a conflict/u);
    expect(action.outcome?.details).toEqual([
      "backend: pushed wallet--uat (1 commit picked).",
      expect.stringMatching(/^backend: opened PR #6 wallet--uat → uat: /u),
      expect.stringMatching(
        /^portal: conflict: cherry-picking [0-9a-f]{12} onto wallet--uat conflicts in c\.txt; nothing was pushed\. The worktree is kept/u,
      ),
    ]);
    expect(await remoteTip("backend", "wallet--uat")).not.toBeNull();
    expect(await remoteTip("portal", "wallet--uat")).toBeNull();
    expect(portalGitHub.createdPulls).toEqual([]);
    // Backend's worktree went; portal's is kept for a continue or an abort.
    expect(await worktreeEntries()).toEqual([actionWorktreeId(action.actionId, portal.id)]);
    expect(await mirrorWorktrees(portal)).toHaveLength(2);
    expect(await mirrorWorktrees(backend)).toHaveLength(1);
    expect(JSON.stringify(action)).not.toContain(workspace);
  });

  it("lists merge resolutions it cannot copy in a warning, never dropping them silently", async () => {
    const featureId = await featureOf("backend:feat-res");

    const made = await plan({ feature: featureId, environment: "uat" });

    // The plan also warns of unrelated commits here; this is the resolution's warning.
    const warnings = made.steps
      .filter(({ note }) => note === "warning")
      .map(({ detail }) => detail);
    const warning = warnings.find((detail) => detail.includes("not copied"));
    expect(warning).toContain("1 merge resolution in feat-res");
    expect(warning).toContain(tips.featResMerge.slice(0, 12));
    const picks = made.steps.find(({ kind }) => kind === "cherry-pick")?.detail;
    expect(picks).toContain("1 commit of feat-res");
    expect(picks).toContain(tips.featRes.slice(0, 12));
  });

  it("refuses a part whose copy branch already exists on the remote", async () => {
    const featureId = await featureOf("backend:fix-x");
    await remoteGit("backend", ["branch", "fix-x--dev", tips.d2]);

    await expect(plan({ feature: featureId, environment: "dev" })).rejects.toThrow(
      /the copy branch fix-x--dev already exists on the remote/u,
    );
    await expect(plan({ feature: featureId, environment: "dev" })).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it("refuses a copy named like an environment branch, and like the default branch", async () => {
    const featureId = await featureOf("backend:fix-x");
    await service.setRepositoryEnvironments(backend.id, [
      ...ENVIRONMENTS.filter(({ environment }) => environment !== "uat"),
      { environment: "uat", branch: "fix-x--dev" },
    ]);

    const asEnvironment = await plan({ feature: featureId, environment: "dev" });

    expect(asEnvironment.refused).toBe(true);
    expect(asEnvironment.guard[0]?.refusals).toEqual(["environment-branch"]);
    await expect(service.confirmPlan(asEnvironment.planId, { by: "user" })).rejects.toThrow(
      /force-push guard refuses/u,
    );

    await service.setRepositoryEnvironments(backend.id, ENVIRONMENTS);
    backendGitHub.settings = { ...backendGitHub.settings, default_branch: "fix-x--dev" };
    await service.syncRepository(backend.id);

    const asDefault = await plan({ feature: featureId, environment: "dev" });

    expect(asDefault.refused).toBe(true);
    expect(asDefault.guard[0]?.refusals).toEqual(["protected-branch"]);
    expect(backendGitHub.createdPulls).toEqual([]);
  });

  it.each([
    ["the environment branch", "dev", () => tips.d1],
    ["the member", "feat-direct", () => tips.d2],
  ])("expires the plan when %s moves before it runs", async (_what, branch, sha) => {
    const featureId = await featureOf("backend:feat-direct");
    const made = await plan({ feature: featureId, environment: "dev" });
    await remoteGit("backend", ["update-ref", `refs/heads/${branch}`, sha()]);
    await service.syncRepositoryMirror(backend.id);

    const action = await service.confirmPlan(made.planId, { by: "user" });

    expect(action.state).toBe("expired");
    expect(action.error).toContain(`A branch it was made from moved: ${branch}`);
    expect(backendGitHub.createdPulls).toEqual([]);
  });

  it("finds the PR after an answer GitHub lost, instead of opening it again", async () => {
    const featureId = await featureOf("backend:feat-direct");
    const made = await plan({ feature: featureId, environment: "dev" });
    const createPath = /^\/repos\/acme\/backend\/pulls$/u;
    // The PR is made, but the answer is a 502: the outcome is unknown.
    backendGitHub.beforeRequest(createPath, () => {
      backendGitHub.setPull(
        pull({
          number: 9,
          title: "Direct feature → dev",
          headRef: "feat-direct",
          headSha: tips.direct,
          baseRef: "dev",
        }),
      );
    });
    backendGitHub.failOn(createPath, { status: 502, body: { message: "Bad Gateway" } });

    const action = await run(made);

    expect(action.state).toBe("succeeded");
    expect(action.outcome?.details).toEqual([
      expect.stringMatching(/^backend: opened PR #9 feat-direct → dev/u),
    ]);
    expect(
      backendGitHub.requests.filter(
        ({ method, path }) => method === "POST" && createPath.test(path),
      ),
    ).toHaveLength(1);
    expect((await service.listPullRequests(backend.id)).map(({ number }) => number)).toContain(9);
  });

  it("reports an unknown outcome it could not resolve, without retrying", async () => {
    const featureId = await featureOf("backend:feat-direct");
    const made = await plan({ feature: featureId, environment: "dev" });
    backendGitHub.failOn(/^\/repos\/acme\/backend\/pulls$/u, {
      status: 502,
      body: { message: "Bad Gateway" },
    });

    const action = await run(made);

    expect(action.state).toBe("failed");
    expect(action.error).toMatch(/didn't answer whether the PR feat-direct → dev was opened/u);
    expect(backendGitHub.createdPulls).toEqual([]);
  });

  it("an agent's confirmation waits for the user under the default approval mode", async () => {
    const featureId = await featureOf("backend:fix-x");
    const made = await plan(
      { feature: featureId, environment: "dev" },
      { type: "agent", name: "claude" },
    );

    const action = await service.confirmPlan(made.planId, { by: "agent", agentName: "claude" });
    await service.waitForRunningActions();

    expect(action.state).toBe("awaiting-approval");
    expect(await remoteTip("backend", "fix-x--dev")).toBeNull();
    expect(backendGitHub.createdPulls).toEqual([]);
  });

  it("sends only the repos asked for, and refuses one that is not the feature’s", async () => {
    const featureId = await featureOf("backend:wallet");
    await service.link("portal:wallet", featureId, "main");

    const made = await plan({ feature: featureId, environment: "uat", repositories: ["portal"] });

    expect(made.accounts.map(({ repositoryId }) => repositoryId)).toEqual([portal.id]);
    const directOnly = await featureOf("backend:feat-direct");
    await expect(
      plan({ feature: directOnly, environment: "dev", repositories: ["portal"] }),
    ).rejects.toThrow(/portal isn't one of F-\d+'s repos/u);
  });

  it("sends a member already merged into dev to uat by a direct PR when it merges cleanly", async () => {
    const featureId = await featureOf("backend:feat-q");

    const made = await plan({ feature: featureId, environment: "uat" });

    expect(made.steps).toEqual([
      expect.objectContaining({ kind: "open-pr", repositoryId: backend.id, branch: "feat-q" }),
    ]);
    const action = await run(made);

    expect(action.state).toBe("succeeded");
    expect(backendGitHub.createdPulls).toEqual([
      expect.objectContaining({ headRef: "feat-q", baseRef: "uat", title: "Feature q → uat" }),
    ]);
  });

  it("opens no direct PR when the member moved on the remote after the mirror's fetch", async () => {
    const featureId = await featureOf("backend:feat-direct");
    const made = await plan({ feature: featureId, environment: "dev" });
    // The mirror isn't fetched again, so the freshness check still passes.
    await remoteGit("backend", ["update-ref", "refs/heads/feat-direct", tips.devTip]);

    const action = await run(made);

    expect(action.state).toBe("failed");
    expect(action.error).toContain(
      "backend: failed: feat-direct moved on the remote since the plan was made; nothing was opened.",
    );
    expect(backendGitHub.createdPulls).toEqual([]);
  });

  it("names both branches when the member and the environment branch moved on the remote", async () => {
    const featureId = await featureOf("backend:feat-direct");
    const made = await plan({ feature: featureId, environment: "dev" });
    await remoteGit("backend", ["update-ref", "refs/heads/feat-direct", tips.devTip]);
    await remoteGit("backend", ["update-ref", "refs/heads/dev", tips.d2]);

    const action = await run(made);

    expect(action.state).toBe("failed");
    expect(action.error).toContain(
      "backend: failed: feat-direct and dev moved on the remote since the plan was made; nothing was opened.",
    );
    expect(backendGitHub.createdPulls).toEqual([]);
  });

  it("flags a direct PR whose head GitHub reports other than the confirmed SHA", async () => {
    const featureId = await featureOf("backend:feat-direct");
    const made = await plan({ feature: featureId, environment: "dev" });
    backendGitHub.beforeRequest(/^\/repos\/acme\/backend\/pulls$/u, () => {
      backendGitHub.branches = { ...backendGitHub.branches, "feat-direct": tips.featB };
    });

    const action = await run(made);

    expect(action.state).toBe("succeeded");
    expect(action.outcome?.details).toContain(
      `backend: warning: PR #6 heads ${tips.featB.slice(0, 12)}, not the confirmed ${tips.direct.slice(0, 12)}; check what it brings.`,
    );
  });

  it("records a PR GitHub already has open for the same head and base, and reports it", async () => {
    const featureId = await featureOf("backend:feat-direct");
    const made = await plan({ feature: featureId, environment: "dev" });
    // Opened on GitHub after the plan, before a sync told the tracker.
    backendGitHub.setPull(
      pull({
        number: 20,
        title: "Someone else opened it",
        headRef: "feat-direct",
        headSha: tips.direct,
        baseRef: "dev",
      }),
    );

    const action = await run(made);

    expect(action.state).toBe("succeeded");
    expect(action.outcome?.details).toEqual([
      expect.stringMatching(/^backend: PR #20 feat-direct → dev was already open: https:/u),
    ]);
    expect(backendGitHub.createdPulls).toEqual([]);
    expect((await service.listPullRequests(backend.id)).map(({ number }) => number)).toContain(20);
  });

  it("refuses a part whose change set is of another head than the mirror's branch", async () => {
    const featureId = await featureOf("backend:feat-direct");
    // The mirror fetches the move, but tracking (and so the change set) hasn't run since.
    await remoteGit("backend", ["update-ref", "refs/heads/feat-direct", tips.devTip]);
    await service.syncRepositoryMirror(backend.id);

    await expect(plan({ feature: featureId, environment: "dev" })).rejects.toThrow(
      /backend: feat-direct moved since its last tracking .*; sync the repo and plan again\./u,
    );
  });

  it("keeps a copy unlinked when the user unlinked it since, as they set it", async () => {
    const featureId = await featureOf("backend:fix-x");
    const made = await plan({ feature: featureId, environment: "dev" });
    const database = openDatabase(dataDirectory);
    try {
      unlinkManually(
        database,
        { repositoryId: backend.id, branchName: "fix-x--dev" },
        featureId,
        NOW,
      );
    } finally {
      database.close();
    }

    const action = await run(made);

    expect(action.state).toBe("succeeded");
    expect(action.outcome?.details).toContain(
      `backend: fix-x--dev isn't linked to ${featureId}: you unlinked it from there, and it stays unlinked as you set it.`,
    );
    const members = (await service.getFeature(featureId)).members.map(
      ({ branchName }) => branchName,
    );
    expect(members).not.toContain("fix-x--dev");
  });

  it("links a new copy despite an unlink of an earlier branch of that name", async () => {
    const featureId = await featureOf("backend:fix-x");
    const made = await plan({ feature: featureId, environment: "dev" });
    const database = openDatabase(dataDirectory);
    try {
      const earlier = new Date(NOW.getTime() - 24 * 60 * 60 * 1000);
      unlinkManually(
        database,
        { repositoryId: backend.id, branchName: "fix-x--dev" },
        featureId,
        earlier,
      );
    } finally {
      database.close();
    }

    const action = await run(made);

    expect(action.state).toBe("succeeded");
    // The old unlink is gone from the store, so grouping can't refuse the copy's links or block a
    // merge over it: after a full refresh the copy stays, with nothing left as a refused suggestion.
    expect(unlinkCount("fix-x--dev")).toBe(0);
    expect((await service.syncRepository(backend.id)).outcome).toBe("synced");
    expect((await service.getFeature(featureId)).members).toContainEqual(
      expect.objectContaining({ branchName: "fix-x--dev", role: "env-copy" }),
    );
    // Cross-repo ones too: a tracker copy isn't paired by the weak cross-repo rules.
    expect(
      (await service.listSuggestions()).filter(({ branchName }) => branchName === "fix-x--dev"),
    ).toEqual([]);
  });

  it("leaves a tracker copy out of its original's cross-repo author-time pairs", async () => {
    const featureId = await featureOf("backend:fix-x");
    expect((await run(await plan({ feature: featureId, environment: "dev" }))).state).toBe(
      "succeeded",
    );

    for (const repository of [backend, portal]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await service.syncRepository(repository.id)).outcome).toBe("synced");
    }

    const crossRepo = (await service.listSuggestions()).filter(({ kind }) =>
      kind.startsWith("cross-repo-"),
    );
    const names = (branchName: string) =>
      crossRepo.filter(
        (suggestion) =>
          (suggestion.repositoryId === backend.id && suggestion.branchName === branchName) ||
          (suggestion.target.type === "branch" &&
            suggestion.target.repositoryId === backend.id &&
            suggestion.target.branchName === branchName),
      );
    // Whichever side asks (repo ids are random at a frozen clock), the original's pair is there.
    expect(names("fix-x").map(({ kind }) => kind)).toContain("cross-repo-author-time");
    expect(names("fix-x--dev")).toEqual([]);
  });

  it("lets an unlink made after the copy win over every later refresh", async () => {
    const featureId = await featureOf("backend:fix-x");
    expect((await run(await plan({ feature: featureId, environment: "dev" }))).state).toBe(
      "succeeded",
    );

    await service.unlink("backend:fix-x--dev", featureId);
    expect((await service.syncRepository(backend.id)).outcome).toBe("synced");

    expect(unlinkCount("fix-x--dev")).toBe(1);
    const members = (await service.getFeature(featureId)).members.map(
      ({ branchName }) => branchName,
    );
    expect(members).not.toContain("fix-x--dev");
  });

  it("names the repo on a part that fails to plan for a reason of its own", async () => {
    const featureId = await featureOf("backend:wallet");
    await service.link("portal:wallet", featureId, "main");
    await rm(mirrorPath(join(dataDirectory, "mirrors"), portal.id), { recursive: true });

    const made = await plan({ feature: featureId, environment: "uat" });

    expect(made.steps[0]).toMatchObject({ kind: "note", note: "not-sent" });
    expect(made.steps[0]?.detail).toMatch(/^Not sent: portal: /u);
    expect(made.accounts.map(({ repositoryId }) => repositoryId)).toEqual([backend.id]);
  });

  it("sweeps an orphan worktree whose repo is gone, directly", async () => {
    const featureId = await featureOf("backend:feat-direct");
    const orphan = actionWorktreeId(
      "0b7c3c1e-8d5a-4f0e-9a51-2a6f1c3b9d10",
      "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b",
    );
    await mkdir(join(dataDirectory, "worktrees", orphan), { recursive: true });

    const action = await run(await plan({ feature: featureId, environment: "dev" }));

    expect(action.state).toBe("succeeded");
    expect(await worktreeEntries()).toEqual([]);
  });

  it("pushes nothing when the copy branch appears between the confirmation and the push", async () => {
    const featureId = await featureOf("backend:fix-x");
    const made = await plan({ feature: featureId, environment: "dev" }, { type: "agent" });
    const waiting = await service.confirmPlan(made.planId, { by: "agent" });
    expect(waiting.state).toBe("awaiting-approval");
    // On the remote only: the mirror doesn't know, so the approval's freshness check passes.
    await remoteGit("backend", ["branch", "fix-x--dev", tips.m0]);

    await service.approveAction(waiting.actionId);
    await service.waitForRunningActions();
    const action = await service.getAction(waiting.actionId);

    expect(action.state).toBe("failed");
    expect(action.error).toContain(
      "backend: failed: fix-x--dev appeared on the remote before the push; nothing was pushed.",
    );
    expect(await remoteTip("backend", "fix-x--dev")).toBe(tips.m0);
    expect(backendGitHub.createdPulls).toEqual([]);
  });

  it("reports a pushed copy whose PR failed, and keeps its link", async () => {
    const featureId = await featureOf("backend:fix-x");
    const made = await plan({ feature: featureId, environment: "dev" });
    backendGitHub.failNextCreate("forbidden");

    const action = await run(made);

    expect(action.state).toBe("failed");
    expect(action.outcome?.details).toEqual([
      "backend: pushed fix-x--dev (1 commit picked).",
      expect.stringMatching(
        /^backend: failed: fix-x--dev is pushed, but opening its PR failed: .* The branch stays on GitHub; open its PR there\.$/u,
      ),
    ]);
    expect(await remoteTip("backend", "fix-x--dev")).not.toBeNull();
    expect((await service.getFeature(featureId)).members).toContainEqual(
      expect.objectContaining({ branchName: "fix-x--dev", role: "env-copy" }),
    );
  });

  it("runs an agent's confirmation to the end once the user approves it", async () => {
    const featureId = await featureOf("backend:fix-x");
    const made = await plan({ feature: featureId, environment: "dev" }, { type: "agent" });
    const waiting = await service.confirmPlan(made.planId, { by: "agent", agentName: "claude" });

    await service.approveAction(waiting.actionId);
    await service.waitForRunningActions();

    expect(await service.getAction(waiting.actionId)).toMatchObject({
      state: "succeeded",
      approvedBy: "user",
      confirmedBy: { type: "agent", name: "claude" },
    });
    expect(await remoteTip("backend", "fix-x--dev")).not.toBeNull();
    expect(backendGitHub.createdPulls).toHaveLength(1);
  });
});
