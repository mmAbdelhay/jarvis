// The browser build's todos cache: expo-file-system has no web implementation,
// so the sealed files live in localStorage, and their keys in the browser's
// encrypted store (secure-store.web.ts). Same contract as todos-cache-file.ts.
import { phoneSeal } from "./phone-seal";
import { createPhoneVault, type VaultDir } from "./phone-vault";
import { expoSecureStore } from "./secure-store";
import type { CacheFile } from "./todos-offline";

const LEGACY_KEY = "jarvis.todos-cache";
const PREFIX = "jarvis.vault.";
let legacyRemoved = false;

const dir: VaultDir = {
  async list() {
    return Object.keys(window.localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => key.slice(PREFIX.length));
  },
  async read(name) {
    return window.localStorage.getItem(PREFIX + name) ?? undefined;
  },
  async write(name, text) {
    window.localStorage.setItem(PREFIX + name, text);
  },
  async remove(name) {
    window.localStorage.removeItem(PREFIX + name);
  },
};

export const phoneVault = createPhoneVault({
  dir,
  secrets: expoSecureStore,
  seal: phoneSeal,
  plain: (machineId) => {
    const key = `${LEGACY_KEY}.${machineId}`;
    return {
      read: async () => window.localStorage.getItem(key) ?? undefined,
      remove: async () => window.localStorage.removeItem(key),
    };
  },
  now: Date.now,
});

export function todosCacheFor(machineId: string): CacheFile {
  if (!legacyRemoved) {
    legacyRemoved = true;
    window.localStorage.removeItem(LEGACY_KEY);
  }
  return phoneVault.cacheFor(machineId);
}
