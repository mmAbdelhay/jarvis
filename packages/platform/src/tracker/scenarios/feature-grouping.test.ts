import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { PullRequest } from "@jarvis/core/tracker";

import {
  createChangeSetCache,
  type GroupingRequest,
  type GroupingResult,
  runGrouping,
} from "../grouping/run-grouping.js";
import {
  getMember,
  isManuallyUnlinked,
  listRepositoryMembers,
  setAutomaticMember,
  setManualMember,
  unlinkManually,
} from "../settings/feature-members.js";
import {
  applyManualFeatureUpdate,
  archiveFeature,
  createFeature,
  getFeature,
  listFeatures,
  mergeFeatures,
  setFeatureHold,
} from "../settings/features.js";
import { dismissSuggestion, listSuggestions } from "../settings/grouping-suggestions.js";
import { listEvidence } from "../settings/link-evidence.js";
import { upsertPullRequest } from "../settings/pull-requests.js";
import {
  insertRepository,
  setRepositoryEnabled,
  updateRepository,
} from "../settings/repositories.js";
import { markTrackedBranchesDeleted, upsertTrackedBranches } from "../settings/tracked-branches.js";
import { insertWorkspace } from "../settings/workspaces.js";
import {
  countGitCalls,
  createIdentityHarness,
  type IdentityHarness,
  runWithGitHeld,
} from "../__fixtures__/identity-harness.js";

// Spec 006 scenarios 1-10 and docs/08 acceptance C, D, E, 8 and 10 (grouping parts), on real git
// with a temp store. PR rows are written straight to the store: no network, no GitHub.

const CASE_TIMEOUT = 60_000;

interface Scene {
  h: IdentityHarness;
  portalId: string;
  /** One grouping run, each a minute after the last. */
  group(changes?: Partial<GroupingRequest>): Promise<GroupingResult>;
  pullRequest(number: number, headRef: string, changes?: Partial<PullRequest>): Promise<void>;
  featureOf(branch: string, repositoryId?: string): string | undefined;
  /** A portal branch tracked straight in the store: no mirror, so no change set. */
  trackPortal(...names: string[]): void;
}

const createScene = async (): Promise<Scene> => {
  const h = await createIdentityHarness();
  setRepositoryEnabled(h.database, h.repositoryId, true);
  const profileId = String(
    h.database.prepare("SELECT id FROM account_profiles LIMIT 1").get()?.id ?? "",
  );
  const portalId = insertRepository(h.database, {
    owner: "acme",
    name: "portal",
    label: "portal",
    accountProfileId: profileId,
  }).id;
  setRepositoryEnabled(h.database, portalId, true);
  let runs = 0;
  const scene: Scene = {
    h,
    portalId,
    group(changes = {}) {
      runs += 1;
      return runGrouping({
        database: h.database,
        mirrorPathOf: (id) =>
          id === h.repositoryId ? h.mirrorPath : join(h.mirrorPath, "no-such-mirror.git"),
        gitVersion: h.gitVersion,
        at: new Date(Date.parse("2026-11-02T00:00:00Z") + runs * 60_000),
        ...changes,
      });
    },
    async pullRequest(number, headRef, changes = {}) {
      const repositoryId = changes.repositoryId ?? h.repositoryId;
      const headSha =
        changes.headSha ??
        (repositoryId === h.repositoryId ? await h.rev(headRef) : "b".repeat(40));
      upsertPullRequest(h.database, {
        repositoryId,
        number,
        title: `Change ${number}`,
        body: null,
        authorLogin: null,
        headRef,
        headSha,
        headRepositoryFullName: repositoryId === h.repositoryId ? "acme/backend" : "acme/portal",
        baseRef: "dev",
        state: "open",
        draft: false,
        mergeableState: "clean",
        checksState: "none",
        reviewState: "pending",
        mergeCommitSha: null,
        mergeMethodGuess: null,
        url: `https://github.com/acme/x/pull/${number}`,
        labels: [],
        links: [],
        createdAt: "2026-10-28T10:00:00Z",
        updatedAt: "2026-10-28T11:00:00Z",
        mergedAt: null,
        closedAt: null,
        ...changes,
      });
    },
    featureOf: (branch, repositoryId = h.repositoryId) =>
      getMember(h.database, repositoryId, branch)?.featureId,
    trackPortal(...names) {
      upsertTrackedBranches(
        h.database,
        portalId,
        names.map((name) => ({ name, headSha: "b".repeat(40), forkPoint: { action: "keep" } })),
        new Date("2026-11-01T00:00:00Z"),
      );
    },
  };
  return scene;
};

const inScene = (run: (scene: Scene) => Promise<void>) => async () => {
  const scene = await createScene();
  try {
    await run(scene);
  } finally {
    await scene.h.dispose();
  }
};

const cherryPickX = async (h: IdentityHarness, sha: string): Promise<string> => {
  await h.repo.git(["cherry-pick", "-x", sha]);
  return h.rev("HEAD");
};

/** Everything grouping wrote, to compare two runs. */
const snapshot = (scene: Scene) => ({
  features: listFeatures(scene.h.database, { includeArchived: true }),
  members: [
    ...listRepositoryMembers(scene.h.database, scene.h.repositoryId),
    ...listRepositoryMembers(scene.h.database, scene.portalId),
  ],
  suggestions: listSuggestions(scene.h.database),
});

