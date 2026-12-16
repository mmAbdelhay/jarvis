import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { actionWorktreeId, parseActionWorktreeId, sweepOrphanWorktrees } from "./worktree-sweep.js";

const actionId = "0b7c3c1e-8d5a-4f0e-9a51-2a6f1c3b9d10";
const runningId = "7f1e2d3c-4b5a-4c6d-8e9f-0a1b2c3d4e5f";
const repositoryId = "5d1c0f8e-2b3a-4c5d-9e8f-7a6b5c4d3e2f";

describe("actionWorktreeId", () => {
  it("reads back the action and repo it was made from", () => {
    expect(parseActionWorktreeId(actionWorktreeId(actionId, repositoryId))).toEqual({
      actionId,
      repositoryId,
    });
  });

  it("doesn't claim a name the tracker didn't make", () => {
    expect(parseActionWorktreeId("notes")).toBeUndefined();
    expect(parseActionWorktreeId(`${actionId}-`)).toBeUndefined();
    expect(parseActionWorktreeId(`${actionId.toUpperCase()}-repo`)).toBeUndefined();
  });
});

describe("sweepOrphanWorktrees", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tracker-sweep-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  // Skipped on Windows: a symlink needs extra rights there.
  it.skipIf(process.platform === "win32")(
    "removes orphans only: not a running action's, not a name it didn't make, not a file",
    async () => {
      const orphan = actionWorktreeId(actionId, repositoryId);
      const running = actionWorktreeId(runningId, repositoryId);
      await mkdir(join(root, orphan));
      await mkdir(join(root, running));
      await mkdir(join(root, "someone-elses"));
      await writeFile(join(root, actionWorktreeId(actionId, "file")), "");
      await symlink(join(root, "someone-elses"), join(root, actionWorktreeId(actionId, "link")));
      const removed: Array<[string, string]> = [];

      const result = await sweepOrphanWorktrees({
        worktreesRoot: root,
        isRunning: (id) => id === runningId,
        isKept: () => false,
        remove: (name, repository) => {
          removed.push([name, repository]);
          return Promise.resolve(true);
        },
      });

      expect(result).toEqual([orphan]);
      expect(removed).toEqual([[orphan, repositoryId]]);
    },
  );

  it("leaves a worktree an open conflict keeps, though its action isn't running", async () => {
    const kept = actionWorktreeId(actionId, "repo-a");
    const orphan = actionWorktreeId(actionId, "repo-b");
    await mkdir(join(root, kept));
    await mkdir(join(root, orphan));
    const removed: string[] = [];

    const result = await sweepOrphanWorktrees({
      worktreesRoot: root,
      isRunning: () => false,
      isKept: (name) => name === kept,
      remove: (name) => {
        removed.push(name);
        return Promise.resolve(true);
      },
    });

    expect(result).toEqual([orphan]);
    expect(removed).toEqual([orphan]);
  });

  it("goes on past a removal that fails, leaving it for the next sweep", async () => {
    const first = actionWorktreeId(actionId, "repo-a");
    const second = actionWorktreeId(actionId, "repo-b");
    await mkdir(join(root, first));
    await mkdir(join(root, second));

    const result = await sweepOrphanWorktrees({
      worktreesRoot: root,
      isRunning: () => false,
      isKept: () => false,
      remove: (name) =>
        name === first ? Promise.reject(new Error("busy")) : Promise.resolve(true),
    });

    expect(result).toEqual([second]);
  });

  it("doesn't count a worktree its last check left alone as removed", async () => {
    const claimed = actionWorktreeId(actionId, "repo-a");
    await mkdir(join(root, claimed));

    const result = await sweepOrphanWorktrees({
      worktreesRoot: root,
      isRunning: () => false,
      isKept: () => false,
      remove: () => Promise.resolve(false),
    });

    expect(result).toEqual([]);
  });

  it("does nothing when no worktree was ever made", async () => {
    const result = await sweepOrphanWorktrees({
      worktreesRoot: join(root, "missing"),
      isRunning: () => false,
      isKept: () => false,
      remove: () => Promise.reject(new Error("must not run")),
    });

    expect(result).toEqual([]);
  });
});
