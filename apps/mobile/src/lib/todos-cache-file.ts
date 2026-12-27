// The app's real todos cache: sealed files under the document directory, via
// expo-file-system (phone-vault.ts does the sealing, migration and wipe). Thin
// and untested — the logic has its own tests over fake files. Holds task titles
// and notes of the paired laptop, so it is wiped when the pairing goes.
import { Directory, File, Paths } from "expo-file-system";
import { phoneSeal } from "./phone-seal";
import { createPhoneVault, type VaultDir } from "./phone-vault";
import { expoSecureStore } from "./secure-store";
import type { CacheFile } from "./todos-offline";

// One cache per machine: a machine's todos and queue never mix with another's.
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

const dir: VaultDir = {
  async list() {
    return new Directory(Paths.document).list().map((entry) => entry.name);
  },
  async read(name) {
    const file = new File(Paths.document, name);
    return file.exists ? file.text() : undefined;
  },
  async write(name, text) {
    new File(Paths.document, name).write(text);
  },
  async remove(name) {
    const file = new File(Paths.document, name);
    if (file.exists) file.delete();
  },
};

export const phoneVault = createPhoneVault({
  dir,
  secrets: expoSecureStore,
  seal: phoneSeal,
  plain: (machineId) => {
    const name = `todos-cache-${encodeURIComponent(machineId)}.json`;
    return { read: () => dir.read(name), remove: () => dir.remove(name) };
  },
  now: Date.now,
});

export function todosCacheFor(machineId: string): CacheFile {
  removeLegacy();
  return phoneVault.cacheFor(machineId);
}
