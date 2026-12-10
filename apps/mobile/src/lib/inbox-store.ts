// The Inbox badge's one data source: the People tab badge and the Inbox header read the same
// `inboxCount` from one store per RpcClient (like top-bar-store). It reads the connect
// requests, work cards, live-session invitations and call history, and follows each one's
// push. The view stays cached after the last reader leaves.

import { parseCallStatus, type CallHistoryRow } from "./call-store";
import { parseCoeditStatus } from "./coedit-store";
import { parseRequests } from "./collab-store";
import { type ActivityEntry, parseActivity } from "./activity-model";
import { inboxCount, type InboxSources } from "./inbox-model";
import type { RpcClient } from "./rpc-client";
import { parseSnapshot } from "./work-store";

export type InboxView = InboxSources & {
  history: CallHistoryRow[];
  /** Missed calls dismissed on any device (`caller:call`). */
  dismissed: string[];
  /** The Activity list (what notified me, newest first) and its unread count. */
  activity: ActivityEntry[];
  activityUnread: number;
  /** What waits for an answer (requests, cards, invitations): the Inbox header's number. */
  waiting: number;
  /** The badge: what waits plus unread activity. */
  count: number;
  /** "loading" until the first read of every source settles; "error" when none could be read. */
  phase: "loading" | "ready" | "error";
};

export type InboxStore = {
  get(): InboxView;
  subscribe(listener: (view: InboxView) => void): () => void;
  /** Re-reads every source (the Inbox screen calls it on focus). */
  refresh(): void;
  /** Dismisses a missed call (off the Inbox on every device; it stays in the call history). */
  dismissCall(key: string): Promise<boolean>;
  /** Reads one Activity line (on every device); false when the laptop did not take it. */
  readActivity(id: string): Promise<boolean>;
  readAllActivity(): Promise<boolean>;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const CHANNELS = [
  "collab:update",
  "work:update",
  "coedit:update",
  "call:event",
  "collab:activityUpdate",
] as const;

/** setTimeout's longest delay; a later expiry is re-checked when this one fires. */
const MAX_DELAY = 2_147_483_647;

export function createInboxStore(deps: { client: RpcClient; now?: () => number }): InboxStore {
  const now = deps.now ?? Date.now;
  const listeners = new Set<(view: InboxView) => void>();
  let view: InboxView = {
    requests: [],
    cards: [],
    invitations: [],
    history: [],
    dismissed: [],
    activity: [],
    activityUnread: 0,
    waiting: 0,
    count: 0,
    phase: "loading",
  };
  let teardown: (() => void) | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function setView(
    patch: Partial<
      InboxSources & {
        history: CallHistoryRow[];
        dismissed: string[];
        activity: ActivityEntry[];
        activityUnread: number;
        phase: InboxView["phase"];
      }
    >,
  ): void {
    const next = { ...view, ...patch };
    const at = now();
    const waiting = inboxCount(next, at);
    view = { ...next, waiting, count: waiting + next.activityUnread };
    // Recount when the next open invitation expires (it drops out of the count).
    if (expiry !== undefined) clearTimeout(expiry);
    expiry = undefined;
    const soonest = Math.min(...next.invitations.map((i) => i.expiresAt).filter((e) => e > at));
    if (Number.isFinite(soonest) && teardown !== undefined) {
      expiry = setTimeout(() => setView({}), Math.min(soonest - at + 1, MAX_DELAY));
    }
    for (const listener of [...listeners]) listener(view);
  }

  /** True when the source answered. */
  async function read(channel: string, apply: (value: unknown) => void): Promise<boolean> {
    const result = await deps.client.call(channel, [], { whenNotOpen: "reject" });
    if (result.ok && teardown !== undefined) apply(result.value);
    return result.ok;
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
  const readDismissed = () =>
    read("inbox:dismissedCalls", (v) => {
      if (Array.isArray(v)) {
        setView({ dismissed: v.filter((x): x is string => typeof x === "string").slice(-300) });
      }
    });

  const readActivityList = () =>
    read("collab:activity", (v) => {
      const parsed = parseActivity(v);
      if (parsed) setView({ activity: parsed.entries, activityUnread: parsed.unread });
    });

  function refresh(): void {
    if (teardown === undefined) return;
    void Promise.all([
      readRequests(),
      readCards(),
      readCoedit(),
      readCalls(),
      readDismissed(),
      readActivityList(),
    ]).then((answers) => {
      if (teardown === undefined) return;
      // "error" only when nothing answered and nothing was ever loaded: a later failed
      // refresh keeps what the screen already shows.
      if (answers.some(Boolean)) setView({ phase: "ready" });
      else if (view.phase === "loading") setView({ phase: "error" });
    });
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
        if (isRecord(payload) && payload.type === "history") {
          void readCalls();
          void readDismissed();
        }
      }),
      deps.client.onPush("collab:activityUpdate", (payload) => {
        if (!isRecord(payload) || typeof payload["unread"] !== "number") return;
        setView({ activityUnread: Math.max(0, Math.floor(payload["unread"])) });
        void readActivityList();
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
    async dismissCall(key) {
      const result = await deps.client.call("inbox:dismissCall", [{ key }], {
        whenNotOpen: "reject",
      });
      if (!result.ok || !Array.isArray(result.value)) return false;
      setView({ dismissed: result.value.filter((x): x is string => typeof x === "string") });
      return true;
    },
    async readActivity(id) {
      const result = await deps.client.call("collab:activityRead", [{ id }], {
        whenNotOpen: "reject",
      });
      if (!result.ok) return false;
      const activity = view.activity.map((e) => (e.id === id ? { ...e, read: true } : e));
      setView({ activity, activityUnread: activity.filter((e) => !e.read).length });
      return true;
    },
    async readAllActivity() {
      const result = await deps.client.call("collab:activityRead", [{ all: true }], {
        whenNotOpen: "reject",
      });
      if (!result.ok) return false;
      setView({ activity: view.activity.map((e) => ({ ...e, read: true })), activityUnread: 0 });
      return true;
    },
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
          if (expiry !== undefined) clearTimeout(expiry);
          expiry = undefined;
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
