// The member side of rooms and the room status/messages channels: joining a contact's room over
// the PeerLink ctl, keeping the member tokens, wiring the remote room servers into our agents'
// MCP config, and reading room status and messages for the UI and paired phones. Member tokens
// are secrets: stored in collab.db, used only to call the member proxy / local partyline, never
// logged and never part of any payload this module returns. No Electron imports.
import type { AgentConfig, Contact } from "@jarvis/core";
import { normalizeLogin } from "@jarvis/core";
import type { CollabStore } from "@jarvis/platform";
import type { RoomReply } from "./collab-peer.js";
import type { HostedRoom } from "./rooms-host.js";

export type RoomStatus = "ready" | "host-offline" | "not-allowed";

export type RoomsListEntry = {
  /** The Jarvis project's name. */
  project: string;
  /** Its collab key (git origin). */
  key: string;
  /** Rooms this Jarvis hosts for the project, when it has a team. */
  hosted?: { team: string; members: string[]; rooms: HostedRoom[] };
  /** Contacts' Jarvises we joined for this project. */
  remote: {
    host: string;
    team: string;
    status: RoomStatus;
    /** A session of one of our agents is live: "restart agent to pick up room changes". */
    restartAgents: boolean;
  }[];
};
export type RoomsUpdate = { rooms: RoomsListEntry[] };

export type RoomMessage = { seq: number; from: string; text: string; at: number };
export type RoomMessagesResult = {
  messages: RoomMessage[];
  /** Served from the cache because the host could not be reached (or no longer lets us in). */
  stale: boolean;
  status: RoomStatus;
};

export type JoinOutcome =
  | { ok: true }
  | { ok: false; reason: "no-role" | "no-project" | "host-offline" };

export type RoomsRemoteDeps = {
  store: Pick<
    CollabStore,
    | "contact"
    | "remoteRooms"
    | "putRemoteRoom"
    | "deleteRemoteRoom"
    | "roomMessages"
    | "putRoomMessages"
  >;
  /** Jarvis projects with their path and git-remote key. */
  projects(): Promise<{ name: string; path: string; key?: string }[]>;
  member: {
    ensureProxy(hostLogin: string): Promise<{ url: string; port: number }>;
    closeProxy(hostLogin: string): Promise<void>;
  };
  /** Absent when rooms are off. */
  agents?: {
    eligibility(agent: AgentConfig): { eligible: boolean; configDir?: string };
    addServer(projectKey: string, name: string, url: string, token: string): void;
    removeServer(projectKey: string, name: string): void;
    prepareAgent(agentId: string, projectPath: string): Promise<unknown>;
  };
  agentList(): AgentConfig[];
  /** True while a Jarvis session holds this (resolved) config dir. */
  isLive(configDir: string): boolean;
  /** collab.requestRoomJoin: sends ctl room-join to the contact's mailbox. */
  requestJoin(mbox: string, project: string): Promise<void>;
  /** Presence: did that contact answer a ping recently. */
  online(login: string): Promise<boolean>;
  /** The local rooms host. */
  local: {
    hosted(
      projectKey: string,
    ): Promise<{ team: string; members: string[]; rooms: HostedRoom[] } | undefined>;
    /** A member token of this Jarvis's own, for reading its rooms. */
    viewerToken(projectKey: string): Promise<string>;
    port(): number | undefined;
  };
  push(update: RoomsUpdate): void;
  now(): number;
  log?(line: string): void;
  fetch?: typeof fetch;
  /** How long rooms:join waits for the host's answer (default 15 s). */
  joinTimeoutMs?: number;
  /** Per-read timeout (default 5 s). */
  readTimeoutMs?: number;
};

