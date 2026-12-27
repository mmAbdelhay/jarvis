// The one transfer queue `_layout.tsx` builds, and its state. Undefined wherever the phone cannot
// run Linux.
import { createContext, useContext, useEffect, useState } from "react";
import type { QueueState } from "./transfer-queue";
import type { AppTransfers } from "./transfers-app";

export const TransfersContext = createContext<AppTransfers | undefined>(undefined);

export function useTransfers(): AppTransfers | undefined {
  return useContext(TransfersContext);
}

export function useQueueState(transfers: AppTransfers): QueueState {
  const [state, setState] = useState(transfers.queue.get());
  useEffect(() => {
    setState(transfers.queue.get());
    const unsubscribe = transfers.queue.subscribe(setState);
    void transfers.queue.load();
    return unsubscribe;
  }, [transfers]);
  return state;
}
