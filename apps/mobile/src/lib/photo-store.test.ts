import { describe, expect, it } from "vitest";
import { createFakeRpc, flush } from "./fake-rpc";
import { createPhotoStore, MAX_ENTRIES, RETRY_MS, REVALIDATE_MS } from "./photo-store";

const A = "data:image/png;base64,AAAA";
const B = "data:image/png;base64,BBBB";

function setup() {
  const rpc = createFakeRpc();
  let t = 1_000;
  const store = createPhotoStore({ client: rpc.client, now: () => t });
  let changed = 0;
  store.subscribe(() => changed++);
  return { rpc, store, advance: (ms: number) => (t += ms), changes: () => changed };
}

describe("photo store", () => {
  it("is undefined (initials) at first, asks the laptop once, then serves the photo", async () => {
    const s = setup();
    s.rpc.answer("collab:photo", () => ({ rev: "aa", data: A }));
    expect(s.store.get("Alice")).toBeUndefined();
    expect(s.store.get("alice")).toBeUndefined();
    await flush();
    expect(s.rpc.calls).toHaveLength(1);
    expect(s.rpc.calls[0]?.args).toEqual([{ login: "Alice" }]);
    expect(s.store.get("ALICE")).toBe(A);
    expect(s.changes()).toBe(1);
  });

  it("revalidates after ten minutes with the held revision; unchanged keeps the photo", async () => {
    const s = setup();
    s.rpc.answer("collab:photo", () => ({ rev: "aa", data: A }));
    s.store.get("alice");
    await flush();
    s.advance(REVALIDATE_MS - 1);
    s.store.get("alice");
    expect(s.rpc.calls).toHaveLength(1);
    s.advance(2);
    s.rpc.answer("collab:photo", () => ({ rev: "aa" }));
    expect(s.store.get("alice")).toBe(A);
    await flush();
    expect(s.rpc.calls[1]?.args).toEqual([{ login: "alice", have: "aa" }]);
    expect(s.store.get("alice")).toBe(A);
  });

  it("a changed photo replaces the old one (invalidation)", async () => {
    const s = setup();
    s.rpc.answer("collab:photo", () => ({ rev: "aa", data: A }));
    s.store.get("alice");
    await flush();
    s.advance(REVALIDATE_MS + 1);
    s.rpc.answer("collab:photo", () => ({ rev: "bb", data: B }));
    s.store.get("alice");
    await flush();
    expect(s.store.get("alice")).toBe(B);
  });

  it("no photo (null) or a failure is remembered for two minutes, then retried", async () => {
    const s = setup();
    s.rpc.answer("collab:photo", () => null);
    s.store.get("bob");
    await flush();
    s.store.get("bob");
    expect(s.rpc.calls).toHaveLength(1);
    s.advance(RETRY_MS + 1);
    s.store.get("bob");
    await flush();
    expect(s.rpc.calls).toHaveLength(2);
    expect(s.store.get("bob")).toBeUndefined();
  });

  it("a retry after a miss asks the laptop to skip its backoff; the first ask does not", async () => {
    const s = setup();
    s.rpc.answer("collab:photo", () => null);
    s.store.get("bob");
    await flush();
    s.advance(RETRY_MS + 1);
    s.store.get("bob");
    await flush();
    expect(s.rpc.calls[0]?.args).toEqual([{ login: "bob" }]);
    expect(s.rpc.calls[1]?.args).toEqual([{ login: "bob", force: true }]);
  });

  it("refuses a malformed reply (not an image data URL, bad revision) and a bad login", async () => {
    const s = setup();
    s.rpc.answer("collab:photo", () => ({ rev: "aa", data: "data:text/html;base64,AAAA" }));
    s.store.get("eve");
    await flush();
    expect(s.store.get("eve")).toBeUndefined();
    expect(s.store.get("../x")).toBeUndefined();
    expect(s.rpc.calls).toHaveLength(1);
  });

  it("an old laptop with no channel just shows initials", async () => {
    const s = setup();
    s.store.get("alice");
    await flush();
    expect(s.store.get("alice")).toBeUndefined();
  });

  it("is capped", async () => {
    const s = setup();
    s.rpc.answer("collab:photo", () => ({ rev: "aa", data: A }));
    for (let i = 0; i < MAX_ENTRIES + 5; i++) {
      s.store.get(`u${i}`);
      await flush();
    }
    expect(s.store.get("u0")).toBeUndefined();
    expect(s.store.get(`u${MAX_ENTRIES + 4}`)).toBe(A);
  });
});
