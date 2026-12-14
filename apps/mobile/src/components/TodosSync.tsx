import { useEffect } from "react";
import type { MachineId } from "@/lib/machine-index";
import type { RpcClient } from "@/lib/rpc-client";
import { startTodosSync } from "@/lib/todos-shared";

/** Syncs this machine's offline Todos queue on every reconnect, on any screen. */
export function TodosSync(props: { client: RpcClient; machineId: MachineId | null }) {
  const { client, machineId } = props;
  useEffect(() => startTodosSync(client, machineId), [client, machineId]);
  return null;
}
