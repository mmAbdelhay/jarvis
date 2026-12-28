// Test doubles for the phone vault: files and keychain in memory, each able to
// fail once or for good, and a real cipher so "cannot open" means what it says.
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import type { SealDeps } from "@jarvis/wire";
import { createPhoneVault, type VaultDir } from "./phone-vault";

export function memoryDir() {
  const files = new Map<string, string>();
  /** Names an operation fails for: `write:name`, `read:name`, `remove:name`, `list`. */
  const failing = new Set<string>();
  /** A write leaves half the text and throws, as a crash would. */
  const torn = { next: false };
  function check(op: string): void {
    if (failing.has(op)) throw new Error("disk");
  }
  const dir: VaultDir = {
    async list() {
      check("list");
      return [...files.keys()];
    },
    async read(name) {
      if (files.has(name)) check(`read:${name}`);
      return files.get(name);
    },
    async write(name, text) {
      check(`write:${name}`);
      if (torn.next) {
        torn.next = false;
        files.set(name, text.slice(0, text.length >> 1));
        throw new Error("crash");
      }
      files.set(name, text);
    },
    async remove(name) {
      check(`remove:${name}`);
      files.delete(name);
    },
  };
  return { dir, files, failing, torn };
}

export function memorySecrets() {
  const values = new Map<string, string>();
  const broken = { get: false, set: false, delete: false };
  return {
    values,
    broken,
    store: {
      async get(key: string) {
        if (broken.get) throw new Error("locked");
        return values.get(key);
      },
      async set(key: string, value: string) {
        if (broken.set) throw new Error("locked");
        values.set(key, value);
      },
      async delete(key: string) {
        if (broken.delete) throw new Error("locked");
        values.delete(key);
      },
    },
  };
}

let seed = 0;
export const testSeal: SealDeps = {
  encrypt: (key, nonce, aad, plain) => xchacha20poly1305(key, nonce, aad).encrypt(plain),
  decrypt: (key, nonce, aad, sealed) => xchacha20poly1305(key, nonce, aad).decrypt(sealed),
  // Distinct every call, which is all a test needs of it.
  randomBytes: (length) => {
    seed += 1;
    return Uint8Array.from({ length }, (_, i) => (seed * 31 + i * 7 + (seed >> 8)) & 0xff);
  },
};

export function vaultHarness() {
  const disk = memoryDir();
  const keychain = memorySecrets();
  const clock = { now: 1_000_000 };
  const plainName = (id: string) => `todos-cache-${id}.json`;
  /** A new one each call: what a restart of the app sees. */
  const vault = () =>
    createPhoneVault({
      dir: disk.dir,
      secrets: keychain.store,
      seal: testSeal,
      plain: (id) => ({
        read: () => disk.dir.read(plainName(id)),
        remove: () => disk.dir.remove(plainName(id)),
      }),
      now: () => clock.now,
    });
  return { disk, keychain, clock, vault, plainName };
}
