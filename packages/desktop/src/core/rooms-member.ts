// Member side of the room tunnel: one loopback TCP proxy per host contact. Every inbound
// connection becomes a tunnel stream over the PeerLink to that host; with the host offline (no
// link, or a half-open one that stopped answering pings) the agent's MCP call gets a fast,
// hand-written 503. The Host header must name this proxy (DNS-rebinding guard); it is forwarded
// unchanged so partyline's watch URLs point at the proxy (spike Q8). No Electron imports.
import { createServer, type Server, type Socket } from "node:net";
import type { CollabStore, PeerLink, TunnelEnd, TunnelStream } from "@jarvis/platform";
import { createTunnelEnd, pipeTcp } from "@jarvis/platform";
import {
  createRelabeler,
  type Relabeler,
  type RequestInfo,
  rewriteRequestHead,
} from "./rooms-relabel.js";
import { tunnelLabel } from "./rooms-tunnel-host.js";

export type RoomsMemberDeps = {
  store: Pick<CollabStore, "contact">;
  /** collab-peer's dial: the live link to a contact's mailbox. */
  link(mbox: string): Promise<PeerLink>;
  /** collab-peer's liveness check: false for a link that stopped answering pings. */
  isOnline?(link: PeerLink): boolean;
  /** Deadline for the link before the 503 (default 2000). */
  connectDeadlineMs?: number;
  log?(line: string): void;
};

export type RoomsMember = {
  ensureProxy(hostLogin: string): Promise<{ url: string; port: number }>;
  closeProxy(hostLogin: string): Promise<void>;
  /** Closes the proxies of hosts that are no longer active contacts. */
  reconcile(): Promise<void>;
  close(): Promise<void>;
};

const body = (text: string): string => text;
const reply = (status: string, json: string): string =>
  `HTTP/1.1 ${status}\r\nContent-Type: application/json\r\n` +
  `Content-Length: ${Buffer.byteLength(body(json))}\r\nConnection: close\r\n\r\n${json}`;
const OFFLINE = reply("503 Service Unavailable", JSON.stringify({ error: "room host offline" }));
const REFUSED = reply("503 Service Unavailable", JSON.stringify({ error: "room host refused" }));
const BAD_REQUEST = reply("400 Bad Request", JSON.stringify({ error: "bad request" }));
const BAD_HOST = reply("403 Forbidden", JSON.stringify({ error: "bad host header" }));

const MAX_HEAD = 16 * 1024;
const HEAD_WAIT_MS = 10_000;

type Proxy = { server: Server; port: number; sockets: Set<Socket> };

