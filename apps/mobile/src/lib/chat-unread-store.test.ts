// The People tab's chat count against a real RpcClient over a fake transport.

import { encodeMessage, PROTOCOL_VERSION } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import { createChatUnreadStore, countUnread } from "./chat-unread-store";
import { createFakeClock } from "./clock";
import type { FakeSocket } from "./fake-transport";
import { createFakeTransport } from "./fake-transport";
import type { Credential, Endpoint } from "./rpc-client";
import { createRpcClient } from "./rpc-client";

const ENDPOINT: Endpoint = { host: "192.168.1.5", port: 4317, fingerprint: "a".repeat(64) };
const CREDENTIAL: Credential = { deviceId: "d".repeat(32), token: "T".repeat(43) };
const A = "a".repeat(22);
const B = "b".repeat(22);

function createEnv() {
  const transport = createFakeTransport();
  const client = createRpcClient({
    transport,
    lockedAtWelcome: false,
    clock: createFakeClock(),
    random: () => 0.5,
    client: "jarvis-mobile-test",
    log: () => {},
  });
  client.connect(ENDPOINT, CREDENTIAL);
  const socket = transport.sockets[transport.sockets.length - 1] as FakeSocket;
  socket.emit({ kind: "open" });
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "welcome", v: PROTOCOL_VERSION, capabilities: ["chat:update"] }),
  });
  return { client, socket };
}

const reqs = (socket: FakeSocket, ch: string) =>
  socket.sent
    .map((text) => JSON.parse(text) as { t: string; id?: number; ch?: string })
    .filter((f) => f.t === "req" && f.ch === ch);

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}
async function answer(socket: FakeSocket, value: unknown, nth: number): Promise<void> {
  const req = reqs(socket, "chat:list")[nth];
  if (!req) throw new Error("no chat:list request");
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "res", id: req.id as number, v: value }),
  });
  await flush();
}

const conv = (id: string, unread: number) => ({
  id,
  kind: "direct",
  members: ["me", "bob"],
  creator: "me",
  unread,
  unreachable: [],
});

describe("countUnread", () => {
  it("adds every conversation's unread and leaves out muted ones", () => {
    const list = [
      { id: "a", unread: 2 },
      { id: "b", unread: 5 },
      { id: "c", unread: 0 },
    ];
    expect(countUnread(list, []).count).toBe(7);
    expect(countUnread(list, ["b"])).toEqual({ count: 2, byConv: { a: 2, b: 5 } });
  });
});

describe("chat unread store", () => {
  it("reads the list, follows chat pushes, and honours mutes", async () => {
    const { client, socket } = createEnv();
    const store = createChatUnreadStore({ client });
    const seen: number[] = [];
    const off = store.subscribe((v) => seen.push(v.count));
    await flush();
    await answer(socket, [conv(A, 2), conv(B, 3)], 0);
    expect(store.get().count).toBe(5);
    store.setMuted([B]);
    expect(store.get().count).toBe(2);
    store.setMuted([]);
    // A reply lands in a thread: the push re-reads the list (after a short debounce).
    socket.emit({
      kind: "message",
      text: encodeMessage({ t: "psh", ch: "chat:update", seq: 1, p: { conv: A } }),
    });
    await new Promise((r) => setTimeout(r, 200));
    await answer(socket, [conv(A, 6), conv(B, 3)], 1);
    expect(store.get().count).toBe(9);
    expect(seen.at(-1)).toBe(9);
    off();
  });
});
