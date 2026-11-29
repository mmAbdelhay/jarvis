// Multiplexed byte streams over one PeerLink channel ("partyline" label).
// Frames are JSON text: {s, o: "open"|"data"|"end"|"rst", d?: base64}.
// Only the member opens streams; the host decides via allowOpen.
import type { Socket } from "node:net";
import type { Channel } from "./peer-link.js";

export const TUNNEL_CHUNK = 48 * 1024;
const MAX_ID = 0x7fffffff;
const MAX_B64 = Math.ceil(TUNNEL_CHUNK / 3) * 4;

export type TunnelStream = {
  id: number;
  write(bytes: Uint8Array): void;
  end(): void;
  reset(): void;
  onData(cb: (b: Uint8Array) => void): void;
  onEnd(cb: () => void): void;
  onReset(cb: () => void): void;
};

export type TunnelEnd = { open(): TunnelStream; close(): void };

export type TunnelOptions = {
  channel: Channel;
  role: "member" | "host";
  onOpen?(stream: TunnelStream): void;
  allowOpen?(): boolean;
  maxStreams?: number;
  maxBufferedBytes?: number;
};

type Internal = {
  api: TunnelStream;
  localEnded: boolean;
  remoteEnded: boolean;
  dead: boolean;
  queue: Uint8Array[];
  queued: number;
  queuedEnd: boolean;
  dataCb?: (b: Uint8Array) => void;
  endCb?: () => void;
  resetCbs: (() => void)[];
};

const B64 = /^(?=.)[A-Za-z0-9+/]*={0,2}$/;
const isId = (n: unknown): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= MAX_ID;