export function createRoomsMember(deps: RoomsMemberDeps): RoomsMember {
  const deadline = deps.connectDeadlineMs ?? 2000;
  const proxies = new Map<string, Proxy>();
  const starting = new Map<string, Promise<Proxy>>();
  const tunnels = new WeakMap<PeerLink, TunnelEnd>();
  let closed = false;
  const key = (login: string): string => login.toLowerCase();

  function tunnelFor(link: PeerLink): TunnelEnd {
    let t = tunnels.get(link);
    if (t === undefined) {
      const created = createTunnelEnd({
        channel: link.channel(tunnelLabel(link.remote.mbox)),
        role: "member",
      });
      t = created;
      tunnels.set(link, created);
      link.onClose(() => {
        tunnels.delete(link);
        created.close();
      });
    }
    return t;
  }

  /** The link, or undefined when it did not come up within the deadline. */
  async function linkWithin(mbox: string): Promise<PeerLink | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), deadline);
    });
    try {
      return await Promise.race([deps.link(mbox).catch(() => undefined), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  function finish(socket: Socket, text: string): void {
    if (socket.destroyed) return;
    socket.end(text);
    const t = setTimeout(() => socket.destroy(), 2000);
    t.unref();
    socket.once("close", () => clearTimeout(t));
  }

  /** The Host header value of a request head, lowercased. */
  function hostHeader(head: string): string | undefined {
    for (const line of head.split("\r\n").slice(1)) {
      const m = /^host:\s*(.*)$/i.exec(line);
      if (m) return (m[1] ?? "").trim().toLowerCase();
    }
    return undefined;
  }

  function guarded(stream: TunnelStream, socket: Socket): TunnelStream {
    let got = false;
    return {
      ...stream,
      onData(cb) {
        stream.onData((b) => {
          got = true;
          cb(b);
        });
      },
      onReset(cb) {
        stream.onReset(() => {
          // Reset before a single byte came back: the host refused (role, team, upstream).
          if (!got && !socket.destroyed) finish(socket, REFUSED);
          else cb();
        });
      },
    };
  }

  /** I1: the host's replies, rebuilt by rooms-relabel before the agent sees a byte. */
  function relabelled(stream: TunnelStream, info: RequestInfo, socket: Socket): TunnelStream {
    let relabeler: Relabeler | undefined;
    // Ending the socket (not resetting the stream) lets a 502 already written reach the agent;
    // the socket's close then resets the stream (pipeTcp).
    const kill = (): void => {
      if (socket.destroyed) return;
      socket.end();
      const t = setTimeout(() => socket.destroy(), 2000);
      t.unref();
    };
    return {
      ...stream,
      onData(cb) {
        const r = createRelabeler(info, (b) => cb(b), kill);
        relabeler = r;
        stream.onData((b) => r.push(b));
      },
      onEnd(cb) {
        stream.onEnd(() => {
          relabeler?.end();
          cb();
        });
      },
    };
  }

  async function onConnection(login: string, port: number, socket: Socket): Promise<void> {
    // Read the request head first: it names the Host the agent used.
    const chunks: Buffer[] = [];
    let len = 0;
    const head = await new Promise<string | undefined>((resolve) => {
      const t = setTimeout(() => resolve(undefined), HEAD_WAIT_MS);
      const onData = (b: Buffer): void => {
        chunks.push(b);
        len += b.length;
        const text = Buffer.concat(chunks).toString("latin1");
        if (text.includes("\r\n\r\n") || len > MAX_HEAD) {
          cleanup();
          resolve(len > MAX_HEAD && !text.includes("\r\n\r\n") ? "" : text);
        }
      };
      const onEnd = (): void => {
        cleanup();
        resolve(undefined);
      };
      const cleanup = (): void => {
        clearTimeout(t);
        socket.off("data", onData);
        socket.off("end", onEnd);
        socket.off("close", onEnd);
        socket.pause();
      };
      socket.on("data", onData);
      socket.once("end", onEnd);
      socket.once("close", onEnd);
    });
    if (head === undefined || socket.destroyed) return void socket.destroy();
    const host = hostHeader(head);
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
      return finish(socket, BAD_HOST);

    const contact = deps.store.contact(login);
    if (closed || contact === undefined || contact.state !== "active")
      return finish(socket, OFFLINE);
    const link = await linkWithin(contact.mbox);
    if (socket.destroyed) return;
    if (link === undefined || deps.isOnline?.(link) === false) return finish(socket, OFFLINE);
    const all = Buffer.concat(chunks);
    const end = all.indexOf("\r\n\r\n");
    const rewritten = rewriteRequestHead(all.subarray(0, end).toString("latin1"));
    if (rewritten === undefined) return finish(socket, BAD_REQUEST);
    try {
      const stream = tunnelFor(link).open();
      stream.write(
        Buffer.concat([Buffer.from(`${rewritten.head}\r\n\r\n`, "latin1"), all.subarray(end + 4)]),
      );
      pipeTcp(guarded(relabelled(stream, rewritten.info, socket), socket), socket);
      socket.resume();
    } catch {
      finish(socket, OFFLINE);
    }
  }

  async function start(login: string): Promise<Proxy> {
    const sockets = new Set<Socket>();
    let port = 0;
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.on("error", () => undefined);
      onConnection(login, port, socket).catch((e: unknown) => {
        deps.log?.(`rooms member: ${e instanceof Error ? e.message : "error"}`);
        finish(socket, OFFLINE);
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (addr === null || typeof addr === "string") throw new Error("proxy-no-port");
    port = addr.port;
    return { server, port, sockets };
  }

  async function stop(p: Proxy): Promise<void> {
    for (const s of p.sockets) s.destroy();
    await new Promise<void>((resolve) => p.server.close(() => resolve()));
  }

  async function closeProxy(hostLogin: string): Promise<void> {
    const k = key(hostLogin);
    await starting.get(k)?.catch(() => undefined);
    const p = proxies.get(k);
    proxies.delete(k);
    if (p) await stop(p);
  }

  return {
    async ensureProxy(hostLogin) {
      if (closed) throw new Error("rooms-member-closed");
      const k = key(hostLogin);
      if (deps.store.contact(hostLogin) === undefined) throw new Error("unknown-contact");
      let p = proxies.get(k);
      if (p === undefined) {
        let pending = starting.get(k);
        if (pending === undefined) {
          pending = start(hostLogin).then((made) => {
            proxies.set(k, made);
            return made;
          });
          starting.set(k, pending);
          pending.then(
            () => starting.delete(k),
            () => starting.delete(k),
          );
        }
        p = await pending;
        if (closed) {
          await closeProxy(hostLogin);
          throw new Error("rooms-member-closed");
        }
      }
      return { url: `http://127.0.0.1:${p.port}/mcp`, port: p.port };
    },
    closeProxy,
    async reconcile() {
      for (const k of [...proxies.keys()]) {
        const c = deps.store.contact(k);
        if (c === undefined || c.state !== "active") await closeProxy(k);
      }
    },
    async close() {
      closed = true;
      await Promise.allSettled([...starting.values()]);
      const all = [...proxies.values()];
      proxies.clear();
      await Promise.all(all.map(stop));
    },
  };
}
