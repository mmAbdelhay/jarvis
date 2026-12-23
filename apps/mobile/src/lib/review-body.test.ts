import { describe, expect, it } from "vitest";
import { collapsedBody, labelSuggestions, reviewBodyText } from "./review-body";

describe("review bodies on the phone", () => {
  it("phone mirror: same pre-pass and collapse", () => {
    expect(reviewBodyText("a<!-- x -->b<br>c")).toBe("ab\nc");
    expect(collapsedBody("y".repeat(1_500), false, false)).toEqual({
      text: "y".repeat(1_200),
      more: true,
    });
    expect(collapsedBody("bot says hi", false, true).more).toBe(true);
  });

  it("expanded and short bodies show whole", () => {
    expect(collapsedBody("y".repeat(1_500), true, false)).toEqual({
      text: "y".repeat(1_500),
      more: true,
    });
    expect(collapsedBody("short", false, false)).toEqual({ text: "short", more: false });
    expect(collapsedBody("bot says hi", true, true)).toEqual({ text: "bot says hi", more: true });
  });

  it("clips by lines, keeps other tags literal, fences tables, labels suggestions", () => {
    expect(collapsedBody("x\n".repeat(30), false, false).text.split("\n")).toHaveLength(20);
    expect(reviewBodyText("<details><summary>Hi</summary>b</details><div>k</div>")).toBe(
      "Hib<div>k</div>",
    );
    expect(reviewBodyText("| a |\n| 1 |")).toBe("```\n| a |\n| 1 |\n```");
    expect(labelSuggestions("```suggestion\nx\n```", "Suggested change")).toBe(
      "**Suggested change**\n```\nx\n```",
    );
  });

  it("~~~ fences become backtick fences so they render as code", () => {
    expect(reviewBodyText("~~~suggestion\nx\n~~~")).toBe("```suggestion\nx\n```");
    expect(labelSuggestions(reviewBodyText("~~~suggestion\nx\n~~~"), "L")).toBe(
      "**L**\n```\nx\n```",
    );
  });
});
