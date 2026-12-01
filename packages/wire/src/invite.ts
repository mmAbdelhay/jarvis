// The signed collab invite link: `jarvis://invite#<payloadB64url>.<sigB64url>`.
// Pure and shared (no node:*, no Buffer/atob) so desktop and mobile parse the
// same bytes. This module only encodes/decodes and validates shape; checking
// the signature, expiry and fingerprint belongs to the caller.

import { b64urlToBytes, bytesToB64url, SIG_PATTERN } from "./b64url.js";

export type InvitePayload = {
  v: 1;
  login: string;
  name?: string;
  fp: string;
  mbox: string;
  nonce: string;
  exp: number;
  direct?: { host: string; port: number };
  /** The inviter's home relay (a signaling relay mailbox URL); see parseRelayUrl. */
  relay?: string;
};

export type SignedInvite = { payload: InvitePayload; payloadB64: string; sig: string };

export const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
export const SSH_FINGERPRINT_PATTERN = /^SHA256:[A-Za-z0-9+/]{43}$/;
export const MAILBOX_PATTERN = /^[0-9a-f]{32}$/;
export const INVITE_NONCE_PATTERN = /^[A-Za-z0-9_-]{22}$/;

const INVITE_URI_PREFIX = "jarvis://invite#";
const SIGNING_DOMAIN = "jarvis-invite-v1\n";
const NAME_MAX_CODE_POINTS = 64;
const KEYS = new Set(["v", "login", "name", "fp", "mbox", "nonce", "exp", "direct", "relay"]);

export const RELAY_URL_MAX = 256;
const RELAY_PATH = "/v1/mailbox";

/** The one validator for a relay address (invites, contacts, the connect handshake): a ws:// or
 *  wss:// URL of at most 256 characters whose path is /v1/mailbox, with no credentials, query
 *  or fragment. Returns the string unchanged when valid, else undefined. */
export function parseRelayUrl(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length === 0 || v.length > RELAY_URL_MAX) return undefined;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return undefined;
  }
  if (u.protocol !== "ws:" && u.protocol !== "wss:") return undefined;
  if (u.hostname === "" || u.username !== "" || u.password !== "") return undefined;
  if (u.pathname !== RELAY_PATH || u.search !== "" || u.hash !== "") return undefined;
  return v;
}

export function encodeInvitePayload(p: InvitePayload): string {
  return bytesToB64url(new TextEncoder().encode(JSON.stringify(p)));
}

export function inviteSigningInput(payloadB64: string): string {
  return SIGNING_DOMAIN + payloadB64;
}

export function formatInviteUri(payloadB64: string, sig: string): string {
  return `${INVITE_URI_PREFIX}${payloadB64}.${sig}`;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function validatePayload(raw: unknown): InvitePayload | undefined {
  if (!isRecord(raw)) return undefined;
  for (const k of Object.keys(raw)) if (!KEYS.has(k)) return undefined;
  const { v, login, name, fp, mbox, nonce, exp, direct, relay } = raw;
  if (v !== 1) return undefined;
  if (typeof login !== "string" || !GITHUB_LOGIN_PATTERN.test(login)) return undefined;
  if (typeof fp !== "string" || !SSH_FINGERPRINT_PATTERN.test(fp)) return undefined;
  if (typeof mbox !== "string" || !MAILBOX_PATTERN.test(mbox)) return undefined;
  if (typeof nonce !== "string" || !INVITE_NONCE_PATTERN.test(nonce)) return undefined;
  if (typeof exp !== "number" || !Number.isSafeInteger(exp)) return undefined;
  const payload: InvitePayload = { v: 1, login, fp, mbox, nonce, exp };
  if (name !== undefined) {
    if (typeof name !== "string" || [...name].length > NAME_MAX_CODE_POINTS) return undefined;
    payload.name = name;
  }
  if (direct !== undefined) {
    if (!isRecord(direct)) return undefined;
    for (const k of Object.keys(direct)) if (k !== "host" && k !== "port") return undefined;
    const { host, port } = direct;
    if (typeof host !== "string" || host === "") return undefined;
    if (typeof port !== "number" || !Number.isSafeInteger(port) || port < 1 || port > 65535)
      return undefined;
    payload.direct = { host, port };
  }
  if (relay !== undefined) {
    const ok = parseRelayUrl(relay);
    if (ok === undefined) return undefined;
    payload.relay = ok;
  }
  return payload;
}

export function parseInviteUri(raw: string): SignedInvite | undefined {
  try {
    let text = raw.trim();
    if (text.startsWith("<") && text.endsWith(">")) text = text.slice(1, -1).trim();
    if (!text.startsWith(INVITE_URI_PREFIX)) return undefined;
    const body = text.slice(INVITE_URI_PREFIX.length);
    const dot = body.lastIndexOf(".");
    if (dot < 1) return undefined;
    const payloadB64 = body.slice(0, dot);
    const sig = body.slice(dot + 1);
    if (!SIG_PATTERN.test(sig)) return undefined;
    const bytes = b64urlToBytes(payloadB64);
    if (bytes === undefined) return undefined;
    const json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const payload = validatePayload(JSON.parse(json));
    return payload === undefined ? undefined : { payload, payloadB64, sig };
  } catch {
    return undefined;
  }
}
