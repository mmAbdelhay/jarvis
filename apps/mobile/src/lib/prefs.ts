import { type Language, languageFromLocale } from "./i18n";
import { MACHINE_ID_PATTERN, type MachineId } from "./machine-index";
import { SIDECAR_ZOOM_MAX, SIDECAR_ZOOM_MIN } from "./sidecar-webview-config";
import { type MachineLink, parseMachineLinks } from "./web-machines";

// The three sidecar kinds the "Editor"/"Database"/"Cluster" rows on
// sidecars/[project].tsx open — the same set `resolveTitle` in
// app/sidecar-view.tsx already switches on by its `kind` route param.
export type SidecarKind = "editor" | "database" | "cluster";

// Per-kind zoom level (a percentage in sidecar-webview-config.ts's [60,
// 220] range), keyed by `SidecarKind`. Every key is optional: an absent
// kind means "never zoomed on this screen yet", which the header treats
// as the 100% default (SIDECAR_ZOOM_DEFAULT) rather than storing 100
// explicitly for every kind up front.
export type SidecarZoomPrefs = Partial<Record<SidecarKind, number>>;

export type Prefs = {
  language: Language;
  speakReplies: boolean;
  // M10 Task 5: both default false, independently of every other field
  // (rule 16 of M8, extended by rule 1 of task-5-brief.md) — a missing or
  // invalid stored value must never turn notifications on, and must never
  // report a registration that isn't real.
  notifications: boolean;
  pushRegistered: boolean;
  // Sidecar UA fix: defaults true, independently of every other field —
  // a missing or invalid stored value must still show DbGate/code-server
  // their real desktop UI rather than the "not supported on mobile"
  // notice or the cramped phone layout.
  sidecarDesktopSite: boolean;
  // Sidecar zoom fix: defaults to `{}` (every kind absent -> 100%),
  // independently of every other field. Corrupt or out-of-range entries
  // are dropped per-kind rather than resetting the whole object, so one
  // bad value can't wipe every sidecar's remembered zoom.
  sidecarZoom: SidecarZoomPrefs;
  // Phase 0 owner login: minutes of no touch before the app locks itself
  // (Settings offers IDLE_LOCK_MINUTES). Anything else falls back to 15.
  idleLockMinutes: IdleLockMinutes;
  // Phase 0 owner login: whether a refresh token sits in the keychain, so
  // the unlock screen never raises the device-owner prompt over nothing.
  // Not a secret (the token itself is only in refresh-store.ts). Defaults
  // false: a missing value costs one password entry, never a prompt.
  refreshTokenStored: boolean;
  // Task 13, the browser build only: "Keep me signed in on this browser".
  // Off (the default, and for any value but a stored `true`) means no
  // refresh token is ever written to this browser's storage, so every
  // page load needs a passkey or the password (web-device-auth.ts).
  // The native app ignores it.
  keepSignedIn: boolean;
  // Connected mode: keep the bridge alive in the background with a quiet "Jarvis is connected"
  // notification (Android foreground service). An explicit true/false is stored; absent means
  // never chosen, which reads as on without phone push and off with it (connected-prefs.ts).
  keepConnected?: boolean;
  // "Show message previews in notifications": off shows "@login sent you a message". Same
  // storage rule: only `false` is stored.
  notificationPreviews?: false;
  // First-run welcome: set once the person has been through (or past) the Pair step. Only
  // `true` is stored; absent reads as "not seen yet".
  welcomeSeen?: true;
  // Wide Changes: the diff's layout. Absent until the viewer picks one
  // (read as "unified"); anything but a known value is dropped.
  changesDiffMode?: DiffMode;
  // The same two flags as `refreshTokenStored` and `pushRegistered`, for each
  // machine held beside the legacy slot (machine-store.ts). The legacy
  // machine keeps using the top-level pair. Defaults to `{}`; a bad entry is
  // dropped alone, and a lost one costs one password entry, never a prompt.
  machineFlags: Record<MachineId, MachineFlags>;
  // The browser's other machines, as links (web-machines.ts). At most 16, and a
  // bad entry is dropped alone. The native app ignores it.
  machineLinks: MachineLink[];
  // Reviews: the tab, search text and repo filter the list was left on. Absent until set;
  // a stored object with an unknown tab is dropped whole.
  reviews?: ReviewsPrefs;
};

export type ReviewsPrefs = {
  tab: "mine" | "review-requested" | "reviewed";
  query: string;
  repo: string;
};

const REVIEWS_PREF_MAX = 200;

