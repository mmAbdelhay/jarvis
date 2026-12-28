// The cipher and random source `@jarvis/wire`'s sealed items are given here.

import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import type { SealDeps } from "@jarvis/wire";
import { secureRandomBytes } from "./random-bytes";

export const phoneSeal: SealDeps = {
  encrypt: (key, nonce, aad, plain) => xchacha20poly1305(key, nonce, aad).encrypt(plain),
  decrypt: (key, nonce, aad, sealed) => xchacha20poly1305(key, nonce, aad).decrypt(sealed),
  randomBytes: secureRandomBytes,
};
