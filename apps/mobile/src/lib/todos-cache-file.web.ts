// The browser build's todos cache: expo-file-system has no web implementation,
// so the cache lives in localStorage under one key. Same contract as
// todos-cache-file.ts: a missing value reads as `undefined`.
import type { CacheFile } from "./todos-offline";

const CACHE_KEY = "jarvis.todos-cache";

export const fileTodosCache: CacheFile = {
  async read() {
    return window.localStorage.getItem(CACHE_KEY) ?? undefined;
  },
  async write(text: string) {
    window.localStorage.setItem(CACHE_KEY, text);
  },
};
