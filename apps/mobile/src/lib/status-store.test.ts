import { describe, expect, it } from "vitest";
import { createFakeRpc, flush } from "./fake-rpc";
import { contactStatusOf, createStatusStore } from "./status-store";

const SNAP = {
  mine: { chosen: "available", shown: "available" },
  contacts: { alice: { status: "ooo", message: { emoji: "🌴", text: "Away" }, until: 5_000 } },
};

describe("the status store", () => {
  it("reads status:get on the first subscriber and follows status:update", async () => {
    const rpc = createFakeRpc();
    rpc.answer("status:get", () => SNAP);
    const store = createStatusStore({ client: rpc.client });
    const seen: string[] = [];
    const off = store.subscribe((v) => seen.push(v.phase));
    await flush();
    expect(store.get().phase).toBe("ready");
    expect(store.get().mine?.chosen).toBe("available");
    expect(rpc.subscribed.has("status:update")).toBe(true);
    rpc.pushTo("status:update", { ...SNAP, mine: { chosen: "busy", shown: "busy" } });
    expect(store.get().mine?.shown).toBe("busy");
    off();
    expect(rpc.subscribed.has("status:update")).toBe(false);
  });

  it("sets a status and shows what the laptop answered", async () => {
    const rpc = createFakeRpc();
    rpc.answer("status:get", () => SNAP);
    rpc.answer("status:set", () => ({
      ...SNAP,
      mine: { chosen: "dnd", shown: "dnd" },
    }));
    const store = createStatusStore({ client: rpc.client });
    store.subscribe(() => {});
    await flush();
    expect(await store.set({ status: "dnd" })).toBe(true);
    expect(rpc.calls.find((c) => c.channel === "status:set")?.args).toEqual([{ status: "dnd" }]);
    expect(store.get().mine?.chosen).toBe("dnd");
    expect(store.get().saving).toBe(false);
  });

  it("reset sends {reset:true}; choose clears the message, end and reply", async () => {
    const rpc = createFakeRpc();
    rpc.answer("status:get", () => SNAP);
    rpc.answer("status:set", () => SNAP);
    const store = createStatusStore({ client: rpc.client });
    store.subscribe(() => {});
    await flush();
    await store.reset();
    await store.choose("busy");
    const sets = rpc.calls.filter((c) => c.channel === "status:set").map((c) => c.args[0]);
    expect(sets).toEqual([
      { reset: true },
      { status: "busy", message: null, until: null, autoReply: null },
    ]);
  });

  it("a refused set keeps the old status and says so", async () => {
    const rpc = createFakeRpc();
    rpc.answer("status:get", () => SNAP);
    rpc.answer("status:set", () => ({ ok: false, error: { kind: "timeout" } }));
    const store = createStatusStore({ client: rpc.client });
    store.subscribe(() => {});
    await flush();
    expect(await store.set({ status: "busy" })).toBe(false);
    expect(store.get().error).toBe("status.err.save");
    expect(store.get().mine?.chosen).toBe("available");
    expect(store.get().saving).toBe(false);
  });

  it("an older laptop with no status channel ends in an error state, not a spinner", async () => {
    const rpc = createFakeRpc();
    const store = createStatusStore({ client: rpc.client });
    store.subscribe(() => {});
    await flush();
    expect(store.get().phase).toBe("error");
    expect(store.get().error).toBe("status.err.load");
  });

  it("re-reads when the connection opens again", async () => {
    const rpc = createFakeRpc();
    rpc.answer("status:get", () => SNAP);
    const store = createStatusStore({ client: rpc.client });
    store.subscribe(() => {});
    await flush();
    rpc.emitState("open");
    await flush();
    expect(rpc.calls.filter((c) => c.channel === "status:get")).toHaveLength(2);
  });
});

describe("contactStatusOf (what the chat header reads)", () => {
  const view = {
    contacts: { alice: { status: "ooo" as const, until: 5_000, message: { text: "Away" } } },
  };
  it("matches any login casing and drops an expired status", () => {
    expect(contactStatusOf(view, "Alice", 1_000)?.status).toBe("ooo");
    expect(contactStatusOf(view, "ALICE", 6_000)).toBeUndefined();
    expect(contactStatusOf(view, "nobody", 1_000)).toBeUndefined();
  });
});
