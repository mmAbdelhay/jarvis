import { useEffect, useMemo, useState } from "react";
import { useRpcClient } from "./rpc-context";
import { type StatusStore, type StatusView, contactStatusOf, statusStoreFor } from "./status-store";
import type { ContactStatus } from "./status-model";

/** My status and the contacts' map, live. Also the actions. */
export function useStatus(): StatusView & { store: StatusStore } {
  const client = useRpcClient();
  const store = useMemo(() => statusStoreFor(client), [client]);
  const [view, setView] = useState<StatusView>(store.get());
  useEffect(() => {
    const off = store.subscribe(setView);
    setView(store.get());
    return off;
  }, [store]);
  return { ...view, store };
}

/**
 * A contact's custom status and Out of office, for the chat header and its banner. Undefined
 * when the contact has none (or it has expired). `ooo` of the result is the banner's data:
 * `oooBanner(useContactStatus(login), Date.now())` from status-model.
 */
export function useContactStatus(login: string | undefined): ContactStatus | undefined {
  const view = useStatus();
  return login === undefined ? undefined : contactStatusOf(view, login, Date.now());
}
