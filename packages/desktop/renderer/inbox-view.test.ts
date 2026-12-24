// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { mountAddPerson } from "./add-person.js";
import { forgetPushOutcomes } from "./fix-room-dialogs.js";
import { type Inbox, type InboxApi, mountInbox, wireInboxChord } from "./inbox-view.js";
import { showView } from "./views.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 15; i++) await Promise.resolve();
};

const NOW = Date.now();
const SENSITIVE_DIFF = [
  "diff --git a/README.md b/README.md",
  "--- a/README.md",
  "+++ b/README.md",
  "@@ -1,2 +1,3 @@",
  " # shared",
  " hello",
  "+new line",
  "diff --git a/.vscode/settings.json b/.vscode/settings.json",
  "--- a/.vscode/settings.json",
  "+++ b/.vscode/settings.json",
  "@@ -1,3 +1,3 @@",
  " {",
  '-  "editor.tabSize": 4',
  '+  "editor.tabSize": 2',
  " }",
  "",
].join("\n");
const PLAIN_DIFF = [
  "diff --git a/README.md b/README.md",
  "--- a/README.md",
  "+++ b/README.md",
  "@@ -1 +1,2 @@",
  " # shared",
  "+hello",
  "",
].join("\n");
const GIT_DIFF = [
  "diff --git a/.git/hooks/pre-commit b/.git/hooks/pre-commit",
  "--- a/.git/hooks/pre-commit",
  "+++ b/.git/hooks/pre-commit",
  "@@ -1 +1,2 @@",
  " x",
  "+evil",
  "",
].join("\n");

const edit = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  kind: "edit" as const,
  login: "bob",
  project: "k1",
  projectName: "shared",
  state: "pending",
  at: NOW,
  title: `Edit ${id}`,
  paths: ["README.md"],
  ...over,
});
const agent = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  kind: "agent-msg" as const,
  login: "bob",
  project: "k1",
  projectName: "shared",
  state: "pending",
  at: NOW - 1000,
  targets: [{ id: "s1", label: "main" }],
  ...over,
});

type Handlers = {
  collab?: (u: unknown) => void;
  work?: (s: unknown) => void;
  coedit?: (s: unknown) => void;
  call?: (e: unknown) => void;
};

function build(
  init: {
    requests?: unknown[];
    cards?: unknown[];
    invitations?: unknown[];
    history?: unknown[];
    bodies?: Record<string, { text?: string; diff?: string }>;
  } = {},
) {
  const handlers: Handlers = {};
  const state = {
    requests: init.requests ?? [],
    cards: init.cards ?? [],
    invitations: init.invitations ?? [],
    history: init.history ?? [],
  };
  const bodies = init.bodies ?? {};
  const api = {
    collabRequests: vi.fn(async () => state.requests),
    collabApprove: vi.fn(async () => undefined),
    collabDecline: vi.fn(async () => undefined),
    workCards: vi.fn(async () => ({
      cards: state.cards,
      outgoing: [],
      shares: [],
      viewing: [],
    })),
    workBody: vi.fn(async ({ id }: { id: string }) => ({ id, ...(bodies[id] ?? {}) })),
    workApprove: vi.fn(async () => ({ ok: true as const })),
    workReject: vi.fn(async () => ({ ok: true as const })),
    workSendReply: vi.fn(async () => ({ ok: true as const })),
    workRefreshReply: vi.fn(async () => ({ ok: true as const })),
    coeditStatus: vi.fn(async () => ({ owned: [], joined: [], invitations: state.invitations })),
    coeditJoin: vi.fn(async () => ({ ok: true as const })),
    callStatus: vi.fn(async () => ({ dnd: false, calls: [], history: state.history })),
    onCollab: vi.fn((cb: (u: unknown) => void) => {
      handlers.collab = cb;
    }),
    onWork: vi.fn((cb: (s: unknown) => void) => {
      handlers.work = cb;
    }),
    onCoedit: vi.fn((cb: (s: unknown) => void) => {
      handlers.coedit = cb;
    }),
    onCall: vi.fn((cb: (e: unknown) => void) => {
      handlers.call = cb;
    }),
  };
  return { api, handlers, state };
}

const req = (login: string, over: Record<string, unknown> = {}) => ({
  login,
  displayLogin: login,
  fp: "x",
  receivedAt: NOW,
  ...over,
});
const missed = (peer: string, over: Record<string, unknown> = {}) => ({
  call: `c-${peer}`,
  caller: peer,
  direction: "in",
  peer,
  members: peer,
  kind: "audio",
  outcome: "missed",
  startedAt: NOW - 60_000,
  endedAt: NOW - 50_000,
  ...over,
});

