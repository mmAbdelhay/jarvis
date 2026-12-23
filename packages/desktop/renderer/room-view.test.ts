// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { roomSummary } from "./room-summary.js";
import { showView } from "./views.js";
import {
  type RoomApi,
  candidatesOf,
  fixRoomHeader,
  groupTasks,
  installRoomView,
  mountRoomView,
  pathsIn,
  showRoom,
  whoIs,
} from "./room-view.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 15; i++) await Promise.resolve();
};

const contact = (login: string) => ({
  login,
  displayLogin: login,
  fp: "x",
  mbox: "m",
  state: "active" as const,
  roles: {},
  addedAt: 1,
});

const hosted = (rooms: Array<{ id: string; title: string; lastSeq?: number }>) => ({
  team: "t",
  members: ["host.user", "host.claude"],
  rooms: rooms.map((r) => ({
    id: r.id,
    title: r.title,
    opened: "",
    closed: null,
    lastActivity: new Date().toISOString(),
    lastSeq: r.lastSeq ?? 0,
  })),
});

const entry = (over: Record<string, unknown> = {}) => ({
  project: "shared",
  key: "github.com/o/shared",
  remote: [],
  ...over,
});

const task = (n: number, status: string, over: Record<string, unknown> = {}) => ({
  number: n,
  status,
  blocked: false,
  priority: "normal" as const,
  title: `task ${n}`,
  createdBy: "host.user",
  ...over,
});

function build(over: Record<string, unknown> = {}) {
  const handlers: { rooms?: (u: unknown) => void; collab?: (u: unknown) => void } = {};
  const api = {
    roomsList: vi.fn(async () => ({
      rooms: [entry({ hosted: hosted([{ id: "r1", title: "Auth refactor", lastSeq: 2 }]) })],
    })),
    roomsMessages: vi.fn(async () => ({
      messages: [
        { seq: 1, from: "host.user", text: "kicking off", at: 1_000 },
        { seq: 2, from: "host.claude", text: "edited src/auth/login.ts and docs/a.md", at: 2_000 },
      ],
      people: [],
      stale: false,
      status: "ready" as const,
    })),
    roomsTasks: vi.fn(async () => ({
      tasks: [task(1, "done"), task(2, "claimed", { holder: "host.claude" }), task(3, "open")],
      people: [],
      stale: false,
      status: "ready" as const,
    })),
    roomsPost: vi.fn(async () => ({ seq: 3 })),
    roomsCreate: vi.fn(async () => ({ roomId: "new" })),
    roomsJoin: vi.fn(async () => ({ ok: true as const })),
    roomsLeave: vi.fn(async () => undefined),
    collabStatus: vi.fn(async () => ({
      state: "signed-in",
      login: "carol",
      avatarUrl: "",
      fp: "f",
      keyPublished: true,
      rendezvous: "ok",
    })),
    collabContacts: vi.fn(async () => [contact("alice")]),
    collabPresence: vi.fn(async () => ({ alice: "online" })),
    collabProjects: vi.fn(async () => [
      { name: "shared", key: "github.com/o/shared" },
      { name: "local", key: undefined },
    ]),
    onRooms: vi.fn((cb: (u: unknown) => void) => {
      handlers.rooms = cb;
    }),
    onCollab: vi.fn((cb: (u: unknown) => void) => {
      handlers.collab = cb;
    }),
    ...over,
  };
  return { api: api as unknown as RoomApi & typeof api, handlers };
}

