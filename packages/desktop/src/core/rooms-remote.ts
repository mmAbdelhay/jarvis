// The member side of rooms and the room status/messages channels: joining a contact's room over
// the PeerLink ctl, keeping the member tokens, wiring the remote room servers into our agents'
// MCP config, and reading room status and messages for the UI and paired phones. Member tokens
// are secrets: stored in collab.db, used only to call the member proxy / local partyline, never
// logged and never part of any payload this module returns. No Electron imports.
import type { AgentConfig, Contact } from "@jarvis/core";
import { normalizeLogin } from "@jarvis/core";
import type { CollabStore } from "@jarvis/platform";
import type { RoomReply } from "./collab-peer.js";
import {
  type ApiResult,
  checkPostText,
  createRoomsApi,
  DISPLAY_CONTROLS,
  type ListedRoom,
  ROOM_ID,
  ROOM_TITLE_MAX,
  type RoomMessage,
  type RoomsApi,
  type RoomTask,
} from "./rooms-api.js";
import { type HostedRoom, memberName } from "./rooms-host.js";

export { parseMessages, type RoomMessage, type RoomTask } from "./rooms-api.js";

export type RoomStatus = "ready" | "host-offline" | "not-allowed";

export type RoomsListEntry = {
  /** The Jarvis project's name. */
  project: string;
  /** Its collab key (git origin). */
  key: string;
  /** Rooms this Jarvis hosts for the project, when it has a team. */
  hosted?: { team: string; members: string[]; rooms: (HostedRoom & { title: string })[] };
  /** Contacts' Jarvises we joined for this project. */
  remote: {
    host: string;
    team: string;
    status: RoomStatus;
    /** A session of one of our agents in this project is live: "restart agent to pick up room
     *  changes". */
    restartAgents: boolean;
    /** The host's rooms for this project as of its last answer (ctl room-rooms, in memory);
     *  empty until then. A room without a title has title "". */
    rooms: RemoteRoom[];
    /** Our person's member name on that host (posts from it are "me"); absent when the host
     *  gave us no person member, then posting needs a rejoin. */
    me?: string;
  }[];
};
export type RemoteRoom = {
  id: string;
  title: string;
  lastActivity: string;
  lastSeq: number;
  closed: boolean;
};
export type RoomsUpdate = { rooms: RoomsListEntry[] };

/** Who a member name in a room is, resolved here with memberName() (names can be hashed, so the
 *  UI never guesses from a suffix): one of our contacts' person (`user`) or agent (`agent`). Only
 *  names that appear in the result are listed. */
export type RoomPerson = { name: string; login: string; kind: "user" | "agent" };
export const ROOM_PEOPLE_MAX = 100;

/** A fix room the host closed, read on a member's side from the copy kept while joined. */
export type RoomHistoryNote = {
  /** The room is closed and this is the member's kept copy (set whatever the copy holds). */
  closed?: true;
  /** When the copy was last refreshed (ms): "History as of …". */
  asOf?: number;
  /** Nothing was ever kept for this room on this device. */
  notKept?: true;
};

export type RoomTasksResult = {
  tasks: RoomTask[];
  people: RoomPerson[];
  stale: boolean;
  status: RoomStatus;
} & RoomHistoryNote;
export type RoomMessagesResult = {
  messages: RoomMessage[];
  people: RoomPerson[];
  /** Served from the cache because the host could not be reached (or no longer lets us in). */
  stale: boolean;
  status: RoomStatus;
} & RoomHistoryNote;

export type JoinOutcome =
  | { ok: true }
  | { ok: false; reason: "no-role" | "no-project" | "host-offline" };

