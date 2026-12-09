import type { Presence } from "../src/core/collab-peer.js";

/** How long a presence read is reused before another IPC round trip is made. */
export const PRESENCE_TTL_MS = 10_000;

export type PresenceCache = {
  /** A presence map a push carried: used as is, and counts as a fresh read. */
  note(presence: Presence): void;
  /** Forgets the cache (the sign-in state changed); the next get() reads again. */
  invalidate(): void;
  /** The cached map while it is fresh, else one read (concurrent callers share it). */
  get(): Promise<Presence>;
};

/**
 * Every collab push used to trigger a collabPresence() call, and asking is what makes the daemon
 * dial contacts. A view reads at most once per PRESENCE_TTL_MS and takes the payload of a push
 * that already carries presence.
 */
export function createPresenceCache(
  read: () => Promise<Presence>,
  now: () => number = Date.now,
): PresenceCache {
  let value: Presence | undefined;
  let at = 0;
  let inFlight: Promise<Presence> | undefined;
  return {
    note(presence) {
      value = presence;
      at = now();
    },
    invalidate() {
      value = undefined;
    },
    get() {
      if (value !== undefined && now() - at < PRESENCE_TTL_MS) return Promise.resolve(value);
      inFlight ??= read()
        .then((p) => {
          value = p;
          at = now();
          return p;
        })
        .finally(() => {
          inFlight = undefined;
        });
      return inFlight;
    },
  };
}
