// The Chat view's layout, pinned at the source (jsdom computes no layout, so
// like terminal-layout-css.test.ts this reads styles.css as text). What goes
// wrong without these is invisible to every other test: a switch floated over
// the pane's corner sits on a block's buttons or on the Plan/Reviews/sidebar
// switches; a hidden terminal that is `display: none` through the wrong
// selector hides the palette with it; a feed that cannot shrink pushes the
// composer out of the pane.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("./styles.css", import.meta.url)), "utf8");

function ruleBodyFor(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  const body = match?.[1];
  if (body === undefined) throw new Error(`No CSS rule found for selector ${selector}`);
  return body;
}

describe("the agent chat's layout", () => {
  it("draws every message row, so a fast scroll never outruns the messages", () => {
    // content-visibility: auto leaves a row unpainted until the main thread
    // reaches it, while the compositor keeps scrolling: the feed went empty.
    const rows = [...css.matchAll(/[^{}]*\.ac-row\b[^{}]*\{([^}]*)\}/g)].map((m) => m[1] ?? "");
    expect(rows.length).toBeGreaterThan(0);
    const all = rows.join(";");
    expect(all).not.toMatch(/content-visibility\s*:\s*auto/);
    expect(all).not.toMatch(/contain-intrinsic-size/);
    expect(ruleBodyFor(".ac-row")).toMatch(/contain\s*:\s*content/);
  });

  it("keeps the switch in the pane's flow, so it overlaps no toggle in any split", () => {
    const body = ruleBodyFor(".agent-bar");
    expect(body).not.toMatch(/position\s*:\s*(absolute|fixed)/);
    expect(body).toMatch(/flex\s*:\s*0\s+0\s+auto/);
    expect(ruleBodyFor(".agent-bar[hidden]")).toMatch(/display\s*:\s*none/);
  });

  it("hides only the terminal's own surfaces while the chat shows", () => {
    const body = ruleBodyFor('.terminal-pane[data-view="chat"] > [data-term-surface]');
    expect(body).toMatch(/display\s*:\s*none/);
    // The palette, find bar and completion dropdown live in the pane too and
    // must keep working from the chat.
    expect(css).not.toMatch(/\[data-view="chat"\]\s*>\s*\*/);
  });

  it("lets the feed shrink and scroll, keeping the composer in the pane", () => {
    const feed = ruleBodyFor(".agent-chat__feed");
    expect(feed).toMatch(/min-height\s*:\s*0/);
    expect(feed).toMatch(/overflow-y\s*:\s*auto/);
    const chat = ruleBodyFor(".agent-chat");
    expect(chat).toMatch(/min-height\s*:\s*0/);
    expect(ruleBodyFor(".agent-chat[hidden]")).toMatch(/display\s*:\s*none/);
  });

  it("gives the Term side panel its room after the alt rule, whose padding: 0 would win", () => {
    const side = css.indexOf('.terminal-pane[data-term-side="on"] {');
    const alt = css.indexOf('.terminal-pane[data-state="alt"] { overflow: hidden; padding: 0; }');
    expect(alt).toBeGreaterThan(0);
    expect(side).toBeGreaterThan(alt);
    expect(ruleBodyFor('.terminal-pane[data-term-side="on"]')).toMatch(/padding-inline-end/);
    expect(ruleBodyFor(".ac-termside[hidden]")).toMatch(/display\s*:\s*none/);
  });

  it("keeps the progress row in the pane's flow, and its fill still under reduced motion", () => {
    const row = ruleBodyFor(".ac-progress");
    expect(row).toMatch(/flex\s*:\s*0\s+0\s+auto/);
    expect(row).not.toMatch(/position\s*:\s*(absolute|fixed)/);
    expect(ruleBodyFor(".ac-progress__fill")).toMatch(/transition\s*:\s*inline-size/);
    expect(css).toMatch(
      /prefers-reduced-motion:\s*reduce\)\s*\{\s*\.ac-progress__fill\s*\{\s*transition:\s*none/,
    );
  });

  it("draws the user's bubble with the shared token", () => {
    expect(ruleBodyFor(".agent-chat__bubble")).toContain("var(--user-bubble)");
  });

  it("gives every control a visible keyboard focus", () => {
    for (const selector of [
      ".agent-switch__tab:focus-visible",
      ".agent-chat__input:focus-visible",
      ".agent-chat__send:focus-visible",
      ".agent-chat__option:focus-visible",
      ".agent-chat__feed:focus-visible",
      ".agent-chat__link:focus-visible",
    ]) {
      expect(ruleBodyFor(selector)).toMatch(/outline\s*:/);
    }
  });

  it("dims a disabled composer", () => {
    expect(ruleBodyFor(".agent-chat__input:disabled")).toMatch(/opacity/);
    expect(ruleBodyFor(".agent-chat__send:disabled")).toMatch(/opacity/);
  });

  it("gives the feed and the composer one chosen width, and the side panel 320px", () => {
    // 820px unless the header's width button says otherwise (agent-chat/width.ts).
    expect(ruleBodyFor(".agent-chat")).toMatch(/--ac-col\s*:\s*820px/);
    expect(ruleBodyFor('.agent-chat[data-width="wide"]')).toMatch(/--ac-col\s*:\s*1200px/);
    expect(ruleBodyFor('.agent-chat[data-width="full"]')).toMatch(
      // A gutter beside the side panel, but never narrower than Normal.
      /--ac-col\s*:\s*max\(820px,\s*100% - 2 \* var\(--s3\)\)/,
    );
    expect(ruleBodyFor(".ac-column")).toMatch(/width\s*:\s*min\(var\(--ac-col\),\s*100%\)/);
    expect(ruleBodyFor(".ac-lower")).toMatch(/width\s*:\s*min\(var\(--ac-col\),\s*100%\)/);
    // A long message of yours stays readable in a full-width chat.
    expect(ruleBodyFor(".agent-chat__bubble")).toMatch(/max-width\s*:\s*min\(78%,\s*900px\)/);
    // One token for the panel's width, in Chat and beside the terminal in Term.
    expect(css).toMatch(/--ac-side-w\s*:\s*320px/);
    expect(ruleBodyFor(".ac-side")).toMatch(/width\s*:\s*var\(--ac-side-w\)/);
  });

  it("follows the terminal's font zoom keys, in the column only", () => {
    // Every size in the chat is its own pixel value, so the zoom scales the
    // column as a whole; the header and the side panel stay as they are.
    expect(ruleBodyFor(".ac-main")).toMatch(/zoom\s*:\s*var\(--terminal-font-scale\)/);
    expect(ruleBodyFor(".agent-chat")).not.toMatch(/zoom\s*:/);
  });

  it("lays the live terminal over the card's slot for the drawer, anchored to its bottom rows", () => {
    const drawer = ruleBodyFor(
      '.terminal-pane[data-view="chat"][data-drawer="on"] > .terminal-live',
    );
    expect(drawer).toMatch(/display\s*:\s*block/);
    expect(drawer).toMatch(/position\s*:\s*absolute/);
    const xterm = ruleBodyFor(
      '.terminal-pane[data-view="chat"][data-drawer="on"] > .terminal-live .xterm',
    );
    expect(xterm).toMatch(/transform\s*:\s*translateY\(var\(--drawer-shift/);
    // Wide agent screens scroll sideways instead of being cut.
    expect(drawer).toMatch(/overflow-x\s*:\s*auto/);
  });

  it("stops its animations for people who ask for reduced motion", () => {
    expect(css).toMatch(
      /prefers-reduced-motion: reduce\)\s*\{[^}]*ac-working svg[^}]*animation\s*:\s*none/,
    );
  });

  it("uses logical properties for what sits at the start or end, so Arabic mirrors", () => {
    expect(ruleBodyFor(".ac-side")).toMatch(/border-inline-start/);
    expect(ruleBodyFor(".agent-chat__bubble")).toMatch(/margin-inline-start\s*:\s*auto/);
    expect(ruleBodyFor(".ac-quote")).toMatch(/border-inline-start/);
    expect(ruleBodyFor(".agent-chat__row--user .ac-msg__foot")).toMatch(/justify-content/);
  });

  it("gives the new controls a visible keyboard focus", () => {
    for (const selector of [
      ".ac-jump:focus-visible",
      ".ac-file:focus-visible",
      ".ac-menu:focus-visible",
    ]) {
      expect(css).toContain(selector);
    }
  });

  it("draws one focus ring, on the composer's box, not on the field inside it", () => {
    expect(ruleBodyFor(".agent-chat__input:focus-visible")).toMatch(/outline\s*:\s*none/);
    expect(ruleBodyFor(".agent-chat__composer:focus-within")).toMatch(/outline\s*:\s*2px solid/);
  });

  it("keeps code, commands and diffs left aligned whatever the interface language", () => {
    expect(ruleBodyFor(".ac-code, .ac-cmd, .ac-diff, .ac-output__text")).toMatch(
      /text-align\s*:\s*left/,
    );
  });

  it("hides the tab's toolbar strip, and its band, while every pane shows Chat", () => {
    expect(ruleBodyFor(".terminal-split[data-chat-only]")).toMatch(/padding-block-start\s*:\s*0/);
    expect(css).toMatch(
      /\.terminal-split\[data-chat-only\] > :is\([^)]*\.reviews-toggle[^)]*\) \{\s*display: none;/,
    );
  });

  it("left-aligns command descriptions in the space after the name", () => {
    expect(ruleBodyFor(".ac-menu__row .ac-menu__note")).toMatch(/text-align\s*:\s*start/);
  });

  it("pads the header row at its sides, the same in Chat and Term", () => {
    expect(ruleBodyFor(".agent-bar")).toMatch(/padding-inline\s*:\s*var\(--s3\)/);
  });

  it("gives every chat scroller a themed thumb on a transparent track (classic scrollbars show a white track otherwise)", () => {
    const selectors = [
      ".agent-chat__feed",
      ".ac-side",
      ".ac-code",
      ".ac-diff",
      ".ac-output__text",
      ".ac-menu",
      ".ac-popover",
      ".ac-question__plan",
      '.terminal-pane[data-view="chat"] > .terminal-live',
    ];
    const rule =
      /(?:^|\n)\s*([^{}\n]*scrollbar-color[^{}\n]*|[^{}]*)\{[^}]*scrollbar-color\s*:\s*var\(--text-faint\)\s+transparent[^}]*\}/g;
    const heads = [...css.matchAll(rule)].map((m) => m[0]);
    const block = heads.join("\n");
    for (const selector of selectors) expect(block).toContain(selector);
  });

  it("keeps a message's Copy in its footer's flow: reserved height, only the opacity changes", () => {
    const foot = ruleBodyFor(".ac-msg__foot");
    expect(foot).not.toMatch(/position\s*:\s*(absolute|fixed)/);
    expect(foot).toMatch(/min-height\s*:\s*\d+px/);
    expect(ruleBodyFor(".ac-msg__foot .ac-copy")).toMatch(/opacity\s*:\s*0/);
    expect(css).toMatch(/\.ac-msg:focus-within \.ac-msg__foot \.ac-copy\s*\{\s*opacity\s*:\s*1/);
    expect(css).not.toContain("ac-msg__actions");
    // The row is still contained and never skipped.
    expect(ruleBodyFor(".ac-row")).toMatch(/contain\s*:\s*content/);
  });

  it("hangs list text in its own column and keeps a wide table inside its own box", () => {
    const item = ruleBodyFor(".agent-chat__item");
    expect(item).toMatch(/display\s*:\s*grid/);
    expect(item).toMatch(/grid-template-columns\s*:\s*var\(--ac-mk/);
    expect(ruleBodyFor(".ac-tablewrap")).toMatch(/overflow-x\s*:\s*auto/);
    expect(ruleBodyFor(".agent-chat__row--text")).toMatch(/line-height\s*:\s*1\.6/);
  });

  it("draws the mode and model buttons as bordered buttons with a disabled state", () => {
    expect(ruleBodyFor(".ac-textbutton")).toMatch(/border\s*:\s*1px solid/);
    expect(ruleBodyFor(".ac-textbutton:disabled")).toMatch(/opacity/);
  });
});