const sheet = (): HTMLElement => document.querySelector(".inbox-sheet") as HTMLElement;
const main = (): HTMLElement => document.querySelector(".inbox-main") as HTMLElement;
const items = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".inbox-item")];
const buttonNamed = (root: ParentNode, name: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll("button")].find((b) => b.textContent?.startsWith(name));
const key = (k: string, init: KeyboardEventInit = {}): KeyboardEvent => {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(e);
  return e;
};

let hostCalls: boolean[];
beforeEach(() => {
  document.body.innerHTML =
    '<button id="nav-people" class="nav-btn"></button><button id="inbox-button"></button>' +
    '<div id="view-workspace"></div><div id="view-dashboard"></div><div id="view-people" hidden></div>' +
    '<div id="view-changes" hidden></div><div id="view-session" hidden></div><div id="view-settings" hidden></div>';
  hostCalls = [];
  (window as unknown as { jarvis: unknown }).jarvis = {
    setWorkspaceVisible: (v: boolean) => {
      hostCalls.push(v);
      return Promise.resolve();
    },
  };
});
const opened: Inbox[] = [];
afterEach(() => {
  // Each open sheet holds the native view and a document key listener; release them.
  for (const inbox of opened.splice(0)) inbox.close();
  (window as unknown as { jarvis: unknown }).jarvis = undefined;
});

async function open(init: Parameters<typeof build>[0] = {}) {
  const b = build(init);
  const inbox = mountInbox(b.api as unknown as InboxApi);
  opened.push(inbox);
  await flush();
  inbox.open();
  await flush();
  return { ...b, inbox };
}

describe("Inbox list", () => {
  it("lists every source, with chip counts that match the badge number", async () => {
    const { api } = await open({
      requests: [req("sara")],
      cards: [
        edit("e1", { sensitive: [".vscode/settings.json"] }),
        agent("a1"),
        edit("old", { state: "applied" }),
      ],
      invitations: [
        { sid: "s", owner: "carol", projectKey: "k1", files: ["a", "b"], expiresAt: NOW + 60_000 },
        { sid: "gone", owner: "dave", projectKey: "k1", files: ["a"], expiresAt: NOW - 1 },
      ],
      history: [missed("eve"), missed("fay", { direction: "out" })],
      bodies: { a1: { text: "Which test covers token refresh?" } },
    });
    expect(api.workCards).toHaveBeenCalled();
    expect(items().length).toBe(5);
    const chips = [...document.querySelectorAll(".inbox-chip")].map((c) => c.textContent);
    expect(chips).toEqual(["All 4", "Edits 1", "Connect 2", "Agent 1", "Calls 1"]);
    expect(document.querySelector(".inbox-head")?.textContent).toContain("4 waiting for you");
    expect(sheet().textContent).toContain("Proposed edit · sensitive");
    expect(sheet().textContent).toContain("wants to connect");
    expect(sheet().textContent).toContain("Which test covers token refresh?");
    expect(sheet().textContent).toContain("Missed call");
    expect(sheet().textContent).not.toContain("@dave");
    expect(sheet().textContent).not.toContain("@fay");
  });

  it("a request from a discovery card says it came via GitHub", async () => {
    await open({ requests: [req("sara", { source: "github-card" }), req("omar")] });
    const sara = items().find((i) => i.textContent?.includes("@sara"));
    const omar = items().find((i) => i.textContent?.includes("@omar"));
    expect(sara?.textContent).toContain("via GitHub (follows you, or you follow them)");
    expect(omar?.textContent).not.toContain("via GitHub");
  });

  it("filters by chip", async () => {
    await open({ requests: [req("sara")], cards: [edit("e1"), agent("a1")] });
    buttonNamed(sheet(), "Connect")?.click();
    expect(items().length).toBe(1);
    expect(items()[0]?.textContent).toContain("@sara");
    buttonNamed(sheet(), "Agent")?.click();
    expect(items()[0]?.textContent).toContain("Message to your agent");
  });

  it("approves and declines a connect request", async () => {
    const { api } = await open({ requests: [req("sara")] });
    buttonNamed(sheet(), "Approve")?.click();
    await flush();
    expect(api.collabApprove).toHaveBeenCalledWith({ login: "sara" });
    buttonNamed(sheet(), "Decline")?.click();
    await flush();
    expect(api.collabDecline).toHaveBeenCalledWith({ login: "sara" });
  });

  it("answers or declines an agent message through workApprove / workReject", async () => {
    const { api } = await open({ cards: [agent("a1")], bodies: { a1: { text: "hi" } } });
    buttonNamed(sheet(), "Let agent answer")?.click();
    await flush();
    expect(api.workApprove).toHaveBeenCalledWith({ id: "a1", sessionId: "s1" });
    buttonNamed(sheet(), "Decline")?.click();
    await flush();
    expect(api.workReject).toHaveBeenCalledWith({ id: "a1" });
  });

  it("joins a co-edit invitation and shows the reason when it fails", async () => {
    const { api } = await open({
      invitations: [
        { sid: "s9", owner: "carol", projectKey: "k1", files: ["a"], expiresAt: NOW + 60_000 },
      ],
    });
    api.coeditJoin.mockResolvedValueOnce({ ok: false, reason: "offline" } as never);
    buttonNamed(sheet(), "Join")?.click();
    await flush();
    expect(api.coeditJoin).toHaveBeenCalledWith({ sid: "s9" });
    expect(sheet().querySelector(".people-error")?.textContent).toBe("The owner is offline.");
  });

  it("shows a refused-automatically notice with no actions", async () => {
    await open({
      cards: [edit("f1", { state: "failed", detail: "refused: git-dir", title: "Hook" })],
    });
    expect(items().length).toBe(1);
    expect(items()[0]?.textContent).toContain("Refused automatically");
    expect(items()[0]?.textContent).toContain("Diffs into .git are never applied");
    expect(items()[0]?.querySelector("button")).toBeNull();
  });

  it("follows onCollab, onWork and onCoedit pushes while open", async () => {
    const { handlers } = await open();
    expect(sheet().textContent).toContain("Nothing is waiting for you.");
    handlers.collab?.({ requests: [req("sara")] });
    expect(items().length).toBe(1);
    handlers.work?.({ cards: [agent("a1")], outgoing: [], shares: [], viewing: [] });
    handlers.coedit?.({
      owned: [],
      joined: [],
      invitations: [
        { sid: "s", owner: "carol", projectKey: "k", files: [], expiresAt: NOW + 60_000 },
      ],
    });
    expect(items().length).toBe(3);
    expect(document.querySelector(".inbox-head")?.textContent).toContain("3 waiting");
  });
});

