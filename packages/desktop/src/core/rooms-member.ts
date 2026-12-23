// Member side of the room tunnel: one loopback TCP proxy per host contact. Every inbound
// connection becomes a tunnel stream over the PeerLink to that host; with the host offline (no
// link, or a half-open one that stopped answering pings) the agent's MCP call gets a fast,
// hand-written 503. The Host header must name this proxy (DNS-rebinding guard); it is forwarded
// unchanged so partyline's watch URLs point at the proxy (spike Q8); the relabeler rebuilds any
// watch URL on the proxy's own origin anyway, whatever the host wrote. A POST body is read whole
// first: a tool call naming a room that is not a partyline room ID is refused here, and every
// tool call is reported (onToolCall) before it leaves, so the caller can mark the session as
// instructed by a room whatever tool or room the host's reply concerns. No Electron imports.
import { createServer, type Server, type Socket } from "node:net";
import type { CollabStore, PeerLink, TunnelEnd, TunnelStream } from "@jarvis/platform";
import { createTunnelEnd, pipeTcp } from "@jarvis/platform";
import {
  createRelabeler,
  type Relabeler,
  type RequestInfo,
  rewriteRequestHead,
} from "./rooms-relabel.js";
import { constantTimeEqual } from "./fix-rooms.js";
import { tunnelLabel } from "./rooms-tunnel-host.js";

export type RoomsMemberDeps = {
  store: Pick<CollabStore, "contact">;
  /** collab-peer's dial: the live link to a contact's mailbox. */
  link(mbox: string): Promise<PeerLink>;
  /** collab-peer's liveness check: false for a link that stopped answering pings. */
  isOnline?(link: PeerLink): boolean;
  /** Deadline for the link before the 503 (default 2000). */
  connectDeadlineMs?: number;
  /**
   * Every tools/call to this host, before it is forwarded, with the bearer token the agent sent
   * (it names the room member, so the project). Throwing refuses the call: a session that could
   * not be marked must not read a room.
   */
  onToolCall?(hostLogin: string, token: string | undefined): Promise<void> | void;
  /**
   * Fix-room bearers, decided before anything else on every request (GET watch included):
   * `{ token }` swaps the agent's per-session bearer for the real token in the forwarded head,
   * `{ refuse }` answers 401 without dialling (a revoked or not yet active session, or a real fix
   * token sent directly), `undefined` is not a fix bearer and passes as before.
   */
  sessionBearer?(
    hostLogin: string,
    bearer: string | undefined,
  ): { token: string } | { refuse: true } | undefined;
  log?(line: string): void;
};

export type RoomsMember = {
  ensureProxy(hostLogin: string): Promise<{ url: string; port: number }>;
  closeProxy(hostLogin: string): Promise<void>;
  /** Ends every open connection that was authorized with this per-session bearer. */
  dropBearer(bearer: string): void;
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
const REVOKED = reply("401 Unauthorized", JSON.stringify({ error: "fix room access revoked" }));
const BAD_REQUEST = reply("400 Bad Request", JSON.stringify({ error: "bad request" }));
const BAD_HOST = reply("403 Forbidden", JSON.stringify({ error: "bad host header" }));
const LENGTH_REQUIRED = reply("411 Length Required", JSON.stringify({ error: "length required" }));
const TOO_LARGE = reply("413 Content Too Large", JSON.stringify({ error: "request too large" }));

const ROOM_ID = /^[0-9a-f]{32}$/;
const MAX_BODY = 1024 * 1024;
const refusal = (id: unknown, message: string): string =>
  reply(
    "200 OK",
    JSON.stringify({
      jsonrpc: "2.0",
      id: id ?? null,
      error: { code: -32602, message: `[partyline] Jarvis refused this call: ${message}` },
    }),
  );

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** The tools/call requests of a JSON-RPC body (one message or a batch); undefined if not JSON. */
export function toolCalls(body: string): { id: unknown; name: unknown; args: Obj }[] | undefined {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    return undefined;
  }
  return (Array.isArray(v) ? v : [v]).flatMap((m) => {
    if (!isObj(m) || m.method !== "tools/call") return [];
    const params = isObj(m.params) ? m.params : {};
    return [{ id: m.id, name: params.name, args: isObj(params.arguments) ? params.arguments : {} }];
  });
}

/** Why a tool call may not reach the host, or undefined when it may: every partyline tool but
 *  create_room names its room by a 32-character lowercase hex ID. */
export function badRoom(call: { name: unknown; args: Obj }): string | undefined {
  const room = call.args.room;
  if (call.name === "create_room")
    return room === undefined ? undefined : "create_room takes no room";
  return typeof room === "string" && ROOM_ID.test(room)
    ? undefined
    : "room must be a 32-character lowercase hex room ID";
}

/** The request head with its Authorization header replaced by `Bearer <token>` (any further
 *  Authorization header is dropped). */
function withBearer(head: string, token: string): string {
  const [first, ...lines] = head.split("\r\n");
  let done = false;
  const out: string[] = [];
  for (const line of lines) {
    if (/^authorization:/i.test(line)) {
      if (!done) out.push(`Authorization: Bearer ${token}`);
      done = true;
    } else out.push(line);
  }
  return [first, ...out].join("\r\n");
}

