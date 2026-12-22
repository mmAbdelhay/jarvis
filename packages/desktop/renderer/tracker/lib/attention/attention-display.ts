// PT lib/attention/attention-display.ts. The grouping and the per-kind choices are PT's as they
// were; the words moved to MESSAGES (trackerAttentionUi), so every function that returns text takes
// the language last. PT's RANK_HEADINGS table lives in MESSAGES behind `rankHeading`.
import type {
  GroupingSuggestion,
  NeedsAttentionItem,
  TrackerError,
  TrackerErrorKind,
} from "@jarvis/core/tracker";
import { MESSAGES } from "../../../../src/messages.js";
import { confidenceLabel, evidenceKindLabel } from "../feature/evidence-display.js";
import { describeRole } from "../feature/member-display.js";
import { statusLabel } from "../matrix/status-display.js";

type Language = "ar" | "en";

/** One heading per docs/04 §7 rank; the number for a rank it does not know. */
export const rankHeading = (rank: number, language: Language): string =>
  MESSAGES.trackerAttentionUi(language).rankHeading(rank);

export interface AttentionGroup {
  rank: number;
  heading: string;
  items: NeedsAttentionItem[];
}

/** Groups by rank in the order core listed them; core sorts, so nothing is re-ranked here. */
export const groupByRank = (
  items: readonly NeedsAttentionItem[],
  language: Language,
): AttentionGroup[] => {
  const groups = new Map<number, AttentionGroup>();
  for (const item of items) {
    const group = groups.get(item.rank);
    if (group === undefined) {
      groups.set(item.rank, {
        rank: item.rank,
        heading: rankHeading(item.rank, language),
        items: [item],
      });
    } else {
      group.items.push(item);
    }
  }
  return [...groups.values()];
};

/** "1 item needs attention", "3 items need attention", or a dash when the count is unknown. */
export const describeAttentionCount = (count: number | null, language: Language): string =>
  MESSAGES.trackerAttentionUi(language).count(count);

/** A short line of per-kind facts core's detail doesn't spell out; null when there's nothing to add. */
export const describeAttentionFacts = (
  item: NeedsAttentionItem,
  language: Language,
): string | null => {
  const T = MESSAGES.trackerAttentionUi(language);
  switch (item.kind) {
    // The detail already gives the PR number and its problems; only the title is new.
    case "pull-request-problem":
      return item.pullRequest.title;
    case "blocked-by-stack":
      return item.mergeOrder.length === 0 ? null : T.mergeOrder(item.mergeOrder);
    case "promotion-gap":
      // The detail says "not in uat"; only a gap other than plain missing adds a fact.
      return item.status === "missing" || item.environment === null
        ? null
        : `${item.environment}: ${statusLabel(item.status, language)}`;
    case "unassigned":
      return item.suggestions.length === 0 ? T.noSuggestions : null;
    // Core's detail already gives the missing commits, the copy and its lag, the repos, or the days.
    case "partial":
    case "copy-drift":
    case "repo-order":
    case "out-of-step":
    case "missing-too-long":
    case "unknown":
    case "suggestion":
    case "reused-manual-member":
    case "cleanup":
      return null;
    // The detail names the feature and both ways out (link a branch or archive); it has no more.
    case "empty-feature":
      return null;
  }
};

/** The suggestions an item carries: its own, or an unassigned branch's. */
export const itemSuggestions = (item: NeedsAttentionItem): GroupingSuggestion[] => {
  if (item.kind === "suggestion") {
    return [item.suggestion];
  }
  return item.kind === "unassigned" ? item.suggestions : [];
};

/** The evidence kind and confidence: "Same author and time in another repo · Weak". */
export const describeSuggestionEvidence = (
  suggestion: GroupingSuggestion,
  language: Language,
): string =>
  `${evidenceKindLabel(suggestion.kind, language)} · ${confidenceLabel(suggestion.confidence, language)}`;

/** A suggestion's own detail, or null when it only repeats the item's. */
export const suggestionDetailBesides = (
  suggestion: GroupingSuggestion,
  itemDetail: string,
): string | null => (suggestion.detail.trim() === itemDetail.trim() ? null : suggestion.detail);

/** Where accepting would put the branch. */
export const describeSuggestion = (suggestion: GroupingSuggestion, language: Language): string => {
  const T = MESSAGES.trackerAttentionUi(language);
  const target =
    suggestion.target.type === "feature"
      ? T.intoFeature(suggestion.target.featureId)
      : T.withBranch(suggestion.target.branchName);
  return T.asRole(target, describeRole(suggestion, language).toLowerCase());
};

export type SuggestionAction = "accept" | "dismiss";

/** A button name that tells the rows apart: "Accept: feature/x into F-0001 as main". */
export const describeSuggestionAction = (
  action: SuggestionAction,
  suggestion: GroupingSuggestion,
  language: Language,
): string =>
  MESSAGES.trackerAttentionUi(language).suggestionAction(
    action,
    suggestion.branchName,
    describeSuggestion(suggestion, language),
  );

/** Kinds that mean the store changed under us, so the list is reloaded. */
export const RELOAD_ON_ERROR: ReadonlySet<TrackerErrorKind> = new Set(["not-found", "conflict"]);

/** A failed accept or dismiss in plain words; `reloaded` says whether the list was read again. */
export const describeSuggestionError = (
  action: SuggestionAction,
  error: TrackerError,
  reloaded: boolean,
  language: Language,
): string => {
  const T = MESSAGES.trackerAttentionUi(language);
  switch (error.kind) {
    case "not-found":
      return T.suggestionGone(reloaded);
    case "service-closed":
      return T.suggestionClosed(action);
    case "conflict":
    case "validation":
    case "other":
      return T.suggestionFailed(action, error.message, reloaded);
  }
};