let host: HTMLElement;
beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  document.body.innerHTML = '<div id="workspace-room" hidden></div>';
  host = document.getElementById("workspace-room") as HTMLElement;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("pure helpers", () => {
  it("filters candidates by hosted and joined rooms", () => {
    const e = entry({
      hosted: hosted([{ id: "a", title: "A" }]),
      remote: [
        {
          host: "alice",
          team: "t",
          status: "ready",
          restartAgents: false,
          rooms: [{ id: "b", title: "B", lastActivity: "", lastSeq: 4, closed: false }],
        },
      ],
    });
    expect(candidatesOf(e as never).map((c) => [c.host, c.roomId])).toEqual([
      [undefined, "a"],
      ["alice", "b"],
    ]);
    expect(candidatesOf(undefined)).toEqual([]);
  });

  it("groups tasks into doing, to do and done", () => {
    const g = groupTasks([
      task(1, "done"),
      task(2, "claimed"),
      task(3, "open"),
      task(4, "confirmed"),
    ] as never);
    expect(g.doing.map((x) => x.number)).toEqual([2]);
    expect(g.todo.map((x) => x.number)).toEqual([3]);
    expect(g.done.map((x) => x.number)).toEqual([1, 4]);
  });

  it("extracts only simple relative file paths", () => {
    expect(
      pathsIn("see src/a/b.ts, (docs/x.md) https://x.com/a/b.html ../etc/passwd.txt plain.ts"),
    ).toEqual(["src/a/b.ts", "docs/x.md"]);
  });

  it("names people, agents and me", () => {
    const people = [
      { name: "alice-user", login: "alice", kind: "user" as const },
      { name: "alice-bot", login: "alice", kind: "agent" as const },
    ];
    expect(whoIs("host.user", undefined, undefined, people).mine).toBe(true);
    expect(whoIs("host.claude", undefined, undefined, people)).toMatchObject({ agent: true });
    expect(whoIs("host.user", "bob", undefined, people).label).toBe("@bob");
    expect(whoIs("alice-bot", "alice", "me-1", people)).toMatchObject({
      agent: true,
      login: "alice",
    });
    expect(whoIs("me-1", "alice", "me-1", people).mine).toBe(true);
  });

  it("shows my login, and maps member names to people and agents", () => {
    expect(whoIs("host.user", undefined, undefined, [], "carol")).toMatchObject({
      label: "@carol",
      login: "carol",
      mine: true,
    });
    expect(whoIs("me-1", "alice", "me-1", [], "carol").label).toBe("@carol");
    expect(whoIs("bob-agent", "alice", undefined, [])).toMatchObject({
      label: "@bob's agent",
      agent: true,
      login: "bob",
    });
    expect(whoIs("bob-user", "alice", undefined, [])).toMatchObject({
      label: "@bob",
      agent: false,
    });
  });

  it("renders my own row and posts with my login, '(you)' and the host mark", async () => {
    const { api } = build();
    const view = mountRoomView(host, api);
    view.show("shared");
    await vi.waitFor(() => expect(host.textContent).toContain("@carol"));
    expect(host.textContent).not.toMatch(/\bme\b/);
    const me = [...host.querySelectorAll(".room-member")].find((r) =>
      r.textContent?.includes("@carol"),
    );
    expect(me?.textContent).toContain("(you)");
    expect(me?.textContent).toContain("host");
    expect(me?.querySelector(".collab-av")?.textContent).toBe("C");
    view.dispose();
  });
});

