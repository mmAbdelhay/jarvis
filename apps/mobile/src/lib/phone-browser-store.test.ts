import { describe, expect, it, vi } from "vitest";
import { STRINGS } from "./i18n";
import {
  createPhoneBrowserStore,
  parseState,
  toPage,
  typingChange,
  viewportFor,
} from "./phone-browser-store";
import type { RpcResult } from "./rpc-client";

const AREA = { width: 400, height: 600, scale: 2 };
const running = { running: true, tabs: [], url: "https://a.example/" };

/** A core that answers from a list per channel; the last answer repeats. */
function fake(answers: Record<string, unknown[]>) {
  const calls: [string, unknown[]][] = [];
  const call = vi.fn(async (channel: string, args: unknown[]): Promise<RpcResult> => {
    calls.push([channel, args]);
    const list = answers[channel.replace("phoneBrowser:", "")] ?? [{ ok: true }];
    return { ok: true, value: list.length > 1 ? list.shift() : list[0] };
  });
  return { calls, client: { call } };
}

const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true));
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

function store(answers: Record<string, unknown[]>) {
  const core = fake(answers);
  return {
    ...core,
    store: createPhoneBrowserStore({ client: core.client, project: "p", sleep: tick }),
  };
}

describe("typing", () => {
  it("erases what changed and inserts what is new, in Arabic too", () => {
    expect(typingChange("", "م")).toEqual({ erase: 0, text: "م" });
    expect(typingChange("مرحب", "مرحبا")).toEqual({ erase: 0, text: "ا" });
    expect(typingChange("teh", "the")).toEqual({ erase: 2, text: "he" });
    expect(typingChange("a😀", "a")).toEqual({ erase: 1, text: "" });
  });
});

describe("touching", () => {
  it("measures inside the picture as drawn", () => {
    const area = { width: 400, height: 600 };
    expect(toPage(200, 300, area, { width: 400, height: 600 })).toEqual({ x: 0.5, y: 0.5 });
    expect(toPage(200, 150, area, { width: 400, height: 300 })).toEqual({ x: 0.5, y: 0 });
    expect(toPage(200, 10, area, { width: 400, height: 300 })).toBeUndefined();
  });
  it("zooms by giving the page less room", () => {
    expect(viewportFor(AREA, 2)).toEqual({ width: 200, height: 300, scale: 4 });
    expect(viewportFor(AREA, 1)).toEqual(AREA);
  });
});

describe("the picture", () => {
  it("opens, shows frames and passes the revision back", async () => {
    const core = store({
      open: [{ ok: true, state: running }],
      frame: [
        { ok: true, revision: 7, state: running, frame: { data: "AA", width: 4, height: 6 } },
        { ok: true, revision: 7, state: running, frame: null },
      ],
    });
    core.store.setArea(AREA);
    core.store.start();
    await until(() => core.calls.filter(([c]) => c === "phoneBrowser:frame").length > 1);
    core.store.pause();
    expect(core.store.view().frame).toEqual({
      uri: "data:image/jpeg;base64,AA",
      width: 4,
      height: 6,
    });
    expect(core.calls[0]).toEqual(["phoneBrowser:open", ["p", AREA]]);
    expect(core.calls[2]).toEqual(["phoneBrowser:frame", ["p", 7]]);
  });

  it("says the pack is missing and stops asking", async () => {
    const core = store({ open: [{ ok: false, reason: "no-pack" }] });
    core.store.setArea(AREA);
    core.store.start();
    await until(() => core.store.view().mode === "refused");
    await tick();
    expect(core.store.view().reason).toBe("no-pack");
    expect(core.calls).toHaveLength(1);
  });

  it("does not restart a browser that stopped", async () => {
    const core = store({
      open: [{ ok: true, state: running }],
      frame: [{ ok: true, revision: 1, state: { running: false }, frame: null }],
    });
    core.store.setArea(AREA);
    core.store.start();
    await until(() => core.store.view().mode === "stopped");
    await tick();
    expect(core.calls).toHaveLength(2);
  });

  it("waits for a script to finish, then opens again", async () => {
    const core = store({
      open: [
        { ok: false, reason: "in-use" },
        { ok: true, state: running },
      ],
      frame: [{ ok: true, revision: 1, state: running, frame: null }],
    });
    core.store.setArea(AREA);
    core.store.start();
    await until(() => core.store.view().mode === "ready");
    core.store.pause();
  });
});

describe("input", () => {
  it("sends edits in order and adds up scrolls in flight", async () => {
    const core = store({});
    core.store.typed("ab", "ac");
    core.store.scroll(0.5, 0.5, 0, 0.1);
    core.store.scroll(0.5, 0.5, 0, 0.2);
    await core.store.key("Enter");
    expect(core.calls.map(([channel, args]) => [channel, ...args.slice(1)])).toEqual([
      ["phoneBrowser:key", "Backspace", 1],
      ["phoneBrowser:text", "c"],
      ["phoneBrowser:scroll", 0.5, 0.5, 0, expect.closeTo(0.3)],
      ["phoneBrowser:key", "Enter"],
    ]);
  });
});

describe("parsing", () => {
  it("takes only what it knows", () => {
    const state = parseState({ dialog: { type: "evil" }, notice: { kind: "x" }, extra: 1 });
    expect(state).toMatchObject({ running: false, dialog: null, notice: null, tabs: [] });
    expect(state).not.toHaveProperty("extra");
  });
});

it("has both languages", () => {
  const keys = Object.keys(STRINGS).filter((key) => key.startsWith("phoneBrowser."));
  expect(keys.length).toBeGreaterThan(40);
});
