import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type {
  Action,
  ActionOutcome,
  ActionConflictDetails,
  ActionConflictPick,
  ActionConflictState,
  ActionConflictSummary,
} from "@jarvis/core/tracker";

import { ConflictError } from "@jarvis/core/tracker";

import { getAction, transitionAction } from "./actions.js";
import { inTransaction } from "./transaction.js";

export type { ActionConflictState } from "@jarvis/core/tracker";

/** A commit still to pick onto the copy, after the one that conflicted. */
export type ConflictPick = ActionConflictPick;

/**
 * One repo part of an action stopped on a cherry-pick conflict (spec 019), with what a continue or
 * an abort needs. Core only: `worktreePath` is local, so it never reaches an outcome or an agent
 * as is.
 */
export interface ActionConflict {
  actionId: string;
  repositoryId: string;
  featureId: string;
  environment: string;
  environmentBranch: string;
  /** The environment branch's SHA the copy was made from. */
  environmentSha: string;
  copyBranch: string;
  /** The copy's tip on the remote when the run started; null when it didn't exist yet. */
  copySha: string | null;
  /** The member the copy copies. */
  sourceBranch: string;
  /** The commit whose pick conflicted. */
  conflictSha: string;
  conflictingFiles: string[];
  /** Oldest first, after `conflictSha`. */
  remainingPicks: ConflictPick[];
  /** The kind's own data a continue needs (e.g. the PR's title and body); the kind checks it. */
  details: unknown;
  worktreePath: string;
  /** The worktree's HEAD at the conflict: the last good pick. */
  worktreeHead: string;
  /** `readWorktreeFingerprint` at the conflict, so an agent's abort can tell nothing was touched. */
  worktreeFingerprint: string;
  state: ActionConflictState;
  continuedBy: string | null;
  createdAt: string;
  closedAt: string | null;
}

export type NewActionConflict = Omit<ActionConflict, "state" | "continuedBy" | "closedAt">;

export type ActionConflictClosing =
  | { state: "aborted" | "failed"; at: string }
  | { state: "continued"; at: string; continuedBy: string };

const parseJson = <Value>(text: unknown, fallback: Value): Value => {
  if (typeof text !== "string") {
    return fallback;
  }
  try {
    return JSON.parse(text) as Value;
  } catch {
    return fallback;
  }
};

const optionalText = (value: unknown): string | null => (typeof value === "string" ? value : null);

const toConflict = (row: Record<string, unknown>): ActionConflict => ({
  actionId: String(row.action_id),
  repositoryId: String(row.repository_id),
  featureId: String(row.feature_id),
  environment: String(row.environment),
  environmentBranch: String(row.environment_branch),
  environmentSha: String(row.environment_sha),
  copyBranch: String(row.copy_branch),
  copySha: optionalText(row.copy_sha),
  sourceBranch: String(row.source_branch),
  conflictSha: String(row.conflict_sha),
  conflictingFiles: parseJson<string[]>(row.conflicting_files, []),
  remainingPicks: parseJson<ConflictPick[]>(row.remaining_picks, []),
  details: parseJson<unknown>(row.details, {}),
  worktreePath: String(row.worktree_path),
  worktreeHead: String(row.worktree_head),
  worktreeFingerprint: String(row.worktree_fingerprint),
  state: String(row.state) as ActionConflictState,
  continuedBy: optionalText(row.continued_by),
  createdAt: String(row.created_at),
  closedAt: optionalText(row.closed_at),
});

/** What agents may read of a conflict: field by field, so the worktree's path never comes along. */
export const toConflictSummary = (conflict: ActionConflict): ActionConflictSummary => ({
  actionId: conflict.actionId,
  repositoryId: conflict.repositoryId,
  featureId: conflict.featureId,
  environment: conflict.environment,
  environmentBranch: conflict.environmentBranch,
  copyBranch: conflict.copyBranch,
  sourceBranch: conflict.sourceBranch,
  conflictSha: conflict.conflictSha,
  conflictingFiles: [...conflict.conflictingFiles],
  remainingPicks: conflict.remainingPicks.map(({ sha, subject }) => ({ sha, subject })),
  state: conflict.state,
  continuedBy: conflict.continuedBy,
  createdAt: conflict.createdAt,
  closedAt: conflict.closedAt,
});

/** The summary with the kept worktree's path, for the user's window; a closed one has none. */
export const toConflictDetails = (conflict: ActionConflict): ActionConflictDetails => ({
  ...toConflictSummary(conflict),
  worktreePath: conflict.state === "open" ? conflict.worktreePath : null,
});

export const getActionConflict = (
  database: DatabaseSync,
  actionId: string,
  repositoryId: string,
): ActionConflict | undefined => {
  const row = database
    .prepare("SELECT * FROM action_conflicts WHERE action_id = ? AND repository_id = ?")
    .get(actionId, repositoryId);
  return row === undefined ? undefined : toConflict(row);
};

/** An action's conflicts, oldest first. */
export const listActionConflicts = (database: DatabaseSync, actionId: string): ActionConflict[] =>
  database
    .prepare("SELECT * FROM action_conflicts WHERE action_id = ? ORDER BY created_at, rowid")
    .all(actionId)
    .map(toConflict);