describe("room view", () => {
  it("renders human and agent messages differently, with file chips only on agents", async () => {
    const { api } = build();
    const view = mountRoomView(host, api);
    view.show("shared");
    await flush();
    const msgs = host.querySelectorAll(".room-msg");
    expect(msgs).toHaveLength(2);
    expect(msgs[0]?.classList.contains("room-msg--agent")).toBe(false);
    expect(msgs[0]?.querySelector(".collab-av")).not.toBeNull();
    expect(msgs[0]?.querySelector(".room-tag")).toBeNull();
    expect(msgs[1]?.classList.contains("room-msg--agent")).toBe(true);
    expect(msgs[1]?.querySelector(".room-tag")?.textContent).toBe("AGENT");
    expect([...(msgs[1]?.querySelectorAll(".room-chip") ?? [])].map((c) => c.textContent)).toEqual([
      "src/auth/login.ts",
      "docs/a.md",
    ]);
    expect(host.querySelector(".room-title")?.textContent).toBe("Auth refactor");
  });

  it("filters the room list to the project's git-remote key", async () => {
    const { api } = build({
      roomsList: vi.fn(async () => ({
        rooms: [
          entry({ hosted: hosted([{ id: "r1", title: "Mine" }]) }),
          entry({
            project: "other",
            key: "github.com/o/other",
            hosted: hosted([{ id: "x", title: "Other" }]),
          }),
        ],
      })),
    });
    const view = mountRoomView(host, api);
    view.show("shared");
    await flush();
    expect(host.querySelector(".room-title")?.textContent).toBe("Mine");
    expect(api.roomsMessages).toHaveBeenCalledWith(
      expect.objectContaining({ projectKey: "github.com/o/shared", roomId: "r1" }),
    );
    expect(host.querySelector(".room-switcher")).toBeNull();
  });

  it("offers a switcher when the project has several rooms", async () => {
    const { api } = build({
      roomsList: vi.fn(async () => ({
        rooms: [
          entry({
            hosted: hosted([
              { id: "a", title: "A" },
              { id: "b", title: "B" },
            ]),
          }),
        ],
      })),
    });
    const view = mountRoomView(host, api);
    view.show("shared");
    await flush();
    const sw = host.querySelector(".room-switcher") as HTMLSelectElement;
    expect(sw.options).toHaveLength(2);
    sw.value = "\nb";
    sw.dispatchEvent(new Event("change"));
    await flush();
    expect(api.roomsMessages).toHaveBeenLastCalledWith(expect.objectContaining({ roomId: "b" }));
  });

  it("groups tasks and lists members", async () => {
    const { api } = build();
    mountRoomView(host, api).show("shared");
    await flush();
    const groups = [...host.querySelectorAll(".room-group")].map((g) => g.textContent);
    expect(groups).toEqual(["DOING · 1", "TO DO · 1", "DONE · 1"]);
    expect(host.querySelector(".room-task-title--done")?.textContent).toContain("#1");
    expect(host.querySelectorAll(".room-member").length).toBeGreaterThanOrEqual(2);
  });

  it("posts as me and clears the box", async () => {
    const { api } = build();
    mountRoomView(host, api).show("shared");
    await flush();
    const input = host.querySelector(".room-input") as HTMLTextAreaElement;
    input.value = "hello";
    (host.querySelector(".room-composer .people-btn--pri") as HTMLButtonElement).click();
    await flush();
    expect(api.roomsPost).toHaveBeenCalledWith({
      projectKey: "github.com/o/shared",
      roomId: "r1",
      text: "hello",
    });
    expect(input.value).toBe("");
  });

  it("disables posting and shows the banner when the host is offline", async () => {
    const { api } = build({
      roomsList: vi.fn(async () => ({
        rooms: [
          entry({
            remote: [
              {
                host: "alice",
                team: "t",
                status: "host-offline",
                restartAgents: false,
                rooms: [{ id: "b", title: "B", lastActivity: "", lastSeq: 1, closed: false }],
              },
            ],
          }),
        ],
      })),
      roomsMessages: vi.fn(async () => ({
        messages: [{ seq: 1, from: "host.user", text: "old", at: 1 }],
        people: [],
        stale: true,
        status: "host-offline" as const,
      })),
    });
    mountRoomView(host, api).show("shared");
    await flush();
    expect(host.textContent).toContain("host offline — read-only history");
    const input = host.querySelector(".room-input") as HTMLTextAreaElement;
    expect(input.disabled).toBe(true);
    expect(input.placeholder).toBe("Posting is off until @alice is back online");
    expect(
      (host.querySelector(".room-composer .people-btn--pri") as HTMLButtonElement).disabled,
    ).toBe(true);
    input.value = "x";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    expect(api.roomsPost).not.toHaveBeenCalled();
  });

  it("shows the not-allowed wording and disables posting", async () => {
    const { api } = build({
      roomsList: vi.fn(async () => ({
        rooms: [
          entry({
            remote: [
              {
                host: "alice",
                team: "t",
                status: "not-allowed",
                restartAgents: false,
                rooms: [{ id: "b", title: "B", lastActivity: "", lastSeq: 1, closed: false }],
              },
            ],
          }),
        ],
      })),
    });
    mountRoomView(host, api).show("shared");
    await flush();
    expect(host.textContent).toContain(
      "You no longer have access to @alice's rooms for this project",
    );
    expect((host.querySelector(".room-input") as HTMLTextAreaElement).disabled).toBe(true);
  });

  it("explains a project with no git remote", async () => {
    const { api } = build();
    mountRoomView(host, api).show("local");
    await flush();
    expect(host.textContent).toContain("Rooms need a git remote");
    expect(host.querySelector(".room-create")).toBeNull();
  });

  it("creates a room from a title when the project has none, and offers Join", async () => {
    const { api } = build({ roomsList: vi.fn(async () => ({ rooms: [entry()] })) });
    mountRoomView(host, api).show("shared");
    await flush();
    const joinBtn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Join @alice's rooms"),
    ) as HTMLButtonElement;
    expect(joinBtn).toBeDefined();
    joinBtn.click();
    await flush();
    expect(api.roomsJoin).toHaveBeenCalledWith({
      projectKey: "github.com/o/shared",
      host: "alice",
    });

    (host.querySelector(".room-title-input") as HTMLInputElement).value = "  Sprint  ";
    (host.querySelector(".room-create .people-btn--pri") as HTMLButtonElement).click();
    await flush();
    expect(api.roomsCreate).toHaveBeenCalledWith({
      projectKey: "github.com/o/shared",
      title: "Sprint",
    });
  });

  it("keeps the typed draft across a rooms push", async () => {
    const { api, handlers } = build();
    mountRoomView(host, api).show("shared");
    await flush();
    const input = host.querySelector(".room-input") as HTMLTextAreaElement;
    input.value = "half typed";
    handlers.rooms?.({
      rooms: [entry({ hosted: hosted([{ id: "r1", title: "Auth refactor" }]) })],
    });
    await flush();
    expect(host.querySelector(".room-input")).toBe(input);
    expect(input.value).toBe("half typed");
  });

  it("subscribes once however often the tab is shown", async () => {
    const { api } = build();
    const view = mountRoomView(host, api);
    for (const p of ["shared", undefined, "shared", "local", "shared"]) view.show(p);
    await flush();
    expect(api.onRooms).toHaveBeenCalledTimes(1);
    expect(api.onCollab).toHaveBeenCalledTimes(1);
  });

  it("polls the open room while shown and stops when hidden or the document is hidden", async () => {
    vi.useFakeTimers();
    const { api } = build();
    const view = mountRoomView(host, api);
    view.show("shared");
    await vi.advanceTimersByTimeAsync(0);
    const base = api.roomsMessages.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(api.roomsMessages.mock.calls.length).toBe(base + 1);

    view.show(undefined);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.roomsMessages.mock.calls.length).toBe(base + 1);

    view.show("shared");
    await vi.advanceTimersByTimeAsync(0);
    const again = api.roomsMessages.mock.calls.length;
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.roomsMessages.mock.calls.length).toBe(again);
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
  });

  it("publishes the project's room summary with unread counts", async () => {
    const { api, handlers } = build({
      roomsList: vi.fn(async () => ({
        rooms: [entry({ hosted: hosted([{ id: "r1", title: "T", lastSeq: 2 }]) })],
      })),
    });
    mountRoomView(host, api);
    await flush();
    expect(roomSummary("shared")).toMatchObject({ rooms: 1, messages: 2, unread: 0 });
    handlers.rooms?.({
      rooms: [entry({ hosted: hosted([{ id: "r1", title: "T", lastSeq: 5 }]) })],
    });
    expect(roomSummary("shared")).toMatchObject({ messages: 5, unread: 3 });
  });

  it("strips bidi marks from untrusted titles and caps them", async () => {
    const long = `‮evil${"x".repeat(200)}`;
    const { api } = build({
      roomsList: vi.fn(async () => ({
        rooms: [entry({ hosted: hosted([{ id: "r1", title: long }]) })],
      })),
    });
    mountRoomView(host, api).show("shared");
    await flush();
    const title = host.querySelector(".room-title")?.textContent ?? "";
    expect(title).not.toContain("‮");
    expect([...title].length).toBeLessThanOrEqual(80);
  });
});

