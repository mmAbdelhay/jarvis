// The signed signaling envelope relayed between two Jarvis daemons through a
// rendezvous server: `<payloadB64url>.<sigB64url>`. Pure and shared. This
// module only encodes/decodes and validates shape; signature, freshness and
// replay checks belong to the caller.

import { b64urlToBytes, bytesToB64url, SIG_PATTERN } from "./b64url.js";
import {
  GITHUB_LOGIN_PATTERN,
  INVITE_NONCE_PATTERN,
  MAILBOX_PATTERN,
  SSH_FINGERPRINT_PATTERN,
} from "./invite.js";

export type SignalKind = "offer" | "answer" | "ice" | "bye";

export type SignalEnvelope = {
  v: 1;
  kind: SignalKind;
  from: { login: string; fp: string; mbox: string };
  to: string;
  id: string;
  ts: number;
  body: Record<string, unknown>;
};

const SIGNING_DOMAIN = "jarvis-signal-v1\n";
const MAX_RAW_LENGTH = 65536;
const KINDS = new Set<string>(["offer", "answer", "ice", "bye"]);
const KEYS = new Set(["v", "kind", "from", "to", "id", "ts", "body"]);
const FROM_KEYS = new Set(["login", "fp", "mbox"]);

export function encodeEnvelopeBody(e: SignalEnvelope): string {
  return bytesToB64url(new TextEncoder().encode(JSON.stringify(e)));
}

export function envelopeSigningInput(b64: string): string {
  return SIGNING_DOMAIN + b64;
}

export function formatEnvelope(b64: string, sig: string): string {
  return `${b64}.${sig}`;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function validate(raw: unknown): SignalEnvelope | undefined {
  if (!isRecord(raw)) return undefined;
  for (const k of Object.keys(raw)) if (!KEYS.has(k)) return undefined;
  const { v, kind, from, to, id, ts, body } = raw;
  if (v !== 1) return undefined;
  if (typeof kind !== "string" || !KINDS.has(kind)) return undefined;
  if (!isRecord(from)) return undefined;
  for (const k of Object.keys(from)) if (!FROM_KEYS.has(k)) return undefined;
  const { login, fp, mbox } = from;
  if (typeof login !== "string" || !GITHUB_LOGIN_PATTERN.test(login)) return undefined;
  if (typeof fp !== "string" || !SSH_FINGERPRINT_PATTERN.test(fp)) return undefined;
  if (typeof mbox !== "string" || !MAILBOX_PATTERN.test(mbox)) return undefined;
  if (typeof to !== "string" || !MAILBOX_PATTERN.test(to)) return undefined;
  if (typeof id !== "string" || !INVITE_NONCE_PATTERN.test(id)) return undefined;
  if (typeof ts !== "number" || !Number.isSafeInteger(ts)) return undefined;
  if (!isRecord(body)) return undefined;
  return { v: 1, kind: kind as SignalKind, from: { login, fp, mbox }, to, id, ts, body };
}

export function parseEnvelope(
  raw: string,
): { env: SignalEnvelope; b64: string; sig: string } | undefined {
  try {
    if (typeof raw !== "string" || raw.length > MAX_RAW_LENGTH) return undefined;
    const dot = raw.lastIndexOf(".");
    if (dot < 1) return undefined;
    const b64 = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    if (!SIG_PATTERN.test(sig)) return undefined;
    const bytes = b64urlToBytes(b64);
    if (bytes === undefined) return undefined;
    const json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const env = validate(JSON.parse(json));
    return env === undefined ? undefined : { env, b64, sig };
  } catch {
    return undefined;
  }
}
