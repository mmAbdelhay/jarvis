import { describe, expect, it, vi } from "vitest";

describe("the call stores without native modules or with a stale @jarvis/wire", () => {
  it("createCallStore constructs with no recognizer, no pip and no caption store", async () => {
    const { createCallStore } = await import("./call-store");
    const client = { call: vi.fn(async () => ({ ok: false })), onPush: () => () => {} } as never;
    const media = { canShareScreen: () => false } as never;
    expect(() => createCallStore({ client, media })).not.toThrow();
  });

  it("createCallExtrasStore is an inert store when the wire helpers are missing (the stale-dist crash)", async () => {
    vi.resetModules();
    vi.doMock("@jarvis/wire", async (orig) => ({
      ...(await orig<Record<string, unknown>>()),
      createHandTracker: undefined,
      reactionLimiter: undefined,
    }));
    const { createCallExtrasStore } = await import("./call-extras-store");
    const store = createCallExtrasStore();
    expect(store.get()).toEqual({ hands: [], floats: [], captions: [] });
    expect(store.react("👍")).toBe(false);
    expect(() => {
      store.toggleHand();
      store.speech(true);
      store.receive("a", "{}");
      store.reset();
      store.dispose();
    }).not.toThrow();
    expect(store.hasOpenChannel()).toBe(false);
    vi.doUnmock("@jarvis/wire");
    vi.resetModules();
  });
});
