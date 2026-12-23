// The Inbox badge's one data source: the People tab badge and the Inbox header read the same
// `inboxCount` from one store per RpcClient (like top-bar-store). It reads the connect
// requests, work cards, live-session invitations and call history, and follows each one's
// push. The view stays cached after the last reader leaves.

import { parsePushRequest, type PushRequest } from "./chat-store";
import { pushResultOf, type PushResult } from "./pr-model";
import { parseCallStatus, type CallHistoryRow } from "./call-store";
import { parseCoeditStatus } from "./coedit-store";
import { parseRequests } from "./collab-store";
import { type ActivityEntry, type ActivityFilter, parseActivity } from "./activity-model";
import { inboxCount, type InboxSources } from "./inbox-model";
import type { RpcClient } from "./rpc-client";
import { parseSnapshot } from "./work-store";

export type InboxView = InboxSources & {
  /** Waiting fix-room pushes (always present in a view). */
  pushes: readonly PushRequest[];
  /** What became of each request decided here, by push id (kept after it leaves the list). */
  pushResults: Record<string, PushResult>;
  /** The commit each decided request named, kept so its answer line still shows the sha. */
  pushHeads: Record<string, string>;
  history: CallHistoryRow[];
  /** Missed calls dismissed on any device (`caller:call`). */
  dismissed: string[];
  /** Unread Activity lines, and the part no other counter shows (PR turns, missed calls). */
  activityUnread: number;
  activityExtra: number;
  /** Bumped on every Activity push: an open list reads again. */
  activityTick: number;
  /** False when the laptop has no Activity log (an older Jarvis). */
  activitySupported: boolean;
  /** What waits for an answer (requests, cards, invitations): the Inbox header's number. */
  waiting: number;
  /** The badge: what waits plus the unread Activity nothing else counts (a message is already
   *  in the chat unread, a request in `waiting`). */
  count: number;
  /** "loading" until the first read of every source settles; "error" when none could be read. */
  phase: "loading" | "ready" | "error";
};

export type InboxStore = {
  get(): InboxView;
  subscribe(listener: (view: InboxView) => void): () => void;
  /** Re-reads every source (the Inbox screen calls it on focus). */
  refresh(): void;
  /** Push (true) or hold (false) a fix-room request: one tap, Jarvis pushes now. The item
   *  leaves when `fixroom:update` arrives, not before. */
  decidePush(id: string, push: boolean): Promise<PushResult>;
  /** Dismisses a missed call (off the Inbox on every device; it stays in the call history). */
  dismissCall(key: string): Promise<boolean>;
  /** A page of the Activity list; undefined when the laptop did not answer. */
  fetchActivity(input: {
    filter: ActivityFilter;
    limit: number;
    before?: string;
  }): Promise<{ entries: ActivityEntry[]; unread: number } | undefined>;
  /** Reads one Activity line (on every device); false when the laptop did not take it. */
  readActivity(id: string): Promise<boolean>;
  /** Opening a thread reads its lines, even with no unread message (a PR turn). */
  readActivityThread(conv: string, root: string): Promise<boolean>;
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
  "fixroom:update",
] as const;

const RESULTS_KEPT = 50;

/** The waiting requests of a `fixroom:pending` answer or a `fixroom:update` push; undefined when
 *  the payload is not that shape (an older laptop). A malformed entry is dropped. */
export function parsePending(v: unknown): PushRequest[] | undefined {
  const list = isRecord(v) && !Array.isArray(v) ? v.pending : v;
  if (!Array.isArray(list)) return undefined;
  const out: PushRequest[] = [];
  for (const x of list.slice(0, 100)) {
    const r = parsePushRequest(x);
    if (r !== undefined) out.push(r);
  }
  return out;
}

/** setTimeout's longest delay; a later expiry is re-checked when this one fires. */
const MAX_DELAY = 2_147_483_647;

