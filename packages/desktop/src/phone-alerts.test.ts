import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alertsProof } from "@jarvis/remote/listen";
import { type AlertEvent, type AlertsGrant, alertsProofText } from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CallEvent } from "./core/collab-calls.js";
import { createPhoneAlerts, type PhoneAlerts, type PhoneAlertsDeps } from "./phone-alerts.js";
import { CHANNEL_POLICY } from "./remote-policy.js";

// Windows has no file modes.
const onWindows = process.platform === "win32";

let dir: string;
const open: PhoneAlerts[] = [];
const declined: string[] = [];
const setting = { status: "available", previews: true, details: true };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "alerts-"));
  declined.length = 0;
  Object.assign(setting, { status: "available", previews: true, details: true });
});
afterEach(async () => {
  for (const a of open.splice(0)) await a.close();
  await rm(dir, { recursive: true, force: true });
});

function make(over: Partial<PhoneAlertsDeps> = {}): PhoneAlerts {
  const alerts = createPhoneAlerts({
    isPhone: true,
    file: join(dir, "phone-alerts.json"),
    nameOf: (login) => (login === "alice" ? "Alice Example" : undefined),
    status: () => setting.status,
    previews: () => setting.previews,
    details: () => setting.details,
    decline: (device, call) => declined.push(`${device} ${call}`),
    log: () => {},
    ...over,
  });
  open.push(alerts);
  return alerts;
}

async function grantFor(alerts: PhoneAlerts, device = "dev-1"): Promise<AlertsGrant> {
  const reply = await alerts.issue(device);
  if (!reply.ok) throw new Error(reply.error);
  return reply.grant;
}

/** A client of the listener: `events` fills up, `closed` resolves with the close code. */
async function connect(grant: AlertsGrant, key = grant.key) {
  const socket = new WebSocket(`ws://127.0.0.1:${grant.port}`);
  const events: AlertEvent[] = [];
  const closed = new Promise<number>((resolve) =>
    socket.addEventListener("close", (e) => resolve(e.code)),
  );
  const nonce = "a".repeat(32);
  const ready = new Promise<boolean>((resolve) => {
    socket.addEventListener("message", (e) => {
      const frame = JSON.parse(String(e.data));
      if (frame.t === "challenge") {
        const proof = alertsProof(
          key,
          alertsProofText("app", grant.port, nonce, frame.nonce as string),
        );
        socket.send(JSON.stringify({ t: "auth", proof }));
      } else if (frame.t === "ready") resolve(true);
      else if (frame.t === "event") events.push(frame.event);
    });
    void closed.then(() => resolve(false));
  });
  socket.addEventListener("error", () => {});
  socket.addEventListener("open", () =>
    socket.send(JSON.stringify({ t: "hello", id: grant.id, nonce })),
  );
  return { socket, events, closed, ready: await ready };
}

const tick = () => new Promise((r) => setTimeout(r, 50));
const ring = (phase = "ringing", status = "ringing"): CallEvent =>
  ({
    type: "update",
    call: {
      call: "c1",
      kind: "audio",
      direction: "in",
      self: "me",
      caller: "alice",
      phase,
      status: { me: status },
    },
  }) as unknown as CallEvent;

describe("This phone's alerts", () => {
  it("is refused on a laptop, which never listens and writes nothing", async () => {
    const alerts = make({ isPhone: false });
    expect(await alerts.issue("dev-1")).toEqual({ ok: false, error: "not-this-phone" });
    await expect(stat(join(dir, "phone-alerts.json"))).rejects.toThrow();
  });

  it.skipIf(onWindows)(
    "keeps the key in a 0600 file and works again after a restart on the same port",
    async () => {
      const first = make();
      const grant = await grantFor(first);
      expect((await stat(join(dir, "phone-alerts.json"))).mode & 0o777).toBe(0o600);
      await first.close();
      const second = make();
      await second.ready;
      expect((await connect(grant)).ready).toBe(true);
    },
  );

  it("rings, replays a ringing call to a new connection, and takes a decline", async () => {
    const alerts = make();
    const grant = await grantFor(alerts);
    alerts.call(ring());
    const client = await connect(grant);
    await tick();
    expect(client.events).toEqual([
      { type: "call", call: "c1", from: "Alice Example", login: "alice", kind: "audio" },
    ]);
    client.socket.send(JSON.stringify({ t: "decline", call: "other" }));
    client.socket.send(JSON.stringify({ t: "decline", call: "c1" }));
    await tick();
    expect(declined).toEqual(["dev-1 c1"]);
    alerts.call({ type: "ended", call: "c1", reason: "cancelled" } as unknown as CallEvent);
    await tick();
    expect(client.events.at(-1)).toEqual({ type: "call-end", call: "c1", missed: true });
  });

  it("follows previews, names and do not disturb", async () => {
    const alerts = make();
    const client = await connect(await grantFor(alerts));
    const message = { login: "Alice", name: "Alice Example", preview: "lunch?", conv: "v1" };
    alerts.message(message);
    setting.previews = false;
    alerts.message(message);
    setting.details = false;
    alerts.asking("shop", "claude-work");
    alerts.installed(1);
    setting.status = "busy";
    alerts.message(message);
    setting.status = "dnd";
    alerts.message(message);
    alerts.asking("shop", "claude-work");
    alerts.installed(0);
    await tick();
    expect(client.events).toEqual([
      { type: "message", login: "alice", from: "Alice Example", text: "lunch?", conv: "v1" },
      { type: "message", login: "alice", from: "@Alice", conv: "v1" },
      { type: "asking", id: expect.any(String) },
      { type: "installed", failed: 1 },
    ]);
  });

  it("refuses every channel there is, and any other frame", async () => {
    const alerts = make();
    const grant = await grantFor(alerts);
    const channels = Object.keys(CHANNEL_POLICY);
    expect(channels.length).toBeGreaterThan(300);
    const frames = [
      ...channels.map((ch) => ({ t: "req", id: 1, ch, a: [] })),
      ...channels.map((ch) => ({ t: ch, call: "c1" })),
      { t: "sub", add: ["chat:update"] },
      { t: "hello", id: grant.id, nonce: "a".repeat(32) },
    ];
    alerts.call(ring());
    for (let i = 0; i < frames.length; i += 25) {
      await Promise.all(
        frames.slice(i, i + 25).map(async (frame) => {
          // Never more unproven sockets than the listener keeps.
          const client = await connectInTurn(grant);
          client.socket.send(JSON.stringify(frame));
          expect(await client.closed).toBe(4401);
        }),
      );
    }
    expect(declined).toEqual([]);
  }, 60_000);

  it("gives nothing to a wrong key, a revoked grant or another core's grant", async () => {
    const alerts = make();
    const grant = await grantFor(alerts);
    expect((await connect(grant, "0".repeat(64))).ready).toBe(false);
    const live = await connect(grant);
    await alerts.revoke("dev-1");
    expect(await live.closed).toBe(4401);
    await expect(readFile(join(dir, "phone-alerts.json"))).rejects.toThrow();
    expect((await connect(grant)).ready).toBe(false);
    const other = await grantFor(alerts, "dev-2");
    expect((await connect({ ...grant, port: other.port })).ready).toBe(false);
  });
});

let turn: Promise<unknown> = Promise.resolve();
function connectInTurn(grant: AlertsGrant): ReturnType<typeof connect> {
  const next = turn.then(() => connect(grant));
  turn = next;
  return next;
}
