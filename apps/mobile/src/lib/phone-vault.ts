// What this phone keeps of each machine: the cache sealed under that machine's
// own at-rest key, the offline grace record, and the wipe of all of it.
//
// A sealed file is two slots written in turn, each stamped with a rising
// number, so a write cut short only ever damages the older one.
//
// Trouble reading storage is "unavailable" and changes nothing. Only a key that
// is really gone, or a file that does not authenticate under it, is unreadable:
// that file is set aside, never written over, and the cache starts empty.

import { openItem, SEAL_KEY_BYTES, type SealContext, type SealDeps, sealItem } from "@jarvis/wire";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import type { MachineId } from "./machine-index";
import { createOfflineGrace, type OfflineGrace } from "./offline-grace";
import type { SecureStore } from "./secure-store";
import type { CacheFile } from "./todos-offline";

export type VaultDir = {
  list(): Promise<string[]>;
  read(name: string): Promise<string | undefined>;
  write(name: string, text: string): Promise<void>;
  remove(name: string): Promise<void>;
};

/** The unsealed cache an earlier build left for a machine. */
export type PlainFile = {
  read(): Promise<string | undefined>;
  remove(): Promise<void>;
};

/** What tells one laptop from another at the same address and port: its
 *  certificate, or for a system-trusted address the name itself. */
export type LaptopRecord = { fingerprint: string; host: string; name?: string };

const laptopOf = (record: LaptopRecord): string =>
  record.fingerprint || (record.name ?? record.host);

export class StorageUnavailableError extends Error {
  constructor() {
    super("phone storage is unavailable");
    this.name = "StorageUnavailableError";
  }
}

export type PhoneVault = {
  cacheFor(id: MachineId): CacheFile;
  grace: OfflineGrace;
  /** Pairings whose data is kept and was not paired again. */
  kept(): Promise<{ id: MachineId; name: string }[]>;
  /** The pairing is going but the data stays: notes which laptop it is of. */
  keepFor(id: MachineId, laptop: LaptopRecord): Promise<void>;
  /** A new pairing at `id`. Data kept for the same laptop is simply used; data
   *  kept for another is set aside, after `drop` has let go of any copy in
   *  memory, so its queue is never sent there. */
  adopt(id: MachineId, laptop: LaptopRecord, drop: () => Promise<void>): Promise<void>;
  /** Before a machine is forgotten, so a wipe the app dies in is finished. */
  markForWipe(id: MachineId): Promise<void>;
  cancelWipe(id: MachineId): Promise<void>;
  /** At start. Never rejects: what fails stays marked. */
  resumeWipes(): Promise<void>;
};

const PURPOSE = "todos-cache";
const SLOTS = ["a", "b"] as const;
type Slot = (typeof SLOTS)[number];
const MARK = /^wipe-(.+)\.pending$/;
const KEPT = /^kept-(.+)\.json$/;

const baseOf = (id: MachineId) => `todos-cache-${encodeURIComponent(id)}`;
const slotName = (id: MachineId, slot: Slot) => `${baseOf(id)}.${slot}.sealed`;
const asideName = (id: MachineId, n: number) => `${baseOf(id)}.aside-${n}.sealed`;
const markName = (id: MachineId) => `wipe-${encodeURIComponent(id)}.pending`;
// The keychain cannot be listed: a file says there is something to delete.
const keptName = (id: MachineId) => `kept-${encodeURIComponent(id)}.json`;
const keyName = (id: MachineId) => `jarvis.m.${id}.atrest`;
const ownerName = (id: MachineId) => `jarvis.m.${id}.owner`;
const contextOf = (id: MachineId, seq: number): SealContext => ({
  purpose: PURPOSE,
  device: id,
  seq,
});

/** Whether `name` is one of this machine's sealed files, set aside or not. */
function isSealedOf(id: MachineId, name: string): boolean {
  const base = `${baseOf(id)}.`;
  return name.startsWith(base) && /^(a|b|aside-\d+)\.sealed$/.test(name.slice(base.length));
}

async function reach<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch {
    throw new StorageUnavailableError();
  }
}

