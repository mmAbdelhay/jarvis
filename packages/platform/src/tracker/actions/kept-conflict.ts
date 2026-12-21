import { z } from "zod";

import { ServiceClosedError } from "@jarvis/core/tracker";

import { platformOf } from "../mirror/commit-reads.js";
import { readKeptWorktreeState, readWorktreeFingerprint } from "../mirror/mirror-worktree.js";

import type {
  ActionTools,
  ConflictReference,
  CopyHeadMove,
  WorktreeSession,
} from "./action-tools.js";

/**
 * What a continue needs beyond the record's columns, stored as its `details` (spec 019): which kind
 * stopped, and the PR to open, or the one the push updates.
 */
export const conflictDetailsSchema = z.strictObject({
  kind: z.enum(["send", "sync"]),
  title: z.string().min(1),
  body: z.string(),
  /** The copy's PR still open, which the push updates; null when a new one is opened. */
  openPullRequest: z.number().int().positive().nullable(),
});

export type ConflictDetails = z.infer<typeof conflictDetailsSchema>;

export interface PickLine {
  sha: string;
  subject: string;
}

export interface KeptConflictInput {
  tools: ActionTools;
  actionId: string;
  session: WorktreeSession;
  repositoryId: string;
  featureId: string;
  environment: string;
  environmentBranch: string;
  environmentSha: string;
  copyBranch: string;
  /** The copy's tip before the run; null for a copy the run makes. */
  copySha: string | null;
  sourceBranch: string;
  conflictSha: string;
  files: readonly string[];
  /** Every pick of the run, oldest first; those after `conflictSha` are what's left. */
  picks: readonly PickLine[];
  details: ConflictDetails;
  /** The open conflict this run continues, which closes as this one is recorded. */
  continues?: ConflictReference;
}

/** The picks after `conflictSha`, oldest first; all of them when it isn't listed. Pure. */
export const picksAfter = (picks: readonly PickLine[], conflictSha: string): PickLine[] => {
  const at = picks.findIndex(({ sha }) => sha === conflictSha);
  return picks.slice(at + 1).map(({ sha, subject }) => ({ sha, subject }));
};

/**
 * Records the conflict a pick just stopped on, with the worktree's HEAD and fingerprint as the pick
 * left them, so the worktree is kept for a continue or an abort. Inside the worktree's session.
 */
export const recordKeptConflict = async (input: KeptConflictInput): Promise<void> => {
  const { session, tools } = input;
  const where = {
    mirrorPath: session.mirrorPath,
    worktreePath: session.worktreePath,
    ...platformOf(tools),
  };
  const state = await readKeptWorktreeState(where);
  const fingerprint = await readWorktreeFingerprint(where);
  await tools.recordConflict(
    {
      actionId: input.actionId,
      repositoryId: input.repositoryId,
      featureId: input.featureId,
      environment: input.environment,
      environmentBranch: input.environmentBranch,
      environmentSha: input.environmentSha,
      copyBranch: input.copyBranch,
      copySha: input.copySha,
      sourceBranch: input.sourceBranch,
      conflictSha: input.conflictSha,
      conflictingFiles: [...input.files],
      remainingPicks: picksAfter(input.picks, input.conflictSha),
      details: input.details,
      worktreePath: session.worktreePath,
      worktreeHead: state.head,
      worktreeFingerprint: fingerprint,
    },
    input.continues,
  );
};

/** The outcome line of a part stopped on a kept conflict; no local path. */
export const describeKeptConflict = (
  label: string,
  sha: string,
  copyBranch: string,
  files: readonly string[],
): string =>
  `${label}: conflict: cherry-picking ${sha.slice(0, 12)} onto ${copyBranch} conflicts in ${files.join(", ")}; nothing was pushed. The worktree is kept: resolve and stage it there, then continue, or abort.`;

/**
 * Tracks a copy an action fast-forwarded (sync copy, or a continue of one), so its status reads the
 * push at once. The outcome line when it couldn't: the next sync tracks it then.
 */
export const trackPushedCopy = async (
  tools: Pick<ActionTools, "recordCopyHead" | "describeFailure">,
  label: string,
  move: CopyHeadMove,
): Promise<string[]> => {
  const later = `the next sync tracks its new head`;
  try {
    return (await tools.recordCopyHead(move))
      ? []
      : [`${label}: ${move.branch} moved in the tracker since the plan; ${later}.`];
  } catch (error) {
    if (error instanceof ServiceClosedError) {
      throw error;
    }
    return [
      `${label}: couldn't track ${move.branch}'s new head (${tools.describeFailure(error)}); ${later}.`,
    ];
  }
};
