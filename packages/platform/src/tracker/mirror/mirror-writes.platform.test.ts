import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createFixtureRepo } from "../__fixtures__/index.js";
import type { FixtureRepo } from "../__fixtures__/index.js";
import { isKeptWorktreeUnchanged } from "../actions/kept-worktree.js";
import { runGit } from "../git/run.js";

import { deleteRemoteBranch, restoreRemoteBranch } from "./mirror-delete.js";
import { createMirror, fetchMirror, mirrorPath } from "./mirror-git.js";
import { listUnrelatedCommits, trialMerge } from "./mirror-merge.js";
import { pushBranch, pushFastForward, readRemoteBranchSha } from "./mirror-push.js";
import { readOldParentTip, rebaseOnto } from "./mirror-rebase.js";
import {
  assertWorktreeOfMirror,
  cherryPickCommits,
  commitResolution,
  createWorktree,
  hasSequencer,
  listCommitsBetween,
  readCommitTree,
  readKeptWorktreeState,
  readWorktreeFingerprint,
  removeWorktree,
  writeIndexTree,
} from "./mirror-worktree.js";

// Jarvis-only: `runGit` stops a timed-out command by process group off `win32`, so every timed git
// run of the mirror write layer must get the host OS from the entry point (plan.md rule 4).
const timedGitPlatforms = vi.hoisted(() => [] as Array<NodeJS.Platform | undefined>);

// Records the platform of each timed run; the real git still runs.
vi.mock("../git/run.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../git/run.js")>();
  return {
    ...actual,
    runGit: (...args: Parameters<typeof actual.runGit>) => {
      const [, options = {}] = args;
      if (options.timeoutMilliseconds !== undefined) {
        timedGitPlatforms.push(options.platform);
      }
      return actual.runGit(...args);
    },
  };
});