describe("unread while away and persistence", () => {
  const list = (seq: number) => ({
    rooms: [entry({ hosted: hosted([{ id: "r1", title: "T", lastSeq: seq }]) })],
  });

  it("counts new messages while another route is up, clears them on return", async () => {
    const { api, handlers } = build({ roomsList: vi.fn(async () => list(2)) });
    installRoomView(mountRoomView(host, api));
    showView("workspace");
    showRoom("shared");
    await flush();
    expect(roomSummary("shared")?.unread).toBe(0);

    showView("dashboard");
    handlers.rooms?.(list(6));
    expect(roomSummary("shared")?.unread).toBe(4);

    showView("workspace");
    await flush();
    expect(roomSummary("shared")?.unread).toBe(0);
    showRoom(undefined);
    showView("dashboard");
  });

  it("persists the seen baseline and restores it after a remount", async () => {
    const { api } = build({ roomsList: vi.fn(async () => list(2)) });
    const first = mountRoomView(host, api);
    await flush();
    first.dispose();
    const stored = localStorage.getItem("jarvis.rooms.seen");
    expect(stored).toContain("github.com/o/shared");

    const second = build({ roomsList: vi.fn(async () => list(5)) });
    mountRoomView(host, second.api);
    await flush();
    expect(roomSummary("shared")?.unread).toBe(3);
  });

  it("prunes seen keys for rooms that are no longer listed", async () => {
    const { api, handlers } = build({ roomsList: vi.fn(async () => list(2)) });
    mountRoomView(host, api);
    await flush();
    handlers.rooms?.({ rooms: [] });
    expect(localStorage.getItem("jarvis.rooms.seen")).toBe("{}");
  });

  it("shows at most three Join buttons and a more button", async () => {
    const { api } = build({
      roomsList: vi.fn(async () => ({ rooms: [entry()] })),
      collabContacts: vi.fn(async () => ["a", "b", "c", "d", "e"].map(contact)),
    });
    mountRoomView(host, api).show("shared");
    await flush();
    const joins = () =>
      [...host.querySelectorAll("button")].filter((b) => b.textContent?.includes("Join @"));
    expect(joins()).toHaveLength(3);
    const more = [...host.querySelectorAll("button")].find((b) => b.textContent === "2 more…");
    more?.click();
    expect(joins()).toHaveLength(5);
  });
});