export type RoomsRemoteDeps = {
  store: Pick<
    CollabStore,
    | "contact"
    | "contacts"
    | "remoteRooms"
    | "putRemoteRoom"
    | "deleteRemoteRoom"
    | "deleteRoomMessages"
    | "roomMessages"
    | "putRoomMessages"
    | "roomBindings"
    | "putRoomBinding"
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
  /** True while a Jarvis session holds this (resolved) config dir in this project directory. */
  isLive(configDir: string, projectPath: string): boolean;
  /** collab.requestRoomList: sends ctl room-list to the contact's mailbox. */
  requestList(mbox: string, project: string): Promise<void>;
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
    /** This Jarvis's own person (`host.user`): what posts and creates go out as. */
    userToken(projectKey: string): Promise<string>;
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
  /** Test seam; defaults to createRoomsApi with `fetch` and `readTimeoutMs`. */
  api?: RoomsApi;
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
  /** A new room on this Jarvis's own team, titled, created as `host.user`. Local only. */
  create(input: { projectKey: string; title: string }): Promise<{ roomId: string }>;
  /** Posts as the person (never as an agent). Nothing is queued: an offline host throws. */
  post(input: {
    projectKey: string;
    host?: string;
    roomId: string;
    text: string;
  }): Promise<{ seq: number }>;
  /** The room's task board (read-only), not cached: a failure gives [] with stale:true. */
  tasks(input: { projectKey: string; host?: string; roomId: string }): Promise<RoomTasksResult>;
  /** Asks each joined, online host for its rooms (ctl room-list), at most every 30 s per
   *  (host, project). The answers arrive through onReply and are pushed. */
  refreshIndex(): void;
  /** ctl answers from a host: room-joined and room-denied for a join we sent; room-rooms for a
   *  room we joined; an unsolicited room-denied only for a room we hold a row for. Anything else
   *  is ignored. */
  onReply(contact: Contact, msg: RoomReply): void;
  /** Forgets hosts whose contact was removed or blocked: rows, servers, proxy and cached history. */
  reconcile(): Promise<void>;
  /** At startup: servers and proxies for every stored remote room. */
  restore(): Promise<void>;
  /** Pushes the current list (a status may have changed). */
  refresh(): void;
  close(): void;
};

const PAGE = 200;

/** A room title as a person typed it: controls stripped, trimmed, 1..80 characters. */
export function checkTitle(title: unknown): string {
  if (typeof title !== "string") throw new Error("Title is required");
  const clean = title.replace(DISPLAY_CONTROLS, "").trim();
  if (clean === "") throw new Error("Title is required");
  if (clean.length > ROOM_TITLE_MAX) {
    throw new Error(`Title is longer than ${ROOM_TITLE_MAX} characters`);
  }
  return clean;
}

export const serverName = (team: string, hostLogin: string): string =>
  `rooms-${team}-${normalizeLogin(hostLogin)}`;

