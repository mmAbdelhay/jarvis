// The People tab's chat count: unread messages in every conversation (replies in threads
// included), minus the conversations muted on this phone. One store per RpcClient, like the
// Inbox's: it reads `chat:list` and re-reads on every `chat:update` push and on reconnect, even
// while no chat screen is open. The badge adds the Inbox's own count to this one.

import { parseConversations } from "./chat-store";
import type { RpcClient } from "./rpc-client";

export type ChatUnreadView = {
  /** Unread messages outside muted conversations. */
  count: number;
  /** Per-conversation unread, for a screen that wants it. */
  byConv: Record<string, number>;
};

export type ChatUnreadStore = {
  get(): ChatUnreadView;
  subscribe(listener: (view: ChatUnreadView) => void): () => void;
  refresh(): void;
  /** The conversations muted on this phone changed. */
  setMuted(muted: readonly string[]): void;
};

/** Counts unread messages, leaving out `muted` conversations. */
export function countUnread(
  list: readonly { id: string; unread: number }[],
  muted: readonly string[],
): ChatUnreadView {
  const byConv: Record<string, number> = {};
  let count = 0;
  for (const c of list) {
    if (c.unread <= 0) continue;
    byConv[c.id] = c.unread;
    if (!muted.includes(c.id)) count += c.unread;
  }
  return { count, byConv };
}

const REFRESH_DELAY_MS = 150;

export function createChatUnreadStore(deps: {
  client: RpcClient;
  muted?: () => readonly string[];
}): ChatUnreadStore {
  const listeners = new Set<(view: ChatUnreadView) => void>();
  let view: ChatUnreadView = { count: 0, byConv: {} };
  let list: { id: string; unread: number }[] = [];
  let muted: readonly string[] = deps.muted?.() ?? [];
  let teardown: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;

  const publish = (): void => {
    const next = countUnread(list, muted);
    if (next.count === view.count && JSON.stringify(next.byConv) === JSON.stringify(view.byConv)) {
      return;
    }
    view = next;
    for (const l of [...listeners]) l(view);
  };

  function refresh(): void {
    if (teardown === undefined) return;
    const mine = ++seq;
    void deps.client.call("chat:list", [], { whenNotOpen: "reject" }).then((result) => {
      if (mine !== seq || teardown === undefined || !result.ok) return;
      const parsed = parseConversations(result.value);
      if (parsed === undefined) return;
      list = parsed.map((c) => ({ id: c.id, unread: c.unread }));
      publish();
    });
  }

  function start(): () => void {
    const off = deps.client.onPush("chat:update", () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, REFRESH_DELAY_MS);
    });
    const offState = deps.client.onState((state) => {
      if (state === "open") refresh();
    });
    deps.client.subscribe("chat:update");
    return () => {
      clearTimeout(timer);
      deps.client.unsubscribe("chat:update");
      off();
      offState();
    };
  }

  return {
    get: () => view,
    refresh,
    setMuted(next) {
      muted = next;
      publish();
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
          stop();
        }
      };
    },
  };
}

const stores = new WeakMap<RpcClient, ChatUnreadStore>();

/** The one unread store for `client`. */
export function chatUnreadStoreFor(
  client: RpcClient,
  muted?: () => readonly string[],
): ChatUnreadStore {
  let store = stores.get(client);
  if (store === undefined) {
    store = createChatUnreadStore({ client, ...(muted === undefined ? {} : { muted }) });
    stores.set(client, store);
  }
  return store;
}