export type RoomsRemote = {
  list(): Promise<RoomsUpdate>;
  join(input: { projectKey: string; host: string }): Promise<JoinOutcome>;
  leave(input: { projectKey: string; host: string }): Promise<void>;
  messages(input: {
    projectKey: string;
    host?: string;
    roomId: string;
    since?: number;
  }): Promise<RoomMessagesResult>;
  /** ctl room-join handler: the host's answer. Unsolicited answers are ignored. */
  onReply(contact: Contact, msg: RoomReply): void;
  /** At startup: servers and proxies for every stored remote room. */
  restore(): Promise<void>;
  /** Pushes the current list (a status may have changed). */
  refresh(): void;
  close(): void;
};

const ROOM_ID = /^[0-9a-f]{32}$/;
const PAGE = 200;
const GUARD_TAG = "0.7.0";
const MAX_TEXT = 8000;
const MAX_BODY = 4 * 1024 * 1024;
const MESSAGE = /^#(\d{1,15}) (\S{1,40}) ([a-z0-9][a-z0-9._-]{0,39}): ?(.*)$/;

export const serverName = (team: string, hostLogin: string): string =>
  `rooms-${team}-${normalizeLogin(hostLogin)}`;

/** Partyline's read_messages reply (text) through a strict mapper: only `#seq at sender: text`
 *  lines (continuations are indented four spaces) become messages; anything else is dropped. */
export function parseMessages(reply: string, since: number): RoomMessage[] {
  const out: RoomMessage[] = [];
  let open: RoomMessage | undefined;
  let last = since;
  const finish = (): void => {
    if (open !== undefined) out.push(open);
    open = undefined;
  };
  for (const line of reply.split("\n")) {
    const m = MESSAGE.exec(line);
    if (m !== null) {
      finish();
      const seq = Number(m[1]);
      const at = Date.parse(m[2] ?? "");
      if (!Number.isSafeInteger(seq) || seq <= last || Number.isNaN(at)) continue;
      last = seq;
      open = { seq, from: m[3] ?? "", text: m[4] ?? "", at };
    } else if (open !== undefined && line.startsWith("    ")) {
      open.text += `\n${line.slice(4)}`;
    } else if (line.startsWith("Last seq:") || line.startsWith("This room is closed")) {
      finish();
    }
  }
  finish();
  return out.slice(0, PAGE).map((x) => ({ ...x, text: x.text.slice(0, MAX_TEXT) }));
}