describe("Inbox reply review", () => {
  const ready = (over: Record<string, unknown> = {}) =>
    agent("r1", { state: "reply-ready", hasReply: true, replyRev: 2, ...over });

  it("lists a ready reply, counts it, and sends exactly the revision on screen", async () => {
    const { api } = await open({
      cards: [ready()],
      bodies: { r1: { text: "Which test?", reply: "Run auth.test.ts", replyRev: 2 } as never },
    });
    await flush();
    expect(document.querySelector(".inbox-head")?.textContent).toContain("1 waiting");
    expect(items()[0]?.textContent).toContain("Your agent's reply");
    expect(items()[0]?.querySelector(".inbox-reply")?.textContent).toBe("Run auth.test.ts");
    buttonNamed(sheet(), "Send reply")?.click();
    await flush();
    expect(api.workSendReply).toHaveBeenCalledWith({ id: "r1", rev: 2 });
  });

  it("keeps Send reply off while the body is not the card's revision", async () => {
    const { api } = await open({
      cards: [ready()],
      bodies: { r1: { text: "q", reply: "old", replyRev: 1 } as never },
    });
    await flush();
    const send = buttonNamed(sheet(), "Send reply") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(items()[0]?.textContent).not.toContain("old");
    send.click();
    expect(api.workSendReply).not.toHaveBeenCalled();
  });

  it("offers Refresh reply only when the agent added more, and Decline rejects", async () => {
    const { api } = await open({
      cards: [ready({ replyMore: true })],
      bodies: { r1: { text: "q", reply: "r", replyRev: 2 } as never },
    });
    await flush();
    buttonNamed(sheet(), "Refresh reply")?.click();
    await flush();
    expect(api.workRefreshReply).toHaveBeenCalledWith({ id: "r1" });
    buttonNamed(sheet(), "Decline")?.click();
    await flush();
    expect(api.workReject).toHaveBeenCalledWith({ id: "r1" });
  });

  it("has no Refresh button without replyMore", async () => {
    await open({
      cards: [ready()],
      bodies: { r1: { text: "q", reply: "r", replyRev: 2 } as never },
    });
    await flush();
    expect(buttonNamed(sheet(), "Refresh reply")).toBeUndefined();
  });

  it("fetches the body again when the reply revision changes", async () => {
    const { api, handlers } = await open({
      cards: [ready()],
      bodies: { r1: { text: "q", reply: "r", replyRev: 2 } as never },
    });
    await flush();
    const before = api.workBody.mock.calls.length;
    handlers.work?.({ cards: [ready({ replyRev: 3 })], outgoing: [], shares: [], viewing: [] });
    await flush();
    expect(api.workBody.mock.calls.length).toBeGreaterThan(before);
  });

  it("shows a working agent with Decline only, uncounted", async () => {
    const { api } = await open({
      cards: [agent("w1", { state: "waiting-reply" })],
      bodies: { w1: { text: "q" } },
    });
    await flush();
    expect(items()[0]?.textContent).toContain("Waiting for your agent's reply");
    expect(document.querySelector(".inbox-head")?.textContent).toContain("0 waiting");
    expect(buttonNamed(sheet(), "Let agent answer")).toBeUndefined();
    buttonNamed(sheet(), "Decline")?.click();
    await flush();
    expect(api.workReject).toHaveBeenCalledWith({ id: "w1" });
  });
});

