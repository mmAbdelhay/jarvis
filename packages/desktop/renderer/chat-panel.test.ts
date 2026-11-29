// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { ChatMessageView, ChatSummary, ChatUpdate } from "../src/core/collab-chat.js";
import type { TransferView } from "../src/core/collab-files.js";
import { cleanText, formatSize, renderChatPanel } from "./chat-panel.js";

const CONV = "c".repeat(22);

function summary(over: Partial<ChatSummary> = {}): ChatSummary {
  return {
    id: CONV,
    kind: "direct",
    members: ["alice", "bob"],
    creator: "alice",
    unread: 0,
    unreachable: [],
    cantReach: [],
    ...over,
  };
}

function msg(over: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    id: "m1",
    from: "bob",
    at: 1,
    text: "hi",
    mine: false,
    delivered: [],
    read: [],
    ...over,
  };
}

function makeApi(
  convs: ChatSummary[],
  messages: ChatMessageView[] = [],
  transfers: TransferView[] = [],
) {
  let push: ((u: ChatUpdate) => void) | undefined;
  const api = {
    chatList: vi.fn(async () => convs),
    chatMessages: vi.fn(async () => messages),
    chatSend: vi.fn(async (_i: { conv?: string; to?: string; text: string }) => ({
      conv: CONV,
      id: "m9",
    })),
    chatMarkRead: vi.fn(async () => {}),
    chatCreateGroup: vi.fn(async () => ({ conv: "g".repeat(22) })),
    filesOffer: vi.fn(async () => ({ xfers: ["x"] })),
    filesAccept: vi.fn(async () => {}),
    filesDecline: vi.fn(async () => {}),
    filesList: vi.fn(async () => transfers),
    filesPick: vi.fn(async () => ({ handle: "h".repeat(22), name: "a.txt" })),
    collabStatus: vi.fn(async () => ({
      state: "signed-in" as const,
      login: "alice",
      avatarUrl: "",
      fp: "SHA256:x",
      keyPublished: true,
      rendezvous: "ready" as const,
    })),
    onChat: vi.fn((cb: (u: ChatUpdate) => void) => {
      push = cb;
    }),
  };
  return { api, push: (u: ChatUpdate) => push?.(u) };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

function buttonNamed(root: HTMLElement, label: string): HTMLButtonElement {
  const b = [...root.querySelectorAll("button")].find((x) => x.textContent === label);
  if (b === undefined) throw new Error(`no button ${label}`);
  return b;
}

async function openFirst(root: HTMLElement): Promise<void> {
  await settle();
  root.querySelector<HTMLButtonElement>(".chat-conv-name")?.click();
  await settle();
  await settle();
}

describe("chat panel", () => {
  it("renders a contact's text as text only: no markup, no bidi overrides", async () => {
    const evil = '<img src=x onerror="alert(1)">\u202Egnp.exe';
    const { api } = makeApi(
      [summary({ title: "<b>t</b>", last: { from: "bob", at: 1, text: evil } })],
      [msg({ text: evil })],
    );
    const root = document.createElement("div");
    renderChatPanel(root, api);
    await openFirst(root);
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector("b")).toBeNull();
    const text = root.querySelector(".chat-text")?.textContent;
    expect(text).toBe('<img src=x onerror="alert(1)">gnp.exe');
    expect(root.querySelector(".chat-conv-name")?.textContent).toBe("<b>t</b>");
  });

  it("names a direct conversation by the other member, marks it read on open", async () => {
    const { api } = makeApi([summary({ unread: 2 })], [msg()]);
    const root = document.createElement("div");
    renderChatPanel(root, api);
    await openFirst(root);
    expect(root.querySelector(".chat-conv-name")?.textContent).toBe("@bob");
    expect(api.chatMessages).toHaveBeenCalledWith({ conv: CONV });
    expect(api.chatMarkRead).toHaveBeenCalledWith({ conv: CONV });
  });

  it("sends on Enter to the open conversation and shows receipts", async () => {
    const { api } = makeApi(
      [summary()],
      [
        msg({ id: "a", mine: true, from: "alice", delivered: ["bob"] }),
        msg({ id: "b", mine: true, from: "alice", delivered: ["bob"], read: ["bob"] }),
      ],
    );
    const root = document.createElement("div");
    renderChatPanel(root, api);
    await openFirst(root);
    expect([...root.querySelectorAll(".chat-receipt")].map((n) => n.textContent)).toEqual([
      "Delivered",
      "Read",
    ]);
    const input = root.querySelector<HTMLTextAreaElement>(".chat-input");
    if (input === null) throw new Error("no input");
    input.value = "hello";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await settle();
    expect(api.chatSend).toHaveBeenCalledWith({ conv: CONV, text: "hello" });
  });

  it("starts a 1:1 by login and sends with `to`", async () => {
    const { api } = makeApi([]);
    const root = document.createElement("div");
    renderChatPanel(root, api);
    await settle();
    const to = root.querySelector<HTMLInputElement>(".chat-new-to");
    if (to === null) throw new Error("no input");
    to.value = "@carol";
    to.dispatchEvent(new Event("input"));
    buttonNamed(root, "Message").click();
    const input = root.querySelector<HTMLTextAreaElement>(".chat-input");
    if (input === null) throw new Error("no composer");
    input.value = "yo";
    input.dispatchEvent(new Event("input"));
    buttonNamed(root, "Send").click();
    await settle();
    expect(api.chatSend).toHaveBeenCalledWith({ to: "carol", text: "yo" });
  });

  it("asks before saving a file, then accepts or declines it", async () => {
    const offer: TransferView = {
      xfer: "x".repeat(22),
      conv: CONV,
      peer: "bob",
      direction: "in",
      name: "../../.ssh/authorized_keys",
      size: 2048,
      sha256: "0".repeat(64),
      state: "offered",
      received: 0,
      createdAt: 1,
      updatedAt: 1,
    };
    const { api } = makeApi([summary()], [], [offer]);
    const root = document.createElement("div");
    renderChatPanel(root, api);
    await openFirst(root);
    expect(root.querySelector(".chat-file-line")?.textContent).toBe(
      "Accept ../../.ssh/authorized_keys (2.0 KB) from @bob?",
    );
    buttonNamed(root, "Accept").click();
    await settle();
    expect(api.filesAccept).toHaveBeenCalledWith({ xfer: offer.xfer });
    buttonNamed(root, "Decline").click();
    await settle();
    expect(api.filesDecline).toHaveBeenCalledWith({ xfer: offer.xfer });
  });

  it("offers a picked file to the open conversation", async () => {
    const { api } = makeApi([summary()]);
    const root = document.createElement("div");
    renderChatPanel(root, api);
    await openFirst(root);
    buttonNamed(root, "Send file…").click();
    await settle();
    await settle();
    expect(api.filesOffer).toHaveBeenCalledWith({ conv: CONV, handle: "h".repeat(22) });
  });

  it("refetches the open conversation on its chat:update", async () => {
    const { api, push } = makeApi([summary()]);
    const root = document.createElement("div");
    renderChatPanel(root, api);
    await openFirst(root);
    const before = api.chatMessages.mock.calls.length;
    push({ conv: "o".repeat(22) });
    await settle();
    expect(api.chatMessages.mock.calls.length).toBe(before);
    push({ conv: CONV });
    await settle();
    await settle();
    expect(api.chatMessages.mock.calls.length).toBe(before + 1);
  });

  it("refuses a group larger than 4 before calling the laptop", async () => {
    const { api } = makeApi([]);
    const root = document.createElement("div");
    renderChatPanel(root, api);
    await settle();
    const members = root.querySelector<HTMLInputElement>(".chat-group-members");
    if (members === null) throw new Error("no input");
    members.value = "a, b, c, d";
    members.dispatchEvent(new Event("input"));
    buttonNamed(root, "Create group").click();
    await settle();
    expect(api.chatCreateGroup).not.toHaveBeenCalled();
    expect(root.querySelector(".chat-error")?.textContent).toContain("2 to 3");
    const again = root.querySelector<HTMLInputElement>(".chat-group-members");
    if (again === null) throw new Error("no input");
    again.value = "bob, carol";
    again.dispatchEvent(new Event("input"));
    buttonNamed(root, "Create group").click();
    await settle();
    expect(api.chatCreateGroup).toHaveBeenCalledWith({ members: ["bob", "carol"] });
  });

  it("warns about members it can't reach", async () => {
    const { api } = makeApi([
      summary({ kind: "group", members: ["alice", "bob", "zed"], unreachable: ["zed"] }),
    ]);
    const root = document.createElement("div");
    renderChatPanel(root, api);
    await openFirst(root);
    expect(root.textContent).toContain("@zed isn't your contact");
  });

  it("shows members' reports of who they can't reach, as text", async () => {
    const { api } = makeApi([
      summary({
        kind: "group",
        members: ["alice", "bob", "carol"],
        cantReach: [{ from: "bob", to: "carol\u202e<b>x</b>" }],
      }),
    ]);
    const root = document.createElement("div");
    renderChatPanel(root, api);
    await openFirst(root);
    expect(root.textContent).toContain("@bob can't reach @carol<b>x</b>.");
    expect(root.querySelector("b")).toBeNull();
  });

  it("helpers", () => {
    expect(cleanText("a\u200Fb\x07c\nd")).toBe("abc\nd");
    expect(formatSize(10)).toBe("10 B");
    expect(formatSize(25 * 1024 * 1024)).toBe("25.0 MB");
  });
});
