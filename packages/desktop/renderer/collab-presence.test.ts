import { describe, expect, it, vi } from "vitest";
import { PRESENCE_TTL_MS, createPresenceCache } from "./collab-presence.js";

describe("createPresenceCache", () => {
  it("reads at most once per TTL, shares a read in flight, and takes a pushed map", async () => {
    let t = 1_000;
    const read = vi.fn(async () => ({ bob: "online" as const }));
    const c = createPresenceCache(read, () => t);
    await Promise.all([c.get(), c.get()]);
    expect(read).toHaveBeenCalledTimes(1);
    t += PRESENCE_TTL_MS - 1;
    await c.get();
    expect(read).toHaveBeenCalledTimes(1);
    t += 2;
    await c.get();
    expect(read).toHaveBeenCalledTimes(2);
    c.note({ sara: "offline" });
    expect(await c.get()).toEqual({ sara: "offline" });
    expect(read).toHaveBeenCalledTimes(2);
    c.invalidate();
    await c.get();
    expect(read).toHaveBeenCalledTimes(3);
  });
});
