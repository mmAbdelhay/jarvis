// Sealing of FCM push payloads (phone-push). Google only ever carries the
// ciphertext: the laptop encrypts the real notification with the per-device
// 32-byte key the phone generated, and the phone's Kotlin `AES/GCM/NoPadding`
// opens it. Wire format {v:"1",kind,iv,ct}: `iv` is 12 random bytes, `ct` is
// the ciphertext followed by the 16-byte GCM tag (Java's layout), both
// standard base64; the additional authenticated data is
// utf8("jarvis-push/1/" + kind), so a payload cannot be replayed as another
// kind.
//
// Secrets: neither the key nor the plaintext is ever put in an error message
// or a log line. The IV is fresh random bytes per message, never reused.
// node:crypto is allowed here (fcm.ts stays pure; this is the one place that
// needs a cipher and an RSA signer).
import { createCipheriv, createDecipheriv, createPrivateKey, sign } from "node:crypto";
import { type FcmKind, PUSH_KEY_PATTERN, isFcmKind } from "@jarvis/wire";
import type { Rs256Sign, SealedPush } from "./fcm.js";
import type { RandomBytes } from "./io.js";

export const PUSH_PLAINTEXT_MAX_BYTES = 2_800;

const IV_BYTES = 12;
const TAG_BYTES = 16;
const ELLIPSIS = "…";

export type PushEnvelope = {
  /** title */
  t: string;
  /** body */
  b: string;
  /** notification tag: conv id, call id, or "jarvis-<kind>" */
  id: string;
  /** the same map Expo's `data` carries (parsePushData shape): the tap target */
  d: Record<string, string>;
  /** kind "call"/"call-end" */
  c?: { id: string; video: boolean; accept: string; decline: string };
};

function aad(kind: string): Buffer {
  return Buffer.from(`jarvis-push/1/${kind}`, "utf8");
}

function keyBytes(keyB64: string): Buffer | undefined {
  if (!PUSH_KEY_PATTERN.test(keyB64)) return undefined;
  const key = Buffer.from(keyB64, "base64");
  return key.length === 32 ? key : undefined;
}

function size(env: PushEnvelope): number {
  return Buffer.byteLength(JSON.stringify(env), "utf8");
}

/** Longest `text` prefix, by whole code points, that with a trailing "…" still lets `fits` hold. */
function cutToFit(text: string, fits: (candidate: string) => boolean): string {
  const points = [...text];
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(points.slice(0, mid).join("") + ELLIPSIS)) lo = mid;
    else hi = mid - 1;
  }
  return points.slice(0, lo).join("") + ELLIPSIS;
}

function fitEnvelope(env: PushEnvelope): PushEnvelope {
  if (size(env) <= PUSH_PLAINTEXT_MAX_BYTES) return env;
  const b = cutToFit(
    env.b,
    (candidate) => size({ ...env, b: candidate }) <= PUSH_PLAINTEXT_MAX_BYTES,
  );
  const withBody = { ...env, b };
  if (size(withBody) <= PUSH_PLAINTEXT_MAX_BYTES) return withBody;
  const t = cutToFit(
    env.t,
    (candidate) => size({ ...withBody, t: candidate }) <= PUSH_PLAINTEXT_MAX_BYTES,
  );
  return { ...withBody, t };
}

export function sealPush(
  keyB64: string,
  kind: FcmKind,
  env: PushEnvelope,
  random: RandomBytes = (n) => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n))),
): SealedPush {
  const key = keyBytes(keyB64);
  if (key === undefined) throw new Error("push key is invalid");
  const iv = random(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(kind));
  const plaintext = Buffer.from(JSON.stringify(fitEnvelope(env)), "utf8");
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { v: "1", kind, iv: iv.toString("base64"), ct: ct.toString("base64") };
}

function isEnvelope(v: unknown): v is PushEnvelope {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r["t"] === "string" &&
    typeof r["b"] === "string" &&
    typeof r["id"] === "string" &&
    typeof r["d"] === "object" &&
    r["d"] !== null
  );
}

/** The inverse of sealPush, for tests and the known-answer vector. Any failure -> undefined. */
export function openPush(keyB64: string, sealed: SealedPush): PushEnvelope | undefined {
  try {
    const key = keyBytes(keyB64);
    if (key === undefined || sealed.v !== "1" || !isFcmKind(sealed.kind)) return undefined;
    const iv = Buffer.from(sealed.iv, "base64");
    const all = Buffer.from(sealed.ct, "base64");
    if (iv.length !== IV_BYTES || all.length < TAG_BYTES) return undefined;
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aad(sealed.kind));
    decipher.setAuthTag(all.subarray(all.length - TAG_BYTES));
    const plain = Buffer.concat([
      decipher.update(all.subarray(0, all.length - TAG_BYTES)),
      decipher.final(),
    ]);
    const parsed: unknown = JSON.parse(plain.toString("utf8"));
    return isEnvelope(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** An RS256 signer whose private key stays in the closure; returns base64url. */
export function createRs256Signer(privateKeyPem: string): Rs256Sign {
  const key = createPrivateKey(privateKeyPem);
  return async (input) => sign("sha256", Buffer.from(input, "utf8"), key).toString("base64url");
}
