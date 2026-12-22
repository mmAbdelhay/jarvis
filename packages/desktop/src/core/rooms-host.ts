// The rooms host: one embedded partyline server for all of this Jarvis's rooms, one partyline team
// per project key, and member tokens for our own agents and for contacts' agents (role agent-chat
// or higher). Tokens are secrets: stored so they survive a restart, never logged, never sent to the
// renderer or a phone. No Electron imports.
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { type CollabProject, type Contact, decide, normalizeLogin, roleFor } from "@jarvis/core";
import type { CollabStore, PartylineMemberRow } from "@jarvis/platform";
import { type ListedRoom, ROOM_TITLE_MAX, ROOMS_LISTED_MAX } from "./rooms-api.js";

/** The slice of @jarvis/partyline-host's Partyline this service uses. */
export type PartylineLike = {
  port: number;
  addTeam(team: string): void;
  addMember(team: string, name: string, token?: string): string;
  removeMember(team: string, name: string): void;
  members(team: string): string[];
  /** Optional so an older bundle still loads: then no rooms are listed. */
  listRooms?(team: string): Promise<HostedRoom[]>;
  /** Optional so an older bundle still loads: then no post events fire (a poll covers it). */
  onPost?(listener: (team: string, roomId: string, seq: number) => void): () => void;
  /** Optional so an older bundle still loads: then a room cannot be closed from here. */
  closeRoom?(team: string, roomId: string): Promise<{ alreadyClosed: boolean }>;
  close(): Promise<void>;
};

/** One room of a team hosted here, as partyline's room log summarizes it. */
export type HostedRoom = {
  id: string;
  opened: string;
  closed: string | null;
  lastActivity: string;
  lastSeq: number;
};

export type PartylineModule = {
  createPartyline(opts: {
    dbPath: string;
    host: "127.0.0.1";
    port: number;
  }): Promise<PartylineLike>;
};

/** Loads the esbuild bundle (partylineBundlePath) with plain Node's dynamic import. */
export async function loadPartylineBundle(path: string): Promise<PartylineModule> {
  return (await import(pathToFileURL(path).href)) as PartylineModule;
}

export type JoinResult =
  | { ok: true; team: string; members: { name: string; token: string }[] }
  | { ok: false; reason: "no-role" | "no-project" };

export type RoomsHostDeps = {
  store: Pick<
    CollabStore,
    | "contact"
    | "contacts"
    | "partylineTeam"
    | "partylineTeams"
    | "putPartylineTeam"
    | "partylineMembers"
    | "putPartylineMember"
    | "deletePartylineMember"
    | "roomBindings"
  >;
  /** `~/.config/jarvis/partyline/rooms.db`; its directory is created with mode 0700. */
  dbPath: string;
  load(): Promise<PartylineModule>;
  /** The same list `collab:projects` serves. */
  projects(): Promise<CollabProject[]>;
  now(): number;
  /** Set when collab.db failed to open: the rooms host is off too. */
  off?: string;
  log?(message: string): void;
};

export type RoomsHost = {
  /** The partyline team for a project, created on first use. Starts the server. */
  ensureTeam(projectKey: string): Promise<string>;
  /** Our own agent's member token on the project's team. Starts the server. */
  localMember(projectKey: string, agentId: string): Promise<string>;
  /** This Jarvis's own person on the project's team (member `host.user`, R-A2-1): what a
   *  "post as me" and rooms:create use. Starts the server. */
  localUser(projectKey: string): Promise<string>;
  /** Mints (or reuses) the contact's members: exactly `<login>-agent` (what its agents use), then
   *  its person `<login>-user` (R-A2-1). */
  handleJoin(contact: Contact, projectKey: string): Promise<JoinResult>;
  /** What this Jarvis hosts for a project: its team, the member names (never tokens) and the rooms.
   *  Undefined when the project has no team yet. Never starts the server. */
  hosted(
    projectKey: string,
  ): Promise<{ team: string; members: string[]; rooms: HostedRoom[] } | undefined>;
  /** The rooms a contact may see for a project (role and project re-checked now), for ctl room-list. */
  roomsFor(
    contact: Contact,
    projectKey: string,
  ): Promise<{ ok: true; rooms: ListedRoom[] } | { ok: false; reason: "no-role" | "no-project" }>;
  /** Removes every member of `login` (on one project, or all) and emits `revoked` for each. */
  revoke(login: string, projectKey?: string): Promise<void>;
  /** Drops every stored member whose contact is gone, blocked, or below agent-chat on its project. */
  reconcile(): Promise<void>;
  /** Fired after a contact's members on a project were removed. A throwing listener is logged and
   *  ignored. Note (C0b): a contact's key rotation does NOT revoke room membership; the tunnel
   *  streams end when the link closes, and the member token stays valid for the next link. */
  onRevoked(listener: (login: string, projectKey: string) => void): () => void;
  /** Fired after a contact joined a project's team or its members were removed, so the hosted
   *  room list (its member count) can be pushed again. A throwing listener is ignored. */
  onMembersChanged(listener: (projectKey: string) => void): () => void;
  /** Starts the server when any team is stored (so tokens and rooms survive a restart); no-op
   *  otherwise or when rooms are off. */
  warm(): Promise<void>;
  /** The partyline port once started (loopback only), else undefined. */
  port(): number | undefined;
  close(): Promise<void>;
};

