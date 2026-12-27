import type { PhoneSetupView } from "@jarvis/wire";
import { describe, expect, it, vi } from "vitest";
import type { Origin } from "./dispatch.js";
import type { CableOutcome, setUpOverCable } from "./phone-cable/session.js";
import type { CableUsb } from "./phone-cable/usb.js";
import { type FinishedPart, type ImageBuilder, NoSpace } from "./phone-image/build.js";
import { createPhoneSetup, type PhoneSetupChannel } from "./phone-setup-service.js";

const here = { kind: "desktop" } as Origin;
const far = { kind: "remote", deviceId: "d", deviceName: "Phone" } as Origin;
const BASE: FinishedPart = {
  name: "base",
  version: "1",
  sha256: "a".repeat(64),
  bytes: 10,
  unpackedBytes: 20,
  path: "/parts/base",
};

function setup(over: { isPhone?: boolean; build?: ImageBuilder["build"] } = {}) {
  let finish: (outcome: CableOutcome) => void = () => {};
  const send = vi.fn<typeof setUpOverCable>(
    (_usb, o) =>
      new Promise((resolve) => {
        finish = resolve;
        o.signal.addEventListener("abort", () => resolve({ ok: false, why: "cancelled" }));
        o.told({ step: "open-app" });
      }),
  );
  const build = vi.fn<ImageBuilder["build"]>(
    over.build ??
      (async (_names, o) => {
        o.told("base", { state: "ready", bytes: 10 });
        return [BASE];
      }),
  );
  const service = createPhoneSetup({
    isPhone: over.isPhone ?? false,
    builder: { catalog: async () => [], build },
    usb: async () =>
      ({ phones: async () => [{ id: "1", maker: "Maker", model: "One" }] }) as unknown as CableUsb,
    laptop: "Laptop",
    log: () => {},
    send,
  });
  const call = (channel: PhoneSetupChannel, args: unknown[] = [], origin = here) =>
    service.handlers[channel](args, origin);
  const view = () => call("phoneSetup:view") as Promise<PhoneSetupView>;
  const idle = () =>
    vi.waitFor(async () => expect((await view()).build.running).toBe(false), { interval: 1 });
  return { call, view, idle, send, build, finish: (outcome: CableOutcome) => finish(outcome) };
}

describe("setting up a phone from the laptop", () => {
  it("is only for the laptop's own window", async () => {
    const w = setup();
    for (const channel of ["view", "build", "send", "cancel"] as const) {
      await expect(async () => w.call(`phoneSetup:${channel}`, [["php"]], far)).rejects.toThrow(
        "not allowed",
      );
    }
    await expect(async () => setup({ isPhone: true }).view()).rejects.toThrow("not allowed");
  });

  it("always builds the base, and only parts it knows", async () => {
    const w = setup();
    await expect(async () => w.call("phoneSetup:build", [["../x"]])).rejects.toThrow("bad parts");
    await w.call("phoneSetup:build", [["php"]]);
    await w.idle();
    expect(w.build.mock.calls[0]?.[0]).toEqual(["base", "php"]);
  });

  it("sends what was built and says how it ended", async () => {
    const w = setup();
    await expect(async () => w.call("phoneSetup:send", ["1"])).rejects.toThrow("nothing built");
    await w.call("phoneSetup:build", [[]]);
    await w.idle();
    expect((await w.view()).phones).toHaveLength(1);
    await w.call("phoneSetup:send", ["1"]);
    await vi.waitFor(async () => expect((await w.view()).send).toEqual({ step: "open-app" }));
    expect(w.send.mock.calls[0]?.[1]).toMatchObject({ phone: "1", parts: [BASE] });
    await expect(async () => w.call("phoneSetup:build", [[]])).rejects.toThrow("busy");
    w.finish({ ok: false, why: "usb", code: "busy" });
    await vi.waitFor(async () =>
      expect((await w.view()).send).toEqual({ step: "stopped", why: "busy" }),
    );
    await w.call("phoneSetup:send", ["1"]);
    await vi.waitFor(() => expect(w.send).toHaveBeenCalledTimes(2));
    w.finish({ ok: true });
    await vi.waitFor(async () => expect((await w.view()).send).toEqual({ step: "ready" }));
  });

  it("tells how much space is missing", async () => {
    const w = setup({ build: async () => Promise.reject(new NoSpace(5e9)) });
    await w.call("phoneSetup:build", [[]]);
    await w.idle();
    expect((await w.view()).build).toEqual({ running: false, parts: [], noSpace: 5e9 });
  });

  it("stops both on cancel", async () => {
    const w = setup();
    await w.call("phoneSetup:build", [[]]);
    await w.idle();
    await w.call("phoneSetup:send", ["1"]);
    await vi.waitFor(() => expect(w.send).toHaveBeenCalled());
    await w.call("phoneSetup:cancel");
    await vi.waitFor(async () =>
      expect((await w.view()).send).toEqual({ step: "stopped", why: "cancelled" }),
    );
  });
});
