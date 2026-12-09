import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("./styles.css", import.meta.url)), "utf8");

/** The declarations of every rule whose selector list names exactly `selector`. */
function declarations(selector: string): string {
  const blocks = [...css.matchAll(/([^{}]*)\{([^}]*)\}/g)]
    .filter((m) =>
      (m[1] ?? "")
        .split(",")
        .map((part) => part.trim())
        .includes(selector),
    )
    .map((m) => m[2] ?? "");
  expect(blocks.length, selector).toBeGreaterThan(0);
  return blocks.join(";");
}

describe("Todos page CSS: a long word wraps inside its box", () => {
  // User text with no spaces must never widen the detail panel.
  for (const selector of [
    ".todos-detail-title",
    ".todos-subtask-title",
    ".todos-comment-text",
    ".todos-textarea",
    ".todos-stale",
    ".todos-comment-edit",
    ".todos-confirm-text",
  ]) {
    it(`${selector} wraps`, () => {
      expect(declarations(selector)).toContain("overflow-wrap: anywhere");
    });
  }

  for (const selector of [
    ".todos-detail-title",
    ".todos-subtask-title",
    ".todos-comment-text",
    ".todos-textarea",
    ".todos-stale",
    ".todos-comment-edit",
    ".todos-confirm-text",
    ".todos-detail-body",
    ".todos-comment",
    ".todos-subtask",
  ]) {
    it(`${selector} may shrink`, () => {
      expect(declarations(selector)).toContain("min-width: 0");
    });
  }

  it("the row title keeps its ellipsis but may shrink below its word", () => {
    const rules = declarations(".todos-row-title");
    expect(rules).toContain("min-width: 0");
    expect(rules).toContain("text-overflow: ellipsis");
  });
});