const MAX_HEAD = 16 * 1024;
const HEAD_WAIT_MS = 10_000;

type Proxy = { server: Server; port: number; sockets: Set<Socket> };

export function createRoomsMember(deps: RoomsMemberDeps): RoomsMember {
  const deadline = deps.connectDeadlineMs ?? 2000;
  const proxies = new Map<string, Proxy>();
  const starting = new Map<string, Promise<Proxy>>();
  const tunnels = new WeakMap<PeerLink, TunnelEnd>();
  let closed = false;
  /** Open connections that came in with a fix-session bearer, by that bearer. */
  const fixSockets = new Map<Socket, string>();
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

  /** A header's value in a request head (the first one), trimmed. */
  function header(head: string, name: string): string | undefined {
    const re = new RegExp(`^${name}:\\s*(.*)$`, "i");
    for (const line of head.split("\r\n").slice(1)) {
      const m = re.exec(line);
      if (m) return (m[1] ?? "").trim();
    }
    return undefined;
  }
  const hostHeader = (head: string): string | undefined => header(head, "host")?.toLowerCase();

  /** Reads until `buf` holds `need` bytes (the socket is paused again after); undefined on EOF. */
  function readUpTo(socket: Socket, buf: Buffer, need: number): Promise<Buffer | undefined> {
    if (buf.length >= need) return Promise.resolve(buf);
    return new Promise((resolve) => {
      const parts = [buf];
      let len = buf.length;
      const t = setTimeout(() => done(undefined), HEAD_WAIT_MS);
      const onData = (b: Buffer): void => {
        parts.push(b);
        len += b.length;
        if (len >= need) done(Buffer.concat(parts));
      };
      const onEnd = (): void => done(undefined);
      const done = (v: Buffer | undefined): void => {
        clearTimeout(t);
        socket.off("data", onData);
        socket.off("end", onEnd);
        socket.off("close", onEnd);
        socket.pause();
        resolve(v);
      };
      socket.on("data", onData);
      socket.once("end", onEnd);
      socket.once("close", onEnd);
      socket.resume();
    });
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

    let all: Buffer = Buffer.concat(chunks);
    let end = all.indexOf("\r\n\r\n");
    let bearer = /^Bearer\s+(\S+)$/i.exec(header(head, "authorization") ?? "")?.[1];
    if (deps.sessionBearer !== undefined) {
      const swap = deps.sessionBearer(login, bearer);
      if (swap !== undefined && "refuse" in swap) return finish(socket, REVOKED);
      if (swap !== undefined) {
        if (bearer !== undefined) {
          fixSockets.set(socket, bearer);
          socket.once("close", () => fixSockets.delete(socket));
        }
        bearer = swap.token;
        const swapped = withBearer(all.subarray(0, end).toString("latin1"), swap.token);
        all = Buffer.concat([Buffer.from(swapped, "latin1"), all.subarray(end)]);
        end = swapped.length;
      }
    }
    if (/^POST /.test(head)) {
      // The whole body first: a tool call is checked (and reported) before it leaves.
      if (header(head, "transfer-encoding") !== undefined) return finish(socket, LENGTH_REQUIRED);
      const cl = header(head, "content-length");
      if (cl === undefined || !/^\d{1,10}$/.test(cl)) return finish(socket, LENGTH_REQUIRED);
      if (Number(cl) > MAX_BODY) return finish(socket, TOO_LARGE);
      const full = await readUpTo(socket, all, end + 4 + Number(cl));
      if (full === undefined || socket.destroyed) return void socket.destroy();
      all = full;
      const calls = toolCalls(all.subarray(end + 4, end + 4 + Number(cl)).toString("utf8"));
      if (calls === undefined) return finish(socket, BAD_REQUEST);
      for (const c of calls) {
        const why = badRoom(c);
        if (why !== undefined) return finish(socket, refusal(c.id, why));
      }
      if (calls.length > 0 && deps.onToolCall !== undefined) {
        try {
          await deps.onToolCall(login, bearer);
        } catch (error) {
          deps.log?.(`rooms member: could not mark the session: ${(error as Error).message}`);
          return finish(socket, refusal(calls[0]?.id, "the session could not be marked"));
        }
        if (socket.destroyed) return;
      }
    }

    const contact = deps.store.contact(login);
    if (closed || contact === undefined || contact.state !== "active")
      return finish(socket, OFFLINE);
    const link = await linkWithin(contact.mbox);
    if (socket.destroyed) return;
    if (link === undefined || deps.isOnline?.(link) === false) return finish(socket, OFFLINE);
    const rewritten = rewriteRequestHead(all.subarray(0, end).toString("latin1"));
    if (rewritten === undefined) return finish(socket, BAD_REQUEST);
    const info = { ...rewritten.info, wsOrigin: `ws://127.0.0.1:${port}` };
    try {
      const stream = tunnelFor(link).open();
      stream.write(
        Buffer.concat([Buffer.from(`${rewritten.head}\r\n\r\n`, "latin1"), all.subarray(end + 4)]),
      );
      pipeTcp(guarded(relabelled(stream, info, socket), socket), socket);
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
    dropBearer(bearer) {
      for (const [socket, b] of [...fixSockets]) {
        if (constantTimeEqual(b, bearer)) socket.destroy();
      }
    },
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