describe("the mirror write layer's platform option", { timeout: 60_000 }, () => {
  const platform = "linux" as const;
  const committer = { committerName: "Tracker Bot", committerEmail: "bot@tracker.test" };
  let fixture: FixtureRepo;
  let workspace: string;
  let remote: string;
  let mirror: string;
  let worktreesRoot: string;
  const shas: Record<string, string> = {};
  const sha = (name: string) => shas[name] ?? "";

  const platformsOf = async (run: () => Promise<unknown>) => {
    timedGitPlatforms.length = 0;
    await run();
    return [...new Set(timedGitPlatforms)];
  };

  beforeAll(async () => {
    fixture = await createFixtureRepo();
    shas.initial = await fixture.commit("initial", { "README.md": "hello\n" });
    await fixture.branch("dev");
    shas.dev = await fixture.commit("dev", { "dev.txt": "dev\n" });
    await fixture.checkout("master");
    await fixture.branch("feature/a");
    shas.feature = await fixture.commit("feature", { "a.txt": "a\n" });
    await fixture.checkout("master");
    await fixture.branch("clash");
    shas.clash = await fixture.commit("clash", { "a.txt": "clash\n" });
    await fixture.checkout("master");
    workspace = await mkdtemp(join(tmpdir(), "tracker-write-platform-"));
    remote = join(workspace, "remote.git");
    worktreesRoot = join(workspace, "data", "worktrees");
    await runGit(["clone", "--quiet", "--bare", "--", fixture.dir, remote]);
    mirror = mirrorPath(join(workspace, "data", "mirrors"), "repo-1");
    await createMirror({ path: mirror, remoteUrl: remote, ...committer });
    await fetchMirror({ path: mirror, timeoutMilliseconds: 60_000 });
  });

  afterAll(async () => {
    try {
      await fixture?.dispose();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("passes the given platform to every timed git run", async () => {
    const options = { platform };
    const merges = await platformsOf(async () => {
      await trialMerge(mirror, sha("feature"), "dev", options);
      await listUnrelatedCommits(mirror, sha("feature"), "dev", [sha("feature")], options);
    });

    let path = "";
    let picked = "";
    const worktree = await platformsOf(async () => {
      path = await createWorktree({
        mirrorPath: mirror,
        worktreesRoot,
        id: "pick",
        startSha: sha("dev"),
        ...committer,
        platform,
      });
      const result = await cherryPickCommits({
        mirrorPath: mirror,
        worktreePath: path,
        shas: [sha("feature")],
        ...committer,
        platform,
      });
      picked = result.picked[0]?.newSha ?? "";
      const kept = { mirrorPath: mirror, worktreePath: path, platform };
      const fingerprint = await readWorktreeFingerprint(kept);
      await isKeptWorktreeUnchanged(
        { worktreePath: path, worktreeFingerprint: fingerprint },
        mirror,
        options,
      );
      await readKeptWorktreeState(kept);
      await hasSequencer(kept);
      const tree = await writeIndexTree(kept);
      await assertWorktreeOfMirror(mirror, path, options);
      await readCommitTree(mirror, picked, options);
      await listCommitsBetween(mirror, sha("dev"), picked, options);
      await commitResolution({
        mirrorPath: mirror,
        tree,
        parent: sha("dev"),
        pickedSha: sha("feature"),
        ...committer,
        platform,
      });
      await removeWorktree({ mirrorPath: mirror, worktreesRoot, path, platform });
    });

    const pushes = await platformsOf(async () => {
      const copy = { mirrorPath: mirror, branch: "feature/a--dev", remoteUrl: remote, platform };
      await pushBranch({ ...copy, sourceSha: picked, expectedSha: null });
      await pushFastForward({ ...copy, sourceSha: picked, expectedSha: picked });
      await readRemoteBranchSha(mirror, copy.branch, { remoteUrl: remote, platform });
      await deleteRemoteBranch({ ...copy, expectedSha: picked });
      await restoreRemoteBranch({ ...copy, sha: picked });
    });

    const rebases = await platformsOf(async () => {
      const head = await createWorktree({
        mirrorPath: mirror,
        worktreesRoot,
        id: "rebase",
        startSha: sha("feature"),
        ...committer,
        platform,
      });
      await rebaseOnto({
        mirrorPath: mirror,
        worktreePath: head,
        headSha: sha("feature"),
        newBase: sha("dev"),
        upstream: sha("initial"),
        ...committer,
        platform,
      });
      await readOldParentTip({
        mirrorPath: mirror,
        headSha: sha("feature"),
        parentHeadSha: sha("dev"),
        mainSha: sha("initial"),
        staleCopyShas: [sha("feature")],
        platform,
      });
      await removeWorktree({ mirrorPath: mirror, worktreesRoot, path: head, platform });
    });

    expect(merges).toEqual([platform]);
    expect(worktree).toEqual([platform]);
    expect(pushes).toEqual([platform]);
    expect(rebases).toEqual([platform]);
  });

  // T1 review: the paths a happy run never takes. A delete whose lease is stale reads the remote
  // back; a worktree add that fails removes what it made; a conflicting rebase aborts.
  it("passes it on the stale-lease, failed-worktree and rebase-conflict paths too", async () => {
    const failures = await platformsOf(async () => {
      const stale = await deleteRemoteBranch({
        mirrorPath: mirror,
        branch: "feature/a",
        remoteUrl: remote,
        expectedSha: sha("initial"),
        platform,
      });
      expect(stale).toEqual({ kind: "lease-failed" });
      await expect(
        createWorktree({
          mirrorPath: mirror,
          worktreesRoot,
          id: "missing-start",
          startSha: "f".repeat(40),
          ...committer,
          platform,
        }),
      ).rejects.toThrow();
      const head = await createWorktree({
        mirrorPath: mirror,
        worktreesRoot,
        id: "clash",
        startSha: sha("feature"),
        ...committer,
        platform,
      });
      const clash = await rebaseOnto({
        mirrorPath: mirror,
        worktreePath: head,
        headSha: sha("feature"),
        newBase: sha("clash"),
        upstream: sha("initial"),
        ...committer,
        platform,
      });
      expect(clash).toEqual({ conflict: true, files: ["a.txt"] });
      await removeWorktree({ mirrorPath: mirror, worktreesRoot, path: head, platform });
    });

    expect(failures).toEqual([platform]);
  });
});
