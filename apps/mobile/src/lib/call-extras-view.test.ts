import { describe, expect, it } from "vitest";
import { captionRows, engineNotice } from "./call-extras-view";
import { SELF_KEY } from "./call-extras-store";

const line = (login: string, id: number, text: string, final: boolean) => ({
  login,
  id,
  text,
  final,
  lang: "ar",
});

describe("captionRows", () => {
  it("shows the translation as the main line with the original under it", () => {
    const rows = captionRows([line("bob", 1, "مرحبا", true)], { "bob:1": "Hello" });
    expect(rows).toEqual([
      { key: "bob:1", login: "bob", primary: "Hello", original: "مرحبا", final: true },
    ]);
  });

  it("keeps the original while interim and when there is no translation", () => {
    expect(captionRows([line("bob", 1, "مر", false)], { "bob:1": "x" })[0]).toMatchObject({
      primary: "مر",
    });
    expect(captionRows([line("bob", 2, "hi", true)], {})[0]).toEqual({
      key: "bob:2",
      login: "bob",
      primary: "hi",
      final: true,
    });
  });

  it("marks mine and shows only the newest rows", () => {
    const rows = captionRows(
      [line("a", 1, "1", true), line("b", 1, "2", true), line(SELF_KEY, 1, "3", true)],
      {},
    );
    expect(rows.map((r) => r.login)).toEqual(["b", null]);
  });
});

describe("engineNotice", () => {
  it("is quiet unless the recognizer failed", () => {
    expect(engineNotice("idle")).toBeUndefined();
    expect(engineNotice("running")).toBeUndefined();
    expect(engineNotice({ error: "unavailable" })).toBe("call.cc.unavailable");
    expect(engineNotice({ error: "no-language-pack" })).toBe("call.cc.nolang");
    expect(engineNotice({ error: "permission" })).toBe("call.cc.permission");
    expect(engineNotice({ error: "failed" })).toBe("call.cc.failed");
  });
});

describe("caption legibility over video", () => {
  it("keeps 4.5:1 for the original line and the main line over the brightest frame", async () => {
    const { contrastRatio, overFrame } = await import("./call-extras-view");
    const { theme } = await import("./theme");
    const worst = overFrame(theme.colors.callCaption, "#FFFFFF");
    expect(contrastRatio(theme.colors.textSecondary, worst)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.colors.text, worst)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.colors.accentText, worst)).toBeGreaterThanOrEqual(4.5);
    // The old dim line over the old scrim did not.
    const old = overFrame("rgba(3,4,7,0.72)", "#FFFFFF");
    expect(contrastRatio(theme.colors.textDim, old)).toBeLessThan(4.5);
  });
});

describe("lineDirection", () => {
  it("follows the first strong letter", async () => {
    const { lineDirection } = await import("./call-extras-view");
    expect(lineDirection("شايف الشاشة")).toBe("rtl");
    expect(lineDirection("12 الـ reconnect")).toBe("rtl");
    expect(lineDirection("Can you see")).toBe("ltr");
    expect(lineDirection("... ")).toBe("ltr");
  });
});
