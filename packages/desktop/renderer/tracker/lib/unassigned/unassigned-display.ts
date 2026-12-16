// PT lib/unassigned/unassigned-display.ts. The choices are PT's as they were; the words moved to
// MESSAGES (trackerUnassignedUi), so every function that returns text takes the language last.
import type { FeatureSummary, Repository, TrackedBranch, TrackerError } from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

/** Identifies a branch across repos; git branch names may contain anything but a few characters. */
export const branchKey = (branch: Pick<TrackedBranch, "repositoryId" | "name">): string =>
  JSON.stringify([branch.repositoryId, branch.name]);

/**
 * The `repo:branch` reference core's `link` and `createFeature` take. `owner/name` rather than the
 * label: core tries an `owner/name` match first, and labels may contain `/`. Null without the repo.
 */
export const memberReference = (
  repository: Pick<Repository, "owner" | "name"> | undefined,
  branchName: string,
): string | null =>
  repository === undefined ? null : `${repository.owner}/${repository.name}:${branchName}`;

/** The first 7 characters, as git shows a short SHA. */
export const shortSha = (sha: string): string => sha.slice(0, 7);

/** A starting title from a branch name: its last segment in words, e.g. `feature/login-page` → "Login page". */
export const titleFromBranch = (branchName: string): string => {
  const words = (branchName.split("/").at(-1) ?? "").replace(/[-_.]+/gu, " ").trim();
  return words === "" ? "" : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

/** "3 selected" for the selection bar. */
export const describeSelection = (count: number, language: Language): string =>
  MESSAGES.trackerUnassignedUi(language).selected(count);

/** A failed `createFeature` in plain words; `reloaded` says whether the list was read again. */
export const describeCreateError = (
  error: TrackerError,
  reloaded: boolean,
  language: Language,
): string => {
  const T = MESSAGES.trackerUnassignedUi(language);
  return error.kind === "service-closed" ? T.createClosed : T.createFailed(error.message, reloaded);
};

/** A failed `link` of one branch in plain words. */
export const describeLinkError = (error: TrackerError, language: Language): string => {
  const T = MESSAGES.trackerUnassignedUi(language);
  return error.kind === "service-closed" ? T.linkClosed : T.linkFailed(error.message);
};

export interface LinkOutcome {
  repositoryLabel: string;
  branchName: string;
  /** Null when the branch was linked. */
  error: string | null;
}

/** One line for a run of links, so a partial failure never reads as success. */
export const summariseLinks = (
  outcomes: readonly LinkOutcome[],
  featureId: string,
  language: Language,
): string => {
  const T = MESSAGES.trackerUnassignedUi(language);
  const failed = outcomes.filter(({ error }) => error !== null).length;
  const linked = outcomes.length - failed;
  if (failed === 0) {
    return T.linkedAll(linked, featureId);
  }
  if (linked === 0) {
    return T.linkedNone(failed, featureId);
  }
  return T.linkedSome(linked, outcomes.length, failed, featureId);
};

/** One line per branch for the results list: "backend feature/x: linked" or its error. */
export const describeLinkOutcome = (outcome: LinkOutcome, language: Language): string =>
  MESSAGES.trackerUnassignedUi(language).outcome(
    outcome.repositoryLabel,
    outcome.branchName,
    outcome.error,
  );

/** Features whose id or title contains the search, ignoring case; all of them for an empty search. */
export const searchFeatures = (
  features: readonly FeatureSummary[],
  search: string,
): FeatureSummary[] => {
  const needle = search.trim().toLowerCase();
  if (needle === "") {
    return [...features];
  }
  return features.filter(
    ({ id, title }) => id.toLowerCase().includes(needle) || title.toLowerCase().includes(needle),
  );
};
