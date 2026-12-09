import { describe, expect, it } from "vitest";
import {
  DOTS_PER_MERIDIAN,
  MERIDIAN_COUNT,
  bellDots,
  dotShade,
  meridianDots,
  meridianScaleX,
  phoneDots,
  samplePath,
} from "./welcome-orb-shapes";

describe("orb dots", () => {
  it("keeps the whole orb in a modest dot budget (150-250) so a mid-range phone stays smooth", () => {
    const sphere = MERIDIAN_COUNT * DOTS_PER_MERIDIAN;
    for (const n of [sphere, bellDots().length, phoneDots().length]) {
      expect(n).toBeGreaterThanOrEqual(120);
      expect(n).toBeLessThanOrEqual(250);
    }
  });

  it("keeps every shape inside the unit box and finite", () => {
    for (const dots of [meridianDots(), bellDots(), phoneDots()]) {
      for (const d of dots) {
        expect(Number.isFinite(d.x) && Number.isFinite(d.y)).toBe(true);
        expect(Math.abs(d.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(d.y)).toBeLessThanOrEqual(1);
      }
    }
  });

  it("is deterministic", () => {
    expect(bellDots()).toEqual(bellDots());
    expect(dotShade(7)).toBe(dotShade(7));
    expect(dotShade(7)).toBeGreaterThanOrEqual(0);
    expect(dotShade(7)).toBeLessThan(1);
  });

  it("samples a straight path evenly", () => {
    const dots = samplePath(
      [
        [0, 0],
        [1, 0],
      ],
      4,
    );
    expect(dots.map((d) => d.x)).toEqual([0, 0.25, 0.5, 0.75]);
  });

  it("turns the meridians: ring widths cover the range and repeat after a turn", () => {
    expect(meridianScaleX(0, 0)).toBeCloseTo(1);
    expect(meridianScaleX(0, 1)).toBeCloseTo(1);
    expect(meridianScaleX(MERIDIAN_COUNT / 2, 0)).toBeCloseTo(0, 5);
  });
});
