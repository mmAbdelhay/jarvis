// The rooms host: one embedded partyline server for all of this Jarvis's rooms, one partyline team
// per project key, and member tokens for our own agents and for contacts' agents (role agent-chat
// or higher). Tokens are secrets: stored so they survive a restart, never logged, never sent to the
// renderer or a phone. No Electron imports.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type CollabProject,
  type Contact,
  decide,
  FIX_ROOM_ID_RE,
  FIX_TEAM_RE,
  normalizeLogin,
  type PrRef,
  roleFor,
} from "@jarvis/core";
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
  /** Optional so an older bundle still loads: then the waits cannot be read. */
  taskWaits?(team: string, roomId: string): Promise<{ number: number; waitsFor: number[] }[]>;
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

/** A fix join never says `no-project`: rooms being off (or the project gone) is `closed`. */
export type FixJoinResult =
  | { ok: true; team: string; members: { name: string; token: string }[] }
  | { ok: false; reason: "not-member" | "no-role" | "closed" };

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
    | "fixRooms"
    | "deleteFixRoom"
    | "fixRoomMembers"
    | "setFixRoomMembers"
    | "fixSessions"
    | "deleteFixSession"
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
  /** Drops every stored member whose contact is gone, blocked, below agent-chat on its project, or
   *  whose project (or fix room's project) is no longer in our project list. Call it when the
   *  project list changes. */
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
  /** The deterministic fix-room team name for a PR of a project (`j-` + 12 hex). */
  fixTeamName(projectKey: string, ref: PrRef): string;
  /** Starts the server and adds the PR's fix team. Never stores a member. */
  ensureFixTeam(input: { projectKey: string; ref: PrRef }): Promise<string>;
  /** Mints (or reuses) the chosen contact's `<login>-agent` then `<login>-user` on a fix team.
   *  Refuses, deciding again right before minting, unless the contact is chosen for that room, may
   *  join the project, and the room is open. Never creates a team. */
  fixJoin(contact: Contact, team: string): Promise<FixJoinResult>;
  /** The only writer of the chosen list: stores it and removes the dropped logins' members, firing
   *  onFixRevoked (never onRevoked) for each. */
  setFixMembers(team: string, logins: string[]): Promise<void>;
  /** Mints a per-session member on a fix team: stored, NOT added to partyline until activated. */
  fixSessionMember(team: string, sessionId: string): Promise<{ name: string; token: string }>;
  /** Adds the session's stored member to partyline (needs a pending-guard or active session row). */
  activateFixSession(team: string, sessionId: string): Promise<void>;
  /** Removes the session's member from partyline and deletes its member and session rows. */
  dropFixSession(team: string, sessionId: string): Promise<void>;
  /** Our own person (`host.user`) on a fix team. */
  fixUser(team: string): Promise<string>;
  /** Our own read-only reader on a fix team. */
  fixViewer(team: string): Promise<string>;
  /** The fix teams where `login` is chosen, may join the project now, and the room is open. */
  fixTeamsFor(login: string): ReadonlySet<string>;
  /** Fired after a login's members on a fix team were removed (or it was un-chosen). */
  onFixRevoked(listener: (login: string, team: string) => void): () => void;
  /** Fired for each post on a hosted fix team (from partyline's onPost). */
  onFixPost(listener: (team: string, roomId: string) => void): () => void;
  /** True once the running partyline bundle reports posts (it has `onPost`). False before it
   *  starts and for an older bundle: then a poll is the only way to see a change. */
  hasPostEvents(): boolean;
  /** Closes a room of a fix team on the server. */
  closeFixRoom(team: string, roomId: string): Promise<void>;
  /** The task numbers some other task of the room waits for, from the board's structured waits
   *  (never from task text), confirmed tasks' waits included. Host only. */
  fixTaskWaits(team: string, roomId: string): Promise<number[]>;
  /** Takes a fix team back entirely (a failed open): closes `roomId` (or the stored row's) on the
   *  server, removes every member of the team there and in the store, deletes the fix room's
   *  rows. Fires no event. */
  dropFixTeam(team: string, roomId?: string): Promise<void>;
  /** The partyline port once started (loopback only), else undefined. */
  port(): number | undefined;
  close(): Promise<void>;
};

