import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";
import type { ActionPlan, ForcePushGuardResult } from "@jarvis/core/tracker";

import { runGit } from "../git/run.js";
import { createMirror, fetchMirror, mirrorPath } from "../mirror/mirror-git.js";

import { pushPlannedBranch, pushRewrittenBranch, UnguardedPushError } from "./guarded-push.js";

const guardEntry = (changes: Partial<ForcePushGuardResult>): ForcePushGuardResult => ({
  repositoryId: "repo-1",
  branch: "feature",
  verdict: "allowed",
  refusals: [],
  leaseSha: null,
  protectionKnown: false,
  teammateCommits: [],
  teammatePullRequests: [],
  teammateAuthors: [],
  ...changes,
});

const planWith = (guard: ForcePushGuardResult[]): ActionPlan => ({
  planId: "plan-1",
  kind: "test-noop",
  target: {},
  state: "confirmed",
  steps: [],
  accounts: [],
  expectedConflicts: [],
  guard,
  refused: false,
  needsGuardOverride: false,
  preconditions: [],
  requestedBy: { type: "user" },
  createdAt: "2026-11-11T09:00:00.000Z",
  expiresAt: "2026-11-11T09:30:00.000Z",
});

describe("pushes as the plan guarded them", () => {
  let fixture: FixtureRepo;
  let workspace: string;
  let remote: string;
  let mirror: string;
  const shas: Record<string, string> = {};
  const sha = (name: string) => shas[name] ?? "";

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    await fixture.commit("initial", { "README.md": "hello\n" });
    shas.other = await fixture.commit("other", { "other.txt": "other\n" });
    await fixture.git(["checkout", "--quiet", "HEAD~1"]);
    await fixture.branch("next");
    shas.feature = await fixture.commit("feature", { "a.txt": "a\n" });
    shas.next = await fixture.commit("next", { "a.txt": "a\nb\n" });
    await fixture.git(["branch", "feature", sha("feature")]);
    await fixture.checkout("master");
  });

  afterAll(async () => {
    await fixture.dispose();
  });

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tracker-guarded-push-"));
    remote = join(workspace, "remote.git");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
    mirror = mirrorPath(join(workspace, "mirrors"), "repo-1");
    await createMirror({
      path: mirror,
      remoteUrl: remote,
      committerName: "Tracker Bot",
      committerEmail: "bot@tracker.test",
    });
    await fetchMirror({ path: mirror, timeoutMilliseconds: 60_000 });
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const remoteTip = (branch: string) =>
    runGit([`--git-dir=${remote}`, "rev-parse", "--verify", `refs/heads/${branch}`]);
  const push = (sourceSha: string) => ({
    repositoryId: "repo-1",
    branch: "feature",
    mirrorPath: mirror,
    sourceSha,
  });
  const fastForwardPlan = () =>
    planWith([guardEntry({ leaseSha: sha("feature"), fastForward: true })]);

  it("refuses a fast-forward branch on the rewrite path, before any git", async () => {
    const bogus = { ...push(sha("other")), mirrorPath: join(workspace, "no-mirror") };

    await expect(pushRewrittenBranch(fastForwardPlan(), bogus)).rejects.toThrow(
      new UnguardedPushError(
        "The plan only fast-forwards feature, so it can't be pushed as a rewrite; nothing was pushed.",
      ),
    );
  });

  it("fast-forwards a branch the plan fast-forwards, and refuses to rewrite it", async () => {
    expect(await pushPlannedBranch(fastForwardPlan(), push(sha("other")))).toEqual({
      kind: "not-fast-forward",
    });
    expect(await remoteTip("feature")).toBe(sha("feature"));

    expect(await pushPlannedBranch(fastForwardPlan(), push(sha("next")))).toEqual({
      kind: "pushed",
      upToDate: false,
    });
    expect(await remoteTip("feature")).toBe(sha("next"));
  });

  it("rewrites a branch the plan rewrites, at the guard's lease", async () => {
    const plan = planWith([guardEntry({ leaseSha: sha("feature") })]);

    expect(await pushPlannedBranch(plan, push(sha("other")))).toEqual({
      kind: "pushed",
      upToDate: false,
    });
    expect(await remoteTip("feature")).toBe(sha("other"));
  });

  it("refuses a branch the guard never judged, or refused", async () => {
    await expect(pushPlannedBranch(planWith([]), push(sha("next")))).rejects.toBeInstanceOf(
      UnguardedPushError,
    );
    const refused = planWith([
      guardEntry({ verdict: "refused", refusals: ["environment-branch"] }),
    ]);
    await expect(pushRewrittenBranch(refused, push(sha("next")))).rejects.toBeInstanceOf(
      UnguardedPushError,
    );
    expect(await remoteTip("feature")).toBe(sha("feature"));
  });
});
