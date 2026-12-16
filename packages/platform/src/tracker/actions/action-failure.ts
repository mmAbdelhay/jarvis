import type { ActionOutcome } from "@jarvis/core/tracker";

import { GitError } from "../git/run.js";

/** A run that failed after doing part of its work, e.g. one repo of two: the outcome says what was done. */
export class ActionFailedWithOutcome extends Error {
  constructor(
    message: string,
    readonly outcome: ActionOutcome,
  ) {
    super(message);
    this.name = "ActionFailedWithOutcome";
  }
}

/** What stands in for a local path in text bound for the activity log and agents. */
export const LOCAL_PATH_PLACEHOLDER = "<local path>";

// Lines git writes to stderr; an executor's own error text never starts this way.
const GIT_OUTPUT_LINE = /^\s*(?:fatal|error|warning|hint|remote):/u;

const escapeForPattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * Text an executor wrote, cleaned for the activity log and agents (spec 017 note): a path under one
 * of `privatePaths` (the data directory, home, temp) becomes a placeholder. A root counts when no
 * path-segment character comes before it (so `=`, `(`, `:`, `,` or `/` may) and a non-word
 * character or the end comes after it, so `feature/tmp-x` and `/tmpfile` stay. Its tail runs to the
 * next quote or the end of the line: directory names can hold spaces. Executors still write fixed
 * messages; this is the backstop.
 */
export const sanitizeActionText = (text: string, privatePaths: readonly string[]): string => {
  // Longest first, so a path inside another is replaced as the longer one.
  const roots = [...new Set(privatePaths)]
    .filter((path) => path.length > 1)
    .toSorted((first, second) => second.length - first.length);
  return roots.reduce(
    (cleaned, root) =>
      cleaned.replace(
        // The tail may follow "/" or, on Windows, "\".
        new RegExp(`(?<![\\w.-])${escapeForPattern(root)}(?:[/\\\\][^'"\`\\n]*|(?=\\W|$))`, "gmu"),
        LOCAL_PATH_PLACEHOLDER,
      ),
    text,
  );
};

/** An outcome with every line cleaned of local paths; its wording, git-like or not, is kept. */
export const sanitizeActionOutcome = (
  outcome: ActionOutcome,
  privatePaths: readonly string[],
): ActionOutcome => ({
  summary: sanitizeActionText(outcome.summary, privatePaths),
  details: outcome.details.map((detail) => sanitizeActionText(detail, privatePaths)),
  ...(outcome.branches === undefined
    ? {}
    : {
        branches: outcome.branches.map((branch) => ({
          ...branch,
          reason: branch.reason === null ? null : sanitizeActionText(branch.reason, privatePaths),
        })),
      }),
});

/**
 * Why a run failed, for the activity log and agents: a fixed message for a git failure, whose
 * message holds its arguments (paths) and stderr; otherwise the error's message without local
 * paths and without whole lines of git output.
 */
export const describeActionFailure = (error: unknown, privatePaths: readonly string[]): string => {
  if (error instanceof GitError) {
    return error.timedOut ? "A git command timed out." : "A git command failed.";
  }
  const message = error instanceof Error ? error.message : String(error);
  const kept = message
    .split("\n")
    .filter((line) => !GIT_OUTPUT_LINE.test(line))
    .join("\n");
  return sanitizeActionText(kept, privatePaths);
};
