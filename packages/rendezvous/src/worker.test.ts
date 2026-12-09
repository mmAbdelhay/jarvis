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
// Mailbox classes through a fake of the runtime pieces they touch:
// - WebSocketPair and the Hibernation API: a socket accepted by an object
//   belongs to the runtime; frames and closes are dispatched to the object's
//   webSocketMessage/webSocketClose, re-creating the object (constructor
//   again) when it was hibernated, and the socket keeps its attachment;
// - Durable Object namespaces: one instance per name, with a storage map that
//   outlives the instance (eviction / hibernation);
// - the Workers-only `webSocket` field on a 101 Response.

type Frame = Record<string, unknown>;
const HOST = "jarvis-relay.alice.workers.dev";
const ID = (n: string) => n.padEnd(22, "_");

type Handlers = {
  fetch(r: Request): Promise<Response>;
  webSocketMessage?(ws: CfWebSocket, m: string | ArrayBuffer): Promise<void>;
  webSocketClose?(ws: CfWebSocket, code: number, reason: string, clean: boolean): Promise<void>;
};
type Ctor = new (state: DurableObjectState, env: Env) => Handlers;

/** Server half (held by the runtime for a Durable Object) or client half of a pair. */
class FakeSocket implements CfWebSocket {
  peer?: FakeSocket;
  closed?: { code?: number; reason?: string };
  readonly received: string[] = [];
  attachment: unknown = null;
  /** For a server half: the object that accepted it, so frames can be dispatched to it. */
  owner?: { instance(): Handlers; autoResponse(): FakeAutoResponse | undefined };
  send(text: string) {
    if (this.closed) throw new Error("closed");
    this.peer?.received.push(text);
  }
  /** Server-side close: the client sees it, and (as a real client would) replies with a close. */
  close(code?: number, reason?: string) {
    if (this.closed) return;
    this.closed = { code, reason };
    const peer = this.peer;
    if (peer && !peer.closed) peer.closed = { code, reason };
    const owner = this.owner;
    if (owner) {
      queueMicrotask(() => void owner.instance().webSocketClose?.(this, code ?? 1005, "", true));
    }
  }
  serializeAttachment(value: unknown) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
  /** Client side: one text (or binary) frame to the server object. */
  deliver(data: string | ArrayBuffer) {
    const server = this.peer;
    if (!server?.owner || this.closed) return;
    // The runtime answers the auto-response request itself, without waking the object.
    const auto = server.owner.autoResponse();
    if (auto && data === auto.request) {
      this.received.push(auto.response);
      return;
    }
    void server.owner.instance().webSocketMessage?.(server, data);
  }
  /** Client side: the client closes the connection. */
  hangUp(code = 1000) {
    const server = this.peer;
    this.closed = { code };
    if (server && !server.closed) server.closed = { code };
    if (server?.owner) void server.owner.instance().webSocketClose?.(server, code, "", true);
  }
}

class FakeAutoResponse {
  constructor(
    readonly request: string,
    readonly response: string,
  ) {}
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

function namespace(Class: Ctor, envRef: () => Env) {
  const instances = new Map<string, Handlers>();
  const storages = new Map<string, Map<string, unknown>>();
  const sockets = new Map<string, FakeSocket[]>();
  const autoResponses = new Map<string, FakeAutoResponse>();
  let constructed = 0;
  const instance = (name: string): Handlers => {
    let inst = instances.get(name);
    if (inst) return inst;
    let store = storages.get(name);
    if (!store) {
      store = new Map();
      storages.set(name, store);
    }
    const s = store;
    constructed += 1;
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
        acceptWebSocket: (ws) => {
          const fake = ws as FakeSocket;
          fake.owner = {
            instance: () => instance(name),
            autoResponse: () => autoResponses.get(name),
          };
          sockets.set(name, [...(sockets.get(name) ?? []), fake]);
        },
        getWebSockets: () => (sockets.get(name) ?? []).filter((w) => !w.closed),
        setWebSocketAutoResponse: (pair) => {
          if (pair instanceof FakeAutoResponse) autoResponses.set(name, pair);
          else autoResponses.delete(name);
        },
      },
      envRef(),
    );
    instances.set(name, inst);
    return inst;
  };
  const ns: DurableObjectNamespace & {
    evict(name: string): void;
    hibernateAll(): void;
    constructed(): number;
    autoResponse(name: string): FakeAutoResponse | undefined;
  } = {
    idFromName: (name) => name,
    get: (id) => ({ fetch: (request: Request) => instance(id as string).fetch(request) }),
    /** Drops the in-memory instance; its storage and accepted sockets survive. */
    evict: (name) => instances.delete(name),
    hibernateAll: () => instances.clear(),
    constructed: () => constructed,
    autoResponse: (name: string) => autoResponses.get(name),
  };
  return ns;
}

