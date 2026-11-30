import { describe, expect, it } from "vitest";
import { STRINGS } from "./i18n";
import { TAB_ICONS, TAB_NAMES, tabBadge } from "./tab-model";

describe("tabs", () => {
  it("include People, each with a label and an icon", () => {
    expect(TAB_NAMES).toContain("people");
    for (const name of TAB_NAMES) {
      expect(STRINGS[`nav.${name}`]).toBeDefined();
      expect(TAB_ICONS[name]).not.toBe("");
    }
  });

  it("badge hides at zero and caps", () => {
    expect(tabBadge(0)).toBeUndefined();
    expect(tabBadge(5)).toBe("5");
    expect(tabBadge(150)).toBe("99+");
  });
});
