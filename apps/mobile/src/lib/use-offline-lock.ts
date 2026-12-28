import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { type OfflineLock, watchOfflineLock } from "./offline-lock";
import { useMachineId, useRpcClient } from "./rpc-context";
import { isThisPhone } from "./this-phone";
import { phoneVault } from "./todos-cache-file";

export function useOfflineLock(): OfflineLock {
  const client = useRpcClient();
  const machineId = useMachineId();
  // This phone is its own computer: nothing there can remove it from afar.
  const id = machineId !== null && isThisPhone(machineId) ? null : machineId;
  const [lock, setLock] = useState<OfflineLock>(() =>
    id === null || client.state() === "open" ? "open" : "checking",
  );
  // Back from the background: asked at once, not at the next tick.
  const [resumed, setResumed] = useState(0);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") setResumed((n) => n + 1);
    });
    return () => subscription.remove();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `resumed` restarts the watch
  useEffect(() => watchOfflineLock(client, id, phoneVault.grace, setLock), [client, id, resumed]);
  return lock;
}
