// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { avatar, badge, bdi, initialsOf, presenceDot, relativeSeen, tintFor } from "./collab-ui.js";

describe("tintFor", () => {
  it("is stable per login, case-insensitive, and one of three tints", () => {
    expect(tintFor("bob")).toBe(tintFor("bob"));
    expect(tintFor("Bob")).toBe(tintFor("bob"));
    const seen = new Set(
      ["alice", "bob", "sara", "dave", "erin", "frank", "gus", "hal"].map(tintFor),
    );
    for (const t of seen) expect([0, 1, 2]).toContain(t);
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("initialsOf", () => {
  it("uses the first letter of the display name, else the login, uppercased", () => {
    expect(initialsOf("bob", "Bob Test")).toBe("B");
    expect(initialsOf("sara")).toBe("S");
    expect(initialsOf("@sara", "")).toBe("S");
    expect(initialsOf("x", "علي")).toBe("ع");
  });
});

describe("avatar", () => {
  it("renders initials on a tint with no image, and a labelled presence dot", () => {
    const el = avatar("bob", { name: "Bob Test", size: "sm", presence: "online" });
    expect(el.textContent).toBe("B");
    expect(el.querySelector("img")).toBeNull();
    expect(el.className).toContain("collab-av--sm");
    expect(el.className).toContain(`collab-av--t${tintFor("bob")}`);
    expect(el.querySelector(".collab-dot")?.getAttribute("aria-label")).toBe("online");
  });

  it("has no dot without a presence", () => {
    expect(avatar("bob").querySelector(".collab-dot")).toBeNull();
  });
});

describe("presenceDot", () => {
  it("always carries a text label", () => {
    expect(presenceDot("online").getAttribute("title")).toBe("online");
    expect(presenceDot("offline").getAttribute("aria-label")).toBe("offline");
    expect(presenceDot("connecting").getAttribute("aria-label")).toBe("connecting");
  });
});

describe("badge", () => {
  it("shows the number, caps at 99+, and is hidden at 0", () => {
    expect(badge(3).textContent).toBe("3");
    expect(badge(120).textContent).toBe("99+");
    expect(badge(0).hidden).toBe(true);
    expect(badge(3).hidden).toBe(false);
  });
});

describe("bdi", () => {
  it("wraps text in a bdi element as text, not markup", () => {
    const el = bdi("<b>@bob</b>");
    expect(el.tagName).toBe("BDI");
    expect(el.textContent).toBe("<b>@bob</b>");
    expect(el.querySelector("b")).toBeNull();
  });
});

describe("relativeSeen", () => {
  it("formats a past time compactly", () => {
    const now = 10_000_000_000;
    expect(relativeSeen(now - 5_000, now)).toBe("just now");
    expect(relativeSeen(now - 2 * 3_600_000, now)).toBe("2h ago");
  });
});
