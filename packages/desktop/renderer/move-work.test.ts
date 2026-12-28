// @vitest-environment jsdom
// "Move work" at the laptop: the Settings list and the Workspace dialog.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { openMoveWork, wireMoveWork } from "./move-work.js";
import { noteDevices, resetWhere } from "./where.js";

vi.mock("./views.js", () => ({ setHostedOverlay: vi.fn() }));
let devices: object[] = [];
vi.mock("./remote-status.js", () => ({
  latestRemoteStatus: () => ({ devices }),
  onRemoteStatusChange: vi.fn(),
}));

const ui = MESSAGES.moveWorkUi("en");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const host = () => document.getElementById("settings-move-work")!;
const button = (name: string, root: ParentNode = host()) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === name)!;
const row = (project: string, patch: object = {}) => ({
  project,
  place: null,
  kept: [],
  ask: null,
  ...patch,
});

let rows: object[];
let there: object | null = null;
let changed: () => void;
const jarvis = {
  moveOverview: vi.fn(async () => ({ ok: true, name: "Mac", there, projects: rows })),
  listProjectAccess: vi.fn(async () => [
    { project: "shop", phone: "edit" },
    { project: "site", phone: "full" },
    { project: "docs", phone: "read" },
    { project: "bank", phone: "live" },
  ]),
  movePreview: vi.fn(),
  moveAsk: vi.fn(async () => ({ ok: true })),
  moveCancelAsk: vi.fn(async () => ({ ok: true })),
  moveRestore: vi.fn(),
  moveDrop: vi.fn(async () => ({ ok: true })),
  onMoveChanged: vi.fn((cb: () => void) => {
    changed = cb;
  }),
};

beforeEach(() => {
  vi.clearAllMocks();
  resetWhere();
  there = null;
  devices = [{ id: "d1", name: "Pixel" }];
  rows = [row("shop")];
  document.body.innerHTML = `<button id="workspace-move-work" hidden></button>
    <div id="settings-move-work"></div>`;
  (window as unknown as { jarvis: object }).jarvis = jarvis;
  jarvis.movePreview.mockResolvedValue({
    ok: true,
    branch: "feat/x",
    files: ["a.ts"],
    left: [],
    ignoredFiles: [".env"],
    chats: [
      { sessionId: "new", summary: "fix it", updatedAt: Date.now() },
      { sessionId: "old", summary: "long ago", updatedAt: 0 },
    ],
    agent: "busy",
    elsewhere: 0,
  });
});

