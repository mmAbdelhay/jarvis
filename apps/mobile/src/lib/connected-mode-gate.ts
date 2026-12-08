// Whether connected mode runs its notifier and its "Jarvis is connected" foreground service.
// Both need a real paired machine: the first-launch welcome can switch notifications on before
// anything is paired, and then there is nothing to be connected to.
import type { MachineId } from "./machine-index";

export function connectedModeGate(input: {
  phase: string;
  connected: boolean | undefined;
  machineId: MachineId | null;
  keepConnected: boolean;
  platform: string;
}): { on: boolean; service: boolean } {
  const on = input.phase === "on" && input.connected === true && input.machineId !== null;
  return { on, service: on && input.keepConnected && input.platform === "android" };
}
