import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sideWidthFor } from "./chat-zoom.js";

const css = readFileSync(fileURLToPath(new URL("./styles.css", import.meta.url)), "utf8");

describe("composer pickers under chat zoom (emoji, GIF, date)", () => {
  const rule = (sel: string): string => {
    const at = css.indexOf(`\n${sel} {`);
    expect(at, sel).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf("}", at));
  };

  it("are capped by the composer they hang from, never by the viewport", () => {
    for (const sel of [".chat-emoji, .chat-gifpop", ".chat-mentionpop", ".chat-slashpop"]) {
      expect(rule(sel)).toContain("max-inline-size: 100%");
      expect(rule(sel)).not.toContain("vw");
    }
    expect(rule(".dtp")).toContain("min(280px, 100%)");
    expect(rule(".chat-pop-host")).toContain("inset-inline: 0");
  });

  it("fit the thread panel at 110, 125 and 150 percent", () => {
    // The panel is 380 screen px; the composer inside it is the panel's own px minus margins,
    // and a picker is min(350, composer) wide in those same px, so it always fits.
    for (const percent of [110, 125, 150]) {
      const scale = percent / 100;
      const composer = sideWidthFor(380, scale) - 24;
      const picker = Math.min(350, composer);
      expect(picker * scale).toBeLessThanOrEqual(380 - 24 * scale);
      expect(picker).toBeLessThanOrEqual(composer);
    }
  });

  it("the Aa popover is not zoomed and does not take the chat scale", () => {
    expect(css).toContain(".chat-float-box.is-unzoomed { zoom: 1;");
  });
});
