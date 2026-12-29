// What laptop and phone say to each other over the USB cable, before the phone is paired. It uses
// Android's accessory mode: the laptop names itself, Android asks the person once whether Jarvis may
// answer, and no developer setting is involved.
//
// A frame is one byte of type, four of length (big endian), then the payload: JSON, or the next
// bytes of the file asked for last.
import { APPLE_WAKES, type AppleWake } from "./apple-device.js";
import { PHONE_PACKS, type PhonePack } from "./phone-parts.js";

/** Android matches the first two with the app's accessory_filter.xml, letter for letter. */
export const CABLE_IDENTITY = {
  manufacturer: "Jarvis",
  model: "Jarvis Phone Setup",
  description: "Sets up Jarvis on this phone",
  version: "1",
  uri: "https://github.com/mmAbdelhay/jarvis",
} as const;

export const CABLE_PROTOCOL = 1;
export const CABLE_MAX_JSON = 65_536;
export const CABLE_MAX_DATA = 262_144;
export const CABLE_FRAME_HEADER = 5;

export type CablePart = {
  name: "base" | PhonePack;
  version: string;
  sha256: string;
  bytes: number;
  unpackedBytes: number;
};

export type CableInstallPhase = "copy" | "verify" | "unpack" | "finish" | "start";

export type LaptopSays =
  /** `id` comes back in the answer: what an earlier, cut-off run left in the cable is not one. */
  | { t: "hello"; protocol: number; id: string; laptop: string }
  | { t: "offer"; parts: CablePart[] }
  /** The bytes that follow are this part's, from `at` on. */
  | { t: "file"; sha256: string; at: number }
  /** To an iPhone or iPad's "wake". */
  | { t: "woke"; answer: AppleWake }
  | { t: "cancel" };

export type PhoneSays =
  | {
      t: "hello";
      protocol: number;
      id: string;
      model: string;
      android: string;
      app: string;
      freeBytes: number;
      /** Null: this phone or build cannot run Linux. */
      linux: { version: string | null; packs: PhonePack[] } | null;
    }
  | { t: "accepted" }
  | { t: "refused" }
  /** The phone asks for each part, from where its own copy stops. */
  | { t: "want"; sha256: string; at: number }
  | {
      t: "progress";
      part: CablePart["name"];
      phase: CableInstallPhase;
      done: number;
      total: number;
    }
  | { t: "installed"; part: CablePart["name"] }
  /** An iPhone or iPad asks its Mac to allow Linux (`apple:wake`), as it cannot go on without. */
  | { t: "wake" }
  | { t: "ready" }
  | { t: "failed"; reason: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
/** One line that is shown on the other screen. */
const line = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
const isSha = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const isPack = (value: unknown): value is PhonePack => PHONE_PACKS.includes(value as PhonePack);
const isPartName = (value: unknown): value is CablePart["name"] =>
  value === "base" || isPack(value);
const PHASES: readonly unknown[] = ["copy", "verify", "unpack", "finish", "start"];

function asPart(value: unknown): CablePart | undefined {
  if (!isObject(value)) return undefined;
  const { name, version, sha256, bytes, unpackedBytes } = value;
  if (!isPartName(name) || !isSha(sha256) || !count(bytes) || !count(unpackedBytes)) return;
  if (typeof version !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(version)) return;
  return bytes === 0 ? undefined : { name, version, sha256, bytes, unpackedBytes };
}

/** undefined for anything that is not exactly one of the messages. */
export function parseLaptopSays(value: unknown): LaptopSays | undefined {
  if (!isObject(value)) return undefined;
  switch (value["t"]) {
    case "hello": {
      const { protocol, id, laptop } = value;
      return count(protocol) && line(id, 64) && line(laptop, 100)
        ? { t: "hello", protocol, id, laptop }
        : undefined;
    }
    case "offer": {
      const raw = value["parts"];
      if (!Array.isArray(raw) || raw.length === 0 || raw.length > PHONE_PACKS.length + 1) return;
      const parts = raw.map(asPart).filter((part) => part !== undefined);
      const names = new Set(parts.map((part) => part.name));
      return parts.length === raw.length && names.size === raw.length
        ? { t: "offer", parts }
        : undefined;
    }
    case "file": {
      const { sha256, at } = value;
      return isSha(sha256) && count(at) ? { t: "file", sha256, at } : undefined;
    }
    case "woke": {
      const answer = APPLE_WAKES.find((one) => one === value["answer"]);
      return answer === undefined ? undefined : { t: "woke", answer };
    }
    case "cancel":
      return { t: "cancel" };
    default:
      return undefined;
  }
}

export function parsePhoneSays(value: unknown): PhoneSays | undefined {
  if (!isObject(value)) return undefined;
  switch (value["t"]) {
    case "hello": {
      const { protocol, id, model, android, app, freeBytes, linux } = value;
      if (!count(protocol) || !count(freeBytes)) return undefined;
      if (!line(id, 64) || !line(model, 100) || !line(android, 20) || !line(app, 40)) return;
      const head = { t: "hello" as const, protocol, id, model, android, app, freeBytes };
      if (linux === null) return { ...head, linux };
      if (!isObject(linux) || !Array.isArray(linux["packs"])) return undefined;
      const version = linux["version"];
      if (version !== null && !line(version, 64)) return undefined;
      return { ...head, linux: { version, packs: linux["packs"].filter(isPack) } };
    }
    case "accepted":
    case "refused":
    case "wake":
    case "ready":
      return { t: value["t"] };
    case "want": {
      const { sha256, at } = value;
      return isSha(sha256) && count(at) ? { t: "want", sha256, at } : undefined;
    }
    case "progress": {
      const { part, phase, done, total } = value;
      return isPartName(part) && PHASES.includes(phase) && count(done) && count(total)
        ? { t: "progress", part, phase: phase as CableInstallPhase, done, total }
        : undefined;
    }
    case "installed":
      return isPartName(value["part"]) ? { t: "installed", part: value["part"] } : undefined;
    case "failed":
      return line(value["reason"], 300) ? { t: "failed", reason: value["reason"] } : undefined;
    default:
      return undefined;
  }
}

export function cableFrame(type: "J" | "D", length: number): Uint8Array {
  const header = new Uint8Array(CABLE_FRAME_HEADER);
  header[0] = type.charCodeAt(0);
  new DataView(header.buffer).setUint32(1, length);
  return header;
}
