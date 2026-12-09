import { useContext, useEffect, useState } from "react";
import { photoStoreFor } from "./photo-store";
import { RpcContext } from "./rpc-context";

/** A contact's photo as a data: URL, or undefined while loading, failed, or outside a machine. */
export function usePhoto(login: string): string | undefined {
  const client = useContext(RpcContext)?.client;
  const [, bump] = useState(0);
  useEffect(() => {
    if (client === undefined) return;
    return photoStoreFor(client).subscribe(() => bump((n) => n + 1));
  }, [client]);
  return client === undefined ? undefined : photoStoreFor(client).get(login);
}