export function createTunnelEnd(opts: TunnelOptions): TunnelEnd {
  const { channel, role } = opts;
  const maxStreams = opts.maxStreams ?? 1024;
  const maxBuffered = opts.maxBufferedBytes ?? 1024 * 1024;
  const streams = new Map<number, Internal>();
  let closed = false;
  let nextId = 1;

  const sendFrame = (s: number, o: string, d?: string): void => {
    if (closed) return;
    channel.send(JSON.stringify(d === undefined ? { s, o } : { s, o, d }));
  };

  const kill = (st: Internal, notify: boolean): void => {
    if (st.dead) return;
    st.dead = true;
    streams.delete(st.api.id);
    st.queue = [];
    st.queued = 0;
    if (notify)
      for (const cb of st.resetCbs) {
        try {
          cb();
        } catch {}
      }
  };

  const finishIfDone = (st: Internal): void => {
    if (st.localEnded && st.remoteEnded) kill(st, false);
  };

  const reset = (st: Internal): void => {
    if (st.dead) return;
    sendFrame(st.api.id, "rst");
    kill(st, true);
  };

  // A throwing user callback resets only its own stream.
  const guard = (st: Internal, fn: () => void): void => {
    try {
      fn();
    } catch {
      reset(st);
    }
  };

  const makeStream = (id: number): Internal => {
    const st: Internal = {
      localEnded: false,
      remoteEnded: false,
      dead: false,
      queue: [],
      queued: 0,
      queuedEnd: false,
      resetCbs: [],
      api: {
        id,
        write(bytes) {
          if (st.dead || st.localEnded) return;
          for (let i = 0; i < bytes.length; i += TUNNEL_CHUNK) {
            const part = bytes.subarray(i, i + TUNNEL_CHUNK);
            sendFrame(id, "data", Buffer.from(part).toString("base64"));
          }
        },
        end() {
          if (st.dead || st.localEnded) return;
          st.localEnded = true;
          sendFrame(id, "end");
          finishIfDone(st);
        },
        reset() {
          reset(st);
        },
        onData(cb) {
          st.dataCb = cb;
          const q = st.queue;
          st.queue = [];
          st.queued = 0;
          for (const b of q) {
            if (st.dead) return;
            guard(st, () => cb(b));
          }
          if (st.queuedEnd && !st.dead) {
            st.queuedEnd = false;
            const e = st.endCb;
            if (e) guard(st, e);
          }
        },
        onEnd(cb) {
          st.endCb = cb;
          if (st.queuedEnd && st.queue.length === 0) {
            st.queuedEnd = false;
            guard(st, cb);
          }
        },
        onReset(cb) {
          st.resetCbs.push(cb);
        },
      },
    };
    streams.set(id, st);
    return st;
  };

  const deliverData = (st: Internal, bytes: Uint8Array): void => {
    const cb = st.dataCb;
    if (cb) guard(st, () => cb(bytes));
    else {
      st.queue.push(bytes);
      st.queued += bytes.length;
      if (st.queued > maxBuffered) reset(st);
    }
  };

  const deliverEnd = (st: Internal): void => {
    st.remoteEnded = true;
    const cb = st.endCb;
    if (cb && st.queue.length === 0) guard(st, cb);
    else st.queuedEnd = true;
    finishIfDone(st);
  };

  const handle = (text: string) => {
    if (closed) return;
    let f: { s?: unknown; o?: unknown; d?: unknown };
    try {
      f = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof f !== "object" || f === null) return;
    const s = f.s;
    if (!isId(s)) return;
    const bad = () => {
      const st = streams.get(s);
      if (st) reset(st);
      else sendFrame(s, "rst");
    };
    const st = streams.get(s);
    switch (f.o) {
      case "open": {
        if (role !== "host" || st) return bad();
        let allowed = false;
        try {
          allowed = streams.size < maxStreams && opts.allowOpen?.() === true;
        } catch {}
        if (!allowed) return bad();
        const created = makeStream(s);
        guard(created, () => opts.onOpen?.(created.api));
        return;
      }
      case "data": {
        if (!st || st.remoteEnded) return bad();
        if (typeof f.d !== "string" || f.d.length > MAX_B64 || !B64.test(f.d) || f.d.length % 4)
          return bad();
        const bytes = new Uint8Array(Buffer.from(f.d, "base64"));
        if (bytes.length > TUNNEL_CHUNK) return bad();
        deliverData(st, bytes);
        return;
      }
      case "end": {
        if (!st || st.remoteEnded) return bad();
        deliverEnd(st);
        return;
      }
      case "rst": {
        if (st) kill(st, true);
        return;
      }
      default:
        bad();
    }
  };
  channel.onMessage((text) => {
    try {
      handle(text);
    } catch {}
  });

  return {
    open() {
      if (role !== "member") throw new Error("tunnel-host-cannot-open");
      if (closed) throw new Error("tunnel-closed");
      if (streams.size >= maxStreams) throw new Error("tunnel-max-streams");
      while (streams.has(nextId)) nextId = nextId >= MAX_ID ? 1 : nextId + 1;
      const id = nextId;
      nextId = nextId >= MAX_ID ? 1 : nextId + 1;
      const st = makeStream(id);
      sendFrame(id, "open");
      return st.api;
    },
    close() {
      if (closed) return;
      for (const st of [...streams.values()]) reset(st);
      closed = true;
    },
  };
}

/**
 * Pipes a tunnel stream and a TCP socket both ways, propagating end and reset.
 * The socket MUST be created with allowHalfOpen: true, otherwise a peer ending its
 * side would auto-end ours and cut off replies; this is asserted at runtime.
 */
export function pipeTcp(
  stream: TunnelStream,
  socket: Socket,
  opts: { maxBufferedBytes?: number } = {},
): void {
  if (!socket.allowHalfOpen) throw new Error("pipeTcp-requires-allowHalfOpen");
  const cap = opts.maxBufferedBytes ?? 1024 * 1024;
  stream.onData((b) => {
    if (socket.destroyed) return;
    socket.write(b);
    if (socket.writableLength > cap) {
      stream.reset();
      socket.destroy();
    }
  });
  stream.onEnd(() => socket.end());
  stream.onReset(() => socket.destroy());
  socket.on("data", (b) => stream.write(b));
  socket.on("end", () => stream.end());
  socket.on("error", () => stream.reset());
  socket.on("close", () => stream.reset());
}
