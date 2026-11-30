import type { ChatMessageView, ChatSummary, ChatUpdate } from "../src/core/collab-chat.js";
import type { TransferView } from "../src/core/collab-files.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";

// People chat (B1): conversations with contacts, 1:1 and groups of up to 4, plus file offers.
//
// No innerHTML anywhere below. Every message text, login, group title and file name is a
// contact's untrusted text: it is assigned via textContent only, after bidi/invisible marks are
// dropped (same approach as collab-settings.ts). File bytes never reach the renderer: a saved
// file is shown as its path on this laptop.

type Api = Pick<
  RendererApi,
  | "chatList"
  | "chatMessages"
  | "chatSend"
  | "chatMarkRead"
  | "chatCreateGroup"
  | "filesOffer"
  | "filesAccept"
  | "filesDecline"
  | "filesList"
  | "filesPick"
  | "onChat"
  | "collabStatus"
>;

const DROP_PATTERN = /[\u{061C}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them.
const CONTROL_PATTERN = /[\x00-\x08\x0B-\x1F\x7F-\x9F]/g;
// Copied from @jarvis/wire (GITHUB_LOGIN_PATTERN): the renderer imports no values from it.
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const MAX_TEXT_BYTES = 16 * 1024;
const MAX_GROUP = 4;

/** Display-safe text: bidi/invisible marks and control characters (bar newline/tab) dropped. */
export function cleanText(raw: string, max = Number.POSITIVE_INFINITY): string {
  const cleaned = raw.replace(DROP_PATTERN, "").replace(CONTROL_PATTERN, "");
  return Number.isFinite(max) ? [...cleaned].slice(0, max).join("") : cleaned;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, onClick: () => void, extra = ""): HTMLButtonElement {
  const b = el("button", `settings-add${extra}`, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function title(c: ChatSummary, self: (m: string) => boolean): string {
  if (c.title !== undefined && c.title !== "") return cleanText(c.title, 80);
  const others = c.members.filter((m) => !self(m));
  return others.map((m) => `@${cleanText(m, 39)}`).join(", ") || "(just you)";
}

function receiptLabel(m: ChatMessageView, members: number): string {
  if (!m.mine) return "";
  const others = Math.max(1, members - 1);
  if (m.read.length >= others) return "Read";
  if (m.delivered.length >= others) return "Delivered";
  if (m.delivered.length > 0) return `Delivered to ${m.delivered.length}`;
  return "Sent";
}

function transferLine(t: TransferView): string {
  const name = cleanText(t.name, 200);
  const size = formatSize(t.size);
  const who = `@${cleanText(t.peer, 39)}`;
  if (t.direction === "in") {
    switch (t.state) {
      case "offered":
        return `Accept ${name} (${size}) from ${who}?`;
      case "accepted":
      case "streaming":
        return `Receiving ${name} from ${who}… ${formatSize(t.received)} of ${size}`;
      case "done":
        return `Saved ${name} from ${who} to ${t.path ?? "Downloads"}`;
      case "declined":
        return `Declined ${name} from ${who}`;
      case "failed":
        return `${name} from ${who} failed: ${cleanText(t.error ?? "unknown error", 120)}`;
    }
  }
  switch (t.state) {
    case "offered":
      return `Waiting for ${who} to accept ${name} (${size})`;
    case "accepted":
    case "streaming":
      return `Sending ${name} to ${who}… ${formatSize(t.received)} of ${size}`;
    case "done":
      return `Sent ${name} to ${who}`;
    case "declined":
      return `${who} declined ${name}`;
    case "failed":
      return `Sending ${name} to ${who} failed: ${cleanText(t.error ?? "unknown error", 120)}`;
  }
}

export function renderChatPanel(root: HTMLElement, api: Api): () => void {
  let disposed = false;
  let convs: ChatSummary[] = [];
  let open: string | undefined;
  /** A 1:1 draft to someone with no conversation yet. */
  let openTo: string | undefined;
  let messages: ChatMessageView[] = [];
  let transfers: TransferView[] = [];
  let draft = "";
  let newTo = "";
  let groupMembers = "";
  let groupTitle = "";
  let error: string | undefined;
  /** Our own login: the one member every conversation has in common. */
  let selfLogin: string | undefined;

  const isSelf = (m: string): boolean => m.toLowerCase() === selfLogin?.toLowerCase();
  const fail = (what: string): void => {
    if (disposed) return;
    error = what;
    render();
  };
  const run = (action: () => Promise<unknown>, message: string): void => {
    error = undefined;
    let pending: Promise<unknown>;
    try {
      pending = action();
    } catch {
      fail(message);
      return;
    }
    pending.catch((e: unknown) =>
      fail(e instanceof Error && e.message !== "" ? cleanText(e.message, 200) : message),
    );
  };

  const loadList = async (): Promise<void> => {
    if (selfLogin === undefined) {
      const status = await api.collabStatus();
      if (status.state === "signed-in") selfLogin = status.login;
    }
    convs = await api.chatList();
    if (!disposed) render();
  };
  const loadOpen = async (): Promise<void> => {
    const conv = open;
    if (conv === undefined) return;
    const [m, t] = await Promise.all([api.chatMessages({ conv }), api.filesList({ conv })]);
    if (disposed || open !== conv) return;
    messages = m;
    transfers = t;
    const summary = convs.find((c) => c.id === conv);
    if (summary !== undefined && summary.unread > 0) {
      await api.chatMarkRead({ conv });
    }
    render();
  };

  const select = (conv: string): void => {
    open = conv;
    openTo = undefined;
    messages = [];
    transfers = [];
    draft = "";
    render();
    run(loadOpen, "Couldn't load the conversation.");
  };

  const send = (): void => {
    const text = draft;
    if (text.trim() === "") return;
    if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
      fail("Messages are limited to 16 KB.");
      return;
    }
    const target =
      open !== undefined ? { conv: open } : openTo !== undefined ? { to: openTo } : undefined;
    if (target === undefined) return;
    run(async () => {
      const sent = await api.chatSend({ ...target, text });
      draft = "";
      open = sent.conv;
      openTo = undefined;
      await loadList();
      await loadOpen();
    }, "Couldn't send the message.");
  };

  const sendFile = (): void => {
    const conv = open;
    if (conv === undefined) return;
    run(async () => {
      const picked = await api.filesPick();
      if (picked) await api.filesOffer({ conv, handle: picked.handle });
      await loadOpen();
    }, "Couldn't offer the file.");
  };

  const startNew = (): void => {
    const login = newTo.trim().replace(/^@/, "");
    if (!GITHUB_LOGIN_PATTERN.test(login)) {
      fail("Enter a contact's GitHub login.");
      return;
    }
    const existing = convs.find(
      (c) => c.kind === "direct" && c.members.some((m) => m.toLowerCase() === login.toLowerCase()),
    );
    newTo = "";
    if (existing !== undefined) {
      select(existing.id);
      return;
    }
    open = undefined;
    openTo = login;
    messages = [];
    transfers = [];
    render();
  };

  const createGroup = (): void => {
    const members = groupMembers
      .split(/[\s,]+/)
      .map((m) => m.replace(/^@/, ""))
      .filter((m) => m !== "");
    if (members.length < 1 || members.length > MAX_GROUP - 1) {
      fail("A group has 2 to 3 other people.");
      return;
    }
    if (!members.every((m) => GITHUB_LOGIN_PATTERN.test(m))) {
      fail("Enter contacts' GitHub logins.");
      return;
    }
    const t = groupTitle.trim();
    run(async () => {
      const { conv } = await api.chatCreateGroup({ members, ...(t === "" ? {} : { title: t }) });
      groupMembers = "";
      groupTitle = "";
      await loadList();
      select(conv);
    }, "Couldn't create the group.");
  };

  const listView = (): HTMLElement => {
    const box = el("div", "settings-rows chat-list");
    if (convs.length === 0) box.append(el("div", "settings-note", "No conversations yet."));
    for (const c of convs) {
      const row = el("div", `settings-row chat-conv${c.id === open ? " is-open" : ""}`);
      const name = el("button", "settings-add chat-conv-name", title(c, isSelf));
      name.type = "button";
      name.addEventListener("click", () => select(c.id));
      row.append(name);
      if (c.unread > 0) row.append(el("span", "chat-unread", String(c.unread)));
      if (c.last !== undefined) {
        row.append(
          el(
            "span",
            "settings-note chat-preview",
            `@${cleanText(c.last.from, 39)}: ${cleanText(c.last.text, 120)}`,
          ),
        );
      }
      box.append(row);
    }
    return box;
  };

  const newView = (): HTMLElement => {
    const box = el("div", "settings-rows chat-new");
    const row = el("div", "settings-row");
    const to = el("input", "chat-new-to collab-control");
    to.type = "text";
    to.autocomplete = "off";
    to.placeholder = "Contact's GitHub login";
    to.value = newTo;
    to.addEventListener("input", () => {
      newTo = to.value;
    });
    row.append(to, button("Message", startNew));
    const group = el("div", "settings-row");
    const members = el("input", "chat-group-members collab-control");
    members.type = "text";
    members.autocomplete = "off";
    members.placeholder = "Group: up to 3 logins, comma-separated";
    members.value = groupMembers;
    members.addEventListener("input", () => {
      groupMembers = members.value;
    });
    const gt = el("input", "chat-group-title collab-control");
    gt.type = "text";
    gt.placeholder = "Group name (optional)";
    gt.maxLength = 80;
    gt.value = groupTitle;
    gt.addEventListener("input", () => {
      groupTitle = gt.value;
    });
    group.append(members, gt, button("Create group", createGroup));
    box.append(row, group);
    return box;
  };

  const convView = (): HTMLElement | undefined => {
    if (open === undefined && openTo === undefined) return undefined;
    const box = el("div", "chat-open");
    const summary = convs.find((c) => c.id === open);
    box.append(
      el(
        "div",
        "lbl chat-title",
        summary !== undefined ? title(summary, isSelf) : `@${cleanText(openTo ?? "", 39)}`,
      ),
    );
    for (const u of summary?.unreachable ?? []) {
      box.append(
        el(
          "div",
          "settings-note settings-note--warning",
          `@${cleanText(u, 39)} isn't your contact: you can't reach them.`,
        ),
      );
    }
    // Members report who they can't reach (best effort, shown to the group's creator).
    for (const r of summary?.cantReach ?? []) {
      box.append(
        el(
          "div",
          "settings-note settings-note--warning",
          `@${cleanText(r.from, 39)} can't reach @${cleanText(r.to, 39)}.`,
        ),
      );
    }
    const list = el("div", "chat-messages");
    const members = summary?.members.length ?? 2;
    for (const m of messages) {
      const row = el("div", `chat-msg${m.mine ? " chat-msg--mine" : ""}`);
      row.append(el("span", "chat-from", m.mine ? "You" : `@${cleanText(m.from, 39)}`));
      // textContent with white-space: pre-wrap keeps the sender's line breaks without markup.
      const text = el("div", "chat-text", cleanText(m.text));
      text.style.whiteSpace = "pre-wrap";
      row.append(text);
      const tick = receiptLabel(m, members);
      if (tick !== "") row.append(el("span", "settings-note chat-receipt", tick));
      list.append(row);
    }
    box.append(list);
    if (transfers.length > 0) {
      const files = el("div", "settings-rows chat-files");
      for (const t of transfers) {
        const row = el("div", "settings-row chat-file");
        row.append(el("span", "chat-file-line", transferLine(t)));
        if (t.direction === "in" && t.state === "offered") {
          row.append(
            button("Accept", () =>
              run(async () => {
                await api.filesAccept({ xfer: t.xfer });
                await loadOpen();
              }, "Couldn't accept the file."),
            ),
            button("Decline", () =>
              run(async () => {
                await api.filesDecline({ xfer: t.xfer });
                await loadOpen();
              }, "Couldn't decline the file."),
            ),
          );
        }
        files.append(row);
      }
      box.append(files);
    }
    const composer = el("div", "settings-row chat-composer");
    const input = el("textarea", "chat-input collab-control");
    input.placeholder = "Message";
    input.value = draft;
    input.addEventListener("input", () => {
      draft = input.value;
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        send();
      }
    });
    composer.append(input, button("Send", send));
    if (open !== undefined) composer.append(button("Send file…", sendFile));
    box.append(composer);
    return box;
  };

  const render = (): void => {
    if (disposed) return;
    const children: HTMLElement[] = [el("div", "lbl", MESSAGES.peopleChatTitle(PRIMARY_LANGUAGE))];
    if (error !== undefined)
      children.push(el("div", "settings-note settings-note--warning chat-error", error));
    children.push(newView(), listView());
    const view = convView();
    if (view !== undefined) children.push(view);
    root.replaceChildren(...children);
  };

  api.onChat((update: ChatUpdate) => {
    if (disposed) return;
    run(async () => {
      await loadList();
      if ("conv" in update && update.conv === open) await loadOpen();
    }, "Couldn't refresh the chat.");
  });
  render();
  run(loadList, "Couldn't load your conversations.");
  return () => {
    disposed = true;
  };
}
