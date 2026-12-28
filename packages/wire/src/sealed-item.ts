// Seals one item (an event, a cached snapshot) for a phone. The cipher is
// XChaCha20-Poly1305, but this package imports nothing, so the caller passes it
// in together with the random source.

import { b64urlToBytes, bytesToB64url } from "./b64url.js";

export const SEALED_ITEM_VERSION = 1;
export const SEAL_KEY_BYTES = 32;
export const SEAL_NONCE_BYTES = 24;
/** Bounds what `openItem` will decode, so a hostile envelope cannot exhaust a phone. */
export const MAX_SEALED_PLAINTEXT_BYTES = 8 * 1024 * 1024;

const TAG_BYTES = 16;
const MAX_CIPHERTEXT_BYTES = MAX_SEALED_PLAINTEXT_BYTES + TAG_BYTES;
const MAX_CIPHERTEXT_CHARS = Math.ceil((MAX_CIPHERTEXT_BYTES * 4) / 3);
const NONCE_CHARS = (SEAL_NONCE_BYTES * 4) / 3;
const MAX_CONTEXT_FIELD = 512;
const AAD_DOMAIN = "jarvis-sealed";

export type SealDeps = {
  /** Returns ciphertext followed by the 16-byte tag. */
  encrypt(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Uint8Array;
  /** Throws when the tag does not match. */
  decrypt(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Uint8Array;
  randomBytes(length: number): Uint8Array;
};

/** Where an item belongs. An item moved anywhere else does not open. */
export type SealContext = { purpose: string; device: string; project?: string; seq: number };

export type SealedItem = { v: typeof SEALED_ITEM_VERSION; n: string; c: string };

export type OpenFailure = "malformed" | "unsupported-version" | "cannot-open";
export type OpenResult = { ok: true; plaintext: Uint8Array } | { ok: false; reason: OpenFailure };

const isField = (value: string): boolean => value.length > 0 && value.length <= MAX_CONTEXT_FIELD;

// A JSON array rather than joined text: quoting means no field can borrow
// characters from its neighbour, and `null` cannot be mistaken for a project
// named "null".
function additionalData(context: SealContext): Uint8Array | undefined {
  const { purpose, device, project, seq } = context;
  if (!isField(purpose) || !isField(device)) return undefined;
  if (project !== undefined && !isField(project)) return undefined;
  if (!Number.isSafeInteger(seq) || seq < 0) return undefined;
  return new TextEncoder().encode(
    JSON.stringify([AAD_DOMAIN, SEALED_ITEM_VERSION, purpose, device, project ?? null, seq]),
  );
}

/** Throws on a caller's mistake, with a fixed message: never key or content. */
export function sealItem(
  deps: SealDeps,
  key: Uint8Array,
  context: SealContext,
  plaintext: Uint8Array,
): SealedItem {
  if (key.length !== SEAL_KEY_BYTES) throw new Error("sealing key has the wrong length");
  const aad = additionalData(context);
  if (aad === undefined) throw new Error("sealing context is invalid");
  if (plaintext.length > MAX_SEALED_PLAINTEXT_BYTES) throw new Error("item is too large to seal");
  const nonce = deps.randomBytes(SEAL_NONCE_BYTES);
  if (nonce.length !== SEAL_NONCE_BYTES) throw new Error("sealing nonce has the wrong length");
  let sealed: Uint8Array;
  try {
    sealed = deps.encrypt(key, nonce, aad, plaintext);
  } catch {
    // A library's own message may quote its arguments.
    throw new Error("sealing failed");
  }
  return { v: SEALED_ITEM_VERSION, n: bytesToB64url(nonce), c: bytesToB64url(sealed) };
}

type Parsed = { nonce: Uint8Array; sealed: Uint8Array } | OpenFailure;

function parseEnvelope(value: unknown): Parsed {
  if (typeof value !== "object" || value === null) return "malformed";
  const { v, n, c } = value as Record<string, unknown>;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) return "malformed";
  if (v !== SEALED_ITEM_VERSION) return "unsupported-version";
  if (typeof n !== "string" || n.length !== NONCE_CHARS) return "malformed";
  if (typeof c !== "string" || c.length > MAX_CIPHERTEXT_CHARS) return "malformed";
  const nonce = b64urlToBytes(n);
  const sealed = b64urlToBytes(c);
  if (nonce === undefined || sealed === undefined) return "malformed";
  if (sealed.length < TAG_BYTES || sealed.length > MAX_CIPHERTEXT_BYTES) return "malformed";
  return { nonce, sealed };
}

export function openItem(
  deps: SealDeps,
  key: Uint8Array,
  context: SealContext,
  envelope: unknown,
): OpenResult {
  let parsed: Parsed;
  try {
    parsed = parseEnvelope(envelope);
  } catch {
    parsed = "malformed";
  }
  if (typeof parsed === "string") return { ok: false, reason: parsed };
  try {
    const aad = additionalData(context);
    if (aad === undefined || key.length !== SEAL_KEY_BYTES) {
      return { ok: false, reason: "cannot-open" };
    }
    return { ok: true, plaintext: deps.decrypt(key, parsed.nonce, aad, parsed.sealed) };
  } catch {
    return { ok: false, reason: "cannot-open" };
  }
}
