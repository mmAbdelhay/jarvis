// The discovery card ("Let people find me on GitHub"): a small signed file, `jarvis-card.json`,
// in a public gist on the owner's GitHub account. It tells the owner's followers and the people
// they follow how to send a connect request without an invite link.
//
// Pure and shared (no node:*, no Buffer/atob), like invite.ts. This module only builds and
// parses the shape; checking the signature against the login's GitHub signing keys, and the
// card's age, belongs to the caller (platform/collab/card.ts).
//
// The file is `{"card":"<the card as a JSON string>","sig":"<b64url>"}`. The card stays readable
// on GitHub, and the signature covers the exact received string (never a re-encoding of it),
// under its own domain so an invite signature can never pass as a card signature or back.

import { SIG_PATTERN } from "./b64url.js";
import {
  GITHUB_LOGIN_PATTERN,
  MAILBOX_PATTERN,
  parseRelayUrl,
  SSH_FINGERPRINT_PATTERN,
} from "./invite.js";

export type CardPayload = {
  v: 1;
  login: string;
  fp: string;
  mbox: string;
  /** The owner's home relay: where a connect request is sent (parseRelayUrl). */
  relay: string;
  /** When the card was signed (ms). Readers drop a card older than CARD_MAX_AGE_MS. */
  updatedAt: number;
};

export type SignedCard = { payload: CardPayload; card: string; sig: string };

/** The gist file that holds the card, and the gist's description. */
export const CARD_FILE = "jarvis-card.json";
export const CARD_GIST_DESCRIPTION = "Jarvis card";
/** A card is trusted for 30 days after it was signed; the owner's Jarvis re-signs well before. */
export const CARD_MAX_AGE_MS = 30 * 86_400_000;
/** Clock skew tolerated for a card signed "in the future". */
export const CARD_MAX_SKEW_MS = 10 * 60_000;
/** The whole file, at most. */
export const CARD_FILE_MAX = 4096;

const SIGNING_DOMAIN = "jarvis-card-v1\n";
const KEYS = new Set(["v", "login", "fp", "mbox", "relay", "updatedAt"]);
const FILE_KEYS = "card,sig";

export function encodeCard(p: CardPayload): string {
  // A fixed key order: the string is what gets signed and shown.
  return JSON.stringify({
    v: 1,
    login: p.login,
    fp: p.fp,
    mbox: p.mbox,
    relay: p.relay,
    updatedAt: p.updatedAt,
  });
}

export function cardSigningInput(card: string): string {
  return SIGNING_DOMAIN + card;
}

export function formatCardFile(card: string, sig: string): string {
  return `${JSON.stringify({ card, sig }, null, 2)}\n`;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function validateCard(raw: unknown): CardPayload | undefined {
  if (!isRecord(raw)) return undefined;
  for (const k of Object.keys(raw)) if (!KEYS.has(k)) return undefined;
  const { v, login, fp, mbox, relay, updatedAt } = raw;
  if (v !== 1) return undefined;
  if (typeof login !== "string" || !GITHUB_LOGIN_PATTERN.test(login)) return undefined;
  if (typeof fp !== "string" || !SSH_FINGERPRINT_PATTERN.test(fp)) return undefined;
  if (typeof mbox !== "string" || !MAILBOX_PATTERN.test(mbox)) return undefined;
  const okRelay = parseRelayUrl(relay);
  if (okRelay === undefined) return undefined;
  if (typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt) || updatedAt <= 0)
    return undefined;
  return { v: 1, login, fp, mbox, relay: okRelay, updatedAt };
}

/** The card file's shape, or undefined. Says nothing about the signature or the card's age. */
export function parseCardFile(text: unknown): SignedCard | undefined {
  if (typeof text !== "string" || text.length > CARD_FILE_MAX) return undefined;
  try {
    const raw: unknown = JSON.parse(text);
    if (!isRecord(raw) || Object.keys(raw).sort().join(",") !== FILE_KEYS) return undefined;
    const { card, sig } = raw;
    if (typeof card !== "string" || typeof sig !== "string" || !SIG_PATTERN.test(sig))
      return undefined;
    const payload = validateCard(JSON.parse(card));
    return payload === undefined ? undefined : { payload, card, sig };
  } catch {
    return undefined;
  }
}
