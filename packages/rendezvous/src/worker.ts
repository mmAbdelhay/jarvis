// Cloudflare Worker adapter. Bundled into one ES module by scripts/bundle.mjs
// (dist/relay-worker.mjs) and uploaded by the desktop's Cloudflare relay setup
// (packages/desktop/src/core/cloudflare-relay.ts) as the script `jarvis-relay`,
// with SQLite-backed Durable Object classes (free plan). Wrangler is not a
// dependency. CI runs it only through fakes (worker.test.ts).
//
// Shape:
//   Worker fetch  -> upgrade on /v1/mailbox goes to a fresh Gateway DO
//                    (idFromName of a random id: one Gateway per connection).
//   Gateway DO    -> owns the client's WebSocket and runs the shared core
//                    (challenge, auth, rate limit, send). It uses the
//                    WebSocket Hibernation API: between frames the object
//                    sleeps and is not billed for duration (the free plan's
//                    13,000 GB-s/day is ~29 h of one awake 128 MB object, so a
//                    socket held awake all day would use most of it).
//   Mailbox DO    -> one per mailbox (idFromName(mbox)). It remembers which
//                    Gateway currently holds that mailbox's live socket, so
//                    it can kick the old one (4001) and route deliveries.
// A DO cannot hand a socket to another DO, so "holds the live socket" means
// "knows the Gateway that does"; deliveries hop Gateway -> Mailbox -> Gateway.
// The 30 sends/min window lives in the sender's Mailbox DO, so it is per
// mailbox like on Node. The only thing persisted is a Mailbox's live Gateway
// name (a Mailbox holds no socket, so it can be evicted while idle; it must
// still know where to route after it is reloaded). No envelope is stored.
//
// Hibernation: the runtime keeps the socket open while the Gateway is evicted
// and re-creates the object (constructor again) for the next frame, close, or
// Mailbox call. What a woken Gateway needs is kept on the socket itself
// (serializeAttachment): its own name, the host the client signed, and, once
// authenticated, the mailbox. The core is then re-opened in "resume" mode.
// A pending setTimeout keeps an object awake, so the 10 s auth timeout still
// works (it is cleared at ready, after which the object may sleep). Timers
// cannot run while asleep, so nothing else is timed here. Keepalive: a client
// quiet for 30 s sends exactly {"t":"ping"}; setWebSocketAutoResponse makes
// the runtime answer {"t":"pong"} without waking the object (and without
// counting it as a message to the object).
import {
  CLOSE,
  type Conn,
  createRendezvousCore,
  type IceServer,
  PING,
  PONG,
  type Registry,
  SENDS_PER_MINUTE,
} from "./core.js";
import { sshMailbox, verifySshEd25519 } from "./verify.js";

// Minimal hand-written slice of the Workers runtime types (real signatures:
// DO fetch takes a Request and returns a Response).
export interface CfWebSocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}
export interface CfStub {
  fetch(request: Request): Promise<Response>;
}
export interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): CfStub;
}
/** The slice of the Durable Object storage API used here (SQLite-backed KV). */
export interface DurableObjectStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
}
export interface DurableObjectState {
  readonly id: unknown;
  readonly storage: DurableObjectStorage;
  /** Hibernation API: the runtime owns the socket and calls webSocket* handlers. */
  acceptWebSocket(ws: CfWebSocket): void;
  getWebSockets(): CfWebSocket[];
  /** Answers one exact text frame with another without waking the object. */
  setWebSocketAutoResponse(pair?: unknown): void;
}
export interface CfLike {
  WebSocketPair: new () => { 0: CfWebSocket; 1: CfWebSocket };
  WebSocketRequestResponsePair: new (request: string, response: string) => unknown;
}
export interface Env {
  GATEWAY: DurableObjectNamespace;
  MAILBOX: DurableObjectNamespace;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

declare const WebSocketPair: CfLike["WebSocketPair"];
declare const WebSocketRequestResponsePair: CfLike["WebSocketRequestResponsePair"];
const STUN: IceServer = { urls: "stun:stun.cloudflare.com:3478" };
const GATEWAY_NAME_HEADER = "x-gateway-name";
const WINDOW_MS = 60_000;
const GATEWAY_KEY = "gateway";

/** Normalises one ICE server entry; undefined when it has no usable urls. */
function iceEntry(value: unknown): IceServer | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { urls, username, credential } = value as Record<string, unknown>;
  const ok =
    typeof urls === "string" ||
    (Array.isArray(urls) && urls.length > 0 && urls.every((u) => typeof u === "string"));
  if (!ok) return undefined;
  const entry: IceServer = { urls: urls as string | string[] };
  if (typeof username === "string") entry.username = username;
  if (typeof credential === "string") entry.credential = credential;
  return entry;
}

