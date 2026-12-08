import { describe, expect, it } from "vitest";
import { connectedModeGate } from "./connected-mode-gate";
import type { MachineId } from "./machine-index";

const base = { phase: "on", connected: true, keepConnected: true, platform: "android" } as const;
const id = "m1" as MachineId;

describe("connectedModeGate", () => {
  it("starts nothing without a pairing, even with notifications on in connected mode", () => {
    expect(connectedModeGate({ ...base, machineId: null })).toEqual({ on: false, service: false });
  });
  it("runs the notifier and the service once a machine is paired", () => {
    expect(connectedModeGate({ ...base, machineId: id })).toEqual({ on: true, service: true });
  });
  it("keeps the service off when 'stay connected' is off or the platform is not Android", () => {
    expect(connectedModeGate({ ...base, machineId: id, keepConnected: false })).toEqual({
      on: true,
      service: false,
    });
    expect(connectedModeGate({ ...base, machineId: id, platform: "ios" }).service).toBe(false);
  });
  it("stays off when notifications are off or not in connected mode", () => {
    expect(connectedModeGate({ ...base, phase: "off", machineId: id }).on).toBe(false);
    expect(connectedModeGate({ ...base, connected: false, machineId: id }).on).toBe(false);
  });
});
