// The phone's presence statuses: mine (set from the People tab's avatar) and my contacts'
// (custom status line and Out of office banner for the chat header). One store per RpcClient
// (like inbox-store), kept fresh by `status:update`; it stays cached after the last reader
// leaves. The laptop owns the truth and validates every set.

import type { MessageKey } from "./i18n";
import type { RpcClient } from "./rpc-client";
import {
  type ChosenStatus,
  type ContactStatus,
  liveContactStatus,
  type MyStatusView,
  parseStatusSnapshot,
  type SetStatusInput,
  type StatusSnapshot,
} from "./status-model";

export type StatusView = {
  phase: "loading" | "ready" | "error";
  mine?: MyStatusView;
  /** Keyed by lower-case login. */
  contacts: Record<string, ContactStatus>;
  /** A set is in flight. */
  saving: boolean;
  error?: MessageKey;
};

export type StatusStore = {
  get(): StatusView;
  subscribe(listener: (view: StatusView) => void): () => void;
  refresh(): void;
  /** Applies a status; resolves true when the laptop took it. */
  set(input: SetStatusInput): Promise<boolean>;
  /** Back to Available, no message. */
  reset(): Promise<boolean>;
  /** Quick switch to a status that needs no message (keeps none). */
  choose(status: ChosenStatus): Promise<boolean>;
};

const CHANNEL = "status:update";

export function createStatusStore(deps: { client: RpcClient }): StatusStore {
  const listeners = new Set<(view: StatusView) => void>();
  let view: StatusView = { phase: "loading", contacts: {}, saving: false };
  let teardown: (() => void) | undefined;

  function setView(patch: Partial<StatusView>): void {
    view = { ...view, ...patch };
    for (const l of [...listeners]) l(view);
  }
  function apply(snap: StatusSnapshot): void {
    setView({ phase: "ready", mine: snap.mine, contacts: snap.contacts, error: undefined });
  }

  async function read(): Promise<void> {
    const r = await deps.client.call("status:get", [], { whenNotOpen: "reject" });
    if (teardown === undefined) return;
    const snap = r.ok ? parseStatusSnapshot(r.value) : undefined;
    if (snap !== undefined) apply(snap);
    // An older laptop has no status channel: stay loading-free with an error the screen words.
    else if (view.mine === undefined) setView({ phase: "error", error: "status.err.load" });
  }

  function start(): () => void {
    const off = deps.client.onPush(CHANNEL, (payload) => {
      const snap = parseStatusSnapshot(payload);
      if (snap !== undefined) apply(snap);
    });
    const offState = deps.client.onState((s) => {
      if (s === "open") void read();
    });
    deps.client.subscribe(CHANNEL);
    return () => {
      deps.client.unsubscribe(CHANNEL);
      off();
      offState();
    };
  }

  async function set(input: SetStatusInput | { reset: true }): Promise<boolean> {
    setView({ saving: true, error: undefined });
    const r = await deps.client.call("status:set", [input], { whenNotOpen: "reject" });
    const snap = r.ok ? parseStatusSnapshot(r.value) : undefined;
    if (snap === undefined) {
      setView({ saving: false, error: "status.err.save" });
      return false;
    }
    setView({ saving: false });
    apply(snap);
    return true;
  }

  return {
    get: () => view,
    refresh: () => {
      if (teardown !== undefined) void read();
    },
    set,
    reset: () => set({ reset: true }),
    choose: (status) => set({ status, message: null, until: null, autoReply: null }),
    subscribe(listener) {
      listeners.add(listener);
      if (teardown === undefined) {
        teardown = start();
        void read();
      }
      return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size === 0 && teardown !== undefined) {
          const stop = teardown;
          teardown = undefined;
          stop();
        }
      };
    },
  };
}

const stores = new WeakMap<RpcClient, StatusStore>();
export function statusStoreFor(client: RpcClient): StatusStore {
  let store = stores.get(client);
  if (store === undefined) {
    store = createStatusStore({ client });
    stores.set(client, store);
  }
  return store;
}

/** The contact's current custom status (expired ones dropped), for the chat header / banner. */
export function contactStatusOf(
  view: Pick<StatusView, "contacts">,
  login: string,
  now: number,
): ContactStatus | undefined {
  return liveContactStatus(view.contacts[login.toLowerCase()], now);
}
