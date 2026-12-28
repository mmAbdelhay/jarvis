import { describe, expect, it } from "vitest";
import { openPairing, PAIR_LIMIT_MS } from "./pair.mjs";

function fake(requests: string[]) {
  const calls: unknown[][] = [];
  let now = 0;
  let pairing: Record<string, unknown> = { kind: "closed" };
  const client = {
    closed: false,
    async invoke(channel: string, args: unknown[]) {
      if (channel === "remote:pair") {
        pairing = { kind: "open", uri: "jarvis://pair?x", expiresAt: 120_000 };
        return { ok: true };
      }
      if (channel === "remote:status") return { pairing };
      calls.push([channel, ...args]);
      pairing = { kind: "closed" };
      return true;
    },
    close() {
      client.closed = true;
    },
  };
  const deps = {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
      const deviceName = requests.shift();
      if (deviceName !== undefined) {
        pairing = { kind: "confirming", requestId: "r1", deviceName };
      }
    },
  };
  return { client, deps, calls };
}

describe("pairing", () => {
  it("approves exactly the named device, once", async () => {
    const { client, deps, calls } = fake(["This phone", "This phone"]);
    const pairing = await openPairing(client, "This phone", deps);
    expect(pairing.link).toBe("jarvis://pair?x");
    expect(await pairing.done).toBe("approved");
    expect(calls).toEqual([["remote:decidePair", "r1", true]]);
    expect(client.closed).toBe(true);
  });

  it.each(["this phone", "This phone ", "Other"])("declines %j", async (name) => {
    const { client, deps, calls } = fake([name]);
    const pairing = await openPairing(client, "This phone", deps);
    expect(await pairing.done).toBe("wrong-device");
    expect(calls).toEqual([["remote:decidePair", "r1", false]]);
  });

  it("closes pairing when nobody asks", async () => {
    const { client, deps, calls } = fake([]);
    const pairing = await openPairing(client, "This phone", deps);
    expect(await pairing.done).toBe("closed");
    expect(deps.now()).toBeGreaterThanOrEqual(PAIR_LIMIT_MS);
    expect(calls).toEqual([["remote:cancelPair"]]);
  });

  it("waits for a bridge that is still starting", async () => {
    const { client, deps } = fake([]);
    let refusals = 3;
    const invoke = client.invoke;
    client.invoke = async (channel: string, args: unknown[]) =>
      channel === "remote:pair" && refusals-- > 0
        ? { ok: false, text: "no" }
        : invoke(channel, args);
    expect((await openPairing(client, "x", deps)).link).toBe("jarvis://pair?x");
  });

  it("fails when pairing cannot open", async () => {
    const client = { invoke: async () => ({ ok: false, text: "off" }), close() {} };
    await expect(openPairing(client, "x", fake([]).deps)).rejects.toMatchObject({
      code: "pairing-unavailable",
    });
  });
});
