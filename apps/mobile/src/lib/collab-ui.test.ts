import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hhmm,
  onTimeFormatChange,
  refreshSystemClock,
  setTimeFormat,
  systemUses12Hour,
  timeFormatSetting,
} from "./collab-ui";

afterEach(() => setTimeFormat("auto"));

const at = (h: number, m: number) => new Date(2026, 11, 6, h, m).getTime();

describe("hhmm", () => {
  it("writes 24-hour HH:MM", () => {
    expect(hhmm(at(15, 7), "24h")).toBe("15:07");
    expect(hhmm(at(0, 5), "24h")).toBe("00:05");
  });

  it("writes 12-hour H:MM AM/PM, with noon and midnight as 12", () => {
    expect(hhmm(at(15, 7), "12h")).toBe("3:07 PM");
    expect(hhmm(at(9, 7), "12h")).toBe("9:07 AM");
    expect(hhmm(at(0, 5), "12h")).toBe("12:05 AM");
    expect(hhmm(at(12, 30), "12h")).toBe("12:30 PM");
  });

  it("follows the chosen setting, and the device's locale when automatic", () => {
    setTimeFormat("12h");
    expect(timeFormatSetting()).toBe("12h");
    expect(hhmm(at(15, 7))).toBe("3:07 PM");
    setTimeFormat("24h");
    expect(hhmm(at(15, 7))).toBe("15:07");
    setTimeFormat("auto");
    expect(hhmm(at(15, 7))).toBe(hhmm(at(15, 7), systemUses12Hour() ? "12h" : "24h"));
  });
});

describe("the OS clock format is read once and refreshed on demand", () => {
  it("asks the platform on refresh only, not for every timestamp", () => {
    const read = vi.fn(() => true);
    refreshSystemClock(read);
    for (let i = 0; i < 50; i++) hhmm(at(15, 7));
    expect(read).toHaveBeenCalledTimes(1);
    expect(hhmm(at(15, 7))).toBe("3:07 PM");
    refreshSystemClock(() => false);
    expect(hhmm(at(15, 7))).toBe("15:07");
  });

  it("redraws mounted screens only when Automatic is chosen and the setting changed", () => {
    refreshSystemClock(() => false);
    const seen = vi.fn();
    const off = onTimeFormatChange(seen);
    refreshSystemClock(() => false);
    expect(seen).not.toHaveBeenCalled();
    refreshSystemClock(() => true);
    expect(seen).toHaveBeenCalledTimes(1);
    setTimeFormat("24h");
    seen.mockClear();
    refreshSystemClock(() => false);
    expect(seen).not.toHaveBeenCalled();
    off();
  });
});
