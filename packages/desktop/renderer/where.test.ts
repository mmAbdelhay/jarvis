// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { filterSessions } from "./session-filter.js";
import {
  FORGET_MS,
  FRESH_MS,
  initWhere,
  machineTag,
  noteDevices,
  noteOverview,
  onWhereChange,
  phone,
  phoneFresh,
  phoneHolds,
  phoneSessions,
  resetWhere,
  sidesOf,
} from "./where.js";

vi.mock("./move-work.js", () => ({ openMoveWorkFor: vi.fn() }));
const { openMoveWorkFor } = await import("./move-work.js");
const { drawWhereStrip } = await import("./where-strip.js");

const running = { project: "shop", title: "Write tests", agent: "claude", startedAt: 1 };
const report = (patch: object = {}) => ({
  device: "Pixel",
  at: Date.now(),
  sessions: [{ ...running, state: "running" as const }],
  projects: ["shop"],
  ...patch,
});
const place = (project: string, here: boolean) => ({
  project,
  place: { here, device: "Pixel", at: 1 },
  kept: [],
  ask: null,
});
const pixel = { name: "Pixel", connected: false };

beforeEach(resetWhere);

describe("what runs where", () => {
  it("knows no phone until one is paired, and a browser is not one", () => {
    noteOverview({ there: report(), projects: [] });
    noteDevices([{ name: "Safari", connected: true, client: "web" }]);
    expect(phone()).toBeUndefined();
    expect(phoneSessions()).toEqual([]);
    expect(sidesOf("shop", [])).toEqual([]);
    expect(document.body.classList.contains("has-phone")).toBe(false);
    noteDevices([pixel]);
    expect(document.body.classList.contains("has-phone")).toBe(true);
  });

  it("speaks of the phone that reported, else the connected one", () => {
    const other = { name: "Tablet", connected: true };
    noteDevices([pixel, other]);
    expect(phone()?.name).toBe("Tablet");
    noteOverview({ there: report(), projects: [] });
    expect(phone()).toMatchObject({ name: "Pixel", connected: true });
  });

  it("calls an old report old, then forgets what ran", () => {
    noteDevices([pixel]);
    noteOverview({ there: report(), projects: [] });
    const now = Date.now();
    expect(phoneFresh(now)).toBe(true);
    expect(phoneFresh(now + FRESH_MS + 1000)).toBe(false);
    expect(phone(now + FRESH_MS + 1000)?.connected).toBe(false);
    expect(phoneSessions(now + FRESH_MS + 1000)).toHaveLength(1);
    expect(phoneSessions(now + FORGET_MS + 1000)).toEqual([]);
  });

  it("puts a project on the side it runs on or moved to", () => {
    noteDevices([pixel]);
    noteOverview({
      there: report(),
      projects: [place("shop", true), place("site", false)],
    });
    expect(sidesOf("shop", [])).toEqual(["laptop", "phone"]);
    expect(sidesOf("site", [])).toEqual(["phone"]);
    expect(sidesOf("docs", [])).toEqual(["laptop"]);
    expect([phoneHolds("shop"), phoneHolds("docs")]).toEqual([true, false]);
  });

  it("tells the screens only when something is different", () => {
    noteDevices([pixel]);
    const seen = vi.fn();
    onWhereChange(seen);
    noteOverview({ there: report(), projects: [] });
    noteOverview({ there: report({ at: Date.now() + 5 }), projects: [] });
    expect(seen).toHaveBeenCalledTimes(1);
    noteOverview({ there: report({ sessions: [] }), projects: [] });
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("asks once a phone is paired, and again when work moves", async () => {
    let moved = (): void => {};
    const api = {
      moveOverview: vi.fn(async () => ({ ok: true, name: "Mac", there: report(), projects: [] })),
      onMoveChanged: vi.fn((cb: () => void) => {
        moved = cb;
      }),
    };
    initWhere(api as never);
    expect(api.moveOverview).not.toHaveBeenCalled();
    noteDevices([pixel]);
    await vi.waitFor(() => expect(phoneSessions()).toHaveLength(1));
    expect(api.moveOverview).toHaveBeenCalledTimes(1);
    moved();
    expect(api.moveOverview).toHaveBeenCalledTimes(2);
  });

  it("filters the sessions by machine", () => {
    noteDevices([pixel]);
    noteOverview({ there: report(), projects: [] });
    const all = [...phoneSessions(), { ...phoneSessions()[0]!, id: "here", onPhone: undefined }];
    const ids = (machine: string) =>
      filterSessions(all as never, { query: "", project: "", agent: "", machine }).map((s) => s.id);
    expect(ids("laptop")).toEqual(["here"]);
    expect(ids("phone")).toHaveLength(1);
    expect(ids("")).toHaveLength(2);
  });

  it("keeps a phone's name as text", () => {
    noteDevices([{ name: "<img src=x>", connected: true }]);
    const tag = machineTag("phone");
    expect(tag.querySelector("img")).toBeNull();
    expect(tag.textContent).toBe("<img src=x>");
  });
});

describe("the line under the Workspace's tabs", () => {
  const host = document.createElement("div");
  const resized = vi.fn();
  beforeEach(() => {
    host.hidden = true;
    host.replaceChildren();
    resized.mockClear();
  });

  it("is not there without a phone or a project", () => {
    drawWhereStrip(host, "shop", resized);
    noteDevices([pixel]);
    drawWhereStrip(host, "", resized);
    drawWhereStrip(host, "__personal__", resized);
    expect(host.hidden).toBe(true);
    expect(resized).not.toHaveBeenCalled();
  });

  it("says what runs here and there, and opens Move work", () => {
    noteDevices([pixel]);
    noteOverview({ there: report(), projects: [] });
    drawWhereStrip(host, "shop", resized);
    expect(resized).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("shop runs here.");
    expect(host.textContent).toContain("Write tests is running there.");
    host.querySelector("button")?.click();
    expect(openMoveWorkFor).toHaveBeenCalledWith("shop");
    drawWhereStrip(host, "docs", resized);
    expect(host.querySelector("button")).toBeNull();
    expect(resized).toHaveBeenCalledTimes(1);
  });

  it("does not call an old report running, nor moved work here", () => {
    noteDevices([pixel]);
    const at = Date.now() - FRESH_MS - 1000;
    noteOverview({ there: report({ at }), projects: [place("site", false)] });
    drawWhereStrip(host, "shop", resized);
    expect(host.textContent).toContain("was running there");
    drawWhereStrip(host, "site", resized);
    expect(host.textContent).not.toContain("runs here");
    expect(host.textContent).toContain("You are working on site on Pixel.");
  });
});
