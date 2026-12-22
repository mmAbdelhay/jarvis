// PR fix rooms, host side: opening a room for a tracked PR, who is in it, and closing it when the
// PR ends. The room itself is a partyline team of its own (rooms-host); this holds the rules:
// who may be chosen (role agent-chat or better on the project AND in the PR thread's
// conversation, checked again at every step that grants something), the thread markers, and the
// fix-denied notices. `fix_room_members` is written only through `rooms.setFixMembers`.
import {
  type Contact,
  decide,
  formatRoomMarker,
  normalizeLogin,
  type PrGhSnapshot,
  type PrRef,
  type PrStatus,
  prRefKey,
  type RoomMarker,
  roleFor,
} from "@jarvis/core";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { CollabStore, FixRoomRow, FixSessionRow } from "@jarvis/platform";
import { ROOM_TITLE_MAX, type RoomsApi } from "./rooms-api.js";
import type { FixReply } from "./collab-peer.js";
import { memberName, type RoomsHost } from "./rooms-host.js";
import type { RoomsMember } from "./rooms-member.js";

export type FixMemberOption = {
  login: string;
  reason: "author" | "reviewer" | "in-thread" | "added";
  role: "ok" | "needs-agent-chat" | "not-in-chat";
  checked: boolean;
};

export type FixRoomView = {
  team: string;
  title: string;
  host: string;
  hosted: boolean;
  state: FixRoomRow["state"];
  confirmed: number;
  total: number;
  members: string[];
  /** Own side only. */
  agents: { sessionId: string; label: string; state: FixSessionRow["state"] }[];
  /** Own side only. */
  pendingPush?: { id: string; text: string };
  /** The join timed out: the host needs a newer Jarvis. */
  needsUpdate?: true;
  /** Member side: no local project has this repository, so no agent can connect here. */
  noCheckout?: true;
};

export type FixJoinOutcome =
  | { ok: true }
  | { ok: false; reason: "no-answer" | "not-member" | "no-role" | "closed" | "host-offline" };

/** What fix-rooms needs from the per-session access service (fix-sessions.ts). */
export type FixSessionsRevoker = {
  disconnectAll(team: string): Promise<void> | void;
  /** A per-session bearer (member side): swapped, refused, or not ours (undefined). */
  sessionBearer?(
    hostLogin: string,
    bearer: string | undefined,
  ): { token: string } | { refuse: true } | undefined;
};

export type FixRoomsService = {
  openOptions(input: {
    conv: string;
    root: string;
  }): Promise<{ members: FixMemberOption[] } | { error: "not-tracked" | "no-project" | "exists" }>;
  open(input: {
    conv: string;
    root: string;
    members: string[];
  }): Promise<{ team: string } | { error: string }>;
  /** Host only. */
  setMembers(input: { team: string; members: string[] }): Promise<void>;
  /** Folded into the PR view. */
  viewFor(conv: string, root: string): FixRoomView | undefined;
  /** Merged or closed: the room closes (host only). */
  onPrStatus(conv: string, root: string, status: PrStatus): void;
  /** A contact's role on a project changed: below agent-chat, they leave every fix team of it. */
  onRoleChanged(login: string, projectKey: string): Promise<void>;
  /** A trusted `open` marker from `host` in a PR thread: records an offer when we are named.
   *  The caller (the chat service) has checked the marker's sender is `host`. */
  offer(input: {
    conv: string;
    root: string;
    host: string;
    marker: Extract<RoomMarker, { kind: "open" }>;
  }): Promise<void>;
  /** Member side: asks the host for access and waits at most 15 s. */
  join(input: { team: string }): Promise<FixJoinOutcome>;
  /** Member side: turns an offer down. Sends nothing. */
  decline(input: { team: string }): void;
  /** A contact's `fix-joined` / `fix-denied` reply. Anything we did not ask for is ignored. */
  onFixReply(contact: Contact, msg: FixReply): void;
  /** At startup: reopens the proxy of every room we joined. */
  restore(): Promise<void>;
  /**
   * The one way Jarvis itself reaches a fix room (room view, phone, posts). Host: the local
   * partyline URL with the viewer / own-person token. Member: the host's proxy URL with an
   * in-memory internal bearer (random per run) that `sessionBearer` swaps for the real token.
   */
  fixEndpoint(
    team: string,
    as: "view" | "user",
  ): Promise<{ url: string; bearer: string } | undefined>;
  /** rooms-member's `sessionBearer`: Jarvis's own internal bearers first, then the per-session ones. */
  sessionBearer(
    hostLogin: string,
    bearer: string | undefined,
  ): { token: string } | { refuse: true } | undefined;
  /** Stops listening to the rooms host. */
  close(): void;
};