const idle = (skippedBranches = 0) => ({
  outcome: "grouped",
  reusedManualMembers: [],
  counts: {
    created: 0,
    placed: 0,
    merged: 0,
    removed: 0,
    refreshed: 0,
    suggested: 0,
    withdrawn: 0,
    refused: 0,
    skippedBranches,
  },
});

describe("feature grouping scenarios", { timeout: CASE_TIMEOUT }, () => {
  it(
    "1. a new branch with no evidence becomes its own feature, titled from its PR, kind guessed",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/wallet-limits");
      await h.c("W1");
      await h.sync();
      await scene.pullRequest(7, "feature/wallet-limits", { title: "Wallet limits" });

      const result = await scene.group();

      expect(result).toEqual({
        outcome: "grouped",
        counts: expect.objectContaining({ created: 1, placed: 0, skippedBranches: 0 }) as unknown,
        reusedManualMembers: [],
      });
      const id = scene.featureOf("feature/wallet-limits");
      expect(id).toMatch(/^F-\d{4}$/u);
      expect(getFeature(h.database, id ?? "")).toMatchObject({
        title: "Wallet limits",
        kind: "feature",
        titleManual: false,
      });
      expect(getMember(h.database, h.repositoryId, "feature/wallet-limits")).toMatchObject({
        role: "main",
        source: "auto",
      });
    }),
  );

  it(
    "E / 2. a cherry-pick -x copy joins its original as env-copy for the environment in its name",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/wallet");
      const w1 = await h.c("W1");
      const w2 = await h.c("W2");
      await h.nb("feature/wallet--uat", "uat");
      await cherryPickX(h, w1);
      await cherryPickX(h, w2);
      await h.sync();

      await scene.group();

      const original = scene.featureOf("feature/wallet");
      expect(original).toBeDefined();
      expect(getMember(h.database, h.repositoryId, "feature/wallet--uat")).toMatchObject({
        featureId: original,
        role: "env-copy",
        forEnvironment: "uat",
        sourceBranch: "feature/wallet",
        source: "auto",
      });
      expect(listFeatures(h.database)).toHaveLength(1);
      expect(
        listEvidence(h.database, original ?? "").map(({ branchName, kind, confidence }) => [
          branchName,
          kind,
          confidence,
        ]),
      ).toEqual([["feature/wallet--uat", "cherry-pick-trailer", "strong"]]);
    }),
  );

  it(
    "E / 3. a copy without trailers joins through patch-ids once it is clearly the later one",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/limits");
      const l1 = await h.c("L1");
      const l2 = await h.c("L2");
      await h.sync();
      await scene.group();
      await h.nb("limits-copy", "uat");
      await h.cpick("limits-copy", l1);
      await h.cpick("limits-copy", l2);
      await h.sync();

      await scene.group();

      expect(getMember(h.database, h.repositoryId, "limits-copy")).toMatchObject({
        featureId: scene.featureOf("feature/limits"),
        role: "env-copy",
        sourceBranch: "feature/limits",
      });
    }),
  );

  it(
    "E / 3. with neither, a branch is its own feature and appears with a suggestion",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/other");
      await h.c("O1");
      await h.sw("dev");
      await h.nb("feature/other-dev");
      await h.c("X1");
      await h.sync();

      const result = await scene.group();

      expect(result.counts).toMatchObject({ created: 2, suggested: 1 });
      const own = scene.featureOf("feature/other-dev");
      expect(own).toBeDefined();
      expect(own).not.toBe(scene.featureOf("feature/other"));
      expect(listSuggestions(h.database, { state: "open" })).toEqual([
        expect.objectContaining({
          branchName: "feature/other-dev",
          target: { type: "branch", repositoryId: h.repositoryId, branchName: "feature/other" },
          kind: "env-suffix-name",
          confidence: "medium",
          role: "env-copy",
          forEnvironment: "dev",
        }),
      ]);
    }),
  );

  it(
    "C / 4. a PR based on another feature branch makes a stack child with its parent recorded",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/base-work");
      await h.c("B1");
      await h.nb("feature/child");
      await h.c("C1");
      await h.sync();
      await scene.pullRequest(11, "feature/child", { baseRef: "feature/base-work" });

      await scene.group();

      expect(getMember(h.database, h.repositoryId, "feature/child")).toMatchObject({
        featureId: scene.featureOf("feature/base-work"),
        role: "stack",
        parentBranch: "feature/base-work",
      });
      expect(listFeatures(h.database)).toHaveLength(1);
    }),
  );

  it(
    "D / 8. hotfix kind from the branch prefix or a PR label",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("hotfix/login-crash", "master");
      await h.c("H1");
      await h.sw("dev");
      await h.nb("typo-fix");
      await h.c("T1");
      await h.sync();
      await scene.pullRequest(3, "typo-fix", { labels: ["Hotfix"] });

      await scene.group();

      expect(getFeature(h.database, scene.featureOf("hotfix/login-crash") ?? "")?.kind).toBe(
        "hotfix",
      );
      expect(getFeature(h.database, scene.featureOf("typo-fix") ?? "")?.kind).toBe("hotfix");
    }),
  );

  it(
    "7 / 8. an unlinked branch stays unlinked, a manual member stays, a dismissal stays, across runs",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/wallet");
      const w1 = await h.c("W1");
      const w2 = await h.c("W2");
      await h.nb("feature/wallet--uat", "uat");
      await cherryPickX(h, w1);
      await cherryPickX(h, w2);
      await h.sw("dev");
      await h.nb("feature/wallet-dev");
      await h.c("V1");
      await h.sw("dev");
      await h.nb("loner");
      await h.c("N1");
      await h.sync();
      await scene.group();
      const wallet = scene.featureOf("feature/wallet") ?? "";
      const at = new Date("2026-11-02T12:00:00Z");
      unlinkManually(
        h.database,
        { repositoryId: h.repositoryId, branchName: "feature/wallet--uat" },
        wallet,
        at,
      );
      setManualMember(
        h.database,
        { repositoryId: h.repositoryId, branchName: "loner", featureId: wallet, role: "main" },
        at,
      );
      const [nameSuggestion] = listSuggestions(h.database, {
        state: "open",
        branchName: "feature/wallet-dev",
      });
      dismissSuggestion(h.database, nameSuggestion?.id ?? 0, at);

      await scene.group();
      await scene.group();

      // Unassigned, not a feature of its own, until the user places it (spec 012).
      expect(scene.featureOf("feature/wallet--uat")).toBeUndefined();
      expect(
        isManuallyUnlinked(
          h.database,
          { repositoryId: h.repositoryId, branchName: "feature/wallet--uat" },
          wallet,
        ),
      ).toBe(true);
      expect(getMember(h.database, h.repositoryId, "loner")).toMatchObject({
        featureId: wallet,
        source: "manual",
      });
      expect(listSuggestions(h.database, { branchName: "feature/wallet-dev" })).toEqual([
        expect.objectContaining({ id: nameSuggestion?.id, state: "dismissed" }),
      ]);
      expect(
        listSuggestions(h.database, { state: "open", branchName: "feature/wallet--uat" }).filter(
          ({ target }) => target.type === "feature" && target.featureId === wallet,
        ),
      ).toEqual([]);
    }),
  );

  it(
    "9. a deleted member branch stays a member and nothing new is made for it",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/short-lived");
      await h.c("S1");
      await h.sync();
      await scene.group();
      const id = scene.featureOf("feature/short-lived");
      await h.sw("dev");
      await h.repo.git(["branch", "--quiet", "-D", "feature/short-lived"]);
      await h.sync();

      expect(await scene.group()).toEqual(idle());
      expect(scene.featureOf("feature/short-lived")).toBe(id);
      expect(listFeatures(h.database)).toHaveLength(1);
    }),
  );

  it(
    "10. strong evidence that appears later merges a branch that started as its own feature",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/parent");
      await h.c("P1");
      await h.sw("dev");
      await h.nb("feature/later-child");
      await h.c("K1");
      await h.sync();
      await scene.group();
      const parent = scene.featureOf("feature/parent") ?? "";
      const child = scene.featureOf("feature/later-child") ?? "";
      expect(child).not.toBe(parent);
      await scene.pullRequest(12, "feature/later-child", { baseRef: "feature/parent" });

      const result = await scene.group();

      expect(result.counts).toMatchObject({ merged: 1, placed: 1 });
      const [survivor, merged] = [parent, child].sort();
      expect(getMember(h.database, h.repositoryId, "feature/later-child")).toMatchObject({
        featureId: survivor,
        role: "stack",
        parentBranch: "feature/parent",
      });
      expect(getFeature(h.database, merged ?? "")?.id).toBe(survivor);
    }),
  );

  it(
    "6 / 10. a cross-repo PR link joins two repos; a name match ignoring prefixes only suggests",
    inScene(async (scene) => {
      const { h, portalId } = scene;
      await h.nb("wallet-limits");
      await h.c("W1");
      await h.sw("dev");
      await h.nb("payments-v2");
      await h.c("Y1");
      await h.sync();
      scene.trackPortal("feature/wallet-limits", "feature/payments-v2");
      await scene.pullRequest(5, "feature/wallet-limits", { repositoryId: portalId });
      await scene.pullRequest(21, "wallet-limits", {
        links: [{ owner: "acme", repo: "portal", number: 5 }],
      });

      const result = await scene.group();

      expect(result.counts.skippedBranches).toBe(2);
      const wallet = scene.featureOf("wallet-limits");
      expect(wallet).toBeDefined();
      expect(getMember(h.database, portalId, "feature/wallet-limits")).toMatchObject({
        featureId: wallet,
        role: "main",
      });
      expect(scene.featureOf("feature/payments-v2", portalId)).not.toBe(
        scene.featureOf("payments-v2"),
      );
      expect(
        listSuggestions(h.database, { state: "open" }).map(({ branchName, kind, target }) => [
          branchName,
          kind,
          target,
        ]),
      ).toEqual([
        [
          "payments-v2",
          "cross-repo-branch-name",
          { type: "branch", repositoryId: portalId, branchName: "feature/payments-v2" },
        ],
      ]);
    }),
  );

  it(
    "spec 025: a strong link across workspaces is never planned: each side groups in its own",
    inScene(async (scene) => {
      const { h } = scene;
      const mobile = insertWorkspace(h.database, "Mobile");
      const profileId = String(h.database.prepare("SELECT id FROM account_profiles").get()?.id);
      const appId = insertRepository(h.database, {
        owner: "acme",
        name: "app",
        label: "app",
        accountProfileId: profileId,
        workspaceId: mobile.id,
      }).id;
      setRepositoryEnabled(h.database, appId, true);
      await h.nb("wallet-limits");
      await h.c("W1");
      await h.sw("dev");
      await h.nb("payments-v2");
      await h.c("Y1");
      await h.sw("dev");
      await h.nb("feature/search");
      await h.c("S1");
      await h.sync();
      upsertTrackedBranches(
        h.database,
        appId,
        ["feature/wallet-limits", "feature/payments-v2"].map((name) => ({
          name,
          headSha: "b".repeat(40),
          forkPoint: { action: "keep" as const },
        })),
        new Date("2026-11-01T00:00:00Z"),
      );
      await scene.pullRequest(5, "feature/wallet-limits", {
        repositoryId: appId,
        headRepositoryFullName: "acme/app",
      });
      await scene.pullRequest(21, "wallet-limits", {
        links: [{ owner: "acme", repo: "app", number: 5 }],
      });

      const result = await scene.group();

      expect(result.outcome).toBe("grouped");
      // Each workspace is grouped on its own, so the PR link isn't seen and nothing is refused.
      const backendFeature = scene.featureOf("wallet-limits");
      const appFeature = scene.featureOf("feature/wallet-limits", appId);
      expect(backendFeature).toBeDefined();
      expect(appFeature).toBeDefined();
      expect(appFeature).not.toBe(backendFeature);
      expect(result.counts?.refused).toBe(0);
      // Every branch gets its own feature, and the name match isn't suggested.
      expect(result.counts?.created).toBe(5);
      expect(result.counts?.suggested).toBe(0);
      expect(scene.featureOf("payments-v2")).toBeDefined();
      expect(scene.featureOf("feature/payments-v2", appId)).toBeDefined();
      expect(scene.featureOf("feature/search")).toBeDefined();
      const crossing = (sql: string): unknown[] => h.database.prepare(sql).all();
      expect(
        crossing(
          `SELECT feature_members.branch_name FROM feature_members
            JOIN repositories ON repositories.id = feature_members.repository_id
            JOIN features ON features.id = feature_members.feature_id
            WHERE repositories.workspace_id <> features.workspace_id`,
        ),
      ).toEqual([]);
      // The name match with Mobile's payments-v2 would cross too, so it isn't planned.
      expect(
        crossing(
          `SELECT suggestion.branch_name FROM grouping_suggestions AS suggestion
            JOIN repositories AS branch ON branch.id = suggestion.repository_id
            LEFT JOIN features ON features.id = suggestion.target_feature_id
            LEFT JOIN repositories AS target ON target.id = suggestion.target_repository_id
            WHERE branch.workspace_id <> coalesce(features.workspace_id, target.workspace_id)`,
        ),
      ).toEqual([]);
      expect(h.database.isTransaction).toBe(false);
      // The next sync changes nothing.
      const again = await scene.group();
      expect(again.outcome).toBe("grouped");
      expect(again.counts).toMatchObject({ created: 0, placed: 0, merged: 0, refused: 0 });
    }),
  );

  it(
    "spec 025: two features in two workspaces are never merged, even with a strong link",
    inScene(async (scene) => {
      const { h } = scene;
      const mobile = insertWorkspace(h.database, "Mobile");
      const profileId = String(h.database.prepare("SELECT id FROM account_profiles").get()?.id);
      const appId = insertRepository(h.database, {
        owner: "acme",
        name: "app",
        label: "app",
        accountProfileId: profileId,
        workspaceId: mobile.id,
      }).id;
      setRepositoryEnabled(h.database, appId, true);
      await h.nb("wallet-limits");
      await h.c("W1");
      await h.sync();
      upsertTrackedBranches(
        h.database,
        appId,
        [{ name: "feature/wallet-limits", headSha: "b".repeat(40), forkPoint: { action: "keep" } }],
        new Date("2026-11-01T00:00:00Z"),
      );
      await scene.pullRequest(5, "feature/wallet-limits", {
        repositoryId: appId,
        headRepositoryFullName: "acme/app",
      });
      // First run: no link yet, so each branch gets its own feature in its own workspace.
      await scene.group();
      const backendFeature = scene.featureOf("wallet-limits");
      const appFeature = scene.featureOf("feature/wallet-limits", appId);
      expect(backendFeature).toBeDefined();
      expect(appFeature).toBeDefined();

      await scene.pullRequest(21, "wallet-limits", {
        links: [{ owner: "acme", repo: "app", number: 5 }],
      });
      const result = await scene.group();

      expect(result.outcome).toBe("grouped");
      expect(result.counts?.merged).toBe(0);
      // Not planned at all: the safety net in `applyPlan` has nothing to refuse.
      expect(result.counts?.refused).toBe(0);
      expect(scene.featureOf("wallet-limits")).toBe(backendFeature);
      expect(scene.featureOf("feature/wallet-limits", appId)).toBe(appFeature);
      expect(
        h.database
          .prepare("SELECT count(*) AS count FROM features WHERE merged_into IS NOT NULL")
          .get(),
      ).toEqual({ count: 0 });
    }),
  );

  it(
    "a second run with nothing new changes nothing: no new ids, no churn",
    inScene(async (scene) => {
      const { h, portalId } = scene;
      await h.nb("feature/wallet");
      const w1 = await h.c("W1");
      const w2 = await h.c("W2");
      await h.nb("feature/wallet--uat", "uat");
      await cherryPickX(h, w1);
      await cherryPickX(h, w2);
      await h.sw("dev");
      await h.nb("feature/wallet-dev");
      await h.c("V1");
      await h.nb("feature/stacked");
      await h.c("Z1");
      await h.sync();
      scene.trackPortal("feature/wallet");
      await scene.pullRequest(4, "feature/stacked", { baseRef: "feature/wallet-dev" });
      await scene.pullRequest(6, "feature/wallet", { repositoryId: portalId, title: "Wallet UI" });
      await scene.pullRequest(8, "feature/wallet", {
        title: "Wallet",
        links: [{ owner: "acme", repo: "portal", number: 6 }],
      });
      await scene.group();
      const before = snapshot(scene);

      expect(await scene.group()).toEqual(idle(1));
      expect(snapshot(scene)).toEqual(before);
      expect(before.features.length).toBeGreaterThan(1);
    }),
  );

  // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
  it.skipIf(process.platform === "win32")(
    "7. a manual link made while the run reads is not overwritten: the write is refused",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/racing");
      await h.c("R1");
      await h.sync();
      let manualFeature = "";

      const result = await runWithGitHeld(
        "rev-list",
        () => scene.group(),
        () => {
          const at = new Date("2026-11-02T00:00:30Z");
          manualFeature = createFeature(
            h.database,
            { source: "manual", title: "Mine", kind: "bug" },
            at,
          ).id;
          setManualMember(
            h.database,
            {
              repositoryId: h.repositoryId,
              branchName: "feature/racing",
              featureId: manualFeature,
              role: "main",
            },
            at,
          );
        },
      );

      expect(result.counts).toMatchObject({ created: 0, refused: 1 });
      expect(getMember(h.database, h.repositoryId, "feature/racing")).toMatchObject({
        featureId: manualFeature,
        source: "manual",
      });
      expect(listFeatures(h.database)).toHaveLength(1);
    }),
  );

  // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
  it.skipIf(process.platform === "win32")(
    "a repo renamed while the run reads: nothing is written",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/renamed");
      await h.c("N1");
      await h.sync();

      const result = await runWithGitHeld(
        "rev-list",
        () => scene.group(),
        () => {
          updateRepository(h.database, h.repositoryId, { name: "backend-next" });
        },
      );

      expect(result).toMatchObject({ outcome: "skipped", reason: "repository-changed" });
      expect(listFeatures(h.database)).toEqual([]);
    }),
  );

  it.each([
    ["a manual member of the newer feature is unlinked from the older", "feature/b", "feature/a"],
    ["a member of the older feature is unlinked from the newer", "feature/a", "feature/b"],
  ])(
    "8. no automatic merge when %s: a suggestion, and the unlink stays",
    async (_, memberOf, unlinkedFrom) => {
      await inScene(async (scene) => {
        const { h } = scene;
        for (const name of ["feature/a", "feature/b", "feature/m"]) {
          /* eslint-disable no-await-in-loop */
          await h.sw("dev");
          await h.nb(name);
          await h.c(name.slice(-1).toUpperCase());
          /* eslint-enable no-await-in-loop */
        }
        await h.sync();
        await scene.group();
        const ownFeature = scene.featureOf(memberOf) ?? "";
        const otherFeature = scene.featureOf(unlinkedFrom) ?? "";
        const at = new Date("2026-11-02T12:00:00Z");
        const m = { repositoryId: h.repositoryId, branchName: "feature/m" };
        setManualMember(h.database, { ...m, featureId: ownFeature, role: "env-copy" }, at);
        unlinkManually(h.database, m, otherFeature, at);
        await scene.pullRequest(12, "feature/b", { baseRef: "feature/a" });

        const result = await scene.group();

        expect(result.counts).toMatchObject({ merged: 0, placed: 0 });
        expect(getFeature(h.database, otherFeature)?.id).toBe(otherFeature);
        expect(getFeature(h.database, ownFeature)?.id).toBe(ownFeature);
        expect(isManuallyUnlinked(h.database, m, otherFeature)).toBe(true);
        expect(getMember(h.database, h.repositoryId, "feature/m")).toMatchObject({
          featureId: ownFeature,
          source: "manual",
        });
        expect(
          listSuggestions(h.database, { state: "open", branchName: "feature/b" }).map(
            ({ kind, target }) => [kind, target],
          ),
        ).toEqual([
          ["pr-base", { type: "branch", repositoryId: h.repositoryId, branchName: "feature/a" }],
        ]);
      })();
    },
  );

  // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
  it.skipIf(process.platform === "win32").each([
    ["the merging branch was made manual", "manual"],
    ["the merging branch moved to another feature", "moved"],
    ["the merging branch is no longer a main", "role"],
    ["the newer feature got a manual title", "title"],
    ["the newer feature got a hold", "hold"],
    ["the merging branch was unlinked from the older feature", "unlink-branch"],
    ["a manual member of the newer feature was unlinked from the older", "unlink-member"],
  ] as const)("7. a merge is refused when, while the run reads, %s", async (_, change) => {
    await inScene(async (scene) => {
      const { h } = scene;
      for (const name of ["feature/a", "feature/b", "feature/m"]) {
        /* eslint-disable no-await-in-loop */
        await h.sw("dev");
        await h.nb(name);
        await h.c(name.slice(-1).toUpperCase());
        /* eslint-enable no-await-in-loop */
      }
      await h.sync();
      await scene.group();
      const older = scene.featureOf("feature/a") ?? "";
      const newer = scene.featureOf("feature/b") ?? "";
      const before = new Date("2026-11-02T12:00:00Z");
      const b = { repositoryId: h.repositoryId, branchName: "feature/b" };
      const m = { repositoryId: h.repositoryId, branchName: "feature/m" };
      setManualMember(h.database, { ...m, featureId: newer, role: "env-copy" }, before);
      await scene.pullRequest(12, "feature/b", { baseRef: "feature/a" });
      const at = new Date("2026-11-02T12:30:00Z");

      const result = await runWithGitHeld(
        "rev-list",
        () => scene.group(),
        () => {
          if (change === "manual") {
            setManualMember(h.database, { ...b, featureId: newer, role: "main" }, at);
          } else if (change === "moved") {
            const other = createFeature(
              h.database,
              { source: "auto", title: "Other", kind: "feature" },
              at,
            ).id;
            setAutomaticMember(h.database, { ...b, featureId: other, role: "main" }, at);
          } else if (change === "role") {
            setAutomaticMember(h.database, { ...b, featureId: newer, role: "env-copy" }, at);
          } else if (change === "title") {
            applyManualFeatureUpdate(h.database, newer, { title: "Mine" }, at);
          } else if (change === "hold") {
            setFeatureHold(h.database, newer, "uat", "wait", at);
          } else if (change === "unlink-branch") {
            unlinkManually(h.database, b, older, at);
          } else {
            unlinkManually(h.database, m, older, at);
          }
        },
      );

      expect(result.counts).toMatchObject({ merged: 0 });
      expect(result.counts.refused).toBeGreaterThan(0);
      expect(getFeature(h.database, newer)?.id).toBe(newer);
      expect(scene.featureOf("feature/b")).not.toBe(older);
      if (change === "unlink-branch") {
        expect(scene.featureOf("feature/b")).toBe(newer);
        expect(isManuallyUnlinked(h.database, b, older)).toBe(true);
      }
      if (change === "unlink-member") {
        expect(isManuallyUnlinked(h.database, m, older)).toBe(true);
      }
    })();
  });

  // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
  it.skipIf(process.platform === "win32")(
    "7. a target archived while the run reads gets no new member",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/wallet");
      const w1 = await h.c("W1");
      const w2 = await h.c("W2");
      await h.sync();
      await scene.group();
      const wallet = scene.featureOf("feature/wallet") ?? "";
      await h.nb("feature/wallet--uat", "uat");
      await cherryPickX(h, w1);
      await cherryPickX(h, w2);
      await h.sync();

      const result = await runWithGitHeld(
        "rev-list",
        () => scene.group(),
        () => archiveFeature(h.database, wallet, new Date("2026-11-02T00:00:30Z")),
      );

      expect(result.counts).toMatchObject({ placed: 0, refused: 1 });
      expect(scene.featureOf("feature/wallet--uat")).toBeUndefined();
    }),
  );

  // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
  it.skipIf(process.platform === "win32")(
    "7. a feature merged into another while the run reads is not refreshed onto the survivor",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/first");
      await h.c("F1");
      await h.sw("dev");
      await h.nb("feature/second");
      await h.c("S1");
      await h.sync();
      await scene.group();
      const first = scene.featureOf("feature/first") ?? "";
      const second = scene.featureOf("feature/second") ?? "";
      await scene.pullRequest(30, "feature/second", { title: "Second work" });

      const result = await runWithGitHeld(
        "rev-list",
        () => scene.group(),
        () => mergeFeatures(h.database, first, second, new Date("2026-11-02T00:00:30Z")),
      );

      expect(result.counts.refreshed).toBe(0);
      expect(getFeature(h.database, second)).toMatchObject({ id: first, title: "feature/first" });
    }),
  );

  it(
    "a failed read withdraws none of the suggestions it could not check",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/parent");
      await h.c("P1");
      await h.nb("feature/kid");
      await h.c("K1");
      await h.sync();
      await scene.group();
      const open = listSuggestions(h.database, { state: "open" });
      expect(open.map(({ branchName, kind }) => [branchName, kind])).toEqual([
        ["feature/kid", "forked-from-feature-branch"],
      ]);

      const result = await scene.group({ mirrorPathOf: () => join(h.mirrorPath, "gone.git") });

      expect(result.counts).toMatchObject({ withdrawn: 0, skippedBranches: 2 });
      expect(listSuggestions(h.database, { state: "open" })).toEqual(open);
    }),
  );

  it(
    "a link is never dated before its branch was first seen, so a slow clock reads as no reuse",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/early");
      await h.c("E1");
      await h.sync();
      const firstSeenAt = h.stored("feature/early")?.firstSeenAt;

      await scene.group({ at: new Date("2026-10-01T00:00:00Z") });

      expect(getMember(h.database, h.repositoryId, "feature/early")?.linkedAt).toBe(firstSeenAt);
      expect(await scene.group()).toEqual(idle());
    }),
  );

  it(
    "reports manual members whose branch name was reused",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/again");
      await h.c("G1");
      await h.sync();
      const mine = createFeature(
        h.database,
        { source: "manual", title: "Mine", kind: "feature" },
        new Date("2026-10-01T00:00:00Z"),
      ).id;
      setManualMember(
        h.database,
        {
          repositoryId: h.repositoryId,
          branchName: "feature/again",
          featureId: mine,
          role: "main",
        },
        new Date("2026-10-01T00:00:00Z"),
      );

      const result = await scene.group();

      expect(result).toMatchObject({
        outcome: "grouped",
        reusedManualMembers: [
          { repositoryId: h.repositoryId, branchName: "feature/again", featureId: mine },
        ],
      });
    }),
  );

  it(
    "an earlier branch's member doesn't make its feature a target for the new branch's copies",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/reused");
      const r1 = await h.c("R1");
      const r2 = await h.c("R2");
      await h.sync();
      const old = createFeature(
        h.database,
        { source: "auto", title: "Old work", kind: "feature" },
        new Date("2026-10-01T00:00:00Z"),
      ).id;
      setAutomaticMember(
        h.database,
        {
          repositoryId: h.repositoryId,
          branchName: "feature/reused",
          featureId: old,
          role: "main",
        },
        new Date("2026-10-01T00:00:00Z"),
      );
      await h.nb("reused-copy", "uat");
      await h.cpick("reused-copy", r1);
      await h.cpick("reused-copy", r2);
      await h.sync();

      await scene.group();

      const reused = scene.featureOf("feature/reused");
      expect(reused).toBeDefined();
      expect(reused).not.toBe(old);
      expect(scene.featureOf("reused-copy")).toBe(reused);
    }),
  );

  // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
  it.skipIf(process.platform === "win32")(
    "a change-set cache spares unchanged and deleted branches; a new head, environment tip or fork point misses",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/one");
      const o1 = await h.c("O1");
      await h.c("O2");
      await h.sw("dev");
      await h.nb("feature/two");
      await h.c("T1");
      await h.sw("dev");
      await h.nb("feature/gone");
      await h.c("G1");
      await h.sync();
      await h.sw("dev");
      await h.repo.git(["branch", "--quiet", "-D", "feature/gone"]);
      await h.sync();
      const changeSetCache = createChangeSetCache();
      const cached = () => countGitCalls(() => scene.group({ changeSetCache }));
      const graphReads = (calls: readonly string[]) =>
        calls.filter((call) => call.includes("rev-list --topo-order")).length;
      const first = await cached();

      const steady = await cached();
      await h.sw("feature/one");
      await h.c("O3");
      await h.sync();
      const newHead = await cached();
      await h.sw("dev");
      await h.c("D1");
      await h.sync();
      const newTip = await cached();
      const one = h.stored("feature/one");
      upsertTrackedBranches(
        h.database,
        h.repositoryId,
        [
          {
            name: "feature/one",
            headSha: one?.headSha ?? "",
            forkPoint: { action: "set", sha: o1, forkedFrom: "dev" },
          },
        ],
        new Date("2026-11-01T12:00:00Z"),
      );
      const newForkPoint = await cached();

      expect(h.stored("feature/gone")?.deletedAt).not.toBeNull();
      expect(graphReads(first.calls)).toBe(3);
      // Per repo: the environment tips, then the author emails (two processes).
      expect(steady.result).toEqual(idle());
      expect(graphReads(steady.calls)).toBe(0);
      expect(steady.calls.length).toBeLessThanOrEqual(3);
      expect(graphReads(newHead.calls)).toBe(1);
      expect(graphReads(newTip.calls)).toBe(3);
      expect(graphReads(newForkPoint.calls)).toBe(1);
    }),
  );

  // Skipped on Windows: a #!/bin/sh git wrapper (countGitCalls/runWithGitHeld)
  it.skipIf(process.platform === "win32")(
    "about 100 branches stay within a bounded number of git processes and a few seconds",
    { timeout: 240_000 },
    inScene(async (scene) => {
      const { h } = scene;
      const count = 100;
      for (let i = 0; i < count; i += 1) {
        const name = `feature/load-${String(i).padStart(3, "0")}`;
        // Built in order: each branch starts from dev.
        /* eslint-disable no-await-in-loop */
        await h.sw("dev");
        await h.nb(name);
        await h.c(`load-${i}-a`);
        await h.c(`load-${i}-b`);
        if (i % 10 === 1) {
          await scene.pullRequest(100 + i, name, {
            baseRef: `feature/load-${String(i - 1).padStart(3, "0")}`,
          });
        }
        /* eslint-enable no-await-in-loop */
      }
      await h.sync();

      const changeSetCache = createChangeSetCache();
      const started = performance.now();
      const first = await countGitCalls(() => scene.group({ changeSetCache }));
      const firstMilliseconds = performance.now() - started;
      const again = performance.now();
      const second = await countGitCalls(() => scene.group({ changeSetCache }));
      const secondMilliseconds = performance.now() - again;

      console.warn(
        `grouping ${count} branches: first run ${first.calls.length} git processes in ${Math.round(firstMilliseconds)} ms, second run ${second.calls.length} in ${Math.round(secondMilliseconds)} ms`,
      );
      expect(first.result.counts).toMatchObject({ created: 90, placed: 10, skippedBranches: 0 });
      expect(second.result).toEqual(idle());
      // computeChangeSet: 4 per branch, 4 more while its patch-ids aren't cached; 2 per repo for emails.
      expect(first.calls.length).toBeLessThanOrEqual(count * 8 + 10);
      // Cached change sets: per repo, the environment tips and the author emails only.
      expect(second.calls.length).toBeLessThanOrEqual(10);
      expect(firstMilliseconds).toBeLessThan(60_000);
    }),
  );

  it(
    "a manual member in a disabled repo turns a merge into a suggestion, the same every run",
    inScene(async (scene) => {
      const { h, portalId } = scene;
      await h.nb("feature/a");
      await h.c("A");
      await h.sw("dev");
      await h.nb("feature/b");
      await h.c("B");
      await h.sw("dev");
      await h.nb("feature/m");
      await h.c("M");
      await h.sync();
      scene.trackPortal("p");
      await scene.group();
      const older = scene.featureOf("feature/a") ?? "";
      const newer = scene.featureOf("feature/b") ?? "";
      const at = new Date("2026-11-02T12:00:00Z");
      setManualMember(
        h.database,
        {
          repositoryId: h.repositoryId,
          branchName: "feature/m",
          featureId: older,
          role: "env-copy",
        },
        at,
      );
      setManualMember(
        h.database,
        { repositoryId: portalId, branchName: "p", featureId: newer, role: "main" },
        at,
      );
      setRepositoryEnabled(h.database, portalId, false);
      await scene.pullRequest(12, "feature/b", { baseRef: "feature/a" });

      const first = await scene.group();
      const second = await scene.group();

      expect(first.counts).toMatchObject({ suggested: 1, merged: 0, refused: 0 });
      expect(second.counts).toMatchObject({ suggested: 0, merged: 0, refused: 0, withdrawn: 0 });
      expect(
        listSuggestions(h.database, { state: "open", branchName: "feature/b" }).map(
          ({ kind }) => kind,
        ),
      ).toEqual(["pr-base"]);
      expect(scene.featureOf("feature/b")).toBe(newer);
      expect(getFeature(h.database, newer)?.id).toBe(newer);
    }),
  );

  it(
    "a feature named on its first run keeps that title on the next, whatever closed PRs its name had",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/x");
      await h.c("X1");
      await h.sync();
      await scene.pullRequest(7, "feature/x", {
        title: "Old closed thing",
        state: "closed",
        headSha: "c".repeat(40),
        closedAt: "2026-10-29T00:00:00Z",
      });

      const first = await scene.group();
      const featureId = scene.featureOf("feature/x") ?? "";
      const title = getFeature(h.database, featureId)?.title;
      const second = await scene.group();

      expect(first.counts).toMatchObject({ created: 1 });
      expect(second).toEqual(idle());
      expect(getFeature(h.database, featureId)?.title).toBe(title);
    }),
  );

  it(
    "withdraws an unreadable branch's suggestion once it is made manual elsewhere and its target is deleted",
    inScene(async (scene) => {
      const { h, portalId } = scene;
      scene.trackPortal("feature/pay", "feature/pay--uat");
      await scene.group();
      const raised = listSuggestions(h.database, { state: "open" }).map(({ branchName, kind }) => [
        branchName,
        kind,
      ]);
      const at = new Date("2026-11-02T12:00:00Z");
      const other = createFeature(h.database, { source: "manual", title: "Mine", kind: "bug" }, at);
      setManualMember(
        h.database,
        {
          repositoryId: portalId,
          branchName: "feature/pay--uat",
          featureId: other.id,
          role: "main",
        },
        at,
      );
      markTrackedBranchesDeleted(h.database, portalId, ["feature/pay"], at);

      const second = await scene.group();

      expect(raised).toEqual([["feature/pay--uat", "env-suffix-name"]]);
      expect(second.counts.withdrawn).toBe(1);
      expect(listSuggestions(h.database, { state: "open" })).toEqual([]);
    }),
  );

  it(
    "drops cached change sets of a repo no longer grouped",
    inScene(async (scene) => {
      const { h } = scene;
      await h.nb("feature/cached");
      await h.c("C1");
      await h.sync();
      const changeSetCache = createChangeSetCache();
      await scene.group({ changeSetCache });
      const filled = changeSetCache.entries.size;
      setRepositoryEnabled(h.database, h.repositoryId, false);

      await scene.group({ changeSetCache });

      expect(filled).toBe(1);
      expect(changeSetCache.entries.size).toBe(0);
    }),
  );
});