function parseReviewsPrefs(value: unknown): ReviewsPrefs | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.tab !== "mine" && raw.tab !== "review-requested" && raw.tab !== "reviewed") {
    return undefined;
  }
  const text = (v: unknown): string => (typeof v === "string" ? v.slice(0, REVIEWS_PREF_MAX) : "");
  return { tab: raw.tab, query: text(raw.query), repo: text(raw.repo) };
}

export type MachineFlags = { refreshTokenStored: boolean; pushRegistered: boolean };

export type DiffMode = "unified" | "split";
export function isDiffMode(value: unknown): value is DiffMode {
  return value === "unified" || value === "split";
}

export const IDLE_LOCK_MINUTES = [5, 15, 30, 60] as const;
export type IdleLockMinutes = (typeof IDLE_LOCK_MINUTES)[number];
export const DEFAULT_IDLE_LOCK_MINUTES: IdleLockMinutes = 15;

function isIdleLockMinutes(value: unknown): value is IdleLockMinutes {
  return (IDLE_LOCK_MINUTES as readonly unknown[]).includes(value);
}

// Injected so the app's real `expo-file-system` implementation (prefs-file.ts)
// and this module's tests never touch the filesystem directly.
export type PrefsStore = {
  read(): Promise<string | undefined>;
  write(text: string): Promise<void>;
};

// M8 Task 7, rule 16: "Speak replies" defaults on — a missing or invalid
// stored value must not silently mute the phone.
const DEFAULT_SPEAK_REPLIES = true;
const DEFAULT_NOTIFICATIONS = false;
const DEFAULT_PUSH_REGISTERED = false;
const DEFAULT_SIDECAR_DESKTOP_SITE = true;
const DEFAULT_SIDECAR_ZOOM: SidecarZoomPrefs = {};
const SIDECAR_KINDS: SidecarKind[] = ["editor", "database", "cluster"];

function isLanguage(value: unknown): value is Language {
  return value === "ar" || value === "en";
}

function isValidZoomValue(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= SIDECAR_ZOOM_MIN &&
    value <= SIDECAR_ZOOM_MAX
  );
}

// Drops each kind independently rather than rejecting the whole object on
// one bad entry — a corrupt `database` value must not also wipe a
// perfectly valid `editor` one.
function parseSidecarZoom(value: unknown): SidecarZoomPrefs {
  if (typeof value !== "object" || value === null) return { ...DEFAULT_SIDECAR_ZOOM };
  const raw = value as Record<string, unknown>;
  const result: SidecarZoomPrefs = {};
  for (const kind of SIDECAR_KINDS) {
    if (isValidZoomValue(raw[kind])) {
      result[kind] = raw[kind] as number;
    }
  }
  return result;
}

const MAX_MACHINE_FLAGS = 32;

function parseMachineFlags(value: unknown): Record<MachineId, MachineFlags> {
  if (typeof value !== "object" || value === null) return {};
  const kept: [MachineId, MachineFlags][] = [];
  for (const [id, flags] of Object.entries(value)) {
    if (kept.length === MAX_MACHINE_FLAGS) break;
    if (!MACHINE_ID_PATTERN.test(id) || typeof flags !== "object" || flags === null) continue;
    const { refreshTokenStored, pushRegistered } = flags as Record<string, unknown>;
    if (typeof refreshTokenStored !== "boolean" || typeof pushRegistered !== "boolean") continue;
    kept.push([id, { refreshTokenStored, pushRegistered }]);
  }
  // `fromEntries`, never assignment: `__proto__` passes the id pattern.
  return Object.fromEntries(kept);
}

