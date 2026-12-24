// The two connected-mode switches (Settings → Notifications): "Stay connected in the
// background" and "Show message previews". One in-memory copy that Settings writes and the
// connected-mode host reads, so a switch takes effect at once, without a restart.
import { type PrefsStore, loadPrefs, savePrefs } from "./prefs";

/** `keepConnected: undefined` means never chosen. */
export type ConnectedPrefsValue = {
  keepConnected: boolean | undefined;
  notificationPreviews: boolean;
};

/** An explicit choice wins; never chosen reads as on, except when phone push is carrying the
 *  notifications, where the quiet always-on notification is not needed. */
export function effectiveKeepConnected(stored: boolean | undefined, pushActive: boolean): boolean {
  return stored ?? !pushActive;
}

export type ConnectedPrefs = {
  get(): ConnectedPrefsValue;
  subscribe(listener: (value: ConnectedPrefsValue) => void): () => void;
  /** Reads the saved values (call once; the defaults answer until it settles). */
  load(): Promise<void>;
  set(patch: Partial<ConnectedPrefsValue>): Promise<void>;
};

export function createConnectedPrefs(deps: {
  store: PrefsStore;
  localeTag: string;
}): ConnectedPrefs {
  let value: ConnectedPrefsValue = { keepConnected: undefined, notificationPreviews: true };
  const listeners = new Set<(v: ConnectedPrefsValue) => void>();
  const publish = (next: ConnectedPrefsValue) => {
    value = next;
    for (const l of [...listeners]) l(value);
  };
  return {
    get: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async load() {
      const p = await loadPrefs(deps.store, deps.localeTag);
      publish({
        keepConnected: p.keepConnected,
        notificationPreviews: p.notificationPreviews !== false,
      });
    },
    async set(patch) {
      // Re-read, then write: never clobbers a field another writer owns.
      const current = await loadPrefs(deps.store, deps.localeTag);
      const next: ConnectedPrefsValue = {
        keepConnected: "keepConnected" in patch ? patch.keepConnected : current.keepConnected,
        notificationPreviews: patch.notificationPreviews ?? current.notificationPreviews !== false,
      };
      // An explicit true/false is stored (prefs.ts); absence means never chosen.
      const { keepConnected: _k, notificationPreviews: _n, ...rest } = current;
      await savePrefs(deps.store, {
        ...rest,
        ...(next.keepConnected === undefined ? {} : { keepConnected: next.keepConnected }),
        ...(next.notificationPreviews ? {} : { notificationPreviews: false as const }),
      });
      publish(next);
    },
  };
}
