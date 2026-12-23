import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import {
  describeRoom,
  formatCatchUp,
  formatClosed,
  formatPush,
  handleRequest,
  listTeamRooms,
  matchSocketPath,
  type Rooms,
  roomKey,
} from "partyline/src/core/app.ts";
import { type Message, RoomLog, type SqlValue } from "partyline/src/core/room-log.ts";
import { type WebSocket, WebSocketServer } from "ws";

// A thin embeddable host around partyline's core (MIT, Yehia Khalil; see LICENSE-partyline). Partyline
// has no library entry point, so this mirrors its src/node/server.ts without the process.exit, the
// environment reads, the all-interfaces bind and the web assets.

export type PartylineOptions = {
  dbPath: string;
  /** Always loopback: anything else is refused. */
  host: "127.0.0.1";
  /** 0 picks a free port. */
  port: number;
  /** Fixed origin for the watch URLs handed to agents; by default it is derived from the Host header. */
  origin?: string;
};

export type Partyline = {
  port: number;
  addTeam(team: string): void;
  /** Mints a 32-byte hex token for the member, replacing any earlier one, and returns it. With
   *  `token` (64 hex characters) it restores that one instead, so a host restart keeps tokens. */
  addMember(team: string, name: string, token?: string): string;
  removeMember(team: string, name: string): void;
  members(team: string): string[];
  /** A team's rooms, newest activity first (no tokens: read straight from the room log). */
  listRooms(
    team: string,
  ): Promise<
    { id: string; opened: string; closed: string | null; lastActivity: string; lastSeq: number }[]
  >;
  /** Optional so an older bundle still loads. Fires for every message pushed to a room (posts and
   *  task changes alike) with its seq only, never the text. Returns an unsubscribe function. */
  onPost?(listener: (team: string, roomId: string, seq: number) => void): () => void;
  /** Optional so an older bundle still loads. Closes a room: watch streams end, later posts are refused. */
  closeRoom?(team: string, roomId: string): Promise<{ alreadyClosed: boolean }>;
  /** Optional so an older bundle still loads. The room's tasks' structured waits (what each task
   *  waits for, confirmed ones included), straight from the board, never from task text. */
  taskWaits?(team: string, roomId: string): Promise<{ number: number; waitsFor: number[] }[]>;
  close(): Promise<void>;
};

const TEAM_NAME = /^[a-z0-9-]{1,32}$/;
const MEMBER_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const TOKEN = /^[0-9a-f]{64}$/;
const EXPIRY_DAYS = 30;
const SWEEP_MS = 60 * 60 * 1000;

type Teams = Record<string, { members: Record<string, string> }>;

function toWebRequest(request: IncomingMessage, origin: string): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) {
      headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";

  return new Request(new URL(request.url ?? "/", origin), {
    method: request.method,
    headers,
    body: hasBody ? (Readable.toWeb(request) as ReadableStream) : undefined,
    duplex: "half",
  } as RequestInit);
}

async function send(response: Response, out: ServerResponse): Promise<void> {
  out.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) {
    for await (const chunk of response.body) {
      out.write(chunk);
    }
  }
  out.end();
}