describe("moving work from the laptop", () => {
  it("shows what will move, then asks the phone for it", async () => {
    await openMoveWork();
    button(ui.toPhone()).click();
    await flush();
    const text = host().textContent;
    for (const part of ["feat/x", "a.ts", ".env", "fix it", ui.agent("busy")]) {
      expect(text).toContain(part);
    }
    expect(jarvis.moveAsk).not.toHaveBeenCalled();
    button(ui.move).click();
    await flush();
    expect(jarvis.moveAsk).toHaveBeenCalledWith([{ project: "shop", to: "phone", chats: ["new"] }]);
  });

  it("follows each project's level", async () => {
    rows = [row("docs"), row("bank")];
    await openMoveWork();
    const [docs, bank] = [...host().querySelectorAll(".phone-card")] as [Element, Element];
    expect(button(ui.toPhone(), docs)).toBeDefined();
    expect(button(ui.toLaptop, docs)).toBeUndefined();
    expect(bank.querySelector("button")).toBeNull();
    expect(bank.textContent).toContain(ui.live);
  });

  it("marks where each project is, and offers the way back only from there", async () => {
    noteDevices([{ name: "Pixel", connected: true }]);
    rows = [row("site", { place: { here: false, device: "Pixel", at: 1 } }), row("shop")];
    await openMoveWork();
    const [site, shop] = [...host().querySelectorAll(".phone-card")] as [Element, Element];
    expect(site.querySelector(".machine-tag--phone")?.textContent).toBe("Pixel");
    expect(site.textContent).toContain(ui.there("Pixel"));
    expect(button(ui.toLaptop, site)).toBeDefined();
    expect(button(ui.toPhone("Pixel"), site)).toBeUndefined();
    expect(shop.querySelector(".machine-tag--laptop")).not.toBeNull();
    expect(button(ui.toPhone("Pixel"), shop)).toBeDefined();
  });

  it("does not offer to bring back what the phone says it does not hold", async () => {
    noteDevices([{ name: "Pixel", connected: true }]);
    there = { device: "Pixel", at: Date.now(), sessions: [], projects: ["site"] };
    rows = [row("site"), row("shop")];
    await openMoveWork();
    const [site, shop] = [...host().querySelectorAll(".phone-card")] as [Element, Element];
    expect(button(ui.toLaptop, site)).toBeDefined();
    expect(button(ui.toLaptop, shop)).toBeUndefined();
  });

  it("says that it waits, and takes the ask back", async () => {
    rows = [row("shop", { ask: { state: "waiting", to: "phone" } })];
    await openMoveWork();
    expect(host().textContent).toContain(ui.waiting);
    button(ui.cancel).click();
    await flush();
    expect(jarvis.moveCancelAsk).toHaveBeenCalledWith("shop");
  });

  it("asks what to do when both sides changed", async () => {
    rows = [row("shop", { ask: { state: "both", to: "laptop", text: "newer", chats: ["c"] } })];
    await openMoveWork();
    expect(host().textContent).toContain(ui.both("newer", "laptop"));
    button(ui.keepBoth("newer")).click();
    await flush();
    expect(jarvis.moveAsk).toHaveBeenCalledWith([
      { project: "shop", to: "laptop", beside: true, chats: ["c"] },
    ]);
  });

  it("moves everything on a second press, only what may go that way", async () => {
    rows = [
      row("shop"),
      row("site", { place: { here: false, device: "Pixel", at: 1 } }),
      row("docs"),
      row("bank"),
    ];
    await openMoveWork();
    expect(button(ui.allToLaptop)).toBeUndefined();
    button(ui.allToPhone).click();
    expect(jarvis.moveAsk).not.toHaveBeenCalled();
    button(ui.allSure(2)).click();
    await flush();
    expect(jarvis.moveAsk).toHaveBeenCalledWith([
      { project: "shop", to: "phone" },
      { project: "docs", to: "phone" },
    ]);
  });

  it("puts back what is set aside, saying why when it cannot, and deletes on a second press", async () => {
    rows = [row("shop", { kept: [{ id: "k", branch: "main", kind: "saved", files: 2, at: 1 }] })];
    jarvis.moveRestore.mockResolvedValue({ ok: false, text: "Commit first." });
    await openMoveWork();
    button(ui.putBack).click();
    await flush();
    await flush();
    expect(host().textContent).toContain("Commit first.");
    button(ui.drop).click();
    expect(jarvis.moveDrop).not.toHaveBeenCalled();
    button(ui.dropSure).click();
    await flush();
    expect(jarvis.moveDrop).toHaveBeenCalledWith("shop", "k");
  });
});

describe("the Workspace button", () => {
  const press = () => document.getElementById("workspace-move-work") as HTMLButtonElement;

  it("is there only with a paired phone", () => {
    devices = [{ id: "w", client: "web" }];
    wireMoveWork(() => "shop");
    expect(press().hidden).toBe(true);
    devices = [{ id: "d1" }];
    wireMoveWork(() => "shop");
    expect(press().hidden).toBe(false);
  });

  it("opens the selected project, and follows what the phone does", async () => {
    rows = [row("site"), row("shop")];
    wireMoveWork(() => "shop");
    press().click();
    await flush();
    const dialog = document.querySelector('[role="dialog"]')!;
    // Every project, the one on screen first.
    const names = [...dialog.querySelectorAll(".phone-card-name")].map((n) => n.textContent);
    expect(names).toEqual(["shop", "site"]);
    rows = [row("shop", { ask: { state: "moving", to: "phone" } })];
    changed();
    await flush();
    expect(dialog.textContent).toContain(ui.moving);
    button(ui.close, dialog).click();
  });
});
