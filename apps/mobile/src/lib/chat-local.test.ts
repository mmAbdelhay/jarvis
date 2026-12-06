import { describe, expect, it, vi } from "vitest";
import {
  createChatLocalStore,
  noteRecent,
  parseChatLocal,
  RECENT_MAX,
  toggleMuted,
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
});
