// The two connected-mode switches (Settings → Notifications): "Stay connected in the
// background" and "Show message previews". One in-memory copy that Settings writes and the
// connected-mode host reads, so a switch takes effect at once, without a restart.
import { type PrefsStore, loadPrefs, savePrefs } from "./prefs";

export type ConnectedPrefsValue = { keepConnected: boolean; notificationPreviews: boolean };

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
  let value: ConnectedPrefsValue = { keepConnected: true, notificationPreviews: true };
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
        keepConnected: p.keepConnected !== false,
        notificationPreviews: p.notificationPreviews !== false,
      });
    },
    async set(patch) {
      // Re-read, then write: never clobbers a field another writer owns.
      const current = await loadPrefs(deps.store, deps.localeTag);
      const next = {
        keepConnected: patch.keepConnected ?? current.keepConnected !== false,
        notificationPreviews: patch.notificationPreviews ?? current.notificationPreviews !== false,
      };
      // Only an explicit "off" is stored (prefs.ts): on is the absence of the key.
      const { keepConnected: _k, notificationPreviews: _n, ...rest } = current;
      await savePrefs(deps.store, {
        ...rest,
        ...(next.keepConnected ? {} : { keepConnected: false as const }),
        ...(next.notificationPreviews ? {} : { notificationPreviews: false as const }),
      });
      publish(next);
    },
  };
}