/** Partyline team names are `j-` + 12 hex of sha256(projectKey): a-z0-9-, 14 characters. */
export function teamName(projectKey: string): string {
  return `j-${createHash("sha256").update(projectKey).digest("hex").slice(0, 12)}`;
}

/** One team per PR of a project: the project-team hash of `<projectKey>#<repo>#<number>`. */
export function fixTeamName(projectKey: string, ref: PrRef): string {
  return teamName(`${projectKey}#${ref.repo.toLowerCase()}#${ref.number}`);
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
/** A per-session member's agent id is `fx:<sessionId>`. */
const FIX_SESSION_PREFIX = "fx:";

export function createRoomsHost(deps: RoomsHostDeps): RoomsHost {
  const listeners = new Set<(login: string, projectKey: string) => void>();
  const memberListeners = new Set<(projectKey: string) => void>();
  const fixListeners = new Set<(login: string, team: string) => void>();
  const fixPostListeners = new Set<(team: string, roomId: string) => void>();
  let unsubscribePost: (() => void) | undefined;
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

  function emitFix(login: string, team: string): void {
    for (const l of fixListeners) {
      try {
        l(login, team);
      } catch (error) {
        log(
          `rooms: a fix-revoked listener failed: ${error instanceof Error ? error.message : "error"}`,
        );
      }
    }
  }

  /** Fix teams this process ensured (their room row may not be stored yet). */
  const ensuredFix = new Set<string>();

  /** A fix team: shaped like one, not a project team, and a stored fix room or ensured here. */
  function assertFixTeam(team: string): void {
    if (
      !FIX_TEAM_RE.test(team) ||
      deps.store.partylineTeams().some((t) => t.team === team) ||
      !(ensuredFix.has(team) || deps.store.fixRooms().some((r) => r.team === team))
    ) {
      throw new Error("rooms: not a fix team");
    }
  }

  /** Un-chooses every chosen login that may no longer join its room's project (removed, blocked,
   *  below agent-chat), whether or not a revoke ever reached us. Returns the (login, team) pairs. */
  function pruneChosen(): [string, string][] {
    const out: [string, string][] = [];
    for (const r of deps.store.fixRooms()) {
      if (!r.hosted) continue;
      const chosen = deps.store.fixRoomMembers(r.team);
      const gone = chosen.filter((l) => !mayJoin(deps.store.contact(l), r.projectKey));
      if (gone.length === 0) continue;
      deps.store.setFixRoomMembers(
        r.team,
        chosen.filter((l) => !gone.includes(l)),
      );
      for (const l of gone) out.push([l, r.team]);
    }
    return out;
  }

  /** The team of every project (partyline_teams); fix teams are not in it. */
  const projectTeamKeys = (): Map<string, string> =>
    new Map(deps.store.partylineTeams().map((t) => [t.team, t.projectKey]));

  /** Whether a stored member's team is a fix team: a fix room names it, or it is not a project
   *  team and has the fix-team shape (its room row is gone). */
  function fixTeamTest(teamKeys: Map<string, string>): (team: string) => boolean {
    const fixTeams = new Set(deps.store.fixRooms().map((r) => r.team));
    return (team) => fixTeams.has(team) || (!teamKeys.has(team) && FIX_TEAM_RE.test(team));
  }

  /** Deletes the rows, takes the members off the server. Project-team rows fire `revoked` per
   *  (login, project); fix-team rows fire only `fixRevoked` per (login, team). */
  async function drop(
    doomed: PartylineMemberRow[],
    also: [string, string][] = [],
    alsoFix: [string, string][] = [],
  ): Promise<void> {
    if (doomed.length === 0 && also.length === 0 && alsoFix.length === 0) return;
    const teamKeys = projectTeamKeys();
    const isFix = fixTeamTest(teamKeys);
    for (const m of doomed) deps.store.deletePartylineMember(m.team, m.name);
    // A start in flight may already have read these rows.
    const pl = await (starting ?? Promise.resolve(running)).catch(() => undefined);
    const revoked = new Map<string, [string, string]>();
    const fixRevoked = new Map<string, [string, string]>();
    for (const [login, team] of alsoFix) fixRevoked.set(`${login}\0${team}`, [login, team]);
    // A contact with no member rows may still hold open tunnel streams.
    const covered = new Set(
      doomed.filter((m) => !isFix(m.team)).map((m) => `${m.login}\0${teamKeys.get(m.team)}`),
    );
    for (const [login, project] of also) {
      if (!covered.has(`${login}\0${project}`))
        revoked.set(`${login}\0${project}`, [login, project]);
    }
    const touched = new Set<string>();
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
      if (isFix(m.team)) {
        if (m.login !== null) fixRevoked.set(`${m.login}\0${m.team}`, [m.login, m.team]);
        continue;
      }
      const project = teamKeys.get(m.team);
      if (project !== undefined) {
        touched.add(project);
        if (m.login !== null) revoked.set(`${m.login}\0${project}`, [m.login, project]);
      }
    }
    for (const [login, project] of revoked.values()) emit(login, project);
    for (const [login, team] of fixRevoked.values()) emitFix(login, team);
    for (const project of touched) membersChanged(project);
  }

  /** Stored members that no longer have the right to be there. A contact on a fix team must be
   *  chosen for its room and may still join its project; a per-session member (`fx:<id>`) needs
   *  an active or pending-guard session row. */
  function stale(listed?: ReadonlySet<string>): PartylineMemberRow[] {
    const teamKeys = projectTeamKeys();
    const fixRooms = new Map(deps.store.fixRooms().map((r) => [r.team, r]));
    const chosen = new Map<string, Set<string>>();
    const sessions = new Map(
      deps.store
        .fixSessions()
        .filter((s) => s.state === "active" || s.state === "pending-guard")
        .map((s) => [s.sessionId, s]),
    );
    const contacts = new Map(deps.store.contacts().map((c) => [c.login, c]));
    return deps.store.partylineMembers().filter((m) => {
      if (m.login === null) {
        if (!m.agentId.startsWith(FIX_SESSION_PREFIX)) return false;
        const session = sessions.get(m.agentId.slice(FIX_SESSION_PREFIX.length));
        return session === undefined || session.team !== m.team;
      }
      const fix = fixRooms.get(m.team);
      if (fix !== undefined) {
        let set = chosen.get(m.team);
        if (set === undefined) {
          set = new Set(deps.store.fixRoomMembers(m.team));
          chosen.set(m.team, set);
        }
        return (
          !set.has(m.login) ||
          !mayJoin(contacts.get(m.login), fix.projectKey) ||
          (listed !== undefined && !listed.has(fix.projectKey))
        );
      }
      const key = teamKeys.get(m.team);
      return (
        key === undefined ||
        !mayJoin(contacts.get(m.login), key) ||
        (listed !== undefined && !listed.has(key))
      );
    });
  }

  /** Keys of the projects we have right now; undefined when the list cannot be read (nothing is
   *  dropped on a failed read). */
  async function listedProjects(): Promise<Set<string> | undefined> {
    try {
      return new Set((await deps.projects()).flatMap((p) => (p.key === undefined ? [] : [p.key])));
    } catch {
      return undefined;
    }
  }

  let pruned: [string, string][] = [];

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
      pruned = pruneChosen();
      for (const m of stale(await listedProjects()))
        deps.store.deletePartylineMember(m.team, m.name);
      // Re-add what was stored, with the stored tokens, so a restart keeps them valid. A row
      // partyline refuses is dropped (the log names the team and member, never the token).
      const fixTeams = deps.store.fixRooms().filter((r) => r.hosted);
      for (const team of [
        ...deps.store.partylineTeams().map((t) => t.team),
        ...fixTeams.map((r) => r.team),
      ]) {
        try {
          pl.addTeam(team);
        } catch {
          log(`rooms: skipped invalid team ${team}`);
        }
      }
      // A pending-guard session member is minted but must not be on the server yet.
      const pendingGuard = new Set(
        deps.store
          .fixSessions()
          .filter((s) => s.state === "pending-guard")
          .map((s) => `${FIX_SESSION_PREFIX}${s.sessionId}`),
      );
      for (const m of deps.store.partylineMembers()) {
        if (m.login === null && pendingGuard.has(m.agentId)) continue;
        try {
          pl.addTeam(m.team);
          pl.addMember(m.team, m.name, m.token);
        } catch {
          deps.store.deletePartylineMember(m.team, m.name);
          log(`rooms: dropped invalid member ${m.team}/${m.name}`);
        }
      }
      unsubscribePost = pl.onPost?.((team, roomId) => {
        if (!deps.store.fixRooms().some((r) => r.hosted && r.team === team)) return;
        for (const l of fixPostListeners) {
          try {
            l(team, roomId);
          } catch (error) {
            log(
              `rooms: a fix-post listener failed: ${error instanceof Error ? error.message : "error"}`,
            );
          }
        }
      });
      running = pl;
      const announce = pruned;
      pruned = [];
      for (const [login, team] of announce) emitFix(login, team);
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
      const teamKeys = projectTeamKeys();
      const projectKeys = projectKey === undefined ? [...teamKeys.values()] : [projectKey];
      const fixRooms = deps.store
        .fixRooms()
        .filter((r) => r.hosted && (projectKey === undefined || r.projectKey === projectKey));
      const fixTeams = new Set(fixRooms.map((r) => r.team));
      const rows = deps.store.partylineMembers();
      // A chosen member who never joined has no rows: still un-choose them, so a later role
      // raise does not put them back, and tell the listeners.
      const alsoFix: [string, string][] = [];
      for (const r of fixRooms) {
        const chosen = deps.store.fixRoomMembers(r.team);
        const isChosen = chosen.includes(key);
        if (isChosen) {
          deps.store.setFixRoomMembers(
            r.team,
            chosen.filter((l) => l !== key),
          );
        }
        if (isChosen || rows.some((m) => m.team === r.team && m.login === key)) {
          alsoFix.push([key, r.team]);
        }
      }
      await drop(
        rows.filter(
          (m) =>
            m.login === key &&
            (projectKey === undefined ||
              teamKeys.get(m.team) === projectKey ||
              fixTeams.has(m.team)),
        ),
        projectKeys.map((k): [string, string] => [key, k]),
        alsoFix,
      );
    },

    async reconcile() {
      await drop(stale(await listedProjects()), [], pruneChosen());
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
      const fixOpen = deps.store.fixRooms().some((r) => r.hosted && r.state === "open");
      if (deps.store.partylineTeams().length === 0 && !fixOpen) return;
      await start();
    },

    fixTeamName,

    async ensureFixTeam({ projectKey, ref }) {
      const team = fixTeamName(projectKey, ref);
      const pl = await start();
      if (closed) throw new Error("rooms-closed");
      ensuredFix.add(team);
      pl.addTeam(team);
      return team;
    },

    async fixJoin(contact, team) {
      if (closed) throw new Error("rooms-closed");
      if (deps.off !== undefined) return { ok: false, reason: "closed" };
      if (!FIX_TEAM_RE.test(team)) return { ok: false, reason: "not-member" };
      const gate = ():
        | { ok: true; projectKey: string; login: string; contact: Contact }
        | Extract<FixJoinResult, { ok: false }> => {
        const room = deps.store.fixRooms().find((r) => r.hosted && r.team === team);
        const current = deps.store.contact(contact.login);
        const login = normalizeLogin(contact.login);
        if (room === undefined || !deps.store.fixRoomMembers(team).includes(login)) {
          return { ok: false, reason: "not-member" };
        }
        if (!mayJoin(current, room.projectKey)) return { ok: false, reason: "no-role" };
        if (room.state !== "open") return { ok: false, reason: "closed" };
        return { ok: true, projectKey: room.projectKey, login, contact: current };
      };
      const first = gate();
      if (!first.ok) return first;
      const projects = await deps.projects();
      if (!projects.some((p) => p.key === first.projectKey)) {
        return { ok: false, reason: "closed" };
      }
      const pl = await start();
      if (closed) throw new Error("rooms-closed");
      // Everything above awaited: a downgrade, a removal or a close may have landed. Re-decide,
      // synchronously, right before a token is minted and stored.
      const now = gate();
      if (!now.ok) return now;
      pl.addTeam(team);
      const agent = member(
        pl,
        team,
        memberName(now.contact.login, CONTACT_AGENT),
        now.login,
        CONTACT_AGENT,
      );
      const user = member(
        pl,
        team,
        memberName(now.contact.login, CONTACT_USER),
        now.login,
        CONTACT_USER,
      );
      return { ok: true, team, members: [agent, user] };
    },

    async setFixMembers(team, logins) {
      assertFixTeam(team);
      const next = new Set(logins.map((l) => normalizeLogin(l)));
      const dropped = deps.store.fixRoomMembers(team).filter((l) => !next.has(l));
      deps.store.setFixRoomMembers(team, [...next]);
      if (dropped.length === 0) return;
      const gone = new Set(dropped);
      await drop(
        deps.store
          .partylineMembers()
          .filter((m) => m.team === team && m.login !== null && gone.has(m.login)),
        [],
        dropped.map((l): [string, string] => [l, team]),
      );
    },

    async fixSessionMember(team, sessionId) {
      const room = deps.store.fixRooms().find((r) => r.hosted && r.team === team);
      if (room === undefined) throw new Error("rooms: no such fix room");
      const agentId = `${FIX_SESSION_PREFIX}${sessionId}`;
      const stored = deps.store
        .partylineMembers()
        .find((m) => m.team === team && m.login === null && m.agentId === agentId);
      if (stored !== undefined) return { name: stored.name, token: stored.token };
      // partyline's addMember needs 64 hex; the token is passed only on activation.
      const token = randomBytes(32).toString("hex");
      const name = `host.fx-${createHash("sha256").update(sessionId).digest("hex").slice(0, 8)}`;
      deps.store.putPartylineMember({
        team,
        name,
        token,
        login: null,
        agentId,
        createdAt: deps.now(),
      });
      return { name, token };
    },

    async activateFixSession(team, sessionId) {
      const room = deps.store.fixRooms().find((r) => r.hosted && r.team === team);
      if (room === undefined || room.state === "closed") {
        throw new Error("rooms: the fix room is not open here");
      }
      const session = deps.store.fixSessions(team).find((s) => s.sessionId === sessionId);
      if (session === undefined || session.state === "revoked") {
        throw new Error("rooms: no live session to activate");
      }
      const agentId = `${FIX_SESSION_PREFIX}${sessionId}`;
      const stored = deps.store
        .partylineMembers()
        .find((m) => m.team === team && m.login === null && m.agentId === agentId);
      if (stored === undefined) throw new Error("rooms: the session has no member");
      const pl = await start();
      if (closed) throw new Error("rooms-closed");
      pl.addTeam(team);
      if (!pl.members(team).includes(stored.name)) pl.addMember(team, stored.name, stored.token);
    },

    async dropFixSession(team, sessionId) {
      const agentId = `${FIX_SESSION_PREFIX}${sessionId}`;
      const stored = deps.store
        .partylineMembers()
        .find((m) => m.team === team && m.login === null && m.agentId === agentId);
      if (stored !== undefined) deps.store.deletePartylineMember(team, stored.name);
      deps.store.deleteFixSession(sessionId);
      if (stored === undefined) return;
      const pl = await (starting ?? Promise.resolve(running)).catch(() => undefined);
      try {
        pl?.removeMember(team, stored.name);
      } catch {
        // not on the server (never activated): nothing to remove
      }
    },

    async fixUser(team) {
      assertFixTeam(team);
      const pl = await start();
      if (closed) throw new Error("rooms-closed");
      pl.addTeam(team);
      return member(pl, team, HOST_USER, null, USER_AGENT_ID).token;
    },

    async fixViewer(team) {
      assertFixTeam(team);
      const pl = await start();
      if (closed) throw new Error("rooms-closed");
      pl.addTeam(team);
      return member(pl, team, localName(VIEW_AGENT), null, VIEW_AGENT).token;
    },

    fixTeamsFor(login) {
      const key = normalizeLogin(login);
      const current = deps.store.contact(key);
      const teams = new Set<string>();
      for (const r of deps.store.fixRooms()) {
        if (!r.hosted || r.state !== "open") continue;
        if (!deps.store.fixRoomMembers(r.team).includes(key)) continue;
        if (mayJoin(current, r.projectKey)) teams.add(r.team);
      }
      return teams;
    },

    onFixRevoked(listener) {
      fixListeners.add(listener);
      return () => fixListeners.delete(listener);
    },

    onFixPost(listener) {
      fixPostListeners.add(listener);
      return () => fixPostListeners.delete(listener);
    },

    hasPostEvents() {
      return unsubscribePost !== undefined;
    },

    async closeFixRoom(team, roomId) {
      if (!FIX_TEAM_RE.test(team) || !FIX_ROOM_ID_RE.test(roomId)) {
        throw new Error("rooms: bad fix room");
      }
      const room = deps.store.fixRooms().find((r) => r.hosted && r.team === team);
      if (room === undefined || room.roomId !== roomId) throw new Error("rooms: no such fix room");
      const pl = await start();
      if (pl.closeRoom === undefined) throw new Error("rooms: this bundle cannot close a room");
      await pl.closeRoom(team, roomId);
    },

    async fixTaskWaits(team, roomId) {
      const room = deps.store.fixRooms().find((r) => r.hosted && r.team === team);
      if (room === undefined || room.roomId !== roomId) throw new Error("rooms: no such fix room");
      const pl = await start();
      if (pl.taskWaits === undefined) throw new Error("rooms: this bundle cannot list waits");
      const out = new Set<number>();
      for (const t of await pl.taskWaits(team, roomId)) for (const n of t.waitsFor) out.add(n);
      return [...out].sort((a, b) => a - b);
    },

    async dropFixTeam(team, roomId) {
      assertFixTeam(team);
      const id = roomId ?? deps.store.fixRooms().find((r) => r.team === team)?.roomId;
      const rows = deps.store.partylineMembers().filter((m) => m.team === team);
      for (const m of rows) deps.store.deletePartylineMember(team, m.name);
      deps.store.deleteFixRoom(team);
      ensuredFix.delete(team);
      const pl = await (starting ?? Promise.resolve(running)).catch(() => undefined);
      if (pl === undefined) return;
      if (id !== undefined && FIX_ROOM_ID_RE.test(id)) {
        try {
          await pl.closeRoom?.(team, id);
        } catch {
          // already gone
        }
      }
      for (const m of rows) {
        try {
          pl.removeMember(team, m.name);
        } catch {
          // not on the server
        }
      }
    },

    port: () => running?.port,

    async close() {
      closed = true;
      const pending = starting;
      starting = undefined;
      const pl = await (pending ?? Promise.resolve(running)).catch(() => undefined);
      running = undefined;
      unsubscribePost?.();
      unsubscribePost = undefined;
      await pl?.close();
    },
  };
}
