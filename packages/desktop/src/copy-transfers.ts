// The temporary files behind copy:* and sessionCopy:*: what one core offers for
// reading in chunks, and what it is receiving. Private, few, and short-lived.
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, mkdirSync, rmSync } from "node:fs";
import { chmod, open, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { COPY_CHUNK_BYTES, type CopyChunk } from "@jarvis/wire";

export type TransferKind = "project" | "session";

export const MAX_OFFERS = 4;
export const MAX_INCOMING = 4;
/** Results kept for a finish that is asked again. */
export const MAX_FINISHED = 16;
export const TRANSFER_TTL_MS = 3_600_000;

type Entry = {
  owner: string;
  kind: TransferKind;
  path: string;
  size: number;
  sha256: string;
  at: number;
};
type Incoming<M> = Entry & { meta: M; received: number; busy: Promise<unknown> };
type Finished = Pick<Entry, "owner" | "kind" | "at"> & { result: Promise<unknown> };

export type Transfers = ReturnType<typeof createTransfers>;

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export function createTransfers(options: { dir: string; now?: () => number }) {
  const now = options.now ?? Date.now;
  const offers = new Map<string, Entry>();
  const incoming = new Map<string, Incoming<unknown>>();
  /** By receive id: being finished (then also in `incoming`), or done. */
  const finished = new Map<string, Finished>();
  let cleared = false;

  function newPath(): string {
    // Whatever an earlier run left has no entry and could never be read.
    if (!cleared) rmSync(options.dir, { recursive: true, force: true });
    cleared = true;
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    return join(options.dir, randomBytes(16).toString("hex"));
  }

  function drop(map: Map<string, Entry>, id: string): void {
    const entry = map.get(id);
    if (entry === undefined) return;
    map.delete(id);
    void rm(entry.path, { force: true }).catch(() => undefined);
  }

  function sweep(): void {
    for (const map of [offers, incoming]) {
      for (const [id, entry] of map) {
        if (now() - entry.at > TRANSFER_TTL_MS && !finished.has(id)) drop(map, id);
      }
    }
    for (const [id, entry] of finished) {
      if (now() - entry.at > TRANSFER_TTL_MS && !incoming.has(id)) finished.delete(id);
    }
  }
  setInterval(sweep, TRANSFER_TTL_MS / 4).unref();

  /** Room for one more: the least recently used goes, so an app that never
   *  closes cannot block the next copy. */
  function makeRoom(map: Map<string, Entry>, max: number): void {
    sweep();
    while (map.size >= max) {
      const idle = [...map].filter(([id]) => !finished.has(id));
      const oldest = idle.sort(([, a], [, b]) => a.at - b.at)[0];
      if (oldest === undefined) return;
      drop(map, oldest[0]);
    }
  }

  function own<E extends Entry>(
    map: Map<string, E>,
    owner: string,
    kind: TransferKind,
    id: unknown,
  ): E | undefined {
    sweep();
    const entry = typeof id === "string" ? map.get(id) : undefined;
    if (entry === undefined || entry.owner !== owner || entry.kind !== kind) return undefined;
    entry.at = now();
    return entry;
  }

  return {
    newPath,

    /** Offers the file at `path`; undefined (and deleted) when it is over `max`. */
    async publish(owner: string, kind: TransferKind, path: string, max: number) {
      await chmod(path, 0o600);
      const { size } = await stat(path);
      if (size > max) {
        await rm(path, { force: true });
        return undefined;
      }
      const sha256 = await sha256Of(path);
      makeRoom(offers, MAX_OFFERS);
      const offerId = randomBytes(16).toString("hex");
      offers.set(offerId, { owner, kind, path, size, sha256, at: now() });
      return { offerId, size, sha256 };
    },

    async read(
      owner: string,
      kind: TransferKind,
      id: unknown,
      offset: number,
    ): Promise<CopyChunk | undefined> {
      const entry = own(offers, owner, kind, id);
      if (entry === undefined || offset > entry.size) return undefined;
      const file = await open(entry.path, "r");
      try {
        const buffer = Buffer.alloc(Math.min(COPY_CHUNK_BYTES, entry.size - offset));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
        return {
          data: buffer.subarray(0, bytesRead).toString("base64"),
          offset,
          done: offset + bytesRead >= entry.size,
        };
      } finally {
        await file.close();
      }
    },

    close(owner: string, kind: TransferKind, id: unknown): void {
      if (own(offers, owner, kind, id) !== undefined) drop(offers, id as string);
    },

    /** The same file from the same device carries on where it stopped. */
    async begin<M>(
      owner: string,
      kind: TransferKind,
      file: { size: number; sha256: string },
      meta: M,
      sameAs: (other: M) => boolean,
    ): Promise<{ receiveId: string; received: number }> {
      sweep();
      for (const [id, entry] of incoming) {
        if (
          entry.owner === owner &&
          entry.kind === kind &&
          entry.size === file.size &&
          entry.sha256 === file.sha256 &&
          sameAs(entry.meta as M)
        ) {
          Object.assign(entry, { meta, at: now() });
          return { receiveId: id, received: entry.received };
        }
      }
      makeRoom(incoming, MAX_INCOMING);
      const receiveId = randomBytes(16).toString("hex");
      const path = newPath();
      await writeFile(path, "", { mode: 0o600 });
      const entry = { owner, kind, path, ...file, meta, received: 0, at: now() };
      incoming.set(receiveId, { ...entry, busy: Promise.resolve() });
      return { receiveId, received: 0 };
    },

    /** Appends only at the end, so a repeated or early chunk changes nothing;
     *  the answer says where to go on from. */
    async append(
      owner: string,
      kind: TransferKind,
      id: unknown,
      offset: number,
      data: Buffer,
    ): Promise<{ received: number } | "too-large" | undefined> {
      const entry = own(incoming, owner, kind, id);
      if (entry === undefined) return undefined;
      const write = entry.busy.then(async () => {
        if (offset !== entry.received) return { received: entry.received };
        if (entry.received + data.length > entry.size) return "too-large" as const;
        const file = await open(entry.path, "r+");
        try {
          await file.write(data, 0, data.length, entry.received);
        } finally {
          await file.close();
        }
        entry.received += data.length;
        return { received: entry.received };
      });
      entry.busy = write.catch(() => undefined);
      return write;
    },

    /**
     * Checks the whole file and hands it to `work`, once: asked again, during or
     * after it, the answer is the first one's. Only "incomplete" is not kept, as
     * that transfer goes on. A wrong hash throws the file away.
     */
    async finish<M, T>(
      owner: string,
      kind: TransferKind,
      id: unknown,
      check: (meta: M) => void,
      work: (file: { path: string; size: number; meta: M }) => Promise<T>,
    ): Promise<T | "incomplete" | "bad-hash" | undefined> {
      type Result = Promise<T | "incomplete" | "bad-hash">;
      const entry = own(incoming, owner, kind, id);
      const key = id as string;
      const before = finished.get(key);
      if (before?.owner === owner && before.kind === kind) {
        before.at = now();
        return before.result as Result;
      }
      if (entry === undefined) return undefined;
      check(entry.meta as M);
      const result = (async (): Result => {
        await entry.busy;
        if (entry.received !== entry.size) {
          finished.delete(key);
          return "incomplete";
        }
        try {
          if (entry.size > 0 && (await sha256Of(entry.path)) !== entry.sha256) return "bad-hash";
          return await work({ path: entry.path, size: entry.size, meta: entry.meta as M });
        } finally {
          drop(incoming, key);
        }
      })();
      finished.set(key, { owner, kind, at: now(), result });
      const done = [...finished].filter(([other]) => !incoming.has(other));
      for (const [other] of done.sort(([, a], [, b]) => b.at - a.at).slice(MAX_FINISHED)) {
        finished.delete(other);
      }
      return result;
    },

    cancel(owner: string, kind: TransferKind, id: unknown): void {
      // One that is being finished keeps its file until it is.
      if (own(incoming, owner, kind, id) !== undefined && !finished.has(id as string)) {
        drop(incoming, id as string);
      }
    },
  };
}
