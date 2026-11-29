// Host end of the room tunnel: every non-stranger PeerLink gets a `pl:<our mbox>` channel (one
// label per direction, named after the serving side), and each stream the member opens is piped
// to our own partyline port on loopback and nowhere else (the open frame carries no address). The
// contact's role is re-checked on every open; the first request line of a stream is read to tag it
// with its team, so a revoke on one project resets only that project's streams. No Electron imports.
import { connect as netConnect, type Socket } from "node:net";
import { type CollabProject, decide, normalizeLogin, roleFor } from "@jarvis/core";
import type { CollabStore, PeerLink, TunnelEnd, TunnelStream } from "@jarvis/platform";
import { createTunnelEnd, pipeTcp } from "@jarvis/platform";
import type { RoomsHost } from "./rooms-host.js";

export type RoomsTunnelHostDeps = {
  store: Pick<CollabStore, "contacts" | "partylineTeams">;
  rooms: Pick<RoomsHost, "port" | "onRevoked" | "warm">;
  /** The same list `collab:projects` serves: a team's project must still be one of ours. */
  projects?(): Promise<CollabProject[]>;
  /** Test seam: defaults to node:net's connect. */
  connect?(options: { host: string; port: number; allowHalfOpen: boolean }): Socket;
  /** Open streams allowed per link (default 1024). */
  maxStreams?: number;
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

const MAX_HEAD = 8 * 1024;
const TEAM_PATH = /^\/t\/([^/?#]+)(?:[/?#]|$)/;

type Tracked = { stream: TunnelStream; team?: string };
type Entry = { tunnel: TunnelEnd; streams: Set<Tracked> };

export function createRoomsTunnelHost(deps: RoomsTunnelHostDeps): RoomsTunnelHost {
  const connect = deps.connect ?? ((o) => netConnect(o));
  const entries = new Map<PeerLink, Entry>();
  const attached = new WeakSet<PeerLink>();
  let closed = false;
  const log = (line: string): void => deps.log?.(line);

  /** Projects (by key) of teams on which this link's contact may join right now. */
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

  /** Right now: an active contact with role >= agent-chat on a project that has a team. */
  function allowed(link: PeerLink): boolean {
    return deps.rooms.port() !== undefined && allowedProjects(link).size > 0;
  }

  async function ourProjectKeys(): Promise<Set<string> | undefined> {
    if (deps.projects === undefined) return undefined;
    try {
      return new Set((await deps.projects()).flatMap((p) => (p.key === undefined ? [] : [p.key])));
    } catch {
      return new Set();
    }
  }

  function onOpen(link: PeerLink, entry: Entry, stream: TunnelStream): void {
    const tracked: Tracked = { stream };
    entry.streams.add(tracked);
    const chunks: Buffer[] = [];
    let len = 0;
    let ended = false;
    let dead = false;
    let decided = false;
    const done = (): void => {
      dead = true;
      entry.streams.delete(tracked);
    };
    stream.onReset(done);
    stream.onEnd(() => {
      ended = true;
    });
    const decide_ = async (head: string): Promise<void> => {
      const line = head.slice(0, head.indexOf("\r\n"));
      const target = line.split(" ")[1] ?? "";
      const team = TEAM_PATH.exec(target)?.[1];
      const allowedNow = allowedProjects(link);
      const port = deps.rooms.port();
      if (allowedNow.size === 0) return void stream.reset();
      if (port === undefined) {
        // The role is valid but partyline is not up (a restart): start it for the next try.
        deps.rooms.warm().catch(() => undefined);
        return void stream.reset();
      }
      if (team !== undefined) {
        const project = allowedNow.get(team);
        if (project === undefined) return void stream.reset();
        const ours = await ourProjectKeys();
        if (dead) return;
        if (ours !== undefined && !ours.has(project)) return void stream.reset();
        tracked.team = team;
      }
      if (closed || dead || !allowed(link)) return void stream.reset();
      const socket = connect({ host: "127.0.0.1", port, allowHalfOpen: true });
      socket.once("close", done);
      socket.write(Buffer.concat(chunks));
      chunks.length = 0;
      pipeTcp(stream, socket);
      if (ended) socket.end();
    };
    stream.onData((b) => {
      if (decided) {
        chunks.push(Buffer.from(b));
        return;
      }
      chunks.push(Buffer.from(b));
      len += b.length;
      const text = Buffer.concat(chunks).toString("latin1");
      if (text.includes("\r\n")) {
        decided = true;
        decide_(text).catch(() => stream.reset());
      } else if (len > MAX_HEAD) stream.reset();
    });
  }

  function makeEntry(link: PeerLink): Entry {
    const entry: Entry = {
      streams: new Set(),
      tunnel: undefined as unknown as TunnelEnd,
    };
    entry.tunnel = createTunnelEnd({
      channel: link.channel(tunnelLabel(link.localMbox)),
      role: "host",
      ...(deps.maxStreams === undefined ? {} : { maxStreams: deps.maxStreams }),
      allowOpen: () => {
        if (closed) return false;
        if (allowed(link)) return true;
        // The role is fine but partyline is down (a restart): bring it back for the next try.
        if (deps.rooms.port() === undefined && allowedProjects(link).size > 0) {
          deps.rooms.warm().catch(() => undefined);
        }
        return false;
      },
      onOpen: (stream) => onOpen(link, entry, stream),
    });
    return entry;
  }

  const offRevoked = deps.rooms.onRevoked((login, projectKey) => {
    const key = normalizeLogin(login);
    const team = deps.store.partylineTeams().find((t) => t.projectKey === projectKey)?.team;
    for (const [link, entry] of entries) {
      if (normalizeLogin(link.remote.login) !== key) continue;
      // Streams tagged with that project's team go; the rest stay unless nothing is allowed.
      for (const t of [...entry.streams])
        if (t.team !== undefined && t.team === team) t.stream.reset();
      if (allowed(link)) continue;
      // close() resets every stream. A fresh end replaces the channel handler and refuses (rst)
      // new opens until the role is back, so a member never hangs.
      entry.tunnel.close();
      const fresh = makeEntry(link);
      entries.set(link, fresh);
    }
  });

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
      for (const entry of entries.values()) entry.tunnel.close();
      entries.clear();
    },
  };
}
