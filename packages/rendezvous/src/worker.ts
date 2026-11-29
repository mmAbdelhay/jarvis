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
// Rate limits are per Gateway instance here (a reconnect resets them); the
// Node adapter keeps them per mailbox. Nothing is persisted.
import { type Conn, CLOSE, createRendezvousCore, type IceServer, type Registry } from "./core.js";
import { sshMailbox, verifySshEd25519 } from "./verify.js";

// Minimal hand-written slice of the Workers runtime types.
export interface CfWebSocket {
  accept(): void;
  send(text: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", cb: (ev: { data: unknown }) => void): void;
  addEventListener(type: "close", cb: () => void): void;
}
export interface CfStub {
  fetch(
    input: string,
    init?: { method?: string; body?: string; headers?: Record<string, string> },
  ): Promise<CfResponse>;
}
export interface CfResponse {
  status: number;
  text(): Promise<string>;
}
export interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): CfStub;
}
export interface DurableObjectState {
  readonly id: { toString(): string };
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
        body: JSON.stringify({ ttl: 86400 }),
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

/** One per client connection: terminates the WebSocket and runs the core. */
export class Gateway {
  private conn?: Conn;
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(url: string, init?: { method?: string; body?: string }): Promise<Response> {
    const path = new URL(url).pathname;
    // Internal calls from a Mailbox DO.
    if (path === "/push") {
      this.conn?.send(init?.body ?? "");
      return new Response(this.conn ? "1" : "0");
    }
    if (path === "/kick") {
      this.conn?.close(CLOSE.replaced, "replaced by a newer connection");
      return new Response("ok");
    }
    const pair = new WebSocketPair();
    pair[1].accept();
    const self = this.state.id.toString();
    const mailboxOf = (mbox: string) => this.env.MAILBOX.get(this.env.MAILBOX.idFromName(mbox));
    const registry: Registry = {
      claim: (mbox, conn) => {
        this.conn = conn;
        void mailboxOf(mbox).fetch("https://mailbox/claim", { method: "POST", body: self });
      },
      release: (mbox) => {
        void mailboxOf(mbox).fetch("https://mailbox/release", { method: "POST", body: self });
      },
      deliver: async (mbox, text) =>
        (await (
          await mailboxOf(mbox).fetch("https://mailbox/deliver", { method: "POST", body: text })
        ).text()) === "1",
    };
    const socket = wrap(pair[1]);
    this.conn = socket;
    createRendezvousCore({
      now: () => Date.now(),
      random: (n) => crypto.getRandomValues(new Uint8Array(n)),
      verify: verifySshEd25519,
      mailboxOf: sshMailbox,
      iceServers: () => iceServers(this.env),
      registry,
    }).open(socket);
    // `webSocket` is a Workers-only ResponseInit field.
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }
}

/** One per mailbox: knows which Gateway currently holds the live socket. */
export class Mailbox {
  private gateway?: string;
  constructor(
    _state: DurableObjectState,
    private readonly env: Env,
  ) {}

  private stub(id: string): CfStub {
    return this.env.GATEWAY.get(this.env.GATEWAY.idFromName(id));
  }

  async fetch(url: string, init?: { method?: string; body?: string }): Promise<Response> {
    const path = new URL(url).pathname;
    const body = init?.body ?? "";
    if (path === "/claim") {
      const old = this.gateway;
      this.gateway = body;
      if (old && old !== body)
        await this.stub(old).fetch("https://gateway/kick", { method: "POST" });
      return new Response("ok");
    }
    if (path === "/release") {
      if (this.gateway === body) this.gateway = undefined;
      return new Response("ok");
    }
    if (path === "/deliver" && this.gateway) {
      const res = await this.stub(this.gateway).fetch("https://gateway/push", {
        method: "POST",
        body,
      });
      return new Response(await res.text());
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
    // Gateway ids are random names, so every connection gets its own DO.
    const name = crypto.randomUUID();
    const stub = env.GATEWAY.get(env.GATEWAY.idFromName(name));
    return (await stub.fetch(request.url)) as unknown as Response;
  },
};
