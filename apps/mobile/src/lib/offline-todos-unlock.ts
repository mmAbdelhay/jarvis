// The in-memory "offline todos unlocked" flag: set only after the device-owner
// check passes on the lock screen, never persisted, cleared when the client
// reaches "open" or the app leaves the foreground. unlock-screen.ts decides
// which paths it lets through; it never touches the laptop's own lock.
import type { ClientState } from "./rpc-client";

export type OfflineTodosUnlock = {
  get(): boolean;
  unlock(): void;
  clear(): void;
  subscribe(cb: (unlocked: boolean) => void): () => void;
  connectionChanged(state: ClientState): void;
  /** React Native's AppState: anything but "active" clears it. */
  appStateChanged(next: string): void;
};

export function createOfflineTodosUnlock(): OfflineTodosUnlock {
  let unlocked = false;
  const listeners = new Set<(unlocked: boolean) => void>();
  function set(next: boolean): void {
    if (unlocked === next) return;
    unlocked = next;
    for (const cb of [...listeners]) cb(next);
  }
  return {
    get: () => unlocked,
    unlock: () => set(true),
    clear: () => set(false),
    subscribe(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    connectionChanged(state) {
      if (state === "open") set(false);
    },
    appStateChanged(next) {
      if (next !== "active") set(false);
    },
  };
}

export const offlineTodosUnlock = createOfflineTodosUnlock();

/** Re-reads the flag, then follows it: a reader that mounted before an older
 *  tree's cleanup cleared the flag never keeps a stale `true`. */
export function subscribeSynced(
  flag: Pick<OfflineTodosUnlock, "get" | "subscribe">,
  cb: (unlocked: boolean) => void,
): () => void {
  cb(flag.get());
  return flag.subscribe(cb);
}

/** The lock screen's "Open offline todos" button: only without a connection,
 *  with something cached, on a phone that can run the device-owner check, and
 *  within the offline grace (offline-grace.ts). */
export function offlineTodosUnlockAllowed(input: {
  state: ClientState;
  hasCache: boolean;
  deviceCheckAvailable: boolean;
  graceOpen: boolean;
}): boolean {
  return input.state !== "open" && input.hasCache && input.deviceCheckAvailable && input.graceOpen;
}
