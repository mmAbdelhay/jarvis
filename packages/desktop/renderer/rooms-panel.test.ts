// @vitest-environment jsdom
import type { Contact } from "@jarvis/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoomMessagesResult, RoomsUpdate } from "../src/core/rooms-remote.js";
import { displayName, renderRoomsPanel } from "./rooms-panel.js";

type Api = Parameters<typeof renderRoomsPanel>[1];

const KEY = "github.com/acme/jarvis";
const R1 = "1".repeat(32);
const R2 = "2".repeat(32);
const iso = (ms: number) => new Date(ms).toISOString();

function update(over: Partial<RoomsUpdate["rooms"][number]> = {}): RoomsUpdate {
  return {
    rooms: [
      {
        project: "jarvis",
        key: KEY,
        hosted: {
          team: "j-0123456789ab",
          members: ["host.user", "host.claude", "gaber-agent"],
          rooms: [
            {
              id: R1,
              title: "design-sync",
              opened: iso(0),
              closed: null,
              lastActivity: iso(Date.now() - 120_000),
              lastSeq: 2,
            },
          ],
        },
        remote: [
          {
            host: "gaber",
            team: "j-ba9876543210",
            status: "ready",
            restartAgents: false,
            rooms: [
              { id: R2, title: "api-review", lastActivity: iso(0), lastSeq: 1, closed: false },
            ],
            me: "me-user",
          },
        ],
        ...over,
      },
    ],
  };
}

const contact = (login: string): Contact => ({
  login,
  displayLogin: login,
  fp: "SHA256:x",
  mbox: "a".repeat(32),
  state: "active",
  roles: {},
  addedAt: 1,
});

