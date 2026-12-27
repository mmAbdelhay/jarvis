// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteChatPrefs } from "./chat-prefs.js";
import { createModal } from "./collab-modal.js";
import { type PeopleApi, mountPeopleView } from "./people-view.js";
import { initStatusStore, resetStatusStore } from "./status-ui.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

const contact = (login: string, over: Record<string, unknown> = {}) => ({
  login,
  displayLogin: login,
  fp: "SHA256:abcdefghijklmnopqrstuvwxyz0123456789",
  mbox: "m",
  state: "active" as const,
  roles: {},
  addedAt: 1,
  ...over,
});

const NOW = Date.now();
const conv = (id: string, members: string[], over: Record<string, unknown> = {}) => ({
  id,
  kind: "direct" as const,
  members,
  creator: "me",
  unread: 0,
  unreachable: [],
  cantReach: [],
  ...over,
});
const msg = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  from: "bob",
  at: NOW,
  text: "hi",
  mine: false,
  delivered: [],
  read: [],
  ...over,
});

function build(over: Record<string, unknown> = {}) {
  const handlers: Record<string, ((u?: unknown) => void) | undefined> = {};
  const api = {
    collabStatus: vi.fn(async () => ({
      state: "signed-in" as const,
      login: "me",
      avatarUrl: "",
      fp: "x",
      keyPublished: true,
      rendezvous: "ok",
    })),
    collabSignIn: vi.fn(async () => ({ state: "signing-in" })),
    collabContacts: vi.fn(async () => [contact("bob", { name: "Bob Test" }), contact("sara")]),
    collabPresence: vi.fn(async () => ({ bob: "online", sara: "offline" })),
    collabRequests: vi.fn(async () => [{ login: "x" }]),
    collabProjects: vi.fn(async () => [{ name: "shared", key: "k1" }]),
    collabSetRole: vi.fn(async () => undefined),
    collabRemoveContact: vi.fn(async () => undefined),
    collabBlock: vi.fn(async () => undefined),
    collabUnblock: vi.fn(async () => undefined),
    chatList: vi.fn(async () => [conv("d1", ["me", "bob"], { unread: 2 })]),
    chatMessages: vi.fn(async () => [msg("m1")]),
    chatSend: vi.fn(async () => ({ conv: "d1", id: "n" })),
    chatMarkRead: vi.fn(async () => undefined),
    chatThreads: vi.fn(async () => []),
    chatMarkThreadRead: vi.fn(async () => undefined),
    chatMarkThreadsRead: vi.fn(async () => undefined),
    chatPrThreads: vi.fn(async () => []),
    chatTaskThreads: vi.fn(async () => []),
    todosDetail: vi.fn(async () => undefined),
    todosUpdatePoint: vi.fn(async () => ({})),
    todosAssign: vi.fn(async () => ({ ok: true })),
    todosMakeOwner: vi.fn(async () => ({ ok: true })),
    todosUnshare: vi.fn(async () => ({ ok: true })),
    todosFromMessage: vi.fn(async () => ({ id: "pt1" })),
    todosShareTargets: vi.fn(async () => ({ convs: [] })),
    collabActivity: vi.fn(async () => ({ entries: [], unread: 0, extra: 0 })),
    collabActivityRead: vi.fn(async () => ({ unread: 0 })),
    onCollabActivity: vi.fn(),
    chatPrTrack: vi.fn(async () => undefined),
    chatPrSetState: vi.fn(async () => ({})),
    chatCreateGroup: vi.fn(async () => ({ conv: "g1" })),
    chatReact: vi.fn(async () => undefined),
    chatEdit: vi.fn(async () => undefined),
    chatDelete: vi.fn(async () => undefined),
    chatPin: vi.fn(async () => undefined),
    chatTyping: vi.fn(async () => undefined),
    chatMarkUnread: vi.fn(async () => undefined),
    chatSchedule: vi.fn(async () => ({ sid: "s1", conv: "d1" })),
    chatScheduled: vi.fn(async () => []),
    chatCancelScheduled: vi.fn(async () => undefined),
    chatGifStatus: vi.fn(async () => ({ configured: false })),
    chatGifSearch: vi.fn(async () => ({ ok: false, reason: "no-key" })),
    chatGifMedia: vi.fn(async () => undefined),
    chatArmClip: vi.fn(async () => false),
    filesOfferClip: vi.fn(async () => ({ xfers: [] })),
    filesOfferData: vi.fn(async () => ({ xfers: [] })),
    filesOfferUpload: vi.fn(async () => ({ xfers: [] })),
    filesMedia: vi.fn(async () => undefined),
    plansOpenLink: vi.fn(async () => undefined),
    chatOfflineCall: vi.fn(async () => ({ id: "x" })),
    collabNotifyOnline: vi.fn(async () => ({ on: true })),
    chatViewing: vi.fn(async () => undefined),
    onChatTyping: vi.fn((cb: (u?: unknown) => void) => {
      handlers.typing = cb;
    }),
    filesPick: vi.fn(async () => null),
    filesOffer: vi.fn(async () => ({ xfers: [] })),
    filesAccept: vi.fn(async () => undefined),
    filesDecline: vi.fn(async () => undefined),
    filesList: vi.fn(async () => []),
    roomsList: vi.fn(async () => ({ rooms: [] })),
    callStart: vi.fn(async () => ({ ok: true, call: "c", owner: "o" })),
    callStatus: vi.fn(async () => ({ dnd: false, calls: [], history: [] })),
    coeditStatus: vi.fn(async () => ({ owned: [], joined: [], invitations: [] })),
    workSendMessage: vi.fn(async () => ({ ok: true })),
    workRequest: vi.fn(async () => ({ ok: true })),
    chatSendToAgent: vi.fn(async () => ({
      ok: true,
      conv: "conv-bob",
      id: "m-new",
      request: { ok: true, id: "o-new" },
    })),
    workProposeEdit: vi.fn(async () => ({ ok: true })),
    // Bob lets me target his project "shared" (k1) as propose-edits.
    workCards: vi.fn(async () => ({
      cards: [],
      outgoing: [],
      shares: [],
      viewing: [],
      grants: { bob: [{ key: "k1", name: "shared", role: "propose-edits" }] },
    })),
    workBody: vi.fn(async () => undefined),
    workShareStart: vi.fn(async () => ({ ok: true })),
    workShareStop: vi.fn(async () => ({ ok: true })),
    workViewing: vi.fn(async () => []),
    listSessions: vi.fn(async () => []),
    workspaceSnapshot: vi.fn(async () => ({ tabs: [] })),
    onWork: vi.fn((cb: (u?: unknown) => void) => {
      handlers.work = cb;
    }),
    onWorkViewing: vi.fn((cb: (u?: unknown) => void) => {
      handlers.viewing = cb;
    }),
    onChat: vi.fn((cb: (u?: unknown) => void) => {
      handlers.chat = cb;
    }),
    onCollab: vi.fn((cb: (u?: unknown) => void) => {
      handlers.collab = cb;
    }),
    onRooms: vi.fn((cb: (u?: unknown) => void) => {
      handlers.rooms = cb;
    }),
    onCall: vi.fn((cb: (u?: unknown) => void) => {
      handlers.call = cb;
    }),
    ...over,
  };
  const opts = {
    onAddPerson: vi.fn(),
    onOpenInbox: vi.fn(),
    onOpenRoom: vi.fn(),
    onOpenCollabSettings: vi.fn(),
    onOpenTodos: vi.fn(),
    startCall: vi.fn(async () => undefined),
  };
  const root = document.getElementById("people-root") as HTMLElement;
  const view = mountPeopleView(root, api as unknown as PeopleApi, opts);
  return { api, opts, root, handlers, view };
}

const rowFor = (root: HTMLElement, text: string): HTMLElement => {
  const row = [...root.querySelectorAll<HTMLElement>(".people-row")].find((r) =>
    r.textContent?.includes(text),
  );
  if (row === undefined) throw new Error(`no row ${text}`);
  return row;
};
const byLabel = (root: HTMLElement, label: string): HTMLButtonElement => {
  const b = [...root.querySelectorAll<HTMLButtonElement>("button")].find((x) =>
    (x.getAttribute("aria-label") ?? x.textContent ?? "").startsWith(label),
  );
  if (b === undefined) throw new Error(`no button ${label}`);
  return b;
};

beforeEach(() => {
  document.body.innerHTML = '<div id="view-people"><div id="people-root"></div></div>';
});
afterEach(() => vi.restoreAllMocks());

