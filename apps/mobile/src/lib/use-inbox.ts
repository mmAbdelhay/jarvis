import { useEffect, useMemo, useState } from "react";
import { type InboxView, inboxStoreFor } from "./inbox-store";
import { useRpcClient } from "./rpc-context";

/** The shared Inbox view (its `count` is the badge). */
export function useInbox(): InboxView & {
  refresh(): void;
  dismissCall(key: string): Promise<boolean>;
  readActivity(id: string): Promise<boolean>;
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
    readActivity: store.readActivity,
    readAllActivity: store.readAllActivity,
  };
}