async function readCapped(res: Response): Promise<string | undefined> {
  const reader = res.body?.getReader();
  if (reader === undefined) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

type ReadOutcome =
  | { kind: "ok"; messages: RoomMessage[] }
  | { kind: "unauthorized" }
  | { kind: "unreachable" };

export function createRoomsRemote(deps: RoomsRemoteDeps): RoomsRemote {
  const doFetch = deps.fetch ?? fetch;
  const log = (line: string): void => deps.log?.(line);
  const hostKey = (login: string): string => normalizeLogin(login);
  const pairKey = (login: string, project: string): string => `${hostKey(login)}\0${project}`;
  type Pending = { resolve(o: JoinOutcome): void; timer: ReturnType<typeof setTimeout> };
  const pending = new Map<string, Pending>();
  /** (host, project) the host turned us away from, or whose token it rejected. Kept in memory:
   *  the cached messages stay readable and the status says not-allowed until a new join. */
  const denied = new Map<string, { team: string }>();
  let closed = false;

  const projectsWithKey = async (): Promise<{ name: string; path: string; key: string }[]> =>
    (await deps.projects()).flatMap((p) =>
      p.key === undefined ? [] : [{ name: p.name, path: p.path, key: p.key }],
    );

  /** Servers are per (project key, host); a project key may be checked out under several names. */
  async function prepareAffected(projectKey: string): Promise<void> {
    if (deps.agents === undefined) return;
    for (const p of await projectsWithKey()) {
      if (p.key !== projectKey) continue;
      for (const agent of deps.agentList()) {
        if (!deps.agents.eligibility(agent).eligible) continue;
        await deps.agents.prepareAgent(agent.id, p.path).catch((error: unknown) => {
          log(`rooms: prepare ${agent.id} failed: ${(error as Error).message}`);
        });
      }
    }
  }

  function restartNeeded(projectKey: string, projects: { key: string }[]): boolean {
    if (deps.agents === undefined || !projects.some((p) => p.key === projectKey)) return false;
    return deps.agentList().some((agent) => {
      const v = deps.agents?.eligibility(agent);
      return v?.eligible === true && v.configDir !== undefined && deps.isLive(v.configDir);
    });
  }

  let lastPushed = "";
  const pushNow = (): void => {
    if (closed) return;
    void list()
      .then((u) => {
        // Session and presence changes call this often: only a different list is news.
        const text = JSON.stringify(u);
        if (text === lastPushed) return;
        lastPushed = text;
        deps.push(u);
      })
      .catch((error: unknown) => log(`rooms: list failed: ${(error as Error).message}`));
  };

  async function statusOf(login: string, projectKey: string): Promise<RoomStatus> {
    if (denied.has(pairKey(login, projectKey))) return "not-allowed";
    const c = deps.store.contact(login);
    if (c === undefined || c.state !== "active") return "not-allowed";
    return (await deps.online(c.login)) ? "ready" : "host-offline";
  }

  async function list(): Promise<RoomsUpdate> {
    const projects = await projectsWithKey();
    const rows = deps.store.remoteRooms();
    const rooms: RoomsListEntry[] = [];
    for (const p of projects) {
      const entry: RoomsListEntry = { project: p.name, key: p.key, remote: [] };
      const hosted = await deps.local.hosted(p.key).catch(() => undefined);
      if (hosted !== undefined) entry.hosted = hosted;
      const seen = new Map<string, string>();
      for (const r of rows) if (r.projectKey === p.key) seen.set(hostKey(r.hostLogin), r.team);
      for (const [k, d] of denied) {
        const [host, project] = k.split("\0");
        if (project === p.key && host !== undefined && !seen.has(host)) seen.set(host, d.team);
      }
      for (const [host, team] of seen) {
        entry.remote.push({
          host,
          team,
          status: await statusOf(host, p.key),
          restartAgents: restartNeeded(p.key, projects),
        });
      }
      rooms.push(entry);
    }
    return { rooms };
  }

  /** The member row a read goes through, or undefined (then the cache is all there is). */
  const rowFor = (host: string, projectKey: string) =>
    deps.store
      .remoteRooms()
      .find((r) => hostKey(r.hostLogin) === hostKey(host) && r.projectKey === projectKey);

  /** The host turned us away: forget the token and the servers; the cache stays. */
  async function markNotAllowed(host: string, projectKey: string): Promise<void> {
    const row = rowFor(host, projectKey);
    const team = row?.team ?? denied.get(pairKey(host, projectKey))?.team ?? "";
    denied.set(pairKey(host, projectKey), { team });
    deps.store.deleteRemoteRoom(row?.hostLogin ?? host, projectKey);
    if (team !== "") deps.agents?.removeServer(projectKey, serverName(team, host));
    await prepareAffected(projectKey);
    pushNow();
  }

  async function post(
    url: string,
    token: string,
    roomId: string,
    since: number,
  ): Promise<ReadOutcome> {
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          // A kept-alive socket to the member proxy would outlive its tunnel stream and hang.
          connection: "close",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "read_messages",
            arguments: { room: roomId, since, limit: PAGE, guard: GUARD_TAG },
          },
        }),
        signal: AbortSignal.timeout(deps.readTimeoutMs ?? 5000),
      });
    } catch {
      return { kind: "unreachable" };
    }
    try {
      if (res.status === 401) return { kind: "unauthorized" };
      if (res.status !== 200) return { kind: "unreachable" };
      const body = await readCapped(res);
      if (body === undefined) return { kind: "unreachable" };
      const data = body.split("\n").find((l) => l.startsWith("data:")) ?? body;
      const json = JSON.parse(data.replace(/^data:\s*/, "")) as {
        result?: { isError?: unknown; content?: { type?: unknown; text?: unknown }[] };
      };
      const first = json.result?.content?.[0];
      if (json.result?.isError === true || typeof first?.text !== "string") {
        return { kind: "unreachable" };
      }
      return { kind: "ok", messages: parseMessages(first.text, since) };
    } catch {
      return { kind: "unreachable" };
    }
  }

  function cached(scope: string, roomId: string, since: number): RoomMessage[] {
    return deps.store.roomMessages(scope, roomId, since, PAGE).map((m) => ({
      seq: m.seq,
      from: m.sender,
      text: m.text,
      at: m.at,
    }));
  }

  function remember(scope: string, roomId: string, messages: RoomMessage[]): void {
    deps.store.putRoomMessages(
      messages.map((m) => ({
        host: scope,
        roomId,
        seq: m.seq,
        sender: m.from,
        text: m.text,
        at: m.at,
      })),
    );
  }

  async function messages(input: {
    projectKey: string;
    host?: string;
    roomId: string;
    since?: number;
  }): Promise<RoomMessagesResult> {
    if (!ROOM_ID.test(input.roomId)) throw new Error("Invalid room id");
    const since = input.since ?? 0;
    if (!Number.isSafeInteger(since) || since < 0) throw new Error("Invalid since");
    if (!(await projectsWithKey()).some((p) => p.key === input.projectKey)) {
      throw new Error("Unknown project");
    }
    if (input.host === undefined) {
      // No team yet means no rooms: nothing to read, and nothing to start for a read.
      if ((await deps.local.hosted(input.projectKey)) === undefined) {
        return { messages: [], stale: false, status: "ready" };
      }
      const port = deps.local.port();
      if (port === undefined) {
        return { messages: cached("", input.roomId, since), stale: true, status: "host-offline" };
      }
      const token = await deps.local.viewerToken(input.projectKey);
      const out = await post(`http://127.0.0.1:${port}/mcp`, token, input.roomId, since);
      if (out.kind === "ok") {
        remember("", input.roomId, out.messages);
        return { messages: out.messages, stale: false, status: "ready" };
      }
      return { messages: cached("", input.roomId, since), stale: true, status: "host-offline" };
    }
    const scope = hostKey(input.host);
    const row = rowFor(input.host, input.projectKey);
    const wasDenied = denied.has(pairKey(input.host, input.projectKey));
    if (row === undefined) {
      if (!wasDenied) throw new Error("Not joined");
      return { messages: cached(scope, input.roomId, since), stale: true, status: "not-allowed" };
    }
    const { url } = await deps.member.ensureProxy(row.hostLogin);
    const out = await post(url, row.token, input.roomId, since);
    if (out.kind === "ok") {
      remember(scope, input.roomId, out.messages);
      return { messages: out.messages, stale: false, status: "ready" };
    }
    if (out.kind === "unauthorized") {
      await markNotAllowed(input.host, input.projectKey);
      return { messages: cached(scope, input.roomId, since), stale: true, status: "not-allowed" };
    }
    return { messages: cached(scope, input.roomId, since), stale: true, status: "host-offline" };
  }

  async function applyJoined(
    contact: Contact,
    msg: Extract<RoomReply, { t: "room-joined" }>,
  ): Promise<void> {
    const host = contact.login;
    const first = msg.members[0];
    if (first === undefined) return;
    const k = pairKey(host, msg.project);
    denied.delete(k);
    deps.store.deleteRemoteRoom(host, msg.project);
    for (const m of msg.members) {
      deps.store.putRemoteRoom({
        hostLogin: host,
        projectKey: msg.project,
        team: msg.team,
        memberName: m.name,
        token: m.token,
        joinedAt: deps.now(),
      });
    }
    const proxy = await deps.member.ensureProxy(host);
    deps.agents?.addServer(msg.project, serverName(msg.team, host), proxy.url, first.token);
    await prepareAffected(msg.project);
  }

  function onReply(contact: Contact, msg: RoomReply): void {
    if (closed) return;
    const k = pairKey(contact.login, msg.project);
    const wait = pending.get(k);
    // Only an answer to a join we sent.
    if (wait === undefined) return;
    pending.delete(k);
    clearTimeout(wait.timer);
    void (async () => {
      if (msg.t === "room-denied") {
        await markNotAllowed(contact.login, msg.project);
        wait.resolve({ ok: false, reason: msg.reason });
        return;
      }
      await applyJoined(contact, msg);
      wait.resolve({ ok: true });
      pushNow();
    })().catch((error: unknown) => {
      log(`rooms: join reply failed: ${(error as Error).message}`);
      wait.resolve({ ok: false, reason: "no-project" });
    });
  }

  return {
    list,
    messages,
    onReply,

    async join({ projectKey, host }) {
      if (closed) throw new Error("rooms-remote-closed");
      const contact = deps.store.contact(host);
      if (contact === undefined || contact.state !== "active") throw new Error("Unknown contact");
      if (!(await projectsWithKey()).some((p) => p.key === projectKey)) {
        throw new Error("Unknown project");
      }
      const k = pairKey(contact.login, projectKey);
      const waiting = pending.get(k);
      if (waiting !== undefined) {
        // One join in flight per (host, project): the second caller shares its answer.
        return new Promise<JoinOutcome>((resolve) => {
          const first = waiting.resolve;
          waiting.resolve = (o) => {
            first(o);
            resolve(o);
          };
        });
      }
      return new Promise<JoinOutcome>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(k);
          resolve({ ok: false, reason: "host-offline" });
        }, deps.joinTimeoutMs ?? 15_000);
        timer.unref();
        pending.set(k, { resolve, timer });
        deps.requestJoin(contact.mbox, projectKey).catch(() => {
          if (pending.get(k)?.timer !== timer) return;
          pending.delete(k);
          clearTimeout(timer);
          resolve({ ok: false, reason: "host-offline" });
        });
      });
    },

    async leave({ projectKey, host }) {
      if (closed) return;
      const row = rowFor(host, projectKey);
      const team = row?.team ?? denied.get(pairKey(host, projectKey))?.team;
      deps.store.deleteRemoteRoom(row?.hostLogin ?? host, projectKey);
      denied.delete(pairKey(host, projectKey));
      if (team !== undefined && team !== "") {
        deps.agents?.removeServer(projectKey, serverName(team, host));
      }
      // The proxy stays while any other project still uses this host.
      const stillUsed =
        deps.store.remoteRooms().some((r) => hostKey(r.hostLogin) === hostKey(host)) ||
        [...denied.keys()].some((k) => k.startsWith(`${hostKey(host)}\0`));
      if (!stillUsed) await deps.member.closeProxy(host).catch(() => undefined);
      await prepareAffected(projectKey);
      pushNow();
    },

    async restore() {
      const done = new Set<string>();
      for (const r of deps.store.remoteRooms()) {
        const c = deps.store.contact(r.hostLogin);
        if (c === undefined || c.state !== "active") continue;
        try {
          const proxy = await deps.member.ensureProxy(r.hostLogin);
          deps.agents?.addServer(r.projectKey, serverName(r.team, r.hostLogin), proxy.url, r.token);
          done.add(r.projectKey);
        } catch (error) {
          log(`rooms: restore failed: ${(error as Error).message}`);
        }
      }
      for (const key of done) await prepareAffected(key);
    },

    refresh: pushNow,

    close() {
      closed = true;
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.resolve({ ok: false, reason: "host-offline" });
      }
      pending.clear();
    },
  };
}
