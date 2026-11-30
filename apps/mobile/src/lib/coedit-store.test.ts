// Tests for the phone's Live session store against a real RpcClient driven through a fake
// transport — same infrastructure as collab-store.test.ts.

import { PROTOCOL_VERSION, encodeMessage } from "@jarvis/wire";
import { describe, expect, it } from "vitest";
import { createFakeClock } from "./clock";
import { createCoeditStore, parseCoeditStatus } from "./coedit-store";
import type { FakeSocket } from "./fake-transport";
import { createFakeTransport } from "./fake-transport";
import { t } from "./i18n";
import type { Credential, Endpoint } from "./rpc-client";
import { createRpcClient } from "./rpc-client";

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
    text: encodeMessage({ t: "welcome", v: PROTOCOL_VERSION, capabilities: ["coedit:update"] }),
  });
  return { client, socket };
}

function frames(socket: FakeSocket) {
  return socket.sent.map(
    (text) =>
      JSON.parse(text) as {
        t: string;
        id?: number;
        ch?: string;
        a?: unknown[];
        add?: unknown[];
        drop?: unknown[];
      },
  );
}
const reqs = (socket: FakeSocket, ch: string) =>
  frames(socket).filter((f) => f.t === "req" && f.ch === ch);

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

async function answer(socket: FakeSocket, ch: string, value: unknown, nth = 0): Promise<void> {
  const req = reqs(socket, ch)[nth];
  if (!req) throw new Error(`no request for ${ch}`);
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "res", id: req.id as number, v: value }),
  });
  await flush();
}

async function fail(socket: FakeSocket, ch: string, nth = 0): Promise<void> {
  const req = reqs(socket, ch)[nth];
  if (!req) throw new Error(`no request for ${ch}`);
  socket.emit({
    kind: "message",
    text: encodeMessage({
      t: "err",
      id: req.id as number,
      code: "internal",
      text: "boom",
      language: "en",
    } as never),
  });
  await flush();
}

let seq = 0;
async function push(socket: FakeSocket, payload: unknown): Promise<void> {
  seq += 1;
  socket.emit({
    kind: "message",
    text: encodeMessage({ t: "psh", ch: "coedit:update", seq, p: payload }),
  });
  await flush();
}

const STATUS = {
  owned: [
    {
      sid: "s1",
      project: "app",
      projectKey: "github.com/o/app",
      files: ["a.ts", "b.ts"],
      participants: [
        { login: "bob", state: "joined", color: 1 },
        { login: "carol", state: "invited", color: 2 },
      ],
      conflicts: [],
    },
  ],
  joined: [
    {
      sid: "s2",
      owner: "alice",
      projectKey: "github.com/a/lib",
      files: ["x.ts"],
      color: 1,
      peers: [{ login: "alice", color: 0 }],
      ready: true,
    },
  ],
  invitations: [],
};

async function openLoaded() {
  const env = createEnv();
  const store = createCoeditStore({ client: env.client });
  store.open();
  await flush();
  await answer(env.socket, "coedit:status", STATUS);
  return { ...env, store };
}

