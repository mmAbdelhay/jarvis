import { describe, expect, it } from "vitest";
import {
  atMinutes,
  formatTime,
  minutesOf,
  monthGrid,
  parseTime,
  quickPickTimes,
  sameDay,
  shiftMonth,
  stepTime,
} from "./date-time-pick";

describe("quickPickTimes", () => {
  it("30 min, 1 hour, tomorrow 9:00 and next Monday 9:00 (never today)", () => {
    // Wednesday 3 Dec 2025, 14:20.
    const now = new Date(2025, 11, 3, 14, 20).getTime();
    const q = quickPickTimes(now);
    expect(q.in30).toBe(now + 30 * 60_000);
    expect(q.in1h).toBe(now + 60 * 60_000);
    expect(q.tomorrow).toBe(new Date(2025, 11, 4, 9, 0).getTime());
    expect(q.monday).toBe(new Date(2025, 11, 8, 9, 0).getTime());
    // On a Monday, "next Monday" is a week away.
    const monday = new Date(2025, 11, 8, 8, 0).getTime();
    expect(quickPickTimes(monday).monday).toBe(new Date(2025, 11, 15, 9, 0).getTime());
  });
});

describe("monthGrid", () => {
  it("is 42 days starting on the chosen weekday", () => {
    const sun = monthGrid(2025, 11, 0);
    expect(sun).toHaveLength(42);
    expect(sun[0]?.getDay()).toBe(0);
    expect(sun.some((d) => d.getMonth() === 11 && d.getDate() === 1)).toBe(true);
    const sat = monthGrid(2025, 11, 6);
    expect(sat[0]?.getDay()).toBe(6);
  });
});

describe("times", () => {
  it("parses typed times, including Arabic digits", () => {
    expect(parseTime("9")).toBe(540);
    expect(parseTime("9:30")).toBe(570);
    expect(parseTime("930")).toBe(570);
    expect(parseTime("21:05")).toBe(1265);
    expect(parseTime("9.30")).toBe(570);
    expect(parseTime("٩:٣٠")).toBe(570);
    expect(parseTime("24:00")).toBeUndefined();
    expect(parseTime("9:75")).toBeUndefined();
    expect(parseTime("abc")).toBeUndefined();
  });
  it("formats and steps in 15 minutes, snapping to the grid and wrapping midnight", () => {
    expect(formatTime(570)).toBe("09:30");
    expect(stepTime(570, 1)).toBe(585);
    expect(stepTime(572, 1)).toBe(585);
    expect(stepTime(572, -1)).toBe(570);
    expect(stepTime(570, -1)).toBe(555);
    expect(stepTime(0, -1)).toBe(24 * 60 - 15);
    expect(stepTime(24 * 60 - 5, 1)).toBe(0);
  });
  it("combines a day and minutes, and reads them back", () => {
    const ms = atMinutes(new Date(2025, 11, 3, 1, 1), 570);
    expect(ms).toBe(new Date(2025, 11, 3, 9, 30).getTime());
    expect(minutesOf(ms)).toBe(570);
    expect(sameDay(new Date(ms), new Date(2025, 11, 3, 23, 0))).toBe(true);
  });
  it("moves a month across a year", () => {
    expect(shiftMonth({ y: 2025, m: 11 }, 1)).toEqual({ y: 2026, m: 0 });
    expect(shiftMonth({ y: 2025, m: 0 }, -1)).toEqual({ y: 2024, m: 11 });
  });
});
