import type { Contact } from "@jarvis/core";
import { describe, expect, it, vi } from "vitest";
import { createBrainRooms, lateBrainRooms } from "./rooms-brain.js";

const KEY = "github.com/me/acme";
const ROOM = "a".repeat(32);

function deps() {
  const contact: Contact = {
    login: "gaber",
    displayLogin: "Gaber",
    fp: "SHA256:x",
    mbox: "m",
    state: "active",
    roles: { [KEY]: "chat" },
    addedAt: 1,
  };
  return {
    rooms: {
      list: vi.fn(async () => ({
        rooms: [
          {
            project: "acme",
            key: KEY,
            hosted: {
              team: "t",
              members: ["host.user", "a", "b"],
              rooms: [
                {
                  id: ROOM,
                  opened: "x",
                  closed: "2025-01-01",
                  lastActivity: "x",
                  lastSeq: 1,
                  title: "Old",
                },
              ],
            },
            remote: [
              {
                host: "gaber",
                team: "t2",
                status: "host-offline" as const,
                restartAgents: false,
                rooms: [
                  { id: ROOM, title: "Theirs", lastActivity: "x", lastSeq: 1, closed: false },
                ],
              },
            ],
          },
          { project: "nokey", key: "", remote: [] },
        ],
      })),
      create: vi.fn(async () => ({ roomId: ROOM })),
      post: vi.fn(async () => ({ seq: 4 })),
    },
    projects: async () => [{ name: "acme", key: KEY }, { name: "plain" }],
    contact: vi.fn((login: string) => (login === "gaber" ? contact : undefined)),
    setRole: vi.fn(async () => {}),
  };
}

describe("rooms-brain", () => {
  it("maps the rooms list to the brain's summary", async () => {
    const brain = createBrainRooms(deps());
    const list = await brain.list();
    expect(list[0]).toEqual({
      project: "acme",
      key: KEY,
      hosted: { members: 3, rooms: [{ id: ROOM, title: "Old", closed: true }] },
      remote: [
        {
          host: "gaber",
          status: "host-offline",
          rooms: [{ id: ROOM, title: "Theirs", closed: false }],
        },
      ],
    });
  });

  it("resolves a project's key by name", async () => {
    const brain = createBrainRooms(deps());
    expect(await brain.projectKey("acme")).toBe(KEY);
    expect(await brain.projectKey("plain")).toBeUndefined();
    expect(await brain.projectKey("nope")).toBeUndefined();
  });

  it("grantAgentChat writes exactly agent-chat through setRole", async () => {
    const d = deps();
    expect(await createBrainRooms(d).grantAgentChat({ login: "gaber", projectKey: KEY })).toBe(
      "granted",
    );
    expect(d.setRole).toHaveBeenCalledWith({ login: "gaber", projectId: KEY, role: "agent-chat" });
  });

  it("grantAgentChat reads the role when it writes: a role raised meanwhile is never lowered", async () => {
    const d = deps();
    const brain = createBrainRooms(d);
    // Asked while the role was chat; the panel raised it to live-edit before the yes.
    const before = brain.contact("gaber");
    expect(before?.roles[KEY]).toBe("chat");
    (d.contact("gaber") as Contact).roles[KEY] = "live-edit";
    expect(await brain.grantAgentChat({ login: "gaber", projectKey: KEY })).toBe("already");
    (d.contact("gaber") as Contact).roles[KEY] = "agent-chat";
    expect(await brain.grantAgentChat({ login: "gaber", projectKey: KEY })).toBe("already");
    // Removed or blocked meanwhile: nothing is written.
    (d.contact("gaber") as Contact).state = "blocked";
    expect(await brain.grantAgentChat({ login: "gaber", projectKey: KEY })).toBe("not-active");
    expect(await brain.grantAgentChat({ login: "nobody", projectKey: KEY })).toBe("not-contact");
    expect(d.setRole).not.toHaveBeenCalled();
  });

  it("contact exposes only the state, display login and roles", () => {
    const brain = createBrainRooms(deps());
    expect(brain.contact("gaber")).toEqual({
      displayLogin: "Gaber",
      state: "active",
      roles: { [KEY]: "chat" },
    });
    expect(brain.contact("x")).toBeUndefined();
  });

  it("create and post go to the rooms service", async () => {
    const d = deps();
    const brain = createBrainRooms(d);
    expect(await brain.create({ projectKey: KEY, title: "T" })).toEqual({ roomId: ROOM });
    await brain.post({ projectKey: KEY, host: "gaber", roomId: ROOM, text: "hi" });
    expect(d.rooms.post).toHaveBeenCalledWith({
      projectKey: KEY,
      host: "gaber",
      roomId: ROOM,
      text: "hi",
    });
  });

  it("lateBrainRooms refuses until bound, then forwards", async () => {
    let bound: ReturnType<typeof createBrainRooms> | undefined;
    const late = lateBrainRooms(() => bound);
    await expect(late.list()).rejects.toThrow("Rooms aren't ready yet");
    expect(late.available?.()).toBe(false);
    expect(late.contact("gaber")).toBeUndefined();
    bound = createBrainRooms(deps());
    expect(late.available?.()).toBe(true);
    expect(await late.projectKey("acme")).toBe(KEY);
    expect(late.contact("gaber")?.state).toBe("active");
  });
});
