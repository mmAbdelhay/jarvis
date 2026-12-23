import { describe, expect, it } from "vitest";
import { triggerDecision } from "./trigger.js";
import { DEFAULT_REVIEWS_CONFIG, prKey, REVIEW_MARKER, reviewCommentKey } from "./types.js";
import type { ReviewComment, ReviewsConfig } from "./types.js";

function comment(overrides: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id: "1",
    kind: "issue",
    author: "reviewer",
    isBot: false,
    body: "Please fix this.",
    association: "MEMBER",
    createdAt: 1,
    ...overrides,
  };
}

function config(overrides: Partial<ReviewsConfig> = {}): ReviewsConfig {
  return { ...DEFAULT_REVIEWS_CONFIG, ...overrides };
}

const c = comment;
const shouldTrigger = (...a: Parameters<typeof triggerDecision>) =>
  triggerDecision(...a) === "queue";

describe("triggerDecision trust", () => {
  it.each([
    ["OWNER", "queue"],
    ["MEMBER", "queue"],
    ["COLLABORATOR", "queue"],
    ["CONTRIBUTOR", "hold"],
    ["NONE", "hold"],
    [undefined, "hold"],
  ] as const)("trust=collaborators: %s → %s", (association, decision) => {
    expect(triggerDecision(c({ association }), "mm", { ...DEFAULT_REVIEWS_CONFIG })).toBe(decision);
  });
  it("trust=anyone queues outsiders; skips still win", () => {
    expect(
      triggerDecision(c({ association: "NONE" }), "mm", {
        ...DEFAULT_REVIEWS_CONFIG,
        trust: "anyone",
      }),
    ).toBe("queue");
    expect(
      triggerDecision(
        c({ association: "NONE", body: `x ${REVIEW_MARKER}` }),
        "mm",
        DEFAULT_REVIEWS_CONFIG,
      ),
    ).toBe("skip");
  });
});

describe("shouldTrigger (queue only)", () => {
  it("rejects the login's own comments regardless of case", () => {
    expect(shouldTrigger(comment({ author: "OWNER" }), "owner", config())).toBe(false);
  });

  it("rejects bodies containing the automatic reply marker", () => {
    expect(shouldTrigger(comment({ body: `Done. ${REVIEW_MARKER}` }), "owner", config())).toBe(
      false,
    );
  });

  it("rejects bots when ignoreBots is on", () => {
    expect(shouldTrigger(comment({ isBot: true }), "owner", config())).toBe(false);
  });

  it("rejects authors outside a non-empty allowlist", () => {
    expect(shouldTrigger(comment(), "owner", config({ authors: ["colleague"] }))).toBe(false);
  });

  it("rejects bodies missing the required text", () => {
    expect(shouldTrigger(comment(), "owner", config({ requireText: "@jarvis" }))).toBe(false);
  });

  it("trims required text before matching regardless of case", () => {
    expect(
      shouldTrigger(
        comment({ body: "@JARVIS please fix" }),
        "owner",
        config({ requireText: " \t@jarvis\n" }),
      ),
    ).toBe(true);
  });

  it("treats whitespace-only required text as no requirement", () => {
    expect(shouldTrigger(comment(), "owner", config({ requireText: " \t\n" }))).toBe(true);
  });

  it("accepts an allowlisted author with required text regardless of case", () => {
    expect(
      shouldTrigger(
        comment({ body: "@JARVIS please fix" }),
        "owner",
        config({ authors: ["reviewer"], requireText: "@jarvis" }),
      ),
    ).toBe(true);
  });

  it("accepts any other author when the allowlist is empty", () => {
    expect(shouldTrigger(comment(), "owner", config())).toBe(true);
  });

  it("accepts bots when ignoreBots is off", () => {
    expect(shouldTrigger(comment({ isBot: true }), "owner", config({ ignoreBots: false }))).toBe(
      true,
    );
  });
});

describe("review types", () => {
  it("formats a PR key", () => {
    expect(prKey("owner/name", 42)).toBe("owner/name#42");
  });

  it.each(["issue", "review-inline", "review-body"] as const)(
    "formats a review comment key for %s",
    (kind) => {
      expect(reviewCommentKey(prKey("owner/name", 42), kind, "123")).toBe(
        `owner/name#42|${kind}|123`,
      );
    },
  );

  it("pins the marker and defaults", () => {
    expect(REVIEW_MARKER).toBe("<!-- jarvis:auto -->");
    expect(DEFAULT_REVIEWS_CONFIG).toEqual({
      enabled: true,
      trust: "collaborators",
      intervalSeconds: 60,
      repos: {},
      authors: [],
      requireText: "",
      ignoreBots: true,
      autoLink: true,
      batchSeconds: 30,
      notify: {
        comment: true,
        queued: true,
        requested: true,
        ciFailed: true,
        approved: true,
        conflicts: true,
        stale: true,
      },
      quietHours: null,
    });
  });
});