describe("people view", () => {
  it("opens the project's Room tab from a room row", async () => {
    const { root, opts } = build({
      roomsList: vi.fn(async () => ({
        rooms: [
          {
            project: "shared",
            key: "k1",
            hosted: { team: "t", members: [], rooms: [{ id: "r", title: "Auth refactor" }] },
            remote: [],
          },
        ],
      })),
    });
    await flush();
    rowFor(root, "Auth refactor").click();
    expect(opts.onOpenRoom).toHaveBeenCalledWith("shared");
  });

  it("renders the sections and filters them by search", async () => {
    const { root, api } = build({
      chatList: vi.fn(async () => [
        conv("g1", ["me", "bob", "sara"], { kind: "group", title: "Shared pairing" }),
      ]),
      roomsList: vi.fn(async () => ({
        rooms: [
          {
            project: "shared",
            key: "k1",
            hosted: { team: "t", members: [], rooms: [{ id: "r", title: "Auth refactor" }] },
            remote: [],
          },
        ],
      })),
    });
    await flush();
    expect(api.collabContacts).toHaveBeenCalled();
    const labels = [...root.querySelectorAll(".people-lbl")].map((n) => n.textContent);
    expect(labels).toEqual(expect.arrayContaining(["Direct", "Groups", "Rooms"]));
    expect(root.textContent).toContain("Shared pairing");
    expect(root.textContent).toContain("Auth refactor");
    expect(root.textContent).toContain("1 connect request waiting");
    const search = root.querySelector<HTMLInputElement>(".people-search-input") as HTMLInputElement;
    search.value = "sara";
    search.dispatchEvent(new Event("input"));
    expect(root.textContent).toContain("sara");
    expect(root.textContent).not.toContain("Auth refactor");
    expect(root.querySelectorAll(".people-row-title").length).toBeGreaterThan(0);
    expect(root.textContent).not.toContain("Bob Test");
  });

  it("selecting a contact loads the messages and marks them read", async () => {
    const { root, api } = build();
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    expect(api.chatMessages).toHaveBeenCalledWith({ conv: "d1" });
    expect(api.chatMarkRead).toHaveBeenCalledWith({ conv: "d1", scope: "main" });
    expect(root.querySelector(".people-msg")?.textContent).toBe("hi");
  });

  it("a presence push uses its payload: no presence or contacts read", async () => {
    const { root, api, handlers } = build();
    await flush();
    const presenceCalls = api.collabPresence.mock.calls.length;
    const contactCalls = api.collabContacts.mock.calls.length;
    handlers.collab?.({ presence: { bob: "offline" } });
    handlers.collab?.({ requests: [] });
    await flush();
    expect(api.collabPresence.mock.calls.length).toBe(presenceCalls);
    expect(api.collabContacts.mock.calls.length).toBe(contactCalls + 1);
    expect(root).toBeDefined();
  });

  it("does not mark messages read while the window is hidden or the Inbox is open", async () => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    try {
      const { root, api } = build();
      await flush();
      rowFor(root, "Bob Test").click();
      await flush();
      expect(api.chatMessages).toHaveBeenCalled();
      expect(api.chatMarkRead).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(document, "hidden", { value: false, configurable: true });
    }
    const host = document.createElement("div");
    const dialog = document.createElement("div");
    host.append(dialog);
    document.body.append(host);
    const modal = createModal({ host, dialog, hostKey: "t" });
    modal.show();
    try {
      const { root, api } = build();
      await flush();
      rowFor(root, "Bob Test").click();
      await flush();
      expect(api.chatMarkRead).not.toHaveBeenCalled();
    } finally {
      modal.hide();
    }
  });

  it("marks the open thread read once the window is visible again or the sheet closes", async () => {
    const host = document.createElement("div");
    const dialog = document.createElement("div");
    host.append(dialog);
    document.body.append(host);
    const modal = createModal({ host, dialog, hostKey: "t2" });
    const { root, api } = build();
    await flush();
    modal.show();
    rowFor(root, "Bob Test").click();
    await flush();
    expect(api.chatMarkRead).not.toHaveBeenCalled();
    modal.hide();
    await flush();
    expect(api.chatMarkRead).toHaveBeenCalledWith({ conv: "d1", scope: "main" });
  });

  it("marks the open thread read when the window becomes visible again", async () => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    try {
      const { root, api } = build();
      await flush();
      rowFor(root, "Bob Test").click();
      await flush();
      document.dispatchEvent(new Event("visibilitychange"));
      await flush();
      expect(api.chatMarkRead).not.toHaveBeenCalled();
      Object.defineProperty(document, "hidden", { value: false, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      await flush();
      expect(api.chatMarkRead).toHaveBeenCalledWith({ conv: "d1", scope: "main" });
    } finally {
      Object.defineProperty(document, "hidden", { value: false, configurable: true });
    }
  });

  it("Enter sends and Shift+Enter does not", async () => {
    const { root, api } = build();
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const input = root.querySelector<HTMLTextAreaElement>(".people-input") as HTMLTextAreaElement;
    input.value = "hello";
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }),
    );
    expect(api.chatSend).not.toHaveBeenCalled();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(api.chatSend).toHaveBeenCalledWith({ conv: "d1", text: "hello" });
  });

  it("uses the exact receipt words", async () => {
    for (const [mine, word] of [
      [{ delivered: [], read: [] }, "Sent"],
      [{ delivered: ["bob"], read: [] }, "Delivered"],
      [{ delivered: ["bob"], read: ["bob"] }, "Read"],
    ] as const) {
      document.body.innerHTML = '<div id="people-root"></div>';
      const { root } = build({
        chatMessages: vi.fn(async () => [msg("m", { mine: true, ...mine })]),
      });
      await flush();
      rowFor(root, "Bob Test").click();
      await flush();
      expect(root.querySelector(".people-receipt")?.textContent).toMatch(new RegExp(`^${word} · `));
    }
  });

  it("an offline contact's call buttons leave a missed call, with a one-time online alert", async () => {
    const { root, api, opts } = build();
    await flush();
    rowFor(root, "@sara").click();
    await flush();
    const offVoice = byLabel(root, "Voice call");
    expect(offVoice.disabled).toBe(false);
    expect(root.querySelector(".people-note--bar")?.textContent).toContain("offline");
    offVoice.click();
    await flush();
    expect(api.chatOfflineCall).toHaveBeenCalledWith({ to: "sara", kind: "audio" });
    expect(opts.startCall).not.toHaveBeenCalled();
    const notice = root.querySelector(".chat-offline-call") as HTMLElement;
    expect(notice.textContent).toContain("is offline. They'll see a missed call from you");
    byLabel(notice, "Notify me when").click();
    await flush();
    expect(api.collabNotifyOnline).toHaveBeenCalledWith({ login: "sara", on: true });
    expect(root.querySelector(".chat-offline-call")?.textContent).toContain("We'll tell you when");
    rowFor(root, "Bob Test").click();
    await flush();
    expect(root.querySelector(".chat-offline-call")).toBeNull();
    const voice = byLabel(root, "Voice call");
    voice.click();
    expect(opts.startCall).toHaveBeenCalledWith(["bob"], "audio");
    expect(api.callStart).not.toHaveBeenCalled();
  });

  it("Block asks for a confirm; a blocked contact shows Unblock", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    const { root, api } = build();
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    byLabel(root, "Block").click();
    expect(confirm).toHaveBeenCalledWith(
      "Block @bob? They won't be able to message, call or join your rooms.",
    );
    expect(api.collabBlock).not.toHaveBeenCalled();
    byLabel(root, "Block").click();
    expect(api.collabBlock).toHaveBeenCalledWith({ login: "bob" });

    document.body.innerHTML = '<div id="people-root"></div>';
    const second = build({
      collabContacts: vi.fn(async () => [contact("bob", { state: "blocked" })]),
    });
    await flush();
    rowFor(second.root, "@bob").click();
    await flush();
    byLabel(second.root, "Unblock").click();
    expect(second.api.collabUnblock).toHaveBeenCalledWith({ login: "bob" });
  });

  it("a role change calls collabSetRole", async () => {
    const { root, api } = build();
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const select = root.querySelector<HTMLSelectElement>(
      ".people-role-select",
    ) as HTMLSelectElement;
    select.value = "chat";
    select.dispatchEvent(new Event("change"));
    expect(api.collabSetRole).toHaveBeenCalledWith({ login: "bob", projectId: "k1", role: "chat" });
    select.value = "";
    select.dispatchEvent(new Event("change"));
    expect(api.collabSetRole).toHaveBeenLastCalledWith({
      login: "bob",
      projectId: "k1",
      role: null,
    });
  });

  it("registers its listeners exactly once across three route switches", async () => {
    const { api } = build();
    await flush();
    const view = document.getElementById("view-people") as HTMLElement;
    for (let i = 0; i < 3; i++) {
      view.hidden = true;
      view.hidden = false;
    }
    await flush();
    expect(api.onChat).toHaveBeenCalledTimes(1);
    expect(api.onCollab).toHaveBeenCalledTimes(1);
    expect(api.onRooms).toHaveBeenCalledTimes(1);
    expect(api.onCall).toHaveBeenCalledTimes(1);
  });

  it("renders Arabic bubbles with dir=auto and logins inside <bdi>", async () => {
    const long = "السلام عليكم ".repeat(60);
    const { root } = build({
      chatMessages: vi.fn(async () => [msg("m", { text: long })]),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    expect(root.querySelector(".people-msg")?.getAttribute("dir")).toBe("auto");
    const bdis = [...root.querySelectorAll("bdi")].map((b) => b.textContent);
    expect(bdis).toContain("@bob");
    // No bare login text outside a <bdi> in the profile header.
    const profileBdis = [...(root.querySelector(".people-profile")?.querySelectorAll("bdi") ?? [])];
    expect(profileBdis.map((b) => b.textContent)).toContain("@bob");
  });

  it("shows a fenced block as a snippet card", async () => {
    const { root } = build({
      chatMessages: vi.fn(async () => [msg("m", { text: "```ts\nconst a = 1;\nlet b;\n```" })]),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    expect(root.querySelector(".people-snippet")).not.toBeNull();
    expect(root.querySelectorAll(".people-snippet-line").length).toBe(2);
    expect(root.querySelector(".people-msg")).toBeNull();
  });

  it("incoming file offers can be accepted or declined", async () => {
    const { root, api } = build({
      filesList: vi.fn(async () => [
        {
          xfer: "x1",
          conv: "d1",
          peer: "bob",
          direction: "in",
          name: "spec.md",
          size: 2048,
          sha256: "",
          state: "offered",
          received: 0,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ]),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    byLabel(root, "Accept").click();
    expect(api.filesAccept).toHaveBeenCalledWith({ xfer: "x1" });
    byLabel(root, "Decline").click();
    expect(api.filesDecline).toHaveBeenCalledWith({ xfer: "x1" });
  });

  it("with no GitHub app, Sign in opens Settings → Collaboration instead of doing nothing", async () => {
    const out = build({ collabStatus: vi.fn(async () => ({ state: "unconfigured" })) });
    await flush();
    byLabel(out.root, "Sign in with GitHub").click();
    expect(out.opts.onOpenCollabSettings).toHaveBeenCalledOnce();
    expect(out.api.collabSignIn).not.toHaveBeenCalled();
  });

  it("shows the signed-out and no-contacts empty states", async () => {
    const out = build({ collabStatus: vi.fn(async () => ({ state: "signed-out" })) });
    await flush();
    byLabel(out.root, "Sign in with GitHub").click();
    expect(out.api.collabSignIn).toHaveBeenCalled();
    expect(out.opts.onOpenCollabSettings).not.toHaveBeenCalled();

    document.body.innerHTML = '<div id="people-root"></div>';
    const none = build({
      collabContacts: vi.fn(async () => []),
      chatList: vi.fn(async () => []),
    });
    await flush();
    byLabel(none.root, "Create invite link").click();
    expect(none.opts.onAddPerson).toHaveBeenCalled();
  });

  it("opens the inbox from the requests footer and sends an agent message", async () => {
    const { root, api, opts } = build();
    await flush();
    byLabel(root, "Open inbox").click();
    expect(opts.onOpenInbox).toHaveBeenCalled();
    rowFor(root, "Bob Test").click();
    await flush();
    byLabel(root, "Request").click();
    const text = root.querySelector<HTMLTextAreaElement>(
      ".people-pop textarea",
    ) as HTMLTextAreaElement;
    text.value = "do it";
    byLabel(root.querySelector(".people-pop") as HTMLElement, "Send").click();
    expect(api.workRequest).toHaveBeenCalledWith({ login: "bob", project: "k1", text: "do it" });
  });

  it("shows a rejected send in the error slot and keeps the text", async () => {
    const { root } = build({ chatSend: vi.fn(async () => Promise.reject(new Error("x"))) });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const input = root.querySelector<HTMLTextAreaElement>(".people-input") as HTMLTextAreaElement;
    input.value = "keep me";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    const slot = root.querySelector<HTMLElement>(".people-error--slot") as HTMLElement;
    expect(slot.hidden).toBe(false);
    expect(slot.textContent).toContain("Couldn't send");
    expect(input.value).toBe("keep me");
  });

  it("keeps popover fields across a push and shows the reason for a refused change", async () => {
    const { root, api, handlers } = build({
      workRequest: vi.fn(async () => ({ ok: false, reason: "git-dir" })),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    byLabel(root, "Request").click();
    const ask = root.querySelector<HTMLTextAreaElement>(
      ".people-pop textarea",
    ) as HTMLTextAreaElement;
    ask.value = "typing";
    handlers.chat?.({ list: true });
    handlers.collab?.({ presence: { bob: "online" } });
    await flush();
    expect(root.querySelector<HTMLTextAreaElement>(".people-pop textarea")).toBe(ask);
    expect(ask.value).toBe("typing");
    // propose-edits on k1: a change can be attached (folded away until opened).
    const attach = root.querySelector<HTMLDetailsElement>(
      ".people-pop details",
    ) as HTMLDetailsElement;
    expect(attach.hidden).toBe(false);
    expect(attach.open).toBe(false);
    expect(attach.querySelector("summary")?.textContent).toBe("Attach a change (diff)");
    const diff = attach.querySelector("textarea") as HTMLTextAreaElement;
    diff.value = "diff --git a/.git/x b/.git/x";
    byLabel(root.querySelector(".people-pop") as HTMLElement, "Send").click();
    await flush();
    expect(api.workRequest).toHaveBeenCalledWith({
      login: "bob",
      project: "k1",
      text: "typing",
      diff: "diff --git a/.git/x b/.git/x",
    });
    expect(root.querySelector(".people-pop .people-error")?.textContent).toContain(".git");
    expect(diff.value).toBe("diff --git a/.git/x b/.git/x");
  });

  it("one Request button replaces Ask agent and Propose edit; /ask and /propose open it", async () => {
    const { root } = build();
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    expect(root.querySelector('[aria-label="Ask agent"]')).toBeNull();
    expect(root.querySelector('[aria-label="Propose edit"]')).toBeNull();
    const input = root.querySelector<HTMLTextAreaElement>(".people-input") as HTMLTextAreaElement;
    for (const cmd of ["/ask how?", "/propose", "/request"]) {
      const open = root.querySelector(".people-pop.people-request");
      if (open !== null) byLabel(open as HTMLElement, "Cancel").click();
      input.value = cmd;
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await flush();
      expect(root.querySelector(".people-pop.people-request")).not.toBeNull();
    }
  });

  it("lists the contact's grants, not my own projects, by what the role permits", async () => {
    const { root, handlers } = build({
      collabProjects: vi.fn(async () => [{ name: "mine-only", key: "k-mine" }]),
    });
    await flush();
    handlers.work?.({
      cards: [],
      outgoing: [],
      shares: [],
      viewing: [],
      grants: {
        bob: [
          { key: "github.com/bob/api", name: "API", role: "agent-chat" },
          { key: "github.com/bob/web", name: "Web", role: "live-edit" },
          { key: "github.com/bob/docs", name: "Docs", role: "chat" },
        ],
      },
    });
    rowFor(root, "Bob Test").click();
    await flush();
    byLabel(root, "Request").click();
    const opts = [...root.querySelectorAll<HTMLOptionElement>(".people-pop option")];
    expect(opts.map((o) => o.value)).toEqual(["github.com/bob/api", "github.com/bob/web"]);
    expect(opts[0]?.textContent).toContain("approves each message");
    expect(opts[1]?.textContent).toContain("goes straight in");
    expect(root.querySelector(".people-pop")?.textContent).not.toContain("mine-only");
    // A change can be attached only where the role is propose-edits or more (Web, not API).
    const pick = root.querySelector<HTMLSelectElement>(".people-pop select") as HTMLSelectElement;
    const attach = root.querySelector<HTMLDetailsElement>(
      ".people-pop details",
    ) as HTMLDetailsElement;
    expect(attach.hidden).toBe(true);
    pick.value = "github.com/bob/web";
    pick.dispatchEvent(new Event("change"));
    expect(attach.hidden).toBe(false);
  });

  it("disables Send and says how to get access when the contact grants nothing", async () => {
    const { root } = build({
      workCards: vi.fn(async () => ({
        cards: [],
        outgoing: [],
        shares: [],
        viewing: [],
        grants: { bob: [] },
      })),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    byLabel(root, "Request").click();
    const pop = root.querySelector(".people-pop") as HTMLElement;
    expect(byLabel(pop, "Send").disabled).toBe(true);
    expect(pop.querySelectorAll("option").length).toBe(0);
    expect(pop.querySelector<HTMLElement>(".people-grant-note")?.hidden).toBe(false);
    expect(pop.textContent).toContain("hasn't given you access to any project yet");
  });

  it("says the contact's Jarvis is older when it never sent its grants", async () => {
    const { root } = build({
      workCards: vi.fn(async () => ({
        cards: [],
        outgoing: [],
        shares: [],
        viewing: [],
        grants: {},
      })),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    byLabel(root, "Request").click();
    const pop = root.querySelector(".people-pop") as HTMLElement;
    expect(pop.textContent).toContain("Jarvis is older — ask them to update to beta 6");
    expect(pop.textContent).not.toContain("hasn't given you access");
    expect(byLabel(pop, "Send").disabled).toBe(true);
  });

  it("disables Send with a hint while the contact is offline", async () => {
    const { root, handlers } = build();
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    handlers.collab?.({ presence: {} });
    await flush();
    byLabel(root, "Request").click();
    const pop = root.querySelector(".people-pop") as HTMLElement;
    expect(byLabel(pop, "Send").disabled).toBe(true);
    const hint = pop.querySelector<HTMLElement>(".people-grant-offline");
    expect(hint?.hidden).toBe(false);
    expect(hint?.textContent).toContain("offline");
  });

  it("shows what the contact lets me do in the profile", async () => {
    const { root } = build();
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const panel = root.querySelector(".people-grants") as HTMLElement | null;
    expect(panel?.textContent).toContain("lets you");
    expect(panel?.textContent).toContain("shared");
    expect(panel?.textContent).toContain("propose edits");
  });

  it("re-reads call history only for ended and history events", async () => {
    const { api, handlers } = build();
    await flush();
    const before = api.callStatus.mock.calls.length;
    handlers.call?.({ type: "signal" });
    handlers.call?.({ type: "pair" });
    handlers.call?.({ type: "unpair" });
    handlers.call?.({ type: "update" });
    await flush();
    expect(api.callStatus.mock.calls.length).toBe(before);
    handlers.call?.({ type: "history" });
    await flush();
    expect(api.callStatus.mock.calls.length).toBe(before + 1);
  });

  it("creates a group with no conversation selected", async () => {
    const { root, api } = build({ chatList: vi.fn(async () => []) });
    await flush();
    rowFor(root, "New group").click();
    const boxes = root.querySelectorAll<HTMLInputElement>(
      ".people-group-pick input[type=checkbox]",
    );
    expect(boxes.length).toBe(2);
    boxes[0]?.click();
    (root.querySelector(".people-group-pick .people-btn--pri") as HTMLButtonElement).click();
    await flush();
    expect(api.chatCreateGroup).toHaveBeenCalledWith({ members: ["bob"] });
  });

  it("labels every call outcome and counts minutes", async () => {
    const h = (outcome: string, direction: "in" | "out", mins = 0) => ({
      call: outcome + direction,
      caller: "bob",
      direction,
      peer: "bob",
      members: "bob",
      kind: "audio" as const,
      outcome,
      startedAt: NOW - 1000,
      endedAt: NOW - 1000 + mins * 60_000,
    });
    const history = [
      h("completed", "out", 4),
      h("cancelled", "in"),
      h("no-answer", "in"),
      h("missed", "in"),
      h("declined", "out"),
    ];
    const { root } = build({
      callStatus: vi.fn(async () => ({ dnd: false, calls: [], history })),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const text = root.querySelector(".people-calls")?.textContent ?? "";
    expect(text).toContain("Outgoing voice · 4 min");
    expect(text).toContain("Missed voice");
    expect(text).toContain("declined");
    expect(root.querySelectorAll(".people-call-row .people-bad").length).toBe(3);
  });

  it("inserts a code block at the caret from the formatting toolbar", async () => {
    const { root } = build();
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const input = root.querySelector<HTMLTextAreaElement>(".people-input") as HTMLTextAreaElement;
    input.value = "ab";
    input.setSelectionRange(1, 1);
    byLabel(root, "Code block").click();
    expect(input.value).toBe("a\n```\n\n```b");
  });

  it("caps long snippets and uses svg icons only", async () => {
    const code = Array.from({ length: 250 }, (_, i) => `l${i}`).join("\n");
    const { root } = build({
      chatMessages: vi.fn(async () => [msg("m", { text: `\`\`\`\n${code}\n\`\`\`` })]),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    expect(root.querySelectorAll(".people-snippet-line").length).toBe(200);
    expect(root.querySelector(".people-snippet-more")?.textContent).toContain("50 more lines");
    const iconBtns = root.querySelectorAll(".people-head .people-ibtn");
    for (const b of iconBtns) expect(b.querySelector("svg[aria-hidden='true']")).not.toBeNull();
  });

  it("keeps the requests footer in the no-contacts state", async () => {
    const { root } = build({
      collabContacts: vi.fn(async () => []),
      chatList: vi.fn(async () => []),
    });
    await flush();
    expect(root.querySelector(".people-empty .people-requests")?.textContent).toContain(
      "1 connect request waiting",
    );
  });

  it("says who is not a contact, with the login isolated", async () => {
    const { root } = build({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"], { unreachable: ["zed"] })]),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const note = [...root.querySelectorAll(".people-thread .people-note")].find((n) =>
      n.textContent?.includes("zed"),
    );
    expect(note?.textContent).toBe("@zed isn't your contact: you can't reach them.");
    expect(note?.querySelector("bdi")?.textContent).toBe("@zed");
  });

  it("says a blocked contact is blocked, with no role in the header", async () => {
    const { root } = build({
      collabContacts: vi.fn(async () => [
        contact("bob", { state: "blocked", roles: { "github.com/o/r": "live-edit" } }),
      ]),
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"], { unreachable: ["bob"] })]),
    });
    await flush();
    rowFor(root, "@bob").click();
    await flush();
    const note = [...root.querySelectorAll(".people-thread .people-note")].find((n) =>
      n.textContent?.includes("blocked"),
    );
    expect(note?.textContent).toBe("@bob is blocked — unblock them to message or call.");
    expect(root.querySelector(".people-head-sub")?.textContent).not.toContain("Live edit");
    expect(root.querySelector(".people-head-sub")?.textContent).not.toContain("·");
  });

  it("shows a failed sign-in in the signed-out state", async () => {
    const { root } = build({
      collabStatus: vi.fn(async () => ({ state: "signed-out" })),
      collabSignIn: vi.fn(async () => Promise.reject(new Error("x"))),
    });
    await flush();
    byLabel(root, "Sign in with GitHub").click();
    await flush();
    expect(root.querySelector(".people-empty .people-error")?.textContent).toContain("Couldn't");
  });

  it("refreshes the popover's projects without losing its text", async () => {
    const { root, handlers } = build();
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    byLabel(root, "Request").click();
    const ask = root.querySelector<HTMLTextAreaElement>(
      ".people-pop textarea",
    ) as HTMLTextAreaElement;
    ask.value = "typed";
    expect(root.querySelectorAll(".people-pop option").length).toBe(1);
    // Bob grants one more project: a work push carries it.
    handlers.work?.({
      cards: [],
      outgoing: [],
      shares: [],
      viewing: [],
      grants: {
        bob: [
          { key: "k1", name: "shared", role: "propose-edits" },
          { key: "k2", name: "other", role: "agent-chat" },
        ],
      },
    });
    await flush();
    expect(root.querySelector<HTMLTextAreaElement>(".people-pop textarea")?.value).toBe("typed");
    expect(root.querySelectorAll(".people-pop option").length).toBe(2);
  });

  it("clears the error after a later successful send", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error("x"))
      .mockResolvedValue({ conv: "d1", id: "n" });
    const { root } = build({ chatSend: send });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const input = root.querySelector<HTMLTextAreaElement>(".people-input") as HTMLTextAreaElement;
    const enter = (): void => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    };
    input.value = "a";
    enter();
    await flush();
    expect(root.querySelector<HTMLElement>(".people-error--slot")?.hidden).toBe(false);
    enter();
    await flush();
    expect(root.querySelector<HTMLElement>(".people-error--slot")?.hidden).toBe(true);
  });
});

describe("read-only sharing", () => {
  const withRole = [contact("bob", { name: "Bob Test", roles: { k1: "viewer" } }), contact("sara")];
  const openBob = async (over: Record<string, unknown> = {}) => {
    const h = build({ collabContacts: vi.fn(async () => withRole), ...over });
    await flush();
    rowFor(h.root, "Bob Test").click();
    await flush();
    return h;
  };
  const viewing = (over: Record<string, unknown> = {}) => ({
    id: "v1",
    login: "bob",
    kind: "terminal" as const,
    title: "Build log",
    state: "live" as const,
    seq: 0,
    at: NOW,
    ...over,
  });

  it("subscribes to work pushes once", async () => {
    const { api, handlers } = await openBob();
    handlers.work?.({ cards: [], outgoing: [], shares: [], viewing: [] });
    handlers.chat?.({ list: true });
    await flush();
    expect(api.onWork).toHaveBeenCalledTimes(1);
    expect(api.onWorkViewing).toHaveBeenCalledTimes(1);
  });

  it("offers Share view only to a contact with a role", async () => {
    const { root } = await openBob();
    expect(byLabel(root, "Share view")).toBeTruthy();
    rowFor(root, "sara").click();
    await flush();
    expect([...root.querySelectorAll("button")].some((b) => b.textContent === "Share view")).toBe(
      false,
    );
  });

  it("starts a share for a session or terminal and stops it from the pill", async () => {
    const shares = [{ id: "s1", login: "bob", kind: "terminal", title: "Build log", at: NOW }];
    const { root, api, handlers } = await openBob({
      listSessions: vi.fn(async () => [
        { id: "ses1", project: "shared", state: "running" },
        { id: "ses2", project: null, state: "running" },
        { id: "ses3", project: "old", state: "done" },
      ]),
      workspaceSnapshot: vi.fn(async () => ({
        tabs: [
          { id: "t1", kind: "terminal", title: "", project: "shared" },
          { id: "w", kind: "web" },
        ],
      })),
    });
    byLabel(root, "Share view").click();
    await flush();
    const targets = [...root.querySelectorAll<HTMLButtonElement>(".people-share-targets button")];
    expect(targets.map((t) => t.textContent)).toEqual([
      "Agent session · shared",
      "Terminal · shared",
    ]);
    targets[0]?.click();
    expect(api.workShareStart).toHaveBeenCalledWith({ login: "bob", sessionId: "ses1" });
    await flush();
    byLabel(root, "Share view").click();
    await flush();
    root.querySelectorAll<HTMLButtonElement>(".people-share-targets button")[1]?.click();
    expect(api.workShareStart).toHaveBeenCalledWith({ login: "bob", terminalId: "t1" });

    handlers.work?.({ cards: [], outgoing: [], shares, viewing: [] });
    await flush();
    expect(root.querySelector(".people-share-pill")?.textContent).toContain("Sharing Build log");
    byLabel(root, "Stop").click();
    expect(api.workShareStop).toHaveBeenCalledWith({ id: "s1" });
  });

  it("shows a viewing share as a card, opens it and follows pushes as text", async () => {
    const XSS = "<img src=x onerror=alert(1)>\u202E hi";
    let body = XSS;
    const { root, handlers, api } = await openBob({
      workViewing: vi.fn(async () => [{ ...viewing(), text: body }]),
    });
    handlers.viewing?.({ viewing: [viewing()] });
    await flush();
    expect(root.querySelector(".people-share-card")?.textContent).toContain(
      "is sharing Build log (read only)",
    );
    (root.querySelector(".people-share-card .people-link") as HTMLElement).click();
    await flush();
    expect(api.workViewing).toHaveBeenCalledWith({ id: "v1" });
    const pre = () => root.querySelector(".people-share-text") as HTMLElement;
    expect(pre().textContent).toBe("<img src=x onerror=alert(1)> hi");
    expect(root.querySelector(".people-share-text img")).toBeNull();
    body = "second";
    handlers.viewing?.({ viewing: [viewing({ seq: 1 })] });
    await flush();
    expect(pre().textContent).toBe("second");
    handlers.viewing?.({ viewing: [viewing({ seq: 1, state: "stopped" })] });
    await flush();
    expect(root.textContent).toContain("Sharing stopped");
    handlers.viewing?.({ viewing: [] });
    await flush();
    expect(root.querySelector(".people-share-card")).toBeNull();
  });

  it("lists shares in the profile", async () => {
    const { root, handlers } = await openBob();
    handlers.viewing?.({ viewing: [viewing()] });
    await flush();
    expect(root.querySelector(".people-profile")?.textContent).toContain("Read-only sharing");
    expect(root.querySelector(".people-profile")?.textContent).toContain("Build log");
  });
});

describe("outgoing work", () => {
  const out = (over: Record<string, unknown> = {}) => ({
    id: "o1",
    kind: "agent-msg" as const,
    login: "bob",
    project: "shared",
    state: "sent" as const,
    at: NOW,
    ...over,
  });
  const openBob = async (over: Record<string, unknown> = {}) => {
    const h = build(over);
    await flush();
    rowFor(h.root, "Bob Test").click();
    await flush();
    return h;
  };
  const snap = (outgoing: unknown[]) => ({ cards: [], outgoing, shares: [], viewing: [] });

  it("shows what I sent a contact's agent, then its reply as text", async () => {
    let reply: string | undefined;
    const { root, handlers, api } = await openBob({
      workBody: vi.fn(async () => ({
        id: "o1",
        text: "please run tests",
        ...(reply === undefined ? {} : { reply }),
      })),
    });
    handlers.work?.(snap([out()]));
    await flush();
    const card = () => root.querySelector(".people-out-card") as HTMLElement;
    expect(api.workBody).toHaveBeenCalledWith({ id: "o1" });
    expect(card().textContent).toContain("please run tests");
    expect(card().textContent).toContain("agent");
    expect(card().textContent).toContain("sent");
    reply = "<b>done</b> \u202E ok";
    handlers.work?.(snap([out({ state: "replied", hasReply: true })]));
    await flush();
    expect(card().textContent).toContain("replied");
    expect(root.querySelector(".people-out-reply")?.textContent).toBe("<b>done</b>  ok");
    expect(root.querySelector(".people-out-reply b")).toBeNull();
  });

  it("says why their Jarvis declined, or that it never answered", async () => {
    const { root, handlers } = await openBob();
    handlers.work?.(snap([out({ id: "o1", state: "refused", detail: "no-access" })]));
    await flush();
    const note = () => root.querySelector(".people-out-note")?.textContent ?? "";
    expect(note()).toContain("@bob");
    expect(note()).toContain("Jarvis declined: you don't have access to this project");
    handlers.work?.(snap([out({ id: "o1", state: "no-answer" })]));
    await flush();
    expect(note()).toContain("No answer from");
    expect(note()).toContain("they may need to update");
  });

  it("does not re-ask for a body that failed until its state changes", async () => {
    const { handlers, api } = await openBob();
    handlers.work?.(snap([out()]));
    await flush();
    handlers.work?.(snap([out()]));
    await flush();
    expect(api.workBody).toHaveBeenCalledTimes(1);
    handlers.work?.(snap([out({ state: "replied", hasReply: true })]));
    await flush();
    expect(api.workBody).toHaveBeenCalledTimes(2);
  });

  it("shows an edit proposal and ignores other contacts' items", async () => {
    const { root, handlers } = await openBob();
    handlers.work?.(
      snap([
        out({ id: "e1", kind: "edit", title: "Fix typo", state: "applied" }),
        out({ id: "x", login: "sara" }),
      ]),
    );
    await flush();
    const cards = root.querySelectorAll(".people-out-card");
    expect(cards).toHaveLength(1);
    expect(cards[0]?.textContent).toContain("Edit for");
    expect(cards[0]?.textContent).toContain("Fix typo");
    expect(cards[0]?.textContent).toContain("applied");
  });
});

describe("people view: presence statuses", () => {
  afterEach(() => resetStatusStore());

  it("rows, the chat header and the profile show the status; out of office adds a banner", async () => {
    let push: ((u: unknown) => void) | undefined;
    initStatusStore({
      statusGet: vi.fn(async () => ({
        mine: { chosen: "available", shown: "available" },
        contacts: { bob: { status: "ooo", message: { emoji: "🌴", text: "Back on Sunday" } } },
      })),
      statusSet: vi.fn(),
      onStatus: vi.fn((cb: (u: unknown) => void) => {
        push = cb;
      }),
    } as never);
    const { root } = build();
    await flush();
    const row = rowFor(root, "Bob Test");
    expect(row.querySelector(".people-row-sub")?.textContent).toBe(
      "Out of office · 🌴 Back on Sunday",
    );
    expect(row.querySelector(".status-dot")?.getAttribute("aria-label")).toBe("Out of office");
    // Sara is offline: the grey dot, whatever she sent.
    expect(rowFor(root, "sara").querySelector(".status-dot")?.getAttribute("aria-label")).toBe(
      "Offline",
    );
    row.click();
    await flush();
    const banner = root.querySelector(".status-ooo-banner") as HTMLElement;
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain("Bob Test is out of office");
    expect(root.querySelector(".people-head-sub")?.textContent).toContain("Out of office");
    // Back: the banner goes with the next push.
    push?.({
      mine: { chosen: "available", shown: "available" },
      contacts: { bob: { status: "available" } },
    });
    expect(banner.hidden).toBe(true);
    expect(rowFor(root, "Bob Test").querySelector(".status-dot")?.getAttribute("aria-label")).toBe(
      "Available",
    );
  });
});

describe("people chat, Slack-style (beta 2)", () => {
  const open = async (over: Record<string, unknown> = {}) => {
    const built = build(over);
    await flush();
    rowFor(built.root, "Bob Test").click();
    await flush();
    return built;
  };
  const rowOf = (root: HTMLElement, id: string): HTMLElement =>
    root.querySelector(`.people-thread [data-id="${id}"]`) as HTMLElement;
  const key = (target: Element, k: string, init: KeyboardEventInit = {}) =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }),
    );

  it("renders formatting, and a peer's HTML stays text", async () => {
    const { root } = await open({
      chatMessages: vi.fn(async () => [
        msg("m1", { text: "**bold** and <img src=x onerror=alert(1)> [x](javascript:alert(1))" }),
      ]),
    });
    const body = root.querySelector(".people-thread .people-msg") as HTMLElement;
    expect(body.querySelector("strong")?.textContent).toBe("bold");
    expect(body.querySelector("img,a")).toBeNull();
    expect(body.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("opens a link through the guarded open-external path", async () => {
    const { root, api } = await open({
      chatMessages: vi.fn(async () => [msg("m1", { text: "see https://example.com/x" })]),
    });
    (root.querySelector(".chat-link") as HTMLElement).click();
    expect(api.plansOpenLink).toHaveBeenCalledWith("https://example.com/x");
  });

  it("toggles a reaction: yours is highlighted, a click removes it", async () => {
    const { root, api } = await open({
      chatMessages: vi.fn(async () => [
        msg("m1", { reactions: [{ emoji: "👍", count: 2, mine: true, by: ["me", "bob"] }] }),
      ]),
    });
    const chip = root.querySelector(".chat-react") as HTMLButtonElement;
    expect(chip.classList.contains("is-mine")).toBe(true);
    expect(chip.textContent).toBe("👍2");
    chip.click();
    expect(api.chatReact).toHaveBeenCalledWith({ conv: "d1", id: "m1", emoji: "👍", on: false });
  });

  it("edits only your own message, in place, and shows (edited)", async () => {
    const { root, api } = await open({
      chatMessages: vi.fn(async () => [
        msg("m1", { text: "theirs" }),
        msg("m2", { from: "me", mine: true, text: "mine", at: NOW + 1, edited: true }),
      ]),
    });
    expect(rowOf(root, "m1").querySelector('[aria-label="Edit"]')).toBeNull();
    expect(rowOf(root, "m2").textContent).toContain("(edited)");
    (rowOf(root, "m2").querySelector('[aria-label="Edit"]') as HTMLButtonElement).click();
    const box = root.querySelector(".chat-edit .chat-input") as HTMLTextAreaElement;
    expect(box.value).toBe("mine");
    box.value = "mine, fixed";
    key(box, "Enter");
    expect(api.chatEdit).toHaveBeenCalledWith({ conv: "d1", id: "m2", text: "mine, fixed" });
  });

  it("edits in the main composer's own box: toolbar, emoji, mentions, no attach, Esc cancels", async () => {
    const { root, api } = await open({
      chatMessages: vi.fn(async () => [msg("m2", { from: "me", mine: true, text: "mine" })]),
    });
    (rowOf(root, "m2").querySelector('[aria-label="Edit"]') as HTMLButtonElement).click();
    const comp = root.querySelector(".chat-edit .chat-comp") as HTMLElement;
    expect(comp).not.toBeNull();
    expect(comp.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(comp.querySelector('[data-pop="emoji"]')).not.toBeNull();
    expect(comp.querySelector('[aria-label="Mention"]')).not.toBeNull();
    expect(comp.querySelector(".chat-plus")).toBeNull();
    expect(comp.querySelector('[data-pop="gif"]')).toBeNull();
    expect(comp.querySelector(".chat-send-2")).toBeNull();
    const box = comp.querySelector(".chat-input") as HTMLTextAreaElement;
    // :shortcodes: are replaced like in the main box.
    box.value = "mine :joy:";
    key(box, "Enter");
    expect(api.chatEdit).toHaveBeenCalledWith({ conv: "d1", id: "m2", text: "mine 😂" });
    // The same composer element comes back for the next edit, and Esc cancels without a call.
    api.chatEdit.mockClear();
    await flush();
    (rowOf(root, "m2").querySelector('[aria-label="Edit"]') as HTMLButtonElement).click();
    expect(root.querySelector(".chat-edit .chat-comp")).toBe(comp);
    expect(root.querySelectorAll(".chat-edit .chat-comp")).toHaveLength(1);
    key(root.querySelector(".chat-edit .chat-input") as HTMLElement, "Escape");
    expect(root.querySelector(".chat-edit")).toBeNull();
    expect(api.chatEdit).not.toHaveBeenCalled();
  });

  it("deletes your own message after a confirm, and shows a tombstone", async () => {
    const { root, api } = await open({
      chatMessages: vi.fn(async () => [
        msg("m1", { from: "me", mine: true, text: "oops" }),
        msg("m2", { text: "", deleted: true, at: NOW + 1 }),
      ]),
    });
    expect(rowOf(root, "m2").textContent).toContain("message deleted");
    (rowOf(root, "m2").querySelector('[aria-label="More"]') as HTMLButtonElement | null)?.click();
    (rowOf(root, "m1").querySelector('[aria-label="More"]') as HTMLButtonElement).click();
    expect(root.querySelector(".chat-menu")?.textContent).not.toContain("Copy link");
    (rowOf(root, "m1").querySelector('[aria-label="More"]') as HTMLButtonElement).click();
    (rowOf(root, "m1").querySelector('[aria-label="More"]') as HTMLButtonElement).click();
    byLabel(root, "Delete message").click();
    expect(root.textContent).toContain("Delete this message for everyone?");
    byLabel(root.querySelector(".chat-menu") as HTMLElement, "Delete message").click();
    expect(api.chatDelete).toHaveBeenCalledWith({ conv: "d1", id: "m1" });
  });

  it("keeps replies in the thread panel and sends a reply into the thread", async () => {
    const { root, api } = await open({
      chatMessages: vi.fn(async () => [
        msg("p1", { text: "parent", replies: 2, lastReplyAt: NOW + 2, repliers: ["bob", "me"] }),
        msg("r1", { text: "first reply", thread: "p1", at: NOW + 1 }),
        msg("r2", { from: "me", mine: true, text: "second reply", thread: "p1", at: NOW + 2 }),
      ]),
    });
    const feed = root.querySelector(".people-thread") as HTMLElement;
    expect(feed.textContent).not.toContain("first reply");
    expect(feed.textContent).toContain("2 replies");
    (feed.querySelector(".chat-thread-sum") as HTMLButtonElement).click();
    const side = root.querySelector(".chat-side") as HTMLElement;
    expect(side.hidden).toBe(false);
    expect(side.textContent).toContain("first reply");
    expect(side.textContent).toContain("second reply");
    const reply = side.querySelector(".people-input") as HTMLTextAreaElement;
    reply.value = "third";
    key(reply, "Enter");
    await flush();
    expect(api.chatSend).toHaveBeenCalledWith({ conv: "d1", text: "third", thread: "p1" });
  });

  it("routes a dropped file to the composer it landed on and sends it with that target", async () => {
    const { root, api } = await open({
      filesOfferData: vi.fn(async () => ({ xfers: ["x"] })),
      chatMessages: vi.fn(async () => [
        msg("p1", { text: "parent", replies: 1, lastReplyAt: NOW + 1, repliers: ["bob"] }),
        msg("r1", { text: "reply", thread: "p1", at: NOW + 1 }),
      ]),
    });
    (root.querySelector(".chat-thread-sum") as HTMLButtonElement).click();
    const side = root.querySelector(".chat-side") as HTMLElement;
    const drop = (target: Element, file: File) => {
      const e = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], files: [file] } });
      target.dispatchEvent(e);
    };
    const chips = (host: Element) => host.querySelectorAll(".chat-pending-chip").length;
    drop(side.querySelector(".people-input") as Element, new File(["a"], "t.txt"));
    expect(chips(side)).toBe(1);
    drop(root.querySelector(".people-thread") as Element, new File(["b"], "m.txt"));
    expect(chips(side)).toBe(1);
    expect(root.querySelectorAll(".chat-pending-chip")).toHaveLength(2);
    // The thread's chip goes into the thread; the main one goes to the conversation.
    const reply = side.querySelector(".people-input") as HTMLTextAreaElement;
    key(reply, "Enter");
    await flush();
    // Reading the file is async; under a loaded run 20 ms was not always enough.
    await vi.waitFor(() => expect(api.filesOfferData).toHaveBeenCalled(), { timeout: 2000 });
    expect(api.filesOfferData).toHaveBeenCalledTimes(1);
    expect(api.filesOfferData).toHaveBeenCalledWith(
      expect.objectContaining({ conv: "d1", name: "t.txt", thread: "p1" }),
    );
  });

  it("sends a 20 MiB drop in ordered chunks, and a retry never re-sends what went", async () => {
    let failAt: number | undefined = 2;
    let calls = 0;
    const { root, api } = await open({
      filesOfferData: vi.fn(async () => {
        calls += 1;
        if (failAt !== undefined && calls === failAt) throw new Error("boom");
        return { xfers: [] };
      }),
    });
    const drop = (file: File) => {
      const e = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "dataTransfer", { value: { types: ["Files"], files: [file] } });
      (root.querySelector(".people-thread") as Element).dispatchEvent(e);
    };
    drop(new File(["a"], "a.txt"));
    drop(new File([new Uint8Array(20 * 1024 * 1024)], "big.bin"));
    drop(new File(["c"], "c.txt"));
    expect(root.querySelectorAll(".chat-pending-chip")).toHaveLength(3);
    const input = [...root.querySelectorAll<HTMLTextAreaElement>(".people-input")].find(
      (n) => n.closest(".chat-side") === null,
    ) as HTMLTextAreaElement;
    key(input, "Enter");
    await new Promise((r) => setTimeout(r, 400));
    // a went; big failed on its second chunk: a is gone from the chips, big and c stay.
    expect(root.querySelectorAll(".chat-pending-chip")).toHaveLength(2);
    failAt = undefined;
    calls = 0;
    api.filesOfferData.mockClear();
    key(input, "Enter");
    await new Promise((r) => setTimeout(r, 800));
    const sent = (api.filesOfferData.mock.calls as unknown as unknown[][]).map((c) => c[0]) as {
      name: string;
      data: string;
      part?: { id: string; index: number; last: boolean };
    }[];
    expect(sent.map((c) => c.name)).toEqual(["big.bin", "big.bin", "big.bin", "c.txt"]);
    expect(sent.slice(0, 3).map((c) => c.part?.index)).toEqual([0, 1, 2]);
    expect(sent.slice(0, 3).map((c) => c.part?.last)).toEqual([false, false, true]);
    expect(new Set(sent.slice(0, 3).map((c) => c.part?.id)).size).toBe(1);
    expect(sent[3]?.part).toBeUndefined();
    // Every request stays under one 16 MiB control frame.
    for (const c of sent) expect(c.data.length).toBeLessThan(12 * 1024 * 1024);
    expect(root.querySelectorAll(".chat-pending-chip")).toHaveLength(0);
  });

  it("shows who is typing, then forgets it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      const { root, handlers } = await open();
      handlers.typing?.({ conv: "d1", from: "bob" });
      const line = root.querySelector(".chat-typing") as HTMLElement;
      expect(line.hidden).toBe(false);
      expect(line.textContent).toContain("is typing…");
      vi.advanceTimersByTime(7_000);
      expect(line.hidden).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows typing in a thread under the thread panel only, and main typing in the main column only", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    try {
      const { root, handlers, api } = await open({
        chatMessages: vi.fn(async () => [
          msg("p1", { text: "parent", replies: 1, lastReplyAt: NOW + 1, repliers: ["bob"] }),
          msg("r1", { text: "reply", thread: "p1", at: NOW + 1 }),
        ]),
      });
      (root.querySelector(".chat-thread-sum") as HTMLButtonElement).click();
      const main = root.querySelector(".people-main > .chat-typing") as HTMLElement;
      const side = root.querySelector(".chat-side .chat-typing") as HTMLElement;
      handlers.typing?.({ conv: "d1", from: "bob", thread: "p1" });
      expect(side.hidden).toBe(false);
      expect(side.textContent).toContain("is typing…");
      expect(main.hidden).toBe(true);
      handlers.typing?.({ conv: "d1", from: "bob", thread: "other" });
      handlers.typing?.({ conv: "d1", from: "bob" });
      expect(main.hidden).toBe(false);
      vi.advanceTimersByTime(7_000);
      expect(main.hidden).toBe(true);
      expect(side.hidden).toBe(true);
      // Typing a reply tells the others which thread.
      const reply = root.querySelector(".chat-side .people-input") as HTMLTextAreaElement;
      reply.value = "hi";
      reply.dispatchEvent(new Event("input", { bubbles: true }));
      expect(api.chatTyping).toHaveBeenCalledWith({ conv: "d1", thread: "p1" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("resizes the thread panel from its handle, within 320px and 60%, and remembers it", async () => {
    window.localStorage.removeItem("jarvis.chatSideWidth");
    const { root } = await open({
      chatMessages: vi.fn(async () => [
        msg("p1", { text: "parent", replies: 1, lastReplyAt: NOW + 1, repliers: ["bob"] }),
        msg("r1", { text: "reply", thread: "p1", at: NOW + 1 }),
      ]),
    });
    (root.querySelector(".chat-thread-sum") as HTMLButtonElement).click();
    const column = root.querySelector(".chat-main") as HTMLElement;
    const handle = root.querySelector(".chat-side .chat-side-handle") as HTMLElement;
    expect(handle).not.toBeNull();
    Object.defineProperty(column, "clientWidth", { configurable: true, value: 1000 });
    column.getBoundingClientRect = () => ({ left: 0, right: 1000 }) as DOMRect;
    const pointer = (type: string, clientX: number) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(ev, { clientX, pointerId: 1, button: 0 });
      handle.dispatchEvent(ev);
    };
    pointer("pointerdown", 620);
    pointer("pointermove", 550);
    expect(column.style.getPropertyValue("--chat-side-w")).toBe("450px");
    pointer("pointermove", 100);
    expect(column.style.getPropertyValue("--chat-side-w")).toBe("600px");
    pointer("pointermove", 990);
    expect(column.style.getPropertyValue("--chat-side-w")).toBe("320px");
    pointer("pointermove", 700);
    pointer("pointerup", 700);
    expect(window.localStorage.getItem("jarvis.chatSideWidth")).toBe("320");
  });

  it("draws message times in the chosen time format, and redraws when it changes", async () => {
    const at = new Date(2024, 2, 5, 15, 7).getTime();
    noteChatPrefs({ timeFormat: "24h" });
    try {
      const { root } = await open({
        chatMessages: vi.fn(async () => [msg("m1", { at })]),
      });
      const time = () => rowOf(root, "m1").querySelector(".chat-t")?.textContent;
      expect(time()).toBe("15:07");
      noteChatPrefs({ timeFormat: "12h" });
      expect(time()).toMatch(/^0?3:07\s?PM$/i);
    } finally {
      noteChatPrefs({ timeFormat: "auto" });
    }
  });

  it("scrolls a new message into view only for a reader at the bottom", async () => {
    let list = [msg("m1")];
    const { root, handlers } = await open({ chatMessages: vi.fn(async () => list) });
    const feed = root.querySelector(".people-thread") as HTMLElement;
    let top = 0;
    Object.defineProperty(feed, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(feed, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(feed, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = v;
      },
    });
    // Reading history: a new message leaves the view where it is.
    top = 300;
    feed.dispatchEvent(new Event("scroll"));
    list = [...list, msg("m2", { at: NOW + 1 })];
    handlers.chat?.({ conv: "d1" });
    await flush();
    expect(top).toBe(300);
    // At the bottom: follow it.
    top = 1600;
    feed.dispatchEvent(new Event("scroll"));
    list = [...list, msg("m3", { at: NOW + 2 })];
    handlers.chat?.({ conv: "d1" });
    await flush();
    expect(top).toBe(2000);
  });

  it("brings your own sent message into view even when you were reading history", async () => {
    let list = [msg("m1")];
    const { root, api } = await open({
      chatMessages: vi.fn(async () => list),
      chatSend: vi.fn(async () => {
        list = [...list, msg("m9", { from: "me", mine: true, at: NOW + 5 })];
        return { conv: "d1", id: "m9" };
      }),
    });
    const feed = root.querySelector(".people-thread") as HTMLElement;
    let top = 300;
    Object.defineProperty(feed, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(feed, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(feed, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = v;
      },
    });
    feed.dispatchEvent(new Event("scroll"));
    const box = root.querySelector(
      ".people-main > .chat-comp .people-input",
    ) as HTMLTextAreaElement;
    box.value = "mine";
    box.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await flush();
    await flush();
    expect(api.chatSend).toHaveBeenCalled();
    expect(top).toBe(2000);
  });

  it("keeps following a reader at the bottom when content below grows without a scroll", async () => {
    let list = [msg("m1")];
    const { root, handlers } = await open({ chatMessages: vi.fn(async () => list) });
    const feed = root.querySelector(".people-thread") as HTMLElement;
    let top = 1600;
    let height = 2000;
    Object.defineProperty(feed, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(feed, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(feed, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = v;
      },
    });
    feed.dispatchEvent(new Event("scroll"));
    // A clip's metadata loads: 500 px more below, and no scroll event fires.
    height = 2500;
    list = [...list, msg("m2", { at: NOW + 1 })];
    handlers.chat?.({ conv: "d1" });
    await flush();
    expect(top).toBe(2500);
  });

  it("scrolls to the latest message when the People tab comes back into sight", async () => {
    let list = [msg("m1")];
    const { root, handlers } = await open({ chatMessages: vi.fn(async () => list) });
    const feed = root.querySelector(".people-thread") as HTMLElement;
    let top = 0;
    Object.defineProperty(feed, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(feed, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(feed, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = v;
      },
    });
    (document.getElementById("view-people") as HTMLElement).hidden = true;
    list = [...list, msg("m2", { at: NOW + 1 })];
    handlers.chat?.({ conv: "d1" });
    await flush();
    expect(top).toBe(0);
    (document.getElementById("view-people") as HTMLElement).hidden = false;
    await flush();
    expect(top).toBe(2000);
  });

  it("draws the unread line before the first unread message", async () => {
    const { root } = await open({
      chatMessages: vi.fn(async () => [
        msg("m1", { text: "old" }),
        msg("m2", { text: "new one", unread: true, at: NOW + 1 }),
      ]),
    });
    const line = root.querySelector(".chat-unread-line") as HTMLElement;
    expect(line.nextElementSibling?.getAttribute("data-id")).toBe("m2");
  });

  it("lists pinned messages in the header and searches the conversation", async () => {
    const { root } = await open({
      chatMessages: vi.fn(async () => [
        msg("m1", { text: "alpha release", pinned: true }),
        msg("m2", { text: "beta notes", at: NOW + 1 }),
      ]),
    });
    const pins = root.querySelector(".chat-pins-btn") as HTMLButtonElement;
    expect(pins.textContent).toContain("1 pinned");
    pins.click();
    expect(root.querySelector(".chat-pins")?.textContent).toContain("alpha release");
    byLabel(root, "Search this conversation").click();
    const search = root.querySelector(".chat-search-input") as HTMLInputElement;
    search.value = "beta";
    search.dispatchEvent(new Event("input"));
    expect(rowOf(root, "m1")).toBeNull();
    expect(rowOf(root, "m2")).not.toBeNull();
    expect(root.querySelector(".chat-search-n")?.textContent).toBe("1 result");
  });

  it("explains how to add a GIPHY key when there is none", async () => {
    const { root, opts } = await open();
    byLabel(root, "GIF").click();
    await flush();
    expect(root.querySelector(".chat-gifpop")?.textContent).toContain("GIPHY API key");
    byLabel(root.querySelector(".chat-gifpop") as HTMLElement, "Open Settings").click();
    expect(opts.onOpenCollabSettings).toHaveBeenCalled();
  });

  it("autocompletes a mention from the conversation's people", async () => {
    const { root } = await open();
    const input = root.querySelector(".people-input") as HTMLTextAreaElement;
    input.value = "hi @bo";
    input.setSelectionRange(6, 6);
    input.dispatchEvent(new Event("input"));
    const pop = root.querySelector(".chat-mentionpop") as HTMLElement;
    expect(pop.textContent).toContain("@bob");
    expect(pop.textContent).toContain("@bob-agent");
    key(input, "Enter");
    expect(input.value).toBe("hi @bob ");
    expect(root.querySelector(".chat-mentionpop")).toBeNull();
  });

  it("formats with ⌘B and the toolbar, and hides the toolbar with Aa", async () => {
    const { root } = await open();
    const input = root.querySelector(".people-input") as HTMLTextAreaElement;
    input.value = "make bold";
    input.setSelectionRange(5, 9);
    key(input, "b", { metaKey: true });
    expect(input.value).toBe("make **bold**");
    byLabel(root, "Hide formatting").click();
    expect((root.querySelector(".chat-tb") as HTMLElement).hidden).toBe(true);
    for (const label of [
      "Bold",
      "Italic",
      "Underline",
      "Strikethrough",
      "Link",
      "Numbered list",
      "Bulleted list",
      "Quote",
      "Code",
      "Code block",
    ]) {
      expect(root.querySelector(`.chat-tb [aria-label^="${label}"]`)).not.toBeNull();
    }
  });

  it("schedules a message for later and lists it", async () => {
    const { root, api } = await open();
    const input = root.querySelector(".people-input") as HTMLTextAreaElement;
    input.value = "ping later";
    input.dispatchEvent(new Event("input"));
    byLabel(root, "Send later").click();
    const later = root.querySelector(".chat-laterpop") as HTMLElement;
    expect(later.textContent).toContain("When ");
    ([...later.querySelectorAll(".chat-mrow")][0] as HTMLElement).click();
    await flush();
    const call = (api.chatSchedule as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as {
      conv: string;
      text: string;
      sendAt: number;
    };
    expect(call).toMatchObject({ conv: "d1", text: "ping later" });
    expect(call.sendAt).toBeGreaterThan(Date.now() + 29 * 60_000);
    expect(input.value).toBe("");
  });

  it("opens the emoji picker, moves with the keyboard and closes with Esc", async () => {
    const { root } = await open();
    byLabel(root, "Emoji").click();
    const picker = root.querySelector(".chat-emoji") as HTMLElement;
    const search = picker.querySelector("input") as HTMLInputElement;
    search.value = "rocket";
    search.dispatchEvent(new Event("input"));
    key(search, "Enter");
    const input = root.querySelector(".people-input") as HTMLTextAreaElement;
    expect(input.value).toBe("🚀");
    byLabel(root, "Emoji").click();
    key(root.querySelector(".chat-emoji") as HTMLElement, "Escape");
    expect(root.querySelector(".chat-emoji")).toBeNull();
  });

  it("runs /call from the composer", async () => {
    const { root, opts } = await open();
    const input = root.querySelector(".people-input") as HTMLTextAreaElement;
    input.value = "/call";
    key(input, "Enter");
    expect(opts.startCall).toHaveBeenCalledWith(["bob"], "audio");
  });

  it("marks a message unread and keeps it unread while the conversation is open", async () => {
    const { root, api } = await open({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"], { unread: 1 })]),
      chatMessages: vi.fn(async () => [msg("m1", { text: "read me later" })]),
    });
    expect(api.chatMarkRead).toHaveBeenCalledTimes(1);
    (rowOf(root, "m1").querySelector('[aria-label="More"]') as HTMLButtonElement).click();
    byLabel(root, "Mark unread").click();
    expect(api.chatMarkUnread).toHaveBeenCalledWith({ conv: "d1", id: "m1" });
    await flush();
    // The refresh after it does not mark it read again.
    expect(api.chatMarkRead).toHaveBeenCalledTimes(1);
    expect(
      root.querySelector(".chat-unread-line")?.nextElementSibling?.getAttribute("data-id"),
    ).toBe("m1");
  });
});

describe("people chat: recordings belong to their conversation (beta 2)", () => {
  const stops: Array<() => void> = [];
  let track: { stop: ReturnType<typeof vi.fn> };
  beforeEach(() => {
    track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] };
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: vi.fn(async () => stream) },
      configurable: true,
    });
    class FakeRecorder extends EventTarget {
      static isTypeSupported = () => true;
      state: "inactive" | "recording" = "inactive";
      start(): void {
        this.state = "recording";
      }
      stop(): void {
        this.state = "inactive";
        const data = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2])]);
        this.dispatchEvent(Object.assign(new Event("dataavailable"), { data }));
        this.dispatchEvent(new Event("stop"));
      }
    }
    vi.stubGlobal("MediaRecorder", FakeRecorder);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const s of stops.splice(0)) s();
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const start = async () => {
    const built = build({
      chatArmClip: vi.fn(async () => true),
      filesOfferClip: vi.fn(async () => ({ xfers: ["x"] })),
    });
    await flush();
    rowFor(built.root, "Bob Test").click();
    await flush();
    byLabel(built.root, "Record voice message").click();
    await settle();
    expect(built.root.querySelector(".chat-rec")?.hasAttribute("hidden")).toBe(false);
    return built;
  };

  it("sends a finished clip to the conversation it was recorded in", async () => {
    const { root, api } = await start();
    byLabel(root, "Stop and send").click();
    await vi.waitFor(
      () =>
        expect(api.filesOfferClip).toHaveBeenCalledWith(
          expect.objectContaining({ conv: "d1", kind: "voice" }),
        ),
      10_000,
    );
    expect(track.stop).toHaveBeenCalled();
  });

  it("drops the recording and releases the microphone when another conversation opens", async () => {
    const { root, api } = await start();
    rowFor(root, "sara").click();
    await settle();
    expect(track.stop).toHaveBeenCalled();
    expect(api.filesOfferClip).not.toHaveBeenCalled();
    expect((root.querySelector(".chat-rec") as HTMLElement).hidden).toBe(true);
  });

  it("drops the recording when the People view is hidden (another route)", async () => {
    const { api } = await start();
    (document.getElementById("view-people") as HTMLElement).hidden = true;
    await new Promise((r) => setTimeout(r, 300));
    expect(track.stop).toHaveBeenCalled();
    expect(api.filesOfferClip).not.toHaveBeenCalled();
  });
});

describe("people chat: clip players are bounded (beta 2)", () => {
  it("revokes a dropped player's blob URL and refuses a clip longer than any recording", async () => {
    const created: string[] = [];
    const revoked: string[] = [];
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: () => {
          created.push(`blob:${created.length}`);
          return created.at(-1) as string;
        },
        revokeObjectURL: (u: string) => revoked.push(u),
      }),
    );
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    const media: HTMLMediaElement[] = [];
    const add = HTMLMediaElement.prototype.addEventListener;
    vi.spyOn(HTMLMediaElement.prototype, "addEventListener").mockImplementation(function (
      this: HTMLMediaElement,
      ...args: Parameters<typeof add>
    ) {
      if (!media.includes(this)) media.push(this);
      return add.apply(this, args);
    });
    const clip = (n: number) => ({
      xfer: `x${String(n).padStart(21, "0")}`,
      conv: "d1",
      peer: "bob",
      direction: "out",
      name: `voice-message-20261203-1400${String(n % 60).padStart(2, "0")}.webm`,
      size: 10,
      sha256: "0".repeat(64),
      state: "done",
      received: 10,
      createdAt: NOW + n,
      updatedAt: NOW + n,
    });
    let transfers = [clip(0)];
    const { root, handlers } = build({
      filesList: vi.fn(async () => transfers),
      filesMedia: vi.fn(async () => ({ mime: "audio/webm", data: btoa("\x1a\x45\xdf\xa3") })),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const play = root.querySelector(".chat-voice .chat-play") as HTMLButtonElement;
    play.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(created).toEqual(["blob:0"]);
    // A media element that says it is 10 minutes long is refused.
    const m = media[0] as HTMLMediaElement;
    Object.defineProperty(m, "duration", { value: 600, configurable: true });
    m.dispatchEvent(new Event("loadedmetadata"));
    expect(play.disabled).toBe(true);
    expect(root.querySelector(".chat-voice")?.textContent).toContain("Can't be played here");
    // 60 newer clips push the first player out of the cache: its URL is revoked.
    transfers = Array.from({ length: 60 }, (_, n) => clip(n + 1));
    handlers.chat?.({ conv: "d1" });
    await new Promise((r) => setTimeout(r, 20));
    expect(revoked).toContain("blob:0");
    vi.unstubAllGlobals();
  });
});

describe("people chat: received images show inline", () => {
  const png = (state: string, over: Record<string, unknown> = {}) => ({
    xfer: "i".repeat(22),
    conv: "d1",
    peer: "bob",
    direction: "in",
    name: "x.png",
    size: 1000,
    sha256: "d".repeat(64),
    state,
    received: 1000,
    path: "/Users/me/Downloads/x.png",
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  });
  const open = async (t: Record<string, unknown>, media: unknown) => {
    const built = build({
      filesList: vi.fn(async () => [t]),
      filesMedia: vi.fn(async () => media),
    });
    await flush();
    rowFor(built.root, "Bob Test").click();
    await flush();
    await new Promise((r) => setTimeout(r, 20));
    return built;
  };

  it("renders a done image as an <img> with a data URL and its name", async () => {
    const { root } = await open(png("done"), {
      mime: "image/png",
      data: "iVBORw0KGgo=",
    });
    const img = root.querySelector(".chat-image img") as HTMLImageElement;
    expect(img.getAttribute("src")).toMatch(/^data:image\/png;base64,iVBOR/);
    expect(img.alt).toBe("x.png");
    expect(root.querySelector(".people-file")).toBeNull();
  });

  it("shows our own image too", async () => {
    const { root } = await open(png("done", { direction: "out", xfer: "o".repeat(22) }), {
      mime: "image/png",
      data: "iVBORw0KGgo=",
    });
    expect(root.querySelector(".chat-image img")).not.toBeNull();
  });

  it("falls back to the file card when the core has no picture", async () => {
    const { root } = await open(png("done", { xfer: "u".repeat(22) }), undefined);
    expect(root.querySelector(".chat-image img")).toBeNull();
    expect(root.querySelector(".people-file")).not.toBeNull();
  });

  it("never draws an SVG", async () => {
    const { root } = await open(png("done", { xfer: "s".repeat(22) }), {
      mime: "image/svg+xml",
      data: "PHN2Zy8+",
    });
    expect(root.querySelector(".chat-image img")).toBeNull();
    expect(root.querySelector(".people-file")).not.toBeNull();
  });

  it("keeps the cache within a byte budget: the oldest picture is fetched again", async () => {
    const big = "A".repeat(10_000_000);
    const ts = Array.from({ length: 7 }, (_, n) =>
      png("done", { xfer: `big${n}`.padEnd(22, "z"), name: `big${n}.png` }),
    );
    const filesMedia = vi.fn(async () => ({ mime: "image/png", data: big }));
    // jsdom would parse each 10 MB data URL; only the cache's accounting matters here.
    const srcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      configurable: true,
      get: () => "",
      set: () => undefined,
    });
    const { root, handlers } = build({
      filesList: vi.fn(async () => ts),
      filesMedia,
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    await new Promise((r) => setTimeout(r, 50));
    const first = filesMedia.mock.calls.filter(
      (c) => (c as unknown as [{ xfer: string }])[0].xfer === ts[0]?.xfer,
    ).length;
    handlers.chat?.({ conv: "d1" });
    await new Promise((r) => setTimeout(r, 50));
    const again = filesMedia.mock.calls.filter(
      (c) => (c as unknown as [{ xfer: string }])[0].xfer === ts[0]?.xfer,
    ).length;
    if (srcDesc) Object.defineProperty(HTMLImageElement.prototype, "src", srcDesc);
    expect(again).toBeGreaterThan(first);
  });

  it("the loading placeholder is named and busy", async () => {
    const { root } = build({
      filesList: vi.fn(async () => [png("done", { xfer: "p".repeat(22), name: "slow.png" })]),
      filesMedia: vi.fn(() => new Promise(() => undefined)),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const box = root.querySelector(".chat-image--loading") as HTMLElement;
    expect(box.getAttribute("role")).toBe("img");
    expect(box.getAttribute("aria-label")).toBe("slow.png");
    expect(box.getAttribute("aria-busy")).toBe("true");
  });

  it("an offered image keeps the file card with Accept", async () => {
    const { root } = await open(png("offered", { xfer: "f".repeat(22) }), {
      mime: "image/png",
      data: "iVBORw0KGgo=",
    });
    expect(root.querySelector(".chat-image")).toBeNull();
    expect(root.querySelector(".people-file")).not.toBeNull();
    expect(root.textContent).toContain("Accept");
  });
});

describe("people chat: bubbles (beta 5)", () => {
  const SHA = "c".repeat(64);
  const open = async (over: Record<string, unknown> = {}) => {
    const built = build(over);
    await flush();
    rowFor(built.root, "Bob Test").click();
    await flush();
    return built;
  };
  const row = (root: HTMLElement, id: string) =>
    root.querySelector(`.people-thread [data-id="${id}"]`) as HTMLElement;

  it("puts ours on the end side in the user bubble, theirs with the avatar once per run", async () => {
    const { root } = await open({
      chatMessages: vi.fn(async () => [
        msg("t1", { text: "one" }),
        msg("t2", { text: "two", at: NOW + 1 }),
        msg("m1", { from: "me", mine: true, text: "mine", at: NOW + 2 }),
      ]),
    });
    expect(row(root, "t1").querySelector(".collab-av")).not.toBeNull();
    expect(row(root, "t2").querySelector(".collab-av")).toBeNull();
    expect(row(root, "t2").querySelector(".people-av-gap")).not.toBeNull();
    // Their time under the last bubble of the run only.
    expect(row(root, "t1").querySelector(".chat-under")).toBeNull();
    expect(row(root, "t2").querySelector(".chat-under")?.textContent).toMatch(/\d:\d\d/);
    const mine = row(root, "m1");
    expect(mine.classList.contains("people-line--mine")).toBe(true);
    expect(mine.querySelector(".people-msg--mine")?.textContent).toBe("mine");
    expect(mine.querySelector(".collab-av")).toBeNull();
    // 1:1: no names over bubbles. Our receipt right after our run.
    expect(root.querySelector(".people-thread .chat-who")).toBeNull();
    expect(mine.nextElementSibling?.classList.contains("people-receipt")).toBe(true);
  });

  it("keeps an Arabic message inside its own bubble (dir=auto on the bubble only)", async () => {
    const { root } = await open({
      chatMessages: vi.fn(async () => [msg("a1", { text: "يا عم بطل لعب\nانا بقول ايه" })]),
    });
    const bubble = row(root, "a1").querySelector(".people-msg") as HTMLElement;
    expect(bubble.getAttribute("dir")).toBe("auto");
    expect(bubble.querySelector("[dir]")).toBeNull();
    expect(bubble.textContent).toContain("يا عم بطل لعب");
    expect(row(root, "a1").classList.contains("people-line--mine")).toBe(false);
  });

  it("names the sender over the first bubble of each run in a group", async () => {
    const { root } = build({
      chatList: vi.fn(async () => [
        conv("g1", ["me", "bob", "sara"], { kind: "group", title: "Team" }),
      ]),
      chatMessages: vi.fn(async () => [
        msg("b1", { text: "hi" }),
        msg("b2", { text: "again", at: NOW + 1 }),
        msg("s1", { from: "sara", text: "yo", at: NOW + 2 }),
      ]),
    });
    await flush();
    rowFor(root, "Team").click();
    await flush();
    const names = [...root.querySelectorAll(".people-thread .chat-who")].map((n) => n.textContent);
    expect(names).toEqual(["Bob Test", "@sara"]);
  });

  it("plays a phone's M4A voice note like a recorded one", async () => {
    const m4a = {
      xfer: "w".repeat(22),
      conv: "d1",
      peer: "bob",
      direction: "in",
      name: "voice-message-20261203-140000.m4a",
      size: 10,
      sha256: SHA,
      state: "done",
      received: 10,
      path: "/x",
      createdAt: NOW,
      updatedAt: NOW,
    };
    const { root } = await open({
      chatMessages: vi.fn(async () => [
        msg("v2", { text: `📎 voice-message-20261203-140000.m4a [att:${SHA}]` }),
      ]),
      filesList: vi.fn(async () => [m4a]),
    });
    expect(row(root, "v2").querySelector(".chat-voice .chat-play")).not.toBeNull();
  });

  it("shows a file or voice note inside its message, with the full action bar", async () => {
    const voice = {
      xfer: "v".repeat(22),
      conv: "d1",
      peer: "bob",
      direction: "in",
      name: "voice-message-20261203-140000.webm",
      size: 10,
      sha256: SHA,
      state: "done",
      received: 10,
      path: "/x",
      createdAt: NOW,
      updatedAt: NOW,
    };
    const { root } = await open({
      chatMessages: vi.fn(async () => [
        msg("v1", { text: `📎 voice-message-20261203-140000.webm [att:${SHA}]` }),
        msg("g1", { text: "[GIF 10x10] https://media2.giphy.com/media/a/giphy.gif", at: NOW + 1 }),
        msg("c1", { text: "```\ncode\n```", at: NOW + 2 }),
      ]),
      filesList: vi.fn(async () => [voice]),
    });
    expect(row(root, "v1").querySelector(".chat-voice")).not.toBeNull();
    // Shown once: inside its message, not as a row of its own.
    expect(root.querySelectorAll(".people-thread .chat-voice")).toHaveLength(1);
    for (const id of ["v1", "g1", "c1"]) {
      const labels = [...row(root, id).querySelectorAll(".chat-hover button")].map((b) =>
        b.getAttribute("aria-label"),
      );
      expect(labels).toEqual(["React", "Reply in thread", "Pin", "More"]);
    }
  });

  it("turns :shortcodes: into emoji when shown, and when typed and sent", async () => {
    const { root, api } = await open({
      chatMessages: vi.fn(async () => [msg("e1", { text: "lol :joy: and `:joy:` :nope:" })]),
    });
    expect(row(root, "e1").querySelector(".people-msg")?.textContent).toBe(
      "lol 😂 and :joy: :nope:",
    );
    const input = root.querySelector(".people-input") as HTMLTextAreaElement;
    input.value = "nice :ro";
    input.setSelectionRange(8, 8);
    input.dispatchEvent(new Event("input"));
    const pop = root.querySelector(".chat-codepop") as HTMLElement;
    expect(pop.textContent).toContain(":rocket:");
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(input.value).toBe("nice 🚀");
    input.value = "on :fire: :+1:";
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await flush();
    expect(api.chatSend).toHaveBeenLastCalledWith({ conv: "d1", text: "on 🔥 👍" });
  });
});

describe("people chat: notifications target (beta 5)", () => {
  it("tells main which conversation is in sight, and opens one a notification names", async () => {
    const { root, api } = build();
    await flush();
    const view = mountPeopleView(
      document.getElementById("people-root") as HTMLElement,
      api as unknown as PeopleApi,
      {
        onAddPerson: vi.fn(),
        onOpenInbox: vi.fn(),
        startCall: vi.fn(async () => undefined),
      },
    );
    await flush();
    view.open({ conv: "d1" });
    await flush();
    expect(view.viewing()).toBe("d1");
    expect(api.chatViewing).toHaveBeenLastCalledWith({ conv: "d1" });
    (document.getElementById("view-people") as HTMLElement).hidden = true;
    await flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(view.viewing()).toBeUndefined();
    expect(api.chatViewing).toHaveBeenLastCalledWith({ conv: null });
    void root;
  });
});

describe("people: the Calls page", () => {
  const H = (over: Record<string, unknown>) => ({
    call: "c",
    caller: "bob",
    direction: "in",
    peer: "bob",
    members: "bob,me",
    kind: "audio",
    outcome: "completed",
    startedAt: NOW - 3_600_000,
    endedAt: NOW - 3_600_000 + 600_000,
    ...over,
  });
  const history = [
    H({
      call: "c1",
      direction: "out",
      caller: "me",
      kind: "video",
      screen: true,
      answeredAt: NOW - 3_600_000 + 12_000,
    }),
    H({ call: "c2", outcome: "missed", startedAt: NOW - 1_800_000 }),
    H({
      call: "c3",
      members: "bob,me,sara",
      startedAt: NOW - 7_200_000,
      answeredAt: NOW - 7_200_000,
    }),
    H({
      call: "c4",
      peer: "sara",
      caller: "me",
      members: "me,sara",
      direction: "out",
      outcome: "declined",
      startedAt: NOW - 86_400_000 * 2,
    }),
  ];
  const openCalls = async (over: Record<string, unknown> = {}) => {
    const built = build({
      callStatus: vi.fn(async () => ({ dnd: false, calls: [], history })),
      chatList: vi.fn(async () => [
        conv("d1", ["me", "bob"]),
        conv("g1", ["me", "bob", "sara"], { kind: "group", title: "Team" }),
      ]),
      ...over,
    });
    await flush();
    byLabel(built.root, "Calls").click();
    await flush();
    return built;
  };
  const rows = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(".calls-row")];

  it("has Chats · Calls · Groups tabs; Groups lists only groups", async () => {
    const { root } = build({
      chatList: vi.fn(async () => [
        conv("g1", ["me", "bob", "sara"], { kind: "group", title: "Team" }),
      ]),
    });
    await flush();
    const tabs = [...root.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
    expect(tabs).toEqual(["Chats", "Calls", "Groups"]);
    byLabel(root, "Groups").click();
    await flush();
    expect(root.querySelector(".people-list")?.textContent).toContain("Team");
    expect(root.querySelector(".people-list")?.textContent).not.toContain("Bob Test");
  });

  it("lists the history by day with direction, video, screen shared, time and talk time", async () => {
    const { root } = await openCalls();
    const r = rows(root);
    expect(r).toHaveLength(4);
    // Names are wrapped in Unicode isolates; read without them.
    const text = r.map((x) => (x.textContent ?? "").replace(/[\u2066-\u2069]/g, ""));
    expect(text[0]).toContain("Missed voice call");
    expect(r[0]?.querySelector(".calls-sub")?.classList.contains("is-missed")).toBe(true);
    expect(text[1]).toContain("Outgoing · Video · screen shared");
    expect(text[1]).toContain("9m 48s");
    expect(text[2]).toContain("Incoming group call from Bob Test");
    expect(text[2]).toContain("Bob Test, @sara");
    expect(text[3]).toContain("Outgoing · declined");
    expect(text[3]).toContain("—");
    const days = [...root.querySelectorAll(".calls-day")].map((d) => d.textContent);
    // The newest call (c2) started 30 minutes before NOW: just after midnight that was yesterday.
    const newest = new Date(NOW - 1_800_000);
    expect(days[0]).toBe(
      newest.toDateString() === new Date().toDateString() ? "Today" : "Yesterday",
    );
  });

  it("filters: Missed (with its count), Incoming, Outgoing, Video", async () => {
    const { root } = await openCalls();
    const chip = (name: string) =>
      [...root.querySelectorAll<HTMLButtonElement>(".calls-chip")].find((c) =>
        c.textContent?.startsWith(name),
      ) as HTMLButtonElement;
    expect(chip("Missed").textContent).toBe("Missed1");
    chip("Missed").click();
    expect(rows(root)).toHaveLength(1);
    chip("Outgoing").click();
    expect(rows(root)).toHaveLength(2);
    chip("Video").click();
    expect(rows(root)).toHaveLength(1);
    chip("Incoming").click();
    expect(rows(root)).toHaveLength(2);
  });

  it("calls back an online contact through the call window, an offline one with a missed call", async () => {
    const { root, opts, api } = await openCalls();
    byLabel(rows(root)[0] as HTMLElement, "Call back").click();
    expect(opts.startCall).toHaveBeenCalledWith(["bob"], "audio");
    byLabel(rows(root)[3] as HTMLElement, "Call back").click();
    await flush();
    expect(api.chatOfflineCall).toHaveBeenCalledWith({ to: "sara", kind: "audio" });
    expect(root.querySelector(".calls-notice")?.textContent).toContain("is offline");
  });

  it("Message opens the 1:1 chat", async () => {
    const { root } = await openCalls();
    byLabel(rows(root)[0] as HTMLElement, "Message").click();
    await flush();
    expect(root.querySelector(".people-shell--calls")).toBeNull();
    expect(root.querySelector(".people-head")?.textContent).toContain("Bob Test");
  });

  it("finds a contact by name to call, with a big Call button", async () => {
    const { root, opts } = await openCalls();
    const search = root.querySelector<HTMLInputElement>(".calls-search-input") as HTMLInputElement;
    search.value = "sar";
    search.dispatchEvent(new Event("input"));
    const big = root.querySelector<HTMLButtonElement>(".calls-big") as HTMLButtonElement;
    expect(big.textContent).toContain("Call");
    expect(big.textContent).toContain("sara");
    search.value = "bob";
    search.dispatchEvent(new Event("input"));
    root.querySelector<HTMLButtonElement>(".calls-big")?.click();
    expect(opts.startCall).toHaveBeenCalledWith(["bob"], "audio");
  });

  it("pins and unpins people in Speed dial", async () => {
    const { root, opts } = await openCalls();
    byLabel(root.querySelector(".calls-right") as HTMLElement, "Add to speed dial").click();
    const pick = [...root.querySelectorAll<HTMLButtonElement>(".calls-pick-row")].find((b) =>
      b.textContent?.includes("Bob Test"),
    ) as HTMLButtonElement;
    pick.click();
    const tile = root.querySelector(".calls-fv:not(.calls-fv--add)") as HTMLElement;
    expect(tile.textContent).toContain("Bob Test");
    byLabel(tile, "Video call").click();
    expect(opts.startCall).toHaveBeenCalledWith(["bob"], "video");
    byLabel(tile, "Remove").click();
    expect(root.querySelector(".calls-fv:not(.calls-fv--add)")).toBeNull();
  });

  it("the profile's See all calls opens the page filtered to that person", async () => {
    const { root } = build({ callStatus: vi.fn(async () => ({ dnd: false, calls: [], history })) });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    byLabel(root.querySelector(".people-profile") as HTMLElement, "See all calls").click();
    await flush();
    expect(root.querySelector(".people-shell--calls")).not.toBeNull();
    expect(root.querySelector(".calls-peer")?.textContent).toContain("With");
    expect(rows(root).every((r) => r.textContent?.includes("Bob Test"))).toBe(true);
  });
});

describe("people chat: focus stays in the composer (beta 5 feedback)", () => {
  it("keeps the thread reply box focused after sending, and the main one too", async () => {
    const { root, api } = build({
      chatMessages: vi.fn(async () => [
        msg("p1", { text: "parent", replies: 1, lastReplyAt: NOW + 1, repliers: ["bob"] }),
        msg("r1", { text: "reply", thread: "p1", at: NOW + 1 }),
      ]),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    (root.querySelector(".chat-thread-sum") as HTMLButtonElement).click();
    const reply = root.querySelector(".chat-side .people-input") as HTMLTextAreaElement;
    reply.focus();
    reply.value = "another";
    reply.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await flush();
    await flush();
    expect(api.chatSend).toHaveBeenCalledWith({ conv: "d1", text: "another", thread: "p1" });
    expect(document.activeElement).toBe(root.querySelector(".chat-side .people-input"));
    const main = root.querySelector(
      ".people-main > .chat-comp .people-input",
    ) as HTMLTextAreaElement;
    main.focus();
    main.value = "hello";
    main.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await flush();
    await flush();
    expect(document.activeElement).toBe(main);
  });

  it("schedules with Jarvis's own picker (no native date input)", async () => {
    const { root, api } = build();
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const input = root.querySelector(".people-input") as HTMLTextAreaElement;
    input.value = "later";
    input.dispatchEvent(new Event("input"));
    byLabel(root, "Send later").click();
    const custom = [...root.querySelectorAll<HTMLElement>(".chat-mrow")].find((r) =>
      r.textContent?.startsWith("Custom"),
    ) as HTMLElement;
    custom.click();
    expect(root.querySelector('input[type="datetime-local"]')).toBeNull();
    const picker = root.querySelector(".chat-laterpop .dtp") as HTMLElement;
    expect(picker).not.toBeNull();
    (picker.querySelector(".dtp-qp:nth-child(2)") as HTMLButtonElement).click();
    await flush();
    expect(api.chatSchedule).toHaveBeenCalledWith(
      expect.objectContaining({ conv: "d1", text: "later", sendAt: expect.any(Number) }),
    );
  });
});

describe("People @x-agent in a chat message", () => {
  const sendText = async (root: HTMLElement, text: string) => {
    const input = root.querySelector<HTMLTextAreaElement>(".people-input") as HTMLTextAreaElement;
    input.value = text;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flush();
    return input;
  };
  const openChat = async (over: Record<string, unknown> = {}) => {
    const h = build(over);
    await flush();
    rowFor(h.root, "Bob Test").click();
    await flush();
    return h;
  };

  it("sends the message and a Request to bob's agent on his only granted project", async () => {
    const { root, api } = await openChat();
    await sendText(root, "@bob-agent why does the build fail?");
    expect(api.chatSendToAgent).toHaveBeenCalledWith({
      conv: "d1",
      text: "@bob-agent why does the build fail?",
      agent: "bob",
      project: "k1",
    });
    expect(api.chatSend).not.toHaveBeenCalled();
  });

  it("a plain mention of bob is just a message", async () => {
    const { root, api } = await openChat();
    await sendText(root, "@bob hi");
    expect(api.chatSend).toHaveBeenCalled();
    expect(api.chatSendToAgent).not.toHaveBeenCalled();
  });

  it("without a grant it says why and keeps the text", async () => {
    const { root, api } = await openChat({
      workCards: vi.fn(async () => ({
        cards: [],
        outgoing: [],
        shares: [],
        viewing: [],
        grants: { bob: [] },
      })),
    });
    const input = await sendText(root, "@bob-agent hi");
    expect(api.chatSendToAgent).not.toHaveBeenCalled();
    expect(root.textContent).toContain("hasn't given you access");
    expect(input.value).toBe("@bob-agent hi");
  });

  it("with two projects, asks which one first", async () => {
    const { root, api } = await openChat({
      workCards: vi.fn(async () => ({
        cards: [],
        outgoing: [],
        shares: [],
        viewing: [],
        grants: {
          bob: [
            { key: "k1", name: "shared", role: "agent-chat" },
            { key: "k2", name: "web", role: "live-edit" },
          ],
        },
      })),
    });
    await sendText(root, "@bob-agent hi");
    const menu = root.querySelector(".chat-agent-pick") as HTMLElement;
    expect(menu.textContent).toContain("Which of");
    const web = [...menu.querySelectorAll("button")].find((b) => b.textContent?.startsWith("web"));
    web?.click();
    await flush();
    expect(api.chatSendToAgent).toHaveBeenCalledWith(expect.objectContaining({ project: "k2" }));
  });

  it("shows where the request stands under my message, and the agent's reply as the agent", async () => {
    const { root } = await openChat({
      chatMessages: vi.fn(async () => [
        msg("m-ask-0001", { from: "me", mine: true, text: "@bob-agent why?" }),
        msg("m-rep-0001", { text: "[Agent reply m-ask-0001]\nA missing **env** var." }),
      ]),
      workCards: vi.fn(async () => ({
        cards: [],
        shares: [],
        viewing: [],
        grants: { bob: [{ key: "k1", name: "shared", role: "agent-chat" }] },
        outgoing: [
          {
            id: "o1",
            kind: "request",
            login: "bob",
            project: "k1",
            state: "sent",
            acked: true,
            at: NOW,
            chat: { conv: "d1", msg: "m-ask-0001" },
          },
        ],
      })),
    });
    await flush();
    const chip = root.querySelector(".chat-agent-chip") as HTMLElement;
    expect(chip.textContent).toContain("agent · answered");
    const reply = root.querySelector(".chat-agent-reply") as HTMLElement;
    expect(reply.textContent).toContain("Bob Test");
    expect(reply.textContent).toContain("'s agent");
    expect(reply.querySelector(".chat-agent-quote")?.textContent).toBe("@bob-agent why?");
    expect(reply.querySelector(".chat-agent-body strong, .chat-agent-body b")?.textContent).toBe(
      "env",
    );
  });
});

describe("people view: per-thread unread and the Threads view", () => {
  const thr = (root: string, over: Record<string, unknown> = {}) => ({
    conv: "d1",
    root,
    from: "bob",
    at: NOW - 5000,
    text: `first message ${root}`,
    mine: false,
    replies: 3,
    unread: 0,
    lastReplyAt: NOW - 1000,
    last: { from: "bob", at: NOW - 1000, text: "the last reply" },
    repliers: ["bob"],
    ...over,
  });
  const pills = (row: HTMLElement) => row.querySelector(".people-unread")?.textContent ?? "";
  const threadsRow = (root: HTMLElement) =>
    root.querySelector<HTMLElement>("[data-threads]") as HTMLElement;
  const listed = [thr("t1", { unread: 2 }), thr("t2", { replies: 1 })];

  it("keeps thread replies off the conversation's pill and puts them on Threads", async () => {
    const { root } = build({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"], { unread: 3, threadUnread: 2 })]),
    });
    await flush();
    expect(pills(rowFor(root, "Bob Test"))).toBe("1");
    expect(pills(threadsRow(root))).toBe("2");
  });

  it("opening a conversation whose only unread are thread replies does not mark it read", async () => {
    const { root, api } = build({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"], { unread: 2, threadUnread: 2 })]),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    expect(api.chatMarkRead).not.toHaveBeenCalled();
  });

  it("shows an unread dot and count on a thread's summary, and opening it reads the thread", async () => {
    const { root, api } = build({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"], { unread: 2, threadUnread: 2 })]),
      chatMessages: vi.fn(async () => [
        msg("m1", { replies: 2, lastReplyAt: NOW, repliers: ["bob"], threadUnread: 2 }),
        msg("r1", { thread: "m1", at: NOW + 1, unread: true }),
        msg("r2", { thread: "m1", at: NOW + 2, unread: true }),
      ]),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    const sum = root.querySelector<HTMLElement>(".chat-thread-sum");
    expect(sum?.querySelector(".chat-thread-udot")).not.toBeNull();
    expect(sum?.querySelector(".chat-thread-new")?.textContent).toContain("2 new");
    expect(api.chatMarkThreadRead).not.toHaveBeenCalled();
    sum?.click();
    await flush();
    expect(api.chatMarkThreadRead).toHaveBeenCalledWith({ conv: "d1", root: "m1" });
  });

  it("opening a thread with nothing unread still reads its Activity lines (a PR turn found by polling)", async () => {
    const { root, api } = build({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"])]),
      chatMessages: vi.fn(async () => [
        msg("m1", { replies: 1, lastReplyAt: NOW, repliers: ["bob"] }),
        msg("r1", { thread: "m1", at: NOW + 1 }),
      ]),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    expect(api.collabActivityRead).not.toHaveBeenCalled();
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    expect(api.chatMarkThreadRead).not.toHaveBeenCalled();
    expect(api.collabActivityRead).toHaveBeenCalledWith({ conv: "d1", thread: "m1" });
  });

  it("a PR turn that arrives while its thread is open reads its Activity line too", async () => {
    const cbs: Array<(u: { unread: number; extra: number }) => void> = [];
    const { root, api } = build({
      onCollabActivity: vi.fn((cb: (u: { unread: number; extra: number }) => void) => {
        cbs.push(cb);
      }),
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"])]),
      chatMessages: vi.fn(async () => [
        msg("m1", { replies: 1, lastReplyAt: NOW, repliers: ["bob"] }),
        msg("r1", { thread: "m1", at: NOW + 1 }),
      ]),
    });
    await flush();
    rowFor(root, "Bob Test").click();
    await flush();
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    expect(api.collabActivityRead).toHaveBeenCalledTimes(1);
    for (const cb of cbs) cb({ unread: 1, extra: 1 });
    await flush();
    expect(api.collabActivityRead).toHaveBeenCalledTimes(2);
    expect(api.collabActivityRead).toHaveBeenLastCalledWith({ conv: "d1", thread: "m1" });
  });

  it("lists my threads, filters them, hides the PR reviews chip, and marks all read", async () => {
    const { root, api } = build({ chatThreads: vi.fn(async () => listed) });
    await flush();
    threadsRow(root).click();
    await flush();
    const cards = () => [...root.querySelectorAll<HTMLElement>(".thr-card")];
    expect(cards().map((c) => c.dataset["root"])).toEqual(["t1", "t2"]);
    expect(cards()[0]?.textContent).toContain("in Bob Test");
    expect(cards()[0]?.textContent).toContain("first message t1");
    expect(cards()[0]?.textContent).toContain("the last reply");
    expect(cards()[0]?.classList.contains("is-unread")).toBe(true);
    const chips = [...root.querySelectorAll<HTMLElement>(".thr-chip")];
    expect(chips.map((c) => c.dataset["filter"])).toEqual(["all", "unread"]);
    chips[1]?.click();
    expect(cards().map((c) => c.dataset["root"])).toEqual(["t1"]);
    byLabel(root, "Mark all read").click();
    await flush();
    expect(api.chatMarkThreadsRead).toHaveBeenCalledTimes(1);
    expect(api.chatMarkThreadsRead).toHaveBeenCalledWith({});
    // The conversation behind the view is not "in sight": nothing is marked read.
    expect(api.chatMarkRead).not.toHaveBeenCalled();
  });

  it("a thread card opens its conversation with the thread's panel, loading an old thread", async () => {
    const { root, api } = build({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"], { unread: 2, threadUnread: 2 })]),
      chatThreads: vi.fn(async () => listed),
      chatMessages: vi.fn(async () => [
        msg("t1", { replies: 1, threadUnread: 2 }),
        msg("rr", { thread: "t1", at: NOW + 1, unread: true }),
      ]),
    });
    await flush();
    threadsRow(root).click();
    await flush();
    root.querySelector<HTMLElement>('.thr-card[data-root="t1"]')?.click();
    await flush();
    await flush();
    expect(api.chatMessages).toHaveBeenLastCalledWith({ conv: "d1", thread: "t1" });
    expect(root.querySelector(".chat-side")?.hasAttribute("hidden")).toBe(false);
    expect(root.querySelector(".people-threads")?.hasAttribute("hidden")).toBe(true);
    expect(api.chatMarkThreadRead).toHaveBeenCalledWith({ conv: "d1", root: "t1" });
  });

  it("a notification for a reply opens the thread panel and tells main which thread is in sight", async () => {
    const built = build({
      chatMessages: vi.fn(async () => [
        msg("t1", { replies: 1 }),
        msg("rr", { thread: "t1", at: NOW + 1 }),
      ]),
    });
    await flush();
    // mountPeopleView's return value: build() discards it, so mount again for this one.
    document.body.innerHTML = '<div id="view-people"><div id="people-root"></div></div>';
    const root = document.getElementById("people-root") as HTMLElement;
    const view = mountPeopleView(root, built.api as unknown as PeopleApi, built.opts);
    await flush();
    view.open({ conv: "d1", thread: "t1" });
    await flush();
    await flush();
    expect(root.querySelector(".chat-side")?.hasAttribute("hidden")).toBe(false);
    expect(built.api.chatViewing).toHaveBeenLastCalledWith({ conv: "d1", thread: "t1" });
  });
});

describe("people view: jump to latest and chat zoom", () => {
  const open = async (over: Record<string, unknown> = {}) => {
    const built = build(over);
    await flush();
    rowFor(built.root, "Bob Test").click();
    await flush();
    return built;
  };
  const scrollable = (feed: HTMLElement, state: { top: number; height: number }) => {
    Object.defineProperty(feed, "scrollHeight", { configurable: true, get: () => state.height });
    Object.defineProperty(feed, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(feed, "scrollTop", {
      configurable: true,
      get: () => state.top,
      set: (v: number) => {
        state.top = v;
      },
    });
  };
  const pill = (root: HTMLElement) =>
    root.querySelector<HTMLButtonElement>(
      ".people-main > .chat-jump-wrap > .chat-jump",
    ) as HTMLButtonElement;

  beforeEach(() => window.localStorage.clear());

  it("shows how many new messages arrived while scrolled up, and End jumps to them", async () => {
    let list = [msg("m1")];
    const { root, handlers } = await open({ chatMessages: vi.fn(async () => list) });
    const feed = root.querySelector(".people-thread") as HTMLElement;
    const st = { top: 300, height: 3000 };
    scrollable(feed, st);
    feed.dispatchEvent(new Event("scroll"));
    expect(pill(root).hidden).toBe(false);
    expect(pill(root).textContent).toContain("Jump to latest");
    list = [
      ...list,
      msg("m2", { at: NOW + 1 }),
      msg("m3", { at: NOW + 2 }),
      msg("mine", { at: NOW + 3, from: "me", mine: true }),
    ];
    handlers.chat?.({ conv: "d1" });
    await flush();
    expect(pill(root).textContent).toContain("2 new messages");
    // End inside a text field is the field's own.
    const box = root.querySelector(
      ".people-main > .chat-comp .people-input",
    ) as HTMLTextAreaElement;
    const inField = new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true });
    box.dispatchEvent(inField);
    expect(inField.defaultPrevented).toBe(false);
    expect(pill(root).hidden).toBe(false);
    // Anywhere else in the chat it jumps.
    const end = new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true });
    feed.dispatchEvent(end);
    expect(end.defaultPrevented).toBe(true);
    expect(st.top).toBe(3000);
    feed.dispatchEvent(new Event("scroll"));
    expect(pill(root).hidden).toBe(true);
  });

  it("holds the follow flag while a smooth scroll is under way", async () => {
    let list = [msg("m1")];
    const { root, handlers } = await open({ chatMessages: vi.fn(async () => list) });
    const feed = root.querySelector(".people-thread") as HTMLElement;
    const st = { top: 300, height: 3000 };
    scrollable(feed, st);
    feed.scrollTo = () => undefined; // the animation: nothing moves until it lands
    feed.dispatchEvent(new Event("scroll"));
    pill(root).click();
    st.top = 1500; // halfway
    feed.dispatchEvent(new Event("scroll"));
    list = [...list, msg("m2", { at: NOW + 1 })];
    handlers.chat?.({ conv: "d1" });
    await flush();
    // Still following: the new message did not strand the reader mid-way.
    expect(st.top).toBe(3000);
  });

  it("a failed send does not make the feed follow", async () => {
    const { root } = await open({
      chatSend: vi.fn(async () => {
        throw new Error("offline");
      }),
    });
    const feed = root.querySelector(".people-thread") as HTMLElement;
    const st = { top: 300, height: 3000 };
    scrollable(feed, st);
    feed.dispatchEvent(new Event("scroll"));
    const box = root.querySelector(
      ".people-main > .chat-comp .people-input",
    ) as HTMLTextAreaElement;
    box.value = "nope";
    box.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    await flush();
    await flush();
    expect(st.top).toBe(300);
  });

  it("the Aa button scales only the chat, remembers it, and widens messages on request", async () => {
    const { root } = await open();
    const column = root.querySelector(".people-main") as HTMLElement;
    expect(column.style.getPropertyValue("--chat-scale")).toBe("1");
    byLabel(root, "Chat zoom").click();
    const steps = [...root.querySelectorAll<HTMLButtonElement>(".chat-zoom-step")];
    expect(steps.map((b) => b.textContent)).toEqual(["90%", "100%", "110%", "125%", "150%"]);
    steps[4]?.click();
    expect(column.style.getPropertyValue("--chat-scale")).toBe("1.5");
    expect(steps[4]?.classList.contains("is-on")).toBe(true);
    expect(document.documentElement.style.getPropertyValue("--chat-scale")).toBe("");
    root.querySelector<HTMLButtonElement>(".chat-zoom-tog")?.click();
    expect(column.dataset["wide"]).toBe("on");
    expect(JSON.parse(window.localStorage.getItem("jarvis.chatZoom") ?? "{}")).toEqual({
      percent: 150,
      wide: true,
    });
  });

  it("zooming keeps a reader who is at the bottom at the bottom", async () => {
    const { root } = await open();
    const feed = root.querySelector(".people-thread") as HTMLElement;
    let top = 1600;
    let height = 2000;
    Object.defineProperty(feed, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(feed, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(feed, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = v;
      },
    });
    feed.dispatchEvent(new Event("scroll"));
    byLabel(root, "Chat zoom").click();
    // The 150% step reflows the feed (it is taller now); the reader stays at its end.
    height = 3000;
    root.querySelectorAll<HTMLButtonElement>(".chat-zoom-step")[4]?.click();
    expect(top).toBe(3000);
  });

  it("the Aa popover is not zoomed and stays put; a menu anchored in the chat closes instead", async () => {
    const { root } = await open();
    byLabel(root, "Chat zoom").click();
    const box = root.querySelector<HTMLElement>(".chat-float-box") as HTMLElement;
    expect(box.classList.contains("is-unzoomed")).toBe(true);
    const placed = [box.style.top, box.style.right];
    root.querySelectorAll<HTMLButtonElement>(".chat-zoom-step")[4]?.click();
    expect(root.querySelector(".chat-zoom")).not.toBeNull();
    expect([box.style.top, box.style.right]).toEqual(placed);
  });

  it("opening a group thread I am not in still reads it, so a later mention starts from here", async () => {
    const { root, api } = await open({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"], { unread: 0, threadUnread: 0 })]),
      chatMessages: vi.fn(async () => [
        msg("t1", { replies: 1 }),
        msg("rr", { thread: "t1", at: NOW + 1, unread: true }),
      ]),
    });
    (root.querySelector(".chat-thread-sum") as HTMLButtonElement).click();
    await flush();
    expect(api.chatMarkThreadRead).toHaveBeenCalledWith({ conv: "d1", root: "t1" });
  });

  it("a thread read once is read again when a new reply lands while its panel is still open (same unread count)", async () => {
    let unread = 1;
    const { root, api, handlers } = await open({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"], { unread, threadUnread: unread })]),
      chatMessages: vi.fn(async () => [
        msg("t1", { replies: 1, ...(unread > 0 ? { threadUnread: unread } : {}) }),
        msg("rr", { thread: "t1", at: NOW + 1, unread: unread > 0 }),
      ]),
    });
    (root.querySelector(".chat-thread-sum") as HTMLButtonElement).click();
    await flush();
    expect(api.chatMarkThreadRead).toHaveBeenCalledTimes(1);
    // Main marked it: the next push shows nothing unread, then another reply makes it 1 again.
    unread = 0;
    handlers.chat?.({ conv: "d1" });
    await flush();
    await flush();
    unread = 1;
    handlers.chat?.({ conv: "d1" });
    await flush();
    await flush();
    expect(api.chatMarkThreadRead).toHaveBeenCalledTimes(2);
  });

  it("marker lines are hidden in bubbles; a message of nothing else has no bubble", async () => {
    const { root } = await open({
      chatMessages: vi.fn(async () => [
        msg("m1", { text: "Shared a todo\njarvis-todo:abc" }),
        msg("m2", { text: "jarvis-todo:only", at: NOW + 1 }),
      ]),
    });
    const text = root.querySelector(".people-main")?.textContent ?? "";
    expect(text).toContain("Shared a todo");
    expect(text).not.toContain("jarvis-todo");
    expect(root.querySelectorAll(".chat-text")).toHaveLength(1);
  });

  it("the zoom shortcuts act only inside People and step 100 -> 110 -> 100", async () => {
    const { root } = await open();
    const column = root.querySelector(".people-main") as HTMLElement;
    // No bridge in the test window: the shortcuts are the macOS ones (keys.ts hostPlatform).
    const mac = true;
    const chord = (init: KeyboardEventInit): KeyboardEvent =>
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    const bigger = mac
      ? chord({ key: "+", metaKey: true, shiftKey: true })
      : chord({ key: "+", ctrlKey: true, shiftKey: true });
    const reset = mac
      ? chord({ key: "0", code: "Digit0", metaKey: true })
      : chord({ key: ")", code: "Digit0", ctrlKey: true, shiftKey: true });
    (root.querySelector(".people-thread") as HTMLElement).dispatchEvent(bigger);
    expect(bigger.defaultPrevented).toBe(true);
    expect(column.style.getPropertyValue("--chat-scale")).toBe("1.1");
    (root.querySelector(".people-thread") as HTMLElement).dispatchEvent(reset);
    expect(column.style.getPropertyValue("--chat-scale")).toBe("1");
    // Outside the People view nothing happens.
    document.body.dispatchEvent(
      chord({
        ...(mac ? { key: "+", metaKey: true } : { key: "+", ctrlKey: true, shiftKey: true }),
      }),
    );
    expect(column.style.getPropertyValue("--chat-scale")).toBe("1");
  });
});

describe("people view: PR review threads", () => {
  const PR = {
    repo: "acme/api",
    number: 412,
    url: "https://github.com/acme/api/pull/412",
  };
  const tracked = (over: Record<string, unknown> = {}) => ({
    ...PR,
    mode: "tracking" as const,
    title: "Fix sync retry",
    status: "changes-requested" as const,
    turn: "me" as const,
    round: 2,
    author: "bob",
    github: "ok" as const,
    checkedAt: NOW,
    events: [
      { at: NOW - 3000, kind: "asked", by: "bob" },
      { at: NOW - 2000, kind: "changes-requested", by: "me", comments: 2 },
    ],
    ...over,
  });
  const open = async (list: unknown[], over: Record<string, unknown> = {}) => {
    const built = build({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"])]),
      chatMessages: vi.fn(async () => list),
      ...over,
    });
    await flush();
    rowFor(built.root, "Bob Test").click();
    await flush();
    return built;
  };
  const link = "https://github.com/acme/api/pull/412";

  it("offers Track as PR review under my own PR link, and tracking posts through the api", async () => {
    const { root, api } = await open([
      msg("m1", { mine: true, from: "me", text: link, pr: { ...PR, mode: "none" } }),
    ]);
    byLabel(root, "Track as PR review").click();
    await flush();
    expect(api.chatPrTrack).toHaveBeenCalledWith({ conv: "d1", root: "m1", on: true });
  });

  it("puts Track as PR review in the More menu of someone else's PR link", async () => {
    const { root, api } = await open([msg("m1", { text: link, pr: { ...PR, mode: "none" } })]);
    expect(root.querySelector(".pr-offer")).toBeNull();
    byLabel(root, "More").click();
    byLabel(root, "Track as PR review").click();
    await flush();
    expect(api.chatPrTrack).toHaveBeenCalledWith({ conv: "d1", root: "m1", on: true });
  });

  it("shows status, turn and round on a tracked thread's first message", async () => {
    const { root } = await open([
      msg("m1", { text: link, pr: tracked(), replies: 1, lastReplyAt: NOW, repliers: ["bob"] }),
    ]);
    const line = root.querySelector(".pr-line") as HTMLElement;
    expect(line.textContent).toContain("Changes requested");
    expect(line.textContent).toContain("Your turn · fix");
    expect(line.textContent).toContain("Round 2");
  });

  it("shows an announcement as an offer with Track and Not now", async () => {
    const { root, api } = await open([
      msg("m1", { text: link, pr: { ...PR, mode: "offered", offeredBy: "bob" } }),
    ]);
    expect(root.querySelector(".pr-offer")?.textContent).toContain("@bob");
    byLabel(root, "Not now").click();
    await flush();
    expect(api.chatPrTrack).toHaveBeenCalledWith({ conv: "d1", root: "m1", on: false });
  });

  it("renders a marker reply as a chip, not as its text", async () => {
    const { root } = await open([
      msg("m1", { text: link, pr: tracked(), replies: 1, lastReplyAt: NOW, repliers: ["bob"] }),
      msg("r1", {
        thread: "m1",
        at: NOW + 1,
        text: "● Requested changes",
        prMarker: { kind: "changes-requested" },
      }),
    ]);
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    const chip = root.querySelector(".chat-side .pr-marker") as HTMLElement;
    expect(chip.textContent).toContain("Requested changes");
    expect(chip.className).toContain("pr-marker--changes-requested");
  });

  it("shows the PR header in the thread panel and its buttons post markers", async () => {
    const { root, api } = await open([
      msg("m1", { text: link, pr: tracked(), replies: 1, lastReplyAt: NOW, repliers: ["bob"] }),
      msg("r1", { thread: "m1", at: NOW + 1, text: "ok" }),
    ]);
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    const head = root.querySelector(".chat-side .pr-head") as HTMLElement;
    expect(head.textContent).toContain("acme/api #412");
    expect(head.textContent).toContain("Fix sync retry");
    expect(head.textContent).toContain("bob asked for review".replace("bob", "@bob"));
    byLabel(head, "Approve").click();
    await flush();
    expect(api.chatPrSetState).toHaveBeenLastCalledWith({
      conv: "d1",
      root: "m1",
      state: "approved",
    });
    const alsoBox = () =>
      root.querySelector<HTMLInputElement>(".chat-side .pr-also input") as HTMLInputElement;
    expect(alsoBox().checked).toBe(false);
    alsoBox().checked = true;
    alsoBox().dispatchEvent(new Event("change"));
    byLabel(root.querySelector(".chat-side .pr-head") as HTMLElement, "Request changes").click();
    await flush();
    expect(api.chatPrSetState).toHaveBeenLastCalledWith({
      conv: "d1",
      root: "m1",
      state: "changes-requested",
      onGithub: true,
    });
    // The tick is spent by the action: the next one (here or on another PR) starts off.
    expect(alsoBox().checked).toBe(false);
    byLabel(root.querySelector(".chat-side .pr-head") as HTMLElement, "Approve").click();
    await flush();
    expect(api.chatPrSetState).toHaveBeenLastCalledWith({
      conv: "d1",
      root: "m1",
      state: "approved",
    });
  });

  it("offers Reopen in place of the mark items on a thread marked merged by hand", async () => {
    const openThread = async (over: Record<string, unknown>) => {
      const { root, api } = await open([
        msg("m1", {
          text: link,
          pr: tracked({ status: "merged", turn: "none", ...over }),
          replies: 1,
          lastReplyAt: NOW,
          repliers: ["bob"],
        }),
        msg("r1", { thread: "m1", at: NOW + 1, text: "ok" }),
      ]);
      root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
      await flush();
      const head = root.querySelector(".chat-side .pr-head") as HTMLElement;
      const items = [...head.querySelectorAll(".pr-menu-item")].map((b) => b.textContent);
      return { head, api, items };
    };
    const marked = await openThread({ canReopen: true });
    expect(marked.items).toEqual(["Reopen", "Stop tracking"]);
    byLabel(marked.head, "Reopen").click();
    await flush();
    expect(marked.api.chatPrSetState).toHaveBeenLastCalledWith({
      conv: "d1",
      root: "m1",
      state: "reopened",
    });
    // Merged on GitHub itself: there is nothing to undo here.
    expect((await openThread({})).items).toEqual(["Stop tracking"]);
  });

  it("names a reopened marker and its timeline line", async () => {
    const { root } = await open([
      msg("m1", {
        text: link,
        pr: tracked({ events: [{ at: NOW, kind: "reopened", by: "bob" }] }),
        replies: 1,
        lastReplyAt: NOW,
        repliers: ["bob"],
      }),
      msg("r1", { thread: "m1", at: NOW + 1, text: "● Reopened", prMarker: { kind: "reopened" } }),
    ]);
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    expect(root.querySelector(".chat-side .pr-marker")?.textContent).toBe("● Reopened");
    expect(root.querySelector(".chat-side .pr-ev-text")?.textContent).toBe("@bob reopened it");
  });

  it("offers all three buttons to anyone, the likely one bright", async () => {
    const { root, api } = await open([
      msg("m1", {
        mine: true,
        from: "me",
        text: link,
        pr: tracked({ author: "me", turn: "them" }),
        replies: 1,
        lastReplyAt: NOW,
        repliers: ["bob"],
      }),
      msg("r1", { thread: "m1", at: NOW + 1, text: "ok" }),
    ]);
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    const head = root.querySelector(".chat-side .pr-head") as HTMLElement;
    const labels = [...head.querySelectorAll(".pr-acts button")].map((b) => b.textContent);
    expect(labels.slice(0, 3)).toEqual(["Approve", "Request changes", "Fixed · re-review"]);
    expect(byLabel(head, "Fixed · re-review").classList.contains("is-primary")).toBe(true);
    expect(byLabel(head, "Approve").classList.contains("is-primary")).toBe(false);
    byLabel(head, "Fixed · re-review").click();
    await flush();
    expect(api.chatPrSetState).toHaveBeenLastCalledWith({ conv: "d1", root: "m1", state: "fixed" });
  });

  it("says GitHub status is unavailable and keeps the buttons", async () => {
    const { root } = await open([
      msg("m1", {
        text: link,
        pr: tracked({ github: "unavailable" }),
        replies: 1,
        lastReplyAt: NOW,
        repliers: ["bob"],
      }),
      msg("r1", { thread: "m1", at: NOW + 1, text: "ok" }),
    ]);
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    const head = root.querySelector(".chat-side .pr-head") as HTMLElement;
    expect(head.textContent).toContain("GitHub status unavailable");
    expect(head.querySelector(".pr-acts")?.textContent).toContain("Approve");
  });

  it("the ⋯ menu marks merged or stops tracking", async () => {
    const { root, api } = await open([
      msg("m1", { text: link, pr: tracked(), replies: 1, lastReplyAt: NOW, repliers: ["bob"] }),
      msg("r1", { thread: "m1", at: NOW + 1, text: "ok" }),
    ]);
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    const head = () => root.querySelector(".chat-side .pr-head") as HTMLElement;
    byLabel(head(), "More").click();
    byLabel(head(), "Mark merged").click();
    await flush();
    expect(api.chatPrSetState).toHaveBeenLastCalledWith({
      conv: "d1",
      root: "m1",
      state: "merged",
    });
    byLabel(head(), "More").click();
    byLabel(head(), "Stop tracking").click();
    await flush();
    expect(api.chatPrTrack).toHaveBeenLastCalledWith({ conv: "d1", root: "m1", on: false });
  });
  describe("fix rooms", () => {
    const room = (over: Record<string, unknown> = {}) => ({
      team: "j-0123456789ab",
      title: "Fix · acme/api#412",
      host: "me",
      hosted: true,
      state: "open",
      confirmed: 3,
      total: 7,
      members: ["me", "bob"],
      agents: [],
      ...over,
    });
    const fixApi = () => ({
      fixroomOpenOptions: vi.fn(async () => ({ members: [] })),
      fixroomJoin: vi.fn(async () => ({ ok: false, reason: "host-offline" })),
      fixroomDecline: vi.fn(async () => undefined),
      fixroomDecidePush: vi.fn(async () => ({ ok: true })),
    });
    const withThread = async (
      pr: Record<string, unknown>,
      replies: Record<string, unknown>[] = [],
    ) => {
      const fx = fixApi();
      const built = await open(
        [
          msg("m1", {
            text: link,
            pr,
            replies: replies.length,
            lastReplyAt: NOW,
            repliers: ["bob"],
          }),
          ...replies,
        ],
        fx,
      );
      built.root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
      await flush();
      return { ...built, fx };
    };
    const reply = (id: string, over: Record<string, unknown> = {}) =>
      msg(id, { thread: "m1", at: NOW + 1, ...over });
    const head = (root: HTMLElement) => root.querySelector(".chat-side .pr-head") as HTMLElement;

    it("Open fix room shows only on a tracked PR with no room", async () => {
      const a = await withThread(tracked(), [reply("r1")]);
      expect(head(a.root).textContent).toContain("Open fix room");
      byLabel(head(a.root), "Open fix room").click();
      await flush();
      expect(a.fx.fixroomOpenOptions).toHaveBeenCalledWith({ conv: "d1", root: "m1" });
      for (const n of document.body.querySelectorAll(".fixroom-scrim")) n.remove();

      document.body.innerHTML = '<div id="view-people"><div id="people-root"></div></div>';
      const b = await withThread(tracked({ fixRoom: room() }), [reply("r1")]);
      expect(head(b.root).textContent).not.toContain("Open fix room");
      expect(head(b.root).textContent).toContain("Room · 3/7 confirmed");

      document.body.innerHTML = '<div id="view-people"><div id="people-root"></div></div>';
      const c = await withThread(tracked({ status: "merged", turn: "none" }), [reply("r1")]);
      expect(head(c.root).textContent).not.toContain("Open fix room");
    });

    it("hides Open fix room and says who may open when I am not eligible", async () => {
      const a = await withThread(tracked({ canOpenFixRoom: false }), [reply("r1")]);
      expect(head(a.root).textContent).not.toContain("Open fix room");
      expect(head(a.root).textContent).toContain(
        "Only the PR's author or whoever tracked it first can open a fix room",
      );
    });

    it("offers Join fix room and Decline when a host named me", async () => {
      const { root, fx } = await withThread(
        tracked({ fixRoom: room({ state: "offered", hosted: false, host: "bob" }) }),
        [reply("r1")],
      );
      expect(head(root).textContent).toContain("Join fix room");
      byLabel(head(root), "Decline").click();
      await flush();
      expect(fx.fixroomDecline).toHaveBeenCalledWith({ team: "j-0123456789ab" });
    });

    it("push buttons only when the pending id is ours", async () => {
      const { root, fx } = await withThread(
        tracked({
          fixRoom: room({
            pendingPush: {
              id: "pushreq1",
              head: "c04e8aa1234567890",
              agent: "you-agent",
              branch: "fix/a",
              commits: 3,
              tasks: [3],
            },
          }),
        }),
        [
          reply("r1", {
            text: "you-agent wants to push 3 commits to fix/a (fixes #3)",
            roomMarker: { kind: "push", quiet: false, pushId: "pushreq1" },
          }),
          reply("r2", {
            text: "old-agent wants to push 1 commits to fix/a",
            roomMarker: { kind: "push", quiet: false, pushId: "pushold1" },
          }),
          reply("r3", { text: "no id", roomMarker: { kind: "push", quiet: false } }),
        ],
      );
      const cards = root.querySelectorAll<HTMLElement>(".chat-side .fixroom-push");
      expect(cards).toHaveLength(1);
      // The same wording as the Inbox, from the request's own fields.
      expect(cards[0]?.textContent).toContain(
        "you-agent wants to push 3 commits to fix/a (fixes #3)",
      );
      expect(cards[0]?.dataset["push"]).toBe("pushreq1");
      (cards[0] as HTMLElement).querySelector<HTMLButtonElement>(".fixroom-push-go")?.click();
      await flush();
      expect(fx.fixroomDecidePush).toHaveBeenCalledWith({ id: "pushreq1", push: true });
      expect(root.querySelector(".chat-side .fixroom-push")?.textContent).toContain(
        "Pushed c04e8aa · re-check asked",
      );
    });

    it("Room swaps the pane to the room view and Thread brings the thread back", async () => {
      const fx = fixApi();
      const extra = {
        ...fx,
        roomsMessages: vi.fn(async () => ({
          messages: [],
          people: [],
          stale: false,
          status: "ready",
        })),
        roomsTasks: vi.fn(async () => ({ tasks: [], people: [], stale: false, status: "ready" })),
      };
      const built = await open(
        [
          msg("m1", {
            text: link,
            pr: tracked({ fixRoom: room() }),
            replies: 1,
            lastReplyAt: NOW,
            repliers: ["bob"],
          }),
          reply("r1"),
        ],
        extra,
      );
      const root = built.root;
      root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
      await flush();
      byLabel(head(root), "Room · 3/7 confirmed").click();
      await flush();
      expect(root.querySelector(".fixroom-pane")).not.toBeNull();
      expect(document.querySelector(".fixroom-scrim")).toBeNull();
      byLabel(root.querySelector(".fixroom-pane") as HTMLElement, "Thread").click();
      await flush();
      expect(root.querySelector(".fixroom-pane")).toBeNull();
      expect(head(root).textContent).toContain("Room · 3/7 confirmed");
    });

    it("openFixRoom opens the PR thread and shows its room pane", async () => {
      const fx = fixApi();
      const extra = {
        ...fx,
        roomsMessages: vi.fn(async () => ({
          messages: [],
          people: [],
          stale: false,
          status: "ready",
        })),
        roomsTasks: vi.fn(async () => ({ tasks: [], people: [], stale: false, status: "ready" })),
      };
      const built = await open(
        [
          msg("m1", {
            text: link,
            pr: tracked({ fixRoom: room() }),
            replies: 1,
            lastReplyAt: NOW,
            repliers: ["bob"],
          }),
          reply("r1"),
        ],
        extra,
      );
      expect(built.root.querySelector(".fixroom-pane")).toBeNull();
      built.view.openFixRoom("d1", "m1");
      await flush();
      expect(built.root.querySelector(".fixroom-pane")).not.toBeNull();
    });

    it("quiet room lines have no unread dot", async () => {
      const { root } = await withThread(tracked({ fixRoom: room() }), [
        reply("r1", {
          text: "#1 #2 done",
          unread: true,
          roomMarker: { kind: "task", quiet: true },
        }),
        reply("r2", {
          text: "gaber-agent filed 7 findings",
          unread: true,
          roomMarker: { kind: "filed", quiet: false },
        }),
      ]);
      const quiet = root.querySelector('.chat-side [data-id="r1"]') as HTMLElement;
      expect(quiet.classList.contains("task-line")).toBe(true);
      expect(quiet.classList.contains("is-loud")).toBe(false);
      expect(quiet.querySelector(".chat-unread-line, .chat-thread-udot")).toBeNull();
      const loud = root.querySelector('.chat-side [data-id="r2"]') as HTMLElement;
      expect(loud.classList.contains("room-mark")).toBe(true);
    });

    it("a routine room line never anchors the unread line", async () => {
      // Their thread's first message is not loaded, so the replies show in the main feed.
      const { root } = await open([
        msg("a1", { text: "hello" }),
        msg("q1", {
          thread: "gone",
          at: NOW + 1,
          unread: true,
          text: "#1 done",
          roomMarker: { kind: "task", quiet: true },
        }),
      ]);
      expect(root.querySelector(".chat-unread-line")).toBeNull();
      document.body.innerHTML = '<div id="view-people"><div id="people-root"></div></div>';
      const loud = await open([
        msg("a1", { text: "hello" }),
        msg("l1", {
          thread: "gone",
          at: NOW + 1,
          unread: true,
          text: "filed",
          roomMarker: { kind: "filed", quiet: false },
        }),
      ]);
      expect(loud.root.querySelector(".chat-unread-line")).not.toBeNull();
    });

    it("the done line offers Fixed · re-review, and only pressing it sets the state", async () => {
      const { root, api } = await withThread(tracked({ fixRoom: room() }), [
        reply("r1", {
          text: "All 7 findings confirmed",
          roomMarker: { kind: "done", quiet: false },
        }),
      ]);
      expect(api.chatPrSetState).not.toHaveBeenCalled();
      const line = root.querySelector('.chat-side [data-id="r1"]') as HTMLElement;
      byLabel(line, "Fixed · re-review").click();
      await flush();
      expect(api.chatPrSetState).toHaveBeenCalledWith({ conv: "d1", root: "m1", state: "fixed" });
    });
  });
});

describe("people view: PR reviews in the Threads view", () => {
  const thr = (root: string, pr: unknown | undefined, over: Record<string, unknown> = {}) => ({
    conv: "d1",
    root,
    from: "bob",
    at: NOW - 5000,
    text: `first ${root}`,
    mine: false,
    replies: 2,
    unread: 0,
    lastReplyAt: NOW - 1000,
    last: { from: "bob", at: NOW - 1000, text: "last" },
    repliers: ["bob"],
    ...(pr === undefined ? {} : { pr }),
    ...over,
  });
  const base = { repo: "acme/api", url: "u", mode: "tracking" as const, round: 1, events: [] };
  const list = [
    thr("a", { ...base, number: 1, title: "Mine to review", status: "waiting-review", turn: "me" }),
    thr("b", { ...base, number: 2, title: "Theirs", status: "changes-requested", turn: "them" }),
    thr("c", { ...base, number: 3, title: "Shipped", status: "merged", turn: "none" }),
    thr("d", undefined),
  ];
  const go = async (threads: unknown[]) => {
    const built = build({ chatThreads: vi.fn(async () => threads) });
    await flush();
    built.root.querySelector<HTMLElement>("[data-threads]")?.click();
    await flush();
    return built;
  };
  const cards = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>(".thr-card")].map((c) => c.dataset["root"]);
  const chip = (root: HTMLElement, id: string) =>
    root.querySelector<HTMLElement>(`.thr-chip[data-filter="${id}"]`) as HTMLElement;

  it("shows the PR reviews chip with a count only when a thread tracks a PR", async () => {
    const none = await go([thr("d", undefined)]);
    expect(none.root.querySelector('.thr-chip[data-filter="pr"]')).toBeNull();
  });

  it("filters to PR reviews, then by whose turn it is", async () => {
    const { root } = await go(list);
    expect(chip(root, "pr").textContent).toContain("3");
    chip(root, "pr").click();
    expect(cards(root)).toEqual(["a", "b", "c"]);
    expect(chip(root, "pr-me").textContent).toContain("1");
    expect(chip(root, "pr-them").textContent).toContain("1");
    expect(chip(root, "pr-done").textContent).toContain("1");
    chip(root, "pr-me").click();
    expect(cards(root)).toEqual(["a"]);
    chip(root, "pr-them").click();
    expect(cards(root)).toEqual(["b"]);
    chip(root, "pr-done").click();
    expect(cards(root)).toEqual(["c"]);
    chip(root, "pr-done").click();
    expect(cards(root)).toEqual(["a", "b", "c"]);
  });

  it("draws a PR thread's card with its repo, title, status and turn", async () => {
    const { root } = await go(list);
    const a = root.querySelector('.thr-card[data-root="a"]') as HTMLElement;
    expect(a.textContent).toContain("acme/api #1");
    expect(a.textContent).toContain("Mine to review");
    expect(a.textContent).toContain("Waiting for review");
    expect(a.textContent).toContain("Your turn · review");
    expect((root.querySelector('.thr-card[data-root="c"]') as HTMLElement).textContent).toContain(
      "Done",
    );
  });
});

describe("people view: shared tasks", () => {
  const TASK = {
    taskId: "t1",
    pointId: "pt1",
    conv: "d1",
    root: "m1",
    title: "Fix login redirect",
    status: "doing" as const,
    owner: "me",
    assignee: "bob",
    subtasks: { done: 2, total: 5 },
    due: "2026-12-18",
    waiting: "them" as const,
    pending: 0,
    state: "active" as const,
    unreachable: [] as string[],
    role: "owner" as const,
  };
  const open = async (list: unknown[], over: Record<string, unknown> = {}) => {
    const built = build({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"])]),
      chatMessages: vi.fn(async () => list),
      ...over,
    });
    await flush();
    rowFor(built.root, "Bob Test").click();
    await flush();
    return built;
  };
  const root1 = (over: Record<string, unknown> = {}) =>
    msg("m1", {
      mine: true,
      from: "me",
      text: "@me shared a task: Fix login redirect\njarvis-task:t1",
      task: { ...TASK, ...over },
      replies: 1,
      lastReplyAt: NOW,
      repliers: ["bob"],
    });

  it("task root renders title, status pill, assignee and sub-task bar", async () => {
    const { root } = await open([root1()]);
    const card = root.querySelector(".task-card") as HTMLElement;
    expect(card.querySelector(".task-title")?.textContent).toBe("Fix login redirect");
    expect(card.querySelector(".task-st--doing")?.textContent).toBe("Doing");
    expect(card.querySelector(".task-who")?.textContent).toContain("@bob");
    expect(card.querySelector(".task-prog")?.textContent).toContain("2/5");
    expect(card.textContent).toContain("Waiting on @bob");
    expect(card.textContent).toContain("from you");
    // The readable marker line is replaced by the card.
    expect(root.textContent).not.toContain("shared a task: Fix login");
  });

  it("shows can't reach for a member that cannot be reached", async () => {
    const { root } = await open([root1({ unreachable: ["bob"] })]);
    expect(root.querySelector(".task-cant")?.textContent).toBe("can't reach");
    expect(root.querySelector(".task-warn")?.textContent).toContain("@bob");
  });

  it("quiet task line renders dim and has no Edit", async () => {
    const { root } = await open([
      root1(),
      msg("m2", {
        mine: true,
        from: "me",
        thread: "m1",
        text: "You set it to doing\njarvis-task-set:x",
        taskLine: { quiet: true },
      }),
      msg("m3", {
        thread: "m1",
        text: "Bob assigned this to you\njarvis-task-set:y",
        taskLine: { quiet: false },
      }),
    ]);
    // The thread's replies show in its panel.
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    const quiet = root.querySelector('.task-line[data-id="m2"]') as HTMLElement;
    expect(quiet.textContent).toContain("You set it to doing");
    expect(quiet.classList.contains("is-loud")).toBe(false);
    expect(quiet.textContent).not.toContain("jarvis-task");
    expect((root.querySelector('.task-line[data-id="m3"]') as HTMLElement).classList).toContain(
      "is-loud",
    );
    expect(root.querySelectorAll(".task-line .chat-hover").length).toBe(0);
    // Neither the task root (mine) nor its lines offer Edit.
    expect(root.querySelector('button[aria-label="Edit"]')).toBeNull();
  });

  it("the thread header writes through the todos channels with the point id", async () => {
    const { root, api } = await open([root1()], {
      todosDetail: vi.fn(async () => ({
        point: { id: "pt1" },
        children: [
          { id: "s1", parentId: "pt1", title: "Write tests", status: "todo" },
          { id: "s2", parentId: "pt1", title: "Ship", status: "done" },
        ],
        comments: [],
        sessions: [],
      })),
      todosShareTargets: vi.fn(async () => ({
        convs: [
          {
            conv: "d1",
            title: "Bob",
            members: [
              { login: "me", reachable: true },
              { login: "bob", reachable: true },
            ],
          },
        ],
      })),
    });
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    const head = root.querySelector(".pr-head-host .task-card") as HTMLElement;
    const status = head.querySelector("select.task-select") as HTMLSelectElement;
    status.value = "blocked";
    status.dispatchEvent(new Event("change"));
    expect(api.todosUpdatePoint).toHaveBeenCalledWith("pt1", { status: "blocked" });
    const boxes = head.querySelectorAll<HTMLInputElement>(".task-sub input");
    expect(boxes.length).toBe(2);
    boxes[0]!.checked = true;
    boxes[0]!.dispatchEvent(new Event("change"));
    expect(api.todosUpdatePoint).toHaveBeenCalledWith("s1", { status: "done" });
    (head.querySelector("select.task-assign") as HTMLSelectElement).value = "bob";
    head.querySelector("select.task-assign")?.dispatchEvent(new Event("change"));
    expect(api.todosAssign).toHaveBeenCalledWith({ pointId: "pt1", assignee: "bob" });
    byLabel(head, "Make @bob the owner").click();
    expect(api.todosMakeOwner).toHaveBeenCalledWith({ pointId: "pt1", login: "bob" });
    byLabel(head, "Stop sharing").click();
    byLabel(head, "Stop sharing").click();
    expect(api.todosUnshare).toHaveBeenCalledWith({ pointId: "pt1" });
  });

  it("does not rebuild the thread header on a push that changes nothing", async () => {
    const { root, api, handlers } = await open([root1()]);
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    const select = root.querySelector(".pr-head-host select.task-select");
    const calls = api.todosDetail.mock.calls.length;
    const loads = api.chatMessages.mock.calls.length;
    expect(calls).toBe(1);
    handlers.chat?.({ conv: "d1" });
    await flush();
    handlers.chat?.({ conv: "d1" });
    await flush();
    // The pushes did re-read and redraw the thread.
    expect(api.chatMessages.mock.calls.length).toBeGreaterThan(loads);
    expect(api.todosDetail.mock.calls.length).toBe(calls);
    expect(root.querySelector(".pr-head-host select.task-select")).toBe(select);
  });

  it("shows a waiting chip on the card and in the header while changes are pending", async () => {
    const { root } = await open([root1({ pending: 2 })]);
    expect(root.querySelector(".task-card .task-chip--wait")?.textContent).toBe("waiting");
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    expect(root.querySelector(".pr-head-host .task-chip--wait")?.textContent).toBe("waiting");
    const none = await open([root1({ pending: 0 })]);
    expect(none.root.querySelector(".task-chip--wait")).toBeNull();
  });

  it("a mirror's header has no Make owner or Stop sharing, and a stopped one no controls", async () => {
    const mirror = await open([root1({ role: "mirror", owner: "bob", assignee: "me" })]);
    mirror.root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    const head = mirror.root.querySelector(".pr-head-host") as HTMLElement;
    expect(head.textContent).not.toContain("Stop sharing");
    expect(head.textContent).not.toContain("the owner");
    expect(head.querySelector("select")).not.toBeNull();
    document.body.innerHTML = '<div id="view-people"><div id="people-root"></div></div>';
    const stopped = await open([root1({ state: "unshared" })]);
    stopped.root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    const h2 = stopped.root.querySelector(".pr-head-host") as HTMLElement;
    expect(h2.querySelector("select")).toBeNull();
    expect(h2.querySelector("button")).toBeNull();
  });

  it("hides the controls when the point is gone (a member who left)", async () => {
    const { root } = await open([root1({ pointId: undefined, role: "mirror" })]);
    root.querySelector<HTMLElement>(".chat-thread-sum")?.click();
    await flush();
    const head = root.querySelector(".pr-head-host .task-card") as HTMLElement;
    expect(head.querySelector("select")).toBeNull();
    expect(head.querySelector("button")).toBeNull();
  });

  it("Add to Todos calls todos:fromMessage with conv and id, and the toast opens it", async () => {
    const { root, api, opts } = await open([msg("m1", { text: "please look at this" })]);
    byLabel(root, "More").click();
    byLabel(root, "Add to Todos").click();
    await flush();
    expect(api.todosFromMessage).toHaveBeenCalledWith({ conv: "d1", messageId: "m1" });
    const toast = root.querySelector(".chat-toast") as HTMLElement;
    expect(toast.hidden).toBe(false);
    expect(toast.textContent).toContain("Added to Todos");
    byLabel(toast, "Open").click();
    expect(opts.onOpenTodos).toHaveBeenCalledWith("pt1");
  });

  it("shows a refusal from Add to Todos in the error slot", async () => {
    const { root } = await open([msg("m1")], {
      todosFromMessage: vi.fn(async () => {
        throw new Error("todos:fromMessage: conv");
      }),
    });
    byLabel(root, "More").click();
    byLabel(root, "Add to Todos").click();
    await flush();
    expect(root.textContent).toContain("You are not in that conversation.");
  });

  it("Tasks chip counts Waiting on me / them / Done", async () => {
    const t = (id: string, over: Record<string, unknown>) => ({
      ...TASK,
      taskId: id,
      root: id,
      title: `Task ${id}`,
      ...over,
    });
    const built = build({
      chatTaskThreads: vi.fn(async () => [
        t("a", { waiting: "me" }),
        t("b", { waiting: "them" }),
        t("c", { waiting: "them" }),
        t("d", { waiting: "none", status: "done" }),
      ]),
    });
    await flush();
    built.root.querySelector<HTMLElement>("[data-threads]")?.click();
    await flush();
    const chip = (id: string) =>
      built.root.querySelector<HTMLElement>(`.thr-chip[data-filter="${id}"]`) as HTMLElement;
    expect(chip("tasks").textContent).toContain("4");
    chip("tasks").click();
    expect(chip("task-me").textContent).toContain("1");
    expect(chip("task-them").textContent).toContain("2");
    expect(chip("task-done").textContent).toContain("1");
    const rows = () =>
      [...built.root.querySelectorAll<HTMLElement>(".thr-card--task")].map(
        (c) => c.dataset["root"],
      );
    expect(rows()).toEqual(["a", "b", "c", "d"]);
    chip("task-them").click();
    expect(rows()).toEqual(["b", "c"]);
    chip("task-done").click();
    expect(rows()).toEqual(["d"]);
  });

  it("hides the Tasks chip when there are no shared tasks", async () => {
    const built = build();
    await flush();
    built.root.querySelector<HTMLElement>("[data-threads]")?.click();
    await flush();
    expect(built.root.querySelector('.thr-chip[data-filter="tasks"]')).toBeNull();
  });

  it("openActivity opens the Activity list", async () => {
    const built = build();
    await flush();
    const bell = built.root.querySelector('[aria-expanded][aria-haspopup="dialog"]');
    expect(bell?.getAttribute("aria-expanded")).toBe("false");
    built.view.openActivity();
    expect(bell?.getAttribute("aria-expanded")).toBe("true");
  });

  it("openMessage selects the conversation and flashes the message", async () => {
    const scroll = vi.fn();
    (HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = scroll;
    const built = build({
      chatList: vi.fn(async () => [conv("d1", ["me", "bob"])]),
      chatMessages: vi.fn(async () => [msg("m1"), msg("m2", { text: "the one" })]),
    });
    await flush();
    built.view.openMessage("d1", "m2");
    await flush();
    const row = built.root.querySelector('[data-id="m2"]') as HTMLElement;
    expect(row.classList.contains("is-flash")).toBe(true);
    expect(scroll).toHaveBeenCalled();
    expect(built.root.querySelector('[data-id="m1"]')?.classList.contains("is-flash")).toBe(false);
  });

  it("openThread loads conversations first when the conversation is not loaded yet", async () => {
    const chatList = vi.fn(async () => [] as ReturnType<typeof conv>[]);
    const built = build({ chatList, chatMessages: vi.fn(async () => [msg("m1")]) });
    await flush();
    chatList.mockImplementation(async () => [conv("d1", ["me", "bob"])]);
    const calls = chatList.mock.calls.length;
    built.view.openThread("d1", "m1");
    await flush();
    expect(chatList.mock.calls.length).toBeGreaterThan(calls);
    expect(built.root.querySelector('[data-id="m1"]')).not.toBeNull();
  });
});
