import type { DeliveryWait } from "./delivery.js";
import type { PullRequest } from "./types.js";

/** Where a PR sits in the Reviews list: what is asked of you, in the order shown. */
export type ReviewGroup =
  | "needs-review"
  | "changes-requested"
  | "approved"
  | "waiting"
  | "reviewed"
  | "drafts";

export const REVIEW_GROUP_ORDER: readonly ReviewGroup[] = [
  "needs-review",
  "changes-requested",
  "approved",
  "waiting",
  "reviewed",
  "drafts",
];

/** Why a PR needs you now. `null`: nothing is asked of you. */
export type ReviewAttention = "stuck" | "needs-review" | "changes-requested" | null;

/** Waits only the user can clear: comments are queued and will not move on their own. */
export const STUCK_WAITS: ReadonlySet<DeliveryWait> = new Set<DeliveryWait>([
  "no-link",
  "ambiguous",
  "no-agent",
  "paused",
  "unsupported",
]);

/** A review request nobody has touched for this long is stale. */
export const REVIEW_STALE_MS = 2 * 86_400_000;

/** A review request of mine that I have not answered and that has sat untouched for two days. */
export function isStaleRequest(pr: PullRequest, now: number): boolean {
  if (pr.role !== "review-requested" || pr.myReview !== undefined) return false;
  const touched = pr.updatedAt ?? pr.createdAt;
  return touched !== undefined && now - touched > REVIEW_STALE_MS;
}

/** First match wins. */
export function reviewGroup(pr: PullRequest): ReviewGroup {
  if (pr.isDraft) return "drafts";
  if (pr.role === "review-requested") return "needs-review";
  if (pr.role === "reviewed") return "reviewed";
  if (pr.role === "mine" && pr.reviewDecision === "CHANGES_REQUESTED") return "changes-requested";
  if (pr.role === "mine" && pr.reviewDecision === "APPROVED") return "approved";
  return "waiting";
}

export function reviewAttention(i: {
  pr: PullRequest;
  queued: number;
  linked: boolean;
  waitReason: DeliveryWait | null;
  /** Whose turn the PR's tracked people thread says it is; "me" needs you. */
  prThreadTurn?: "me" | "them" | "none";
}): ReviewAttention {
  if (i.queued > 0 && (!i.linked || (i.waitReason !== null && STUCK_WAITS.has(i.waitReason)))) {
    return "stuck";
  }
  const group = reviewGroup(i.pr);
  if (group === "needs-review") return "needs-review";
  if (group === "changes-requested") return "changes-requested";
  if (i.prThreadTurn === "me") return "needs-review";
  return null;
}

export type RankInput = {
  pr: PullRequest;
  group: ReviewGroup;
  attention: ReviewAttention;
  queued: number;
  lastActivity: number;
};

/** Group order, then stuck first, then queued comments; the stalest request first inside
 *  needs-review, the newest first everywhere else. */
export function compareReviewItems(a: RankInput, b: RankInput): number {
  const group = REVIEW_GROUP_ORDER.indexOf(a.group) - REVIEW_GROUP_ORDER.indexOf(b.group);
  if (group !== 0) return group;
  const stuck = Number(b.attention === "stuck") - Number(a.attention === "stuck");
  if (stuck !== 0) return stuck;
  const queued = Number(b.queued > 0) - Number(a.queued > 0);
  if (queued !== 0) return queued;
  return a.group === "needs-review"
    ? a.lastActivity - b.lastActivity
    : b.lastActivity - a.lastActivity;
}
