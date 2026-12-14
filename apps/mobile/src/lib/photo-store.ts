// Contact photos for the phone's one Avatar component. They come from the laptop's cache over
// the bridge (`collab:photo`), never from GitHub directly. The phone keeps them in memory per
// client: each entry holds the photo and the laptop's revision of it; after REVALIDATE_MS the
// next use asks again with that revision, and the laptop answers with just the revision while
// the photo is unchanged (cheap) or the new photo when it changed. A failed or absent photo is
// remembered briefly so a list of initials does not re-ask on every render.
import type { RpcClient } from "./rpc-client";

export const REVALIDATE_MS = 10 * 60_000;
export const RETRY_MS = 2 * 60_000;
export const MAX_ENTRIES = 200;
/** A data: URL of an image the laptop checked (its own cap is 256 KB). */
const DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const REV = /^[0-9a-f]{1,32}$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

export type PhotoStore = {
  /** The cached photo (a data: URL) for a login, asking the laptop when it is missing or stale. */
  get(login: string): string | undefined;
  subscribe(listener: () => void): () => void;
};

type Entry = { data?: string; rev?: string; checkedAt: number; failed?: true };

export function createPhotoStore(deps: {
  client: Pick<RpcClient, "call">;
  now?: () => number;
}): PhotoStore {
  const now = deps.now ?? Date.now;
  const entries = new Map<string, Entry>();
  const inFlight = new Set<string>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) l();
  };

  async function load(key: string, login: string): Promise<void> {
    inFlight.add(key);
    const held = entries.get(key);
    try {
      const r = await deps.client.call(
        "collab:photo",
        [
          {
            login,
            ...(held?.rev === undefined ? {} : { have: held.rev }),
            // A retry after a miss: the laptop may skip its own failure backoff for it.
            ...(held?.failed === true ? { force: true } : {}),
          },
        ],
        { whenNotOpen: "reject" },
      );
      const v = r.ok ? r.value : undefined;
      const rec = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;
      const rev = typeof rec?.rev === "string" && REV.test(rec.rev) ? rec.rev : undefined;
      if (rev === undefined) {
        entries.set(key, {
          ...(held?.data === undefined ? {} : { data: held.data }),
          checkedAt: now(),
          failed: true,
        });
      } else if (typeof rec?.data === "string" && DATA_URL.test(rec.data)) {
        if (entries.size >= MAX_ENTRIES) {
          const oldest = entries.keys().next().value;
          if (oldest !== undefined) entries.delete(oldest);
        }
        entries.set(key, { data: rec.data, rev, checkedAt: now() });
      } else if (held?.data !== undefined && held.rev === rev) {
        // Unchanged on the laptop: keep ours.
        entries.set(key, { ...held, checkedAt: now() });
      } else {
        entries.set(key, { checkedAt: now(), failed: true });
      }
    } catch {
      entries.set(key, {
        ...(held?.data === undefined ? {} : { data: held.data }),
        checkedAt: now(),
        failed: true,
      });
    } finally {
      inFlight.delete(key);
    }
    notify();
  }

  return {
    get(login) {
      if (!LOGIN.test(login)) return undefined;
      const key = login.toLowerCase();
      const held = entries.get(key);
      const age = held === undefined ? Number.POSITIVE_INFINITY : now() - held.checkedAt;
      const stale = held === undefined || age > (held.failed === true ? RETRY_MS : REVALIDATE_MS);
      if (stale && !inFlight.has(key)) void load(key, login);
      return held?.data;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const stores = new WeakMap<object, PhotoStore>();
export function photoStoreFor(client: RpcClient): PhotoStore {
  let store = stores.get(client);
  if (store === undefined) {
    store = createPhotoStore({ client });
    stores.set(client, store);
  }
  return store;
}
