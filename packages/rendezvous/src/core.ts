// The rendezvous core: pure protocol logic, no sockets, no Node, no storage.
// An adapter (node.ts, worker.ts) wraps each transport socket as a `Conn`.
// A peer proves it owns a mailbox by signing a challenge with its device key;
// after that it may send opaque signed envelopes to other online mailboxes.
// The relay never looks inside `env`: only `to` and the frame size are checked.
import { MAILBOX_PATTERN } from "@jarvis/wire";

export type IceServer = { urls: string | string[]; username?: string; credential?: string };

export type Conn = {
  send(text: string): void;
  close(code: number, reason: string): void;
  onMessage(cb: (text: string) => void): void;
  onClose(cb: () => void): void;
};

/** Where live sockets are kept. The default is an in-memory map. */
export type Registry = {
  /** Make `conn` the live socket for `mbox`; the previous one is closed with 4001. */
  claim(mbox: string, conn: Conn): void | Promise<void>;
  release(mbox: string, conn: Conn): void;
  /** Counts one send for `mbox`; false once it is over 30 in the current minute. */
  rateLimit(mbox: string): boolean | Promise<boolean>;
  /** True when the target had a live socket and the frame was handed to it. */
  deliver(mbox: string, text: string): boolean | Promise<boolean>;
};

export type RendezvousDeps = {
  now(): number;
  random(n: number): Uint8Array;
  verify(publicSsh: string, data: string, sig: string): Promise<boolean>;
  /** Mailbox for a key, or undefined when the key is not a valid ssh-ed25519 key. */
  mailboxOf(publicSsh: string): string | undefined | Promise<string | undefined>;
  iceServers(): Promise<IceServer[]>;
  registry?: Registry;
  authTimeoutMs?: number;
};

/** The keepalive: a client quiet for 30 s sends exactly PING; the relay answers PONG. */
export const PING = '{"t":"ping"}';
export const PONG = '{"t":"pong"}';
export const MAX_FRAME_BYTES = 65536;
export const SENDS_PER_MINUTE = 30;
/** The client-chosen id echoed in sent/offline: 22 base64url chars. */
export const SEND_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
/** `limited` replies tolerated on one socket before it is closed with 4029. */
const MAX_LIMITED_REPLIES = 60;
const WINDOW_MS = 60_000;
const AUTH_TIMEOUT_MS = 10_000;
const encoder = new TextEncoder();

/** Unpadded base64url (btoa exists in both Node and workerd; Buffer does not). */
function bytesToB64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export const CLOSE = {
  replaced: 4001,
  badAuth: 4003,
  authTimeout: 4008,
  tooLarge: 4009,
  badFrame: 4400,
  rateLimited: 4029,
  internal: 1011,
} as const;

export function memoryRegistry(now: () => number = Date.now): Registry & { windowCount(): number } {
  const live = new Map<string, Conn>();
  const windows = new Map<string, { start: number; count: number }>();
  let lastSweep = 0;
  return {
    windowCount: () => windows.size,
    rateLimit(mbox) {
      const t = now();
      // Sweep expired windows so the map cannot grow without bound.
      if (windows.size > 1000 && t - lastSweep >= WINDOW_MS) {
        lastSweep = t;
        for (const [key, w] of windows) if (t - w.start >= WINDOW_MS) windows.delete(key);
      }
      let w = windows.get(mbox);
      if (!w || t - w.start >= WINDOW_MS) {
        w = { start: t, count: 0 };
        windows.set(mbox, w);
      }
      w.count += 1;
      return w.count <= SENDS_PER_MINUTE;
    },
    claim(mbox, conn) {
      const old = live.get(mbox);
      live.set(mbox, conn);
      if (old && old !== conn) old.close(CLOSE.replaced, "replaced by a newer connection");
    },
    release(mbox, conn) {
      if (live.get(mbox) === conn) live.delete(mbox);
    },
    deliver(mbox, text) {
      const target = live.get(mbox);
      if (!target) return false;
      target.send(text);
      return true;
    },
  };
}

