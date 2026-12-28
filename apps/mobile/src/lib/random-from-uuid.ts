// Random bytes on a phone whose JavaScript engine has no crypto object: the
// native random UUID (java.util.UUID.randomUUID / Foundation's UUID, both from
// the OS generator) is the one source of secure randomness already in the app.

import { sha256 } from "@noble/hashes/sha2.js";

const BLOCK_BYTES = 32;
// 122 random bits each, so three put 366 behind every 256-bit block.
const UUIDS_PER_BLOCK = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function bytesFromUuids(length: number, uuidv4: () => string): Uint8Array {
  const out = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += BLOCK_BYTES) {
    let pool = "";
    for (let i = 0; i < UUIDS_PER_BLOCK; i++) {
      const uuid = uuidv4();
      // A stub or a broken module must not quietly become the key.
      if (!UUID.test(uuid)) throw new Error("no secure random source");
      pool += uuid;
    }
    out.set(sha256(new TextEncoder().encode(pool)).subarray(0, length - offset), offset);
  }
  return out;
}
