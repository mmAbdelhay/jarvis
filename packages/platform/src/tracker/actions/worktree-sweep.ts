import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const WORKTREE_ID = new RegExp(`^(${UUID})-(.+)$`, "u");

/** `<action id>-<repo id>`: one worktree per repo part of a run, named so a sweep knows its owner. */
export const actionWorktreeId = (actionId: string, repositoryId: string): string =>
  `${actionId}-${repositoryId}`;

/** The owner of a worktree directory, or undefined for a name the tracker didn't make. Pure. */
export const parseActionWorktreeId = (
  name: string,
): { actionId: string; repositoryId: string } | undefined => {
  const match = WORKTREE_ID.exec(name);
  return match?.[1] === undefined || match[2] === undefined
    ? undefined
    : { actionId: match[1], repositoryId: match[2] };
};

export interface OrphanWorktreeSweep {
  /** `<data dir>/worktrees`. */
  worktreesRoot: string;
  /** True for an action whose run may still be using its worktrees. */
  isRunning: (actionId: string) => boolean;
  /** True for a worktree, by name, that an open conflict keeps until its continue or abort. */
  isKept: (name: string) => boolean;
  /**
   * Removes one worktree directory, by name, of the given repo, checking again under its mirror lock
   * that no run or open conflict claimed it meanwhile; false when it was left alone for that.
   */
  remove: (name: string, repositoryId: string) => Promise<boolean>;
}

/**
 * Removes worktrees left behind by runs that ended without cleaning up (a crash), skipping running
 * actions, worktrees kept by an open conflict (across restarts too) and names the tracker didn't
 * make. Best effort: a failed removal is left for the next sweep. Returns the names it removed.
 */
export const sweepOrphanWorktrees = async ({
  worktreesRoot,
  isRunning,
  isKept,
  remove,
}: OrphanWorktreeSweep): Promise<string[]> => {
  let entries: Dirent[];
  try {
    entries = await readdir(worktreesRoot, { withFileTypes: true });
  } catch {
    // No worktrees directory yet: nothing ever ran.
    return [];
  }
  const removed: string[] = [];
  for (const entry of entries) {
    const owner = entry.isDirectory() ? parseActionWorktreeId(entry.name) : undefined;
    if (owner === undefined || isRunning(owner.actionId) || isKept(entry.name)) {
      continue;
    }
    try {
      // One at a time: each holds its repo's mirror lock.
      // eslint-disable-next-line no-await-in-loop
      if (await remove(entry.name, owner.repositoryId)) {
        removed.push(entry.name);
      }
    } catch {
      // Left for the next sweep; a stale directory mustn't fail a run.
    }
  }
  return removed;
};
