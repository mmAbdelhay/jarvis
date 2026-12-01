import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DeviceKey, loadOrCreateDeviceKey } from "@jarvis/platform";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker, {
  type CfWebSocket,
  type DurableObjectNamespace,
  type DurableObjectState,
  type Env,
  Gateway,
  iceServers,
  Mailbox,
} from "./worker.js";

// The Worker runs only on workerd, so these tests drive the real Gateway and
// Mailbox classes through fakes of the three runtime pieces they touch:
// WebSocketPair, Durable Object namespaces (one instance per name, with a
// storage map that outlives the instance to model eviction), and the
// Workers-only `webSocket` field on a 101 Response.

type Frame = Record<string, unknown>;
const HOST = "jarvis-relay.alice.workers.dev";
const ID = (n: string) => n.padEnd(22, "_");

class FakeSocket implements CfWebSocket {
  peer?: FakeSocket;
  accepted = false;
  closed?: { code?: number; reason?: string };
  readonly received: string[] = [];
  private readonly listeners = {
    message: [] as ((ev: { data: unknown }) => void)[],
    close: [] as (() => void)[],
  };
  accept() {
    this.accepted = true;
  }
  send(text: string) {
    if (this.closed) throw new Error("closed");
    this.peer?.received.push(text);
  }
  close(code?: number, reason?: string) {
    if (this.closed) return;
    this.closed = { code, reason };
    for (const s of [this, this.peer]) {
      if (!s) continue;
      if (s !== this) s.closed = { code, reason };
      for (const cb of s.listeners.close) cb();
    }
  }
  addEventListener(type: "message" | "close", cb: never) {
    (this.listeners[type] as unknown[]).push(cb);
  }
  /** Client side: deliver `text` to the server half. */
  deliver(data: unknown) {
    for (const cb of this.peer?.listeners.message ?? []) cb({ data });
  }
}

class FakePair {
  0: FakeSocket;
  1: FakeSocket;
  constructor() {
    this[0] = new FakeSocket();
    this[1] = new FakeSocket();
    this[0].peer = this[1];
    this[1].peer = this[0];
  }
}

const NativeResponse = Response;
class WorkerResponse extends NativeResponse {
  webSocket?: FakeSocket;
  constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: FakeSocket }) {
    // Node refuses status 101; the Workers runtime allows it with `webSocket`.
    super(body, init?.status === 101 ? { status: 200 } : init);
    this.webSocket = init?.webSocket;
  }
}

type Ctor = new (state: DurableObjectState, env: Env) => { fetch(r: Request): Promise<Response> };

function namespace(Class: Ctor, envRef: () => Env) {
  const instances = new Map<string, InstanceType<Ctor>>();
  const storages = new Map<string, Map<string, unknown>>();
  const ns: DurableObjectNamespace & { evict(name: string): void; instances: typeof instances } = {
    instances,
    idFromName: (name) => name,
    get: (id) => ({
      fetch: async (request: Request) => {
        const name = id as string;
        let inst = instances.get(name);
        if (!inst) {
          let store = storages.get(name);
          if (!store) {
            store = new Map();
            storages.set(name, store);
          }
          const s = store;
          inst = new Class(
            {
              id: name,
              storage: {
                get: async <T>(k: string) => s.get(k) as T | undefined,
                put: async <T>(k: string, v: T) => {
                  s.set(k, v);
                },
                delete: async (k: string) => s.delete(k),
              },
            },
            envRef(),
          );
          instances.set(name, inst);
        }
        return inst.fetch(request);
      },
    }),
    /** Drops the in-memory instance; its storage survives (Durable Object eviction). */
    evict: (name) => instances.delete(name),
  };
  return ns;
}

class Client {
  constructor(readonly sock: FakeSocket) {}
  frames(): Frame[] {
    return this.sock.received.map((t) => JSON.parse(t) as Frame);
  }
  async frame(t: string): Promise<Frame> {
    for (let i = 0; i < 100; i++) {
      const f = this.frames().find((x) => x.t === t);
      if (f) return f;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`no ${t} frame`);
  }
  send(frame: Frame) {
    this.sock.deliver(JSON.stringify(frame));
  }
}

