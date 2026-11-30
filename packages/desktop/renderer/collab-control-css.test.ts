// UI-9: the collab panels' selects, inputs and textareas carry .collab-control, pinned at the
// CSS source like session-edit-css.test.ts (jsdom cannot report UA control colours).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("./styles.css", import.meta.url)), "utf8");

describe(".collab-control", () => {
  it("gives the control the dark theme's surface, border and colour scheme", () => {
    const body = /\n\.collab-control\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(body).toMatch(/background:\s*var\(--surface-sunken\)/);
    expect(body).toMatch(/color:\s*var\(--text\)/);
    expect(body).toMatch(/border:\s*1px solid var\(--border\)/);
    expect(body).toMatch(/color-scheme:\s*dark/);
  });

  it("comes before the work panel's rules, so their monospace fonts still win", () => {
    expect(css.indexOf("\n.collab-control {")).toBeGreaterThan(-1);
    expect(css.indexOf("\n.collab-control {")).toBeLessThan(css.indexOf("\n.work-form-text {"));
    expect(css.indexOf("\n.collab-control {")).toBeLessThan(css.indexOf("\n.work-diff-edit {"));
  });
});
