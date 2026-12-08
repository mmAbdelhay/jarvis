// The `[hidden]` cascade trap (see setup-overlay-css.test.ts) for the welcome
// wizard's overlay: `closeWelcome()` sets `hidden = true` and nothing else, so
// if `.welcome-overlay` set `display` on its base rule it would out-cascade the
// UA stylesheet's `[hidden] { display: none }` and never close — which is what
// the first-run prerequisites screen did for four releases.
//
// Pinned at the CSS source rather than through getComputedStyle, for the
// reason history-overlay-css.test.ts gives: jsdom special-cases `hidden`
// outside the real cascade, so a computed-style assertion passes either way.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("./styles.css", import.meta.url)), "utf8");
const html = readFileSync(fileURLToPath(new URL("./index.html", import.meta.url)), "utf8");

function ruleBodyFor(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[\\s,}])${escaped}\\s*\\{([^}]*)\\}`, "m").exec(css);
  if (match?.[1] === undefined) throw new Error(`No CSS rule found for selector ${selector}`);
  return match[1];
}

describe("welcome overlay [hidden] cascade", () => {
  it("the base .welcome-overlay rule does not set display", () => {
    expect(ruleBodyFor(".welcome-overlay")).not.toMatch(/display\s*:/);
  });

  it("display is gated on :not([hidden]), so closing it actually hides it", () => {
    expect(ruleBodyFor(".welcome-overlay:not([hidden])")).toMatch(/display\s*:\s*block/);
  });

  it("anything inside it that is hidden by script is hidden by CSS too", () => {
    expect(ruleBodyFor(".welcome-overlay [hidden]")).toMatch(/display\s*:\s*none/);
  });

  it("starts hidden in the markup, and nothing else in it is hidden statically", () => {
    expect(html).toMatch(/<div id="welcome-overlay"[^>]*\shidden>/);
    const start = html.indexOf('<div id="welcome-overlay"');
    const end = html.indexOf('<script type="module"', start);
    const inside = html.slice(start, end);
    expect([...inside.matchAll(/\shidden[\s>]/g)]).toHaveLength(1);
  });

  it("sits at the setup overlay's level, below the pairing confirmation", () => {
    expect(ruleBodyFor(".welcome-overlay")).toMatch(/z-index\s*:\s*60\b/);
    expect(ruleBodyFor(".remote-confirm-overlay")).toMatch(/z-index\s*:\s*(\d+)/);
    const confirm = Number(/z-index\s*:\s*(\d+)/.exec(ruleBodyFor(".remote-confirm-overlay"))?.[1]);
    expect(confirm).toBeGreaterThan(60);
  });

  it("scrolls the split content column inside itself, above the footer", () => {
    const split = ruleBodyFor(".wz-step.wz-split");
    expect(ruleBodyFor(".wz-step")).toMatch(/overflow-y\s*:\s*auto/);
    expect(split).toMatch(/top\s*:\s*0/);
    expect(ruleBodyFor(".wz-stage")).toMatch(/bottom\s*:\s*92px/);
  });

  it("the button reset does not outrank the component classes", () => {
    // `.welcome-overlay button` (0,1,1) beat `.wz-btn--primary` (0,1,0) and left
    // every control unstyled; `:where()` keeps the reset at zero specificity.
    expect(css).toMatch(/:where\(\.welcome-overlay\)\s+button\s*\{/);
    expect(css).not.toMatch(/^\.welcome-overlay button\s*\{/m);
  });

  it("is a centred panel the prototype's size over a dimmed, blurred app", () => {
    const overlay = ruleBodyFor(".welcome-overlay");
    expect(overlay).toMatch(/background\s*:\s*rgba\(5,\s*6,\s*10,\s*0\.72\)/);
    expect(overlay).toMatch(/backdrop-filter\s*:\s*blur\(8px\)/);
    const panel = ruleBodyFor(".wz-window");
    expect(panel).toMatch(/width\s*:\s*min\(1120px,\s*calc\(100vw - 48px\)\)/);
    expect(panel).toMatch(/height\s*:\s*min\(740px,\s*calc\(100vh - 48px\)\)/);
    expect(panel).toMatch(/border-radius\s*:\s*14px/);
    expect(panel).toMatch(/margin\s*:\s*auto/);
    expect(css).toMatch(
      /@media \(max-width: 899px\), \(max-height: 599px\) \{\s*\.wz-window \{[^}]*calc\(100vw - 16px\)/,
    );
  });

  it("keeps Skip setup inside the panel, and the whole wizard inside it too", () => {
    const start = html.indexOf('id="wz-window"');
    const close = html.indexOf('id="wz-close"');
    const foot = html.indexOf('id="wz-foot"');
    expect(start).toBeGreaterThan(0);
    expect(close).toBeGreaterThan(start);
    expect(foot).toBeGreaterThan(close);
    expect(ruleBodyFor(".wz-close")).toMatch(/top\s*:\s*16px/);
    expect(ruleBodyFor(".wz-close")).toMatch(/right\s*:\s*16px/);
  });

  it("turns off its motion for reduced-motion users", () => {
    const block = css.slice(
      css.indexOf("@media (prefers-reduced-motion: reduce) {\n  .welcome-overlay"),
    );
    expect(block).toMatch(/\.welcome-overlay \.wz-spin/);
    expect(block).toMatch(/animation\s*:\s*none/);
    expect(block).toMatch(/transform\s*:\s*none/);
  });
});