describe("Inbox review", () => {
  const pending = (over: Record<string, unknown> = {}) =>
    edit("e1", {
      sensitive: [".vscode/settings.json"],
      paths: ["README.md", ".vscode/settings.json"],
      ...over,
    });

  it("gates Apply behind the sensitive checkbox and then confirms without window.confirm", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const { api } = await open({
      cards: [pending()],
      bodies: { e1: { diff: SENSITIVE_DIFF } },
    });
    await flush();
    expect(main().querySelector(".inbox-banner")?.textContent).toContain(".vscode/settings.json");
    expect(main().querySelectorAll(".inbox-file").length).toBe(2);
    expect(main().textContent).toContain("SENSITIVE");
    const apply = main().querySelector(".inbox-apply") as HTMLButtonElement;
    expect(apply.textContent).toBe("Apply 2 files");
    expect(apply.disabled).toBe(true);
    apply.click();
    await flush();
    expect(api.workApprove).not.toHaveBeenCalled();

    const box = main().querySelector<HTMLInputElement>('.inbox-confirm input[type="checkbox"]');
    expect(main().querySelector(".inbox-confirm")?.textContent).toContain(
      "I read the change to .vscode/settings.json",
    );
    if (box === null) throw new Error("no checkbox");
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    expect((main().querySelector(".inbox-apply") as HTMLButtonElement).disabled).toBe(false);
    (main().querySelector(".inbox-apply") as HTMLButtonElement).click();
    await flush();
    expect(api.workApprove).toHaveBeenCalledWith({ id: "e1", confirmSensitive: true });
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("applies a plain diff with no confirmation flag and shows the header", async () => {
    const { api } = await open({
      cards: [edit("e1", { title: "Add readme" })],
      bodies: { e1: { diff: PLAIN_DIFF } },
    });
    await flush();
    expect(main().querySelector(".inbox-confirm")?.classList.contains("inbox-confirm--none")).toBe(
      true,
    );
    expect(main().querySelector(".inbox-main-title")?.textContent).toBe("Add readme");
    expect(main().querySelector(".inbox-main-sub")?.textContent).toContain("Proposed by @bob");
    expect(main().querySelector(".inbox-main-sub")?.textContent).toContain("+1 −0");
    (main().querySelector(".inbox-apply") as HTMLButtonElement).click();
    await flush();
    expect(api.workApprove).toHaveBeenCalledWith({ id: "e1" });
  });

  it("shows a .git diff as refused with no Apply or Edit button", async () => {
    await open({
      cards: [edit("e1", { paths: [".git/hooks/pre-commit"] })],
      bodies: { e1: { diff: GIT_DIFF } },
    });
    await flush();
    expect(main().querySelector(".inbox-banner--bad")?.textContent).toContain("touches .git");
    expect(main().querySelector(".inbox-apply")).toBeNull();
    expect(buttonNamed(main(), "Edit diff")).toBeUndefined();
    expect(buttonNamed(main(), "Reject")).toBeDefined();
  });

  it("an edited diff is sent as editedDiff and a confirm-sensitive answer raises the checkbox", async () => {
    const { api } = await open({ cards: [edit("e1")], bodies: { e1: { diff: PLAIN_DIFF } } });
    await flush();
    buttonNamed(main(), "Edit diff")?.click();
    const area = main().querySelector("textarea") as HTMLTextAreaElement;
    area.value = SENSITIVE_DIFF;
    area.dispatchEvent(new Event("input", { bubbles: true }));
    api.workApprove.mockResolvedValueOnce({ ok: false, reason: "confirm-sensitive" } as never);
    (main().querySelector(".inbox-apply") as HTMLButtonElement).click();
    await flush();
    expect(api.workApprove).toHaveBeenLastCalledWith({ id: "e1", editedDiff: SENSITIVE_DIFF });
    expect(sheet().querySelector(".people-error")).toBeNull();
    expect(main().querySelector(".inbox-banner")).not.toBeNull();
    const apply = main().querySelector(".inbox-apply") as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    // The edit survives the rebuild.
    expect((main().querySelector("textarea") as HTMLTextAreaElement).value).toBe(SENSITIVE_DIFF);
    const box = main().querySelector<HTMLInputElement>(".inbox-confirm input") as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    (main().querySelector(".inbox-apply") as HTMLButtonElement).click();
    await flush();
    expect(api.workApprove).toHaveBeenLastCalledWith({
      id: "e1",
      editedDiff: SENSITIVE_DIFF,
      confirmSensitive: true,
    });
  });

  it("editing the diff clears an earlier tick", async () => {
    await open({
      cards: [pending()],
      bodies: { e1: { diff: SENSITIVE_DIFF } },
    });
    await flush();
    const box = main().querySelector<HTMLInputElement>(".inbox-confirm input") as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event("change", { bubbles: true }));
    buttonNamed(main(), "Edit diff")?.click();
    const area = main().querySelector("textarea") as HTMLTextAreaElement;
    area.value = `${SENSITIVE_DIFF}\n`;
    area.dispatchEvent(new Event("input", { bubbles: true }));
    expect((main().querySelector(".inbox-confirm input") as HTMLInputElement).checked).toBe(false);
    expect((main().querySelector(".inbox-apply") as HTMLButtonElement).disabled).toBe(true);
  });

  it("a case-varied or dotted .git path is refused, and a draft that adds one loses Apply", async () => {
    await open({
      cards: [edit("e1", { paths: ["README.md"] })],
      bodies: {
        e1: {
          diff: GIT_DIFF.replaceAll(".git/", ".GIT./"),
        },
      },
    });
    await flush();
    expect(main().querySelector(".inbox-apply")).toBeNull();
  });

  it("an edited draft reaching into .git drops Apply but keeps Discard edits", async () => {
    await open({ cards: [edit("e1")], bodies: { e1: { diff: PLAIN_DIFF } } });
    await flush();
    buttonNamed(main(), "Edit diff")?.click();
    const area = main().querySelector("textarea") as HTMLTextAreaElement;
    area.value = GIT_DIFF;
    area.dispatchEvent(new Event("input", { bubbles: true }));
    expect(main().querySelector(".inbox-apply")).toBeNull();
    expect(buttonNamed(main(), "Discard edits")).toBeDefined();
  });

  it("a diff that failed to load shows Retry, and Retry fetches again", async () => {
    const b = build({ cards: [edit("e1")], bodies: { e1: { diff: PLAIN_DIFF } } });
    b.api.workBody
      .mockRejectedValueOnce(new Error("x"))
      .mockResolvedValueOnce({ id: "e1", diff: PLAIN_DIFF } as never);
    const inbox = mountInbox(b.api as unknown as InboxApi);
    opened.push(inbox);
    await flush();
    inbox.open();
    await flush();
    const t = MESSAGES.inboxUi("en");
    expect(main().textContent).not.toContain(t.loadingDiff);
    expect(main().textContent).toContain(t.diffFailed);
    (main().querySelector("[data-k=retry-diff]") as HTMLButtonElement).click();
    await flush();
    expect(b.api.workBody).toHaveBeenCalledTimes(2);
    expect(main().textContent).not.toContain(t.diffFailed);
    expect(main().querySelector(".inbox-apply")).not.toBeNull();
  });

  it("keeps Apply off until the diff body has loaded", async () => {
    const b = build({ cards: [edit("e1")], bodies: { e1: { diff: PLAIN_DIFF } } });
    let release!: () => void;
    b.api.workBody.mockImplementation((async ({ id }: { id: string }) => {
      await new Promise<void>((r) => {
        release = r;
      });
      return { id, diff: PLAIN_DIFF };
    }) as never);
    const inbox = mountInbox(b.api as unknown as InboxApi);
    opened.push(inbox);
    await flush();
    inbox.open();
    await flush();
    expect((main().querySelector(".inbox-apply") as HTMLButtonElement).disabled).toBe(true);
    release();
    await flush();
    expect((main().querySelector(".inbox-apply") as HTMLButtonElement).disabled).toBe(false);
  });

  it("a push while editing keeps the typed text", async () => {
    const { handlers } = await open({ cards: [edit("e1")], bodies: { e1: { diff: PLAIN_DIFF } } });
    await flush();
    buttonNamed(main(), "Edit diff")?.click();
    const area = main().querySelector("textarea") as HTMLTextAreaElement;
    area.value = "typed";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    handlers.work?.({
      cards: [edit("e1"), agent("a2")],
      outgoing: [],
      shares: [],
      viewing: [],
    });
    expect((main().querySelector("textarea") as HTMLTextAreaElement).value).toBe("typed");
  });
});

