// @vitest-environment jsdom
import type { AppleView } from "@jarvis/wire";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { forgetPlace, renderDevices } from "./devices-setup.js";

vi.mock("./vendor/qr.js", () => ({ encodeQr: (text: string) => text, qrToCanvas: vi.fn() }));
const remote = vi.hoisted(() => ({ status: undefined as unknown }));
vi.mock("./remote-status.js", () => ({
  latestRemoteStatus: () => remote.status,
  onRemoteStatusChange: () => () => {},
}));

const assistant = vi.hoisted(() => vi.fn(async (_host: HTMLElement) => {}));
vi.mock("./phone-secrets.js", () => ({ renderPhoneLinux: assistant }));

const ui = MESSAGES.devicesUi("en");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const DAY = 24 * 60 * 60 * 1000;
const ipad = {
  udid: "00001111-000A11112222333A",
  name: "Sam's iPad",
  model: "iPad Pro",
  kind: "iPad" as const,
  trusted: true,
  developerMode: true,
  wired: true,
};

let view: AppleView;
let host: HTMLElement;
const jarvis = {
  appleView: vi.fn(async () => structuredClone(view)),
  appleOpen: vi.fn(async () => {}),
  appleInstall: vi.fn(async (_udid: string) => {}),
  appleCancel: vi.fn(async () => {}),
  appleForget: vi.fn(async () => {}),
  appleAutoRenew: vi.fn(async () => {}),
  openRemotePairing: vi.fn(async () => ({ ok: true })),
  cancelRemotePairing: vi.fn(async () => {}),
};

beforeEach(() => {
  vi.clearAllMocks();
  forgetPlace();
  remote.status = { devices: [], pairing: { kind: "closed" } };
  view = {
    mac: true,
    version: "1.0.0",
    freeBytes: 64e9,
    xcode: "ready",
    teams: [{ id: "ABCDE12345", name: "Sam", free: true }],
    plugged: [ipad],
    devices: [],
    autoRenew: true,
  };
  host = document.createElement("div");
  document.body.replaceChildren(host);
  (window as unknown as { jarvis: object }).jarvis = jarvis;
});

const find = (text: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith(text));
const press = async (text: string) => {
  const button = find(text);
  if (button === undefined) throw new Error(`no button ${text}`);
  button.click();
  await flush();
};
const show = () => renderDevices(host);
const installed = (days: number, here = true) => ({
  udid: ipad.udid,
  name: ipad.name,
  model: ipad.model,
  version: "1.0.0",
  expires: Date.now() + days * DAY - 1_000,
  here,
});

