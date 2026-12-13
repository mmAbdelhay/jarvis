// The app's real todos cache file: todos-cache.json under the document
// directory, via expo-file-system. Thin and untested — todos-offline.ts carries
// the logic and its tests use a fake CacheFile. Holds task titles and notes of
// the paired laptop, so it is cleared when the pairing is.
import { File, Paths } from "expo-file-system";
import type { CacheFile } from "./todos-offline";

// One file per machine: a machine's todos and queue never mix with another's.
// The first todosCacheFor() also deletes the old global todos-cache.json (its
// laptop is unknown, so its queue must never be replayed).
let legacyRemoved = false;
function removeLegacy(): void {
  if (legacyRemoved) return;
  legacyRemoved = true;
  try {
    const legacy = new File(Paths.document, "todos-cache.json");
    if (legacy.exists) legacy.delete();
  } catch {
    // best effort
  }
}

export function todosCacheFor(machineId: string): CacheFile {
  removeLegacy();
  const cacheFile = new File(Paths.document, `todos-cache-${encodeURIComponent(machineId)}.json`);
  return {
    async read() {
      if (!cacheFile.exists) {
        return undefined;
      }
      return cacheFile.text();
    },
    async write(text: string) {
      cacheFile.write(text);
    },
    async remove() {
      if (cacheFile.exists) cacheFile.delete();
    },
  };
}
