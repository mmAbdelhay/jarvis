// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  createDateTimePicker,
  formatTime,
  monthGrid,
  parseTime,
  quickPickTimes,
  stepTime,
} from "./date-time-picker.js";

// Wednesday 2026-12-02 14:10 local.
const NOW = new Date(2026, 11, 2, 14, 10).getTime();

describe("date-time picker helpers", () => {
  it("quick picks: +30 min, +1 h, tomorrow 9:00, next Monday 9:00", () => {
    const q = quickPickTimes(NOW);
    expect(q.in30).toBe(NOW + 30 * 60_000);
    expect(q.in1h).toBe(NOW + 60 * 60_000);
    expect(new Date(q.tomorrow)).toEqual(new Date(2026, 11, 3, 9, 0));
    expect(new Date(q.monday)).toEqual(new Date(2026, 11, 7, 9, 0));
    // On a Monday, next Monday is a week away.
    expect(new Date(quickPickTimes(new Date(2026, 11, 7, 8, 0).getTime()).monday)).toEqual(
      new Date(2026, 11, 14, 9, 0),
    );
  });
  it("lays out a month in 6 weeks from the week's first day", () => {
    const g = monthGrid(2026, 11, 0);
    expect(g).toHaveLength(42);
    expect(g[0]?.getDay()).toBe(0);
    expect(g.find((d) => d.getMonth() === 11)?.getDate()).toBe(1);
    expect(monthGrid(2026, 11, 6)[0]?.getDay()).toBe(6);
  });
  it("reads typed times and steps by 15 minutes", () => {
    expect(parseTime("9")).toBe(540);
    expect(parseTime("9:30")).toBe(570);
    expect(parseTime("0930")).toBe(570);
    expect(parseTime("21.05")).toBe(21 * 60 + 5);
    expect(parseTime("٩:٣٠")).toBe(570);
    for (const bad of ["24:00", "9:60", "x", ""]) expect(parseTime(bad)).toBeUndefined();
    expect(formatTime(stepTime(14 * 60 + 10, 1))).toBe("14:15");
    expect(formatTime(stepTime(14 * 60 + 10, -1))).toBe("14:00");
    expect(formatTime(stepTime(23 * 60 + 45, 1))).toBe("00:00");
  });
});

describe("date-time picker", () => {
  const make = (over = {}) => {
    const onChange = vi.fn();
    const onQuickPick = vi.fn();
    const p = createDateTimePicker({
      initial: NOW + 3_600_000,
      now: () => NOW,
      language: "en",
      onChange,
      onQuickPick,
      ...over,
    });
    document.body.replaceChildren(p.el);
    return { p, onChange, onQuickPick };
  };
  const key = (el: Element, k: string) =>
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

  it("starts on its value, with the time field and the timezone", () => {
    const { p } = make();
    expect(p.value()).toBe(new Date(2026, 11, 2, 15, 10).getTime());
    expect((p.el.querySelector(".dtp-time-in") as HTMLInputElement).value).toBe("15:10");
    expect(p.el.querySelector(".dtp-day.is-sel")?.textContent).toBe("2");
    expect(p.el.querySelector(".dtp-tz")?.textContent).not.toBe(undefined);
  });

  it("a quick pick sets the value and is reported", () => {
    const { p, onQuickPick } = make();
    (p.el.querySelector(".dtp-qp:nth-child(3)") as HTMLButtonElement).click();
    expect(p.value()).toBe(new Date(2026, 11, 3, 9, 0).getTime());
    expect(onQuickPick).toHaveBeenCalledWith(new Date(2026, 11, 3, 9, 0).getTime());
  });

  it("moves through days with the keyboard, never into the past", () => {
    const { p, onChange } = make();
    const grid = p.el.querySelector(".dtp-grid") as HTMLElement;
    key(grid, "ArrowRight");
    expect(new Date(p.value() as number).getDate()).toBe(3);
    key(grid, "ArrowDown");
    expect(new Date(p.value() as number).getDate()).toBe(10);
    key(grid, "PageDown");
    expect(new Date(p.value() as number).getMonth()).toBe(0);
    p.set(NOW);
    key(grid, "ArrowLeft");
    expect(new Date(p.value() as number).getDate()).toBe(2);
    expect(onChange).toHaveBeenCalled();
    expect(
      (p.el.querySelector('[data-date="Tue Dec 01 2026"]') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("changes months with the arrows, and takes a typed or stepped time", () => {
    const { p } = make();
    (p.el.querySelector('[aria-label="Next month"]') as HTMLButtonElement).click();
    expect(p.el.querySelector(".dtp-title")?.textContent).toContain("2027");
    const time = p.el.querySelector(".dtp-time-in") as HTMLInputElement;
    time.value = "930";
    time.dispatchEvent(new Event("input"));
    expect(new Date(p.value() as number).getHours()).toBe(9);
    time.value = "nope";
    time.dispatchEvent(new Event("input"));
    expect(p.value()).toBeUndefined();
    expect(time.getAttribute("aria-invalid")).toBe("true");
    time.value = "10:00";
    time.dispatchEvent(new Event("input"));
    key(time, "ArrowUp");
    expect(time.value).toBe("10:15");
  });
});
