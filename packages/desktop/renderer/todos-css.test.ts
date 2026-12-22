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

describe("Todos v2 CSS", () => {
  // A display base rule on an element hidden with the attribute needs its own
  // [hidden] rule, never a grouped selector (setup-overlay-css.test.ts).
  for (const selector of [".todos-tags-sec", ".todos-tag-input", ".todos-bar"]) {
    it(`${selector}[hidden] hides it, in a rule of its own`, () => {
      expect(declarations(`${selector}[hidden]`)).toContain("display: none");
      const grouped = [...css.matchAll(/([^{}]*)\{/g)].filter((m) => {
        const list = (m[1] ?? "").split(",");
        return list.length > 1 && list.some((part) => part.trim() === `${selector}[hidden]`);
      });
      expect(grouped.length, selector).toBe(0);
    });
  }

  for (const selector of [
    ".todos-sub-title",
    ".todos-subs",
    ".todos-subrow",
    ".todos-item",
    ".todos-session-meta",
    ".todos-composer-input",
    ".todos-crumb",
    ".todos-detail-scroll",
    ".todos-prop-val",
    ".todos-sec",
  ]) {
    it(`${selector} may shrink`, () => {
      expect(declarations(selector)).toContain("min-width: 0");
    });
  }

  it("the sub-task row title keeps its ellipsis", () => {
    expect(declarations(".todos-sub-title")).toContain("text-overflow: ellipsis");
  });

  it("the composer input wraps a long word", () => {
    expect(declarations(".todos-composer-input")).toContain("overflow-wrap: anywhere");
  });

  it("the width variable has a fallback and the handle shows only from 900px up", () => {
    expect(css).toMatch(
      /flex: 0 1 calc\(var\(--todos-detail-w, 420px\) \/ var\(--todos-scale\)\); max-width: none; min-width: calc\(320px \/ var\(--todos-scale\)\)/,
    );
    expect(declarations(".todos-resize")).toContain("display: none");
    expect(css).toMatch(/@media \(min-width: 900px\)[^@]*\.todos-resize \{[^}]*display: flex/);
  });

  it("writes no hex colour anywhere in the Todos rules", () => {
    const from = css.indexOf("/* Todos page (todos-view.ts)");
    const to = css.indexOf("#todos-widen");
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    expect(css.slice(from, to).match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });
});

describe("Todos shared points CSS", () => {
  for (const selector of [
    ".todos-quick",
    ".todos-prop",
    ".todos-sec",
    ".todos-detail-badge",
    ".todos-note",
    ".todos-dlg-scrim",
    ".todos-dlg-confirm",
  ]) {
    it(`${selector}[hidden] hides it`, () => {
      expect(css).toMatch(
        new RegExp(`${selector.replace(".", "\\.")}\\[hidden\\][^{]*\\{[^}]*display: none`),
      );
    });
  }

  for (const selector of [
    ".todos-note",
    ".todos-tline-text",
    ".todos-dlg-title",
    ".todos-dlg-confirm",
  ]) {
    it(`${selector} wraps a long word`, () => {
      expect(declarations(selector)).toContain("overflow-wrap: anywhere");
    });
  }

  it("the badges use the violet, blue and amber tokens", () => {
    expect(declarations(".todos-chip--from")).toContain("var(--ooo-quiet)");
    expect(declarations(".todos-chip--with")).toContain("var(--accent-quiet)");
    expect(declarations(".todos-chip--waiting")).toContain("var(--warn-quiet)");
  });

  it("the Share dialog sits over the page and writes no hex colour", () => {
    const rules = declarations(".todos-dlg-scrim");
    expect(rules).toContain("position: fixed");
    expect(rules).toContain("var(--scrim)");
    const from = css.indexOf("Todos: shared points");
    expect(from).toBeGreaterThan(-1);
    expect(
      css
        .slice(from)
        .split("\n/*")[0]
        ?.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [],
    ).toEqual([]);
  });
});

describe("Todos size", () => {
  it("scales the page's parts, and not the Aa button or its menu", () => {
    expect(css).toContain(
      ".todos-rail, .todos-centre, .todos-detail, .todos-dlg { zoom: var(--todos-scale); }",
    );
    expect(declarations(".todos-zoom")).toContain("zoom: calc(1 / var(--todos-scale))");
  });

  it("draws a sub-task no smaller than a point's row", () => {
    expect(declarations(".todos-subtask-title")).toContain("font-size: 14px");
  });
});

describe("links", () => {
  it("never take a background colour on hover", () => {
    expect(css).toMatch(/\n\s*a:hover \{ color: var\(--accent-text\); \}/);
    expect(css).not.toMatch(/[^-]color: var\(--accent-(soft|quiet)\)/);
  });
});
