import { describe, expect, it } from "vitest";
import { createFakeRpc, flush } from "./fake-rpc";
import { createInboxStore } from "./inbox-store";

describe("the Inbox's loading, ready and error phases", () => {
  it("starts loading, so an empty Inbox is never claimed before the laptop has answered", async () => {
    const rpc = createFakeRpc();
    const store = createInboxStore({ client: rpc.client });
    expect(store.get().phase).toBe("loading");
    store.subscribe(() => {});
    expect(store.get().phase).toBe("loading");
    await flush();
  });

  it("is ready once any source answers", async () => {
    const rpc = createFakeRpc();
    rpc.answer("collab:requests", () => []);
    const store = createInboxStore({ client: rpc.client });
    store.subscribe(() => {});
    await flush();
    expect(store.get().phase).toBe("ready");
  });

  it("is an error when nothing answers, and recovers on a later read", async () => {
    const rpc = createFakeRpc();
    const store = createInboxStore({ client: rpc.client });
    store.subscribe(() => {});
    await flush();
    expect(store.get().phase).toBe("error");
    rpc.answer("call:status", () => ({ dnd: false, calls: [], history: [] }));
    store.refresh();
    await flush();
    expect(store.get().phase).toBe("ready");
  });

  it("a later failed refresh keeps what is already shown", async () => {
    const rpc = createFakeRpc();
    rpc.answer("collab:requests", () => []);
    const store = createInboxStore({ client: rpc.client });
    store.subscribe(() => {});
    await flush();
    rpc.answer("collab:requests", () => ({ ok: false, error: { kind: "timeout" } }));
    store.refresh();
    await flush();
    expect(store.get().phase).toBe("ready");
  });

  it("shows a missed call from the history the laptop sends, until it is dismissed", async () => {
    const rpc = createFakeRpc();
    const row = {
      call: "C".repeat(22),
      direction: "in",
      peer: "alice",
      kind: "audio",
      outcome: "missed",
      startedAt: Date.now() - 1000,
      endedAt: Date.now() - 900,
    };
    rpc.answer("call:status", () => ({ dnd: false, calls: [], history: [row] }));
    rpc.answer("inbox:dismissedCalls", () => []);
    rpc.answer("inbox:dismissCall", () => [`alice:${row.call}`]);
    const store = createInboxStore({ client: rpc.client });
    store.subscribe(() => {});
    await flush();
    expect(store.get().history).toHaveLength(1);
    expect(store.get().dismissed).toEqual([]);
    expect(await store.dismissCall(`alice:${row.call}`)).toBe(true);
    expect(store.get().dismissed).toEqual([`alice:${row.call}`]);
  });
});
