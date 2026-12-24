// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatClock,
  loadChatPrefs,
  noteChatPrefs,
  noteSystemClock,
  onChatPrefsChange,
  soundVolume,
  timeFormatPref,
} from "./chat-prefs.js";

afterEach(() => noteChatPrefs({ volume: 80, timeFormat: "auto" }));

// 2024-03-05 15:07 local time.
const AT = new Date(2024, 2, 5, 15, 7).getTime();
const MORNING = new Date(2024, 2, 5, 9, 7).getTime();

describe("chat prefs", () => {
  it("formats the clock as 24-hour or 12-hour, and follows the locale when automatic", () => {
    expect(formatClock(AT, "24h")).toBe("15:07");
    expect(formatClock(MORNING, "24h")).toBe("09:07");
    expect(formatClock(AT, "12h")).toMatch(/^3:07\s?PM$/i);
    expect(formatClock(MORNING, "12h")).toMatch(/^9:07\s?AM$/i);
    expect(formatClock(AT, "auto")).toBe(
      new Date(AT)
        .toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        .replace(/^0(\d:)/, "$1"),
    );
  });

  it("uses the chosen format by default and tells listeners only about real changes", () => {
    const seen = vi.fn();
    const off = onChatPrefsChange(seen);
    noteChatPrefs({ timeFormat: "24h", volume: 30 });
    expect(timeFormatPref()).toBe("24h");
    expect(soundVolume()).toBe(30);
    expect(formatClock(AT)).toBe("15:07");
    noteChatPrefs({ timeFormat: "24h", volume: 30 });
    expect(seen).toHaveBeenCalledTimes(1);
    off();
    noteChatPrefs({ volume: 50 });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("follows the OS 12/24-hour switch main reports when automatic", () => {
    noteSystemClock({ hour12: false });
    expect(formatClock(AT, "auto")).toBe("15:07");
    noteSystemClock({ hour12: true });
    expect(formatClock(AT, "auto")).toMatch(/^0?3:07\s?PM$/i);
    // An explicit choice wins over the OS.
    expect(formatClock(AT, "24h")).toBe("15:07");
    noteSystemClock({});
    expect(formatClock(AT, "auto")).toBe(
      new Date(AT)
        .toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        .replace(/^0(\d:)/, "$1"),
    );
  });

  it("loads the stored values once, and survives a failing read", async () => {
    loadChatPrefs({
      chatPrefs: async () => ({
        previews: true,
        sounds: true,
        images: true,
        volume: 20,
        timeFormat: "12h",
      }),
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(soundVolume()).toBe(20);
    expect(timeFormatPref()).toBe("12h");
    loadChatPrefs({ chatPrefs: () => Promise.reject(new Error("x")) });
    loadChatPrefs({});
    await Promise.resolve();
    expect(soundVolume()).toBe(20);
  });
});
