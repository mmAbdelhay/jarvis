// "Phones and tablets" → iPhone and iPad: what the Mac knows about Xcode, the Apple Account, the
// plugged-in device and the app it signed. Asked for by the Settings window only.

/** Apple's free permission. Paid accounts get longer; the real date is always read, never counted. */
export const APPLE_RENEW_DAYS = 3;

export type AppleTeam = { id: string; name: string; free: boolean };

export type ApplePlugged = {
  udid: string;
  name: string;
  model: string;
  kind: "iPad" | "iPhone";
  /** The person tapped Trust on the device. */
  trusted: boolean;
  developerMode: boolean;
  wired: boolean;
};

export type AppleProblem =
  | "account"
  | "terms"
  | "locked"
  | "gone"
  | "developer-mode"
  | "three-apps"
  | "app-ids"
  | "offline"
  | "no-app"
  | "failed";

export type AppleRun =
  | { udid: string; step: "app"; percent?: number }
  | { udid: string; step: "sign" | "copy" | "unlock" | "trust" | "done" }
  | {
      udid: string;
      step: "stopped";
      at: "app" | "sign" | "copy";
      why: AppleProblem;
      detail?: string;
    };

export type AppleDevice = {
  udid: string;
  name: string;
  model: string;
  version: string;
  /** When Apple's permission ends, in ms. */
  expires: number;
  here: boolean;
  /** Xcode is getting what Linux needs for its iOS version. */
  preparing?: boolean;
};

export type AppleView = {
  /** Only a Mac can sign. */
  mac: boolean;
  /** The Jarvis version that would be installed. */
  version: string;
  freeBytes: number;
  xcode: "missing" | "downloading" | "terms" | "ready";
  teams: AppleTeam[];
  plugged: ApplePlugged[];
  devices: AppleDevice[];
  autoRenew: boolean;
  run?: AppleRun;
};

/** What became of switching Linux on in the Jarvis open on an iPhone or iPad. `no-mac`: this
 *  computer cannot. `not-here`: the Mac does not reach the device. `closed`: Jarvis is not open there.
 *  `not-asked`: it is open and did not ask. `preparing`: Xcode is still getting what it needs for
 *  this iOS version, so ask again. */
export const APPLE_WAKES = [
  "on",
  "no-mac",
  "not-here",
  "closed",
  "not-asked",
  "preparing",
  "failed",
] as const;
export type AppleWake = (typeof APPLE_WAKES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
/** Whole days left, rounded up; 0 once it has ended. */
export const appleDaysLeft = (expires: number, now: number): number =>
  Math.max(0, Math.ceil((expires - now) / DAY_MS));
