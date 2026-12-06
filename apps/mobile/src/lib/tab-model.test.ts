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

describe("beta 6 phone bar", () => {
  it("has four tabs, two each side, with the mic exactly in the middle", async () => {
    const { PHONE_BAR_ORDER } = await import("./tab-model");
    expect(PHONE_BAR_ORDER).toEqual(["dashboard", "people", "voice", "sessions", "workspace"]);
    expect(PHONE_BAR_ORDER.indexOf("voice")).toBe((PHONE_BAR_ORDER.length - 1) / 2);
  });

  it("sends /changes to Workspace's Changes section, keeping the session", async () => {
    const { changesRedirect } = await import("./tab-model");
    expect(changesRedirect(undefined)).toEqual({
      pathname: "/workspace",
      params: { section: "changes" },
    });
    expect(changesRedirect("s1")).toEqual({
      pathname: "/workspace",
      params: { section: "changes", session: "s1" },
    });
  });
});