/** Every conflict still waiting for a continue or an abort, oldest first. */
export const listOpenActionConflicts = (database: DatabaseSync): ActionConflict[] =>
  database
    .prepare(`SELECT * FROM action_conflicts WHERE state = 'open' ORDER BY created_at, rowid`)
    .all()
    .map(toConflict);

/**
 * Records a conflict, open. The store refuses it unless its action is running or already in
 * `conflict` (another part of it conflicted first), and refuses a second open one per worktree.
 */
export const insertActionConflict = (
  database: DatabaseSync,
  conflict: NewActionConflict,
): ActionConflict =>
  inTransaction(database, () => {
    database
      .prepare(
        `INSERT INTO action_conflicts (action_id, repository_id, feature_id, environment,
            environment_branch, environment_sha, copy_branch, copy_sha, source_branch, conflict_sha,
            conflicting_files, remaining_picks, details, worktree_path, worktree_head,
            worktree_fingerprint, state, continued_by, created_at, closed_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, NULL)`,
      )
      .run(
        conflict.actionId,
        conflict.repositoryId,
        conflict.featureId,
        conflict.environment,
        conflict.environmentBranch,
        conflict.environmentSha,
        conflict.copyBranch,
        conflict.copySha,
        conflict.sourceBranch,
        conflict.conflictSha,
        JSON.stringify(conflict.conflictingFiles),
        JSON.stringify(conflict.remainingPicks),
        JSON.stringify(conflict.details ?? {}),
        conflict.worktreePath,
        conflict.worktreeHead,
        conflict.worktreeFingerprint,
        conflict.createdAt,
      );
    const stored = getActionConflict(database, conflict.actionId, conflict.repositoryId);
    if (stored === undefined) {
      throw new Error("The conflict record was not stored.");
    }
    return stored;
  });

/**
 * Closes an open conflict, once: two callers racing (a continue and an abort) can't both win.
 * Throws ConflictError when it is missing or already closed.
 */
export const closeActionConflict = (
  database: DatabaseSync,
  actionId: string,
  repositoryId: string,
  closing: ActionConflictClosing,
): ActionConflict =>
  inTransaction(database, () => {
    const continuedBy = closing.state === "continued" ? closing.continuedBy : null;
    const result = database
      .prepare(
        `UPDATE action_conflicts SET state = ?, closed_at = ?, continued_by = ?
          WHERE action_id = ? AND repository_id = ? AND state = 'open'`,
      )
      .run(closing.state, closing.at, continuedBy, actionId, repositoryId);
    const stored = getActionConflict(database, actionId, repositoryId);
    if (result.changes !== 1 || stored === undefined) {
      throw new ConflictError(
        stored === undefined
          ? `Action ${actionId} has no conflict in that repo.`
          : `That conflict of action ${actionId} is already ${stored.state}.`,
      );
    }
    return stored;
  });

/**
 * The names (`<action id>-<repo id>`) of the worktrees open conflicts keep: no sweep may remove
 * them. By name, not path, so a data directory reached through another spelling still matches.
 */
export const listKeptWorktreeNames = (database: DatabaseSync): string[] =>
  database
    .prepare(`SELECT worktree_path FROM action_conflicts WHERE state = 'open'`)
    .all()
    .map((row) => basename(String(row.worktree_path)));

/**
 * Ends a `conflict` action once none of its parts is open: `continued` if a part was continued,
 * `aborted` if every part was aborted, `failed` otherwise. The details stay in the records.
 * Throws ConflictError while a part is still open.
 */
export const settleConflictedAction = (
  database: DatabaseSync,
  actionId: string,
  at: string,
): Action =>
  inTransaction(database, () => {
    const conflicts = listActionConflicts(database, actionId);
    if (conflicts.some(({ state }) => state === "open")) {
      throw new ConflictError(`Action ${actionId} still has a conflict to continue or abort.`);
    }
    const ending = conflicts.some(({ state }) => state === "continued")
      ? "continued"
      : conflicts.length > 0 && conflicts.every(({ state }) => state === "aborted")
        ? "aborted"
        : "failed";
    return transitionAction(database, actionId, "conflict", ending, at, {
      finishedAt: at,
      ...(ending === "aborted" ? { outcome: abortedOutcome(getAction(database, actionId)) } : {}),
    });
  });

/** How a run's summary ends while its conflicts wait: what `abortedOutcome` rewords. */
export const KEPT_TO_CONTINUE = ", kept to continue or abort.";

const ABORTED = "; aborted, nothing of it was pushed.";

/** The run's outcome once every conflict is aborted: nothing is kept to continue any more. Pure. */
export const abortedOutcome = (action: Pick<Action, "outcome"> | undefined): ActionOutcome => {
  const summary = action?.outcome?.summary ?? "Stopped on a conflict.";
  return {
    summary: summary.endsWith(KEPT_TO_CONTINUE)
      ? `${summary.slice(0, -KEPT_TO_CONTINUE.length)}${ABORTED}`
      : `${summary} The conflict was aborted; nothing of it was pushed.`,
    details: action?.outcome?.details ?? [],
  };
};
