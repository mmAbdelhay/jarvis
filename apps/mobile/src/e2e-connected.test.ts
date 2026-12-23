// Connected-mode notifications over the real RpcClient and a fake transport (the
// e2e-background.test.ts setup): backgrounding drops every subscription unless the notifier pins
// its four feeds (it does, while the foreground service runs), a screen's own unsubscribe never
// silences the notifier (ref-counted), and an idle lock is said out loud.
import { PROTOCOL_VERSION, encodeMessage } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import { type LocalNote, type NotifySink, createConnectedNotifier } from "./lib/connected-notifier";
import { createFakeClock } from "./lib/clock";
import { flush } from "./lib/fake-rpc";
import { createFakeTransport, type FakeSocket } from "./lib/fake-transport";
import { createRpcClient } from "./lib/rpc-client";

const FEEDS = ["chat:update", "call:event", "collab:update", "work:update"];
const CONV = "a".repeat(22);

type Frame = { t: string; id: number; ch: string; add?: unknown[]; drop?: unknown[] };
const frames = (socket: FakeSocket): Frame[] =>
  socket.sent.map((text) => JSON.parse(text) as Frame);
const onWire = (socket: FakeSocket): string[] => {
  const live = new Set<string>();
  for (const f of frames(socket)) {
    if (f.t !== "sub") continue;
    for (const a of f.add ?? []) live.add(String(a));
    for (const d of f.drop ?? []) live.delete(String(d));
  }
  return [...live].sort();
};
const answered = new WeakMap<FakeSocket, Set<number>>();
/** Answers every not-yet-answered request whose channel has a scripted value. */
function answerAll(socket: FakeSocket, values: Record<string, unknown>): void {
  const done = answered.get(socket) ?? new Set<number>();
  answered.set(socket, done);
  for (const f of frames(socket)) {
    if (f.t !== "req" || !(f.ch in values) || done.has(f.id)) continue;
    done.add(f.id);
    socket.emit({
      kind: "message",
      text: encodeMessage({ t: "res", id: f.id, v: values[f.ch] }),
    });
  }
}
let seq = 0;
const push = (socket: FakeSocket, ch: string, p: unknown) =>
  socket.emit({ kind: "message", text: encodeMessage({ t: "psh", ch, seq: ++seq, p }) });

const conversation = (unread: number) => [
  {
    id: CONV,
    kind: "direct",
    members: ["alice", "me"],
    unread,
    last: { from: "alice", at: 1, text: "ping" },
    unreachable: [],
    cantReach: [],
  },
];

function setup(foreground: () => boolean = () => true) {
  const transport = createFakeTransport();
  const client = createRpcClient({
    transport,
    lockedAtWelcome: false,
    clock: createFakeClock(),
    random: () => 0.5,
    client: "connected-test",
    log: () => undefined,
  });
  client.connect(
    { host: "192.168.1.5", port: 4317, fingerprint: "a".repeat(64) },
    { deviceId: "d".repeat(32), token: "T".repeat(43) },
  );
  const socket = transport.sockets[0] as FakeSocket;
  socket.emit({ kind: "open" });
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "welcome", v: PROTOCOL_VERSION, capabilities: FEEDS }),
  });
  const shown: LocalNote[] = [];
  const cancelled: string[] = [];
  const sink: NotifySink = {
    show: async (n) => void shown.push(n),
    cancel: async (id) => void cancelled.push(id),
    showCall: async () => undefined,
    cancelCall: async () => undefined,
  };
  const notifier = createConnectedNotifier({
    client,
    sink,
    language: () => "en",
    previews: () => true,
    volume: () => "normal",
    foreground,
    viewing: () => undefined,
    nameOf: () => undefined,
    log: () => undefined,
  });
  const reads = {
    "collab:status": { state: "signed-in", login: "me" },
    "collab:requests": [],
    "work:cards": { cards: [], shares: [], viewing: [], grants: [], sent: [] },
    "fixroom:pending": [],
    "chat:list": conversation(0),
    "chat:threads": [],
  };
  return { client, socket, shown, cancelled, notifier, reads };
}

describe("connected mode in the background", () => {
  it("without the foreground service a background drops every feed (nothing could arrive)", async () => {
    const t = setup();
    t.notifier.start();
    await flush();
    answerAll(t.socket, t.reads);
    await flush();
    expect(onWire(t.socket)).toEqual([...FEEDS].sort());
    t.client.setAppActive(false);
    expect(onWire(t.socket)).toEqual([]);
    t.notifier.stop();
  });

  it("with it, the four feeds stay on the wire in the background and a message notifies", async () => {
    const t = setup(() => false);
    t.notifier.setKeepAlive(true);
    t.notifier.start();
    await flush();
    // The silent baseline: the requests and the first chat list.
    for (let i = 0; i < 3; i++) {
      answerAll(t.socket, t.reads);
      await flush();
    }
    t.client.setAppActive(false);
    expect(onWire(t.socket)).toEqual([...FEEDS].sort());
    expect(t.client.state()).toBe("open");

    // A message arrives while the app is away.
    push(t.socket, "chat:update", { conv: CONV });
    await flush();
    answerAll(t.socket, { ...t.reads, "chat:list": conversation(1) });
    await flush();
    expect(t.shown).toHaveLength(1);
    expect(t.shown[0]).toMatchObject({ body: "@alice: ping", data: { kind: "chat", conv: CONV } });
    t.notifier.stop();
  });

  it("turning the service off releases the pins: the background drops them again", async () => {
    const t = setup(() => false);
    t.notifier.setKeepAlive(true);
    t.notifier.start();
    await flush();
    t.client.setAppActive(false);
    expect(onWire(t.socket)).toEqual([...FEEDS].sort());
    t.notifier.setKeepAlive(false);
    expect(onWire(t.socket)).toEqual([]);
    t.notifier.stop();
  });

  it("a screen unsubscribing from chat:update never silences the notifier (ref-counted)", async () => {
    const t = setup();
    t.notifier.start();
    await flush();
    t.client.subscribe("chat:update"); // a screen store
    t.client.unsubscribe("chat:update");
    expect(onWire(t.socket)).toContain("chat:update");
    t.notifier.stop();
    expect(onWire(t.socket)).toEqual([]);
  });

  it("an idle lock while away says so once, and clears when the app is unlocked", async () => {
    const t = setup(() => false);
    t.notifier.start();
    await flush();
    t.client.lock();
    await flush();
    expect(t.shown).toHaveLength(1);
    expect(t.shown[0]).toMatchObject({
      id: "locked",
      channel: "quiet",
      body: "Jarvis locked itself. Open it to keep notifications coming.",
      data: { kind: "home" },
    });
    t.client.unlock();
    await flush();
    expect(t.cancelled).toContain("locked");
    t.notifier.stop();
  });

  it("an idle lock while the app is on screen needs no notification", async () => {
    const t = setup(() => true);
    t.notifier.start();
    await flush();
    t.client.lock();
    await flush();
    expect(t.shown).toEqual([]);
    t.notifier.stop();
  });
});
