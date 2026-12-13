// The app's real todos cache file: todos-cache.json under the document
// directory, via expo-file-system. Thin and untested — todos-offline.ts carries
// the logic and its tests use a fake CacheFile. Holds task titles and notes of
// the paired laptop, so it is cleared when the pairing is.
import { File, Paths } from "expo-file-system";
import type { CacheFile } from "./todos-offline";

const cacheFile = new File(Paths.document, "todos-cache.json");

export const fileTodosCache: CacheFile = {
  async read() {
    if (!cacheFile.exists) {
      return undefined;
    }
    return cacheFile.text();
  },
  async write(text: string) {
    cacheFile.write(text);
  },
};
