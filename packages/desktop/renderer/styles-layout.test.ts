// The app shell must never scroll: jsdom computes no layout, so this reads
// styles.css as text. `.sr-only` announcers are position:absolute; without a
// positioned ancestor inside the Settings scroller they escape its clip and
// stretch the document (measured 1880px in a 994px window).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("./styles.css", import.meta.url)), "utf8");

function rule(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(?:^|\\n)\\s*${esc}\\s*\\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`rule not found: ${selector}`);
  return m[1] ?? "";
}

describe("shell never scrolls", () => {
  it(".settings-body is the containing block for absolute children", () => {
    expect(rule(".settings-body")).toMatch(/position:\s*relative/);
  });
  it("Reviews keeps its hidden labels inside the view and the reply box", () => {
    // The thread's Reply label (.reviews-sr, absolute) stretched the window to 1782px in 994.
    expect(rule(".main--reviews")).toMatch(/position:\s*relative/);
    expect(rule(".reviews-composer")).toMatch(/position:\s*relative/);
  });
  it("html, body clip overflow", () => {
    expect(rule("html, body")).toMatch(/overflow:\s*hidden/);
  });
});
