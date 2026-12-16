import type { ActionPrecondition } from "../model.js";

/** An unconfirmed plan can't be confirmed after this (spec 017 decision 3). */
export const PLAN_LIFETIME_MILLISECONDS = 30 * 60 * 1000;

/** An approval request no one answered expires after this. */
export const APPROVAL_LIFETIME_MILLISECONDS = 24 * 60 * 60 * 1000;

export const addMilliseconds = (at: string, milliseconds: number): string =>
  new Date(Date.parse(at) + milliseconds).toISOString();

const describeSha = (sha: string | null): string => (sha === null ? "no branch" : sha.slice(0, 12));

export interface FreshnessInput {
  preconditions: readonly ActionPrecondition[];
  /** The same branches' SHAs now, read from the mirror. */
  current: readonly ActionPrecondition[];
  /** Undefined when time no longer limits it. */
  expiresAt: string | undefined;
  now: Date;
}

/** Why the plan can no longer run, or undefined while it still describes the repos as they are. */
export const staleReason = ({
  preconditions,
  current,
  expiresAt,
  now,
}: FreshnessInput): string | undefined => {
  if (expiresAt !== undefined && now.getTime() >= Date.parse(expiresAt)) {
    return `It expired at ${expiresAt}.`;
  }
  const currentOf = (expected: ActionPrecondition) =>
    current.find(
      (each) => each.repositoryId === expected.repositoryId && each.branch === expected.branch,
    );
  // A branch the read didn't answer for counts as moved: nothing runs on a guess.
  const moved = preconditions.filter((expected) => currentOf(expected)?.sha !== expected.sha);
  if (moved.length === 0) {
    return undefined;
  }
  const list = moved
    .map((expected) => {
      const found = currentOf(expected);
      const after = found === undefined ? "unread" : describeSha(found.sha);
      return `${expected.branch} (${describeSha(expected.sha)} → ${after})`;
    })
    .join(", ");
  return `A branch it was made from moved: ${list}. Make a new plan.`;
};
