// Chat preferences the whole window reads: the message sound's volume and the clock's format
// (Settings → Collaboration → Chat). The source of truth is main's config (`chat:prefs`); this
// holds the last value seen so synchronous code (clock(), the sound) never waits for IPC.
import type { ChatPrefs } from "../src/ipc.js";

export type TimeFormat = ChatPrefs["timeFormat"];
export const DEFAULT_VOLUME = 80;

let volume = DEFAULT_VOLUME;
let timeFormat: TimeFormat = "auto";
/** The OS clock's 12-hour switch where main can read it (macOS); undefined: ask the locale. */
let systemHour12: boolean | undefined;
const listeners = new Set<() => void>();

export const soundVolume = (): number => volume;
export const timeFormatPref = (): TimeFormat => timeFormat;

/** Records what main reports or the user just chose; listeners run only on a real change. */
export function noteChatPrefs(next: { volume?: number; timeFormat?: TimeFormat }): void {
  let changed = false;
  if (typeof next.volume === "number" && next.volume !== volume) {
    volume = Math.max(0, Math.min(100, Math.round(next.volume)));
    changed = true;
  }
  if (next.timeFormat !== undefined && next.timeFormat !== timeFormat) {
    timeFormat = next.timeFormat;
    changed = true;
  }
  if (changed) for (const l of [...listeners]) l();
}

/** Records the OS clock main reported (at startup and on focus). */
export function noteSystemClock(next: { hour12?: boolean }): void {
  if (next.hour12 === systemHour12) return;
  systemHour12 = next.hour12;
  if (timeFormat === "auto") for (const l of [...listeners]) l();
}

/** Runs `fn` after the volume or time format changes. Returns its removal. */
export function onChatPrefsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Reads the stored preferences once (startup). A missing or failing API keeps the defaults. */
export function loadChatPrefs(api: { chatPrefs?: () => Promise<ChatPrefs> }): void {
  api.chatPrefs?.().then(noteChatPrefs, () => undefined);
}

/** `ms` as a clock time in the chosen format; automatic follows the system's locale. */
export function formatClock(ms: number, format: TimeFormat = timeFormat): string {
  const text = new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    ...(format === "auto"
      ? systemHour12 === undefined
        ? {}
        : { hour12: systemHour12 }
      : { hour12: format === "12h" }),
  });
  // "09:05 PM" reads as "9:05 PM" (as on the phone); a 24-hour time keeps its zero.
  return text.replace(/^0(\d:\d\d\s?(?:AM|PM)\b)/i, "$1");
}
