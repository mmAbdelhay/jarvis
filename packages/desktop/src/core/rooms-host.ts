// The rooms host: one embedded partyline server for all of this Jarvis's rooms, one partyline team
// per project key, and member tokens for our own agents and for contacts' agents (role agent-chat
// or higher). Tokens are secrets: stored so they survive a restart, never logged, never sent to the
// renderer or a phone. No Electron imports.
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { type CollabProject, type Contact, decide, normalizeLogin, roleFor } from "@jarvis/core";
import type { CollabStore } from "@jarvis/platform";

/** The slice of @jarvis/partyline-host's Partyline this service uses. */
export type PartylineLike = {
  port: number;
  addTeam(team: string): void;
  addMember(team: string, name: string, token?: string): string;
  removeMember(team: string, name: string): void;
  members(team: string): string[];
  close(): Promise<void>;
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
    | "partylineTeam"
    | "partylineTeams"
    | "putPartylineTeam"
    | "partylineMembers"
    | "putPartylineMember"
    | "deletePartylineMember"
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
  handleJoin(contact: Contact, projectKey: string): Promise<JoinResult>;
  /** Removes every member of `login` (on one project, or all) and emits `revoked` for each. */
  revoke(login: string, projectKey?: string): Promise<void>;
  /** Fired after a contact's members on a project were removed. */
  onRevoked(listener: (login: string, projectKey: string) => void): () => void;
  /** The partyline port once started (loopback only), else undefined. */
  port(): number | undefined;
  close(): Promise<void>;
};

/** Partyline team names are `j-` + 12 hex of sha256(projectKey): a-z0-9-, 14 characters. */
export function teamName(projectKey: string): string {
  return `j-${createHash("sha256").update(projectKey).digest("hex").slice(0, 12)}`;
}

/** `<login>-<agentId>`, lowercased, characters outside [a-z0-9._-] mapped to `-`, at most 40. */
export function memberName(login: string, agentId: string): string {
  return sanitize(`${login}-${agentId}`);
}

// Our own agents use a dot after "host", which a GitHub login can never contain, so no contact's
// member name can equal one of ours.
const localName = (agentId: string): string => sanitize(`host.${agentId}`);

function sanitize(raw: string): string {
  const name = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .slice(0, 40);
  return /^[a-z0-9]/.test(name) ? name : `a${name}`.slice(0, 40);
}

/** For now every contact gets one agent; Task 5 extends this. */
const CONTACT_AGENT = "agent";

export function createRoomsHost(deps: RoomsHostDeps): RoomsHost {
  const listeners = new Set<(login: string, projectKey: string) => void>();
  let starting: Promise<PartylineLike> | undefined;
  let running: PartylineLike | undefined;

  function start(): Promise<PartylineLike> {
    if (deps.off !== undefined) {
      return Promise.reject(new Error(`Rooms are off: ${deps.off}`));
    }
    starting ??= (async () => {
      const dir = dirname(deps.dbPath);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      const module = await deps.load();
      const pl = await module.createPartyline({ dbPath: deps.dbPath, host: "127.0.0.1", port: 0 });
      try {
        // Re-add what was stored, with the stored tokens, so a restart keeps them valid.
        for (const { team } of deps.store.partylineTeams()) pl.addTeam(team);
        for (const m of deps.store.partylineMembers()) {
          pl.addTeam(m.team);
          pl.addMember(m.team, m.name, m.token);
        }
      } catch (error) {
        await pl.close().catch(() => undefined);
        throw error;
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
    let team = deps.store.partylineTeam(projectKey);
    if (team === undefined) {
      team = teamName(projectKey);
      deps.store.putPartylineTeam(projectKey, team, deps.now());
    }
    pl.addTeam(team);
    return { pl, team };
  }

  /** The member's token: the stored one, else a fresh one that is stored. */
  function member(
    pl: PartylineLike,
    team: string,
    name: string,
    login: string | null,
    agentId: string,
  ): string {
    const stored = deps.store.partylineMembers().find((m) => m.team === team && m.name === name);
    if (stored && pl.members(team).includes(name)) return stored.token;
    const token = pl.addMember(team, name, stored?.token);
    deps.store.putPartylineMember({
      team,
      name,
      token,
      login,
      agentId,
      createdAt: deps.now(),
    });
    return token;
  }

  return {
    async ensureTeam(projectKey) {
      return (await ensure(projectKey)).team;
    },

    async localMember(projectKey, agentId) {
      const { pl, team } = await ensure(projectKey);
      return member(pl, team, localName(agentId), null, agentId);
    },

    async handleJoin(contact, projectKey) {
      if (deps.off !== undefined) return { ok: false, reason: "no-project" };
      // The stored contact is the truth: a stale object must not outlive a block or a downgrade.
      const current = deps.store.contact(contact.login);
      if (current === undefined || current.state !== "active") {
        return { ok: false, reason: "no-role" };
      }
      if (decide(roleFor(current, projectKey), "join-room") !== "allow") {
        return { ok: false, reason: "no-role" };
      }
      const projects = await deps.projects();
      if (!projects.some((p) => p.key === projectKey)) return { ok: false, reason: "no-project" };
      const { pl, team } = await ensure(projectKey);
      const name = memberName(current.login, CONTACT_AGENT);
      const token = member(pl, team, name, normalizeLogin(current.login), CONTACT_AGENT);
      return { ok: true, team, members: [{ name, token }] };
    },

    async revoke(login, projectKey) {
      const key = normalizeLogin(login);
      const teamKeys = new Map(deps.store.partylineTeams().map((t) => [t.team, t.projectKey]));
      const doomed = deps.store
        .partylineMembers()
        .filter(
          (m) =>
            m.login === key && (projectKey === undefined || teamKeys.get(m.team) === projectKey),
        );
      if (doomed.length === 0) return;
      for (const m of doomed) deps.store.deletePartylineMember(m.team, m.name);
      // A start in flight may already have read these rows.
      const pl = await (starting ?? Promise.resolve(running)).catch(() => undefined);
      const revoked = new Set<string>();
      for (const m of doomed) {
        try {
          pl?.removeMember(m.team, m.name);
        } catch {
          // The team is not on the server: nothing to remove.
        }
        const project = teamKeys.get(m.team);
        if (project !== undefined) revoked.add(project);
      }
      for (const project of revoked) for (const l of listeners) l(key, project);
    },

    onRevoked(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    port: () => running?.port,

    async close() {
      const pending = starting;
      starting = undefined;
      const pl = await (pending ?? Promise.resolve(running)).catch(() => undefined);
      running = undefined;
      await pl?.close();
    },
  };
}
