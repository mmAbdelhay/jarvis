import { describe, expect, it } from "vitest";
import {
  compareReviewItems,
  type RankInput,
  REVIEW_GROUP_ORDER,
  type ReviewAttention,
  type ReviewGroup,
  reviewAttention,
  isStaleRequest,
  REVIEW_STALE_MS,
  reviewGroup,
  STUCK_WAITS,
} from "./attention.js";
import type { PullRequest } from "./types.js";

const PR: PullRequest = {
  repo: "mm/jarvis",
  number: 18,
  title: "t",
  headRef: "h",
  author: "a",
  url: "https://github.com/mm/jarvis/pull/18",
  isDraft: false,
  role: "mine",
};

const r = (
  group: ReviewGroup,
  attention: ReviewAttention,
  queued: number,
  lastActivity: number,
): RankInput => ({ pr: PR, group, attention, queued, lastActivity });

describe("review attention", () => {
  it.each([
    [{ role: "mine", isDraft: true, reviewDecision: "APPROVED" }, "drafts"],
    [{ role: "review-requested" }, "needs-review"],
    [{ role: "reviewed" }, "reviewed"],
    [{ role: "mine", reviewDecision: "CHANGES_REQUESTED" }, "changes-requested"],
    [{ role: "mine", reviewDecision: "APPROVED" }, "approved"],
    [{ role: "mine" }, "waiting"],
  ])("group of %o is %s", (over, group) => {
    expect(reviewGroup({ ...PR, isDraft: false, ...over } as PullRequest)).toBe(group);
  });

  it("lists the groups in a fixed order", () => {
    expect(REVIEW_GROUP_ORDER).toEqual([
      "needs-review",
      "changes-requested",
      "approved",
      "waiting",
      "reviewed",
      "drafts",
    ]);
  });

  it("paused with queued comments is stuck", () => {
    expect(reviewAttention({ pr: PR, queued: 2, linked: true, waitReason: "paused" })).toBe(
      "stuck",
    );
    expect(reviewAttention({ pr: PR, queued: 2, linked: true, waitReason: "busy" })).toBeNull();
    expect(STUCK_WAITS.has("paused")).toBe(true);
    expect(STUCK_WAITS.has("busy")).toBe(false);
  });

  it("queued comments with no link are stuck; none queued is never stuck", () => {
    expect(reviewAttention({ pr: PR, queued: 1, linked: false, waitReason: "no-link" })).toBe(
      "stuck",
    );
    expect(reviewAttention({ pr: PR, queued: 0, linked: false, waitReason: "no-link" })).toBeNull();
  });

  it("a requested review needs review, requested changes need attention", () => {
    const requested = { ...PR, role: "review-requested" } as PullRequest;
    expect(reviewAttention({ pr: requested, queued: 0, linked: false, waitReason: null })).toBe(
      "needs-review",
    );
    const changes = { ...PR, reviewDecision: "CHANGES_REQUESTED" } as PullRequest;
    expect(reviewAttention({ pr: changes, queued: 0, linked: true, waitReason: null })).toBe(
      "changes-requested",
    );
    expect(reviewAttention({ pr: requested, queued: 1, linked: true, waitReason: "paused" })).toBe(
      "stuck",
    );
  });

  it("orders groups, stuck first, stalest request first", () => {
    const rows = [
      r("waiting", null, 0, 900),
      r("needs-review", "needs-review", 0, 500),
      r("needs-review", "needs-review", 0, 100),
      r("waiting", "stuck", 1, 50),
    ];
    expect(rows.sort(compareReviewItems).map((x) => x.lastActivity)).toEqual([100, 500, 50, 900]);
  });

  it("newest first outside needs-review, queued before quiet", () => {
    const rows = [
      r("approved", null, 0, 10),
      r("approved", null, 0, 30),
      r("approved", null, 2, 5),
    ];
    expect(rows.sort(compareReviewItems).map((x) => x.lastActivity)).toEqual([5, 30, 10]);
  });
});

describe("isStaleRequest", () => {
  const REQ: PullRequest = { ...PR, role: "review-requested" };
  const now = Date.parse("2026-12-23T10:00:00Z");
  it("a request untouched for two days is stale; one I reviewed is not", () => {
    expect(isStaleRequest({ ...REQ, updatedAt: now - REVIEW_STALE_MS - 1 }, now)).toBe(true);
    expect(isStaleRequest({ ...REQ, updatedAt: now - REVIEW_STALE_MS }, now)).toBe(false);
    expect(
      isStaleRequest(
        {
          ...REQ,
          updatedAt: now - REVIEW_STALE_MS - 1,
          myReview: { state: "COMMENTED", at: 1 },
        },
        now,
      ),
    ).toBe(false);
  });
  it("falls back to createdAt, and a PR with no times is never stale", () => {
    expect(isStaleRequest({ ...REQ, createdAt: now - REVIEW_STALE_MS - 1 }, now)).toBe(true);
    expect(isStaleRequest(REQ, now)).toBe(false);
  });
  it("only a request of mine to review can be stale", () => {
    expect(isStaleRequest({ ...PR, updatedAt: 0 }, now)).toBe(false);
  });
});

describe("PR thread turn", () => {
  it("your turn on a PR thread needs you; their turn does not", () => {
    expect(
      reviewAttention({ pr: PR, queued: 0, linked: true, waitReason: null, prThreadTurn: "me" }),
    ).toBe("needs-review");
    expect(
      reviewAttention({ pr: PR, queued: 0, linked: true, waitReason: null, prThreadTurn: "them" }),
    ).toBeNull();
  });
  it("does not override stuck or an existing attention", () => {
    expect(
      reviewAttention({ pr: PR, queued: 1, linked: false, waitReason: null, prThreadTurn: "me" }),
    ).toBe("stuck");
  });
});
