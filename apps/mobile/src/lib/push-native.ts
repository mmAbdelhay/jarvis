// The phone-push native half (modules/jarvis-connected on Android): runtime Firebase init, the
// FCM token, the per-phone push key, and the tap that opened the app from a push. A thin typed
// facade so the rest of the app and the tests never touch the native module directly. A build
// without the module (iOS, the browser, an older APK) is "unavailable": every call is a no-op.
import type { FirebaseClientOptions } from "@jarvis/wire";
declare function require(id: string): unknown;

/** The native module's push surface (the repo pattern: see ConnectedNative). */
export type PushNativeModule = {
  pushInit(
    apiKey: string,
    appId: string,
    projectId: string,
    senderId: string,
    owner: string,
  ): boolean;
  pushToken(): Promise<string>;
  pushDeleteToken(): Promise<void>;
  pushKey(): string;
  pushOwner(): string | null;
  pushProject(): string | null;
  setAppState(live: boolean, openConv: string | null): void;
  setPushFallback(title: string, body: string): void;
  takePendingTap(): Record<string, string> | null;
  addListener(event: "onPushToken", listener: () => void): { remove(): void };
};

export type PushNative = {
  /** False on iOS, the browser, and a build without the native module. */
  available(): boolean;
  /** Stores the options and initialises Firebase; false when unavailable or refused. */
  init(o: FirebaseClientOptions, owner: string): boolean;
  /** The FCM token; rejects "unavailable" without the module. */
  token(): Promise<string>;
  /** Deletes the FCM token, stored options, owner and key. */
  deleteToken(): Promise<void>;
  /** The base64 32-byte push key (generated once, Keystore-wrapped at rest); "" when unavailable. */
  key(): string;
  /** The MachineId that configured Firebase on this phone. */
  owner(): string | null;
  project(): string | null;
  /** `fg`: the owner laptop's feed is on screen. Process memory only. */
  setAppState(fg: boolean, conv: string | null): void;
  /** The localized generic note posted when a push cannot be opened. */
  setFallback(title: string, body: string): void;
  /** The data of a notification tap that launched or resumed the app, once. */
  takePendingTap(): Record<string, string> | null;
  /** FCM issued a new token; the callback re-registers. */
  onToken(cb: () => void): () => void;
};

const isTap = (v: unknown): v is Record<string, string> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  Object.values(v).every((x) => typeof x === "string");

export function buildPushNative(get: () => PushNativeModule | null): PushNative {
  const safe = <T>(fn: (n: PushNativeModule) => T, fallback: T): T => {
    try {
      const n = get();
      return n === null ? fallback : fn(n);
    } catch {
      return fallback;
    }
  };
  const need = (): PushNativeModule => {
    const n = get();
    if (n === null) throw new Error("unavailable");
    return n;
  };
  return {
    available: () => safe((n) => typeof n.pushInit === "function", false),
    init: (o, owner) =>
      safe((n) => n.pushInit(o.apiKey, o.appId, o.projectId, o.senderId, owner) === true, false),
    token: async () => need().pushToken(),
    deleteToken: async () => need().pushDeleteToken(),
    key: () => safe((n) => n.pushKey(), ""),
    owner: () => safe((n) => n.pushOwner() ?? null, null),
    project: () => safe((n) => n.pushProject() ?? null, null),
    setAppState: (fg, conv) => safe((n) => n.setAppState(fg, conv), undefined),
    setFallback: (title, body) => safe((n) => n.setPushFallback(title, body), undefined),
    takePendingTap() {
      const tap = safe((n) => n.takePendingTap(), null);
      return isTap(tap) ? tap : null;
    },
    onToken(cb) {
      const sub = safe((n) => n.addListener("onPushToken", () => cb()), undefined);
      return () => sub?.remove();
    },
  };
}

function loadNative(): PushNativeModule | null {
  const mod = require("../../modules/jarvis-connected") as { default: PushNativeModule | null };
  return mod.default;
}

/** The real bridge (Android with the module built in); everything is a no-op elsewhere. */
export const pushNative: PushNative = buildPushNative(loadNative);
