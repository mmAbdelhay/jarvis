// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { renderReviewBody, reviewBodyText } from "./review-markdown.js";

const o = { onLink: vi.fn(), expanded: true, isBot: false };

describe("review comment markdown", () => {
  it("never builds markup from the body", () => {
    const host = document.createElement("div");
    host.append(
      renderReviewBody('<img src=x onerror="alert(1)"> **bold** [x](javascript:alert(1))', o).node,
    );
    expect(host.querySelector("img, script, a[href^='javascript']")).toBeNull();
    expect(host.querySelector("strong, b")?.textContent).toBe("bold");
    expect(host.textContent).toContain("<img src=x");
  });

  it("drops HTML comments and labels suggestions", () => {
    expect(reviewBodyText("a<!-- hidden -->b")).toBe("ab");
    const host = document.createElement("div");
    host.append(renderReviewBody("```suggestion\nconst x = 1;\n```", o).node);
    expect(host.textContent).toContain(MESSAGES.reviewsSuggestedChange("en"));
    expect(host.textContent).toContain("const x = 1;");
  });

  it("an unclosed comment runs to the end; other tags stay literal", () => {
    expect(reviewBodyText("a<!-- never closed")).toBe("a");
    expect(reviewBodyText("x<br/>y<br>z")).toBe("x\ny\nz");
    expect(reviewBodyText("<details><summary>Hi</summary>body</details><div>k</div>")).toBe(
      "Hibody<div>k</div>",
    );
  });

  it("table runs become one fenced block", () => {
    expect(reviewBodyText("t\n| a | b |\n|---|---|\n| 1 | 2 |\nend")).toBe(
      "t\n```\n| a | b |\n|---|---|\n| 1 | 2 |\n```\nend",
    );
    const host = document.createElement("div");
    host.append(renderReviewBody("| a | b |\n| 1 | 2 |", o).node);
    expect(host.querySelectorAll("pre")).toHaveLength(1);
  });

  it("checked links open through onLink only", () => {
    const onLink = vi.fn();
    const host = document.createElement("div");
    host.append(renderReviewBody("[ok](https://example.com/a)", { ...o, onLink }).node);
    host.querySelector("a")?.click();
    expect(onLink).toHaveBeenCalledWith("https://example.com/a");
  });

  it("long and bot bodies collapse", () => {
    expect(renderReviewBody("x\n".repeat(30), { ...o, expanded: false }).collapsible).toBe(true);
    const long = renderReviewBody("y".repeat(1_500), { ...o, expanded: false });
    const host = document.createElement("div");
    host.append(long.node);
    expect(host.textContent).toBe("y".repeat(1_200));
    const bot = document.createElement("div");
    bot.append(renderReviewBody("bot says hi", { ...o, expanded: false, isBot: true }).node);
    expect(bot.textContent).toBe("");
    const full = document.createElement("div");
    full.append(renderReviewBody("bot says hi", { ...o, expanded: true, isBot: true }).node);
    expect(full.textContent).toBe("bot says hi");
    expect(renderReviewBody("short", o).collapsible).toBe(false);
  });
});
