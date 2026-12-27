import { useEffect } from "react";
import type { MachineId } from "@/lib/machine-index";
import type { RpcClient } from "@/lib/rpc-client";
import { isThisPhone } from "@/lib/this-phone";
import { useTransfers } from "@/lib/transfers-context";

/** Brings secrets and People up to date whenever the machine on screen connects, without ever prompting. */
export function SecretsSync(props: { client: RpcClient; machineId: MachineId | null }) {
  const { client, machineId } = props;
  const transfers = useTransfers();
  useEffect(() => {
    if (transfers === undefined || machineId === null) return;
    const sync = () => {
      const laptopId = isThisPhone(machineId) ? undefined : machineId;
      void transfers.syncSecrets(laptopId);
      void transfers.syncPeople(laptopId);
    };
    if (client.state() === "open") sync();
    return client.onState((state) => {
      if (state === "open") sync();
    });
  }, [transfers, client, machineId]);
  return null;
}
