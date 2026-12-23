// @vitest-environment jsdom
import type { QueuedComment } from "@jarvis/core";
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { type ReviewCommentCtx, renderReviewComment, replyTargetOf } from "./review-comment.js";

const CTX: ReviewCommentCtx = {
  prKey: "a/b#1",
  language: "en",
  expanded: new Set(),
  onToggle: vi.fn(),
  onLink: vi.fn(),
};

function entry(
  over: Partial<QueuedComment["comment"]> = {},
  state: QueuedComment["state"] = "history",
): QueuedComment {
  return {
    prKey: "a/b#1",
    state,
    comment: {
      id: "1",
      kind: "issue",
      author: "x",
      isBot: false,
      body: "hello",
      createdAt: 1,
      ...over,
    },
  };
}

describe("renderReviewComment", () => {
  it("renders the hunk's last six lines with add/del classes and no markup", () => {
    const hunk = [
      "@@ -1,9 +1,9 @@",
      " a",
      " b",
      " c",
      "-d",
      "+e",
      " f",
      "-<img src=x>",
      "+g",
      " h",
    ].join("\n");
    const node = renderReviewComment(
      entry({ kind: "review-inline", body: "", path: "a.ts", line: 3, diffHunk: hunk }),
      CTX,
    );
    const spans = [...node.querySelectorAll(".reviews-hunk span")];
    expect(spans.map((n) => n.textContent?.replace(/\n$/, ""))).toEqual([
      "-d",
      "+e",
      " f",
      "-<img src=x>",
      "+g",
      " h",
    ]);
    expect(spans[1]?.className).toBe("reviews-hunk-add");
    expect(node.querySelector(".reviews-hunk img, .reviews-body img")).toBeNull();
  });

  it("puts a direction on the body and tags its buttons with data-k", () => {
    const calls: string[] = [];
    const ctx: ReviewCommentCtx = {
      ...CTX,
      onReply: (target, author) => calls.push(`reply ${target} ${author}`),
      onDeliver: () => calls.push("deliver"),
    };
    const node = renderReviewComment(
      entry(
        { kind: "review-inline", id: "7", inReplyTo: "5", body: "مرحبا بك", path: "a.ts" },
        "queued",
      ),
      ctx,
    );
    expect((node.querySelector(".reviews-body") as HTMLElement).dir).toBe("rtl");
    (node.querySelector("[data-k=reply]") as HTMLButtonElement).click();
    (node.querySelector("[data-k=deliver]") as HTMLButtonElement).click();
    expect(calls).toEqual(["reply 5 x", "deliver"]);
  });

  it("offers Resolve only with thread info, and replies on an issue comment only when asked", () => {
    const onResolve = vi.fn();
    const inline = entry({ kind: "review-inline", path: "a.ts" });
    const node = renderReviewComment(
      inline,
      { ...CTX, onResolve, onReply: vi.fn() },
      { replied: false, thread: { id: "T1", resolved: false } },
    );
    (node.querySelector("[data-k=resolve]") as HTMLButtonElement).click();
    expect(onResolve).toHaveBeenCalledWith("T1", true);
    expect(node.querySelector("[data-k=resolve]")?.textContent).toBe(MESSAGES.reviewsResolve("en"));
    expect(
      renderReviewComment(entry(), { ...CTX, onReply: vi.fn() }).querySelector("[data-k=reply]"),
    ).toBeNull();
    expect(
      renderReviewComment(entry(), { ...CTX, onReply: vi.fn(), topLevelReply: true }).querySelector(
        "[data-k=reply]",
      ),
    ).not.toBeNull();
  });

  it("replyTargetOf is the parent of a reply, or the comment itself", () => {
    expect(replyTargetOf({ id: "2", inReplyTo: "1" })).toBe("1");
    expect(replyTargetOf({ id: "2" })).toBe("2");
  });
});
