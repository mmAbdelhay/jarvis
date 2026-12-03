// A Jarvis-styled date and time picker (beta 5): quick picks, a month calendar and a time field,
// in place of the platform's own <input type="datetime-local"> (which on Linux is a light GTK
// widget). Used by Send later (chat-composer.ts) and the status dialog's "clear after".
//
// Keyboard: the calendar is a grid — arrows move a day (left/right follow the reading
// direction), PageUp/PageDown a month, Home/End the week, Enter or Space picks. The time field
// takes typing ("9", "9:30", "21:05", "930") and ArrowUp/ArrowDown in 15-minute steps.
import { PRIMARY_LANGUAGE } from "../src/messages.js";

export const TIME_STEP_MIN = 15;
const DAY_MS = 86_400_000;

export type DateTimePickerOptions = {
  /** The first value shown. */
  initial: number;
  /** Show "in 30 min · in 1 hour · tomorrow 9:00 · next Monday 9:00". */
  quickPicks?: boolean;
  /** Called on every change (a pick, a day, a time). */
  onChange?(ms: number): void;
  /** A quick pick chosen: the caller may act on it at once (Send later schedules). */
  onQuickPick?(ms: number): void;
  now?(): number;
  language?: "en" | "ar";
};

export type DateTimePicker = {
  el: HTMLElement;
  /** The picked time, or undefined while the time field holds something that is not a time. */
  value(): number | undefined;
  set(ms: number): void;
  focus(): void;
};

const LABELS = {
  en: {
    in30: "In 30 min",
    in1h: "In 1 hour",
    tomorrow: "Tomorrow 9:00",
    monday: "Next Monday 9:00",
    prev: "Previous month",
    next: "Next month",
    time: "Time",
    timeHint: "↑↓ 15 min",
    calendar: "Calendar",
    quick: "Quick picks",
  },
  ar: {
    in30: "بعد 30 دقيقة",
    in1h: "بعد ساعة",
    tomorrow: "غدًا 9:00",
    monday: "الاثنين القادم 9:00",
    prev: "الشهر السابق",
    next: "الشهر التالي",
    time: "الوقت",
    timeHint: "↑↓ 15 دقيقة",
    calendar: "التقويم",
    quick: "اختيارات سريعة",
  },
};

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

/** The 6×7 days of `month` (0–11) of `year`, starting on `weekStart` (0 Sunday, 1 Monday). */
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

const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();

