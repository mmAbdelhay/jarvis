// Shared collab UI primitives (design/collab/Components.dc.html): avatar, presence dot,
// count badge, bidi isolation and "seen" times. Initials on a tint only; the CSP blocks
// remote images, so there is never an <img>.
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { formatAgo } from "./format.js";
import { type StatusDisplay, statusDot } from "./status-ui.js";

export type Presence = "online" | "offline" | "connecting";
export type AvatarSize = "sm" | "md" | "lg";

const TINTS = 3;

/** Which of the three board tints a login gets; stable, case-insensitive. */
export function tintFor(login: string): number {
  let h = 0;
  for (const ch of login.toLowerCase()) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return h % TINTS;
}

/** First letter of the display name, else of the login, uppercased. */
export function initialsOf(login: string, name?: string): string {
  const source = (name?.trim() || login.replace(/^@/, "")).trim();
  const first = [...source][0] ?? "?";
  return first.toUpperCase();
}

const PRESENCE_LABEL: Record<Presence, (l: "ar" | "en") => string> = {
  online: MESSAGES.presenceOnline,
  offline: MESSAGES.presenceOffline,
  connecting: MESSAGES.presenceConnecting,
};

/** The coloured dot; its state is always spelled out in a label too. */
export function presenceDot(state: Presence): HTMLElement {
  const dot = document.createElement("span");
  dot.className = `collab-dot collab-dot--${state}`;
  const label = PRESENCE_LABEL[state](PRIMARY_LANGUAGE);
  dot.setAttribute("aria-label", label);
  dot.setAttribute("title", label);
  return dot;
}

export function avatar(
  login: string,
  opts: { name?: string; size?: AvatarSize; presence?: Presence; status?: StatusDisplay } = {},
): HTMLElement {
  const el = document.createElement("span");
  el.className = `collab-av collab-av--${opts.size ?? "md"} collab-av--t${tintFor(login)}`;
  el.textContent = initialsOf(login, opts.name);
  // A presence status (status-ui.ts) replaces the plain online/offline dot.
  if (opts.status !== undefined) el.append(statusDot(opts.status));
  else if (opts.presence !== undefined) el.append(presenceDot(opts.presence));
  return el;
}

/** A count pill; hidden at 0, "99+" past 99. */
export function badge(n: number): HTMLElement {
  const el = document.createElement("span");
  el.className = "collab-badge";
  setBadge(el, n);
  return el;
}

export function setBadge(el: HTMLElement, n: number): void {
  el.textContent = n > 99 ? "99+" : String(n);
  el.hidden = n <= 0;
}

/** Text isolated for bidi: a mixed-direction @name or path cannot reorder its neighbours. */
export function bdi(text: string): HTMLElement {
  const el = document.createElement("bdi");
  el.textContent = text;
  return el;
}

export function relativeSeen(ts: number, now: number = Date.now()): string {
  return formatAgo(ts, now, PRIMARY_LANGUAGE);
}