export type FixRoomsDeps = {
  store: CollabStore;
  rooms: Pick<
    RoomsHost,
    | "ensureFixTeam"
    | "fixUser"
    | "setFixMembers"
    | "closeFixRoom"
    | "dropFixTeam"
    | "onFixRevoked"
    | "fixViewer"
    | "port"
  >;
  api: Pick<RoomsApi, "createRoom">;
  /** Our own login. */
  self(): string | undefined;
  now(): number;
  /** Posts a signed thread reply (the chat service). */
  send(input: { conv: string; text: string; thread: string }): Promise<unknown>;
  /** The project key a PR's repository belongs to here, or undefined when it is none of ours. */
  projectKeyOf(repo: string): Promise<string | undefined>;
  /** Queues a `fix-denied` for the contact at `mbox`. */
  notifyFixDenied(mbox: string, team: string, reason: "removed" | "no-role" | "closed"): void;
  /** The conversation changed (its messages carry the PR view). */
  push?(update: { conv: string }): void;
  /** Member side: asks a contact's Jarvis for a fix room's tokens. */
  requestFixJoin?(mbox: string, team: string): Promise<void>;
  member?: Pick<RoomsMember, "ensureProxy" | "closeProxy">;
  sessions?: FixSessionsRevoker;
  lang?(): "en" | "ar";
  log?(line: string): void;
  /** How long a join waits for the host (default 15 s). */
  joinWaitMs?: number;
};

/** The most members a room names (the marker's cap). */
const MEMBERS_MAX = 20;
const JOIN_WAIT_MS = 15_000;
const ZERO_ROOM = "0".repeat(32);
/** Length-checked constant-time string comparison (bearers, secrets). */
export function constantTimeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const titleOf = (ref: PrRef): string => {
  const t = `Fix · ${prRefKey(ref)}`;
  return t.length <= ROOM_TITLE_MAX ? t : `${t.slice(0, ROOM_TITLE_MAX - 1)}…`;
};

