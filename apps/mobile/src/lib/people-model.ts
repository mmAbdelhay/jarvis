// The People tab's list (Phone-People.dc.html), kept out of app/(tabs)/people.tsx so it is
// unit testable: Direct (contacts and 1:1 chats), Groups (group chats) and Rooms, filtered by
// one search box. Everything here is already-cleaned store data; this only arranges it.

import type { Contact } from "@jarvis/core";
import type { ChatSummary } from "./chat-store";
import { isOnline } from "./collab-ui";
import type { IncomingRequest, Presence } from "./collab-store";
import type { ProjectRooms, RoomStatus } from "./rooms-store";

export type DirectRow = {
  login: string;
  displayLogin: string;
  name?: string;
  online: boolean;
  /** Projects this person hosts rooms in that this laptop joined. */
  projects: string[];
  /** Waiting for them to approve the connection. */
  pending: boolean;
  conv?: string;
  last?: { text: string; at: number; mine: boolean };
  unread: number;
};

export type GroupRow = {
  conv: string;
  title?: string;
  members: string[];
  last?: { from: string; text: string; at: number };
  unread: number;
};

export type RoomRow = {
  projectKey: string;
  project: string;
  roomId: string;
  title: string;
  /** undefined: hosted by this laptop. */
  host?: string;
  status: RoomStatus;
  closed: boolean;
};

export type PeopleSections = { direct: DirectRow[]; groups: GroupRow[]; rooms: RoomRow[] };

const lower = (s: string) => s.toLowerCase();

function matches(query: string, ...fields: (string | undefined)[]): boolean {
  if (query === "") return true;
  return fields.some((f) => f !== undefined && lower(f).includes(query));
}

export function peopleSections(input: {
  contacts: readonly Contact[];
  presence: Presence;
  conversations: readonly ChatSummary[];
  rooms: readonly ProjectRooms[];
  self?: string;
  query?: string;
}): PeopleSections {
  const query = lower((input.query ?? "").trim().replace(/^@/, ""));
  const self = input.self === undefined ? undefined : lower(input.self);

  const projectsOf = new Map<string, string[]>();
  for (const p of input.rooms) {
    for (const r of p.remote) {
      const key = lower(r.host);
      const list = projectsOf.get(key) ?? [];
      if (!list.includes(p.project)) list.push(p.project);
      projectsOf.set(key, list);
    }
  }

  const directConv = new Map<string, ChatSummary>();
  for (const c of input.conversations) {
    if (c.kind !== "direct") continue;
    const other = c.members.find((m) => lower(m) !== self);
    if (other !== undefined) directConv.set(lower(other), c);
  }

  const direct: DirectRow[] = [];
  const seen = new Set<string>();
  for (const c of input.contacts) {
    if (c.state !== "active" && c.state !== "pending-outgoing") continue;
    const key = lower(c.login);
    seen.add(key);
    const conv = directConv.get(key);
    direct.push({
      login: c.login,
      displayLogin: c.displayLogin,
      ...(c.name === undefined ? {} : { name: c.name }),
      online: isOnline(input.presence, c.login),
      projects: projectsOf.get(key) ?? [],
      pending: c.state === "pending-outgoing",
      ...(conv === undefined ? {} : { conv: conv.id }),
      ...(conv?.last === undefined
        ? {}
        : {
            last: {
              text: conv.last.text,
              at: conv.last.at,
              mine: self !== undefined && lower(conv.last.from) === self,
            },
          }),
      unread: Math.max(0, (conv?.unread ?? 0) - (conv?.threadUnread ?? 0)),
    });
  }
  // A 1:1 with someone no longer in the contact list still shows (offline).
  for (const [key, conv] of directConv) {
    if (seen.has(key)) continue;
    const login = conv.members.find((m) => lower(m) === key) ?? key;
    direct.push({
      login,
      displayLogin: login,
      online: false,
      projects: [],
      pending: false,
      conv: conv.id,
      ...(conv.last === undefined
        ? {}
        : {
            last: {
              text: conv.last.text,
              at: conv.last.at,
              mine: self !== undefined && lower(conv.last.from) === self,
            },
          }),
      unread: Math.max(0, conv.unread - conv.threadUnread),
    });
  }
  direct.sort(
    (a, b) =>
      (b.last?.at ?? 0) - (a.last?.at ?? 0) ||
      Number(b.online) - Number(a.online) ||
      a.displayLogin.localeCompare(b.displayLogin),
  );

  const groups: GroupRow[] = input.conversations
    .filter((c) => c.kind === "group")
    .map((c) => ({
      conv: c.id,
      ...(c.title === undefined ? {} : { title: c.title }),
      members: c.members.filter((m) => lower(m) !== self),
      ...(c.last === undefined ? {} : { last: c.last }),
      unread: Math.max(0, c.unread - c.threadUnread),
    }))
    .sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0));

  const rooms: RoomRow[] = [];
  for (const p of input.rooms) {
    for (const r of p.hosted?.rooms ?? []) {
      rooms.push({
        projectKey: p.key,
        project: p.project,
        roomId: r.id,
        title: r.title,
        status: "ready",
        closed: r.closed,
      });
    }
    for (const g of p.remote) {
      for (const r of g.rooms) {
        rooms.push({
          projectKey: p.key,
          project: p.project,
          roomId: r.id,
          title: r.title,
          host: g.host,
          status: g.status,
          closed: r.closed,
        });
      }
    }
  }

  return {
    direct: direct.filter((d) =>
      matches(query, d.login, d.displayLogin, d.name, ...d.projects, d.last?.text),
    ),
    groups: groups.filter((g) => matches(query, g.title, ...g.members)),
    rooms: rooms.filter((r) => matches(query, r.title, r.project, r.host)),
  };
}

/** The People list's state: who is signed in decides what it can show. */
export type PeopleEmpty = "signed-out" | "no-contacts" | undefined;

export function peopleEmpty(input: {
  signedIn: boolean | undefined;
  contacts: readonly Contact[];
  requests: readonly IncomingRequest[];
  conversations: readonly ChatSummary[];
  rooms: readonly ProjectRooms[];
}): PeopleEmpty {
  if (input.signedIn === false) return "signed-out";
  if (input.signedIn === undefined) return undefined;
  const anyone =
    input.contacts.some((c) => c.state === "active" || c.state === "pending-outgoing") ||
    input.conversations.length > 0 ||
    input.rooms.some(
      (p) => (p.hosted?.rooms.length ?? 0) > 0 || p.remote.some((g) => g.rooms.length > 0),
    );
  return anyone || input.requests.length > 0 ? undefined : "no-contacts";
}