describe("Inbox keys", () => {
  it("J and K move between items; A applies and R rejects the selected edit", async () => {
    const { api } = await open({
      requests: [req("sara")],
      cards: [edit("e1"), edit("e2", { at: NOW - 5000 })],
      bodies: { e1: { diff: PLAIN_DIFF }, e2: { diff: PLAIN_DIFF } },
    });
    await flush();
    expect(items()[0]?.getAttribute("aria-current")).toBe("true");
    key("j");
    expect(items()[1]?.getAttribute("aria-current")).toBe("true");
    key("k");
    expect(items()[0]?.getAttribute("aria-current")).toBe("true");
    key("a");
    await flush();
    expect(api.workApprove).toHaveBeenCalledWith({ id: "e1" });
    key("j");
    key("r");
    await flush();
    expect(api.workReject).toHaveBeenCalledWith({ id: "e2" });
  });

  it("A does nothing while Apply is not allowed", async () => {
    const { api } = await open({
      cards: [edit("e1", { sensitive: ["x"] })],
      bodies: { e1: { diff: PLAIN_DIFF } },
    });
    await flush();
    key("a");
    await flush();
    expect(api.workApprove).not.toHaveBeenCalled();
  });

  it("ignores keys typed in the diff editor and chords with a modifier", async () => {
    const { api } = await open({ cards: [edit("e1")], bodies: { e1: { diff: PLAIN_DIFF } } });
    await flush();
    buttonNamed(main(), "Edit diff")?.click();
    const area = main().querySelector("textarea") as HTMLTextAreaElement;
    area.focus();
    area.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
    area.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true }));
    key("a", { metaKey: true, shiftKey: true });
    key("a", { repeat: true });
    await flush();
    expect(api.workApprove).not.toHaveBeenCalled();
    expect(api.workReject).not.toHaveBeenCalled();
  });
});