const isStunOnly = (s: IceServer) =>
  (Array.isArray(s.urls) ? s.urls : [s.urls]).every((u) => u.startsWith("stun:"));

/**
 * STUN always; Cloudflare TURN credentials when the key secrets are set.
 * `generate-ice-servers` answers `{iceServers: [stun, turn]}`; the older
 * `generate` answered `{iceServers: {urls, username, credential}}`. Both are
 * accepted, and the STUN entry is never duplicated.
 */
export async function iceServers(env: Env, fetchImpl: typeof fetch = fetch): Promise<IceServer[]> {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return [STUN];
  try {
    const res = await fetchImpl(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
          "content-type": "application/json",
        },
        // Short-lived: any authenticated key receives these credentials.
        body: JSON.stringify({ ttl: 3600 }),
      },
    );
    if (!res.ok) return [STUN];
    const json = (await res.json()) as { iceServers?: unknown };
    const raw = Array.isArray(json.iceServers) ? json.iceServers : [json.iceServers];
    const turn = raw.map(iceEntry).filter((s): s is IceServer => s !== undefined && !isStunOnly(s));
    return [STUN, ...turn];
  } catch {
    return [STUN];
  }
}

/** What a Gateway keeps on its socket, to pick up again after hibernation. */
type Attachment = { self: string; host: string; mbox?: string };

/** A hibernatable socket as a core `Conn`; the Gateway feeds it frames and the close. */
type HibernatedConn = Conn & {
  readonly ws: CfWebSocket;
  closed: boolean;
  message(text: string): void;
  ended(): void;
};

function hibernated(ws: CfWebSocket): HibernatedConn {
  const onMessage: ((text: string) => void)[] = [];
  const onClose: (() => void)[] = [];
  const conn: HibernatedConn = {
    ws,
    closed: false,
    send: (text) => ws.send(text),
    close: (code, reason) => {
      conn.closed = true;
      try {
        ws.close(code, reason);
      } catch {
        // already closing
      }
    },
    onMessage: (cb) => onMessage.push(cb),
    onClose: (cb) => onClose.push(cb),
    message: (text) => {
      for (const cb of onMessage) cb(text);
    },
    // The socket is gone (client close or error): runs the core's close handlers once.
    ended: () => {
      conn.closed = true;
      for (const cb of onClose.splice(0)) cb();
    },
  };
  return conn;
}

const post = (url: string, body = "") => new Request(url, { method: "POST", body });

/** Close codes a server may send back in reply to the client's close frame. */
const replyCode = (code: number) =>
  code === 1000 ||
  (code >= 3000 && code < 5000) ||
  (code >= 1001 && code <= 1014 && code !== 1005 && code !== 1006)
    ? code
    : 1000;