function parseList(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function snapshotOf(json: string): PrGhSnapshot | undefined {
  if (json === "") return undefined;
  try {
    return JSON.parse(json) as PrGhSnapshot;
  } catch {
    return undefined;
  }
}

const uniq = (logins: readonly string[]): string[] => [
  ...new Set(logins.map((l) => normalizeLogin(l))),
];

export function createFixRoomsService(deps: FixRoomsDeps): FixRoomsService {
  const { store, rooms } = deps;
  const lang = (): "en" | "ar" => deps.lang?.() ?? "en";
  const opening = new Set<string>();
  /** (team, login) pairs a setMembers call is removing and announcing itself. */
  const quiet = new Set<string>();
  const key = (conv: string, root: string): string => `${conv}/${root}`;
  const log = (line: string): void => deps.log?.(line);

  /** Joins waiting for an answer, by team. */
  const pending = new Map<
    string,
    {
      promise: Promise<FixJoinOutcome>;
      /** Takes the pending join: stops the timer, so nothing else can answer it. */
      claim(): void;
      settle(r: FixJoinOutcome): void;
    }
  >();
  const needsUpdate = new Set<string>();
  /** Jarvis's own bearers for member-side rooms (random per run, never stored or sent out). */
  const internal = new Map<string, { team: string; as: "view" | "user" }>();
  const internalFor = (team: string, as: "view" | "user"): string => {
    for (const [bearer, v] of internal) if (v.team === team && v.as === as) return bearer;
    const bearer = randomBytes(32).toString("hex");
    internal.set(bearer, { team, as });
    return bearer;
  };

  /** Their room, as the member side: never a room we host. */
  const memberRoom = (team: string): FixRoomRow | undefined => {
    const r = store.fixRoom(team);
    return r !== undefined && !r.hosted ? r : undefined;
  };

  /** The proxy of a host stays while another joined fix room or project room still uses it. */
  async function releaseProxy(host: string, except: string): Promise<void> {
    if (deps.member === undefined) return;
    const used =
      store
        .fixRooms()
        .some(
          (r) => !r.hosted && r.state === "joined" && r.team !== except && r.hostLogin === host,
        ) || store.remoteRooms().some((r) => normalizeLogin(r.hostLogin) === host);
    if (!used) await deps.member.closeProxy(host).catch(() => undefined);
  }

  /** Our access to a member-side room is gone: the join row, every local session, the proxy. The
   *  room row and the thread markers stay, so what was read stays readable. */
  async function revoke(room: FixRoomRow, state: "denied" | "closed"): Promise<void> {
    store.putFixRoom({ ...room, state });
    store.deleteFixRoomJoin(room.team);
    try {
      await deps.sessions?.disconnectAll(room.team);
    } catch (e) {
      log(`fix rooms: disconnect: ${e instanceof Error ? e.message : "error"}`);
    }
    await releaseProxy(room.hostLogin, room.team);
    deps.push?.({ conv: room.conv });
  }

  const hostedRoom = (team: string): FixRoomRow | undefined => {
    const r = store.fixRoom(team);
    return r?.hosted === true ? r : undefined;
  };

  /** Why a login can or cannot be chosen: a contact, active, agent-chat or better on the project,
   *  and a member of the PR thread's conversation. */
  function roleOf(
    login: string,
    projectKey: string,
    conv: string,
  ): FixMemberOption["role"] | "no-contact" {
    const contact: Contact | undefined = store.contact(login);
    if (contact === undefined || contact.state !== "active") return "no-contact";
    if (!(store.conversation(conv)?.members ?? []).includes(login)) return "not-in-chat";
    return decide(roleFor(contact, projectKey), "join-room") === "allow"
      ? "ok"
      : "needs-agent-chat";
  }

  const mayJoinProject = (login: string, projectKey: string): boolean => {
    const contact = store.contact(login);
    return (
      contact !== undefined &&
      contact.state === "active" &&
      decide(roleFor(contact, projectKey), "join-room") === "allow"
    );
  };

  const qualifies = (logins: readonly string[], projectKey: string, conv: string): boolean =>
    logins.every((l) => roleOf(l, projectKey, conv) === "ok");

  function marker(m: RoomMarker): string {
    return formatRoomMarker(m, lang());
  }

  async function post(conv: string, root: string, text: string): Promise<void> {
    await deps.send({ conv, text, thread: root });
  }

  /** Marks logins as gone from a hosted room: the stored list, one `members` marker and a
   *  fix-denied each. Idempotent: only logins still in the room's last known list count. */
  async function afterRemoved(team: string, logins: readonly string[]): Promise<void> {
    const room = hostedRoom(team);
    if (room === undefined) return;
    const known = parseList(room.members);
    const gone = uniq(logins).filter((l) => known.includes(l));
    if (gone.length === 0) return;
    const members = known.filter((l) => !gone.includes(l));
    store.putFixRoom({ ...room, members: JSON.stringify(members) });
    deps.push?.({ conv: room.conv });
    if (room.state !== "open") return;
    for (const l of gone) {
      const mbox = store.contact(l)?.mbox;
      if (mbox !== undefined) deps.notifyFixDenied(mbox, team, "removed");
    }
    try {
      await post(
        room.conv,
        room.root,
        marker({ kind: "members", team, members, added: [], removed: gone }),
      );
    } catch (e) {
      log(`fix rooms: members marker: ${e instanceof Error ? e.message : "error"}`);
    }
  }

  // The role path: a downgrade, a block or a removed contact reached the rooms host's revoke.
  const unsubscribe = rooms.onFixRevoked((login, team) => {
    if (!quiet.has(`${team}\0${normalizeLogin(login)}`)) void afterRemoved(team, [login]);
  });

  async function defaults(
    conv: string,
    root: string,
    row: { author: string; gh: string },
    self: string,
  ): Promise<{ login: string; reason: FixMemberOption["reason"] }[]> {
    const out: { login: string; reason: FixMemberOption["reason"] }[] = [];
    const add = (raw: string, reason: FixMemberOption["reason"]): void => {
      const login = normalizeLogin(raw);
      if (login === self || out.some((o) => o.login === login)) return;
      if (store.contact(login) === undefined) return;
      out.push({ login, reason });
    };
    const snap = snapshotOf(row.gh);
    add(row.author !== "" ? row.author : (snap?.author ?? ""), "author");
    for (const r of snap?.reviewRequests ?? []) add(r, "reviewer");
    for (const m of store.chatThread(conv, root))
      if (m.deleted !== true) add(m.sender, "in-thread");
    for (const l of store.conversation(conv)?.members ?? []) add(l, "added");
    return out.filter((o) => o.login !== "");
  }

  return {
    async openOptions({ conv, root }) {
      const pr = store.prThread(conv, root);
      if (pr === undefined || pr.mode !== "tracking") return { error: "not-tracked" };
      const existing = store.fixRoomFor(conv, root);
      if (existing !== undefined && !existing.hosted) return { error: "exists" };
      const selfRaw = deps.self();
      if (selfRaw === undefined) throw new Error("Sign in to GitHub first");
      const self = normalizeLogin(selfRaw);
      const projectKey = existing?.projectKey ?? (await deps.projectKeyOf(pr.repo));
      if (projectKey === undefined) return { error: "no-project" };
      const current = existing === undefined ? [] : store.fixRoomMembers(existing.team);
      const list = await defaults(conv, root, pr, self);
      for (const l of current) {
        if (!list.some((o) => o.login === l)) list.push({ login: l, reason: "added" });
      }
      const members: FixMemberOption[] = [];
      for (const o of list) {
        const role = roleOf(o.login, projectKey, conv);
        if (role === "no-contact") continue;
        const wanted = existing === undefined ? o.reason !== "added" : current.includes(o.login);
        members.push({ ...o, role, checked: role === "ok" && wanted });
      }
      return { members };
    },

    async open({ conv, root, members }) {
      const k = key(conv, root);
      if (opening.has(k) || store.fixRoomFor(conv, root) !== undefined) return { error: "exists" };
      opening.add(k);
      try {
        const pr = store.prThread(conv, root);
        if (pr === undefined || pr.mode !== "tracking") return { error: "not-tracked" };
        const selfRaw = deps.self();
        if (selfRaw === undefined) return { error: "not-signed-in" };
        const self = normalizeLogin(selfRaw);
        const projectKey = await deps.projectKeyOf(pr.repo);
        if (projectKey === undefined) return { error: "no-project" };
        const chosen = uniq(members).filter((l) => l !== self);
        if (chosen.length > MEMBERS_MAX) return { error: "too-many-members" };
        if (!qualifies(chosen, projectKey, conv)) return { error: "members-changed" };
        const ref: PrRef = { repo: pr.repo, number: pr.number };
        const title = titleOf(ref);
        const base = { host: self, pr: prRefKey(ref), members: chosen, title };
        // A marker that cannot be formatted must fail before anything is created.
        try {
          marker({ kind: "open", ...base, team: "j-000000000000", room: ZERO_ROOM });
        } catch {
          return { error: "invalid-room" };
        }
        const team = await rooms.ensureFixTeam({ projectKey, ref });
        let roomId: string | undefined;
        // Any failure from here on takes the whole team back, so a retry starts clean.
        const rollback = async (why: string): Promise<{ error: string }> => {
          await rooms.dropFixTeam(team, roomId).catch((e: unknown) => {
            log(`fix rooms: rollback: ${e instanceof Error ? e.message : "error"}`);
          });
          return { error: why };
        };
        try {
          const token = await rooms.fixUser(team);
          const port = rooms.port();
          if (port === undefined) return await rollback("rooms-off");
          const created = await deps.api.createRoom(`http://127.0.0.1:${port}/mcp`, token);
          if (created.kind !== "ok") return await rollback("no-room");
          roomId = created.value;
          // Everything above awaited: a downgrade may have landed.
          if (!qualifies(chosen, projectKey, conv)) return await rollback("members-changed");
          store.putFixRoom({
            team,
            projectKey,
            conv,
            root,
            repo: pr.repo,
            number: pr.number,
            roomId,
            hostLogin: self,
            hosted: true,
            author: normalizeLogin(pr.author !== "" ? pr.author : selfRaw),
            state: "open",
            members: JSON.stringify(chosen),
            tasks: "[]",
            confirmed: 0,
            total: 0,
            lastSeq: 0,
            createdAt: deps.now(),
          });
          await rooms.setFixMembers(team, chosen);
          await post(conv, root, marker({ kind: "open", ...base, team, room: roomId }));
        } catch (e) {
          log(`fix rooms: open: ${e instanceof Error ? e.message : "error"}`);
          return await rollback("open-failed");
        }
        deps.push?.({ conv });
        return { team };
      } finally {
        opening.delete(k);
      }
    },

    async setMembers({ team, members }) {
      const room = hostedRoom(team);
      if (room === undefined) throw new Error("Only the host changes the members");
      if (room.state !== "open") throw new Error("The room is closed");
      const self = deps.self() === undefined ? "" : normalizeLogin(deps.self() as string);
      const next = uniq(members).filter((l) => l !== self);
      if (next.length > MEMBERS_MAX) throw new Error("Too many members");
      const before = store.fixRoomMembers(team);
      const added = next.filter((l) => !before.includes(l));
      const removed = before.filter((l) => !next.includes(l));
      if (added.length === 0 && removed.length === 0) return;
      if (!qualifies(added, room.projectKey, room.conv)) throw new Error("members-changed");
      const text = marker({ kind: "members", team, members: next, added, removed });
      // This call announces its own removals: the revoke listener skips them meanwhile.
      for (const l of removed) quiet.add(`${team}\0${l}`);
      try {
        await rooms.setFixMembers(team, next);
      } finally {
        for (const l of removed) quiet.delete(`${team}\0${l}`);
      }
      const now = hostedRoom(team);
      if (now !== undefined) {
        const kept = parseList(now.members).filter((l) => !removed.includes(l));
        store.putFixRoom({ ...now, members: JSON.stringify(uniq([...kept, ...added])) });
      }
      deps.push?.({ conv: room.conv });
      for (const l of removed) {
        const mbox = store.contact(l)?.mbox;
        if (mbox !== undefined) deps.notifyFixDenied(mbox, team, "removed");
      }
      await post(room.conv, room.root, text);
    },

    viewFor(conv, root) {
      const r = store.fixRoomFor(conv, root);
      if (r === undefined) return undefined;
      const own = r.hosted ? "host" : "member";
      return {
        ...(r.hosted || r.projectKey !== "" ? {} : { noCheckout: true as const }),
        ...(needsUpdate.has(r.team) ? { needsUpdate: true as const } : {}),
        team: r.team,
        title: titleOf(r),
        host: r.hostLogin,
        hosted: r.hosted,
        state: r.state,
        confirmed: r.confirmed,
        total: r.total,
        members: r.hosted ? store.fixRoomMembers(r.team) : parseList(r.members),
        agents: store
          .fixSessions(r.team)
          .filter((s) => s.side === own)
          .map((s) => ({ sessionId: s.sessionId, label: s.memberName, state: s.state })),
      };
    },

    onPrStatus(conv, root, status) {
      if (status !== "merged" && status !== "closed") return;
      const room = store.fixRoomFor(conv, root);
      if (room === undefined || !room.hosted || room.state !== "open") return;
      // Closed first: nobody joins while the server call is pending.
      store.putFixRoom({ ...room, state: "closed" });
      deps.push?.({ conv });
      void (async () => {
        try {
          await rooms.closeFixRoom(room.team, room.roomId);
        } catch (e) {
          log(`fix rooms: close: ${e instanceof Error ? e.message : "error"}`);
        }
        try {
          await post(conv, root, marker({ kind: "closed", team: room.team, reason: status }));
        } catch (e) {
          log(`fix rooms: closed marker: ${e instanceof Error ? e.message : "error"}`);
        }
      })();
    },

    async onRoleChanged(login, projectKey) {
      const key = normalizeLogin(login);
      for (const r of store.fixRooms()) {
        if (!r.hosted || r.projectKey !== projectKey || r.state !== "open") continue;
        const chosen = store.fixRoomMembers(r.team);
        if (!chosen.includes(key) && !parseList(r.members).includes(key)) continue;
        if (mayJoinProject(key, projectKey)) continue;
        await rooms.setFixMembers(
          r.team,
          chosen.filter((l) => l !== key),
        );
        await afterRemoved(r.team, [key]);
      }
    },

    async offer({ conv, root, host, marker: m }) {
      const self = deps.self();
      if (self === undefined) return;
      const me = normalizeLogin(self);
      const hostLogin = normalizeLogin(host);
      if (hostLogin === me || normalizeLogin(m.host) !== hostLogin) return;
      if (!m.members.map((l) => normalizeLogin(l)).includes(me)) return;
      if (store.fixRoom(m.team) !== undefined || store.fixRoomFor(conv, root) !== undefined) return;
      const pr = /^(.+)#(\d+)$/.exec(m.pr);
      if (pr === null) return;
      const repo = pr[1] as string;
      const projectKey = (await deps.projectKeyOf(repo)) ?? "";
      // Everything above awaited: the same marker may have been offered twice.
      if (store.fixRoom(m.team) !== undefined || store.fixRoomFor(conv, root) !== undefined) return;
      store.putFixRoom({
        team: m.team,
        projectKey,
        conv,
        root,
        repo,
        number: Number(pr[2]),
        roomId: m.room,
        hostLogin,
        hosted: false,
        author: hostLogin,
        state: "offered",
        members: JSON.stringify(uniq(m.members)),
        tasks: "[]",
        confirmed: 0,
        total: 0,
        lastSeq: 0,
        createdAt: deps.now(),
      });
      deps.push?.({ conv });
    },

    join({ team }) {
      const room = memberRoom(team);
      if (room === undefined || (room.state !== "offered" && room.state !== "joined")) {
        return Promise.resolve({ ok: false, reason: "closed" });
      }
      const waiting = pending.get(team);
      if (waiting !== undefined) return waiting.promise;
      const host = store.contact(room.hostLogin);
      const request = deps.requestFixJoin;
      if (host === undefined || host.state !== "active" || request === undefined) {
        return Promise.resolve({ ok: false, reason: "host-offline" });
      }
      let settle: (r: FixJoinOutcome) => void = () => undefined;
      let claim: () => void = () => undefined;
      const promise = new Promise<FixJoinOutcome>((resolve) => {
        const timer = setTimeout(() => {
          needsUpdate.add(team);
          deps.push?.({ conv: room.conv });
          settle({ ok: false, reason: "no-answer" });
        }, deps.joinWaitMs ?? JOIN_WAIT_MS);
        claim = () => {
          clearTimeout(timer);
          if (pending.get(team)?.promise === promise) pending.delete(team);
        };
        settle = (r) => {
          claim();
          resolve(r);
        };
      });
      pending.set(team, { promise, claim, settle });
      needsUpdate.delete(team);
      request(host.mbox, team).catch(() => settle({ ok: false, reason: "host-offline" }));
      return promise;
    },

    decline({ team }) {
      const room = memberRoom(team);
      if (room === undefined || room.state !== "offered") return;
      store.putFixRoom({ ...room, state: "declined" });
      // A join still waiting is over: a late answer finds nothing pending.
      pending.get(team)?.settle({ ok: false, reason: "closed" });
      deps.push?.({ conv: room.conv });
    },

    onFixReply(contact, msg) {
      const room = memberRoom(msg.team);
      // Only the room's own host may speak for it.
      if (room === undefined || normalizeLogin(contact.login) !== room.hostLogin) return;
      const waiting = pending.get(msg.team);
      if (msg.t === "fix-joined") {
        if (waiting === undefined) return;
        const me = deps.self();
        const [agent, user] = msg.members;
        if (
          me === undefined ||
          msg.members.length > 2 ||
          agent?.name !== memberName(normalizeLogin(me), "agent") ||
          (user !== undefined && user.name !== memberName(normalizeLogin(me), "user"))
        ) {
          return waiting.settle({ ok: false, reason: "not-member" });
        }
        // Claimed before anything awaits: a replay or the timer finds nothing pending.
        waiting.claim();
        needsUpdate.delete(msg.team);
        store.putFixRoomJoin({
          team: msg.team,
          hostLogin: room.hostLogin,
          agentToken: agent.token,
          userToken: user?.token ?? "",
          joinedAt: deps.now(),
        });
        store.putFixRoom({ ...room, state: "joined" });
        deps.push?.({ conv: room.conv });
        void (async () => {
          try {
            await deps.member?.ensureProxy(room.hostLogin);
            waiting.settle({ ok: true });
          } catch (e) {
            log(`fix rooms: proxy: ${e instanceof Error ? e.message : "error"}`);
            // Back to the offer: state and answer agree, and no token stays behind.
            store.deleteFixRoomJoin(msg.team);
            const now = memberRoom(msg.team);
            if (now !== undefined && now.state === "joined") {
              store.putFixRoom({ ...now, state: "offered" });
            }
            deps.push?.({ conv: room.conv });
            waiting.settle({ ok: false, reason: "host-offline" });
          }
        })();
        return;
      }
      needsUpdate.delete(msg.team);
      if (waiting !== undefined) {
        waiting.settle({
          ok: false,
          reason: msg.reason === "removed" ? "not-member" : msg.reason,
        });
      }
      // A notice about a room we hold (or were offered) takes our access away.
      if (room.state !== "joined" && room.state !== "offered") return;
      // A refused first join (not-member, no-role) is only that answer; the offer stays.
      if (room.state === "offered" && (msg.reason === "not-member" || msg.reason === "no-role")) {
        return;
      }
      revoke(room, msg.reason === "closed" ? "closed" : "denied").catch((e: unknown) => {
        log(`fix rooms: revoke: ${e instanceof Error ? e.message : "error"}`);
      });
    },

    async restore() {
      for (const r of store.fixRooms()) {
        if (r.hosted || r.state !== "joined" || store.fixRoomJoin(r.team) === undefined) continue;
        const projectKey = (await deps.projectKeyOf(r.repo)) ?? "";
        if (projectKey !== r.projectKey) store.putFixRoom({ ...r, projectKey });
        try {
          await deps.member?.ensureProxy(r.hostLogin);
        } catch (e) {
          log(`fix rooms: restore: ${e instanceof Error ? e.message : "error"}`);
        }
      }
    },

    async fixEndpoint(team, as) {
      const room = store.fixRoom(team);
      if (room === undefined) return undefined;
      if (room.hosted) {
        const port = rooms.port();
        if (port === undefined || room.state === "closed") return undefined;
        const bearer = as === "view" ? await rooms.fixViewer(team) : await rooms.fixUser(team);
        return { url: `http://127.0.0.1:${port}/mcp`, bearer };
      }
      const join = store.fixRoomJoin(team);
      if (room.state !== "joined" || join === undefined || deps.member === undefined) {
        return undefined;
      }
      if ((as === "view" ? join.agentToken : join.userToken) === "") return undefined;
      const proxy = await deps.member.ensureProxy(room.hostLogin);
      return { url: proxy.url, bearer: internalFor(team, as) };
    },

    sessionBearer(hostLogin, bearer) {
      if (bearer === undefined) return undefined;
      let own: { team: string; as: "view" | "user" } | undefined;
      for (const [b, v] of internal) if (constantTimeEqual(b, bearer)) own = v;
      if (own === undefined) {
        // A real fix token sent straight to the proxy is never accepted.
        for (const r of store.fixRooms()) {
          const j = r.hosted ? undefined : store.fixRoomJoin(r.team);
          if (
            j !== undefined &&
            (constantTimeEqual(j.agentToken, bearer) || constantTimeEqual(j.userToken, bearer))
          ) {
            return { refuse: true };
          }
        }
        return deps.sessions?.sessionBearer?.(hostLogin, bearer);
      }
      const room = store.fixRoom(own.team);
      const join = store.fixRoomJoin(own.team);
      const token = own.as === "view" ? join?.agentToken : join?.userToken;
      if (
        room === undefined ||
        room.hosted ||
        room.state !== "joined" ||
        normalizeLogin(room.hostLogin) !== normalizeLogin(hostLogin) ||
        token === undefined ||
        token === ""
      ) {
        return { refuse: true };
      }
      return { token };
    },

    close() {
      unsubscribe();
      for (const w of [...pending.values()]) w.settle({ ok: false, reason: "host-offline" });
    },
  };
}