/** Partyline team names are `j-` + 12 hex of sha256(projectKey): a-z0-9-, 14 characters. */
export function teamName(projectKey: string): string {
  return `j-${createHash("sha256").update(projectKey).digest("hex").slice(0, 12)}`;
}

/** `<login>-<agentId>`, lowercased, characters outside [a-z0-9._-] mapped to `-`, at most 40. When
 *  that changed the name or cut it, the tail is a 6-hex hash so different inputs stay different. */
export function memberName(login: string, agentId: string): string {
  return sanitize(`${login}-${agentId}`, agentId);
}

// Our own agents use a dot after "host", which a GitHub login can never contain, so no contact's
// member name can equal one of ours. `host.user` is the person (R-A2-1): an agent whose id would
// map onto it gets the hashed form instead.
export const HOST_USER = "host.user";
const USER_AGENT_ID = "jarvis:user";
const localName = (agentId: string): string => {
  const name = sanitize(`host.${agentId}`, agentId);
  if (name !== HOST_USER) return name;
  const hash = createHash("sha256").update(`agent\0${agentId}`).digest("hex").slice(0, 6);
  return `${name}-${hash}`;
};

function sanitize(raw: string, hashOf: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
  if (cleaned === raw && cleaned.length <= 40 && /^[a-z0-9]/.test(cleaned)) return cleaned;
  const hash = createHash("sha256")
    .update(raw)
    .update("\0")
    .update(hashOf)
    .digest("hex")
    .slice(0, 6);
  const head = /^[a-z0-9]/.test(cleaned) ? cleaned : `a${cleaned}`;
  return `${head.slice(0, 33)}-${hash}`;
}

const ROOMS_OFF = (why: string): Error => new Error(`Rooms are off: ${why}`);

/** For now every contact gets one agent; Task 5 extends this. */
const CONTACT_AGENT = "agent";
/** The contact's person member (`<login>-user`, R-A2-1). */
const CONTACT_USER = "user";