describe("createCoeditStore", () => {
  it("reads coedit:status on open and subscribes to coedit:update", async () => {
    const { store, socket } = await openLoaded();
    expect(
      frames(socket).some((f) => f.t === "sub" && JSON.stringify(f.add) === '["coedit:update"]'),
    ).toBe(true);
    const s = store.get();
    expect(s.available).toBe(true);
    expect(s.owned).toEqual([
      {
        sid: "s1",
        project: "app",
        files: 2,
        participants: [
          { login: "bob", state: "joined" },
          { login: "carol", state: "invited" },
        ],
      },
    ]);
    expect(s.joined).toEqual([
      { sid: "s2", owner: "alice", project: "github.com/a/lib", alsoHere: ["alice"] },
    ]);
  });

  it("lists the owner and other participants as also here, never this laptop (UI-5)", async () => {
    const { store, socket } = await openLoaded();
    await push(socket, {
      owned: [],
      joined: [
        {
          sid: "s2",
          owner: "alice",
          me: "bob",
          projectKey: "github.com/a/lib",
          files: [],
          color: 1,
          peers: [
            { login: "Bob", color: 1 },
            { login: "alice", color: 0 },
            { login: "carol", color: 2 },
          ],
          ready: true,
        },
      ],
      invitations: [],
    });
    expect(store.get().joined[0]?.alsoHere).toEqual(["alice", "carol"]);
  });

  it("follows pushes and ignores malformed ones", async () => {
    const { store, socket } = await openLoaded();
    await push(socket, { owned: [], joined: [], invitations: [] });
    expect(store.get().owned).toEqual([]);
    await push(socket, { owned: "x" });
    await push(socket, { owned: [{ sid: 3 }], joined: [], invitations: [] });
    expect(store.get().owned).toEqual([]);
    expect(store.get().joined).toEqual([]);
  });

  it("end() calls coedit:end for an owned session, busy while in flight", async () => {
    const { store, socket } = await openLoaded();
    const p = store.end("s1");
    await flush();
    expect(reqs(socket, "coedit:end")[0]?.a).toEqual([{ sid: "s1" }]);
    expect(store.get().ending).toEqual(["s1"]);
    await answer(socket, "coedit:end", { ok: true });
    await p;
    expect(store.get().ending).toEqual([]);
    expect(store.get().error).toBeUndefined();
  });

  it("end() never targets a session this laptop only joined", async () => {
    const { store, socket } = await openLoaded();
    await store.end("s2");
    expect(reqs(socket, "coedit:end")).toHaveLength(0);
  });

  it("a failed end shows an inline error", async () => {
    const { store, socket } = await openLoaded();
    const p = store.end("s1");
    await flush();
    await fail(socket, "coedit:end");
    await p;
    expect(store.get().error).toBe("coedit.err.end");
  });

  it("a laptop without live sessions hides the section rather than erroring", async () => {
    const env = createEnv();
    const store = createCoeditStore({ client: env.client });
    store.open();
    await flush();
    await fail(env.socket, "coedit:status");
    expect(store.get().available).toBe(false);
    expect(store.get().error).toBeUndefined();
  });

  it("background unsubscribes; foreground reloads", async () => {
    const env = createEnv();
    let handler: ((next: string) => void) | undefined;
    const appState = {
      addEventListener: (_: "change", fn: (next: string) => void) => {
        handler = fn;
        return { remove: () => {} };
      },
    };
    const store = createCoeditStore({ client: env.client, appState });
    store.open();
    await flush();
    await answer(env.socket, "coedit:status", STATUS);
    handler?.("background");
    expect(
      frames(env.socket).some(
        (f) => f.t === "sub" && JSON.stringify(f.drop) === '["coedit:update"]',
      ),
    ).toBe(true);
    await push(env.socket, { owned: [], joined: [], invitations: [] });
    expect(store.get().owned).toHaveLength(1);
    handler?.("active");
    await flush();
    expect(reqs(env.socket, "coedit:status")).toHaveLength(2);
  });

  it("close() ignores later pushes", async () => {
    const { store, socket } = await openLoaded();
    store.close();
    await push(socket, { owned: [], joined: [], invitations: [] });
    expect(store.get().owned).toHaveLength(1);
  });
});

describe("parseCoeditStatus", () => {
  it("cleans logins and names, drops unknown participant states", () => {
    const s = parseCoeditStatus({
      owned: [
        {
          sid: "s1",
          project: "a\u202Epp",
          files: [],
          participants: [
            { login: "b\u200Bob", state: "joined" },
            { login: "x", state: "owner" },
          ],
        },
      ],
      joined: [],
    });
    expect(s?.owned[0]?.project).toBe("app");
    expect(s?.owned[0]?.participants).toEqual([{ login: "bob", state: "joined" }]);
  });

  it("reads invitations, dropping malformed ones; older laptops send none", () => {
    const s = parseCoeditStatus({
      owned: [],
      joined: [],
      invitations: [
        { sid: "s9", owner: "al\u200Bice", projectKey: "shared", files: ["a", "b"], expiresAt: 9 },
        { sid: "s8", owner: 3, projectKey: "x", files: [], expiresAt: 1 },
      ],
    });
    expect(s?.invitations).toEqual([
      { sid: "s9", owner: "alice", project: "shared", files: 2, expiresAt: 9 },
    ]);
    expect(parseCoeditStatus({ owned: [], joined: [] })?.invitations).toEqual([]);
  });

  it("caps list lengths", () => {
    const many = Array.from({ length: 50 }, (_, i) => ({
      sid: `s${i}`,
      project: "p",
      files: [],
      participants: [],
    }));
    expect(parseCoeditStatus({ owned: many, joined: [] })?.owned).toHaveLength(16);
  });

  it("rejects non-objects", () => {
    expect(parseCoeditStatus(null)).toBeUndefined();
    expect(parseCoeditStatus([])).toBeUndefined();
    expect(parseCoeditStatus({ owned: [], joined: "x" })).toBeUndefined();
  });
});

describe("coedit i18n", () => {
  it("isolates the @login in Arabic", () => {
    expect(t("ar", "coedit.joinedWith", { login: "alice" })).toContain("\u2066@alice\u2069");
  });
});
