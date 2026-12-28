// One authenticated WebSocket to the rendezvous relay. Carries signed signaling
// envelopes (opaque text here) to and from other devices' mailboxes.
import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import type { DeviceKey } from "./device-key.js";

export type RendezvousState = "connecting" | "ready" | "offline";
export type IceServer = { urls: string | string[]; username?: string; credential?: string };

export type RendezvousClient = {
  /**
   * Rejects "not-ready" when not connected and "too-large" over 64 KiB (UTF-8).
   * "offline" is definitive only when the relay said so; when it comes from a
   * dropped socket or a timeout, delivery is unknown, so callers must tolerate
   * duplicates.
   */
  send(to: string, envText: string): Promise<"sent" | "offline">;
  onDeliver(cb: (envText: string, fromMbox: string) => void): () => void;
  onState(cb: (state: RendezvousState, reason?: string) => void): () => void;
  iceServers(): IceServer[];
  /** Current state (subscribing does not replay it). */
  state(): { state: RendezvousState; reason?: string };
  close(): void;
};

export type RendezvousClientOpts = {
  url: string;
  key: DeviceKey;
  WebSocketImpl?: typeof WebSocket;
  /** Uniform [0,1). Injected for tests. */
  random?: () => number;
  backoff?: { minMs: number; maxMs: number };
  /** How long send() waits for sent/offline before resolving "offline". */
  sendTimeoutMs?: number;
  /** How long a connection may take to become ready before it is dropped. */
  connectTimeoutMs?: number;
  /**
   * No frame and no ping for this long means the socket is dead: it is terminated and
   * reconnected. Our own keepalive (keepaliveMs) draws a pong well inside it. Default 75 s.
   */
  livenessMs?: number;
  /**
   * After this long with no frame received, send the app-level keepalive
   * `{"t":"ping"}` (the relay answers `{"t":"pong"}`; on the Cloudflare Worker the runtime
   * answers it without waking the Durable Object). Default 30 s.
   */
  keepaliveMs?: number;
  /** Reconnect timer; injected for tests. */
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
};

/** Sent to our own mailbox to ask the relay whether our other device is on it. Never a signed
 *  envelope, and ignored by whoever receives it. */
export const RELAY_PROBE = "jarvis-probe";
const MAX_ENV_BYTES = 65536;
/** Largest relay frame accepted: the envelope cap plus JSON framing, with margin. */
const MAX_INBOUND_BYTES = 128 * 1024;
const PING = '{"t":"ping"}';
const CLOSE_REPLACED = 4001;
const CLOSE_BAD_AUTH = 4003;
// Auth / protocol / rate problems: retry only at the slowest cadence.
const SLOW_CLOSES = new Set([4003, 4008, 4029, 4400]);