describe("Inbox sheet", () => {
  it("is a dialog, Esc closes it, focus returns to the bell, and it holds the native view", async () => {
    showView("workspace");
    const bell = document.getElementById("inbox-button") as HTMLButtonElement;
    bell.focus();
    const b = build({ requests: [req("sara")] });
    const inbox = mountInbox(b.api as unknown as InboxApi);
    opened.push(inbox);
    await flush();
    expect(hostCalls.at(-1)).toBe(true);
    inbox.open();
    await flush();
    const panel = document.querySelector(".inbox-panel") as HTMLElement;
    expect(panel.getAttribute("role")).toBe("dialog");
    expect(panel.getAttribute("aria-modal")).toBe("true");
    expect(hostCalls.at(-1)).toBe(false);
    expect(bell.getAttribute("aria-pressed")).toBe("true");
    expect(panel.contains(document.activeElement)).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sheet().hidden).toBe(true);
    expect(hostCalls.at(-1)).toBe(true);
    expect(document.activeElement).toBe(bell);
    expect(bell.getAttribute("aria-pressed")).toBe("false");
  });

  it("closes when a top-bar tab is clicked and toggles from the bell", async () => {
    const b = build();
    const inbox = mountInbox(b.api as unknown as InboxApi);
    opened.push(inbox);
    await flush();
    inbox.toggle();
    expect(inbox.isOpen()).toBe(true);
    (document.getElementById("nav-people") as HTMLButtonElement).click();
    expect(inbox.isOpen()).toBe(false);
    inbox.toggle();
    inbox.toggle();
    expect(inbox.isOpen()).toBe(false);
  });

  it("the chord Cmd+Shift+A (Ctrl+Shift+A on linux) opens and closes it", async () => {
    const b = build();
    const inbox = mountInbox(b.api as unknown as InboxApi);
    opened.push(inbox);
    wireInboxChord(inbox, () => "darwin");
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "A", metaKey: true, shiftKey: true, bubbles: true }),
    );
    expect(inbox.isOpen()).toBe(true);
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "A", metaKey: true, shiftKey: true, bubbles: true }),
    );
    expect(inbox.isOpen()).toBe(false);
    // A plain A, or Ctrl+Shift+A on a Mac, is not the chord.
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "A", ctrlKey: true, shiftKey: true, bubbles: true }),
    );
    expect(inbox.isOpen()).toBe(false);
  });

  it("J/K/A/R do nothing after the sheet closes", async () => {
    const { api, inbox } = await open({
      cards: [edit("e1")],
      bodies: { e1: { diff: PLAIN_DIFF } },
    });
    await flush();
    inbox.close();
    key("a");
    key("r");
    await flush();
    expect(api.workApprove).not.toHaveBeenCalled();
    expect(api.workReject).not.toHaveBeenCalled();
  });

  it("opening the inbox while Add person is open closes Add person first, and back", async () => {
    showView("workspace");
    const ap = mountAddPerson({
      collabCreateInvite: vi.fn(),
      collabPreviewInvite: vi.fn(),
      collabAcceptInvite: vi.fn(),
      collabGithubPeople: vi.fn(() => new Promise(() => undefined)),
      collabGithubConnect: vi.fn(),
      onCollabGithub: vi.fn(),
    } as never);
    const b = build();
    const inbox = mountInbox(b.api as unknown as InboxApi);
    opened.push(inbox);
    ap.open();
    expect(hostCalls.at(-1)).toBe(false);
    inbox.open();
    expect(ap.isOpen()).toBe(false);
    expect(inbox.isOpen()).toBe(true);
    expect(hostCalls.at(-1)).toBe(false);
    ap.open();
    expect(inbox.isOpen()).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(ap.isOpen()).toBe(false);
    expect(hostCalls.at(-1)).toBe(true);
  });

  it("registers each push listener once however often it opens", async () => {
    const b = build();
    const inbox = mountInbox(b.api as unknown as InboxApi);
    opened.push(inbox);
    inbox.open();
    inbox.close();
    inbox.open();
    expect(b.api.onCollab).toHaveBeenCalledTimes(1);
    expect(b.api.onWork).toHaveBeenCalledTimes(1);
    expect(b.api.onCoedit).toHaveBeenCalledTimes(1);
  });
});

