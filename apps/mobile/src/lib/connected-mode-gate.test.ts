import { describe, expect, it } from "vitest";
import {
  appStateFlags,
  bootPolicy,
  connectedModeGate,
  foregroundSink,
} from "./connected-mode-gate";
import type { MachineId } from "./machine-index";

const base = {
  phase: "on",
  connected: true,
  push: false,
  keepConnected: true,
  platform: "android",
} as const;
const id = "m1" as MachineId;

describe("connectedModeGate", () => {
  it("starts nothing without a pairing, even with notifications on in connected mode", () => {
    expect(connectedModeGate({ ...base, machineId: null })).toEqual({
      on: false,
      service: false,
      notify: "always",
    });
  });
  it("runs the notifier and the service once a machine is paired", () => {
    expect(connectedModeGate({ ...base, machineId: id })).toEqual({
      on: true,
      service: true,
      notify: "always",
    });
  });
  it("keeps the service off when 'stay connected' is off or the platform is not Android", () => {
    expect(connectedModeGate({ ...base, machineId: id, keepConnected: false })).toEqual({
      on: true,
      service: false,
      notify: "always",
    });
    expect(connectedModeGate({ ...base, machineId: id, platform: "ios" }).service).toBe(false);
  });
  it("stays off when notifications are off or not in connected mode", () => {
    expect(connectedModeGate({ ...base, phase: "off", machineId: id }).on).toBe(false);
    expect(connectedModeGate({ ...base, connected: false, machineId: id }).on).toBe(false);
  });
});

describe("connectedModeGate with push", () => {
  it("push keeps live updates but notifies only in the foreground", () => {
    expect(
      connectedModeGate({
        phase: "on",
        connected: false,
        push: true,
        machineId: id,
        keepConnected: false,
        platform: "android",
      }),
    ).toEqual({ on: true, service: false, notify: "foreground" });
  });
  it("connected mode without push notifies always", () => {
    expect(connectedModeGate({ ...base, push: false, machineId: id }).notify).toBe("always");
  });
});

describe("appStateFlags", () => {
  it("background clears the native live flag, and only the owner's open feed counts", () => {
    expect(appStateFlags(false, true, true, "/chat", "c1")).toEqual([false, null]);
    expect(appStateFlags(true, true, true, "/chat", "c1")).toEqual([true, "c1"]);
    expect(appStateFlags(true, true, true, "/thread", "c1")).toEqual([true, "c1"]);
    expect(appStateFlags(true, true, true, "/inbox", "c1")).toEqual([true, null]);
    expect(appStateFlags(true, true, true, "/chat", undefined)).toEqual([true, null]);
    expect(appStateFlags(true, false, true, "/chat", "c1")).toEqual([false, null]);
    expect(appStateFlags(true, true, false, "/chat", "c1")).toEqual([false, null]);
  });
});

describe("foregroundSink", () => {
  it("drops show and showCall in the background but always passes cancels", async () => {
    const calls: string[] = [];
    const inner = {
      show: async () => void calls.push("show"),
      cancel: async () => void calls.push("cancel"),
      showCall: async () => void calls.push("showCall"),
      cancelCall: async () => void calls.push("cancelCall"),
    };
    let active = false;
    const sink = foregroundSink(inner as never, () => active);
    await sink.show({} as never);
    await sink.showCall({} as never);
    await sink.cancel("x");
    await sink.cancelCall("y");
    active = true;
    await sink.show({} as never);
    expect(calls).toEqual(["cancel", "cancelCall", "show"]);
  });
});

describe("bootPolicy", () => {
  it("boot note only in connected mode with the service on", () => {
    expect(bootPolicy({ service: true, push: false })).toBe(true);
    expect(bootPolicy({ service: true, push: true })).toBe(false);
    expect(bootPolicy({ service: false, push: false })).toBe(false);
  });
});
