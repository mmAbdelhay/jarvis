// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deviceOptions,
  preferDevices,
  readDevicePrefs,
  routeToSpeaker,
  withPreferredDevices,
  writeDevicePrefs,
} from "./call-devices.js";

// A plain in-memory localStorage (this jsdom has none).
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => store.set(k, v),
  removeItem: (k: string) => store.delete(k),
  clear: () => store.clear(),
});
afterEach(() => store.clear());

describe("call devices", () => {
  it("keeps the picked devices, ignoring junk", () => {
    writeDevicePrefs({ mic: "m1", camera: "c1" });
    expect(readDevicePrefs()).toEqual({ mic: "m1", camera: "c1" });
    localStorage.setItem(
      "jarvis.call.devices",
      JSON.stringify({ mic: 5, speaker: "x".repeat(300) }),
    );
    expect(readDevicePrefs()).toEqual({});
  });

  it("asks getUserMedia for the picked devices as ideal, keeping the call window's own constraints", () => {
    const p = { mic: "m1", camera: "c1" };
    expect(preferDevices({ audio: true, video: false }, p)).toEqual({
      audio: { deviceId: { ideal: "m1" } },
      video: false,
    });
    expect(preferDevices({ audio: true, video: { width: { ideal: 1280 } } }, p)).toEqual({
      audio: { deviceId: { ideal: "m1" } },
      video: { width: { ideal: 1280 }, deviceId: { ideal: "c1" } },
    });
    expect(preferDevices({ audio: true }, {})).toEqual({ audio: true });
  });

  it("wraps the call window's devices", async () => {
    const md = { getUserMedia: vi.fn(async () => ({}) as MediaStream), getDisplayMedia: vi.fn() };
    const wrapped = withPreferredDevices(md, () => ({ mic: "m9" }));
    await wrapped.getUserMedia({ audio: true, video: false });
    expect(md.getUserMedia).toHaveBeenCalledWith({
      audio: { deviceId: { ideal: "m9" } },
      video: false,
    });
  });

  it("names unlabelled devices (no permission yet) and drops the default alias", () => {
    const opts = deviceOptions(
      [
        { deviceId: "default", kind: "audioinput", label: "Default" },
        { deviceId: "a", kind: "audioinput", label: "" },
        { deviceId: "b", kind: "audioinput", label: "USB Mic" },
        { deviceId: "s", kind: "audiooutput", label: "" },
      ],
      { mic: "Mic", speaker: "Speaker", camera: "Camera" },
    );
    expect(opts.mic).toEqual([
      { id: "a", label: "Mic 1" },
      { id: "b", label: "USB Mic" },
    ]);
    expect(opts.speaker).toEqual([{ id: "s", label: "Speaker 1" }]);
  });

  it("routes new media elements to the picked speaker", async () => {
    const root = document.createElement("div");
    const setSinkId = vi.fn(async () => undefined);
    Object.defineProperty(HTMLMediaElement.prototype, "setSinkId", {
      value: setSinkId,
      configurable: true,
    });
    const stop = routeToSpeaker(root, () => ({ speaker: "spk1" }));
    root.append(document.createElement("video"));
    await new Promise((r) => setTimeout(r, 0));
    expect(setSinkId).toHaveBeenCalledWith("spk1");
    stop();
  });
});
