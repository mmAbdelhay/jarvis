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
import type { CollabStore, FixRoomRow, FixSessionRow } from "@jarvis/platform";
import { ROOM_TITLE_MAX, type RoomsApi } from "./rooms-api.js";
import type { RoomsHost } from "./rooms-host.js";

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
  lang?(): "en" | "ar";
  log?(line: string): void;
};

/** The most members a room names (the marker's cap). */
const MEMBERS_MAX = 20;
const ZERO_ROOM = "0".repeat(32);
const titleOf = (ref: PrRef): string => {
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

    close: unsubscribe,
  };
}
