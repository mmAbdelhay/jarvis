import { describe, expect, it, vi } from "vitest";
import {
  createChatLocalStore,
  noteRecent,
  parseChatLocal,
  RECENT_MAX,
  setSoundVolume,
  setTimeFormat,
  toggleMuted,
  volumeOf,
} from "./chat-local";

describe("chat-local", () => {
  it("reads a stored file defensively", () => {
    expect(parseChatLocal(undefined)).toEqual({ recent: [], muted: [] });
    expect(parseChatLocal("not json")).toEqual({ recent: [], muted: [] });
    expect(parseChatLocal(JSON.stringify({ recent: ["👍", 3, ""], muted: "x" }))).toEqual({
      recent: ["👍"],
      muted: [],
    });
  });

  it("puts the emoji just used first, without repeats, capped", () => {
    let l = parseChatLocal(undefined);
    for (const e of ["a", "b", "a"]) l = noteRecent(l, e);
    expect(l.recent).toEqual(["a", "b"]);
    for (let i = 0; i < 40; i++) l = noteRecent(l, `e${i}`);
    expect(l.recent).toHaveLength(RECENT_MAX);
    expect(l.recent[0]).toBe("e39");
  });

  it("toggles mute per conversation", () => {
    const on = toggleMuted({ recent: [], muted: [] }, "c1");
    expect(on.muted).toEqual(["c1"]);
    expect(toggleMuted(on, "c1").muted).toEqual([]);
  });

  it("loads once, notifies, and writes every change", async () => {
    const write = vi.fn(async () => undefined);
    const store = createChatLocalStore({
      read: async () => JSON.stringify({ recent: ["❤️"], muted: ["c9"] }),
      write,
    });
    const seen = vi.fn();
    store.subscribe(seen);
    await store.load();
    await store.load();
    expect(store.get()).toEqual({ recent: ["❤️"], muted: ["c9"] });
    store.noteRecent("🎉");
    expect(store.get().recent).toEqual(["🎉", "❤️"]);
    store.toggleMuted("c9");
    expect(write).toHaveBeenLastCalledWith(JSON.stringify({ recent: ["🎉", "❤️"], muted: [] }));
    expect(seen).toHaveBeenCalledTimes(3);
  });

  it("keeps the chime volume and the time format only when they are not the defaults", () => {
    const base = { recent: [], muted: [] };
    expect(volumeOf(base)).toBe(80);
    const quiet = setSoundVolume(base, 30);
    expect(quiet).toEqual({ ...base, soundVolume: 30 });
    expect(volumeOf(quiet)).toBe(30);
    expect(setSoundVolume(quiet, 80)).toEqual(base);
    expect(setSoundVolume(base, 400).soundVolume).toBe(100);
    expect(setTimeFormat(base, "12h")).toEqual({ ...base, timeFormat: "12h" });
    expect(setTimeFormat({ ...base, timeFormat: "24h" }, "auto")).toEqual(base);
    expect(
      parseChatLocal(JSON.stringify({ soundVolume: 30, timeFormat: "12h", recent: [], muted: [] })),
    ).toEqual({ recent: [], muted: [], soundVolume: 30, timeFormat: "12h" });
    expect(parseChatLocal(JSON.stringify({ soundVolume: 80, timeFormat: "13h" }))).toEqual(base);
    expect(parseChatLocal(JSON.stringify({ soundVolume: 999 }))).toEqual(base);
  });

  it("writes the new choices through the store", async () => {
    const write = vi.fn(async () => undefined);
    const store = createChatLocalStore({ read: async () => undefined, write });
    store.setSoundVolume(10);
    store.setTimeFormat("24h");
    expect(store.get()).toEqual({ recent: [], muted: [], soundVolume: 10, timeFormat: "24h" });
    expect(write).toHaveBeenCalledTimes(2);
  });
});
