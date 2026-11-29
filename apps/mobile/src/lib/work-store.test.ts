// Tests for the phone's Working together store, against a real RpcClient
// driven through a fake transport — same infrastructure as collab-store.test.ts.

import { encodeMessage, PROTOCOL_VERSION } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import { createFakeClock } from "./clock";
import type { FakeSocket } from "./fake-transport";
import { createFakeTransport } from "./fake-transport";
import { t } from "./i18n";
import type { Credential, Endpoint } from "./rpc-client";
import { createRpcClient } from "./rpc-client";
import { diffLines, MAX_DIFF_LINES } from "./work-diff";
import { cleanBlock, createWorkStore, parseCard, parseSnapshot, reasonKey } from "./work-store";

const ENDPOINT: Endpoint = { host: "192.168.1.5", port: 4317, fingerprint: "a".repeat(64) };
const CREDENTIAL: Credential = { deviceId: "d".repeat(32), token: "T".repeat(43) };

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
    text: encodeMessage({ t: "welcome", v: PROTOCOL_VERSION, capabilities: ["work:update"] }),
  });
  return { client, socket };
}

function reqs(socket: FakeSocket, ch?: string) {
  return socket.sent
    .map((text) => JSON.parse(text) as { t: string; id?: number; ch?: string; a?: unknown[] })
    .filter((f) => f.t === "req" && (ch === undefined || f.ch === ch));
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

async function answer(socket: FakeSocket, ch: string, value: unknown, nth = 0): Promise<void> {
  const req = reqs(socket, ch)[nth];
  if (!req) throw new Error(`no request for ${ch} #${nth}`);
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "res", id: req.id as number, v: value }),
  });
  await flush();
}

let seq = 0;
async function push(socket: FakeSocket, payload: unknown): Promise<void> {
  seq += 1;
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "psh", ch: "work:update", seq, p: payload }),
  });
  await flush();
}

const CARD = {
  id: "c1",
  kind: "agent-msg",
  login: "bob",
  project: "github.com/acme/app",
  projectName: "app",
  state: "pending",
  at: 1,
  text: "hi\u202Eevil\u0007\nline two",
};
const SNAP = { cards: [CARD], outgoing: [], shares: [], viewing: [] };
const VIEW = {
  id: "v1",
  login: "carol",
  kind: "terminal",
  title: "web · terminal",
  state: "live",
  seq: 0,
  at: 1,
};

function openStore() {
  const env = createEnv();
  const store = createWorkStore({ client: env.client });
  store.open();
  return { ...env, store };
}

describe("work-store parsing", () => {
  it("cleans a contact's text but keeps its lines", () => {
    expect(parseCard(CARD)?.text).toBe("hievil\nline two");
    expect(cleanBlock("a\tb\r\n", 10)).toBe("a\tb\n");
  });

  it("drops a malformed card and refuses a malformed snapshot", () => {
    expect(parseCard({ ...CARD, id: "../x" })).toBeUndefined();
    expect(parseCard({ ...CARD, state: "owned" })).toBeUndefined();
    expect(parseSnapshot({ ...SNAP, cards: [CARD, { id: 1 }] })?.cards).toHaveLength(1);
    expect(parseSnapshot({ cards: [] })).toBeUndefined();
  });

  it("maps refusal codes to translated text", () => {
    expect(t("en", reasonKey("no-role"))).toContain("role");
    expect(t("ar", reasonKey("symlink"))).toBe(t("ar", "work.fail.refused"));
    expect(reasonKey("<b>")).toBe("work.fail.generic");
  });

  it("caps the diff listing", () => {
    const big = Array.from({ length: MAX_DIFF_LINES + 5 }, (_, i) => `+${i}`).join("\n");
    const { lines, more } = diffLines(`diff --git a/x b/x\n@@ -0,0 +1 @@\n${big}\n`);
    expect(lines[0]?.kind).toBe("head");
    expect(lines[1]?.kind).toBe("hunk");
    expect(lines[2]?.kind).toBe("add");
    expect(more).toBe(7);
  });
});

describe("createWorkStore", () => {
  it("loads cards, subscribes to work:update and follows pushes", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", SNAP);
    expect(store.get().phase).toBe("ready");
    expect(store.get().cards[0]?.id).toBe("c1");
    expect(socket.sent.some((s) => s.includes('"sub"') && s.includes("work:update"))).toBe(true);
    await push(socket, { ...SNAP, cards: [{ ...CARD, state: "reply-ready", reply: "ok" }] });
    expect(store.get().cards[0]?.reply).toBe("ok");
    await push(socket, { garbage: true });
    expect(store.get().cards).toHaveLength(1);
  });

  it("approves without an edited diff and reports a refusal", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", SNAP);
    const done = store.approve("c1");
    expect(reqs(socket, "work:approve")[0]?.a).toEqual([{ id: "c1" }]);
    expect(store.get().busy).toEqual(["c1"]);
    await answer(socket, "work:approve", { ok: false, reason: "no-role" });
    await done;
    expect(store.get().busy).toEqual([]);
    expect(store.get().error).toBe("work.fail.no-role");
    expect(reqs(socket, "work:cards")).toHaveLength(2);
  });

  it("sends a reply, rejects, and stops a share by id", async () => {
    const { socket, store } = openStore();
    void store.sendReply("c1");
    void store.reject("c2");
    void store.stopShare("s1");
    expect(reqs(socket, "work:sendReply")[0]?.a).toEqual([{ id: "c1" }]);
    expect(reqs(socket, "work:reject")[0]?.a).toEqual([{ id: "c2" }]);
    expect(reqs(socket, "work:shareStop")[0]?.a).toEqual([{ id: "s1" }]);
  });

  it("reads a watched share's text when its seq moves", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", { ...SNAP, viewing: [VIEW] });
    store.watch("v1");
    expect(reqs(socket, "work:viewing")[0]?.a).toEqual([{ id: "v1" }]);
    await answer(socket, "work:viewing", [{ ...VIEW, text: "$ ls\u202E\n" }]);
    expect(store.get().watchText).toBe("$ ls\n");
    await push(socket, { ...SNAP, viewing: [VIEW] });
    expect(reqs(socket, "work:viewing")).toHaveLength(1);
    await push(socket, { ...SNAP, viewing: [{ ...VIEW, seq: 1 }] });
    expect(reqs(socket, "work:viewing")).toHaveLength(2);
    await push(socket, { ...SNAP, viewing: [] });
    expect(store.get().watching).toBeUndefined();
  });

  it("stops listening when closed", async () => {
    const { socket, store } = openStore();
    await answer(socket, "work:cards", SNAP);
    store.close();
    await push(socket, { ...SNAP, cards: [] });
    expect(store.get().cards).toHaveLength(1);
    expect(store.get().phase).toBe("idle");
  });
});