export async function createPartyline(opts: PartylineOptions): Promise<Partyline> {
  if (opts.host !== "127.0.0.1") {
    throw new Error("partyline-host binds 127.0.0.1 only");
  }
  const teams: Teams = {};
  let port = 0;
  mkdirSync(dirname(opts.dbPath), { recursive: true });
  const db = new DatabaseSync(opts.dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  const log = new RoomLog({
    all: <Row>(query: string, ...params: SqlValue[]) => db.prepare(query).all(...params) as Row[],
  });
  // The /app page is not served (answered 404 before handleRequest); the assets are never read.
  const assets = { html: "", css: "", script: "" };
  const listeners = new Map<string, Set<WebSocket>>();

  function endStreams(key: string, frame: string | null, reason: string): void {
    for (const socket of listeners.get(key) ?? []) {
      if (frame) {
        socket.send(frame);
      }
      socket.close(1000, reason);
    }
    listeners.delete(key);
  }

  const postListeners = new Set<(team: string, roomId: string, seq: number) => void>();

  function push(team: string, roomId: string, message: Message): void {
    for (const listener of postListeners) {
      try {
        listener(team, roomId, message.seq);
      } catch {
        // A throwing listener must never break the post.
      }
    }
    const pushed = formatPush(roomId, message);
    for (const socket of listeners.get(roomKey(team, roomId)) ?? []) {
      socket.send(pushed);
    }
  }

  function sweepRooms(): void {
    for (const key of log.expired(new Date(), EXPIRY_DAYS)) {
      endStreams(key, null, "room expired");
      log.delete(key);
    }
    for (const key of log.rooms()) {
      const [team, roomId] = key.split(":");
      for (const message of log.noticeOverdue(key)) {
        push(team as string, roomId as string, message);
      }
    }
  }

  const rooms: Rooms = {
    async open(team, roomId) {
      log.open(roomKey(team, roomId));
    },
    async post(team, roomId, sender, text) {
      const message = log.post(roomKey(team, roomId), sender, text);
      push(team, roomId, message);

      return message;
    },
    async read(team, roomId, since, limit) {
      return log.read(roomKey(team, roomId), since, limit);
    },
    async lastSeq(team, roomId) {
      return log.lastSeq(roomKey(team, roomId));
    },
    async close(team, roomId) {
      const key = roomKey(team, roomId);
      const { alreadyClosed } = log.close(key);
      endStreams(key, formatClosed(roomId), "room closed");

      return { expiresAt: log.expiresAt(key, EXPIRY_DAYS).toISOString(), alreadyClosed };
    },
    async isClosed(team, roomId) {
      return log.isClosed(roomKey(team, roomId));
    },
    async addTask(team, roomId, actor, task) {
      const added = log.addTask(roomKey(team, roomId), actor, task);
      push(team, roomId, added.message);

      return added.task;
    },
    async updateTask(team, roomId, actor, number, change) {
      const { task, messages } = log.updateTask(roomKey(team, roomId), actor, number, change);
      for (const message of messages) {
        push(team, roomId, message);
      }

      return task;
    },
    async listTasks(team, roomId, includeConfirmed) {
      return log.listTasks(roomKey(team, roomId), includeConfirmed);
    },
    async getTask(team, roomId, number) {
      return log.getTask(roomKey(team, roomId), number);
    },
    async listRooms(team) {
      return listTeamRooms(log, team, EXPIRY_DAYS);
    },
    async describeRoom(team, roomId) {
      const key = roomKey(team, roomId);

      return describeRoom(log, key, EXPIRY_DAYS, listeners.get(key)?.size ?? 0);
    },
  };

  const server = createServer(async (request, out) => {
    try {
      const origin = opts.origin ?? `http://${request.headers.host ?? `localhost:${port}`}`;
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      // The web page is not shipped, so /app is a plain 404 rather than an empty 200.
      if (path === "/app" || path.startsWith("/app/")) {
        await send(new Response("Not found", { status: 404 }), out);
        return;
      }
      const wantsTeams = path === "/mcp" || path === "/api" || path.startsWith("/api/");
      if (wantsTeams && !Object.values(teams).some((t) => Object.keys(t.members).length > 0)) {
        await send(new Response("Unauthorized", { status: 401 }), out);
        return;
      }
      const response = await handleRequest(
        toWebRequest(request, origin),
        rooms,
        // Re-parsed on every request, so a member added or removed takes effect at once.
        JSON.stringify(teams),
        origin,
        assets,
      );
      await send(response ?? new Response("Not found", { status: 404 }), out);
    } catch (error) {
      console.error(error);
      if (out.headersSent) {
        out.end();
      } else {
        out.writeHead(500).end("Internal error");
      }
    }
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    try {
      const match = matchSocketPath(new URL(request.url ?? "/", "http://localhost"));
      const key = match ? roomKey(match.team, match.roomId) : null;
      if (!match || !key || !log.exists(key)) {
        socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
        return;
      }
      if (log.isClosed(key)) {
        socket.end("HTTP/1.1 410 Gone\r\n\r\n");
        return;
      }
      sockets.handleUpgrade(request, socket, head, (ws) => {
        // An oversize or malformed frame makes ws emit an error; unhandled, it would crash the daemon.
        ws.on("error", () => ws.terminate());
        const set = listeners.get(key) ?? new Set<WebSocket>();
        set.add(ws);
        listeners.set(key, set);
        const catchUp = formatCatchUp(match.roomId, match.since, log.lastSeq(key));
        if (catchUp) {
          ws.send(catchUp);
        }
        ws.on("close", () => {
          set.delete(ws);
          if (set.size === 0) {
            listeners.delete(key);
          }
        });
      });
    } catch {
      socket.destroy();
    }
  });

  sweepRooms();
  const sweeper = setInterval(sweepRooms, SWEEP_MS);
  sweeper.unref();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    throw new Error("partyline-host: server is not bound to 127.0.0.1");
  }

  port = address.port;
  const teamOf = (team: string): { members: Record<string, string> } => {
    const found = teams[team];
    if (!found) {
      throw new Error(`partyline-host: unknown team "${team}"`);
    }

    return found;
  };

  return {
    port: address.port,
    addTeam(team) {
      if (!TEAM_NAME.test(team)) {
        throw new Error(
          `partyline-host: team "${team}" must be a-z, 0-9 or dash, up to 32 characters`,
        );
      }
      teams[team] ??= { members: {} };
    },
    addMember(team, name, restore) {
      if (!MEMBER_NAME.test(name)) {
        throw new Error(
          `partyline-host: member "${name}" must be a-z, 0-9, dot, dash or underscore, up to 40 characters`,
        );
      }
      if (restore !== undefined && !TOKEN.test(restore)) {
        throw new Error("partyline-host: a restored token must be 64 hex characters");
      }
      if (restore !== undefined) {
        for (const [t, { members }] of Object.entries(teams)) {
          for (const [n, existing] of Object.entries(members)) {
            if (existing === restore && !(t === team && n === name)) {
              throw new Error("partyline-host: that token already belongs to another member");
            }
          }
        }
      }
      const token = restore ?? randomBytes(32).toString("hex");
      teamOf(team).members[name] = token;

      return token;
    },
    removeMember(team, name) {
      delete teamOf(team).members[name];
    },
    members(team) {
      return Object.keys(teams[team]?.members ?? {});
    },
    async listRooms(team) {
      return (await rooms.listRooms(team)).map((r) => ({
        id: String(r.id),
        opened: String(r.opened),
        closed: r.closed === null ? null : String(r.closed),
        lastActivity: String(r.lastActivity),
        lastSeq: Number(r.lastSeq),
      }));
    },
    onPost(listener) {
      postListeners.add(listener);

      return () => {
        postListeners.delete(listener);
      };
    },
    async taskWaits(team, roomId) {
      const tasks = (await rooms.listTasks(team, roomId, true)) as unknown as {
        number: number;
        waitsFor?: number[];
      }[];
      return tasks.map((t) => ({
        number: Number(t.number),
        waitsFor: (t.waitsFor ?? []).map(Number),
      }));
    },
    async closeRoom(team, roomId) {
      const { alreadyClosed } = await rooms.close(team, roomId);

      return { alreadyClosed };
    },
    async close() {
      clearInterval(sweeper);
      postListeners.clear();
      const clients = [...sockets.clients];
      for (const client of clients) {
        client.close(1001);
      }
      // A stalled peer never finishes the close handshake, so cut it after a short grace period.
      const cut = setTimeout(() => {
        for (const client of clients) {
          client.terminate();
        }
      }, 200);
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      clearTimeout(cut);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}
