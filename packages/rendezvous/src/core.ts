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
  claim(mbox: string, conn: Conn): void;
  release(mbox: string, conn: Conn): void;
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

export const MAX_FRAME_BYTES = 65536;
export const SENDS_PER_MINUTE = 30;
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
} as const;

export function memoryRegistry(): Registry {
  const live = new Map<string, Conn>();
  return {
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

export function createRendezvousCore(deps: RendezvousDeps): { open(conn: Conn): void } {
  const registry = deps.registry ?? memoryRegistry();
  const windows = new Map<string, { start: number; count: number }>();

  function allowSend(mbox: string): boolean {
    const now = deps.now();
    let w = windows.get(mbox);
    if (!w || now - w.start >= WINDOW_MS) {
      w = { start: now, count: 0 };
      windows.set(mbox, w);
    }
    w.count += 1;
    return w.count <= SENDS_PER_MINUTE;
  }

  function open(conn: Conn): void {
    const nonce = bytesToB64url(deps.random(32));
    let state: "challenge" | "authing" | "ready" | "closed" = "challenge";
    let mbox = "";

    const isClosed = () => state === "closed";
    const fail = (code: number, reason: string) => {
      if (state === "closed") return;
      state = "closed";
      clearTimeout(timer);
      conn.close(code, reason);
    };
    const timer = setTimeout(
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
        owned !== undefined && (await deps.verify(publicSsh, `jarvis-rdv-v1\n${nonce}`, sig));
      if (isClosed()) return;
      if (!ok || owned === undefined) return fail(CLOSE.badAuth, "bad signature");
      const ice = await deps.iceServers();
      if (isClosed()) return;
      clearTimeout(timer);
      state = "ready";
      mbox = owned;
      registry.claim(mbox, conn);
      conn.send(JSON.stringify({ t: "ready", mbox, iceServers: ice }));
    };

    const send = async (frame: Record<string, unknown>) => {
      const { to, id, env } = frame;
      if (typeof to !== "string" || !MAILBOX_PATTERN.test(to) || env === undefined) {
        return fail(CLOSE.badFrame, "bad send");
      }
      if (!allowSend(mbox)) return fail(CLOSE.rateLimited, "rate limit");
      const echo = typeof id === "string" ? id : "";
      const delivered = await registry.deliver(to, JSON.stringify({ t: "deliver", env }));
      if (isClosed()) return;
      conn.send(JSON.stringify({ t: delivered ? "sent" : "offline", id: echo }));
    };

    conn.onMessage((text) => {
      if (state === "closed") return;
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
    conn.send(JSON.stringify({ t: "challenge", nonce }));
  }

  return { open };
}
