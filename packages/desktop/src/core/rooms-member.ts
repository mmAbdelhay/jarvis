// Member side of the room tunnel: one loopback HTTP-agnostic TCP proxy per host contact. Every
// inbound connection becomes a tunnel stream over the PeerLink to that host; with the host
// offline the agent's MCP call gets a fast, hand-written 503. No Electron imports.
import { createServer, type Server, type Socket } from "node:net";
import type { CollabStore, PeerLink, TunnelEnd } from "@jarvis/platform";
import { createTunnelEnd, pipeTcp } from "@jarvis/platform";

export type RoomsMemberDeps = {
  store: Pick<CollabStore, "contact">;
  /** collab-peer's dial: the live link to a contact's mailbox. */
  link(mbox: string): Promise<PeerLink>;
  /** Deadline for the link before the 503 (default 2000). */
  connectDeadlineMs?: number;
  log?(line: string): void;
};

export type RoomsMember = {
  ensureProxy(hostLogin: string): Promise<{ url: string; port: number }>;
  closeProxy(hostLogin: string): Promise<void>;
  close(): Promise<void>;
};

const OFFLINE_BODY = JSON.stringify({ error: "room host offline" });
const OFFLINE =
  "HTTP/1.1 503 Service Unavailable\r\n" +
  "Content-Type: application/json\r\n" +
  `Content-Length: ${Buffer.byteLength(OFFLINE_BODY)}\r\n` +
  "Connection: close\r\n\r\n" +
  OFFLINE_BODY;

type Proxy = { server: Server; port: number; sockets: Set<Socket> };

export function createRoomsMember(deps: RoomsMemberDeps): RoomsMember {
  const deadline = deps.connectDeadlineMs ?? 2000;
  const proxies = new Map<string, Proxy>();
  const starting = new Map<string, Promise<Proxy>>();
  const tunnels = new WeakMap<PeerLink, TunnelEnd>();
  const key = (login: string): string => login.toLowerCase();

  function tunnelFor(link: PeerLink): TunnelEnd {
    let t = tunnels.get(link);
    if (t === undefined) {
      const created = createTunnelEnd({ channel: link.channel("partyline"), role: "member" });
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
  async function linkWithin(login: string): Promise<PeerLink | undefined> {
    const contact = deps.store.contact(login);
    if (contact === undefined) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), deadline);
    });
    try {
      return await Promise.race([deps.link(contact.mbox).catch(() => undefined), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  function offline(socket: Socket): void {
    if (socket.destroyed) return;
    socket.end(OFFLINE);
    const t = setTimeout(() => socket.destroy(), 2000);
    t.unref();
    socket.once("close", () => clearTimeout(t));
  }

  async function onConnection(login: string, socket: Socket): Promise<void> {
    const link = await linkWithin(login);
    if (socket.destroyed) return;
    if (link === undefined) return offline(socket);
    try {
      const stream = tunnelFor(link).open();
      pipeTcp(stream, socket);
    } catch {
      offline(socket);
    }
  }

  async function start(login: string): Promise<Proxy> {
    const sockets = new Set<Socket>();
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.on("error", () => undefined);
      onConnection(login, socket).catch((e: unknown) => {
        deps.log?.(`rooms member: ${e instanceof Error ? e.message : "error"}`);
        offline(socket);
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (addr === null || typeof addr === "string") throw new Error("proxy-no-port");
    return { server, port: addr.port, sockets };
  }

  async function stop(p: Proxy): Promise<void> {
    for (const s of p.sockets) s.destroy();
    await new Promise<void>((resolve) => p.server.close(() => resolve()));
  }

  return {
    async ensureProxy(hostLogin) {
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
      }
      return { url: `http://127.0.0.1:${p.port}/mcp`, port: p.port };
    },
    async closeProxy(hostLogin) {
      const k = key(hostLogin);
      await starting.get(k)?.catch(() => undefined);
      const p = proxies.get(k);
      proxies.delete(k);
      if (p) await stop(p);
    },
    async close() {
      await Promise.allSettled([...starting.values()]);
      const all = [...proxies.values()];
      proxies.clear();
      await Promise.all(all.map(stop));
    },
  };
}