export function createRoomsHost(deps: RoomsHostDeps): RoomsHost {
  const listeners = new Set<(login: string, projectKey: string) => void>();
  const memberListeners = new Set<(projectKey: string) => void>();
  let starting: Promise<PartylineLike> | undefined;
  let running: PartylineLike | undefined;
  let closed = false;
  const log = (line: string): void => deps.log?.(line);

  /** Whether `login` may hold a member on `projectKey` right now. */
  function mayJoin(contact: Contact | undefined, projectKey: string): contact is Contact {
    return (
      contact !== undefined &&
      contact.state === "active" &&
      decide(roleFor(contact, projectKey), "join-room") === "allow"
    );
  }

  function emit(login: string, projectKey: string): void {
    for (const l of listeners) {
      try {
        l(login, projectKey);
      } catch (error) {
        log(
          `rooms: a revoked listener failed: ${error instanceof Error ? error.message : "error"}`,
        );
      }
    }
  }

  function membersChanged(projectKey: string): void {
    for (const l of memberListeners) {
      try {
        l(projectKey);
      } catch (error) {
        log(
          `rooms: a members listener failed: ${error instanceof Error ? error.message : "error"}`,
        );
      }
    }
  }

  /** Deletes the rows, takes the members off the server, fires `revoked` per (login, project). */
  async function drop(doomed: PartylineMemberRow[], also: [string, string][] = []): Promise<void> {
    if (doomed.length === 0 && also.length === 0) return;
    const teamKeys = new Map(deps.store.partylineTeams().map((t) => [t.team, t.projectKey]));
    for (const m of doomed) deps.store.deletePartylineMember(m.team, m.name);
    // A start in flight may already have read these rows.
    const pl = await (starting ?? Promise.resolve(running)).catch(() => undefined);
    const revoked = new Map<string, [string, string]>();
    // A contact with no member rows may still hold open tunnel streams.
    const covered = new Set(doomed.map((m) => `${m.login}\0${teamKeys.get(m.team)}`));
    for (const [login, project] of also) {
      if (!covered.has(`${login}\0${project}`))
        revoked.set(`${login}\0${project}`, [login, project]);
    }
    for (const m of doomed) {
      // The row was re-stored (a new join) while we awaited: that member is new, leave it be.
      const again = deps.store
        .partylineMembers()
        .find((r) => r.team === m.team && r.name === m.name);
      if (again !== undefined && again.token !== m.token) continue;
      try {
        pl?.removeMember(m.team, m.name);
      } catch {
        // The team is not on the server: nothing to remove.
      }
      const project = teamKeys.get(m.team);
      if (project !== undefined && m.login !== null) {
        revoked.set(`${m.login}\0${project}`, [m.login, project]);
      }
    }
    for (const [login, project] of revoked.values()) emit(login, project);
    const touched = new Set<string>();
    for (const m of doomed) {
      const project = teamKeys.get(m.team);
      if (project !== undefined) touched.add(project);
    }
    for (const project of touched) membersChanged(project);
  }

  /** Stored contact members that no longer have the right to be there. */
  function stale(): PartylineMemberRow[] {
    const teamKeys = new Map(deps.store.partylineTeams().map((t) => [t.team, t.projectKey]));
    const contacts = new Map(deps.store.contacts().map((c) => [c.login, c]));
    return deps.store.partylineMembers().filter((m) => {
      if (m.login === null) return false;
      const key = teamKeys.get(m.team);
      return key === undefined || !mayJoin(contacts.get(m.login), key);
    });
  }

  function start(): Promise<PartylineLike> {
    if (closed) return Promise.reject(new Error("rooms-closed"));
    if (deps.off !== undefined) return Promise.reject(ROOMS_OFF(deps.off));
    starting ??= (async () => {
      const dir = dirname(deps.dbPath);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      const module = await deps.load();
      const pl = await module.createPartyline({ dbPath: deps.dbPath, host: "127.0.0.1", port: 0 });
      // Access withdrawn while we were down (a role edit, a removal) must not come back.
      for (const m of stale()) deps.store.deletePartylineMember(m.team, m.name);
      // Re-add what was stored, with the stored tokens, so a restart keeps them valid. A row
      // partyline refuses is dropped (the log names the team and member, never the token).
      for (const { team } of deps.store.partylineTeams()) {
        try {
          pl.addTeam(team);
        } catch {
          log(`rooms: skipped invalid team ${team}`);
        }
      }
      for (const m of deps.store.partylineMembers()) {
        try {
          pl.addTeam(m.team);
          pl.addMember(m.team, m.name, m.token);
        } catch {
          deps.store.deletePartylineMember(m.team, m.name);
          log(`rooms: dropped invalid member ${m.team}/${m.name}`);
        }
      }
      running = pl;
      return pl;
    })();
    // A failed start is not remembered: the next call tries again.
    starting.catch(() => {
      starting = undefined;
    });
    return starting;
  }

  async function ensure(projectKey: string): Promise<{ pl: PartylineLike; team: string }> {
    const pl = await start();
    if (closed) throw new Error("rooms-closed");
    let team = deps.store.partylineTeam(projectKey);
    if (team === undefined) {
      team = teamName(projectKey);
      deps.store.putPartylineTeam(projectKey, team, deps.now());
    }
    pl.addTeam(team);
    return { pl, team };
  }

  /** The member of (team, login, agentId): the stored one, else a fresh one that is stored. */
  function member(
    pl: PartylineLike,
    team: string,
    name: string,
    login: string | null,
    agentId: string,
  ): { name: string; token: string } {
    const stored = deps.store
      .partylineMembers()
      .find((m) => m.team === team && m.login === login && m.agentId === agentId);
    if (stored && pl.members(team).includes(stored.name)) {
      return { name: stored.name, token: stored.token };
    }
    const useName = stored?.name ?? name;
    const token = pl.addMember(team, useName, stored?.token);
    deps.store.putPartylineMember({
      team,
      name: useName,
      token,
      login,
      agentId,
      createdAt: deps.now(),
    });
    return { name: useName, token };
  }

  /** The agent id of our own read-only member (rooms:messages for this Jarvis's rooms). */
  const VIEW_AGENT = "jarvis-rooms-view";

  async function hosted(
    projectKey: string,
  ): Promise<{ team: string; members: string[]; rooms: HostedRoom[] } | undefined> {
    const team = deps.store.partylineTeam(projectKey);
    if (team === undefined) return undefined;
    const members = deps.store
      .partylineMembers()
      // Our own reader of these rooms is plumbing, not a participant.
      .filter((m) => m.team === team && !(m.login === null && m.agentId === VIEW_AGENT))
      .map((m) => m.name);
    const pl = running ?? (await starting?.catch(() => undefined));
    let rooms: HostedRoom[] = [];
    try {
      rooms = (await pl?.listRooms?.(team)) ?? [];
    } catch {
      // the server is closing: no rooms to show
    }
    return { team, members, rooms };
  }

  return {
    async ensureTeam(projectKey) {
      return (await ensure(projectKey)).team;
    },

    async localMember(projectKey, agentId) {
      const { pl, team } = await ensure(projectKey);
      return member(pl, team, localName(agentId), null, agentId).token;
    },

    async localUser(projectKey) {
      const { pl, team } = await ensure(projectKey);
      return member(pl, team, HOST_USER, null, USER_AGENT_ID).token;
    },

    async handleJoin(contact, projectKey) {
      if (closed) throw new Error("rooms-closed");
      if (deps.off !== undefined) return { ok: false, reason: "no-project" };
      // The stored contact is the truth: a stale object must not outlive a block or a downgrade.
      if (!mayJoin(deps.store.contact(contact.login), projectKey)) {
        return { ok: false, reason: "no-role" };
      }
      const projects = await deps.projects();
      if (!projects.some((p) => p.key === projectKey)) return { ok: false, reason: "no-project" };
      const { pl, team } = await ensure(projectKey);
      // Everything above awaited: a downgrade or block may have landed. Re-decide, synchronously,
      // right before a token is minted and stored.
      const current = deps.store.contact(contact.login);
      if (!mayJoin(current, projectKey)) return { ok: false, reason: "no-role" };
      const login = normalizeLogin(current.login);
      const agent = member(
        pl,
        team,
        memberName(current.login, CONTACT_AGENT),
        login,
        CONTACT_AGENT,
      );
      const user = member(pl, team, memberName(current.login, CONTACT_USER), login, CONTACT_USER);
      membersChanged(projectKey);
      return { ok: true, team, members: [agent, user] };
    },

    hosted,

    async roomsFor(contact, projectKey) {
      if (closed) throw new Error("rooms-closed");
      if (deps.off !== undefined) return { ok: false, reason: "no-project" };
      if (!mayJoin(deps.store.contact(contact.login), projectKey)) {
        return { ok: false, reason: "no-role" };
      }
      if (!(await deps.projects()).some((p) => p.key === projectKey)) {
        return { ok: false, reason: "no-project" };
      }
      // A downgrade may have landed while the project list was read.
      if (!mayJoin(deps.store.contact(contact.login), projectKey)) {
        return { ok: false, reason: "no-role" };
      }
      const h = await hosted(projectKey);
      const titles = new Map(deps.store.roomBindings(projectKey).map((b) => [b.roomId, b.title]));
      return {
        ok: true,
        rooms: (h?.rooms ?? []).slice(0, ROOMS_LISTED_MAX).map((r) => {
          const title = (titles.get(r.id) ?? "").slice(0, ROOM_TITLE_MAX);
          return {
            id: r.id,
            lastSeq: r.lastSeq,
            closed: r.closed !== null,
            lastActivity: r.lastActivity,
            ...(title !== "" ? { title } : {}),
          };
        }),
      };
    },

    async revoke(login, projectKey) {
      const key = normalizeLogin(login);
      const teamKeys = new Map(deps.store.partylineTeams().map((t) => [t.team, t.projectKey]));
      const projectKeys = projectKey === undefined ? [...teamKeys.values()] : [projectKey];
      await drop(
        deps.store
          .partylineMembers()
          .filter(
            (m) =>
              m.login === key && (projectKey === undefined || teamKeys.get(m.team) === projectKey),
          ),
        projectKeys.map((k): [string, string] => [key, k]),
      );
    },

    async reconcile() {
      await drop(stale());
    },

    onRevoked(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    onMembersChanged(listener) {
      memberListeners.add(listener);
      return () => memberListeners.delete(listener);
    },

    async warm() {
      if (closed || deps.off !== undefined) return;
      if (deps.store.partylineTeams().length === 0) return;
      await start();
    },

    port: () => running?.port,

    async close() {
      closed = true;
      const pending = starting;
      starting = undefined;
      const pl = await (pending ?? Promise.resolve(running)).catch(() => undefined);
      running = undefined;
      await pl?.close();
    },
  };
}
