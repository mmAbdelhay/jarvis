// PT lib/cleanup/cleanup-display.ts. The row key and the repo filter are PT's as they were; the
// words moved to MESSAGES (trackerCleanupUi), so each table PT exported as a constant is now a
// function of the language (REASON_LABELS → reasonLabel, UNKNOWN → unknownValue) and every
// function that returns text takes the language last. PT's lib/cleanup/branch-deletion.ts (the
// delete selection, plan and result wording) is P4.
import type { CleanupItem, CleanupReason } from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";

type Language = "ar" | "en";

/** What a null field reads as: never 0, which would claim a fact nobody read. */
export const unknownValue = (language: Language): string =>
  MESSAGES.trackerCleanupUi(language).unknown;

export const reasonLabel = (reason: CleanupReason, language: Language): string =>
  MESSAGES.trackerCleanupUi(language).reasonLabel(reason);

export const reasonDescription = (reason: CleanupReason, language: Language): string =>
  MESSAGES.trackerCleanupUi(language).reasonDescription(reason);

export const describeIdleDays = (days: number | null, language: Language): string =>
  days === null ? unknownValue(language) : MESSAGES.trackerCleanupUi(language).idleDays(days);

export const describeAuthor = (author: string | null, language: Language): string =>
  author === null || author.trim() === "" ? unknownValue(language) : author;

export const describeUnmergedCommits = (count: number | null, language: Language): string =>
  count === null ? unknownValue(language) : MESSAGES.trackerCleanupUi(language).count(count);

/** "#12, #14", or "none". */
export const describePullRequestNumbers = (
  numbers: readonly number[],
  language: Language,
): string => MESSAGES.trackerCleanupUi(language).pullRequestNumbers(numbers);

/** One row per branch; a NUL can't appear in a repo id or a branch name. */
export const cleanupRowId = (item: Pick<CleanupItem, "repositoryId" | "branchName">): string =>
  `${item.repositoryId}\u0000${item.branchName}`;

/** All items for an empty repo id. */
export const filterByRepository = (
  items: readonly CleanupItem[],
  repositoryId: string,
): CleanupItem[] =>
  repositoryId === "" ? [...items] : items.filter((item) => item.repositoryId === repositoryId);