function makeApi(initial: RoomsUpdate = update()) {
  let push: ((u: RoomsUpdate) => void) | undefined;
  let pushCollab: ((u: unknown) => void) | undefined;
  const messages: RoomMessagesResult = {
    messages: [
      {
        seq: 1,
        from: "gaber-agent",
        text: "pushed the migration",
        at: Date.UTC(2026, 0, 1, 10, 2),
      },
      { seq: 2, from: "host.user", text: "looks good", at: Date.UTC(2026, 0, 1, 10, 3) },
    ],
    people: [{ name: "gaber-agent", login: "Gaber", kind: "agent" }],
    stale: false,
    status: "ready",
  };
  const api = {
    roomsList: vi.fn(async () => initial),
    roomsMessages: vi.fn(
      async (_i: { projectKey: string; host?: string; roomId: string; since?: number }) => messages,
    ),
    roomsTasks: vi.fn(async (_i: { projectKey: string; host?: string; roomId: string }) => ({
      tasks: [
        {
          number: 1,
          status: "open" as const,
          blocked: false,
          priority: "normal" as const,
          title: "ship it",
          createdBy: "host.claude",
        },
      ],
      people: [],
      stale: false,
      status: "ready" as const,
    })),
    roomsPost: vi.fn(
      async (_i: { projectKey: string; host?: string; roomId: string; text: string }) => ({
        seq: 3,
      }),
    ),
    roomsCreate: vi.fn(async (_i: { projectKey: string; title: string }) => ({ roomId: R1 })),
    roomsJoin: vi.fn(async (_i: { projectKey: string; host: string }) => ({ ok: true as const })),
    roomsLeave: vi.fn(async (_i: { projectKey: string; host: string }) => undefined),
    collabContacts: vi.fn(async (): Promise<Contact[]> => [contact("gaber"), contact("sara")]),
    onRooms: vi.fn((cb: (u: RoomsUpdate) => void) => {
      push = cb;
    }),
    onCollab: vi.fn((cb: (u: unknown) => void) => {
      pushCollab = cb;
    }),
  };
  return {
    api: api as unknown as Api & typeof api,
    push: (u: RoomsUpdate) => push?.(u),
    pushCollab: (u: unknown) => pushCollab?.(u),
    messages,
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

let root: HTMLElement;
let dispose: (() => void) | undefined;
beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById("root") as HTMLElement;
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function mount(initial?: RoomsUpdate) {
  const h = makeApi(initial);
  dispose = renderRoomsPanel(root, h.api);
  await flush();
  return h;
}

const byText = (tag: string, text: string): HTMLElement => {
  const found = [...root.querySelectorAll<HTMLElement>(tag)].find((b) =>
    b.textContent?.includes(text),
  );
  if (!found) throw new Error(`no ${tag} ${text}`);
  return found;
};
const roomRow = (title: string) => byText(".rooms-room", title);
const composer = () => root.querySelector<HTMLTextAreaElement>(".rooms-post textarea");

describe("displayName", () => {
  it("shows me, and @login for a person or agent the daemon resolved", () => {
    const people = [
      { name: "gaber-user", login: "gaber", kind: "user" as const },
      { name: "sara-agent-1a2b3c", login: "Sara", kind: "agent" as const },
    ];
    expect(displayName("host.user", undefined)).toBe("me");
    expect(displayName("host.user", "gaber")).toBe("@gaber");
    expect(displayName("me-user", "gaber", "me-user")).toBe("me");
    expect(displayName("gaber-user", undefined, undefined, people)).toBe("@gaber");
    expect(displayName("sara-agent-1a2b3c", undefined, undefined, people)).toBe("@Sara (agent)");
    expect(displayName("host.claude", undefined)).toBe("host.claude");
  });

  it("names the host's person and agents after the host in a contact's room", () => {
    expect(displayName("host.user", "alice", "bob-user")).toBe("@alice");
    expect(displayName("host.claude", "alice", "bob-user")).toBe("@alice's agent");
    expect(displayName("host.codex-1a2b3c", "alice", "bob-user")).toBe("@alice's agent");
  });

  it("never guesses a person from a -user suffix", () => {
    expect(displayName("evil-user", undefined)).toBe("evil-user");
    expect(displayName("gaber-agent", undefined)).toBe("gaber-agent");
  });
});

describe("rooms panel list", () => {
  it("renders hosted and remote rooms per project, with Join/Leave and New room", async () => {
    const { api } = await mount();
    expect(root.textContent).toContain("Rooms");
    expect(root.querySelector("select")?.textContent).toContain(`jarvis — ${KEY}`);
    expect(root.textContent).toContain("Hosted by me");
    expect(roomRow("design-sync").textContent).toContain("3 members");
    expect(roomRow("design-sync").textContent).toContain("last msg 2m");
    expect(root.textContent).toContain("@gaber's rooms");
    expect(root.textContent).toContain("ready");
    expect(roomRow("api-review")).toBeTruthy();
    expect(byText("button", "Leave")).toBeTruthy();
    // Sara is an active contact not joined yet: a Join button for her.
    byText("button", "Join @sara's rooms").click();
    await flush();
    expect(api.roomsJoin).toHaveBeenCalledWith({ projectKey: KEY, host: "sara" });
    byText("button", "Leave").click();
    await flush();
    expect(api.roomsLeave).toHaveBeenCalledWith({ projectKey: KEY, host: "gaber" });
  });

  it("shows a Join button for a contact that arrives after mount", async () => {
    const h = makeApi();
    h.api.collabContacts.mockResolvedValueOnce([]);
    dispose = renderRoomsPanel(root, h.api);
    await flush();
    expect(root.textContent).not.toContain("Join @");
    // Collab became ready (a status push): the contacts are read again.
    h.api.collabContacts.mockResolvedValueOnce([contact("sara")]);
    h.pushCollab({ state: "signed-in", login: "me" });
    await flush();
    expect(byText("button", "Join @sara's rooms")).toBeTruthy();
    // A push that carries the list is used directly.
    h.pushCollab({ contacts: [contact("sara"), contact("omar")] });
    expect(byText("button", "Join @omar's rooms")).toBeTruthy();
  });

  it("says 1 member, not 1 members", async () => {
    const base = update();
    const hosted = base.rooms[0]?.hosted;
    if (hosted) hosted.members = ["host.user"];
    const h = await mount(base);
    expect(roomRow("design-sync").textContent).toContain("1 member ·");
    if (hosted) hosted.members = ["host.user", "bob-agent", "bob-user"];
    h.push(base);
    expect(roomRow("design-sync").textContent).toContain("3 members ·");
  });

  it.each([
    ["host-offline", "Host offline — showing saved history"],
    ["not-allowed", "You no longer have access to @gaber's rooms for this project"],
  ] as const)("shows the %s banner", async (status, text) => {
    const base = update();
    const entry = base.rooms[0];
    if (entry?.remote[0]) entry.remote[0].status = status;
    await mount(base);
    expect(root.textContent).toContain(text);
  });

  it("shows a restart hint and an empty state", async () => {
    const base = update();
    const entry = base.rooms[0];
    if (entry?.remote[0]) entry.remote[0].restartAgents = true;
    await mount(base);
    expect(root.textContent).toContain("restart");
    await mount({ rooms: [] });
    expect(root.textContent).toContain("No projects");
  });

  it("creates a titled room and opens it", async () => {
    const { api } = await mount();
    const input = root.querySelector<HTMLInputElement>(".rooms-create input");
    if (!input) throw new Error("no input");
    input.value = "  ";
    byText("button", "New room").click();
    await flush();
    expect(api.roomsCreate).not.toHaveBeenCalled();
    input.value = "standup";
    byText("button", "New room").click();
    await flush();
    expect(api.roomsCreate).toHaveBeenCalledWith({ projectKey: KEY, title: "standup" });
    expect(input.value).toBe("");
    expect(api.roomsMessages).toHaveBeenCalledWith({ projectKey: KEY, roomId: R1 });
  });

  it("renders hostile titles and text with textContent only, truncated in the list", async () => {
    const base = update();
    const hosted = base.rooms[0]?.hosted?.rooms[0];
    if (hosted) hosted.title = `<img src=x onerror=alert(1)>\u202e${"x".repeat(200)}`;
    const h = makeApi(base);
    h.messages.messages = [
      { seq: 1, from: "gaber-agent", text: `<b>bold</b>\u202eevil\n${"y".repeat(500)}`, at: 0 },
    ];
    dispose = renderRoomsPanel(root, h.api);
    await flush();
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector("b")).toBeNull();
    const row = root.querySelector(".rooms-room-title");
    expect(row?.textContent).not.toContain("\u202e");
    expect((row?.textContent ?? "").length).toBeLessThanOrEqual(60);
    roomRow("<img").click();
    await flush();
    const msg = root.querySelector(".rooms-message-text");
    expect(msg?.textContent).toContain("<b>bold</b>");
    expect(msg?.textContent).not.toContain("\u202e");
    expect(msg?.textContent).toContain("y".repeat(500));
  });
});

describe("rooms panel detail", () => {
  it("selecting a room loads its messages and tasks with display names", async () => {
    const { api } = await mount();
    roomRow("design-sync").click();
    await flush();
    expect(api.roomsMessages).toHaveBeenCalledWith({ projectKey: KEY, roomId: R1 });
    expect(api.roomsTasks).toHaveBeenCalledWith({ projectKey: KEY, roomId: R1 });
    const lines = [...root.querySelectorAll(".rooms-message")].map((m) => m.textContent);
    expect(lines[0]).toMatch(/^\[\d\d:\d\d\] @Gaber \(agent\): pushed the migration$/);
    expect(lines[1]).toMatch(/^\[\d\d:\d\d\] me: looks good$/);
    expect(root.textContent).not.toContain("ship it");
    byText("button", "Tasks (1)").click();
    expect(root.querySelector(".rooms-task")?.textContent).toBe("#1 [open] ship it");
    roomRow("api-review").click();
    await flush();
    expect(api.roomsMessages).toHaveBeenLastCalledWith({
      projectKey: KEY,
      host: "gaber",
      roomId: R2,
    });
    const remoteLines = [...root.querySelectorAll(".rooms-message")].map((m) => m.textContent);
    expect(remoteLines[1]).toContain("@gaber: looks good");
  });

  it("shows the offline banner for stale history in the detail view", async () => {
    const h = makeApi();
    h.api.roomsMessages.mockResolvedValue({
      messages: [],
      people: [],
      stale: true,
      status: "host-offline",
    });
    dispose = renderRoomsPanel(root, h.api);
    await flush();
    roomRow("api-review").click();
    await flush();
    expect(root.querySelector(".rooms-detail")?.textContent).toContain(
      "Host offline — showing saved history",
    );
  });

  it("Send posts as me and clears the box; an error shows inline and keeps the text", async () => {
    const { api } = await mount();
    roomRow("api-review").click();
    await flush();
    const box = composer();
    if (!box) throw new Error("no composer");
    box.value = "hello there";
    byText("button", "Send").click();
    await flush();
    expect(api.roomsPost).toHaveBeenCalledWith({
      projectKey: KEY,
      host: "gaber",
      roomId: R2,
      text: "hello there",
    });
    expect(box.value).toBe("");
    api.roomsPost.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'rooms:post': Error: The host is offline: the message was not sent",
      ),
    );
    box.value = "again";
    byText("button", "Send").click();
    await flush();
    expect(box.value).toBe("again");
    expect(root.querySelector(".rooms-post-error")?.textContent).toBe(
      "The host is offline: the message was not sent",
    );
    box.value = "x".repeat(8001);
    byText("button", "Send").click();
    await flush();
    expect(api.roomsPost).toHaveBeenCalledTimes(2);
    expect(root.querySelector(".rooms-post-error")?.textContent).toContain("8000");
  });

  it("a rooms:update push does not clobber the draft or its focus", async () => {
    const { push } = await mount();
    roomRow("design-sync").click();
    await flush();
    const box = composer();
    if (!box) throw new Error("no composer");
    box.focus();
    box.value = "half typed";
    push(update());
    await flush();
    expect(composer()).toBe(box);
    expect(box.value).toBe("half typed");
    expect(document.activeElement).toBe(box);
  });

  it("keeps a draft per room: switching rooms never carries text across", async () => {
    const { api } = await mount();
    roomRow("design-sync").click();
    await flush();
    const box = composer();
    if (!box) throw new Error("no composer");
    box.value = "for design";
    roomRow("api-review").click();
    await flush();
    expect(box.value).toBe("");
    byText("button", "Send").click();
    await flush();
    expect(api.roomsPost).not.toHaveBeenCalled();
    box.value = "for api";
    roomRow("design-sync").click();
    await flush();
    expect(box.value).toBe("for design");
    roomRow("api-review").click();
    await flush();
    expect(box.value).toBe("for api");
  });

  it("polls the selected room for new messages", async () => {
    vi.useFakeTimers();
    const { api } = await mount();
    roomRow("design-sync").click();
    await flush();
    api.roomsMessages.mockClear();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(api.roomsMessages).toHaveBeenCalledWith({ projectKey: KEY, roomId: R1, since: 2 });
  });
});
