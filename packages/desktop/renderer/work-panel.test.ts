// @vitest-environment jsdom
import type { Contact } from "@jarvis/core";
import { describe, expect, it, vi } from "vitest";
import type { WorkCard, WorkSnapshot, WorkViewingText } from "../src/core/collab-work.js";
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
  text: XSS,
  ...over,
});

const DIFF = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n";

function fakeApi(initial: Partial<WorkSnapshot> = {}, viewing: WorkViewingText[] = []) {
  let listener: (s: WorkSnapshot) => void = () => {};
  const snap: WorkSnapshot = { cards: [], outgoing: [], shares: [], viewing: [], ...initial };
  const ok = async () => ({ ok: true as const });
  const api = {
    workCards: vi.fn(async () => snap),
    workApprove: vi.fn(ok),
    workReject: vi.fn(ok),
    workSendReply: vi.fn(ok),
    workSendMessage: vi.fn(ok),
    workProposeEdit: vi.fn(ok),
    workShareStart: vi.fn(ok),
    workShareStop: vi.fn(ok),
    workViewing: vi.fn(async () => viewing),
    onWork: vi.fn((cb: (s: WorkSnapshot) => void) => {
      listener = cb;
    }),
    collabContacts: vi.fn(async () => [bob]),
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
  return { api, push: (s: WorkSnapshot) => listener(s) };
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const buttonNamed = (root: HTMLElement, name: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === name);

async function mount(initial: Partial<WorkSnapshot> = {}, viewing: WorkViewingText[] = []) {
  const root = document.createElement("section");
  const { api, push } = fakeApi(initial, viewing);
  renderWorkPanel(root, api as never);
  await settle();
  await settle();
  return { root, api, push };
}

describe("renderWorkPanel", () => {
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

  it("shows the reply for review, then sends it, with or without auto-send", async () => {
    const { root, api } = await mount({ cards: [card({ state: "reply-ready", reply: XSS })] });
    expect(root.querySelector(".work-card-reply")?.textContent).toBe(XSS);
    buttonNamed(root, "Send reply")?.click();
    expect(api.workSendReply).toHaveBeenCalledWith({ id: "card-1" });
    await settle();
    buttonNamed(root, "Send, and auto-send this conversation")?.click();
    expect(api.workSendReply).toHaveBeenLastCalledWith({ id: "card-1", autoSend: true });
  });

  it("applies a proposed edit as is, or the owner's edited diff", async () => {
    const edit = card({ kind: "edit", text: undefined, title: XSS, diff: DIFF, paths: ["a"] });
    const { root, api } = await mount({ cards: [edit] });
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
    const { root, push, api } = await mount({}, [v]);
    const { text: _t, ...meta } = v;
    push({ cards: [], outgoing: [], shares: [], viewing: [meta] });
    await settle();
    expect(root.querySelector(".work-viewer-text")?.textContent).toBe(XSS);
    expect(root.querySelector("img")).toBeNull();
    buttonNamed(root, "Stop viewing")?.click();
    expect(api.workShareStop).toHaveBeenCalledWith({ id: "share-r" });
  });
});