export function createRoomsRemote(deps: RoomsRemoteDeps): RoomsRemote {
  const api =
    deps.api ??
    createRoomsApi({
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.readTimeoutMs !== undefined ? { timeoutMs: deps.readTimeoutMs } : {}),
    });
  const log = (line: string): void => deps.log?.(line);
  const hostKey = (login: string): string => normalizeLogin(login);
  const pairKey = (login: string, project: string): string => `${hostKey(login)}\0${project}`;
  type Pending = { resolve(o: JoinOutcome): void; timer: ReturnType<typeof setTimeout> };
  const pending = new Map<string, Pending>();
  /** The host's rooms per (host, project), from its last room-rooms (memory only). */
  const listed = new Map<string, ListedRoom[]>();
  const lastAsked = new Map<string, number>();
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

  /** A session of an eligible agent in this project is live: its config is stale until restart. */
  function restartNeeded(projectKey: string, projects: { key: string; path: string }[]): boolean {
    const agents = deps.agents;
    if (agents === undefined) return false;
    return projects
      .filter((p) => p.key === projectKey)
      .some((p) =>
        deps.agentList().some((agent) => {
          const v = agents.eligibility(agent);
          return v.eligible && v.configDir !== undefined && deps.isLive(v.configDir, p.path);
        }),
      );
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

  /** All rows of one (host, project): joined rows carry the token, a denied row has none. */
  const rowsFor = (host: string, projectKey: string) =>
    deps.store
      .remoteRooms()
      .filter((r) => hostKey(r.hostLogin) === hostKey(host) && r.projectKey === projectKey);
  /** The agent member row (reads, tasks and agents' MCP config). */
  const joinedRow = (host: string, projectKey: string) =>
    rowsFor(host, projectKey).find((r) => r.status === "joined" && r.role !== "user");
  /** Our person's member row there: what a post goes out as. */
  const userRowFor = (host: string, projectKey: string) =>
    rowsFor(host, projectKey).find((r) => r.status === "joined" && r.role === "user");
  const isDenied = (host: string, projectKey: string): boolean =>
    rowsFor(host, projectKey).some((r) => r.status === "denied");

  async function statusOf(login: string, projectKey: string): Promise<RoomStatus> {
    if (isDenied(login, projectKey)) return "not-allowed";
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
      if (hosted !== undefined) {
        const titles = new Map(deps.store.roomBindings(p.key).map((b) => [b.roomId, b.title]));
        entry.hosted = {
          ...hosted,
          rooms: hosted.rooms.map((r) => ({ ...r, title: titles.get(r.id) ?? "" })),
        };
      }
      const seen = new Map<string, string>();
      const me = new Map<string, string>();
      for (const r of rows) {
        if (r.projectKey !== p.key) continue;
        seen.set(hostKey(r.hostLogin), r.team);
        if (r.status === "joined" && r.role === "user") me.set(hostKey(r.hostLogin), r.memberName);
      }
      for (const [host, team] of seen) {
        entry.remote.push({
          host,
          team,
          status: await statusOf(host, p.key),
          restartAgents: restartNeeded(p.key, projects),
          rooms: (listed.get(pairKey(host, p.key)) ?? []).map((x) => ({
            id: x.id,
            title: x.title ?? "",
            lastActivity: x.lastActivity,
            lastSeq: x.lastSeq,
            closed: x.closed,
          })),
          ...(me.has(host) ? { me: me.get(host) as string } : {}),
        });
      }
      rooms.push(entry);
    }
    return { rooms };
  }

  /** The host turned us away: forget the token and the servers; the row stays (status denied,
   *  no token) so the status and the cached history survive a restart. */
  async function markNotAllowed(host: string, projectKey: string): Promise<void> {
    const rows = rowsFor(host, projectKey);
    const joined = rows.find((r) => r.status === "joined" && r.role !== "user");
    const team = joined?.team ?? rows[0]?.team ?? "";
    const login = rows[0]?.hostLogin ?? deps.store.contact(host)?.login ?? host;
    deps.store.deleteRemoteRoom(login, projectKey);
    deps.store.putRemoteRoom({
      hostLogin: login,
      projectKey,
      team,
      memberName: joined?.memberName ?? "",
      token: "",
      joinedAt: joined?.joinedAt ?? deps.now(),
      status: "denied",
    });
    listed.delete(pairKey(host, projectKey));
    if (team !== "") deps.agents?.removeServer(projectKey, serverName(team, host));
    await prepareAffected(projectKey);
    pushNow();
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

  /** The contacts' people and agents among `names` (at most ROOM_PEOPLE_MAX). */
  function people(names: Iterable<string | undefined>): RoomPerson[] {
    const wanted = new Set<string>();
    for (const n of names) if (n !== undefined) wanted.add(n);
    const out: RoomPerson[] = [];
    if (wanted.size === 0) return out;
    for (const c of deps.store.contacts()) {
      for (const kind of ["user", "agent"] as const) {
        const name = memberName(c.login, kind);
        if (wanted.has(name) && out.length < ROOM_PEOPLE_MAX) {
          out.push({ name, login: c.displayLogin, kind });
        }
      }
    }
    return out;
  }

  async function messages(input: {
    projectKey: string;
    host?: string;
    roomId: string;
    since?: number;
  }): Promise<RoomMessagesResult> {
    const out = await readMessages(input);
    return { ...out, people: people(out.messages.map((m) => m.from)) };
  }

  async function readMessages(input: {
    projectKey: string;
    host?: string;
    roomId: string;
    since?: number;
  }): Promise<Omit<RoomMessagesResult, "people">> {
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
      const out = await api.read(`http://127.0.0.1:${port}/mcp`, token, input.roomId, since);
      if (out.kind === "ok") {
        remember("", input.roomId, out.value);
        return { messages: out.value, stale: false, status: "ready" };
      }
      return { messages: cached("", input.roomId, since), stale: true, status: "host-offline" };
    }
    const scope = hostKey(input.host);
    const row = joinedRow(input.host, input.projectKey);
    if (row === undefined) {
      if (!isDenied(input.host, input.projectKey)) throw new Error("Not joined");
      return { messages: cached(scope, input.roomId, since), stale: true, status: "not-allowed" };
    }
    const { url } = await deps.member.ensureProxy(row.hostLogin);
    const out = await api.read(url, row.token, input.roomId, since);
    if (out.kind === "ok") {
      remember(scope, input.roomId, out.value);
      return { messages: out.value, stale: false, status: "ready" };
    }
    if (out.kind === "unauthorized") {
      await markNotAllowed(input.host, input.projectKey);
      return { messages: cached(scope, input.roomId, since), stale: true, status: "not-allowed" };
    }
    return { messages: cached(scope, input.roomId, since), stale: true, status: "host-offline" };
  }

  async function knownProject(projectKey: string): Promise<void> {
    if (!(await projectsWithKey()).some((p) => p.key === projectKey)) {
      throw new Error("Unknown project");
    }
  }

  async function localUrl(projectKey: string): Promise<{ url: string; token: string }> {
    const token = await deps.local.userToken(projectKey);
    const port = deps.local.port();
    if (port === undefined) throw new Error("Rooms are not running");
    return { url: `http://127.0.0.1:${port}/mcp`, token };
  }

  async function create(input: { projectKey: string; title: string }): Promise<{ roomId: string }> {
    if (closed) throw new Error("rooms-remote-closed");
    const title = checkTitle(input.title);
    await knownProject(input.projectKey);
    const { url, token } = await localUrl(input.projectKey);
    const out = await api.createRoom(url, token);
    if (out.kind !== "ok") throw new Error("Could not create the room");
    deps.store.putRoomBinding({
      projectKey: input.projectKey,
      roomId: out.value,
      title,
      createdAt: deps.now(),
    });
    pushNow();
    return { roomId: out.value };
  }

  /** Turns a failed call into the error the person sees; 401 also marks not-allowed. */
  async function failed(
    out: Exclude<ApiResult<unknown>, { kind: "ok" }>,
    host: string | undefined,
    projectKey: string,
    refusedText: string,
  ): Promise<never> {
    if (out.kind === "unauthorized" && host !== undefined) {
      await markNotAllowed(host, projectKey);
      throw new Error("Not allowed in this room any more");
    }
    if (out.kind === "refused") throw new Error(refusedText);
    throw new Error(
      host === undefined
        ? "Rooms are not running"
        : "The host is offline: the message was not sent",
    );
  }

  async function post(input: {
    projectKey: string;
    host?: string;
    roomId: string;
    text: string;
  }): Promise<{ seq: number }> {
    if (closed) throw new Error("rooms-remote-closed");
    if (!ROOM_ID.test(input.roomId)) throw new Error("Invalid room id");
    const text = checkPostText(input.text);
    await knownProject(input.projectKey);
    let url: string;
    let token: string;
    if (input.host === undefined) {
      ({ url, token } = await localUrl(input.projectKey));
    } else {
      const user = userRowFor(input.host, input.projectKey);
      if (user === undefined) {
        if (isDenied(input.host, input.projectKey)) {
          throw new Error("Not allowed in this room any more");
        }
        if (joinedRow(input.host, input.projectKey) === undefined) throw new Error("Not joined");
        throw new Error("Rejoin this host's rooms to post as yourself");
      }
      token = user.token;
      try {
        ({ url } = await deps.member.ensureProxy(user.hostLogin));
      } catch {
        throw new Error("The host is offline: the message was not sent");
      }
    }
    const out = await api.post(url, token, input.roomId, text);
    if (out.kind !== "ok") {
      return failed(
        out,
        input.host,
        input.projectKey,
        "The room did not take the message (closed?)",
      );
    }
    return { seq: out.value };
  }

  async function tasks(input: {
    projectKey: string;
    host?: string;
    roomId: string;
  }): Promise<RoomTasksResult> {
    const out = await readTasks(input);
    return { ...out, people: people(out.tasks.flatMap((t) => [t.holder, t.createdBy])) };
  }

  async function readTasks(input: {
    projectKey: string;
    host?: string;
    roomId: string;
  }): Promise<Omit<RoomTasksResult, "people">> {
    if (!ROOM_ID.test(input.roomId)) throw new Error("Invalid room id");
    await knownProject(input.projectKey);
    if (input.host === undefined) {
      if ((await deps.local.hosted(input.projectKey)) === undefined) {
        return { tasks: [], stale: false, status: "ready" };
      }
      const port = deps.local.port();
      if (port === undefined) return { tasks: [], stale: true, status: "host-offline" };
      const token = await deps.local.viewerToken(input.projectKey);
      const out = await api.tasks(`http://127.0.0.1:${port}/mcp`, token, input.roomId);
      return out.kind === "ok"
        ? { tasks: out.value, stale: false, status: "ready" }
        : { tasks: [], stale: true, status: "host-offline" };
    }
    const row = joinedRow(input.host, input.projectKey);
    if (row === undefined) {
      if (!isDenied(input.host, input.projectKey)) throw new Error("Not joined");
      return { tasks: [], stale: true, status: "not-allowed" };
    }
    const { url } = await deps.member.ensureProxy(row.hostLogin);
    const out = await api.tasks(url, row.token, input.roomId);
    if (out.kind === "ok") return { tasks: out.value, stale: false, status: "ready" };
    if (out.kind === "unauthorized") {
      await markNotAllowed(input.host, input.projectKey);
      return { tasks: [], stale: true, status: "not-allowed" };
    }
    return { tasks: [], stale: true, status: "host-offline" };
  }

  /** Asks each joined, online host for its rooms (at most every 30 s per host and project). */
  async function requestLists(): Promise<void> {
    const now = deps.now();
    for (const r of deps.store.remoteRooms()) {
      if (r.status !== "joined") continue;
      const k = pairKey(r.hostLogin, r.projectKey);
      const last = lastAsked.get(k);
      if (last !== undefined && now - last < 30_000) continue;
      const c = deps.store.contact(r.hostLogin);
      if (c === undefined || c.state !== "active" || !(await deps.online(c.login))) continue;
      lastAsked.set(k, now);
      await deps.requestList(c.mbox, r.projectKey).catch(() => undefined);
    }
  }

  function refreshIndex(): void {
    if (closed) return;
    void requestLists().catch(() => undefined);
  }

  async function applyJoined(
    contact: Contact,
    msg: Extract<RoomReply, { t: "room-joined" }>,
  ): Promise<void> {
    const host = contact.login;
    // members[0] is the agent member (collab-peer checked the names): what our agents use. The
    // optional members[1] is our person (`<login>-user`), only for the person's own posts.
    const [first, user] = msg.members;
    if (first === undefined) return;
    deps.store.deleteRemoteRoom(host, msg.project);
    deps.store.putRemoteRoom({
      hostLogin: host,
      projectKey: msg.project,
      team: msg.team,
      memberName: first.name,
      token: first.token,
      joinedAt: deps.now(),
      status: "joined",
      role: "agent",
    });
    if (user !== undefined) {
      deps.store.putRemoteRoom({
        hostLogin: host,
        projectKey: msg.project,
        team: msg.team,
        memberName: user.name,
        token: user.token,
        joinedAt: deps.now(),
        status: "joined",
        role: "user",
      });
    }
    const proxy = await deps.member.ensureProxy(host);
    deps.agents?.addServer(msg.project, serverName(msg.team, host), proxy.url, first.token);
    await prepareAffected(msg.project);
    lastAsked.set(pairKey(host, msg.project), deps.now());
    await deps.requestList(contact.mbox, msg.project).catch(() => undefined);
  }

  function onReply(contact: Contact, msg: RoomReply): void {
    if (closed) return;
    const k = pairKey(contact.login, msg.project);
    if (msg.t === "room-rooms") {
      // Only from a host we joined, and only for a room we still hold.
      if (joinedRow(contact.login, msg.project) === undefined) return;
      listed.set(k, msg.rooms);
      pushNow();
      return;
    }
    const wait = pending.get(k);
    if (wait === undefined) {
      // Unsolicited: the host withdrew our access. Believed only for a room we hold a row for.
      if (msg.t === "room-denied" && joinedRow(contact.login, msg.project) !== undefined) {
        void markNotAllowed(contact.login, msg.project).catch((error: unknown) =>
          log(`rooms: denial failed: ${(error as Error).message}`),
        );
      }
      return;
    }
    pending.delete(k);
    clearTimeout(wait.timer);
    void (async () => {
      if (msg.t === "room-denied") {
        await markNotAllowed(contact.login, msg.project);
        wait.resolve({ ok: false, reason: msg.reason });
        return;
      }
      if (msg.t !== "room-joined") return;
      await applyJoined(contact, msg);
      wait.resolve({ ok: true });
      pushNow();
    })().catch((error: unknown) => {
      log(`rooms: join reply failed: ${(error as Error).message}`);
      wait.resolve({ ok: false, reason: "no-project" });
    });
  }

  async function forget(host: string, projectKey: string): Promise<void> {
    const row = joinedRow(host, projectKey) ?? rowsFor(host, projectKey)[0];
    deps.store.deleteRemoteRoom(row?.hostLogin ?? host, projectKey);
    listed.delete(pairKey(host, projectKey));
    lastAsked.delete(pairKey(host, projectKey));
    if (row !== undefined && row.team !== "") {
      deps.agents?.removeServer(projectKey, serverName(row.team, host));
    }
  }

  return {
    list,
    messages,
    create,
    post,
    tasks,
    refreshIndex,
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
      await forget(host, projectKey);
      // The proxy stays while any other project still uses this host.
      const stillUsed = deps.store
        .remoteRooms()
        .some((r) => hostKey(r.hostLogin) === hostKey(host));
      if (!stillUsed) await deps.member.closeProxy(host).catch(() => undefined);
      await prepareAffected(projectKey);
      pushNow();
    },

    async reconcile() {
      if (closed) return;
      const gone = new Set<string>();
      for (const r of deps.store.remoteRooms()) {
        const c = deps.store.contact(r.hostLogin);
        if (c !== undefined && c.state !== "blocked") continue;
        await forget(r.hostLogin, r.projectKey);
        gone.add(`${hostKey(r.hostLogin)}\0${r.projectKey}`);
        deps.store.deleteRoomMessages(hostKey(r.hostLogin));
        await deps.member.closeProxy(r.hostLogin).catch(() => undefined);
      }
      for (const g of gone) await prepareAffected(g.split("\0")[1] ?? "");
      if (gone.size > 0) pushNow();
    },

    async restore() {
      const done = new Set<string>();
      for (const r of deps.store.remoteRooms()) {
        // One server per (host, project), with the agent member (never the person's).
        if (r.status !== "joined" || r.role === "user") continue;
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

    refresh() {
      if (closed) return;
      void requestLists().catch(() => undefined);
      pushNow();
    },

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
