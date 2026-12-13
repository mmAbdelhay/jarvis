// The browser build's todos cache: expo-file-system has no web implementation,
// so the cache lives in localStorage under one key. Same contract as
// todos-cache-file.ts: a missing value reads as `undefined`.
import type { CacheFile } from "./todos-offline";

const LEGACY_KEY = "jarvis.todos-cache";
let legacyRemoved = false;

export function todosCacheFor(machineId: string): CacheFile {
  if (!legacyRemoved) {
    legacyRemoved = true;
    window.localStorage.removeItem(LEGACY_KEY);
  }
  const key = `${LEGACY_KEY}.${machineId}`;
  return {
    async read() {
      return window.localStorage.getItem(key) ?? undefined;
    },
    async write(text: string) {
      window.localStorage.setItem(key, text);
    },
    async remove() {
      window.localStorage.removeItem(key);
    },
  };
}
