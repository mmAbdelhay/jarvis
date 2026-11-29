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
  /** Mints a 32-byte hex token for the member, replacing any earlier one, and returns it. */
  addMember(team: string, name: string): string;
  removeMember(team: string, name: string): void;
  members(team: string): string[];
  close(): Promise<void>;
};

const TEAM_NAME = /^[a-z0-9-]{1,32}$/;
const MEMBER_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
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
  mkdirSync(dirname(opts.dbPath), { recursive: true });
  const db = new DatabaseSync(opts.dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  const log = new RoomLog({
    all: <Row>(query: string, ...params: SqlValue[]) => db.prepare(query).all(...params) as Row[],
  });
  // The /app page is not served: empty assets make a 404 of it for every path under /app.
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

  function push(team: string, roomId: string, message: Message): void {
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
      const origin = opts.origin ?? `http://${request.headers.host}`;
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
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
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
  });

  sweepRooms();
  const sweeper = setInterval(sweepRooms, SWEEP_MS);
  sweeper.unref();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("partyline-host: no listening address");
  }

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
    addMember(team, name) {
      if (!MEMBER_NAME.test(name)) {
        throw new Error(
          `partyline-host: member "${name}" must be a-z, 0-9, dot, dash or underscore, up to 40 characters`,
        );
      }
      const token = randomBytes(32).toString("hex");
      teamOf(team).members[name] = token;

      return token;
    },
    removeMember(team, name) {
      delete teamOf(team).members[name];
    },
    members(team) {
      return Object.keys(teams[team]?.members ?? {});
    },
    async close() {
      clearInterval(sweeper);
      for (const client of sockets.clients) {
        client.close(1001);
      }
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}