const tick = () => new Promise((r) => setTimeout(r, 5));

class Client {
  constructor(readonly sock: FakeSocket) {}
  frames(): Frame[] {
    return this.sock.received.map((t) => JSON.parse(t) as Frame);
  }
  async frame(t: string, nth = 1): Promise<Frame> {
    for (let i = 0; i < 100; i++) {
      const f = this.frames().filter((x) => x.t === t)[nth - 1];
      if (f) return f;
      await tick();
    }
    throw new Error(`no ${t} frame`);
  }
  async closedWith(): Promise<number | undefined> {
    for (let i = 0; i < 100 && !this.sock.closed; i++) await tick();
    return this.sock.closed?.code;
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
    vi.stubGlobal("WebSocketRequestResponsePair", FakeAutoResponse);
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

  async function pair(): Promise<{ a: Client; b: Client; bMbox: string; aMbox: string }> {
    const a = await login(keyA);
    const b = await login(keyB);
    const aMbox = (await a.frame("ready")).mbox as string;
    const bMbox = (await b.frame("ready")).mbox as string;
    return { a, b, aMbox, bMbox };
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
    expect(await c.closedWith()).toBe(4003);
  });

  it("closes a binary frame with 4400", async () => {
    const res = (await open()) as WorkerResponse;
    const c = new Client(res.webSocket as FakeSocket);
    await c.frame("challenge");
    c.sock.deliver(new ArrayBuffer(4));
    expect(await c.closedWith()).toBe(4400);
  });

  it("routes a send from one mailbox to another, and answers offline for an absent one", async () => {
    const { a, b, bMbox } = await pair();
    a.send({ t: "send", to: bMbox, id: ID("one"), env: { hello: 1 } });
    expect(await a.frame("sent")).toEqual({ t: "sent", id: ID("one") });
    const got = await b.frame("deliver");
    expect(got.env).toEqual({ hello: 1 });
    a.send({ t: "send", to: "0".repeat(32), id: ID("two"), env: {} });
    expect(await a.frame("offline")).toEqual({ t: "offline", id: ID("two") });
  });

  it("still routes after the target's Mailbox object was evicted from memory", async () => {
    const { a, b, bMbox } = await pair();
    env.MAILBOX.evict(bMbox);
    a.send({ t: "send", to: bMbox, id: ID("ev"), env: "x" });
    expect(await a.frame("sent")).toEqual({ t: "sent", id: ID("ev") });
    expect((await b.frame("deliver")).env).toBe("x");
  });

  it("keeps a session across hibernation: both Gateways and all Mailboxes asleep mid-session", async () => {
    const { a, b, aMbox, bMbox } = await pair();
    const before = env.GATEWAY.constructed();
    env.GATEWAY.hibernateAll();
    env.MAILBOX.hibernateAll();
    // A's frame wakes A's Gateway; the delivery wakes B's through the Mailbox.
    a.send({ t: "send", to: bMbox, id: ID("wake1"), env: "hello" });
    expect(await a.frame("sent")).toEqual({ t: "sent", id: ID("wake1") });
    expect((await b.frame("deliver")).env).toBe("hello");
    expect(env.GATEWAY.constructed()).toBe(before + 2);
    // And the other way, after sleeping again.
    env.GATEWAY.hibernateAll();
    b.send({ t: "send", to: aMbox, id: ID("wake2"), env: "back" });
    expect(await b.frame("sent")).toEqual({ t: "sent", id: ID("wake2") });
    expect((await a.frame("deliver")).fromMbox).toBe(bMbox);
    // No second challenge or ready was sent on wake.
    expect(a.frames().filter((f) => f.t === "challenge" || f.t === "ready")).toHaveLength(2);
    expect(a.sock.closed).toBeUndefined();
  });