export async function loadPrefs(store: PrefsStore, localeTag: string): Promise<Prefs> {
  // Rule 16: an invalid/missing `language` still falls back to the locale
  // default independently of `speakReplies` — the two fields never affect
  // each other's fallback.
  const fallback: Prefs = {
    language: languageFromLocale(localeTag),
    speakReplies: DEFAULT_SPEAK_REPLIES,
    notifications: DEFAULT_NOTIFICATIONS,
    pushRegistered: DEFAULT_PUSH_REGISTERED,
    sidecarDesktopSite: DEFAULT_SIDECAR_DESKTOP_SITE,
    sidecarZoom: { ...DEFAULT_SIDECAR_ZOOM },
    idleLockMinutes: DEFAULT_IDLE_LOCK_MINUTES,
    refreshTokenStored: false,
    keepSignedIn: false,
    machineFlags: {},
    machineLinks: [],
  };

  let text: string | undefined;
  try {
    text = await store.read();
  } catch {
    return fallback;
  }
  if (text === undefined) {
    return fallback;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fallback;
  }

  if (typeof parsed !== "object" || parsed === null) {
    return fallback;
  }
  const raw = parsed as Record<string, unknown>;

  const language = isLanguage(raw.language) ? raw.language : fallback.language;
  const speakReplies =
    typeof raw.speakReplies === "boolean" ? raw.speakReplies : DEFAULT_SPEAK_REPLIES;
  const notifications =
    typeof raw.notifications === "boolean" ? raw.notifications : DEFAULT_NOTIFICATIONS;
  const pushRegistered =
    typeof raw.pushRegistered === "boolean" ? raw.pushRegistered : DEFAULT_PUSH_REGISTERED;
  const sidecarDesktopSite =
    typeof raw.sidecarDesktopSite === "boolean"
      ? raw.sidecarDesktopSite
      : DEFAULT_SIDECAR_DESKTOP_SITE;
  const sidecarZoom = parseSidecarZoom(raw.sidecarZoom);
  const idleLockMinutes = isIdleLockMinutes(raw.idleLockMinutes)
    ? raw.idleLockMinutes
    : DEFAULT_IDLE_LOCK_MINUTES;
  const refreshTokenStored = raw.refreshTokenStored === true;
  const keepSignedIn = raw.keepSignedIn === true;
  const keepConnected =
    typeof raw.keepConnected === "boolean" ? { keepConnected: raw.keepConnected } : {};
  const notificationPreviews =
    raw.notificationPreviews === false ? { notificationPreviews: false as const } : {};
  const welcomeSeen = raw.welcomeSeen === true ? { welcomeSeen: true as const } : {};
  const changesDiffMode = isDiffMode(raw.changesDiffMode)
    ? { changesDiffMode: raw.changesDiffMode }
    : {};

  const reviews = parseReviewsPrefs(raw.reviews);

  return {
    ...(reviews === undefined ? {} : { reviews }),
    ...changesDiffMode,
    ...welcomeSeen,
    ...keepConnected,
    ...notificationPreviews,
    language,
    speakReplies,
    notifications,
    pushRegistered,
    sidecarDesktopSite,
    sidecarZoom,
    idleLockMinutes,
    refreshTokenStored,
    keepSignedIn,
    machineFlags: parseMachineFlags(raw.machineFlags),
    machineLinks: parseMachineLinks(raw.machineLinks),
  };
}

export async function savePrefs(store: PrefsStore, prefs: Prefs): Promise<void> {
  await store.write(JSON.stringify(prefs));
}

/** Saves the browser's "Keep me signed in" choice (load, change one key,
 *  save). The caller then tells the auth session (`storagePolicyChanged`). */
export async function setKeepSignedIn(
  store: PrefsStore,
  localeTag: string,
  keepSignedIn: boolean,
): Promise<void> {
  const current = await loadPrefs(store, localeTag);
  await savePrefs(store, { ...current, keepSignedIn });
}

/** Saves the browser's links to other machines (load, change one key, save). */
export async function setMachineLinks(
  store: PrefsStore,
  localeTag: string,
  machineLinks: MachineLink[],
): Promise<void> {
  const current = await loadPrefs(store, localeTag);
  await savePrefs(store, { ...current, machineLinks });
}

/** Whether the first-run welcome has been seen (false when nothing is saved). */
export async function loadWelcomeSeen(store: PrefsStore, localeTag: string): Promise<boolean> {
  return (await loadPrefs(store, localeTag)).welcomeSeen === true;
}

/** Marks the first-run welcome as seen (load, change one key, save). */
export async function setWelcomeSeen(store: PrefsStore, localeTag: string): Promise<void> {
  const current = await loadPrefs(store, localeTag);
  await savePrefs(store, { ...current, welcomeSeen: true });
}

/** The saved diff layout for wide Changes ("unified" when none is saved). */
export async function loadDiffMode(store: PrefsStore, localeTag: string): Promise<DiffMode> {
  return (await loadPrefs(store, localeTag)).changesDiffMode ?? "unified";
}

/** Saves the diff layout (load, change one key, save). */
export async function setDiffMode(
  store: PrefsStore,
  localeTag: string,
  changesDiffMode: DiffMode,
): Promise<void> {
  const current = await loadPrefs(store, localeTag);
  await savePrefs(store, { ...current, changesDiffMode });
}

/** The Reviews list's saved tab, search and repo (undefined when none is saved). */
export async function loadReviewsPrefs(
  store: PrefsStore,
  localeTag: string,
): Promise<ReviewsPrefs | undefined> {
  return (await loadPrefs(store, localeTag)).reviews;
}

/** Saves the Reviews list's tab, search and repo (load, change one key, save). */
export async function setReviewsPrefs(
  store: PrefsStore,
  localeTag: string,
  reviews: ReviewsPrefs,
): Promise<void> {
  const current = await loadPrefs(store, localeTag);
  await savePrefs(store, { ...current, reviews });
}
