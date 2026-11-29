// Host end of the room tunnel: every non-stranger PeerLink gets a "partyline" channel, and each
// stream the member opens is piped to our own partyline port on loopback and nowhere else (the
// open frame carries no address). The contact's role is re-checked on every open, and a revoke
// resets every stream the contact has. No Electron imports.
import { connect as netConnect, type Socket } from "node:net";
import { decide, normalizeLogin, roleFor } from "@jarvis/core";
import type { CollabStore, PeerLink, TunnelEnd } from "@jarvis/platform";
import { createTunnelEnd, pipeTcp } from "@jarvis/platform";
import type { RoomsHost } from "./rooms-host.js";

export type RoomsTunnelHostDeps = {
  store: Pick<CollabStore, "contacts" | "partylineTeams">;
  rooms: Pick<RoomsHost, "port" | "onRevoked">;
  /** Test seam: defaults to node:net's connect. */
  connect?(options: { host: string; port: number; allowHalfOpen: boolean }): Socket;
  /** Open streams allowed per link (default 1024). */
  maxStreams?: number;
  log?(line: string): void;
};

export type RoomsTunnelHost = {
  /** Registers the "partyline" label on a link. Idempotent; strangers are ignored. */
  attach(link: PeerLink): void;
  close(): void;
};

export function createRoomsTunnelHost(deps: RoomsTunnelHostDeps): RoomsTunnelHost {
  const connect = deps.connect ?? ((o) => netConnect(o));
  const entries = new Map<PeerLink, { tunnel: TunnelEnd }>();
  const attached = new WeakSet<PeerLink>();
  let closed = false;

  /** Right now: an active contact with role >= agent-chat on a project that has a team. */
  function allowed(link: PeerLink): boolean {
    if (deps.rooms.port() === undefined) return false;
    const contact = deps.store.contacts().find((c) => c.mbox === link.remote.mbox);
    if (contact === undefined || contact.state !== "active") return false;
    return deps.store
      .partylineTeams()
      .some((t) => decide(roleFor(contact, t.projectKey), "join-room") === "allow");
  }

  function makeTunnel(link: PeerLink, channel: ReturnType<PeerLink["channel"]>): TunnelEnd {
    return createTunnelEnd({
      channel,
      role: "host",
      ...(deps.maxStreams === undefined ? {} : { maxStreams: deps.maxStreams }),
      allowOpen: () => !closed && allowed(link),
      onOpen(stream) {
        const port = deps.rooms.port();
        if (port === undefined) {
          stream.reset();
          return;
        }
        const socket = connect({ host: "127.0.0.1", port, allowHalfOpen: true });
        pipeTcp(stream, socket);
      },
    });
  }

  const offRevoked = deps.rooms.onRevoked((login) => {
    const key = normalizeLogin(login);
    for (const [link, entry] of entries) {
      if (normalizeLogin(link.remote.login) !== key || allowed(link)) continue;
      // close() resets every open stream. The channel handler is then replaced by a fresh end
      // that refuses (rst) new opens until the role is back, so a member never hangs.
      entry.tunnel.close();
      const channel = link.channel("partyline");
      entry.tunnel = makeTunnel(link, channel);
    }
  });

  return {
    attach(link) {
      if (closed || link.remote.stranger || attached.has(link)) return;
      let channel: ReturnType<PeerLink["channel"]>;
      try {
        channel = link.channel("partyline");
      } catch (e) {
        deps.log?.(
          `rooms tunnel: no partyline channel: ${e instanceof Error ? e.message : "error"}`,
        );
        return;
      }
      attached.add(link);
      const entry = { tunnel: makeTunnel(link, channel) };
      entries.set(link, entry);
      link.onClose(() => {
        entries.delete(link);
        entry.tunnel.close();
      });
    },
    close() {
      closed = true;
      offRevoked();
      for (const entry of entries.values()) entry.tunnel.close();
      entries.clear();
    },
  };
}
