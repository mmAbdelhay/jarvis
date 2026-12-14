// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { floatPlacement, loadChatZoom, saveChatZoom, sideWidthFor, stepZoom } from "./chat-zoom.js";

beforeEach(() => window.localStorage.clear());

describe("stepZoom", () => {
  it("walks the steps and stops at the ends", () => {
    expect(stepZoom(100, 1)).toBe(110);
    expect(stepZoom(110, 1)).toBe(125);
    expect(stepZoom(150, 1)).toBe(150);
    expect(stepZoom(100, -1)).toBe(90);
    expect(stepZoom(90, -1)).toBe(90);
  });
  it("resets to 100 and snaps an odd value to the nearest step first", () => {
    expect(stepZoom(150, 0)).toBe(100);
    expect(stepZoom(118, 1)).toBe(150);
  });
});

describe("remembering the zoom", () => {
  it("defaults to 100% and the capped width, and keeps what was saved", () => {
    expect(loadChatZoom()).toEqual({ percent: 100, wide: false });
    saveChatZoom({ percent: 125, wide: true });
    expect(loadChatZoom()).toEqual({ percent: 125, wide: true });
  });
  it("ignores a stored value that is not a step", () => {
    window.localStorage.setItem("jarvis.chatZoom", JSON.stringify({ percent: 333, wide: true }));
    expect(loadChatZoom()).toEqual({ percent: 100, wide: true });
    window.localStorage.setItem("jarvis.chatZoom", "{nope");
    expect(loadChatZoom()).toEqual({ percent: 100, wide: false });
  });
});

describe("floatPlacement", () => {
  const host = { top: 100, bottom: 900, left: 300, right: 1100 };
  const anchor = { top: 500, bottom: 530, left: 900, right: 940 };
  it("places above the anchor in the node's own pixels at 100%", () => {
    // above = 500-100-6-120 = 274
    expect(floatPlacement({ anchor, host, nodeHeight: 120, scale: 1, rtl: false })).toEqual({
      top: 274,
      right: 160,
    });
  });
  it("at 150% the viewport offsets are divided by the zoom the node itself carries", () => {
    // The same on-screen spot (274px down, 160px from the right) is 183 and 107 zoomed px.
    expect(floatPlacement({ anchor, host, nodeHeight: 120, scale: 1.5, rtl: false })).toEqual({
      top: 183,
      right: 107,
    });
  });
  it("goes below the anchor when there is no room above, and stays inside the host", () => {
    const top = { top: 120, bottom: 150, left: 900, right: 940 };
    const p = floatPlacement({ anchor: top, host, nodeHeight: 120, scale: 1.5, rtl: false });
    expect(p.top).toBe(Math.round((150 - 100 + 6) / 1.5));
    const low = { top: 880, bottom: 900, left: 900, right: 940 };
    const q = floatPlacement({ anchor: low, host, nodeHeight: 700, scale: 1, rtl: false });
    expect(q.top).toBeGreaterThanOrEqual(8);
    expect(q.top + 700).toBeLessThanOrEqual(800 - 8 + 0.0001);
  });
  it("uses the left edge in a right-to-left chat", () => {
    expect(floatPlacement({ anchor, host, nodeHeight: 120, scale: 1.5, rtl: true })).toEqual({
      top: 183,
      left: 400,
    });
  });
});

describe("sideWidthFor", () => {
  it("makes the zoomed panel as wide on screen as it was dragged", () => {
    expect(sideWidthFor(380, 1)).toBe(380);
    expect(sideWidthFor(450, 1.5)).toBe(300);
  });
});
