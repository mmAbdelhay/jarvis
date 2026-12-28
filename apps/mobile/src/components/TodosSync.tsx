import { useEffect } from "react";
import type { MachineId } from "@/lib/machine-index";
import { loadScreenMachine } from "@/lib/machine-store-instance";
import type { RpcClient } from "@/lib/rpc-client";
import { trackContact } from "@/lib/offline-grace";
import { phoneVault } from "@/lib/todos-cache-file";
import { setTodosDeviceReader, startTodosSync } from "@/lib/todos-shared";

setTodosDeviceReader(async (id) => (await loadScreenMachine(id))?.credential.deviceId);

/** Syncs this machine's offline Todos queue on every reconnect, on any screen. */
export function TodosSync(props: { client: RpcClient; machineId: MachineId | null }) {
  const { client, machineId } = props;
  useEffect(() => startTodosSync(client, machineId), [client, machineId]);
  useEffect(() => trackContact(client, machineId, phoneVault.grace), [client, machineId]);
  return null;
}
