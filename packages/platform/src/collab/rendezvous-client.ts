// One authenticated WebSocket to the rendezvous relay. Carries signed signaling
// envelopes (opaque text here) to and from other devices' mailboxes.
import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import type { DeviceKey } from "./device-key.js";

export type RendezvousState = "connecting" | "ready" | "offline";
export type IceServer = { urls: string | string[]; username?: string; credential?: string };

export type RendezvousClient = {
  send(to: string, envText: string): Promise<"sent" | "offline">;
  onDeliver(cb: (envText: string, fromMbox: string) => void): () => void;
  onState(cb: (state: RendezvousState, reason?: string) => void): () => void;
  iceServers(): IceServer[];
  close(): void;
};

export type RendezvousClientOpts = {
  url: string;
  key: DeviceKey;
  WebSocketImpl?: typeof WebSocket;
  now?: () => number;
  /** Uniform [0,1). Injected for tests. */
  random?: () => number;
  backoff?: { minMs: number; maxMs: number };
  /** How long send() waits for sent/offline before resolving "offline". */
  sendTimeoutMs?: number;
  /** How long a connection may take to become ready before it is dropped. */
  connectTimeoutMs?: number;
  /** Reconnect timer; injected for tests. */
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
};

const CLOSE_REPLACED = 4001;
// Auth / protocol / rate problems: retry only at the slowest cadence.
const SLOW_CLOSES = new Set([4003, 4008, 4029, 4400]);

export function createRendezvousClient(opts: RendezvousClientOpts): RendezvousClient {
  const Impl = opts.WebSocketImpl ?? WebSocket;
  const { minMs, maxMs } = opts.backoff ?? { minMs: 1000, maxMs: 60_000 };
  const random = opts.random ?? Math.random;
  const sendTimeoutMs = opts.sendTimeoutMs ?? 10_000;
  const connectTimeoutMs = opts.connectTimeoutMs ?? 15_000;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  // The signature binds to the host[:port] we dial.
  const host = new URL(opts.url).host.toLowerCase();

  const deliverCbs = new Set<(env: string, from: string) => void>();
  const stateCbs = new Set<(s: RendezvousState, reason?: string) => void>();
  const pending = new Map<
    string,
    { resolve: (r: "sent" | "offline") => void; timer: ReturnType<typeof setTimeout> }
  >();

  let state: RendezvousState = "offline";
  let ice: IceServer[] = [];
  let ws: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let closed = false;

  const setState = (s: RendezvousState, reason?: string): void => {
    state = s;
    for (const cb of [...stateCbs]) cb(s, reason);
  };

  const failPending = (): void => {
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      pending.delete(id);
      p.resolve("offline");
    }
  };

  const schedule = (slow: boolean): void => {
    const cap = slow ? maxMs : Math.min(maxMs, minMs * 2 ** attempt);
    attempt = Math.min(attempt + 1, 30);
    retry = setTimer(
      () => {
        retry = undefined;
        connect();
      },
      Math.floor(random() * cap),
    );
  };

  function connect(): void {
    if (closed) return;
    setState("connecting");
    const sock = new Impl(opts.url);
    ws = sock;
    let authed = false;
    const connectTimer = setTimeout(() => sock.terminate(), connectTimeoutMs);

    sock.on("error", () => {
      // "close" always follows; reconnect logic lives there.
    });
    sock.on("message", (data: WebSocket.RawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.t === "challenge" && typeof msg.nonce === "string") {
        const sig = opts.key.sign(`jarvis-rdv-v1\n${host}\n${msg.nonce}`);
        sock.send(JSON.stringify({ t: "auth", publicSsh: opts.key.publicSsh, sig }));
      } else if (msg.t === "ready") {
        clearTimeout(connectTimer);
        authed = true;
        attempt = 0;
        ice = Array.isArray(msg.iceServers) ? (msg.iceServers as IceServer[]) : [];
        setState("ready");
      } else if ((msg.t === "sent" || msg.t === "offline") && typeof msg.id === "string") {
        const p = pending.get(msg.id);
        if (!p) return;
        clearTimeout(p.timer);
        pending.delete(msg.id);
        p.resolve(msg.t);
      } else if (
        msg.t === "deliver" &&
        typeof msg.env === "string" &&
        typeof msg.fromMbox === "string"
      ) {
        for (const cb of [...deliverCbs]) cb(msg.env, msg.fromMbox);
      }
    });
    sock.on("close", (code: number) => {
      clearTimeout(connectTimer);
      if (ws !== sock) return;
      ws = undefined;
      failPending();
      if (closed) return;
      if (code === CLOSE_REPLACED) {
        closed = true; // another session owns this mailbox; do not fight for it
        setState("offline", "replaced");
        return;
      }
      setState("offline", authed ? "disconnected" : "connect-failed");
      schedule(SLOW_CLOSES.has(code));
    });
  }

  connect();

  return {
    send(to, envText) {
      if (state !== "ready" || !ws) return Promise.reject(new Error("not-ready"));
      const id = randomBytes(16).toString("base64url");
      const sock = ws;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve("offline");
        }, sendTimeoutMs);
        pending.set(id, { resolve, timer });
        try {
          sock.send(JSON.stringify({ t: "send", to, id, env: envText }));
        } catch {
          clearTimeout(timer);
          pending.delete(id);
          resolve("offline");
        }
      });
    },
    onDeliver(cb) {
      deliverCbs.add(cb);
      return () => deliverCbs.delete(cb);
    },
    onState(cb) {
      stateCbs.add(cb);
      return () => stateCbs.delete(cb);
    },
    iceServers: () => ice,
    close() {
      if (closed && !ws && !retry) return;
      closed = true;
      if (retry) clearTimeout(retry);
      retry = undefined;
      const sock = ws;
      ws = undefined;
      failPending();
      if (sock) sock.close();
      if (state !== "offline" || sock) setState("offline", "closed");
    },
  };
}
