// What This phone's own todos still have to tell a laptop, for the Sync screen and its row.
import type { OwnTodosWaiting } from "@jarvis/wire";
import { useEffect, useState } from "react";
import { waitingOwnTodos } from "./own-todos-sync";
import { useMachineId, useRpcClient } from "./rpc-context";
import { isThisPhone } from "./this-phone";
import { useTransfers } from "./transfers-context";

export type OwnTodosStatus = OwnTodosWaiting & {
  refused: number;
  /** Whether every laptop was reached and agreed. */
  sync(): Promise<boolean>;
};

/** Undefined on any machine but This phone, and until it has answered. */
export function useOwnTodos(): OwnTodosStatus | undefined {
  const client = useRpcClient();
  const transfers = useTransfers();
  const here = isThisPhone(useMachineId());
  const [waiting, setWaiting] = useState<OwnTodosWaiting>();
  useEffect(() => {
    setWaiting(undefined);
    if (!here || transfers === undefined) return;
    let gone = false;
    const deps = {
      core: async () => client,
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    };
    const load = async () => {
      if (client.state() !== "open") return;
      const next = await waitingOwnTodos(deps);
      if (!gone && next !== undefined) setWaiting(next);
    };
    void load();
    const stops = [
      client.onPush("todos:changed", () => void load()),
      client.onState((state) => {
        if (state === "open") void load();
      }),
      transfers.todos.subscribe(() => void load()),
    ];
    return () => {
      gone = true;
      for (const stop of stops) stop();
    };
  }, [client, transfers, here]);
  if (waiting === undefined || transfers === undefined) return undefined;
  return {
    ...waiting,
    refused: transfers.todos.get().refused,
    sync: () => transfers.syncTodos("asking"),
  };
}