describe("showRoom singleton", () => {
  it("is a no-op until mounted, then catches up", async () => {
    showRoom("shared");
    const { api } = build();
    installRoomView(mountRoomView(host, api));
    await flush();
    expect(host.querySelector(".room-title")?.textContent).toBe("Auth refactor");
    showRoom(undefined);
    expect(host.hidden).toBe(true);
  });
});

describe("leaving a host's rooms", () => {
  const joined = () =>
    build({
      roomsList: vi.fn(async () => ({
        rooms: [
          entry({
            remote: [
              {
                host: "alice",
                team: "t",
                status: "ready",
                restartAgents: false,
                rooms: [{ id: "b", title: "B", lastActivity: "", lastSeq: 1, closed: false }],
              },
            ],
          }),
        ],
      })),
    });
  const leave = () =>
    [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Leave @alice's rooms"),
    ) as HTMLButtonElement | undefined;

  it("asks first, then calls roomsLeave", async () => {
    const { api } = joined();
    mountRoomView(host, api).show("shared");
    await flush();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    leave()?.click();
    await flush();
    expect(api.roomsLeave).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    leave()?.click();
    await flush();
    expect(api.roomsLeave).toHaveBeenCalledWith({
      projectKey: "github.com/o/shared",
      host: "alice",
    });
  });

  it("is not offered for a room I host", async () => {
    const { api } = build();
    mountRoomView(host, api).show("shared");
    await flush();
    expect(leave()).toBeUndefined();
  });
});

