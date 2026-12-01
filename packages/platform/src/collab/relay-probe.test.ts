import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { loadOrCreateDeviceKey } from "./device-key.js";
import { probeRelayChallenge } from "./relay-probe.js";
import { createRendezvousClient } from "./rendezvous-client.js";

type Relay = { url: string; close(): Promise<void> };
type StartRelay = (o: { host: string; port: number; iceServers: unknown[] }) => Promise<Relay>;
const specifier = "@jarvis/rendezvous/node";
const startRelay = async (): Promise<Relay> => {
  const mod = (await import(/* @vite-ignore */ specifier)) as { startNodeRendezvous: StartRelay };
  return mod.startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
};

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

describe("probeRelayChallenge", () => {
  it("answers ok with a latency from a real relay, and never takes over the mailbox", async () => {
    const relay = await startRelay();
    cleanups.push(() => relay.close());
    const dir = mkdtempSync(join(tmpdir(), "probe-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const key = await loadOrCreateDeviceKey(join(dir, "device-key"));
    const client = createRendezvousClient({ url: relay.url, key });
    cleanups.push(() => client.close());
    await new Promise<void>((resolve) => {
      client.onState((s) => {
        if (s === "ready") resolve();
      });
    });

    const result = await probeRelayChallenge(relay.url);
    expect(result.ok).toBe(true);
    expect(result.ok && result.latencyMs).toBeGreaterThanOrEqual(0);
    await new Promise((r) => setTimeout(r, 50));
    expect(client.state()).toEqual({ state: "ready" });
  });

  it("refused when nothing listens", async () => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise((r) => wss.once("listening", r));
    const port = (wss.address() as AddressInfo).port;
    await new Promise((r) => wss.close(r));
    expect(await probeRelayChallenge(`ws://127.0.0.1:${port}/v1/mailbox`)).toEqual({
      ok: false,
      reason: "refused",
    });
  });

  it("not-a-relay when the first frame is not a challenge", async () => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    cleanups.push(() => new Promise<void>((r) => wss.close(() => r())));
    wss.on("connection", (ws) => ws.send(JSON.stringify({ hello: 1 })));
    await new Promise((r) => wss.once("listening", r));
    const port = (wss.address() as AddressInfo).port;
    expect(await probeRelayChallenge(`ws://127.0.0.1:${port}/v1/mailbox`)).toEqual({
      ok: false,
      reason: "not-a-relay",
    });
  });

  it("timeout when the relay never speaks", async () => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    cleanups.push(() => new Promise<void>((r) => wss.close(() => r())));
    await new Promise((r) => wss.once("listening", r));
    const port = (wss.address() as AddressInfo).port;
    expect(
      await probeRelayChallenge(`ws://127.0.0.1:${port}/v1/mailbox`, { timeoutMs: 80 }),
    ).toEqual({ ok: false, reason: "timeout" });
  });
});
