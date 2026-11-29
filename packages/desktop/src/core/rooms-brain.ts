// The brain's view of rooms (A2 Task 4): adapts the rooms service and the contact store to the
// orchestrator's BrainRooms. The only role this can write is `agent-chat` (R-A2-3), through the
// same setRole path the Collaboration panel uses, so a revoke and a push follow as usual.

import {
  type BrainRooms,
  type BrainRoomsProject,
  type CollabProject,
  type Contact,
  ROLES,
  type Role,
} from "@jarvis/core";
import type { RoomsRemote } from "./rooms-remote.js";

export function createBrainRooms(deps: {
  rooms: Pick<RoomsRemote, "list" | "create" | "post">;
  projects: () => Promise<CollabProject[]>;
  contact: (login: string) => Contact | undefined;
  setRole: (input: { login: string; projectId: string; role: Role | null }) => Promise<void>;
}): BrainRooms {
  return {
    async list(): Promise<BrainRoomsProject[]> {
      const update = await deps.rooms.list();
      return update.rooms.map((entry) => ({
        project: entry.project,
        key: entry.key,
        ...(entry.hosted === undefined
          ? {}
          : {
              hosted: {
                members: entry.hosted.members.length,
                rooms: entry.hosted.rooms.map((r) => ({
                  id: r.id,
                  title: r.title,
                  closed: r.closed !== null,
                })),
              },
            }),
        remote: entry.remote.map((g) => ({
          host: g.host,
          status: g.status,
          rooms: (g.rooms ?? []).map((r) => ({ id: r.id, title: r.title, closed: r.closed })),
        })),
      }));
    },
    async projectKey(project) {
      return (await deps.projects()).find((p) => p.name === project)?.key;
    },
    create: (input) => deps.rooms.create(input),
    contact(login) {
      const c = deps.contact(login);
      return c === undefined
        ? undefined
        : { displayLogin: c.displayLogin, state: c.state, roles: c.roles };
    },
    // I3: the role is read here, at the moment of writing (a confirmation can wait a minute, and
    // the panel may have changed it meanwhile), and nothing awaits between the read and the
    // write, which setRole makes synchronously. A role at or above agent-chat is never lowered.
    async grantAgentChat({ login, projectKey }) {
      const c = deps.contact(login);
      if (c === undefined) return "not-contact";
      if (c.state !== "active") return "not-active";
      const current = Object.hasOwn(c.roles, projectKey) ? c.roles[projectKey] : undefined;
      if (current !== undefined && ROLES.indexOf(current) >= ROLES.indexOf("agent-chat")) {
        return "already";
      }
      await deps.setRole({ login, projectId: projectKey, role: "agent-chat" });
      return "granted";
    },
    async post(input) {
      await deps.rooms.post(input);
    },
  };
}

/** The orchestrator is built long before the rooms service; this forwards once bound. */
export function lateBrainRooms(get: () => BrainRooms | undefined): BrainRooms {
  const bound = (): BrainRooms => {
    const rooms = get();
    if (rooms === undefined) throw new Error("Rooms aren't ready yet");
    return rooms;
  };
  return {
    available: () => get() !== undefined,
    list: async () => bound().list(),
    projectKey: async (project) => bound().projectKey(project),
    create: async (input) => bound().create(input),
    contact: (login) => get()?.contact(login),
    grantAgentChat: async (input) => bound().grantAgentChat(input),
    post: async (input) => bound().post(input),
  };
}
