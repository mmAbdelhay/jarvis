import { describe, expect, it } from "vitest";
import { createMachineSessions } from "./machine-sessions";

const endpoint = { host: "h", port: 1, fingerprint: "f".repeat(64) };

function world() {
  const log: string[] = [];
  const clients = new Map<string | null, ReturnType<typeof client>>();
  function client(id: string | null) {
    let state = "idle";
    return {
      state: () => state,
      connect: () => {
        state = "open";
        log.push(`connect ${id}`);
      },
      disconnect: () => {
        state = "closed";
        log.push(`disconnect ${id}`);
      },
      setAppActive: () => {},
      retryNow: () => log.push(`retry ${id}`),
    };
  }
  const store = {
    load: async (id: string) =>
      id === "gone"
        ? undefined
        : { record: { ...endpoint }, credential: { deviceId: id, token: "t" } },
    refreshKey: (id: string) => id,
  };
  let built = 0;
  const sessions = createMachineSessions({
    store: store as never,
    buildScope(id) {
      built += 1;
      const made = client(id);
      clients.set(id, made);
      return {
        id,
        client: made,
        connectionStore: { dispose: () => {} },
        authSession: { dispose: () => {}, setAppActive: () => {}, setIdleMs: () => {} },
      } as never;
    },
    prepareSwitch: () => {},
    switchAbandoned: () => {},
    log: () => {},
  });
  return { sessions, log, built: () => built };
}

describe("borrowing a second connection", () => {
  it("connects the machine's own scope off screen, once, and closes it on the last release", async () => {
    const w = world();
    const first = await w.sessions.borrow("laptop");
    const again = await w.sessions.borrow("laptop");
    expect(again?.client).toBe(first?.client);
    // The null scope and the laptop's.
    expect(w.built()).toBe(2);
    expect(w.log).toEqual(["connect laptop"]);
    first?.release();
    // Held until the last borrower lets go.
    expect(w.log).toEqual(["connect laptop"]);
    again?.release();
    expect(w.log).toEqual(["connect laptop", "disconnect laptop"]);
    expect(w.sessions.current().id).toBeNull();
  });

  it("hurries only the machine asked for, once it has a client", async () => {
    const w = world();
    w.sessions.retryNow("laptop");
    await w.sessions.borrow("laptop");
    await w.sessions.borrow("phone");
    w.log.length = 0;
    w.sessions.retryNow("phone");
    expect(w.log).toEqual(["retry phone"]);
  });

  it("answers nothing for a machine that is not held", async () => {
    const w = world();
    expect(await w.sessions.borrow("gone")).toBeUndefined();
  });
});