describe("Cloudflare Worker relay (fakes)", () => {
  let dir: string;
  let keyA: DeviceKey;
  let keyB: DeviceKey;
  let env: Env & { GATEWAY: ReturnType<typeof namespace>; MAILBOX: ReturnType<typeof namespace> };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "rdv-worker-"));
    keyA = await loadOrCreateDeviceKey(join(dir, "a"));
    keyB = await loadOrCreateDeviceKey(join(dir, "b"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  beforeEach(() => {
    vi.stubGlobal("WebSocketPair", FakePair);
    vi.stubGlobal("Response", WorkerResponse);
    const ref = () => env;
    env = {
      GATEWAY: namespace(Gateway as unknown as Ctor, ref),
      MAILBOX: namespace(Mailbox as unknown as Ctor, ref),
    };
  });
  afterEach(() => vi.unstubAllGlobals());

  async function open(path = "/v1/mailbox", upgrade = "websocket"): Promise<Response> {
    return worker.fetch(new Request(`https://${HOST}${path}`, { headers: { upgrade } }), env);
  }

  async function login(key: DeviceKey): Promise<Client> {
    const res = (await open()) as WorkerResponse;
    expect(res.webSocket).toBeDefined();
    const c = new Client(res.webSocket as FakeSocket);
    const ch = await c.frame("challenge");
    c.send({
      t: "auth",
      publicSsh: key.publicSsh,
      sig: key.sign(`jarvis-rdv-v1\n${HOST}\n${ch.nonce as string}`),
    });
    return c;
  }

  it("answers 404 off the mailbox path and 426 without an upgrade", async () => {
    expect((await open("/")).status).toBe(404);
    expect((await open("/v1/mailbox", "")).status).toBe(426);
  });

  it("authenticates a device key and reports STUN when no TURN secrets are set", async () => {
    const a = await login(keyA);
    const ready = await a.frame("ready");
    expect(ready.mbox).toMatch(/^[0-9a-f]{32}$/);
    expect(ready.iceServers).toEqual([{ urls: "stun:stun.cloudflare.com:3478" }]);
  });

  it("refuses a signature over another host with 4003", async () => {
    const res = (await open()) as WorkerResponse;
    const c = new Client(res.webSocket as FakeSocket);
    const ch = await c.frame("challenge");
    c.send({
      t: "auth",
      publicSsh: keyA.publicSsh,
      sig: keyA.sign(`jarvis-rdv-v1\nevil.example\n${ch.nonce as string}`),
    });
    for (let i = 0; i < 100 && !c.sock.closed; i++) await new Promise((r) => setTimeout(r, 5));
    expect(c.sock.closed?.code).toBe(4003);
  });

  it("routes a send from one mailbox to another, and answers offline for an absent one", async () => {
    const a = await login(keyA);
    const b = await login(keyB);
    await a.frame("ready");
    const bMbox = (await b.frame("ready")).mbox as string;
    a.send({ t: "send", to: bMbox, id: ID("one"), env: { hello: 1 } });
    expect(await a.frame("sent")).toEqual({ t: "sent", id: ID("one") });
    const got = await b.frame("deliver");
    expect(got.env).toEqual({ hello: 1 });
    a.send({ t: "send", to: "0".repeat(32), id: ID("two"), env: {} });
    expect(await a.frame("offline")).toEqual({ t: "offline", id: ID("two") });
  });

  it("still routes after the target's Mailbox object was evicted from memory", async () => {
    const a = await login(keyA);
    const b = await login(keyB);
    await a.frame("ready");
    const bMbox = (await b.frame("ready")).mbox as string;
    env.MAILBOX.evict(bMbox);
    a.send({ t: "send", to: bMbox, id: ID("ev"), env: "x" });
    expect(await a.frame("sent")).toEqual({ t: "sent", id: ID("ev") });
    expect((await b.frame("deliver")).env).toBe("x");
  });

  it("kicks the older socket of the same mailbox with 4001", async () => {
    const first = await login(keyA);
    await first.frame("ready");
    const second = await login(keyA);
    await second.frame("ready");
    expect(first.sock.closed?.code).toBe(4001);
    expect(second.sock.closed).toBeUndefined();
  });

  it("forgets the live gateway when its socket closes", async () => {
    const a = await login(keyA);
    const b = await login(keyB);
    await a.frame("ready");
    const bMbox = (await b.frame("ready")).mbox as string;
    b.sock.close(1000, "bye");
    a.send({ t: "send", to: bMbox, id: ID("gone"), env: "x" });
    expect(await a.frame("offline")).toEqual({ t: "offline", id: ID("gone") });
  });
});

describe("worker iceServers", () => {
  const env = (extra: Partial<Env> = {}) =>
    ({ GATEWAY: {}, MAILBOX: {}, ...extra }) as unknown as Env;
  const STUN = { urls: "stun:stun.cloudflare.com:3478" };
  const TURN = {
    urls: [
      "turn:turn.cloudflare.com:3478?transport=udp",
      "turns:turn.cloudflare.com:443?transport=tcp",
    ],
    username: "u",
    credential: "c",
  };
  const answer = (body: unknown, status = 201) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it("is STUN only without the key secrets, without calling out", async () => {
    const f = answer({});
    expect(await iceServers(env(), f as unknown as typeof fetch)).toEqual([STUN]);
    expect(f).not.toHaveBeenCalled();
  });

  it("calls generate-ice-servers with the key token and keeps one STUN entry", async () => {
    const f = answer({ iceServers: [STUN, TURN] });
    const out = await iceServers(
      env({ TURN_KEY_ID: "kid", TURN_KEY_API_TOKEN: "ktok" }),
      f as unknown as typeof fetch,
    );
    expect(out).toEqual([STUN, TURN]);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      "https://rtc.live.cloudflare.com/v1/turn/keys/kid/credentials/generate-ice-servers",
    );
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer ktok");
    expect(JSON.parse(init.body as string)).toEqual({ ttl: 3600 });
  });

  it("accepts the older single-object shape", async () => {
    const f = answer({ iceServers: TURN });
    expect(
      await iceServers(
        env({ TURN_KEY_ID: "k", TURN_KEY_API_TOKEN: "t" }),
        f as unknown as typeof fetch,
      ),
    ).toEqual([STUN, TURN]);
  });

  it("falls back to STUN on an error status, junk, or a network failure", async () => {
    const secrets = env({ TURN_KEY_ID: "k", TURN_KEY_API_TOKEN: "t" });
    expect(
      await iceServers(secrets, answer({ error: "no" }, 403) as unknown as typeof fetch),
    ).toEqual([STUN]);
    expect(
      await iceServers(secrets, answer({ iceServers: [{ urls: 7 }] }) as unknown as typeof fetch),
    ).toEqual([STUN]);
    const boom = vi.fn(async () => {
      throw new Error("down");
    });
    expect(await iceServers(secrets, boom as unknown as typeof fetch)).toEqual([STUN]);
  });
});
