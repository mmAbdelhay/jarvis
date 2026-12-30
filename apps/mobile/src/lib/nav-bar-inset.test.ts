import { describe, expect, it } from "vitest";
import { insetsBelowReserve, navBarReserve, sideReserve } from "./nav-bar-inset";

const insets = { top: 24, right: 0, bottom: 48, left: 0 };

describe("navBarReserve", () => {
  it("reserves the bottom inset on android only", () => {
    expect(navBarReserve("android", 48)).toBe(48);
    expect(navBarReserve("ios", 34)).toBe(0);
    expect(navBarReserve("web", 20)).toBe(0);
  });

  it("never reserves a negative or non-finite height", () => {
    expect(navBarReserve("android", -5)).toBe(0);
    expect(navBarReserve("android", Number.NaN)).toBe(0);
  });
});

describe("insetsBelowReserve", () => {
  it("zeroes the bottom inset below an android reserve so screens do not pad twice", () => {
    expect(insetsBelowReserve("android", insets)).toEqual({ ...insets, bottom: 0 });
  });

  it("does the same for a bar at the side of a phone on its side", () => {
    const side = { top: 24, right: 48, bottom: 0, left: 30 };
    expect(insetsBelowReserve("android", side)).toEqual({ top: 24, right: 0, bottom: 0, left: 0 });
    expect(insetsBelowReserve("ios", side)).toBe(side);
  });

  it("keeps insets unchanged on ios and when there is no nav bar", () => {
    expect(insetsBelowReserve("ios", insets)).toBe(insets);
    const none = { ...insets, bottom: 0 };
    expect(insetsBelowReserve("android", none)).toBe(none);
  });
});

describe("sideReserve", () => {
  const side = { top: 24, right: 48, bottom: 0, left: 30 };

  it("keeps the space on the same edge of the screen in both reading directions", () => {
    expect(sideReserve("android", side, false)).toEqual({ paddingStart: 30, paddingEnd: 48 });
    expect(sideReserve("android", side, true)).toEqual({ paddingStart: 48, paddingEnd: 30 });
    expect(sideReserve("ios", side, false)).toEqual({ paddingStart: 0, paddingEnd: 0 });
  });
});
