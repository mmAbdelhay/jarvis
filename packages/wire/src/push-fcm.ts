// FCM push shapes (phone-push): the capability channels both sides use to
// negotiate Firebase push, the token/key/option patterns they validate, and
// the registration a phone sends. Pure, like every other file in this
// package — no node:*, no other workspace package (no-node-imports.test.ts).
//
// Same discipline as push.ts: every parser rebuilds its result field by
// field from a validated `unknown`, drops extra keys, and answers
// `undefined` for the whole value on any bad field.
import type { PushLanguage } from "./push.js";

/** phone → laptop, args []; calling it is the phone's announce. */
export const PUSH_FIREBASE_CHANNEL = "remote:pushFirebase";
/** args [FcmRegistration] → PushRegisterResult. */
export const PUSH_REGISTER_FCM_CHANNEL = "remote:registerFcm";
/** Laptop push, payload null; its presence in welcome.capabilities is the laptop's advert. */
export const PUSH_FIREBASE_CHANGED = "remote:pushFirebaseChanged";

export const FCM_KINDS = [
  "message",
  "call",
  "call-end",
  "request",
  "missed",
  "quiet",
  "other",
  "test",
  "unregister",
] as const;
export type FcmKind = (typeof FCM_KINDS)[number];

export const FCM_TOKEN_PATTERN = /^[A-Za-z0-9_:-]{64,4096}$/;
/** base64 of 32 bytes. */
export const PUSH_KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/;
export const FIREBASE_PROJECT_ID_PATTERN = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
export const FIREBASE_SENDER_ID_PATTERN = /^\d{6,20}$/;
export const FIREBASE_APP_ID_PATTERN = /^1:\d{6,20}:android:[0-9a-f]{6,40}$/;
export const FIREBASE_API_KEY_PATTERN = /^AIza[0-9A-Za-z_-]{35}$/;

export type FirebaseClientOptions = {
  projectId: string;
  senderId: string;
  appId: string;
  apiKey: string;
};
export type PushFirebaseOffer =
  | { kind: "firebase"; options: FirebaseClientOptions }
  | { kind: "none" };
export type FcmRegistration = {
  token: string;
  pushKey: string;
  projectId: string;
  language: PushLanguage;
};

function matches(pattern: RegExp, v: unknown): v is string {
  return typeof v === "string" && pattern.test(v);
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

/** True iff `v` is a string matching FCM_TOKEN_PATTERN. */
export function isFcmToken(v: unknown): v is string {
  return matches(FCM_TOKEN_PATTERN, v);
}

/** True iff `v` is one of FCM_KINDS — never coerced from any other type. */
export function isFcmKind(v: unknown): v is FcmKind {
  return typeof v === "string" && (FCM_KINDS as readonly string[]).includes(v);
}

export function parseFirebaseClientOptions(v: unknown): FirebaseClientOptions | undefined {
  const raw = asRecord(v);
  if (!raw) return undefined;
  const { projectId, senderId, appId, apiKey } = raw;
  if (!matches(FIREBASE_PROJECT_ID_PATTERN, projectId)) return undefined;
  if (!matches(FIREBASE_SENDER_ID_PATTERN, senderId)) return undefined;
  if (!matches(FIREBASE_APP_ID_PATTERN, appId)) return undefined;
  if (!matches(FIREBASE_API_KEY_PATTERN, apiKey)) return undefined;
  return { projectId, senderId, appId, apiKey };
}

export function parsePushFirebaseOffer(v: unknown): PushFirebaseOffer | undefined {
  const raw = asRecord(v);
  if (!raw) return undefined;
  if (raw["kind"] === "none") return { kind: "none" };
  if (raw["kind"] !== "firebase") return undefined;
  const options = parseFirebaseClientOptions(raw["options"]);
  return options ? { kind: "firebase", options } : undefined;
}

export function parseFcmRegistration(v: unknown): FcmRegistration | undefined {
  const raw = asRecord(v);
  if (!raw) return undefined;
  const { token, pushKey, projectId, language } = raw;
  if (!isFcmToken(token)) return undefined;
  if (!matches(PUSH_KEY_PATTERN, pushKey)) return undefined;
  if (!matches(FIREBASE_PROJECT_ID_PATTERN, projectId)) return undefined;
  if (language !== "ar" && language !== "en") return undefined;
  return { token, pushKey, projectId, language };
}