export function createInboxStore(deps: { client: RpcClient; now?: () => number }): InboxStore {
  const now = deps.now ?? Date.now;
  const listeners = new Set<(view: InboxView) => void>();
  let view: InboxView = {
    requests: [],
    cards: [],
    invitations: [],
    pushes: [],
    pushResults: {},
    pushHeads: {},
    history: [],
    dismissed: [],
    activityUnread: 0,
    activityExtra: 0,
    activityTick: 0,
    activitySupported: true,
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
        pushResults: Record<string, PushResult>;
        pushHeads: Record<string, string>;
        activityUnread: number;
        activityExtra: number;
        activityTick: number;
        activitySupported: boolean;
        phase: InboxView["phase"];
      }
    >,
  ): void {
    const next = { ...view, ...patch };
    const at = now();
    const waiting = inboxCount(next, at);
    view = { ...next, waiting, count: waiting + next.activityExtra };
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
  const readPushes = () =>
    read("fixroom:pending", (v) => {
      const pushes = parsePending(v);
      if (pushes) setView({ pushes });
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

  /** The counts only (limit 1): the list itself is read by the Activity screen when it shows. */
  const readActivityCounts = async (): Promise<boolean> => {
    const result = await deps.client.call("collab:activity", [{ limit: 1 }], {
      whenNotOpen: "reject",
    });
    if (teardown === undefined) return result.ok;
    const parsed = result.ok ? parseActivity(result.value) : undefined;
    if (parsed) {
      setView({
        activityUnread: parsed.unread,
        activityExtra: parsed.extra,
        activitySupported: true,
      });
    } else if (!result.ok && view.phase === "loading") setView({ activitySupported: false });
    return result.ok;
  };

  function refresh(): void {
    if (teardown === undefined) return;
    void Promise.all([
      readRequests(),
      readCards(),
      readCoedit(),
      readCalls(),
      readDismissed(),
      readPushes(),
      readActivityCounts(),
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
      deps.client.onPush("fixroom:update", (payload) => {
        const pushes = parsePending(payload);
        if (pushes) setView({ pushes });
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
        const unread = Math.max(0, Math.floor(payload["unread"]));
        const extra =
          typeof payload["extra"] === "number"
            ? Math.min(unread, Math.max(0, Math.floor(payload["extra"])))
            : view.activityExtra;
        setView({
          activityUnread: unread,
          activityExtra: extra,
          activityTick: view.activityTick + 1,
        });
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
    async decidePush(id, push) {
      const set = (r: PushResult): void => {
        const next = { ...view.pushResults };
        delete next[id];
        next[id] = r;
        for (const k of Object.keys(next)) {
          if (Object.keys(next).length <= RESULTS_KEPT) break;
          delete next[k];
        }
        setView({ pushResults: next });
      };
      if (view.pushResults[id] === "busy") return "busy";
      const head = view.pushes.find((p) => p.id === id)?.head;
      if (head !== undefined) setView({ pushHeads: { ...view.pushHeads, [id]: head } });
      set("busy");
      const result = await deps.client.call("fixroom:decidePush", [{ id, push }], {
        whenNotOpen: "reject",
      });
      const outcome = pushResultOf(result.ok ? result.value : undefined, push);
      set(outcome);
      return outcome;
    },
    async dismissCall(key) {
      const result = await deps.client.call("inbox:dismissCall", [{ key }], {
        whenNotOpen: "reject",
      });
      if (!result.ok || !Array.isArray(result.value)) return false;
      setView({ dismissed: result.value.filter((x): x is string => typeof x === "string") });
      return true;
    },
    async fetchActivity(input) {
      const result = await deps.client.call("collab:activity", [input], { whenNotOpen: "reject" });
      const parsed = result.ok ? parseActivity(result.value) : undefined;
      if (!parsed) return undefined;
      setView({
        activityUnread: parsed.unread,
        activityExtra: parsed.extra,
        activitySupported: true,
      });
      return { entries: parsed.entries, unread: parsed.unread };
    },
    async readActivity(id) {
      const result = await deps.client.call("collab:activityRead", [{ id }], {
        whenNotOpen: "reject",
      });
      if (result.ok) await readActivityCounts();
      return result.ok;
    },
    async readActivityThread(conv, root) {
      const result = await deps.client.call("collab:activityRead", [{ conv, thread: root }], {
        whenNotOpen: "reject",
      });
      return result.ok;
    },
    async readAllActivity() {
      const result = await deps.client.call("collab:activityRead", [{ all: true }], {
        whenNotOpen: "reject",
      });
      if (result.ok)
        setView({ activityUnread: 0, activityExtra: 0, activityTick: view.activityTick + 1 });
      return result.ok;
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
