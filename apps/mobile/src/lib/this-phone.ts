// "This phone": the Jarvis daemon in the phone's own Linux, held like any other machine. Its id
// is its address, so every place that has a machine id can tell it from a laptop.

import { PHONE_HOST, PHONE_PORT } from "./jarvis-phone";
import { type MachineId, machineIdOf } from "./machine-index";

export const THIS_PHONE_ID: MachineId = machineIdOf({ host: PHONE_HOST, port: PHONE_PORT });

/** What it is named to the daemon, which lists it among its paired devices. */
export const THIS_PHONE_DEVICE_NAME = "Jarvis app";

export function isThisPhone(id: MachineId | null | undefined): boolean {
  return id === THIS_PHONE_ID;
}
