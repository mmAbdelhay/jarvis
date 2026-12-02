// Signing and verifying the discovery card (wire/card.ts) with the device key. A card verifies
// exactly like an invite: an Ed25519 SSH signature by a key listed as one of the login's GitHub
// signing keys, whose fingerprint and mailbox are the ones the card names.
import {
  CARD_MAX_AGE_MS,
  CARD_MAX_SKEW_MS,
  type CardPayload,
  cardSigningInput,
  encodeCard,
  formatCardFile,
  parseCardFile,
  parseRelayUrl,
} from "@jarvis/wire";
import { type DeviceKey, sshFingerprint, sshMailbox, verifySsh } from "./device-key.js";

/** The `jarvis-card.json` text for this device: login, key, home relay, signed now. */
export function signCard(input: { key: DeviceKey; login: string; relay: string; now: number }): {
  text: string;
  payload: CardPayload;
} {
  const relay = parseRelayUrl(input.relay);
  if (relay === undefined) throw new Error("The home relay is not a relay address");
  const payload: CardPayload = {
    v: 1,
    login: input.login,
    fp: input.key.fp,
    mbox: input.key.mbox,
    relay,
    updatedAt: input.now,
  };
  const card = encodeCard(payload);
  const text = formatCardFile(card, input.key.sign(cardSigningInput(card)));
  // Never publish something our own reader would refuse.
  if (parseCardFile(text) === undefined) throw new Error("Could not build a valid card");
  return { text, payload };
}

export type CardCheck =
  | { ok: true; card: CardPayload; publicSsh: string }
  | { ok: false; reason: "malformed" | "wrong-login" | "stale" | "unknown-key" | "bad-signature" };

/**
 * Verifies a card file found on `login`'s account against `keys` (that login's GitHub signing
 * keys). The card must name that login (any case), be at most 30 days old (and not more than
 * 10 minutes in the future), carry a valid relay, and be signed by one of the keys.
 */
export function verifyCard(
  text: unknown,
  login: string,
  keys: readonly string[],
  now: number,
): CardCheck {
  const signed = parseCardFile(text);
  if (!signed) return { ok: false, reason: "malformed" };
  const { payload } = signed;
  if (payload.login.toLowerCase() !== login.toLowerCase())
    return { ok: false, reason: "wrong-login" };
  if (now - payload.updatedAt > CARD_MAX_AGE_MS || payload.updatedAt - now > CARD_MAX_SKEW_MS)
    return { ok: false, reason: "stale" };
  const candidates = keys.filter((k) => {
    try {
      return sshFingerprint(k) === payload.fp && sshMailbox(k) === payload.mbox;
    } catch {
      return false;
    }
  });
  if (candidates.length === 0) return { ok: false, reason: "unknown-key" };
  const input = cardSigningInput(signed.card);
  const signer = candidates.find((k) => verifySsh(k, input, signed.sig));
  if (signer === undefined) return { ok: false, reason: "bad-signature" };
  return { ok: true, card: payload, publicSsh: signer };
}