export function createRendezvousClient(opts: RendezvousClientOpts): RendezvousClient {
  const Impl = opts.WebSocketImpl ?? WebSocket;
  const { minMs, maxMs } = opts.backoff ?? { minMs: 1000, maxMs: 60_000 };
  const random = opts.random ?? Math.random;
  const sendTimeoutMs = opts.sendTimeoutMs ?? 10_000;
  const connectTimeoutMs = opts.connectTimeoutMs ?? 15_000;
  const livenessMs = opts.livenessMs ?? 75_000;
  const keepaliveMs = opts.keepaliveMs ?? 30_000;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  // The signature binds to the host[:port] we dial.
  let parsed: URL;
  try {
    parsed = new URL(opts.url);
  } catch {
    throw new Error("bad-url");
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") throw new Error("bad-url");
  const host = parsed.host.toLowerCase();

  const deliverCbs = new Set<(env: string, from: string) => void>();
  const stateCbs = new Set<(s: RendezvousState, reason?: string) => void>();
  const pending = new Map<
    string,
    { resolve: (r: "sent" | "offline") => void; timer: ReturnType<typeof setTimeout> }
  >();

  let state: RendezvousState = "offline";
  let stateReason: string | undefined;
  let ice: IceServer[] = [];
  let ws: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let closed = false;

  const setState = (s: RendezvousState, reason?: string): void => {
    state = s;
    stateReason = reason;
    for (const cb of [...stateCbs]) {
      try {
        cb(s, reason);
      } catch {
        // a faulty subscriber must not break the connection loop
      }
    }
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
    const floor = slow ? maxMs / 2 : 0;
    attempt = Math.min(attempt + 1, 30);
    retry = setTimer(
      () => {
        retry = undefined;
        connect();
      },
      Math.floor(floor + random() * (cap - floor)),
    );
  };

  function connect(): void {
    if (closed) return;
    setState("connecting");
    const sock = new Impl(opts.url, { maxPayload: MAX_INBOUND_BYTES });
    ws = sock;
    let authed = false;
    const connectTimer = setTimeout(() => sock.terminate(), connectTimeoutMs);
    // Inbound liveness: any frame or ping proves the path is alive.
    let liveTimer: ReturnType<typeof setTimeout> | undefined;
    // Outbound keepalive: nothing received for keepaliveMs, send a ping; the pong is traffic.
    let pingTimer: ReturnType<typeof setTimeout> | undefined;
    const quiet = (): void => {
      if (pingTimer) clearTimeout(pingTimer);
      pingTimer = setTimeout(() => {
        if (sock.readyState === WebSocket.OPEN) {
          try {
            sock.send(PING);
          } catch {
            // the close handler reconnects
          }
        }
        quiet();
      }, keepaliveMs);
    };
    const touch = (): void => {
      if (liveTimer) clearTimeout(liveTimer);
      liveTimer = setTimeout(() => sock.terminate(), livenessMs);
      quiet();
    };
    touch();
    sock.on("ping", touch);

    sock.on("error", () => {
      // "close" always follows; reconnect logic lives there.
    });
    sock.on("message", (data: WebSocket.RawData) => {
      touch();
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
      } else if (
        (msg.t === "sent" || msg.t === "offline" || msg.t === "limited") &&
        typeof msg.id === "string"
      ) {
        const p = pending.get(msg.id);
        if (!p) return;
        clearTimeout(p.timer);
        pending.delete(msg.id);
        // "limited": the relay refused this send over its per-minute budget. It
        // is "offline" for this send; the connection is fine, so no reconnect.
        p.resolve(msg.t === "sent" ? "sent" : "offline");
      } else if (
        msg.t === "deliver" &&
        typeof msg.env === "string" &&
        typeof msg.fromMbox === "string"
      ) {
        for (const cb of [...deliverCbs]) {
          try {
            cb(msg.env, msg.fromMbox);
          } catch {
            // ignore subscriber errors
          }
        }
      }
    });
    sock.on("close", (code: number) => {
      clearTimeout(connectTimer);
      if (liveTimer) clearTimeout(liveTimer);
      if (pingTimer) clearTimeout(pingTimer);
      if (ws !== sock) return;
      ws = undefined;
      failPending();
      if (closed) return;
      if (code === CLOSE_REPLACED) {
        closed = true; // another session owns this mailbox; do not fight for it
        setState("offline", "replaced");
        return;
      }
      schedule(SLOW_CLOSES.has(code));
      // "auth-refused": the relay rejected our signature (4003) before ready. Still retried
      // slowly like any failure; a one-shot caller (the relay setup's test) can stop on it.
      setState(
        "offline",
        authed ? "disconnected" : code === CLOSE_BAD_AUTH ? "auth-refused" : "connect-failed",
      );
    });
  }

  connect();

  return {
    send(to, envText) {
      if (Buffer.byteLength(envText, "utf8") > MAX_ENV_BYTES)
        return Promise.reject(new Error("too-large"));
      if (state !== "ready" || !ws) return Promise.reject(new Error("not-ready"));
      const id = randomBytes(16).toString("base64url");
      const sock = ws;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve("offline");
          // No answer: the socket is probably dead. Drop it; "close" reconnects.
          if (ws === sock) sock.terminate();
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
    state: () => ({ state, reason: stateReason }),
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
