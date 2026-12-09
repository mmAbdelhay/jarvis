// Ed25519 verification and mailbox derivation over WebCrypto only, so the
// same file runs in Node 24 and in workerd. The ssh-ed25519 blob rules are a
// port of packages/platform/src/collab/device-key.ts (this package cannot
// import platform); keep the two in step.

const KEY_TYPE = "ssh-ed25519";
const SIG_BYTES = 64;
const encoder = new TextEncoder();

/** Standard base64 (padded or not) to bytes; undefined on bad input. */
function b64decode(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return undefined;
  const clean = text.replace(/=+$/, "");
  if (clean.length % 4 === 1) return undefined;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of clean) {
    acc = (acc << 6) | alphabet.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
      acc &= (1 << bits) - 1;
    }
  }
  return new Uint8Array(out);
}

function b64urlDecode(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return undefined;
  return b64decode(text.replace(/-/g, "+").replace(/_/g, "/"));
}

function u32(bytes: Uint8Array, at: number): number {
  return (
    (bytes[at] ?? 0) * 2 ** 24 +
    (((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0))
  );
}

/** Parses "ssh-ed25519 <b64>" into the blob and its raw 32-byte key, or undefined. */
function parseSsh(
  publicSsh: string,
): { blob: Uint8Array<ArrayBuffer>; raw: Uint8Array<ArrayBuffer> } | undefined {
  const parts = publicSsh.trim().split(/\s+/);
  if (parts[0] !== KEY_TYPE || !parts[1]) return undefined;
  const blob = b64decode(parts[1]);
  const type = encoder.encode(KEY_TYPE);
  if (!blob || blob.length !== 4 + type.length + 4 + 32) return undefined;
  if (u32(blob, 0) !== type.length) return undefined;
  for (let i = 0; i < type.length; i++) if (blob[4 + i] !== type[i]) return undefined;
  if (u32(blob, 4 + type.length) !== 32) return undefined;
  return { blob, raw: blob.slice(8 + type.length) };
}

/** 32 lowercase hex: the first 16 bytes of sha256(blob). Undefined for a bad key. */
export async function sshMailbox(publicSsh: string): Promise<string | undefined> {
  const parsed = parseSsh(publicSsh);
  if (!parsed) return undefined;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", parsed.blob));
  let hex = "";
  for (const byte of digest.subarray(0, 16)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/** Never throws: any malformed input is simply "not verified". */
export async function verifySshEd25519(
  publicSsh: string,
  data: string,
  sigB64url: string,
): Promise<boolean> {
  try {
    const parsed = parseSsh(publicSsh);
    if (!parsed) return false;
    const sig = b64urlDecode(sigB64url);
    if (!sig || sig.length !== SIG_BYTES) return false;
    const key = await crypto.subtle.importKey("raw", parsed.raw, { name: "Ed25519" }, false, [
      "verify",
    ]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, encoder.encode(data));
  } catch {
    return false;
  }
}
