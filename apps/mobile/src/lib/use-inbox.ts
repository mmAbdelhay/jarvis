import { useEffect, useMemo, useState } from "react";
import { type InboxStore, type InboxView, inboxStoreFor } from "./inbox-store";
import { useRpcClient } from "./rpc-context";

/** The shared Inbox view (its `count` is the badge). */
export function useInbox(): InboxView & {
  refresh(): void;
  dismissCall(key: string): Promise<boolean>;
  decidePush: InboxStore["decidePush"];
  fetchActivity: InboxStore["fetchActivity"];
  readActivity(id: string): Promise<boolean>;
  readActivityThread(conv: string, root: string): Promise<boolean>;
  readAllActivity(): Promise<boolean>;
} {
  const client = useRpcClient();
  const store = useMemo(() => inboxStoreFor(client), [client]);
  const [view, setView] = useState<InboxView>(store.get());
  useEffect(() => {
    const off = store.subscribe(setView);
    setView(store.get());
    return off;
  }, [store]);
  return {
    ...view,
    refresh: store.refresh,
    dismissCall: store.dismissCall,
    decidePush: store.decidePush,
    fetchActivity: store.fetchActivity,
    readActivity: store.readActivity,
    readActivityThread: store.readActivityThread,
    readAllActivity: store.readAllActivity,
  };
}
