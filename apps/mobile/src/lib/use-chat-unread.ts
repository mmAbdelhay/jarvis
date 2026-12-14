import { useEffect, useMemo, useState } from "react";
import { chatLocal } from "./chat-local-file";
import { type ChatUnreadView, chatUnreadStoreFor } from "./chat-unread-store";
import { useRpcClient } from "./rpc-context";

/** Unread chat messages across the conversations that are not muted (the People tab badge). */
export function useChatUnread(): ChatUnreadView {
  const client = useRpcClient();
  const store = useMemo(() => chatUnreadStoreFor(client, () => chatLocal.get().muted), [client]);
  const [view, setView] = useState<ChatUnreadView>(store.get());
  useEffect(() => {
    const offStore = store.subscribe(setView);
    // The mute list lives in chat-local.json: load it, and follow changes.
    const offLocal = chatLocal.subscribe((local) => store.setMuted(local.muted));
    void chatLocal.load();
    setView(store.get());
    return () => {
      offStore();
      offLocal();
    };
  }, [store]);
  return view;
}