  it("still validates frames after a wake (a malformed send closes with 4400)", async () => {
    const { a } = await pair();
    env.GATEWAY.hibernateAll();
    a.send({ t: "send", to: "not-a-mailbox", id: ID("bad"), env: 1 });
    expect(await a.closedWith()).toBe(4400);
  });

  it("sets the keepalive auto-response, so a ping is answered without waking the Gateway", async () => {
    const { a } = await pair();
    const self = ((a.sock.peer as FakeSocket).deserializeAttachment() as { self: string }).self;
    expect(env.GATEWAY.autoResponse(self)).toEqual(
      new FakeAutoResponse('{"t":"ping"}', '{"t":"pong"}'),
    );
    env.GATEWAY.hibernateAll();
    const before = env.GATEWAY.constructed();
    a.sock.deliver('{"t":"ping"}');
    expect(a.frames().at(-1)).toEqual({ t: "pong" });
    expect(env.GATEWAY.constructed()).toBe(before);
    expect(a.sock.closed).toBeUndefined();
  });

  it("kicks the older socket of the same mailbox with 4001", async () => {
    const first = await login(keyA);
    await first.frame("ready");
    const second = await login(keyA);
    await second.frame("ready");
    expect(first.sock.closed?.code).toBe(4001);
    expect(second.sock.closed).toBeUndefined();
  });

  it("kicks a hibernated older socket with 4001, and routes to the new one", async () => {
    const first = await login(keyA);
    await first.frame("ready");
    env.GATEWAY.hibernateAll();
    env.MAILBOX.hibernateAll();
    const second = await login(keyA);
    const aMbox = (await second.frame("ready")).mbox as string;
    expect(await first.closedWith()).toBe(4001);
    const b = await login(keyB);
    await b.frame("ready");
    b.send({ t: "send", to: aMbox, id: ID("new"), env: "n" });
    expect(await b.frame("sent")).toEqual({ t: "sent", id: ID("new") });
    expect((await second.frame("deliver")).env).toBe("n");
    expect(first.frames().some((f) => f.t === "deliver")).toBe(false);
  });

  it("forgets the live gateway when its socket closes", async () => {
    const { a, b, bMbox } = await pair();
    b.sock.hangUp(1000);
    await tick();
    a.send({ t: "send", to: bMbox, id: ID("gone"), env: "x" });
    expect(await a.frame("offline")).toEqual({ t: "offline", id: ID("gone") });
  });

  it("forgets the live gateway when a hibernated socket closes", async () => {
    const { a, b, bMbox } = await pair();
    env.GATEWAY.hibernateAll();
    env.MAILBOX.hibernateAll();
    b.sock.hangUp(1001);
    await tick();
    a.send({ t: "send", to: bMbox, id: ID("gone2"), env: "x" });
    expect(await a.frame("offline")).toEqual({ t: "offline", id: ID("gone2") });
  });

  it("records the gateway name, host and mailbox on the socket for waking", async () => {
    const { b, bMbox } = await pair();
    const server = b.sock.peer as FakeSocket;
    expect(server.deserializeAttachment()).toEqual({
      self: expect.any(String),
      host: HOST,
      mbox: bMbox,
    });
  });

  it("closes a socket that wakes without having authenticated, with 4008", async () => {
    const res = (await open()) as WorkerResponse;
    const c = new Client(res.webSocket as FakeSocket);
    await c.frame("challenge");
    env.GATEWAY.hibernateAll(); // the auth timer keeps a real object awake; model a crash
    c.send({ t: "auth", publicSsh: keyA.publicSsh, sig: "x" });
    expect(await c.closedWith()).toBe(4008);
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
