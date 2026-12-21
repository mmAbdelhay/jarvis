// PT lib/feature/send-display.ts. The rules are PT's as they were; the words moved to MESSAGES
// (trackerFeatureUi), so every function that returns text takes the language last.
import type {
  ActionConflictSummary,
  EnvironmentStatus,
  FeatureEnvironmentStatus,
  FeatureHold,
  RepositoryEnvironmentStatus,
  TrackerError,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

/**
 * A repo's statuses that leave nothing to send there: already in, held, a PR already open, its
 * stack not merged up yet, or an environment the user set aside (not targeted).
 */
const NOTHING_TO_SEND: ReadonlySet<EnvironmentStatus> = new Set([
  "in",
  "held",
  "pr-open",
  "blocked-by-stack",
  "not-targeted",
]);

/**
 * Whether feature detail offers "Send to <env>": no hold of the feature's covers the environment
 * and at least one repo there still has something to send. Core plans each repo again.
 */
export const canSendTo = (
  cell: Pick<FeatureEnvironmentStatus, "environment" | "repositories">,
  holds: ReadonlyArray<Pick<FeatureHold, "environment">>,
): boolean =>
  !holds.some((hold) => hold.environment === cell.environment) &&
  cell.repositories.some((part) => !NOTHING_TO_SEND.has(part.status));

/**
 * A failed plan in plain words, next to its environment's button; nothing was sent. Core's own
 * message names the environment ("Nothing to send to dev: …"), so this doesn't again.
 */
export const describeSendError = (
  environment: string,
  error: TrackerError,
  language: Language,
): string => {
  const T = MESSAGES.trackerFeatureUi(language);
  if (error.kind === "service-closed") {
    return T.sendClosed(environment);
  }
  if (error.kind === "not-found" && (error.entity === undefined || error.entity === "feature")) {
    return T.sendGone(environment);
  }
  return T.sendFailed(error.message);
};

/** The key a sync copy is planned and its error kept under: one per environment and repo. */
export const syncKey = (environment: string, repositoryId: string): string =>
  `sync:${environment}:${repositoryId}`;

/** Whether a repo's part offers "Sync copy": one of its copies is behind its source. */
export const canSyncCopy = (part: Pick<RepositoryEnvironmentStatus, "copyDrift">): boolean =>
  part.copyDrift.some((drift) => drift.unknown === undefined && drift.behind.length > 0);

/**
 * A kept conflict sits on one of the part's copies: a sync would pick onto a copy whose own
 * resolution is still pending, so it waits until that conflict is continued or aborted.
 */
export const isCopyConflicted = (
  part: Pick<RepositoryEnvironmentStatus, "repositoryId" | "copyDrift">,
  conflicts: ReadonlyArray<Pick<ActionConflictSummary, "repositoryId" | "copyBranch">>,
): boolean =>
  conflicts.some(
    (conflict) =>
      conflict.repositoryId === part.repositoryId &&
      part.copyDrift.some((drift) => drift.copyBranch === conflict.copyBranch),
  );

/** A failed sync plan in plain words, next to its button; nothing was planned. */
export const describeSyncError = (error: TrackerError, language: Language): string =>
  MESSAGES.trackerFeatureUi(language).syncFailed(
    error.kind === "service-closed" ? undefined : error.message,
  );
