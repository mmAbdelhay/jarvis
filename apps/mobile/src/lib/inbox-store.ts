// The Inbox badge's one data source: the People tab badge and the Inbox header read the same
// `inboxCount` from one store per RpcClient (like top-bar-store). It reads the connect
// requests, work cards, live-session invitations and call history, and follows each one's
// push. The view stays cached after the last reader leaves.

import { parseCallStatus, type CallHistoryRow } from "./call-store";
import { parseCoeditStatus } from "./coedit-store";
import { parseRequests } from "./collab-store";
import { inboxCount, type InboxSources } from "./inbox-model";
import type { RpcClient } from "./rpc-client";
import { parseSnapshot } from "./work-store";

export type InboxView = InboxSources & { history: CallHistoryRow[]; count: number };

export type InboxStore = {
  get(): InboxView;
  subscribe(listener: (view: InboxView) => void): () => void;
  /** Re-reads every source (the Inbox screen calls it on focus). */
  refresh(): void;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const CHANNELS = ["collab:update", "work:update", "coedit:update", "call:event"] as const;

export function createInboxStore(deps: { client: RpcClient }): InboxStore {
  const listeners = new Set<(view: InboxView) => void>();
  let view: InboxView = { requests: [], cards: [], invitations: [], history: [], count: 0 };
  let teardown: (() => void) | undefined;

  function setView(patch: Partial<InboxSources & { history: CallHistoryRow[] }>): void {
    const next = { ...view, ...patch };
    view = { ...next, count: inboxCount(next) };
    for (const listener of [...listeners]) listener(view);
  }

  async function read(channel: string, apply: (value: unknown) => void): Promise<void> {
    const result = await deps.client.call(channel, [], { whenNotOpen: "reject" });
    if (result.ok && teardown !== undefined) apply(result.value);
  }

  const readRequests = () =>
    read("collab:requests", (v) => {
      const requests = parseRequests(v);
      if (requests) setView({ requests });
    });
  const readCards = () =>
    read("work:cards", (v) => {
      const snap = parseSnapshot(v);
      if (snap) setView({ cards: snap.cards });
    });
  const readCoedit = () =>
    read("coedit:status", (v) => {
      const status = parseCoeditStatus(v);
      if (status) setView({ invitations: status.invitations });
    });
  const readCalls = () =>
    read("call:status", (v) => {
      const status = parseCallStatus(v);
      if (status) setView({ history: status.history });
    });

  function refresh(): void {
    if (teardown === undefined) return;
    void readRequests();
    void readCards();
    void readCoedit();
    void readCalls();
  }

  function start(): () => void {
    const offs = [
      deps.client.onPush("collab:update", (payload) => {
        if (!isRecord(payload) || !("requests" in payload)) return;
        const requests = parseRequests(payload.requests);
        if (requests) setView({ requests });
      }),
      deps.client.onPush("work:update", (payload) => {
        const snap = parseSnapshot(payload);
        if (snap) setView({ cards: snap.cards });
      }),
      deps.client.onPush("coedit:update", (payload) => {
        const status = parseCoeditStatus(payload);
        if (status) setView({ invitations: status.invitations });
      }),
      deps.client.onPush("call:event", (payload) => {
        if (isRecord(payload) && payload.type === "ended") void readCalls();
      }),
      deps.client.onState((state) => {
        if (state === "open") refresh();
      }),
    ];
    for (const channel of CHANNELS) deps.client.subscribe(channel);
    return () => {
      for (const channel of CHANNELS) deps.client.unsubscribe(channel);
      for (const off of offs) off();
    };
  }

  return {
    get: () => view,
    refresh,
    subscribe(listener) {
      listeners.add(listener);
      if (teardown === undefined) {
        teardown = start();
        refresh();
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

const stores = new WeakMap<RpcClient, InboxStore>();

/** The one inbox store for `client`. */
export function inboxStoreFor(client: RpcClient): InboxStore {
  let store = stores.get(client);
  if (store === undefined) {
    store = createInboxStore({ client });
    stores.set(client, store);
  }
  return store;
}
