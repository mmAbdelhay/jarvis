// @vitest-environment jsdom
// Settings → Phone access and Sync.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteDeviceStatus } from "@jarvis/remote";
import { MESSAGES } from "../src/messages.js";
import { openPhoneAccess, renderPhoneSync } from "./phone-settings.js";

const ui = MESSAGES.phoneUi("en");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const host = (id: string) => document.getElementById(id)!;

const listProjectAccess = vi.fn();
const setProjectAccess = vi.fn();
const todosSyncReport = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = `
    <div id="settings-access-title"></div><div id="settings-phone-access"></div>
    <div id="settings-sync-title"></div><div id="settings-phone-sync"></div>`;
  listProjectAccess.mockResolvedValue([{ project: "jarvis", phone: "live", runner: "off" }]);
  todosSyncReport.mockResolvedValue([]);
  (window as unknown as { jarvis: object }).jarvis = {
    partsView: async () => ({ accounts: [], projects: [], saved: null }),
    phoneSetupView: vi.fn(async () => ({
      catalog: [],
      phones: [],
      build: { running: false, parts: [] },
    })),
    listProjectAccess,
    setProjectAccess,
    todosSyncReport,
  };
});

const level = (name: string) =>
  [...host("settings-phone-access").querySelectorAll("button")].find(
    (b) => b.textContent === name,
  )!;
const pressed = () =>
  host("settings-phone-access").querySelector('button[aria-pressed="true"]')?.textContent;

describe("phone access", () => {
  it("shows each project's level with one line saying what it means", async () => {
    await openPhoneAccess();
    expect(host("settings-phone-access").textContent).toContain("jarvis");
    expect(pressed()).toBe(ui.level.live);
    expect(host("settings-phone-access").textContent).toContain(ui.explain.live);
  });

  it("saves a change at once", async () => {
    setProjectAccess.mockResolvedValue([{ project: "jarvis", phone: "read", runner: "off" }]);
    await openPhoneAccess();
    level(ui.level.read).click();
    expect(setProjectAccess).toHaveBeenCalledWith("jarvis", { phone: "read" });
    await flush();
    expect(pressed()).toBe(ui.level.read);
    expect(host("settings-phone-access").textContent).toContain(ui.explain.read);
  });

  it("puts the old value back and says so when the save fails", async () => {
    setProjectAccess.mockRejectedValue(new Error("disk full"));
    await openPhoneAccess();
    level(ui.level.full).click();
    await flush();
    expect(pressed()).toBe(ui.level.live);
    expect(host("settings-phone-access").textContent).toContain(ui.saveFailed("jarvis"));
  });

  it("sets the runner switch, and back when that fails", async () => {
    setProjectAccess.mockRejectedValue(new Error("no"));
    await openPhoneAccess();
    host("settings-phone-access")
      .querySelector<HTMLInputElement>('input[type="checkbox"]')!
      .click();
    expect(setProjectAccess).toHaveBeenCalledWith("jarvis", { runner: "jobs" });
    await flush();
    const box = host("settings-phone-access").querySelector<HTMLInputElement>("input")!;
    expect(box.checked).toBe(false);
  });

  it("says when the list cannot be read", async () => {
    listProjectAccess.mockRejectedValue(new Error("no"));
    await openPhoneAccess();
    expect(host("settings-phone-access").textContent).toBe(ui.accessLoadFailed);
  });
});

const device = (over: Partial<RemoteDeviceStatus>): RemoteDeviceStatus => ({
  id: "d1",
  name: "Pixel",
  pairedAt: 0,
  lastSeenAt: undefined,
  connected: false,
  ...over,
});

describe("sync panel", () => {
  it("shows each paired phone's last sync and refused changes with the reason", async () => {
    todosSyncReport.mockResolvedValue([
      {
        deviceId: "d1",
        lastSyncAt: 1000,
        refused: [{ reason: "not-allowed", kind: "todo.comment", at: 500 }],
      },
      { deviceId: "removed-phone", lastSyncAt: 1, refused: [] },
    ]);
    await renderPhoneSync([device({}), device({ id: "d2", name: "Old", connected: true })]);
    const rows = host("settings-phone-sync").querySelectorAll(".phone-sync-device");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain(ui.lastSynced(1000));
    expect(rows[0]!.textContent).toContain(ui.refused("todo.comment", "not-allowed"));
    expect(rows[0]!.textContent).toContain(ui.offlineNote);
    expect(rows[1]!.textContent).toContain(ui.neverSynced);
    expect(rows[1]!.textContent).not.toContain(ui.offlineNote);
  });

  it("says when no phone is paired", async () => {
    await renderPhoneSync([]);
    expect(host("settings-phone-sync").textContent).toBe(ui.noPhones);
  });

  it("says when the sync state cannot be read", async () => {
    todosSyncReport.mockRejectedValue(new Error("todos unavailable"));
    await renderPhoneSync([device({})]);
    expect(host("settings-phone-sync").textContent).toContain(ui.syncLoadFailed);
  });
});