function parse(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `onReady` runs once, when the socket has proved its mailbox (an adapter's unauthenticated cap;
 * the Worker also records the mailbox on the socket so it survives hibernation).
 * `resume` re-attaches a socket that already proved `mbox` (the Worker, after its Durable Object
 * woke from hibernation): no challenge, no auth timer, straight to "ready". Per-socket counters
 * (the `limited` replies tolerated before 4029) start again from zero.
 */
export type OpenContext = {
  host: string;
  onReady?: (mbox: string) => void;
  resume?: { mbox: string };
};

export function createRendezvousCore(deps: RendezvousDeps): {
  open(conn: Conn, ctx: OpenContext): void;
} {
  const registry = deps.registry ?? memoryRegistry(deps.now);
  function open(conn: Conn, ctx: OpenContext): void {
    const nonce = ctx.resume ? "" : bytesToB64url(deps.random(32));
    let state: "challenge" | "authing" | "ready" | "closed" = ctx.resume ? "ready" : "challenge";
    let mbox = ctx.resume?.mbox ?? "";
    let limitedReplies = 0;

    const isClosed = () => state === "closed";
    const fail = (code: number, reason: string) => {
      if (state === "closed") return;
      state = "closed";
      clearTimeout(timer);
      conn.close(code, reason);
    };
    const timer = ctx.resume
      ? undefined
      : setTimeout(
          () => state !== "ready" && fail(CLOSE.authTimeout, "auth timeout"),
          deps.authTimeoutMs ?? AUTH_TIMEOUT_MS,
        );

    const auth = async (frame: Record<string, unknown>) => {
      const { publicSsh, sig } = frame;
      if (typeof publicSsh !== "string" || typeof sig !== "string")
        return fail(CLOSE.badFrame, "bad auth");
      state = "authing";
      const owned = await deps.mailboxOf(publicSsh);
      const ok =
        owned !== undefined &&
        (await deps.verify(publicSsh, `jarvis-rdv-v1\n${ctx.host}\n${nonce}`, sig));
      if (isClosed()) return;
      if (!ok || owned === undefined) return fail(CLOSE.badAuth, "bad signature");
      const ice = await deps.iceServers();
      if (isClosed()) return;
      clearTimeout(timer);
      state = "ready";
      mbox = owned;
      try {
        await registry.claim(mbox, conn);
      } catch {
        return fail(CLOSE.internal, "internal error");
      }
      if (isClosed()) {
        registry.release(mbox, conn);
        return;
      }
      ctx.onReady?.(mbox);
      conn.send(JSON.stringify({ t: "ready", mbox, iceServers: ice }));
    };

    const send = async (frame: Record<string, unknown>) => {
      const { to, id, env } = frame;
      if (
        typeof to !== "string" ||
        !MAILBOX_PATTERN.test(to) ||
        typeof id !== "string" ||
        !SEND_ID_PATTERN.test(id) ||
        env === undefined
      ) {
        return fail(CLOSE.badFrame, "bad send");
      }
      if (!(await registry.rateLimit(mbox))) {
        // Over the per-minute budget: say so, so the client can back off
        // without reconnecting. A sender that ignores it is still cut off.
        if (++limitedReplies > MAX_LIMITED_REPLIES) return fail(CLOSE.rateLimited, "rate limit");
        if (!isClosed()) conn.send(JSON.stringify({ t: "limited", id }));
        return;
      }
      const delivered = await registry.deliver(
        to,
        JSON.stringify({ t: "deliver", env, fromMbox: mbox }),
      );
      if (isClosed()) return;
      conn.send(JSON.stringify({ t: delivered ? "sent" : "offline", id }));
    };

    conn.onMessage((text) => {
      if (state === "closed") return;
      // App-level keepalive, before or after auth; not a send, so not counted. Only this exact
      // text: the Worker runtime answers the same text itself (setWebSocketAutoResponse).
      if (text === PING) {
        conn.send(PONG);
        return;
      }
      if (encoder.encode(text).length > MAX_FRAME_BYTES)
        return fail(CLOSE.tooLarge, "frame too large");
      const frame = parse(text);
      if (!frame) return fail(CLOSE.badFrame, "bad frame");
      if (state === "challenge" && frame.t === "auth") {
        void auth(frame).catch(() => fail(CLOSE.badAuth, "auth failed"));
      } else if (state === "ready" && frame.t === "send") {
        void send(frame).catch(() => fail(CLOSE.badFrame, "send failed"));
      } else {
        fail(CLOSE.badFrame, "unexpected frame");
      }
    });
    conn.onClose(() => {
      clearTimeout(timer);
      if (state === "ready") registry.release(mbox, conn);
      state = "closed";
    });
    if (!ctx.resume) conn.send(JSON.stringify({ t: "challenge", nonce }));
  }

  return { open };
}
