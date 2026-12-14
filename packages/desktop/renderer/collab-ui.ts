// Shared collab UI primitives (design/collab/Components.dc.html): avatar, presence dot,
// count badge, bidi isolation and "seen" times. An avatar is initials on a tint, with the
// person's GitHub photo laid over it once main has fetched it (collab:avatarFor). The CSP
// stays `img-src 'self' data:`: the photo only ever arrives as a data: URL.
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

/** Asks main for a login's photo (window.jarvis.collabAvatarFor); set once by the app. */
export type PhotoLoader = (login: string, force?: boolean) => Promise<string | undefined>;

let photoLoader: PhotoLoader | undefined;
/** Per login (lowercased, no "@"): the photo, or null while asked or missing. A miss is
 *  remembered for PHOTO_RETRY_MS only (never for good: a proxy block page or a startup race must
 *  not hide a photo for the life of the window), and forgotten on focus and when back online. */
const photos = new Map<string, string | null>();
/** When each login's last ask came back empty. */
const missedAt = new Map<string, number>();
const inFlight = new Set<string>();
export const PHOTO_RETRY_MS = 10 * 60_000;
/** Focus events come in bursts; a miss younger than this is not asked again for one. */
const PHOTO_FOCUS_GAP_MS = 60_000;

/** Only a data: image is ever put in an <img> (the CSP allows nothing else anyway). */
function isPhoto(url: unknown): url is string {
  return typeof url === "string" && /^data:image\/(?:png|jpeg|webp);base64,/.test(url);
}

const photoKey = (login: string): string => login.replace(/^@/, "").toLowerCase();

/** Wires avatars to main's photo fetch; without it (tests, a minimal harness) only initials. */
export function setAvatarPhotoLoader(loader: PhotoLoader | undefined): void {
  photoLoader = loader;
  photos.clear();
  missedAt.clear();
  inFlight.clear();
}

/** Forgets misses (older than `minAge`) and asks again for every initials-only avatar on screen. */
export function retryMissingPhotos(minAge = 0): void {
  const now = Date.now();
  for (const [key, at] of missedAt) {
    if (now - at >= minAge) {
      missedAt.delete(key);
      if (photos.get(key) === null) photos.delete(key);
    }
  }
  for (const art of document.querySelectorAll<HTMLElement>(".collab-av[data-login]")) {
    const key = art.dataset["login"];
    if (key !== undefined && art.querySelector("img.collab-av-img") === null) askPhoto(key, true);
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("focus", () => retryMissingPhotos(PHOTO_FOCUS_GAP_MS));
  window.addEventListener("online", () => retryMissingPhotos());
}

/** Lays `photo` over an avatar's initials (which stay underneath as the fallback). */
export function putPhoto(art: HTMLElement, photo: string): void {
  if (!isPhoto(photo)) return;
  let img = art.querySelector<HTMLImageElement>("img.collab-av-img");
  if (img === null) {
    img = document.createElement("img");
    img.className = "collab-av-img";
    img.alt = "";
    img.decoding = "async";
    const own = img;
    img.addEventListener("error", () => {
      // A photo that will not draw is a miss like any other: it expires and is asked for again.
      own.remove();
      const key = art.dataset["login"];
      if (key !== undefined) {
        photos.set(key, null);
        missedAt.set(key, Date.now());
      }
    });
    art.insertBefore(img, art.querySelector(":scope > .collab-dot"));
  }
  if (img.src !== photo) img.src = photo;
}

function askPhoto(key: string, force = false): void {
  if (photoLoader === undefined || inFlight.has(key)) return;
  if (photos.has(key)) {
    const at = missedAt.get(key);
    // A photo is kept; a miss only until it is old enough to try again.
    if (photos.get(key) !== null || at === undefined || Date.now() - at < PHOTO_RETRY_MS) return;
  }
  photos.set(key, null);
  inFlight.add(key);
  const miss = (): void => {
    inFlight.delete(key);
    missedAt.set(key, Date.now());
  };
  (force ? photoLoader(key, true) : photoLoader(key))
    .then((url) => {
      inFlight.delete(key);
      if (!isPhoto(url)) return miss();
      missedAt.delete(key);
      photos.set(key, url);
      for (const art of document.querySelectorAll<HTMLElement>(".collab-av[data-login]")) {
        if (art.dataset["login"] === key) putPhoto(art, url);
      }
    })
    .catch(miss);
}

export function avatar(
  login: string,
  opts: { name?: string; size?: AvatarSize; presence?: Presence; status?: StatusDisplay } = {},
): HTMLElement {
  const el = document.createElement("span");
  el.className = `collab-av collab-av--${opts.size ?? "md"} collab-av--t${tintFor(login)}`;
  el.textContent = initialsOf(login, opts.name);
  const key = photoKey(login);
  el.dataset["login"] = key;
  const known = photos.get(key);
  if (typeof known === "string") putPhoto(el, known);
  else askPhoto(key);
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
