// The Jarvis date and time picker's logic (the laptop's renderer/date-time-picker.ts, without
// the DOM): quick picks, the month grid, typed times and 15-minute steps. The phone's
// components/DateTimePicker.tsx draws it.

export const TIME_STEP_MIN = 15;

/** The quick picks' times from `now`. */
export function quickPickTimes(now: number): {
  in30: number;
  in1h: number;
  tomorrow: number;
  monday: number;
} {
  const d = new Date(now);
  const at9 = (days: number): number =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 9, 0, 0, 0).getTime();
  // Next Monday: never today, even on a Monday.
  const toMonday = (8 - d.getDay()) % 7 || 7;
  return {
    in30: now + 30 * 60_000,
    in1h: now + 60 * 60_000,
    tomorrow: at9(1),
    monday: at9(toMonday),
  };
}

/** The 6x7 days of `month` (0-11) of `year`, starting on `weekStart` (0 Sunday, 6 Saturday). */
export function monthGrid(year: number, month: number, weekStart: number): Date[] {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() - weekStart + 7) % 7;
  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - lead + i));
}

/** Minutes after midnight for "9", "9:30", "0930", "21:05", "9.30"; undefined otherwise. */
export function parseTime(text: string): number | undefined {
  const t = text.trim().replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660));
  let m = /^(\d{1,2})(?:[:.](\d{2}))?$/.exec(t);
  if (m === null) {
    const four = /^(\d{1,2})(\d{2})$/.exec(t);
    if (four === null) return undefined;
    m = four;
  }
  const h = Number(m[1]);
  const mi = m[2] === undefined ? 0 : Number(m[2]);
  if (h > 23 || mi > 59) return undefined;
  return h * 60 + mi;
}

export const formatTime = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** One 15-minute step up or down, snapping to the grid first, wrapping around midnight. */
export function stepTime(minutes: number, dir: 1 | -1): number {
  const snapped =
    dir > 0
      ? Math.floor(minutes / TIME_STEP_MIN) * TIME_STEP_MIN + TIME_STEP_MIN
      : Math.ceil(minutes / TIME_STEP_MIN) * TIME_STEP_MIN - TIME_STEP_MIN;
  return (snapped + 24 * 60) % (24 * 60);
}

/** `day` (any time that day) at `minutes` after midnight, local. */
export function atMinutes(day: Date, minutes: number): number {
  return new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    Math.floor(minutes / 60),
    minutes % 60,
    0,
    0,
  ).getTime();
}

export const minutesOf = (ms: number): number => {
  const d = new Date(ms);
  return d.getHours() * 60 + d.getMinutes();
};

export const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();

/** `month` moved by `delta` months: { y, m }. */
export function shiftMonth(
  view: { y: number; m: number },
  delta: number,
): { y: number; m: number } {
  const total = view.y * 12 + view.m + delta;
  return { y: Math.floor(total / 12), m: ((total % 12) + 12) % 12 };
}