export function createDateTimePicker(o: DateTimePickerOptions): DateTimePicker {
  const lang = o.language ?? PRIMARY_LANGUAGE;
  const L = LABELS[lang];
  const locale = lang === "ar" ? "ar" : undefined;
  const now = o.now ?? Date.now;
  // The week starts on Saturday in Arabic (Egypt, the Gulf), on Sunday in English.
  const weekStart = lang === "ar" ? 6 : 0;

  let day = new Date(o.initial);
  day = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  let minutes = new Date(o.initial).getHours() * 60 + new Date(o.initial).getMinutes();
  let view = { y: day.getFullYear(), m: day.getMonth() };
  let timeOk = true;

  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
    const e = document.createElement(tag);
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  const root = make("div", "dtp");
  const quick = make("div", "dtp-quick");
  quick.setAttribute("role", "group");
  quick.setAttribute("aria-label", L.quick);
  const head = make("div", "dtp-head");
  const title = make("div", "dtp-title");
  title.setAttribute("aria-live", "polite");
  const prev = make("button", "dtp-nav", lang === "ar" ? "›" : "‹");
  prev.type = "button";
  prev.setAttribute("aria-label", L.prev);
  const next = make("button", "dtp-nav", lang === "ar" ? "‹" : "›");
  next.type = "button";
  next.setAttribute("aria-label", L.next);
  head.append(prev, title, next);
  const grid = make("div", "dtp-grid");
  grid.setAttribute("role", "grid");
  grid.setAttribute("aria-label", L.calendar);
  const timeRow = make("div", "dtp-time");
  const timeLabel = make("label", "dtp-time-l", L.time);
  const time = make("input", "dtp-time-in");
  time.type = "text";
  time.inputMode = "numeric";
  time.autocomplete = "off";
  time.dir = "ltr";
  time.setAttribute("aria-label", L.time);
  time.setAttribute("aria-describedby", "dtp-time-hint");
  timeLabel.append(time);
  const hint = make("span", "dtp-time-hint", L.timeHint);
  hint.id = "dtp-time-hint";
  let tz = "";
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    tz = "";
  }
  timeRow.append(timeLabel, hint, make("span", "dtp-tz mono", tz));
  root.append(...(o.quickPicks === false ? [] : [quick]), head, grid, timeRow);

  const value = (): number | undefined =>
    timeOk
      ? new Date(
          day.getFullYear(),
          day.getMonth(),
          day.getDate(),
          Math.floor(minutes / 60),
          minutes % 60,
        ).getTime()
      : undefined;
  const changed = (): void => {
    const v = value();
    if (v !== undefined) o.onChange?.(v);
  };

  if (o.quickPicks !== false) {
    const q = quickPickTimes(now());
    for (const [label, at] of [
      [L.in30, q.in30],
      [L.in1h, q.in1h],
      [L.tomorrow, q.tomorrow],
      [L.monday, q.monday],
    ] as const) {
      const b = make("button", "dtp-qp", label);
      b.type = "button";
      b.addEventListener("click", () => {
        set(at);
        changed();
        o.onQuickPick?.(at);
      });
      quick.append(b);
    }
  }

  function drawGrid(focusDay = false): void {
    title.textContent = new Date(view.y, view.m, 1).toLocaleDateString(locale, {
      month: "long",
      year: "numeric",
    });
    grid.replaceChildren();
    const names = make("div", "dtp-row dtp-dow");
    names.setAttribute("role", "row");
    for (let i = 0; i < 7; i++) {
      const d = new Date(2024, 0, 7 + ((weekStart + i) % 7)); // 2024-01-07 is a Sunday
      const n = make("span", "dtp-dow-n", d.toLocaleDateString(locale, { weekday: "narrow" }));
      n.setAttribute("role", "columnheader");
      n.title = d.toLocaleDateString(locale, { weekday: "long" });
      names.append(n);
    }
    grid.append(names);
    const today = new Date(now());
    const days = monthGrid(view.y, view.m, weekStart);
    for (let w = 0; w < 6; w++) {
      const row = make("div", "dtp-row");
      row.setAttribute("role", "row");
      for (const d of days.slice(w * 7, w * 7 + 7)) {
        const b = make("button", "dtp-day", d.toLocaleDateString(locale, { day: "numeric" }));
        b.type = "button";
        b.setAttribute("role", "gridcell");
        b.dataset["date"] = d.toDateString();
        b.setAttribute("aria-label", d.toLocaleDateString(locale, { dateStyle: "full" }));
        const sel = sameDay(d, day);
        b.setAttribute("aria-selected", String(sel));
        b.tabIndex = sel ? 0 : -1;
        if (sel) b.classList.add("is-sel");
        if (sameDay(d, today)) b.classList.add("is-today");
        if (d.getMonth() !== view.m) b.classList.add("is-out");
        // Days before today cannot be picked.
        if (
          d.getTime() < new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
        ) {
          b.disabled = true;
        }
        b.addEventListener("click", () => pickDay(d, true));
        row.append(b);
      }
      grid.append(row);
    }
    if (focusDay) (grid.querySelector(".dtp-day.is-sel") as HTMLButtonElement | null)?.focus();
  }

  function pickDay(d: Date, focus: boolean): void {
    day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    view = { y: day.getFullYear(), m: day.getMonth() };
    drawGrid(focus);
    changed();
  }

  prev.addEventListener("click", () => {
    view = view.m === 0 ? { y: view.y - 1, m: 11 } : { y: view.y, m: view.m - 1 };
    drawGrid();
  });
  next.addEventListener("click", () => {
    view = view.m === 11 ? { y: view.y + 1, m: 0 } : { y: view.y, m: view.m + 1 };
    drawGrid();
  });

  grid.addEventListener("keydown", (e) => {
    const rtl = getComputedStyle(root).direction === "rtl";
    const moves: Record<string, number> = {
      ArrowLeft: rtl ? 1 : -1,
      ArrowRight: rtl ? -1 : 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    let target: Date | undefined;
    if (e.key in moves) target = new Date(day.getTime() + (moves[e.key] ?? 0) * DAY_MS);
    else if (e.key === "PageUp" || e.key === "PageDown") {
      target = new Date(
        day.getFullYear(),
        day.getMonth() + (e.key === "PageUp" ? -1 : 1),
        day.getDate(),
      );
    } else if (e.key === "Home" || e.key === "End") {
      const offset = (day.getDay() - weekStart + 7) % 7;
      target = new Date(day.getTime() + (e.key === "Home" ? -offset : 6 - offset) * DAY_MS);
    } else return;
    e.preventDefault();
    const today = new Date(now());
    if (
      target.getTime() < new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
    )
      return;
    pickDay(target, true);
  });

  const drawTime = (): void => {
    time.value = formatTime(minutes);
    time.removeAttribute("aria-invalid");
    timeOk = true;
  };
  time.addEventListener("input", () => {
    const m = parseTime(time.value);
    timeOk = m !== undefined;
    if (m !== undefined) {
      minutes = m;
      time.removeAttribute("aria-invalid");
      changed();
    } else time.setAttribute("aria-invalid", "true");
  });
  time.addEventListener("blur", () => {
    if (timeOk) drawTime();
  });
  time.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    minutes = stepTime(minutes, e.key === "ArrowUp" ? 1 : -1);
    drawTime();
    changed();
  });

  function set(ms: number): void {
    const d = new Date(ms);
    day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    minutes = d.getHours() * 60 + d.getMinutes();
    view = { y: day.getFullYear(), m: day.getMonth() };
    drawGrid();
    drawTime();
  }

  set(o.initial);
  return {
    el: root,
    value,
    set,
    focus: () => (grid.querySelector(".dtp-day.is-sel") as HTMLButtonElement | null)?.focus(),
  };
}
