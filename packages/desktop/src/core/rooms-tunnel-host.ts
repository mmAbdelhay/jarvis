// Host end of the room tunnel: every non-stranger PeerLink gets a `pl:<our mbox>` channel (one
// label per direction, named after the serving side). Each stream the member opens is parsed by
// Node's own HTTP parser, and EVERY request and upgrade on it is checked before it is forwarded
// to our own partyline port on loopback (the only port ever dialled; the open frame carries no
// address). `/t/<team>/...` must be a websocket upgrade for a team the contact may join, and tags
// the stream so a revoke on that project resets it; untagged paths (/mcp, /api) are plain
// requests and may never upgrade. No Electron imports.
import {
  Agent,
  createServer as createHttpServer,
  type IncomingMessage,
  request as httpRequest,
  type ServerResponse,
} from "node:http";
import { connect as netConnect, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { type CollabProject, decide, normalizeLogin, roleFor } from "@jarvis/core";
import type { CollabStore, PeerLink, TunnelEnd, TunnelStream } from "@jarvis/platform";
import { createTunnelEnd } from "@jarvis/platform";
import type { RoomsHost } from "./rooms-host.js";

export type RoomsTunnelHostDeps = {
  store: Pick<CollabStore, "contacts" | "partylineTeams" | "fixRooms">;
  rooms: Pick<RoomsHost, "port" | "onRevoked" | "onFixRevoked" | "warm">;
  /** Fix teams this login may reach right now (rooms-host fixTeamsFor): chosen, role, room open.
   *  Asked afresh for every stream and upgrade, never cached. */
  fixTeams(login: string): ReadonlySet<string>;
  /** The same list `collab:projects` serves: a team's project must still be one of ours. */
  projects?(): Promise<CollabProject[]>;
  /** Test seam: defaults to node:net's connect. */
  connect?(options: { host: string; port: number; allowHalfOpen: boolean }): Socket;
  /** Open streams allowed per link (default 1024). */
  maxStreams?: number;
  /** How long a stream may take to deliver a request's headers (default 10 s); the stream is
   *  destroyed after that. The gating server never listens, so Node's own header timeout does not
   *  apply to it. */
  headerTimeoutMs?: number;
  log?(line: string): void;
};

export type RoomsTunnelHost = {
  /** Registers the host channel on a link. Idempotent; strangers are ignored (and logged). */
  attach(link: PeerLink): void;
  close(): void;
};

/** The label this side serves rooms on: named after the serving side, so two contacts hosting
 *  for each other never share a channel (each channel has exactly one host end). */
export const tunnelLabel = (servingMbox: string): string => `pl:${servingMbox}`;

const TEAM_PATH = /^\/t\/([^/?#]+)\/./;
/** Bytes one stream may leave unread before it is reset (also bounds what piles up while the
 *  project list is awaited). */
const MAX_PENDING = 1024 * 1024;

type Tracked = { stream: TunnelStream; team?: string };
type Entry = { tunnel: TunnelEnd; streams: Set<Tracked> };

/** A tunnel stream as a socket-like Duplex, so Node's HTTP parser can read it. */
function asSocket(stream: TunnelStream): Duplex {
  const d = new Duplex({
    allowHalfOpen: true,
    read() {},
    write(chunk, _enc, cb) {
      stream.write(chunk as Buffer);
      cb();
    },
    final(cb) {
      stream.end();
      cb();
    },
    destroy(err, cb) {
      stream.reset();
      cb(err);
    },
  });
  const sock = d as Duplex & Record<string, unknown>;
  for (const m of ["setTimeout", "setNoDelay", "setKeepAlive", "ref", "unref"]) sock[m] = () => d;
  stream.onData((b) => {
    d.push(Buffer.from(b));
    if (d.readableLength > MAX_PENDING) d.destroy();
  });
  stream.onEnd(() => d.push(null));
  stream.onReset(() => d.destroy());
  return d;
}

const HEADER_TIMEOUT_MS = 10_000;

export function createRoomsTunnelHost(deps: RoomsTunnelHostDeps): RoomsTunnelHost {
  const connect = deps.connect ?? ((o) => netConnect(o));
  const entries = new Map<PeerLink, Entry>();
  const attached = new WeakSet<PeerLink>();
  let closed = false;
  const log = (line: string): void => deps.log?.(line);

  /** Teams (name -> project key) on which this link's contact may join right now. */
  function allowedProjects(link: PeerLink): Map<string, string> {
    const out = new Map<string, string>();
    const contact = deps.store.contacts().find((c) => c.mbox === link.remote.mbox);
    if (contact === undefined || contact.state !== "active") return out;
    for (const t of deps.store.partylineTeams()) {
      if (decide(roleFor(contact, t.projectKey), "join-room") === "allow") {
        out.set(t.team, t.projectKey);
      }
    }
    return out;
  }

  /** Fix teams this link's (active) contact may reach right now. */
  function allowedFixTeams(link: PeerLink): ReadonlySet<string> {
    const contact = deps.store.contacts().find((c) => c.mbox === link.remote.mbox);
    if (contact === undefined || contact.state !== "active") return new Set();
    return deps.fixTeams(contact.login);
  }

  /** Project key of each fix team this link's contact may reach right now. */
  function allowedFixProjects(link: PeerLink): Map<string, string> {
    const out = new Map<string, string>();
    const teams = allowedFixTeams(link);
    if (teams.size === 0) return out;
    for (const r of deps.store.fixRooms()) {
      if (r.hosted && teams.has(r.team)) out.set(r.team, r.projectKey);
    }
    return out;
  }

  /** Something this contact may reach: a project team (role >= agent-chat) or a fix team they
   *  are chosen for. */
  function hasAccess(link: PeerLink): boolean {
    return allowedProjects(link).size > 0 || allowedFixTeams(link).size > 0;
  }

  /** Right now: an active contact with access, and partyline up. */
  function allowed(link: PeerLink): boolean {
    return deps.rooms.port() !== undefined && hasAccess(link);
  }

  async function ourProjectKeys(): Promise<Set<string> | undefined> {
    if (deps.projects === undefined) return undefined;
    try {
      return new Set((await deps.projects()).flatMap((p) => (p.key === undefined ? [] : [p.key])));
    } catch {
      return new Set();
    }
  }

  /** The request target as partyline will see it: origin-form only, dot segments resolved, so
   *  what is checked is exactly what is forwarded. */
  function normalize(url: string | undefined): { path: string; team?: string } | undefined {
    if (url === undefined || !url.startsWith("/") || /^\/[/\\]/.test(url)) return undefined;
    let u: URL;
    try {
      u = new URL(url, "http://127.0.0.1");
    } catch {
      return undefined;
    }
    if (u.host !== "127.0.0.1") return undefined;
    const path = u.pathname + u.search;
    if (u.pathname === "/t" || u.pathname.startsWith("/t/")) {
      const team = TEAM_PATH.exec(u.pathname)?.[1];
      return team === undefined ? undefined : { path, team };
    }
    return { path };
  }

  function onOpen(link: PeerLink, entry: Entry, stream: TunnelStream): void {
    const tracked: Tracked = { stream };
    entry.streams.add(tracked);
    const sock = asSocket(stream);
    sock.once("close", () => entry.streams.delete(tracked));
    const refuse = (): void => void sock.destroy();

    // A stream that never finishes a request head (before the first request, or between keep-alive
    // requests) is destroyed: no stream may sit open sending a byte a minute.
    let headerTimer: ReturnType<typeof setTimeout> | undefined;
    const armHeaderTimer = (): void => {
      clearTimeout(headerTimer);
      headerTimer = setTimeout(refuse, deps.headerTimeoutMs ?? HEADER_TIMEOUT_MS);
      headerTimer.unref();
    };
    sock.once("close", () => clearTimeout(headerTimer));
    armHeaderTimer();

    /** The port to forward to, or undefined after refusing the stream. */
    const gateOpen = (): number | undefined => {
      const port = deps.rooms.port();
      if (closed || !allowed(link)) {
        if (!closed && port === undefined && hasAccess(link)) {
          deps.rooms.warm().catch(() => undefined);
        }
        refuse();
        return undefined;
      }
      return port;
    };

    const server = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
      clearTimeout(headerTimer);
      // The next request on this stream gets the same allowance once this one is answered.
      res.once("close", () => {
        if (!sock.destroyed) armHeaderTimer();
      });
      const target = normalize(req.url);
      const port = gateOpen();
      // Team paths exist only as websocket upgrades.
      if (port === undefined || target === undefined || target.team !== undefined) {
        return refuse();
      }
      req.on("error", refuse);
      void forwardPlain(req, res, port, target.path).catch(refuse);
    });

    /**
     * M3: a plain request needs what an upgrade needs, a shared project this side still has
     * (re-checked after the await, the role may have gone meanwhile).
     */
    async function forwardPlain(
      req: IncomingMessage,
      res: ServerResponse,
      port: number,
      path: string,
    ): Promise<void> {
      const ours = await ourProjectKeys();
      if (sock.destroyed) return;
      if (closed || !allowed(link) || deps.rooms.port() !== port) return refuse();
      // A plain request needs a project of ours behind it: a project team's, or a fix team's the
      // contact is chosen for. Partyline's token scopes the request to its own team.
      if (
        ours !== undefined &&
        ![...allowedProjects(link).values(), ...allowedFixProjects(link).values()].some((p) =>
          ours.has(p),
        )
      ) {
        return refuse();
      }
      // Even plain requests dial through the one connect seam: loopback, partyline's port only.
      const agent = new Agent();
      agent.createConnection = () => connect({ host: "127.0.0.1", port, allowHalfOpen: false });
      const up = httpRequest(
        {
          host: "127.0.0.1",
          port,
          method: req.method,
          path,
          headers: req.headers,
          agent,
          setHost: false,
        },
        (r) => {
          res.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(res);
          r.on("error", refuse);
        },
      );
      up.on("error", refuse);
      res.on("close", () => up.destroy());
      req.pipe(up);
    }

    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      clearTimeout(headerTimer);
      void (async () => {
        const target = normalize(req.url);
        const port = gateOpen();
        if (port === undefined || target === undefined || target.team === undefined) {
          return refuse();
        }
        const project = allowedProjects(link).get(target.team);
        const fix = project === undefined && allowedFixTeams(link).has(target.team);
        if (project === undefined && !fix) return refuse();
        const ours = await ourProjectKeys();
        if (socket.destroyed) return;
        const fixProject = fix ? allowedFixProjects(link).get(target.team) : undefined;
        if (fix && fixProject === undefined) return refuse();
        const gating = project ?? fixProject;
        if (gating !== undefined && ours !== undefined && !ours.has(gating)) return refuse();
        // Re-check after the await: the role may have gone while the project list was read.
        if (closed || !allowed(link)) return refuse();
        if (
          fix
            ? !allowedFixTeams(link).has(target.team)
            : allowedProjects(link).get(target.team) !== project
        ) {
          return refuse();
        }
        tracked.team = target.team;
        const up = connect({ host: "127.0.0.1", port, allowHalfOpen: true });
        let text = `${req.method} ${target.path} HTTP/1.1\r\n`;
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          text += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
        }
        up.write(`${text}\r\n`);
        if (head.length > 0) up.write(head);
        socket.pipe(up);
        up.pipe(socket);
        up.on("error", refuse);
        up.on("close", refuse);
        socket.on("close", () => up.destroy());
      })().catch(refuse);
    });
    server.on("clientError", refuse);
    server.emit("connection", sock);
  }

  function makeEntry(link: PeerLink): Entry {
    const entry: Entry = { streams: new Set(), tunnel: undefined as unknown as TunnelEnd };
    entry.tunnel = createTunnelEnd({
      channel: link.channel(tunnelLabel(link.localMbox)),
      role: "host",
      ...(deps.maxStreams === undefined ? {} : { maxStreams: deps.maxStreams }),
      allowOpen: () => {
        if (closed) return false;
        if (allowed(link)) return true;
        // The role is fine but partyline is down (a restart): bring it back for the next try.
        if (deps.rooms.port() === undefined && hasAccess(link)) {
          deps.rooms.warm().catch(() => undefined);
        }
        return false;
      },
      onOpen: (stream) => onOpen(link, entry, stream),
    });
    return entry;
  }

  /** Resets the login's streams tagged with `team`; the rest stay unless nothing is allowed. */
  function revoke(login: string, team: string | undefined): void {
    const key = normalizeLogin(login);
    for (const [link, entry] of entries) {
      if (normalizeLogin(link.remote.login) !== key) continue;
      for (const t of [...entry.streams]) {
        if (t.team !== undefined && t.team === team) t.stream.reset();
      }
      if (allowed(link)) continue;
      // close() resets every stream. A fresh end replaces the channel handler and refuses (rst)
      // new opens until the role is back, so a member never hangs.
      entry.tunnel.close();
      entries.set(link, makeEntry(link));
    }
  }

  const offRevoked = deps.rooms.onRevoked((login, projectKey) =>
    revoke(login, deps.store.partylineTeams().find((t) => t.projectKey === projectKey)?.team),
  );
  const offFixRevoked = deps.rooms.onFixRevoked((login, team) => revoke(login, team));

  return {
    attach(link) {
      if (closed || attached.has(link)) return;
      if (link.remote.stranger) {
        log("rooms tunnel: skipped a stranger link");
        return;
      }
      try {
        const entry = makeEntry(link);
        attached.add(link);
        entries.set(link, entry);
        link.onClose(() => {
          entries.get(link)?.tunnel.close();
          entries.delete(link);
        });
      } catch (e) {
        log(`rooms tunnel: no channel: ${e instanceof Error ? e.message : "error"}`);
      }
    },
    close() {
      closed = true;
      offRevoked();
      offFixRevoked();
      for (const entry of entries.values()) entry.tunnel.close();
      entries.clear();
    },
  };
}