describe("phones and tablets", () => {
  it("goes from nothing to a connected iPad", async () => {
    await show();
    await press(ui.ios);
    await press(ui.next);
    expect(host.textContent).toContain(ui.signedIn("Sam"));
    await press(ui.next);
    expect(host.textContent).toContain("Sam's iPad");
    await press(ui.next);
    view.run = { udid: ipad.udid, step: "done" };
    await press(ui.install);
    expect(jarvis.appleInstall).toHaveBeenCalledWith(ipad.udid);
    remote.status = { devices: [], pairing: { kind: "open", uri: "jarvis://pair?fp=00ab12" } };
    await press(ui.next);
    expect(jarvis.openRemotePairing).toHaveBeenCalledOnce();
    expect(host.querySelector("canvas")).not.toBeNull();
    expect(host.textContent).toContain("ab12");
    remote.status = {
      devices: [{ id: "new", name: "iPad of Sam", connected: true }],
      pairing: { kind: "closed" },
    };
    await show();
    expect(host.textContent).toContain(ui.paired("iPad of Sam"));
    await press(ui.next);
    expect(host.textContent).toContain(ui.linuxIosIntro);
    expect(assistant).toHaveBeenCalled();
    await press(ui.notNow);
    expect(find(ui.ios)).toBeDefined();
  });

  it("brings an iPad set up before to work without this computer", async () => {
    const { udid, name, model } = ipad;
    const known = { udid, name, model, version: "1.0.0", here: true };
    view.devices = [{ ...known, expires: Date.now() + 5 * DAY }];
    await show();
    await press(ui.linux);
    expect(host.textContent).toContain(ui.linuxIosIntro);
    view.devices = [{ ...known, expires: Date.now() - DAY }];
    forgetPlace();
    await show();
    // An app that no longer opens has to be renewed first.
    expect(find(ui.linux)).toBeUndefined();
  });

  it("holds the person at a step that is not finished", async () => {
    view.xcode = "missing";
    await show();
    await press(ui.ios);
    expect(find(ui.next)?.disabled).toBe(true);
    await press(ui.openStore);
    expect(jarvis.appleOpen).toHaveBeenCalledWith("app-store");
    view.xcode = "terms";
    await show();
    expect(find(ui.openXcode)).toBeDefined();
    expect(find(ui.next)?.disabled).toBe(true);
  });

  it("asks for Developer Mode only after the trust", async () => {
    view.plugged = [{ ...ipad, trusted: false, developerMode: false }];
    await show();
    for (const text of [ui.ios, ui.next, ui.next]) await press(text);
    expect(host.textContent).toContain(ui.trustNote);
    expect(host.textContent).not.toContain(ui.developerNote);
    view.plugged = [{ ...ipad, developerMode: false }];
    await show();
    expect(host.textContent).toContain(ui.developerNote);
    expect(find(ui.next)?.disabled).toBe(true);
  });

  it("lets the person choose between two devices", async () => {
    view.plugged = [ipad, { ...ipad, udid: "2".repeat(25), name: "Lina's iPhone" }];
    await show();
    for (const text of [ui.ios, ui.next, ui.next]) await press(text);
    expect(host.textContent).toContain(ui.choose);
    await press(ui.next);
    expect(host.textContent).not.toContain(ui.choose);
  });

  it("shows the days left and warns when they run out", async () => {
    view.devices = [installed(7)];
    await show();
    expect(host.textContent).toContain(ui.left(7));
    expect(host.querySelectorAll(".device-days-bars .on")).toHaveLength(7);
    view.devices = [installed(1)];
    await show();
    expect(host.textContent).toContain("1 day left");
    expect(host.textContent).toContain(ui.soon);
    view.devices = [installed(-1)];
    await show();
    expect(host.textContent).toContain(ui.gone);
  });

  it("renews a device that is there, and asks for one that is not", async () => {
    view.devices = [installed(2, false)];
    await show();
    await press(ui.renew);
    expect(jarvis.appleInstall).not.toHaveBeenCalled();
    expect(host.textContent).toContain(ui.plugToRenew);
    view.devices = [installed(2)];
    await show();
    await press(ui.renew);
    expect(jarvis.appleInstall).toHaveBeenCalledWith(ipad.udid);
  });

  it("offers Xcode when the account is signed out", async () => {
    view.devices = [installed(1)];
    view.run = { udid: ipad.udid, step: "stopped", at: "sign", why: "account" };
    await show();
    expect(host.textContent).toContain(ui.problems.account);
    await press(ui.openXcode);
    expect(jarvis.appleOpen).toHaveBeenCalledWith("xcode");
  });

  it("sends a computer that is not a Mac to the guide", async () => {
    view.mac = false;
    await show();
    await press(ui.ios);
    expect(host.textContent).toContain(ui.notMac);
    expect(find(ui.next)).toBeUndefined();
  });

  it("says why no code can be shown", async () => {
    jarvis.openRemotePairing.mockResolvedValueOnce({ ok: false, text: "Off" } as never);
    await show();
    await press(ui.android);
    await press(ui.androidHas);
    expect(host.textContent).toContain("Off");
    expect(find(ui.pairSettings)).toBeDefined();
  });
});
