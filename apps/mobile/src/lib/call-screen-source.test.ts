// Guards for the call screen's rebuild (phone UX review B1, B3, S17, S24, S28): read as source,
// like the other screen guards, because jsdom cannot lay the native views out.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (p: string): string => readFileSync(join(HERE, p), "utf8");
const call = read("../../app/call.tsx");
const extras = read("../components/CallExtrasLayer.tsx");
const layout = read("../../app/_layout.tsx");
const banners = read("../components/TopBanners.tsx");

describe("call screen follows design screen 4", () => {
  it("draws no text glyphs as icons", () => {
    for (const glyph of ["▶︎", "✕", "✆", "🎙", "🔇", "☺", "⟳", "✋"]) {
      expect(call.includes(glyph), `call.tsx has ${glyph}`).toBe(false);
      expect(extras.includes(`"${glyph}"`), `CallExtrasLayer has ${glyph}`).toBe(false);
    }
  });

  it("has no background control (not feasible on the phone this round)", () => {
    expect(/background/i.test(extras.replace(/backgroundColor/g, ""))).toBe(false);
    expect(call.includes('"background"')).toBe(false);
  });

  it("has a picture-in-picture button and one 46dp round family", () => {
    expect(call).toContain('icon="pip"');
    expect(extras).toMatch(/width: 46,\s*height: 46,\s*borderRadius: 23/);
    expect(extras).not.toMatch(/width: 60/);
  });

  it("hides the native header while a call is live", () => {
    expect(call).toContain("headerShown: !wide && !live");
  });

  it("builds the captions sheet on the shared Sheet (DirModal inside), not a raw Modal, and the hand note is not a live region", () => {
    expect(extras).toContain("<Sheet");
    expect(extras).toContain("<AppSwitch");
    expect(/<Modal[\s>]/.test(extras)).toBe(false);
    const hand = extras.slice(
      extras.indexOf("export function HandNote"),
      extras.indexOf("export function CaptionBar"),
    );
    expect(hand).not.toContain("accessibilityLiveRegion");
    expect(hand).not.toContain('accessibilityRole="alert"');
  });
});

describe("banners sit under the status bar once", () => {
  it("the layout wraps the stack in TopBanners, which zeroes the screens' top inset while one shows", () => {
    expect(layout).toContain("<TopBanners");
    expect(banners).toContain("SafeAreaInsetsContext.Provider");
    expect(banners).toMatch(/top: 0/);
    expect(banners).toContain("insets.top");
  });
});