describe("fix room header", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  const view = (over: Record<string, unknown> = {}) => ({
    team: "j-0123456789ab",
    title: "Fix · acme/api#412",
    host: "me",
    hosted: true,
    state: "open" as const,
    confirmed: 3,
    total: 7,
    members: ["me", "gaber", "sara"],
    agents: [
      { sessionId: "s1", label: "api · fix/login-bug", state: "active" as const },
      { sessionId: "s2", label: "sara-agent", state: "pending-guard" as const },
    ],
    ...over,
  });
  const actions = () => ({
    setMembers: vi.fn(),
    disconnect: vi.fn(),
    connectAgent: vi.fn(),
    candidates: ["lina"],
  });
  const click = (root: HTMLElement, label: string): void => {
    const b = [...root.querySelectorAll("button")].find((x) => x.textContent?.startsWith(label));
    if (b === undefined) throw new Error(`no ${label}`);
    b.click();
  };

  it("Disconnect asks first", () => {
    const a = actions();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const root = fixRoomHeader(view(), a);
    click(root, "Disconnect");
    expect(confirm).toHaveBeenCalledOnce();
    expect(a.disconnect).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    click(root, "Disconnect");
    expect(a.disconnect).toHaveBeenCalledWith("s1");
    confirm.mockRestore();
  });

  it("counts members in the singular and in Arabic's own forms", async () => {
    const one = fixRoomHeader(view({ members: ["me"] }), actions());
    expect(one.textContent).toContain("private · 1 member · hosted by you");
    const { MESSAGES } = await import("../src/messages.js");
    const ar = MESSAGES.fixRoomUi("ar");
    expect(ar.privateLine(1, false)).toBe("خاصة · عضو واحد");
    expect(ar.privateLine(2, false)).toBe("خاصة · عضوان");
    expect(ar.privateLine(5, true)).toBe("خاصة · 5 أعضاء · يستضيفها أنت");
    expect(ar.privateLine(12, false)).toBe("خاصة · 12 عضوًا");
    expect(ar.offerLine("x", 1)).toContain("عضو واحد");
    expect(MESSAGES.fixRoomUi("en").offerLine("x", 1)).toContain("1 member ·");
  });

  it("shows members and agents, progress, and no path or URL", () => {
    const root = fixRoomHeader(view(), actions());
    const text = root.textContent ?? "";
    expect(text).toContain("@gaber");
    expect(text).toContain("private · 3 members · hosted by you");
    expect(text).toContain("3/7 confirmed");
    expect(text).toContain("waiting…");
    expect(text).not.toMatch(/https?:|\/Users\//);
  });

  it("the host removes a member only after an inline confirm, and a member cannot", () => {
    const a = actions();
    const confirm = vi.spyOn(window, "confirm");
    const root = fixRoomHeader(view(), a);
    const x = root.querySelector('[aria-label="Remove @gaber"]') as HTMLElement;
    x.click();
    // One click only asks: nothing is removed, and no native dialog opens.
    expect(a.setMembers).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(root.querySelector(".fixroom-confirm")?.textContent).toContain("Remove @gaber from");
    click(root, "Cancel");
    expect(a.setMembers).not.toHaveBeenCalled();
    expect(root.querySelector(".fixroom-confirm")).toBeNull();
    expect(x.hidden).toBe(false);
    x.click();
    (root.querySelector(".fixroom-confirm-yes") as HTMLElement).click();
    expect(a.setMembers).toHaveBeenCalledWith(["sara"]);
    const theirs = fixRoomHeader(view({ hosted: false, host: "bob" }), a);
    expect(theirs.querySelector(".fixroom-x")).toBeNull();
  });

  it("offers to connect an agent only while none is connected and the room is open", () => {
    const none = fixRoomHeader(view({ agents: [] }), actions());
    expect(none.textContent).toContain("Connect an agent…");
    const closed = fixRoomHeader(view({ agents: [], state: "closed" }), actions());
    expect(closed.textContent).not.toContain("Connect an agent…");
    expect(closed.textContent).toContain("read-only");
  });
});