function parseSlot(text: string): { g: number; envelope: Record<string, unknown> } | undefined {
  try {
    const raw = JSON.parse(text) as Record<string, unknown> | null;
    const g = raw?.g;
    if (raw === null || !Number.isSafeInteger(g) || (g as number) < 1) return undefined;
    return { g: g as number, envelope: raw };
  } catch {
    return undefined;
  }
}

export function createPhoneVault(deps: {
  dir: VaultDir;
  secrets: SecureStore;
  seal: SealDeps;
  plain(id: MachineId): PlainFile;
  now(): number;
}): PhoneVault {
  const { dir, secrets, seal } = deps;
  const grace = createOfflineGrace(secrets, deps.now);

  async function readKey(id: MachineId): Promise<Uint8Array | undefined> {
    const text = await reach(() => secrets.get(keyName(id)));
    if (text === undefined || text.length !== SEAL_KEY_BYTES * 2) return undefined;
    try {
      return hexToBytes(text);
    } catch {
      return undefined;
    }
  }

  async function createKey(id: MachineId): Promise<Uint8Array> {
    const key = seal.randomBytes(SEAL_KEY_BYTES);
    await reach(() => secrets.set(keyName(id), bytesToHex(key)));
    return key;
  }

  /** The copy lands before the original goes. */
  async function setAside(id: MachineId, name: string, text: string): Promise<void> {
    await reach(async () => {
      const taken = new Set(await dir.list());
      let n = 1;
      while (taken.has(asideName(id, n))) n += 1;
      await dir.write(asideName(id, n), text);
      await dir.remove(name);
    });
  }

  async function wipe(id: MachineId): Promise<void> {
    let failed = false;
    const attempt = async (task: () => Promise<void>): Promise<void> => {
      try {
        await task();
      } catch {
        failed = true;
      }
    };
    await attempt(() => dir.write(markName(id), ""));
    // The key first: whatever survives of the files can no longer be opened.
    await attempt(() => secrets.delete(keyName(id)));
    await attempt(() => grace.forget(id));
    await attempt(() => secrets.delete(ownerName(id)));
    await attempt(async () => {
      for (const name of await dir.list()) {
        if (isSealedOf(id, name)) await attempt(() => dir.remove(name));
      }
    });
    await attempt(() => deps.plain(id).remove());
    await attempt(() => dir.remove(keptName(id)));
    if (!failed) await attempt(() => dir.remove(markName(id)));
    if (failed) throw new StorageUnavailableError();
  }

  function cacheFor(id: MachineId): CacheFile {
    /** The newest good slot, once a load has succeeded. */
    let newest: { slot: Slot; g: number } | undefined;
    let loaded = false;
    let removed = false;
    let tail: Promise<unknown> = Promise.resolve();
    function enqueue<T>(task: () => Promise<T>): Promise<T> {
      const run = tail.then(task);
      tail = run.catch(() => undefined);
      return run;
    }

    async function load(): Promise<string | undefined> {
      // A wipe still owed comes before anything of this machine is used again.
      if (!loaded && (await reach(() => dir.list())).includes(markName(id))) await wipe(id);
      newest = undefined;
      const found: { slot: Slot; name: string; text: string }[] = [];
      for (const slot of SLOTS) {
        const name = slotName(id, slot);
        const text = await reach(() => dir.read(name));
        if (text !== undefined) found.push({ slot, name, text });
      }
      const key = found.length > 0 ? await readKey(id) : undefined;
      let best: { slot: Slot; g: number; plaintext: string } | undefined;
      const bad: typeof found = [];
      let newer = false;
      for (const file of found) {
        const parsed = parseSlot(file.text);
        if (key === undefined || parsed === undefined) {
          bad.push(file);
          continue;
        }
        const opened = openItem(seal, key, contextOf(id, parsed.g), parsed.envelope);
        if (!opened.ok) {
          if (opened.reason === "unsupported-version") newer = true;
          else bad.push(file);
        } else if (best === undefined || parsed.g > best.g) {
          const plaintext = new TextDecoder().decode(opened.plaintext);
          best = { slot: file.slot, g: parsed.g, plaintext };
        }
      }
      // A later build's file: neither read over nor written over.
      if (newer) throw new StorageUnavailableError();
      for (const file of bad) await setAside(id, file.name, file.text);

      const plain = deps.plain(id);
      const old = await reach(() => plain.read());
      loaded = true;
      if (best !== undefined) {
        newest = { slot: best.slot, g: best.g };
        // Sealed and verified before; only the delete was missed.
        if (old !== undefined) await plain.remove().catch(() => undefined);
        return best.plaintext;
      }
      if (old === undefined) return undefined;
      await migrate(old).catch(() => undefined);
      return old;
    }

    /** The plain file goes only once the sealed copy has been read back. */
    async function migrate(text: string): Promise<void> {
      // Only an earlier build leaves a plain cache, and it was written while
      // signed in: the grace starts here rather than locking it out at once.
      if ((await grace.check(id)) === "locked") await grace.contact(id);
      await save(text);
      const stored = newest && (await dir.read(slotName(id, newest.slot)));
      const parsed = stored === undefined ? undefined : parseSlot(stored);
      const key = await readKey(id);
      if (parsed === undefined || key === undefined) return;
      const opened = openItem(seal, key, contextOf(id, parsed.g), parsed.envelope);
      if (opened.ok && new TextDecoder().decode(opened.plaintext) === text) {
        await deps.plain(id).remove();
      }
    }

    async function save(text: string): Promise<void> {
      let key = await readKey(id);
      if (key === undefined) {
        // Gone since the load: what it sealed is set aside before a new one.
        for (const slot of SLOTS) {
          const name = slotName(id, slot);
          const sealed = await reach(() => dir.read(name));
          if (sealed !== undefined) await setAside(id, name, sealed);
        }
        newest = undefined;
        key = await createKey(id);
      }
      const slot: Slot = newest?.slot === "a" ? "b" : "a";
      const g = (newest?.g ?? 0) + 1;
      const item = sealItem(seal, key, contextOf(id, g), new TextEncoder().encode(text));
      await dir.write(slotName(id, slot), JSON.stringify({ g, ...item }));
      newest = { slot, g };
    }

    return {
      read: () => enqueue(async () => (removed ? undefined : load())),
      write: (text) =>
        enqueue(async () => {
          if (removed) return;
          if (!loaded) await load();
          await save(text);
        }),
      remove: () => {
        removed = true;
        return enqueue(() => wipe(id));
      },
    };
  }

  return {
    cacheFor,
    grace,
    async keepFor(id, laptop) {
      // Reading seals a cache an earlier build left plain.
      await cacheFor(id)
        .read()
        .catch(() => undefined);
      await secrets.set(ownerName(id), laptopOf(laptop));
      if ((await dir.list()).some((name) => isSealedOf(id, name))) {
        await dir.write(keptName(id), JSON.stringify({ name: laptop.name ?? laptop.host }));
      }
    },
    async adopt(id, laptop, drop) {
      const owner = await reach(() => secrets.get(ownerName(id)));
      if (owner === undefined) return;
      if (owner !== laptopOf(laptop)) {
        await drop();
        for (const slot of SLOTS) {
          const name = slotName(id, slot);
          const text = await reach(() => dir.read(name));
          if (text !== undefined) await setAside(id, name, text);
        }
        await reach(() => deps.plain(id).remove());
        await reach(() => grace.forget(id));
      }
      await reach(() => secrets.delete(ownerName(id)));
      await reach(() => dir.remove(keptName(id)));
    },
    async kept() {
      const found: { id: MachineId; name: string }[] = [];
      for (const file of await dir.list()) {
        const encoded = KEPT.exec(file)?.[1];
        if (encoded === undefined) continue;
        const id = decodeURIComponent(encoded);
        let name: unknown;
        try {
          name = (JSON.parse((await dir.read(file)) ?? "") as { name?: unknown }).name;
        } catch {
          name = undefined;
        }
        found.push({ id, name: typeof name === "string" ? name : id });
      }
      return found;
    },
    markForWipe: (id) => dir.write(markName(id), ""),
    cancelWipe: (id) => dir.remove(markName(id)),
    async resumeWipes() {
      let names: string[];
      try {
        names = await dir.list();
      } catch {
        return;
      }
      for (const name of names) {
        const id = MARK.exec(name)?.[1];
        if (id !== undefined) await wipe(decodeURIComponent(id)).catch(() => undefined);
      }
    },
  };
}
