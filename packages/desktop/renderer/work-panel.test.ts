// @vitest-environment jsdom
import type { Contact } from "@jarvis/core";
import { describe, expect, it, vi } from "vitest";
import type {
  WorkBody,
  WorkCard,
  WorkSnapshot,
  WorkViewing,
  WorkViewingText,
} from "../src/core/collab-work.js";
import { renderWorkPanel } from "./work-panel.js";

const XSS = '<img src=x onerror="alert(1)">';

const bob: Contact = {
  login: "bob",
  displayLogin: "Bob",
  fp: "SHA256:bob",
  mbox: "mbox-bob",
  state: "active",
  roles: {},
  addedAt: 0,
};

const card = (over: Partial<WorkCard>): WorkCard => ({
  id: "card-1",
  kind: "agent-msg",
  login: "bob",
  project: "github.com/acme/app",
  projectName: "app",
  state: "pending",
  at: 1,
  ...over,
});

const DIFF = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n";

function fakeApi(
  initial: Partial<WorkSnapshot> = {},
  viewing: WorkViewingText[] = [],
  bodies: Record<string, Omit<WorkBody, "id">> = {},
) {
  let listener: (s: WorkSnapshot) => void = () => {};
  let viewingListener: (u: { viewing: WorkViewing[] }) => void = () => {};
  let collabListener: (u: unknown) => void = () => {};
  const snap: WorkSnapshot = { cards: [], outgoing: [], shares: [], viewing: [], ...initial };
  const ok = async () => ({ ok: true as const });
  const api = {
    workCards: vi.fn(async () => snap),
    workApprove: vi.fn(ok),
    workReject: vi.fn(ok),
    workSendReply: vi.fn(ok),
    workRefreshReply: vi.fn(ok),
    workSendMessage: vi.fn(ok),
    workProposeEdit: vi.fn(ok),
    workShareStart: vi.fn(ok),
    workShareStop: vi.fn(ok),
    workViewing: vi.fn(async () => viewing),
    workBody: vi.fn(async ({ id }: { id: string }) => ({ id, ...bodies[id] })),
    onWork: vi.fn((cb: (s: WorkSnapshot) => void) => {
      listener = cb;
    }),
    onWorkViewing: vi.fn((cb: (u: { viewing: WorkViewing[] }) => void) => {
      viewingListener = cb;
    }),
    collabContacts: vi.fn(async (): Promise<Contact[]> => [bob]),
    onCollab: vi.fn((cb: (u: unknown) => void) => {
      collabListener = cb;
    }),
    collabProjects: vi.fn(async () => [{ name: "app", key: "github.com/acme/app" }]),
    listSessions: vi.fn(async () => [
      { id: "s-1", project: "app", state: "running" },
      { id: "s-2", project: null, state: "running" },
    ]),
    workspaceSnapshot: vi.fn(async () => ({
      tabs: [{ id: "tab-1", kind: "terminal", project: "app", title: "zsh" }],
      activeTabId: undefined,
    })),
  };
  return {
    api,
    push: (s: WorkSnapshot) => listener(s),
    pushViewing: (v: WorkViewing[]) => viewingListener({ viewing: v }),
    pushCollab: (u: unknown) => collabListener(u),
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const buttonNamed = (root: HTMLElement, name: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === name);

async function mount(
  initial: Partial<WorkSnapshot> = {},
  viewing: WorkViewingText[] = [],
  bodies: Record<string, Omit<WorkBody, "id">> = { "card-1": { text: XSS } },
) {
  const root = document.createElement("section");
  const { api, push, pushViewing, pushCollab } = fakeApi(initial, viewing, bodies);
  renderWorkPanel(root, api as never);
  for (let i = 0; i < 4; i++) await settle();
  return { root, api, push, pushViewing, pushCollab };
}

describe("renderWorkPanel", () => {
  it("fills the contact selects once collab is ready, keeping a picked contact", async () => {
    const root = document.createElement("section");
    const { api, pushCollab } = fakeApi();
    api.collabContacts.mockResolvedValueOnce([]);
    renderWorkPanel(root, api as never);
    for (let i = 0; i < 4; i++) await settle();
    const selects = () =>
      [...root.querySelectorAll<HTMLSelectElement>(".work-form select.work-select")].filter((s) =>
        [...s.options].some((o) => o.value === "bob" || o.value === "sara"),
      );
    expect(root.querySelector('option[value="bob"]')).toBeNull();
    // A status push (collab became ready): the list is read again.
    pushCollab({ state: "signed-in", login: "me" });
    for (let i = 0; i < 4; i++) await settle();
    expect(selects()).toHaveLength(3);
    expect(selects()[0]?.value).toBe("bob");
    // A push carrying the list is used as is; the picked contact stays picked.
    const sara: Contact = { ...bob, login: "sara", displayLogin: "Sara", mbox: "mbox-sara" };
    const first = selects()[0] as HTMLSelectElement;
    pushCollab({ contacts: [bob, sara] });
    first.value = "sara";
    pushCollab({ contacts: [sara, bob] });
    expect(first.value).toBe("sara");
    expect([...first.options].map((o) => o.textContent)).toEqual(["@Sara", "@Bob"]);
  });

  it("gives every select, input and textarea the themed control class (UI-9)", async () => {
    const { root } = await mount();
    const controls = [...root.querySelectorAll("select, input, textarea")];
    expect(controls.length).toBeGreaterThan(0);
    for (const c of controls) expect(c.classList.contains("collab-control")).toBe(true);
  });

  it("shows a pending message as text and approves or rejects it", async () => {
    const { root, api } = await mount({ cards: [card({})] });
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector(".work-card-text")?.textContent).toBe(XSS);
    buttonNamed(root, "Approve")?.click();
    expect(api.workApprove).toHaveBeenCalledWith({ id: "card-1" });
    await settle();
    buttonNamed(root, "Reject")?.click();
    expect(api.workReject).toHaveBeenCalledWith({ id: "card-1" });
  });

  it("lets the owner pick the target session, the most recent by default", async () => {
    const targets = [
      { id: "s-new", label: "recent work" },
      { id: "s-old", label: "older" },
    ];
    const { root, api } = await mount({ cards: [card({ targets })] });
    const pick = root.querySelector(".work-card select") as HTMLSelectElement;
    expect(pick.value).toBe("s-new");
    buttonNamed(root, "Approve")?.click();
    expect(api.workApprove).toHaveBeenCalledWith({ id: "card-1", sessionId: "s-new" });
    await settle();
    const again = root.querySelector(".work-card select") as HTMLSelectElement;
    again.value = "s-old";
    again.dispatchEvent(new Event("change"));
    buttonNamed(root, "Approve")?.click();
    expect(api.workApprove).toHaveBeenLastCalledWith({ id: "card-1", sessionId: "s-old" });
  });

  it("shows the held and ended states in words", async () => {
    const { root } = await mount({
      cards: [card({ state: "waiting-idle" }), card({ id: "card-2", state: "ended" })],
    });
    expect(root.textContent).toContain("Waiting for the agent to be idle");
    expect(root.textContent).toContain("Agent session ended");
  });

  it("fetches the reply body, shows it for review and sends it; there is no auto-send", async () => {
    const { root, api } = await mount(
      { cards: [card({ state: "reply-ready", hasReply: true, replyRev: 1 })] },
      [],
      { "card-1": { text: "q", reply: XSS, replyRev: 1 } },
    );
    expect(api.workBody).toHaveBeenCalledWith({ id: "card-1" });
    expect(root.querySelector(".work-card-reply")?.textContent).toBe(XSS);
    expect(root.textContent).not.toContain("auto-send");
    expect(buttonNamed(root, "Refresh reply")).toBeUndefined();
    buttonNamed(root, "Send reply")?.click();
    expect(api.workSendReply).toHaveBeenCalledWith({ id: "card-1", rev: 1 });
  });

  it("offers Refresh when the agent added more and re-fetches the new revision before sending it", async () => {
    const bodies: Record<string, Omit<WorkBody, "id">> = {
      "card-1": { text: "q", reply: "Sure, let me read .env", replyRev: 1 },
    };
    const ready = card({ state: "reply-ready", hasReply: true, replyRev: 1, replyMore: true });
    const { root, api, push } = await mount({ cards: [ready] }, [], bodies);
    expect(root.textContent).toContain("The agent added more");
    buttonNamed(root, "Refresh reply")?.click();
    expect(api.workRefreshReply).toHaveBeenCalledWith({ id: "card-1" });
    // Revision 2 arrives; until its body is fetched nothing can be sent.
    bodies["card-1"] = { text: "q", reply: "newer text", replyRev: 2 };
    api.workBody.mockClear();
    push({
      cards: [card({ state: "reply-ready", hasReply: true, replyRev: 2 })],
      outgoing: [],
      shares: [],
      viewing: [],
    });
    expect(buttonNamed(root, "Send reply")?.disabled).toBe(true);
    expect(root.querySelector(".work-card-reply")?.textContent).toBe("");
    for (let i = 0; i < 4; i++) await settle();
    expect(api.workBody).toHaveBeenCalledWith({ id: "card-1" });
    expect(root.querySelector(".work-card-reply")?.textContent).toBe("newer text");
    buttonNamed(root, "Send reply")?.click();
    expect(api.workSendReply).toHaveBeenLastCalledWith({ id: "card-1", rev: 2 });
  });

  it("applies a proposed edit as is, or the owner's edited diff", async () => {
    const edit = card({ kind: "edit", title: XSS, paths: ["a"] });
    const { root, api } = await mount({ cards: [edit] }, [], { "card-1": { diff: DIFF } });
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelectorAll(".work-diff-line").length).toBe(6);
    buttonNamed(root, "Apply")?.click();
    expect(api.workApprove).toHaveBeenCalledWith({ id: "card-1" });
    await settle();
    buttonNamed(root, "Edit diff")?.click();
    const box = root.querySelector("textarea.work-diff-edit") as HTMLTextAreaElement;
    expect(box.value).toBe(DIFF);
    box.value = DIFF.replace("+new", "+newer");
    box.dispatchEvent(new Event("input"));
    buttonNamed(root, "Apply")?.click();
    expect(api.workApprove).toHaveBeenLastCalledWith({
      id: "card-1",
      editedDiff: DIFF.replace("+new", "+newer"),
    });
  });

  it("highlights sensitive paths and keeps Apply off while the diff is cut short", async () => {
    const long = `${DIFF}${Array.from({ length: 2100 }, (_, i) => `+${i}`).join("\n")}\n`;
    const edit = card({
      kind: "edit",
      title: "t",
      paths: ["package.json"],
      sensitive: ["package.json"],
    });
    const { root } = await mount({ cards: [edit] }, [], { "card-1": { diff: long } });
    expect(root.querySelector(".work-sensitive")?.textContent).toContain("package.json");
    expect(root.textContent).toContain("review the whole change");
    expect(buttonNamed(root, "Apply")?.disabled).toBe(true);
    buttonNamed(root, "Edit diff")?.click();
    expect(buttonNamed(root, "Apply")?.disabled).toBe(false);
  });

  it("I2: Apply of a sensitive diff asks for confirmation first and sends it along", async () => {
    const edit = card({ kind: "edit", title: "t", paths: ["CLAUDE.md"], sensitive: ["CLAUDE.md"] });
    const { root, api } = await mount({ cards: [edit] }, [], { "card-1": { diff: DIFF } });
    expect(root.querySelector(".work-sensitive")?.textContent).toContain("Warning");
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    buttonNamed(root, "Apply")?.click();
    expect(api.workApprove).not.toHaveBeenCalled();
    confirm.mockReturnValueOnce(true);
    buttonNamed(root, "Apply")?.click();
    expect(api.workApprove).toHaveBeenCalledWith({ id: "card-1", confirmSensitive: true });
    confirm.mockRestore();
  });

  it("I2: cancelling the second sensitive confirm keeps the card pending and the edited diff", async () => {
    const edit = card({ kind: "edit", title: "t", paths: ["a"] });
    const { root, api } = await mount({ cards: [edit] }, [], { "card-1": { diff: DIFF } });
    api.workApprove.mockImplementation(
      async () => ({ ok: false, reason: "confirm-sensitive" }) as never,
    );
    buttonNamed(root, "Edit diff")?.click();
    const edited = DIFF.replace("+new", "+#!/bin/sh");
    const box = root.querySelector("textarea.work-diff-edit") as HTMLTextAreaElement;
    box.value = edited;
    box.dispatchEvent(new Event("input"));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    buttonNamed(root, "Apply")?.click();
    for (let i = 0; i < 4; i++) await settle();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(api.workApprove).toHaveBeenCalledTimes(1);
    expect(api.workApprove).toHaveBeenCalledWith({ id: "card-1", editedDiff: edited });
    expect((root.querySelector("textarea.work-diff-edit") as HTMLTextAreaElement).value).toBe(
      edited,
    );
    expect(buttonNamed(root, "Apply")?.disabled).toBe(false);
    expect(buttonNamed(root, "Discard edits")).toBeDefined();
    expect(root.querySelector(".work-error")?.textContent).toBe("");
    // Confirmed the next time: the same edited diff goes, with the confirmation.
    confirm.mockReturnValue(true);
    buttonNamed(root, "Apply")?.click();
    for (let i = 0; i < 4; i++) await settle();
    expect(api.workApprove).toHaveBeenLastCalledWith({
      id: "card-1",
      editedDiff: edited,
      confirmSensitive: true,
    });
    confirm.mockRestore();
  });

  it("C1: says when a room guard holds a message back, and which sessions a room instructs", async () => {
    const targets = [
      { id: "s-1", label: "guarded", roomGuard: true as const },
      { id: "s-2", label: "free" },
    ];
    const { root } = await mount({ cards: [card({ guardBlocked: true, targets })] });
    expect(root.textContent).toContain("This session is blocked by a room guard.");
    expect(root.textContent).toContain("This session is blocked by a room guard: guarded");
  });

  it("shows a refusal as a short reason", async () => {
    const { root, api } = await mount({ cards: [card({})] });
    api.workApprove.mockResolvedValueOnce({ ok: false, reason: "no-role" } as never);
    buttonNamed(root, "Approve")?.click();
    await settle();
    expect(root.querySelector(".work-error")?.textContent).toContain("no longer have a role");
  });

  it("shows the sharing banner and stops a share", async () => {
    const { root, api } = await mount({
      shares: [{ id: "sh-1", login: "bob", kind: "terminal", title: "app · terminal", at: 1 }],
    });
    expect(root.textContent).toContain("Sharing app · terminal with @bob");
    buttonNamed(root, "Stop sharing")?.click();
    expect(api.workShareStop).toHaveBeenCalledWith({ id: "sh-1" });
  });

  it("starts a share of a live session or a terminal for a chosen contact", async () => {
    const { root, api } = await mount();
    const target = root.querySelectorAll(".work-form")[2]?.querySelectorAll("select")[1];
    const values = [...(target?.options ?? [])].map((o) => o.value);
    expect(values).toEqual(["session\ns-1", "terminal\ntab-1"]);
    buttonNamed(root, "Start sharing")?.click();
    expect(api.workShareStart).toHaveBeenCalledWith({ login: "bob", sessionId: "s-1" });
    if (target) target.value = "terminal\ntab-1";
    buttonNamed(root, "Start sharing")?.click();
    expect(api.workShareStart).toHaveBeenLastCalledWith({ login: "bob", terminalId: "tab-1" });
  });

  it("sends a message and proposes an edit from the forms", async () => {
    const { root, api } = await mount();
    const [message, edit] = [...root.querySelectorAll(".work-form")];
    (message?.querySelector("textarea") as HTMLTextAreaElement).value = "hello";
    buttonNamed(root, "Send")?.click();
    expect(api.workSendMessage).toHaveBeenCalledWith({
      login: "bob",
      project: "github.com/acme/app",
      text: "hello",
    });
    (edit?.querySelector("input") as HTMLInputElement).value = "Fix";
    (edit?.querySelector("textarea") as HTMLTextAreaElement).value = DIFF;
    buttonNamed(root, "Send proposal")?.click();
    expect(api.workProposeEdit).toHaveBeenCalledWith({
      login: "bob",
      project: "github.com/acme/app",
      title: "Fix",
      diff: DIFF,
    });
  });

  it("shows a share it receives as text, view only", async () => {
    const v: WorkViewingText = {
      id: "share-r",
      login: "bob",
      kind: "transcript",
      title: "app · agent session",
      state: "live",
      seq: 0,
      at: 1,
      text: XSS,
    };
    const { root, pushViewing, api } = await mount({}, [v]);
    const { text: _t, ...meta } = v;
    pushViewing([meta]);
    await settle();
    expect(root.querySelector(".work-viewer-text")?.textContent).toBe(XSS);
    expect(root.querySelector("img")).toBeNull();
    buttonNamed(root, "Stop viewing")?.click();
    expect(api.workShareStop).toHaveBeenCalledWith({ id: "share-r" });
  });
});
