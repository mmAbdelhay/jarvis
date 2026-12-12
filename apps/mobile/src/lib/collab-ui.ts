// Shared, renderer-free helpers for the phone's collab screens (People, Chat, Call, Inbox,
// Room): avatar initials and tint, short times. The desktop's renderer/collab-ui.ts is the
// counterpart; the phone keeps its own copy (it imports no desktop code).

import { type Language, t } from "./i18n";
import { sessionDateLabel } from "./session-date-groups";
import { theme } from "./theme";

export type Tint = { bg: string; fg: string };

/** A tint picked from the login alone, so a person keeps one colour everywhere. */
export function tintFor(login: string): Tint {
  let hash = 0;
  for (const ch of login.toLowerCase()) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  const tints = theme.avatarTints;
  return tints[hash % tints.length] ?? tints[0];
}

/** One capital letter: the display name's first, else the login's. */
export function initials(login: string, name?: string): string {
  const source = (name ?? "").trim() || login.replace(/^@/, "");
  const first = [...source][0] ?? "?";
  return first.toLocaleUpperCase();
}

export type TimeFormat = "auto" | "12h" | "24h";

let timeFormat: TimeFormat = "auto";

/** The chosen clock format for every chat time (Settings; "auto" follows the device). */
export function setTimeFormat(format: TimeFormat): void {
  if (format === timeFormat) return;
  timeFormat = format;
  for (const l of [...formatListeners]) l();
}

const formatListeners = new Set<() => void>();

/** Runs `fn` after the chosen format changes (mounted screens redraw their times). */
export function onTimeFormatChange(fn: () => void): () => void {
  formatListeners.add(fn);
  return () => formatListeners.delete(fn);
}

export function timeFormatSetting(): TimeFormat {
  return timeFormat;
}

/** The OS's own 12/24-hour switch (or the locale's), read from the platform. */
function readSystemUses12Hour(): boolean {
  // The OS's own 12/24-hour switch (iOS "24-Hour Time", Android "Use 24-hour format").
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getCalendars } = require("expo-localization") as {
      getCalendars(): { uses24hourClock?: boolean | null }[];
    };
    const uses24 = getCalendars()[0]?.uses24hourClock;
    if (typeof uses24 === "boolean") return !uses24;
  } catch {
    // Not available (tests, an older build): the locale decides.
  }
  try {
    const o = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions();
    if (o.hourCycle !== undefined) return o.hourCycle === "h11" || o.hourCycle === "h12";
    if (typeof o.hour12 === "boolean") return o.hour12;
  } catch {
    // No Intl: the 24-hour clock this app always had.
  }
  return false;
}

let systemClock12: boolean | undefined;

/** True when the device writes the time on a 12-hour clock. Read from the OS once and kept
 *  (every timestamp asks); `refreshSystemClock` re-reads it when the app comes back. */
export function systemUses12Hour(): boolean {
  systemClock12 ??= readSystemUses12Hour();
  return systemClock12;
}

/** Reads the OS clock setting again (it may have been flipped while the app was in the
 *  background). Mounted screens redraw their times when "Automatic" is chosen and it changed.
 *  `read` is a seam for tests. */
export function refreshSystemClock(read: () => boolean = readSystemUses12Hour): void {
  const next = read();
  if (next === systemClock12) return;
  const first = systemClock12 === undefined;
  systemClock12 = next;
  if (!first && timeFormat === "auto") for (const l of [...formatListeners]) l();
}

/** HH:MM (24-hour) or H:MM AM/PM (12-hour), Latin digits in both languages (as the desktop
 *  clock). `format` defaults to the setting; "auto" asks the device's locale. */
export function hhmm(at: number, format: TimeFormat = timeFormat): string {
  const d = new Date(at);
  const mm = String(d.getMinutes()).padStart(2, "0");
  const twelve = format === "12h" || (format === "auto" && systemUses12Hour());
  if (!twelve) return `${String(d.getHours()).padStart(2, "0")}:${mm}`;
  const h = d.getHours();
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? "AM" : "PM"}`;
}

/** A running timer, MM:SS (H:MM:SS past an hour). */
export function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mmss = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return h > 0 ? `${h}:${mmss}` : mmss;
}

/** "Today", "Yesterday", else "D/M/YYYY" (chat day separators). */
export function dayLabel(at: number, nowMs: number, language: Language): string {
  const label = sessionDateLabel(at, nowMs);
  if (label.kind === "today") return t(language, "collab.today");
  if (label.kind === "yesterday") return t(language, "collab.yesterday");
  const d = new Date(at);
  return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
}

/** "Today 18:40", "Yesterday 18:40", else "D/M/YYYY 18:40" (call history). */
export function dayTime(at: number, nowMs: number, language: Language): string {
  return `${dayLabel(at, nowMs, language)} ${hhmm(at)}`;
}

/**
 * A short, one-line "when" for a list row, as on the laptop: "Today 14:32", "Yesterday",
 * a weekday ("Thu") within the last week, else "23/11" (with the year when it is not this one).
 */
export function compactWhen(at: number, nowMs: number, language: Language): string {
  const label = sessionDateLabel(at, nowMs);
  if (label.kind === "today") return `${t(language, "collab.today")} ${hhmm(at)}`;
  if (label.kind === "yesterday") return t(language, "collab.yesterday");
  const d = new Date(at);
  const now = new Date(nowMs);
  const days = Math.floor(
    (now.setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000,
  );
  if (days > 1 && days < 7) {
    return d.toLocaleDateString(language === "ar" ? "ar" : "en-US", { weekday: "short" });
  }
  const dm = `${d.getDate()}/${d.getMonth() + 1}`;
  return d.getFullYear() === new Date(nowMs).getFullYear()
    ? dm
    : `${dm}/${String(d.getFullYear()).slice(-2)}`;
}

/** Presence for `login`, matched case-insensitively (GitHub logins are). */
export function isOnline(
  presence: Readonly<Record<string, "online" | "offline">>,
  login: string,
): boolean {
  const key = login.toLowerCase();
  for (const [k, v] of Object.entries(presence)) if (k.toLowerCase() === key) return v === "online";
  return false;
}

const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/**
 * The contact's GitHub photo, small, from GitHub's own avatar host — or undefined on the web
 * build (its CSP allows only same-origin images) or for anything that is not a GitHub login.
 */
export function avatarPhotoUrl(login: string, platform: string): string | undefined {
  if (platform === "web" || !LOGIN_RE.test(login)) return undefined;
  return `https://avatars.githubusercontent.com/${login}?s=96`;
}