/** One per client connection: terminates the WebSocket and runs the core. */
export class Gateway {
  private conn?: HibernatedConn;
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {
    // The keepalive is answered by the runtime, so an idle connection never wakes the object.
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  private registry(self: string): Registry {
    const mailboxOf = (mbox: string) => this.env.MAILBOX.get(this.env.MAILBOX.idFromName(mbox));
    return {
      claim: async (mbox) => {
        await mailboxOf(mbox).fetch(post("https://mailbox/claim", self));
      },
      release: (mbox) => {
        void mailboxOf(mbox).fetch(post("https://mailbox/release", self));
      },
      rateLimit: async (mbox) =>
        (await (await mailboxOf(mbox).fetch(post("https://mailbox/rate"))).text()) === "1",
      deliver: async (mbox, text) =>
        (await (await mailboxOf(mbox).fetch(post("https://mailbox/deliver", text))).text()) === "1",
    };
  }

  /** Runs the core on `ws`: a new connection, or (with `att.mbox`) one resumed after a wake. */
  private start(ws: CfWebSocket, att: Attachment): HibernatedConn {
    const conn = hibernated(ws);
    this.conn = conn;
    createRendezvousCore({
      now: () => Date.now(),
      random: (n) => crypto.getRandomValues(new Uint8Array(n)),
      verify: verifySshEd25519,
      mailboxOf: sshMailbox,
      iceServers: () => iceServers(this.env),
      registry: this.registry(att.self),
    }).open(conn, {
      host: att.host,
      resume: att.mbox ? { mbox: att.mbox } : undefined,
      onReady: (mbox) => ws.serializeAttachment({ ...att, mbox } satisfies Attachment),
    });
    return conn;
  }

  /** The live connection, rebuilt from the socket's attachment after hibernation. */
  private live(ws?: CfWebSocket): HibernatedConn | undefined {
    if (this.conn && (!ws || this.conn.ws === ws)) return this.conn;
    const socket = ws ?? this.state.getWebSockets()[0];
    if (!socket) return undefined;
    const att = socket.deserializeAttachment() as Attachment | null;
    if (!att?.mbox) {
      // Woke before authenticating (cannot normally happen: the auth timer keeps it awake).
      try {
        socket.close(CLOSE.authTimeout, "auth timeout");
      } catch {
        // already closed
      }
      return undefined;
    }
    return this.start(socket, att);
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    // Internal calls from a Mailbox DO.
    if (path === "/push") {
      const conn = this.live();
      if (!conn || conn.closed) return new Response("0");
      try {
        conn.send(await request.text());
      } catch {
        return new Response("0");
      }
      return new Response("1");
    }
    if (path === "/kick") {
      this.live()?.close(CLOSE.replaced, "replaced by a newer connection");
      return new Response("ok");
    }
    // The Worker picked this Gateway's name and passes it through.
    const att: Attachment = {
      self: request.headers.get(GATEWAY_NAME_HEADER) ?? "",
      host: new URL(request.url).host,
    };
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment(att);
    this.start(pair[1], att);
    // `webSocket` is a Workers-only ResponseInit field.
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }

  async webSocketMessage(ws: CfWebSocket, message: string | ArrayBuffer): Promise<void> {
    // Binary frames are never valid; hand the core something it rejects.
    this.live(ws)?.message(typeof message === "string" ? message : "\u0000binary");
  }

  async webSocketClose(ws: CfWebSocket, code: number, reason: string): Promise<void> {
    const conn = this.live(ws);
    conn?.ended();
    try {
      ws.close(replyCode(code), reason);
    } catch {
      // the runtime already answered the close
    }
  }

  async webSocketError(ws: CfWebSocket): Promise<void> {
    this.live(ws)?.ended();
  }
}

/** One per mailbox: knows the live Gateway and counts that mailbox's sends. */
export class Mailbox {
  // undefined = not loaded from storage yet; null = no live Gateway.
  private gateway?: string | null;
  private window = { start: 0, count: 0 };
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  private stub(name: string): CfStub {
    return this.env.GATEWAY.get(this.env.GATEWAY.idFromName(name));
  }

  private async live(): Promise<string | null> {
    if (this.gateway === undefined) {
      this.gateway = (await this.state.storage.get<string>(GATEWAY_KEY)) ?? null;
    }
    return this.gateway;
  }

  private async setLive(name: string | null): Promise<void> {
    this.gateway = name;
    if (name === null) await this.state.storage.delete(GATEWAY_KEY);
    else await this.state.storage.put(GATEWAY_KEY, name);
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const body = await request.text();
    if (path === "/claim") {
      const old = await this.live();
      await this.setLive(body);
      if (old && old !== body) await this.stub(old).fetch(post("https://gateway/kick"));
      return new Response("ok");
    }
    if (path === "/release") {
      if ((await this.live()) === body) await this.setLive(null);
      return new Response("ok");
    }
    if (path === "/rate") {
      const now = Date.now();
      if (now - this.window.start >= WINDOW_MS) this.window = { start: now, count: 0 };
      this.window.count += 1;
      return new Response(this.window.count <= SENDS_PER_MINUTE ? "1" : "0");
    }
    const gateway = path === "/deliver" ? await this.live() : null;
    if (gateway) return this.stub(gateway).fetch(post("https://gateway/push", body));
    return new Response("0");
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/v1/mailbox") return new Response("not found", { status: 404 });
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    // Every connection gets its own Gateway DO, named by a random id.
    const name = crypto.randomUUID();
    const headers = new Headers(request.headers);
    headers.set(GATEWAY_NAME_HEADER, name);
    return env.GATEWAY.get(env.GATEWAY.idFromName(name)).fetch(new Request(request, { headers }));
  },
};
