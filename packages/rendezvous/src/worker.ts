// Cloudflare Worker adapter. TYPE-CHECKED ONLY: it is not executed in CI, and
// wrangler is deliberately not a dependency (see README.md for wrangler.toml).
//
// Shape:
//   Worker fetch  -> upgrade on /v1/mailbox goes to a fresh Gateway DO
//                    (idFromName of a random id: one Gateway per connection).
//   Gateway DO    -> owns the client's WebSocket and runs the shared core
//                    (challenge, auth, rate limit, send).
//   Mailbox DO    -> one per mailbox (idFromName(mbox)). It remembers which
//                    Gateway currently holds that mailbox's live socket, so
//                    it can kick the old one (4001) and route deliveries.
// A DO cannot hand a socket to another DO, so "holds the live socket" means
// "knows the Gateway that does"; deliveries hop Gateway -> Mailbox -> Gateway.
// The 30 sends/min window lives in the sender's Mailbox DO, so it is per
// mailbox like on Node. Nothing is persisted.
import {
  CLOSE,
  type Conn,
  createRendezvousCore,
  type IceServer,
  type Registry,
  SENDS_PER_MINUTE,
} from "./core.js";
import { sshMailbox, verifySshEd25519 } from "./verify.js";

// Minimal hand-written slice of the Workers runtime types (real signatures:
// DO fetch takes a Request and returns a Response).
export interface CfWebSocket {
  accept(): void;
  send(text: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", cb: (ev: { data: unknown }) => void): void;
  addEventListener(type: "close", cb: () => void): void;
}
export interface CfStub {
  fetch(request: Request): Promise<Response>;
}
export interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): CfStub;
}
export interface DurableObjectState {
  readonly id: unknown;
}
export interface CfLike {
  WebSocketPair: new () => { 0: CfWebSocket; 1: CfWebSocket };
}
export interface Env {
  GATEWAY: DurableObjectNamespace;
  MAILBOX: DurableObjectNamespace;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

declare const WebSocketPair: CfLike["WebSocketPair"];
const STUN: IceServer = { urls: "stun:stun.cloudflare.com:3478" };
const GATEWAY_NAME_HEADER = "x-gateway-name";
const WINDOW_MS = 60_000;

/** STUN always; Cloudflare TURN credentials when the key secrets are set. */
async function iceServers(env: Env): Promise<IceServer[]> {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return [STUN];
  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate`,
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
    const json = (await res.json()) as { iceServers?: IceServer };
    return json.iceServers ? [STUN, json.iceServers] : [STUN];
  } catch {
    return [STUN];
  }
}

function wrap(ws: CfWebSocket): Conn {
  return {
    send: (text) => ws.send(text),
    close: (code, reason) => ws.close(code, reason),
    onMessage: (cb) =>
      ws.addEventListener("message", (ev) => {
        // Binary frames are never valid; hand the core something it rejects.
        cb(typeof ev.data === "string" ? ev.data : "\u0000binary");
      }),
    onClose: (cb) => ws.addEventListener("close", () => cb()),
  };
}

const post = (url: string, body = "") => new Request(url, { method: "POST", body });

/** One per client connection: terminates the WebSocket and runs the core. */
export class Gateway {
  private conn?: Conn;
  constructor(
    _state: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    // Internal calls from a Mailbox DO.
    if (path === "/push") {
      const conn = this.conn;
      if (!conn) return new Response("0");
      conn.send(await request.text());
      return new Response("1");
    }
    if (path === "/kick") {
      this.conn?.close(CLOSE.replaced, "replaced by a newer connection");
      return new Response("ok");
    }
    // The Worker picked this Gateway's name and passes it through.
    const self = request.headers.get(GATEWAY_NAME_HEADER) ?? "";
    const mailboxOf = (mbox: string) => this.env.MAILBOX.get(this.env.MAILBOX.idFromName(mbox));
    const registry: Registry = {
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
    const pair = new WebSocketPair();
    pair[1].accept();
    const socket = wrap(pair[1]);
    this.conn = socket;
    // A closed socket must answer "offline" to /push.
    socket.onClose(() => {
      if (this.conn === socket) this.conn = undefined;
    });
    createRendezvousCore({
      now: () => Date.now(),
      random: (n) => crypto.getRandomValues(new Uint8Array(n)),
      verify: verifySshEd25519,
      mailboxOf: sshMailbox,
      iceServers: () => iceServers(this.env),
      registry,
    }).open(socket, { host: new URL(request.url).host });
    // `webSocket` is a Workers-only ResponseInit field.
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }
}

/** One per mailbox: knows the live Gateway and counts that mailbox's sends. */
export class Mailbox {
  private gateway?: string;
  private window = { start: 0, count: 0 };
  constructor(
    _state: DurableObjectState,
    private readonly env: Env,
  ) {}

  private stub(name: string): CfStub {
    return this.env.GATEWAY.get(this.env.GATEWAY.idFromName(name));
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const body = await request.text();
    if (path === "/claim") {
      const old = this.gateway;
      this.gateway = body;
      if (old && old !== body) await this.stub(old).fetch(post("https://gateway/kick"));
      return new Response("ok");
    }
    if (path === "/release") {
      if (this.gateway === body) this.gateway = undefined;
      return new Response("ok");
    }
    if (path === "/rate") {
      const now = Date.now();
      if (now - this.window.start >= WINDOW_MS) this.window = { start: now, count: 0 };
      this.window.count += 1;
      return new Response(this.window.count <= SENDS_PER_MINUTE ? "1" : "0");
    }
    if (path === "/deliver" && this.gateway) {
      return this.stub(this.gateway).fetch(post("https://gateway/push", body));
    }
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