describe("Inbox: missed calls (beta 5)", () => {
  async function openWith(history: unknown[], dismissed: string[] = []) {
    const b = build({ history });
    const api = {
      ...b.api,
      collabContacts: vi.fn(async () => [
        {
          login: "gaber",
          displayLogin: "gaber",
          name: "Mohamed Gaber",
          state: "active",
          roles: {},
        },
      ]),
      inboxDismissedCalls: vi.fn(async () => [...dismissed]),
      inboxDismissCall: vi.fn(async ({ key }: { key: string }) => {
        dismissed.push(key);
        return [...dismissed];
      }),
    };
    const opts = { startCall: vi.fn(), openChat: vi.fn() };
    const inbox = mountInbox(api as unknown as InboxApi, opts);
    opened.push(inbox);
    await flush();
    inbox.open();
    await flush();
    return { api, opts, inbox };
  }

  it("says how many missed calls when nothing else waits, in the header", async () => {
    await openWith([missed("gaber"), missed("eve", { call: "c2" })]);
    expect(document.querySelector(".inbox-head")?.textContent).toContain("2 missed calls");
    expect(document.querySelector(".inbox-head")?.textContent).not.toContain("0 waiting");
  });

  it("shows the name, @login, the kind and the relative time, with Call back, Video, Message, Dismiss", async () => {
    const { opts } = await openWith([missed("gaber", { kind: "video" })]);
    const card = items()[0] as HTMLElement;
    expect(card.textContent).toContain("Mohamed Gaber");
    expect(card.textContent).toContain("@gaber");
    expect(card.textContent).toContain("Video call · ");
    expect(card.textContent).toContain("1 min ago");
    buttonNamed(card, "Call back")?.click();
    expect(opts.startCall).toHaveBeenLastCalledWith(["gaber"], "audio");
    expect(sheet().hidden).toBe(true);
  });

  it("calls back with video, opens the chat, and dismisses (off the list, not the history)", async () => {
    const { api, opts, inbox } = await openWith([missed("gaber")]);
    buttonNamed(items()[0] as HTMLElement, "Video")?.click();
    expect(opts.startCall).toHaveBeenLastCalledWith(["gaber"], "video");
    inbox.open();
    await flush();
    buttonNamed(items()[0] as HTMLElement, "Message")?.click();
    expect(opts.openChat).toHaveBeenCalledWith("gaber");
    inbox.open();
    await flush();
    buttonNamed(items()[0] as HTMLElement, "Dismiss")?.click();
    await flush();
    expect(api.inboxDismissCall).toHaveBeenCalledWith({ key: "gaber:c-gaber" });
    expect(items()).toHaveLength(0);
  });

  it("leaves out a call dismissed earlier (on any device)", async () => {
    await openWith([missed("gaber")], ["gaber:c-gaber"]);
    expect(items()).toHaveLength(0);
  });
});

