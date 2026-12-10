// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  clampSideWidth,
  loadSideWidth,
  saveSideWidth,
  widthFromPointer,
} from "./chat-side-width.js";

beforeEach(() => window.localStorage.clear());

describe("chat side width", () => {
  it("clamps to 320px and 60% of the column", () => {
    expect(clampSideWidth(100, 1000)).toBe(320);
    expect(clampSideWidth(500, 1000)).toBe(500);
    expect(clampSideWidth(900, 1000)).toBe(600);
    expect(clampSideWidth(900, 0)).toBe(900);
    expect(clampSideWidth(400, 400)).toBe(320);
  });
  it("remembers the width", () => {
    expect(loadSideWidth()).toBeUndefined();
    saveSideWidth(444.4);
    expect(loadSideWidth()).toBe(444);
    window.localStorage.setItem("jarvis.chatSideWidth", "junk");
    expect(loadSideWidth()).toBeUndefined();
  });
  it("measures from the panel's own edge, flipped in RTL", () => {
    const box = { left: 100, right: 1100 };
    expect(widthFromPointer(700, box, false)).toBe(400);
    expect(widthFromPointer(500, box, true)).toBe(400);
  });
});