describe("Inbox request cards (Handle it as)", () => {
  const request = (id: string, over: Record<string, unknown> = {}) =>
    agent(id, {
      kind: "request",
      title: "Make it 45 s",
      targets: [
        { id: "s-new", label: "jarvis · Claude #2" },
        { id: "s-old", label: "jarvis · Claude #1" },
      ],
      canApply: false,
      ...over,
    });
  const seg = (): HTMLElement => sheet().querySelector(".inbox-seg") as HTMLElement;

  it("shows the request and asks my agent in the most recent session by default", async () => {
    const { api } = await open({
      cards: [request("r1")],
      bodies: { r1: { text: "Make it 45 s" } },
    });
    expect(items()[0]?.textContent).toContain("Request");
    expect(items()[0]?.textContent).toContain("Make it 45 s");
    expect([...seg().querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Ask my agent",
      "Apply the change",
      "Just reply in chat",
    ]);
    // No change attached: Apply is off.
    expect(buttonNamed(seg(), "Apply the change")?.disabled).toBe(true);
    expect(sheet().querySelector<HTMLSelectElement>(".inbox-session select")?.value).toBe("s-new");
    buttonNamed(sheet(), "Approve")?.click();
    await flush();
    expect(api.workApprove).toHaveBeenCalledWith({ id: "r1", as: "agent", sessionId: "s-new" });
  });

  it("applies an attached change when the role allows it", async () => {
    const { api } = await open({
      cards: [request("r2", { canApply: true, hasDiff: true, paths: ["a.ts"] })],
      bodies: { r2: { text: "fix", diff: PLAIN_DIFF } },
    });
    buttonNamed(seg(), "Apply the change")?.click();
    await flush();
    expect(sheet().querySelector(".inbox-session")).toBeNull();
    buttonNamed(sheet(), "Approve")?.click();
    await flush();
    expect(api.workApprove).toHaveBeenCalledWith({ id: "r2", as: "apply" });
  });

  it("Just reply in chat opens the chat with the request quoted", async () => {
    const b = build({ cards: [request("r3")], bodies: { r3: { text: "line one\nline two" } } });
    const openChat = vi.fn();
    const inbox = mountInbox(b.api as unknown as InboxApi, { openChat });
    opened.push(inbox);
    await flush();
    inbox.open();
    await flush();
    buttonNamed(seg(), "Just reply in chat")?.click();
    await flush();
    buttonNamed(sheet(), "Approve")?.click();
    await flush();
    expect(b.api.workApprove).toHaveBeenCalledWith({ id: "r3", as: "chat" });
    expect(openChat).toHaveBeenCalledWith("bob", "> line one\n> line two\n\n");
  });

  it("Decline rejects the request", async () => {
    const { api } = await open({ cards: [request("r4")], bodies: { r4: { text: "x" } } });
    buttonNamed(sheet(), "Decline")?.click();
    await flush();
    expect(api.workReject).toHaveBeenCalledWith({ id: "r4" });
  });
});

describe("Inbox: fix-room push requests", () => {
  beforeEach(() => forgetPushOutcomes());
  const push = {
    id: "pushreq1",
    team: "j-0123456789ab",
    sessionId: "s1",
    agent: "you-agent",
    branch: "fix/login-bug",
    head: "c04e8aa1234567890",
    commits: 3,
    tasks: [3, 5, 6],
    at: NOW,
    text: "x",
  };
  async function openWithPush() {
    const b = build();
    let onUpdate: ((u: unknown) => void) | undefined;
    const api = {
      ...b.api,
      fixroomPending: vi.fn(async () => [push]),
      fixroomDecidePush: vi.fn(async () => ({ ok: true })),
      onFixroom: vi.fn((cb: (u: unknown) => void) => {
        onUpdate = cb;
      }),
    };
    const inbox = mountInbox(api as unknown as InboxApi);
    opened.push(inbox);
    await flush();
    inbox.open();
    await flush();
    return { api, inbox, update: (u: unknown) => onUpdate?.(u) };
  }

  it("lists the request with Push / Not yet, counted as waiting, and Push asks Jarvis to push", async () => {
    const { api } = await openWithPush();
    const card = document.querySelector(".fixroom-push") as HTMLElement;
    expect(card.textContent).toContain(
      "you-agent wants to push 3 commits to fix/login-bug (fixes #3, #5, #6)",
    );
    expect(document.querySelector(".inbox-title-h")?.nextElementSibling?.textContent).toContain(
      "1",
    );
    (card.querySelector(".fixroom-push-go") as HTMLButtonElement).click();
    await flush();
    expect(api.fixroomDecidePush).toHaveBeenCalledWith({ id: "pushreq1", push: true });
    expect(card.textContent).toContain("Pushed c04e8aa · re-check asked");
  });

  it("still shows the answer when the list empties while Jarvis pushes", async () => {
    forgetPushOutcomes();
    const b = build();
    let onUpdate: ((u: unknown) => void) | undefined;
    let settle: (v: unknown) => void = () => undefined;
    const api = {
      ...b.api,
      fixroomPending: vi.fn(async () => [push]),
      fixroomDecidePush: vi.fn(
        () =>
          new Promise((resolve) => {
            settle = resolve;
          }),
      ),
      onFixroom: vi.fn((cb: (u: unknown) => void) => {
        onUpdate = cb;
      }),
    };
    const inbox = mountInbox(api as unknown as InboxApi);
    opened.push(inbox);
    await flush();
    inbox.open();
    await flush();
    (document.querySelector(".fixroom-push-go") as HTMLButtonElement).click();
    // Jarvis announces the change before the push has run: the request leaves the waiting list.
    onUpdate?.({ pending: [] });
    await flush();
    settle({ error: "rejected", reason: "remote: x" });
    await flush();
    expect(document.querySelector(".inbox-sheet")?.textContent).toContain(
      "GitHub refused the push (someone pushed first?)",
    );
    expect(document.querySelector(".inbox-sheet")?.textContent).not.toContain("remote: x");
  });

  it("drops the request when the pending list empties", async () => {
    const { update } = await openWithPush();
    update({ pending: [] });
    await flush();
    expect(document.querySelector(".fixroom-push")).toBeNull();
  });
});
