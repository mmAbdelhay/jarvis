// The People route: a 272px list | the conversation | a 320px profile (design/collab/Main.dc.html,
// People-Group.dc.html, Empty-States.dc.html). Mounted ONCE into #people-root: the on* pushes
// cannot be unsubscribed, so the view re-renders inside itself and is only hidden by the route.
//
// Everything a contact wrote (names, logins, message text, file names, project and room titles)
// is untrusted: textContent only, bidi/invisible marks dropped (cleanText), logins in <bdi>,
// bubbles dir="auto". The search box and composer are created once so a push never drops typing.
import type { Contact, Role } from "@jarvis/core";
import type { ChatMessageView, ChatSummary, ChatUpdate } from "../src/core/collab-chat.js";
import type { TransferView } from "../src/core/collab-files.js";
import type { CollabStatus } from "../src/core/collab-service.js";
import type { CoeditOwnedStatus } from "../src/core/collab-coedit.js";
import type { RoomsListEntry } from "../src/core/rooms-remote.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText, formatSize } from "./chat-panel.js";
import { watchContacts } from "./collab-contacts.js";
import { avatar, badge, bdi, relativeSeen } from "./collab-ui.js";
import { REASONS } from "./work-panel.js";

export type PeopleApi = Pick<
  RendererApi,
  | "collabStatus"
  | "collabSignIn"
  | "collabContacts"
  | "collabPresence"
  | "collabRequests"
  | "collabProjects"
  | "collabSetRole"
  | "collabRemoveContact"
  | "collabBlock"
  | "collabUnblock"
  | "chatList"
  | "chatMessages"
  | "chatSend"
  | "chatMarkRead"
  | "chatCreateGroup"
  | "filesPick"
  | "filesOffer"
  | "filesAccept"
  | "filesDecline"
  | "filesList"
  | "roomsList"
  | "callStart"
  | "callStatus"
  | "coeditStatus"
  | "workSendMessage"
  | "workProposeEdit"
  | "onChat"
  | "onCollab"
  | "onRooms"
  | "onCall"
>;

export type PeopleOpts = {
  /** The "+" button and the empty state's invite buttons (Task 3 implements it). */
  onAddPerson(): void;
  onOpenInbox(): void;
  /** A room row was chosen; rooms open elsewhere until the Room view lands. */
  onOpenRoom?(): void;
};

type Selection = { kind: "direct"; login: string } | { kind: "group"; conv: string };
type Popover = "agent" | "edit" | "group" | undefined;
type Item =
  | { at: number; kind: "msg"; m: ChatMessageView }
  | { at: number; kind: "file"; t: TransferView };

const T = () => MESSAGES.peopleUi(PRIMARY_LANGUAGE);
const MAX_TEXT_BYTES = 16 * 1024;
const MAX_CALLS = 5;
const ROLE_CHOICES: Array<Role | ""> = [
  "",
  "viewer",
  "chat",
  "agent-chat",
  "propose-edits",
  "live-edit",
];
const FENCE = /^```([^\n]*)\n([\s\S]*?)\n?```$/;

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

function btn(label: string, onClick: () => void, className = "people-btn"): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function iconBtn(label: string, glyph: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", "people-ibtn", glyph);
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.title = label;
  b.addEventListener("click", onClick);
  return b;
}

const lc = (s: string): string => s.toLowerCase();
const at = (login: string): string => `@${cleanText(login, 39)}`;
const who = (c: Contact): HTMLElement => bdi(at(c.displayLogin));
const clock = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

function dayLabel(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return T().today;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return T().yesterday;
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

/** "Sent" / "Delivered" / "Read": the words are fixed (tests and mobile share them). */
function receiptWord(m: ChatMessageView, members: number): string {
  const others = Math.max(1, members - 1);
  if (m.read.length >= others) return T().receiptRead;
  if (m.delivered.length >= others) return T().receiptDelivered;
  return T().receiptSent;
}

function displayName(c: Contact): string {
  return c.name !== undefined && cleanText(c.name).trim() !== ""
    ? cleanText(c.name, 60)
    : at(c.displayLogin);
}

export function mountPeopleView(root: HTMLElement, api: PeopleApi, opts: PeopleOpts): void {
  let status: CollabStatus | undefined;
  let contacts: Contact[] = [];
  let presence: Record<string, string> = {};
  let requestCount = 0;
  let convs: ChatSummary[] = [];
  let rooms: RoomsListEntry[] = [];
  let projects: Array<{ name: string; key: string }> = [];
  let history: Awaited<ReturnType<PeopleApi["callStatus"]>>["history"] = [];
  let owned: CoeditOwnedStatus[] = [];
  let selection: Selection | undefined;
  let messages: ChatMessageView[] = [];
  let transfers: TransferView[] = [];
  let profileOpen = true;
  let popover: Popover;
  let groupPicked = new Set<string>();
  let groupTitle = "";
  let flash: string | undefined;
  let query = "";
  const drafts = new Map<string, string>();
  const selKey = (s: Selection | undefined): string =>
    s === undefined ? "" : s.kind === "direct" ? `d:${s.login}` : `g:${s.conv}`;

  const online = (login: string): boolean => presence[lc(login)] === "online";
  const contactOf = (login: string): Contact | undefined =>
    contacts.find((c) => c.login === lc(login));
  const projectName = (key: string): string => projects.find((p) => p.key === key)?.name ?? key;
  const visible = (): boolean => root.closest("[hidden]") === null;

  // Persistent chrome: the list's search box and the composer never get rebuilt.
  const shell = el("div", "people-shell");
  const listPane = el("aside", "people-list");
  const searchRow = el("div", "people-search-row");
  const searchLabel = el("label", "people-search");
  const search = el("input", "people-search-input");
  search.type = "search";
  search.placeholder = T().search;
  search.setAttribute("aria-label", T().search);
  search.autocomplete = "off";
  searchLabel.append(search);
  const addBtn = iconBtn(T().addPerson, "+", () => opts.onAddPerson());
  searchRow.append(searchLabel, addBtn);
  const listBody = el("div", "people-list-body");
  const listFoot = el("div", "people-requests");
  listFoot.hidden = true;
  listPane.append(searchRow, listBody, listFoot);

  const main = el("main", "people-main");
  const head = el("div", "people-head");
  const thread = el("div", "people-thread");
  const popHost = el("div", "people-pop-host");
  const composer = el("div", "people-composer");
  const attach = iconBtn(T().attach, "⎘", () => sendFile());
  const input = el("textarea", "people-input");
  input.rows = 1;
  input.dir = "auto";
  const hint = el("span", "people-hint", T().composerHint);
  const sendBtn = btn(T().send, () => sendText(), "people-btn people-btn--pri");
  composer.append(attach, input, hint, sendBtn);
  const offlineNote = el("div", "people-note");
  offlineNote.hidden = true;
  main.append(head, thread, popHost, offlineNote, composer);

  const profile = el("aside", "people-profile");
  shell.append(listPane, main, profile);

  const empty = el("div", "people-empty");
  empty.hidden = true;
  root.replaceChildren(shell, empty);

  // ---- data -------------------------------------------------------------------------------

  const guard = async <V>(p: Promise<V>, apply: (v: V) => void): Promise<void> => {
    try {
      apply(await p);
    } catch {
      // Keep what we had; the next push retries.
    }
  };

  const selectedConv = (): ChatSummary | undefined => {
    if (selection === undefined) return undefined;
    if (selection.kind === "group") {
      const id = selection.conv;
      return convs.find((c) => c.id === id);
    }
    const login = selection.login;
    return convs.find((c) => c.kind === "direct" && c.members.some((m) => lc(m) === login));
  };

  let threadGen = 0;
  const loadThread = async (): Promise<void> => {
    const gen = ++threadGen;
    const summary = selectedConv();
    if (summary === undefined) {
      messages = [];
      transfers = [];
      render();
      return;
    }
    try {
      const [m, t] = await Promise.all([
        api.chatMessages({ conv: summary.id }),
        api.filesList({ conv: summary.id }),
      ]);
      if (gen !== threadGen) return;
      messages = m;
      transfers = t;
      if (summary.unread > 0 && visible()) {
        summary.unread = 0;
        await api.chatMarkRead({ conv: summary.id });
      }
    } catch {
      // A stale thread beats a blank one.
    }
    if (gen === threadGen) render();
  };

  const loadMeta = async (): Promise<void> => {
    await Promise.all([
      guard(api.collabStatus(), (v) => {
        status = v;
      }),
      guard(api.collabPresence(), (v) => {
        presence = Object.fromEntries(Object.entries(v).map(([k, s]) => [lc(k), s]));
      }),
      guard(api.collabRequests(), (v) => {
        requestCount = v.length;
      }),
      guard(api.chatList(), (v) => {
        convs = v;
      }),
      guard(api.callStatus(), (v) => {
        history = v.history;
      }),
      guard(api.coeditStatus(), (v) => {
        owned = v.owned;
      }),
    ]);
  };
  const loadRooms = (): Promise<void> =>
    guard(api.roomsList(), (v) => {
      rooms = v.rooms;
    });
  const loadProjects = (): Promise<void> =>
    guard(api.collabProjects(), (v) => {
      projects = v.flatMap((p) => (p.key === undefined ? [] : [{ name: p.name, key: p.key }]));
    });

  // ---- actions ----------------------------------------------------------------------------

  const failWith = (message: string): void => {
    flash = message;
    render();
  };
  const reasonText = (reason: string): string => REASONS[reason] ?? T().failed;

  const select = (next: Selection): void => {
    drafts.set(selKey(selection), input.value);
    selection = next;
    popover = undefined;
    flash = undefined;
    input.value = drafts.get(selKey(next)) ?? "";
    messages = [];
    transfers = [];
    render();
    void loadThread();
  };

  const sendText = (): void => {
    const text = input.value;
    if (selection === undefined || text.trim() === "") return;
    if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
      failWith("Messages are limited to 16 KB.");
      return;
    }
    const summary = selectedConv();
    const target =
      summary !== undefined
        ? { conv: summary.id }
        : selection.kind === "direct"
          ? { to: selection.login }
          : undefined;
    if (target === undefined) return;
    input.value = "";
    drafts.delete(selKey(selection));
    api
      .chatSend({ ...target, text })
      .then(async () => {
        await guard(api.chatList(), (v) => {
          convs = v;
        });
        await loadThread();
      })
      .catch(() => {
        input.value = text;
        failWith(T().failed);
      });
  };

  const sendFile = (): void => {
    const summary = selectedConv();
    if (summary === undefined) return;
    api
      .filesPick()
      .then(async (picked) => {
        if (picked) await api.filesOffer({ conv: summary.id, handle: picked.handle });
        await loadThread();
      })
      .catch(() => failWith(T().failed));
  };

  const call = (logins: string[], kind: "audio" | "video"): void => {
    api.callStart({ logins, kind }).catch(() => failWith(T().failed));
  };

  const setRole = (c: Contact, projectId: string, role: Role | null): void => {
    api
      .collabSetRole({ login: c.login, projectId, role })
      .catch(() => failWith(T().failed))
      .finally(() => void reloadContacts());
  };
  const reloadContacts = (): Promise<void> =>
    guard(api.collabContacts(), (v) => {
      contacts = v;
      render();
    });

  const contactAction = (run: () => Promise<void>): void => {
    run()
      .catch(() => failWith(T().failed))
      .finally(() => void reloadContacts());
  };

  // ---- list -------------------------------------------------------------------------------

  const matches = (...fields: Array<string | undefined>): boolean => {
    const q = lc(query.trim());
    return q === "" || fields.some((f) => f !== undefined && lc(f).includes(q));
  };

  const sectionLabel = (text: string): HTMLElement => el("div", "people-lbl", text);

  const rowShell = (selected: boolean, onClick: () => void): HTMLButtonElement => {
    const row = el("button", `people-row${selected ? " is-selected" : ""}`);
    row.type = "button";
    if (selected) row.setAttribute("aria-current", "true");
    row.addEventListener("click", onClick);
    return row;
  };

  const rowText = (title: HTMLElement | string, sub: Array<Node | string>): HTMLElement => {
    const box = el("span", "people-row-text");
    const t = el("span", "people-row-title");
    t.append(title);
    const s = el("span", "people-row-sub");
    s.append(...sub);
    box.append(t, s);
    return box;
  };

  const contactSub = (c: Contact): Array<Node | string> => {
    if (c.state === "blocked") return [T().blocked];
    if (online(c.login)) {
      const first = Object.keys(c.roles)[0];
      if (first === undefined) return [T().online];
      return [`${T().online} · ${T().on} `, el("span", "mono", cleanText(projectName(first), 40))];
    }
    const seen = convs.find((v) => v.kind === "direct" && v.members.some((m) => lc(m) === c.login))
      ?.last?.at;
    return [seen === undefined ? T().offlineNever : T().offlineSeen(relativeSeen(seen))];
  };

  const unreadOf = (c: Contact): number =>
    convs.find((v) => v.kind === "direct" && v.members.some((m) => lc(m) === c.login))?.unread ?? 0;

  const renderList = (): void => {
    const nodes: HTMLElement[] = [];
    const direct = contacts.filter(
      (c) =>
        (c.state === "active" || c.state === "blocked") && matches(c.login, c.displayLogin, c.name),
    );
    if (direct.length > 0) {
      const sec = el("div", "people-section");
      sec.append(sectionLabel(T().direct));
      for (const c of direct) {
        const selected = selection?.kind === "direct" && selection.login === c.login;
        const row = rowShell(selected, () => select({ kind: "direct", login: c.login }));
        row.append(
          avatar(c.login, {
            name: c.name,
            presence: online(c.login) ? "online" : "offline",
          }),
          rowText(
            c.name !== undefined && cleanText(c.name).trim() !== ""
              ? bdi(cleanText(c.name, 60))
              : who(c),
            contactSub(c),
          ),
        );
        const n = unreadOf(c);
        if (n > 0) row.append(unreadPill(n));
        sec.append(row);
      }
      nodes.push(sec);
    }

    const groups = convs.filter((c) => c.kind === "group" && matches(c.title, ...c.members));
    const groupSec = el("div", "people-section");
    groupSec.append(sectionLabel(T().groups));
    for (const g of groups) {
      const selected = selection?.kind === "group" && selection.conv === g.id;
      const row = rowShell(selected, () => select({ kind: "group", conv: g.id }));
      const stack = el("span", "people-stack");
      for (const m of g.members.filter((x) => !isSelf(x)).slice(0, 2))
        stack.append(avatar(m, { size: "sm" }));
      const onlineN = g.members.filter((m) => !isSelf(m) && online(m)).length;
      row.append(stack, rowText(groupName(g), [T().people(g.members.length, onlineN)]));
      if (g.unread > 0) row.append(unreadPill(g.unread));
      groupSec.append(row);
    }
    const newGroup = rowShell(popover === "group", () => {
      popover = popover === "group" ? undefined : "group";
      groupPicked = new Set();
      groupTitle = "";
      render();
    });
    newGroup.classList.add("people-row--action");
    newGroup.append(el("span", "people-ibtn", "+"), rowText(T().newGroup, [T().newGroupHint]));
    if (matches(T().newGroup)) groupSec.append(newGroup);
    if (groupSec.childElementCount > 1) nodes.push(groupSec);
    else if (query === "") nodes.push(groupSec);

    const roomRows: HTMLElement[] = [];
    for (const entry of rooms) {
      for (const r of entry.hosted?.rooms ?? []) {
        if (!matches(r.title, entry.project)) continue;
        roomRows.push(roomRow(r.title || entry.project, entry.project, T().hostedByYou));
      }
      for (const remote of entry.remote) {
        for (const r of remote.rooms) {
          if (!matches(r.title, entry.project, remote.host)) continue;
          roomRows.push(
            roomRow(r.title || entry.project, entry.project, T().hostedBy(at(remote.host))),
          );
        }
      }
    }
    if (roomRows.length > 0) {
      const sec = el("div", "people-section");
      sec.append(sectionLabel(T().rooms), ...roomRows);
      nodes.push(sec);
    }
    if (query !== "" && nodes.every((n) => n.childElementCount <= 1)) {
      nodes.push(el("div", "people-note", T().nothingFound));
    }
    listBody.replaceChildren(...nodes);

    listFoot.hidden = requestCount === 0;
    listFoot.replaceChildren(
      el("span", undefined, T().requestsWaiting(requestCount)),
      btn(T().openInbox, () => opts.onOpenInbox(), "people-link"),
    );
  };

  const roomRow = (title: string, project: string, sub: string): HTMLElement => {
    const row = rowShell(false, () => opts.onOpenRoom?.());
    row.append(
      el("span", "people-ibtn", "#"),
      rowText(bdi(cleanText(title, 60)), [el("span", "mono", cleanText(project, 40)), ` · ${sub}`]),
    );
    return row;
  };

  const unreadPill = (n: number): HTMLElement => {
    const pill = badge(n);
    pill.classList.add("people-unread");
    pill.setAttribute("aria-label", `${n} unread`);
    return pill;
  };

  const isSelf = (login: string): boolean =>
    status?.state === "signed-in" && lc(status.login) === lc(login);

  const groupName = (g: ChatSummary): string =>
    g.title !== undefined && g.title !== ""
      ? cleanText(g.title, 80)
      : g.members
          .filter((m) => !isSelf(m))
          .map((m) => at(m))
          .join(", ");

  // ---- conversation -----------------------------------------------------------------------

  const roleLine = (c: Contact): Array<Node | string> => {
    const entry = Object.entries(c.roles)[0];
    const state = online(c.login) ? T().online : T().offlineNever;
    if (entry === undefined) return [state];
    return [
      `${state} · `,
      el("span", "mono", cleanText(projectName(entry[0]), 40)),
      ` · ${entry[1]}`,
    ];
  };

  const renderHead = (): void => {
    head.replaceChildren();
    if (selection === undefined) return;
    if (selection.kind === "direct") {
      const c = contactOf(selection.login);
      if (c === undefined) return;
      const isOn = online(c.login) && c.state === "active";
      const titleBox = el("div", "people-head-text");
      const t = el("div", "people-head-title");
      t.append(bdi(displayName(c)));
      if (c.name !== undefined && cleanText(c.name).trim() !== "") {
        t.append(" ", el("span", "people-muted"), bdi(at(c.displayLogin)));
      }
      const sub = el("div", "people-head-sub");
      sub.append(...roleLine(c));
      titleBox.append(t, sub);
      head.append(
        avatar(c.login, { name: c.name, presence: online(c.login) ? "online" : "offline" }),
        titleBox,
      );
      if (c.state === "active") {
        head.append(
          btn(T().askAgent, () => togglePopover("agent")),
          btn(T().proposeEdit, () => togglePopover("edit")),
          el("span", "people-sep"),
        );
        const voice = iconBtn(T().voiceCall, "☏", () => call([c.login], "audio"));
        const video = iconBtn(T().videoCall, "▣", () => call([c.login], "video"));
        for (const b of [voice, video]) {
          if (!isOn) {
            b.disabled = true;
            b.setAttribute("aria-disabled", "true");
            b.title = T().callOff(at(c.displayLogin));
            b.setAttribute(
              "aria-label",
              `${b.getAttribute("aria-label")}: ${T().callOff(at(c.displayLogin))}`,
            );
          }
        }
        head.append(voice, video);
      }
    } else {
      const g = selectedConv();
      if (g === undefined) return;
      const stack = el("span", "people-stack");
      for (const m of g.members.slice(0, 4)) stack.append(avatar(m, { size: "sm" }));
      const titleBox = el("div", "people-head-text");
      const t = el("div", "people-head-title", groupName(g));
      const sub = el("div", "people-head-sub");
      const others = g.members.filter((m) => !isSelf(m));
      sub.append(T().you);
      for (const m of others) {
        sub.append(", ", bdi(at(m)), ` (${online(m) ? T().online : T().offlineNever})`);
      }
      titleBox.append(t, sub);
      head.append(stack, titleBox);
      const allOn = others.length > 0 && others.every(online);
      const logins = others;
      const voice = iconBtn(T().groupVoiceCall, "☏", () => call(logins, "audio"));
      const video = iconBtn(T().groupVideoCall, "▣", () => call(logins, "video"));
      for (const b of [voice, video]) {
        if (!allOn && !others.some(online)) b.disabled = true;
      }
      head.append(el("span", "people-sep"), voice, video);
    }
    const toggle = iconBtn(profileOpen ? T().hideProfile : T().showProfile, "▯", () => {
      profileOpen = !profileOpen;
      render();
    });
    toggle.setAttribute("aria-pressed", String(profileOpen));
    head.append(toggle);
  };

  const togglePopover = (p: Exclude<Popover, undefined>): void => {
    popover = popover === p ? undefined : p;
    flash = undefined;
    render();
  };

  const snippetCard = (text: string): HTMLElement | undefined => {
    const m = FENCE.exec(text.trim());
    if (m === null) return undefined;
    const lang = cleanText(m[1] ?? "").trim();
    const body = cleanText(m[2] ?? "");
    const card = el("div", "people-snippet");
    const bar = el("div", "people-snippet-bar");
    bar.append(el("span", "people-snippet-lang mono", lang === "" ? "code" : lang.slice(0, 24)));
    const copy = iconBtn(T().copySnippet, "⧉", () => {
      void navigator.clipboard?.writeText(body).then(
        () => {
          copy.title = T().copied;
        },
        () => undefined,
      );
    });
    bar.append(copy);
    const pre = el("pre", "people-snippet-pre mono");
    body.split("\n").forEach((line, i) => {
      const row = el("div", "people-snippet-line");
      row.append(el("span", "people-snippet-no", String(i + 1)), el("span", undefined, line));
      pre.append(row);
    });
    card.append(bar, pre);
    return card;
  };

  const fileCard = (t: TransferView): HTMLElement => {
    const card = el("div", `people-file${t.direction === "out" ? " people-file--mine" : ""}`);
    const name = el("div", "people-file-name mono", cleanText(t.name, 200));
    const meta = el("div", "people-file-meta");
    let line = formatSize(t.size);
    if (t.state === "accepted" || t.state === "streaming")
      line = T().fileMoving(formatSize(t.received), formatSize(t.size));
    else if (t.state === "done" && t.direction === "in") line = T().saved(t.path ?? "Downloads");
    else if (t.state === "offered") line += ` · ${T().fileWaiting}`;
    else if (t.state === "declined") line += ` · ${T().fileDeclined}`;
    else if (t.state === "failed") line += ` · ${T().fileFailed}: ${cleanText(t.error ?? "", 120)}`;
    meta.textContent = line;
    const info = el("div", "people-file-info");
    info.append(name, meta);
    card.append(el("span", "people-ibtn", "▤"), info);
    if (t.direction === "in" && t.state === "offered") {
      card.append(
        btn(T().accept, () => {
          api.filesAccept({ xfer: t.xfer }).then(loadThread, () => failWith(T().failed));
        }),
        btn(T().decline, () => {
          api.filesDecline({ xfer: t.xfer }).then(loadThread, () => failWith(T().failed));
        }),
      );
    }
    return card;
  };

  const renderThread = (): void => {
    thread.replaceChildren();
    if (selection === undefined) return;
    const summary = selectedConv();
    const members = summary?.members.length ?? 2;
    const isGroup = selection.kind === "group";
    const items: Item[] = [
      ...messages.map((m): Item => ({ at: m.at, kind: "msg", m })),
      ...transfers.map((t): Item => ({ at: t.createdAt, kind: "file", t })),
    ].sort((a, b) => a.at - b.at);
    for (const w of summary?.unreachable ?? []) {
      thread.append(el("div", "people-note", `${at(w)} isn't your contact: you can't reach them.`));
    }
    if (items.length === 0) thread.append(el("div", "people-note", T().noMessages));
    let day = "";
    let lastFrom: string | undefined;
    const mineIdx = new Map<number, ChatMessageView>();
    items.forEach((it, i) => {
      if (it.kind === "msg" && it.m.mine) {
        const next = items[i + 1];
        if (!(next?.kind === "msg" && next.m.mine)) mineIdx.set(i, it.m);
      }
    });
    items.forEach((it, i) => {
      const d = new Date(it.at).toDateString();
      if (d !== day) {
        day = d;
        lastFrom = undefined;
        const sep = el("div", "people-day");
        sep.append(el("span"), el("span", "people-lbl", dayLabel(it.at)), el("span"));
        thread.append(sep);
      }
      const from = it.kind === "msg" ? it.m.from : it.t.direction === "in" ? it.t.peer : "";
      const mine = it.kind === "msg" ? it.m.mine : it.t.direction === "out";
      const wrap = el("div", `people-line${mine ? " people-line--mine" : ""}`);
      if (!mine) {
        if (lastFrom !== from) wrap.append(avatar(from, { size: "sm" }));
        else wrap.append(el("span", "people-av-gap"));
      }
      const col = el("div", "people-col");
      if (!mine && isGroup && lastFrom !== from) {
        const nm = el("div", "people-who");
        nm.append(bdi(at(from)));
        col.append(nm);
      }
      if (it.kind === "file") col.append(fileCard(it.t));
      else {
        const snip = snippetCard(it.m.text);
        if (snip !== undefined) col.append(snip);
        else {
          const bubble = el("div", `people-msg${mine ? " people-msg--mine" : ""}`);
          bubble.dir = "auto";
          bubble.textContent = cleanText(it.m.text);
          col.append(bubble);
        }
      }
      wrap.append(col);
      thread.append(wrap);
      lastFrom = mine ? "" : from;
      const m = mineIdx.get(i);
      if (m !== undefined) {
        thread.append(
          el("div", "people-receipt mono", `${receiptWord(m, members)} · ${clock(m.at)}`),
        );
      }
    });
    if (selection.kind === "direct") {
      const login = selection.login;
      for (const o of owned) {
        if (o.participants.some((p) => lc(p.login) === login && p.state === "joined")) {
          const line = el("div", "people-system");
          line.append(
            el("span", "people-system-dot"),
            bdi(at(login)),
            ` ${T().joinedSession} · `,
            el("span", "mono", cleanText(o.files[0] ?? o.project, 60)),
          );
          thread.append(line);
        }
      }
    }
    thread.scrollTop = thread.scrollHeight;
  };

  const projectSelect = (): HTMLSelectElement => {
    const s = el("select", "people-control");
    s.setAttribute("aria-label", T().project);
    if (projects.length === 0) {
      const o = el("option", undefined, T().noProjects);
      o.value = "";
      s.append(o);
    }
    for (const p of projects) {
      const o = el("option", undefined, cleanText(p.name, 60));
      o.value = p.key;
      s.append(o);
    }
    return s;
  };

  const renderPopover = (): void => {
    popHost.replaceChildren();
    popHost.hidden = popover === undefined || (popover === "group" && selection === undefined);
    if (popover === undefined) return;
    const box = el("div", "people-pop");
    if (flash !== undefined) box.append(el("div", "people-error", flash));
    if (popover === "group") {
      box.append(groupPicker());
    } else if (selection?.kind === "direct") {
      const c = contactOf(selection.login);
      if (c === undefined) return;
      const proj = projectSelect();
      if (popover === "agent") {
        const text = el("textarea", "people-control people-control--area");
        text.placeholder = T().agentPlaceholder;
        text.dir = "auto";
        box.append(
          el("div", "people-lbl", T().agentTitle(at(c.displayLogin))),
          proj,
          text,
          btn(
            T().send,
            () => {
              api
                .workSendMessage({ login: c.login, project: proj.value, text: text.value })
                .then((r) => {
                  if (r.ok) {
                    popover = undefined;
                    flash = undefined;
                  } else flash = reasonText(r.reason);
                  render();
                })
                .catch(() => failWith(T().failed));
            },
            "people-btn people-btn--pri",
          ),
        );
      } else {
        const title = el("input", "people-control");
        title.placeholder = T().editTitle;
        title.maxLength = 120;
        const diff = el("textarea", "people-control people-control--area mono");
        diff.placeholder = T().editDiff;
        box.append(
          el("div", "people-lbl", T().proposeEdit),
          proj,
          title,
          diff,
          btn(
            T().sendProposal,
            () => {
              api
                .workProposeEdit({
                  login: c.login,
                  project: proj.value,
                  title: title.value,
                  diff: diff.value,
                })
                .then((r) => {
                  if (r.ok) {
                    popover = undefined;
                    flash = undefined;
                  } else flash = reasonText(r.reason);
                  render();
                })
                .catch(() => failWith(T().failed));
            },
            "people-btn people-btn--pri",
          ),
        );
      }
    }
    box.append(
      btn(
        T().cancel,
        () => {
          popover = undefined;
          render();
        },
        "people-link",
      ),
    );
    popHost.append(box);
  };

  const groupPicker = (): HTMLElement => {
    const box = el("div", "people-group-pick");
    box.append(el("div", "people-lbl", T().newGroup), el("div", "people-muted", T().groupPick));
    const title = el("input", "people-control");
    title.placeholder = T().groupTitle;
    title.maxLength = 80;
    title.value = groupTitle;
    title.addEventListener("input", () => {
      groupTitle = title.value;
    });
    box.append(title);
    for (const c of contacts.filter((x) => x.state === "active")) {
      const label = el("label", "people-check");
      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = groupPicked.has(c.login);
      cb.disabled = !cb.checked && groupPicked.size >= 3;
      cb.addEventListener("change", () => {
        if (cb.checked) groupPicked.add(c.login);
        else groupPicked.delete(c.login);
        render();
      });
      label.append(cb, who(c));
      box.append(label);
    }
    const create = btn(
      T().createGroup,
      () => {
        const members = [...groupPicked];
        const t = groupTitle.trim();
        api
          .chatCreateGroup({ members, ...(t === "" ? {} : { title: t }) })
          .then(async ({ conv }) => {
            popover = undefined;
            await guard(api.chatList(), (v) => {
              convs = v;
            });
            select({ kind: "group", conv });
          })
          .catch(() => failWith(T().failed));
      },
      "people-btn people-btn--pri",
    );
    create.disabled = groupPicked.size < 1;
    box.append(create);
    return box;
  };

  // ---- profile ----------------------------------------------------------------------------

  const section = (label: string): HTMLElement => el("div", "people-lbl", label);

  const renderProfile = (): void => {
    profile.hidden = !profileOpen || selection === undefined;
    profile.replaceChildren();
    if (profile.hidden || selection === undefined) return;
    if (selection.kind === "group") {
      const g = selectedConv();
      if (g === undefined) return;
      profile.append(el("div", "people-profile-name", groupName(g)));
      for (const m of g.members.filter((x) => !isSelf(x))) {
        const row = el("div", "people-prow");
        row.append(
          avatar(m, { size: "sm", presence: online(m) ? "online" : "offline" }),
          bdi(at(m)),
        );
        profile.append(row);
      }
      return;
    }
    const c = contactOf(selection.login);
    if (c === undefined) return;
    const top = el("div", "people-profile-top");
    const nm = el("div");
    nm.append(
      el("div", "people-profile-name", displayName(c)),
      (() => {
        const s = el("div", "people-muted");
        s.append(bdi(at(c.displayLogin)), ` · ${online(c.login) ? T().online : T().offlineNever}`);
        return s;
      })(),
    );
    top.append(
      avatar(c.login, {
        name: c.name,
        size: "lg",
        presence: online(c.login) ? "online" : "offline",
      }),
      nm,
    );
    profile.append(top);

    if (c.state === "blocked") {
      const box = el("div", "people-blocked");
      box.append(
        el("div", "people-profile-name", T().blockedTitle(at(c.displayLogin))),
        el("div", "people-muted", T().blockedBody),
        btn(T().unblock, () => contactAction(() => api.collabUnblock({ login: c.login }))),
        btn(T().removeContact, () => removeContact(c), "people-btn people-btn--danger"),
      );
      profile.append(box);
      return;
    }

    const fp = el("div", "people-fp");
    fp.append(el("div", "people-verified", `✓ ${T().verified}`));
    const fpRow = el("div", "people-fp-row");
    const short = c.fp.length > 20 ? `${c.fp.slice(0, 13)}…${c.fp.slice(-5)}` : c.fp;
    fpRow.append(
      el("span", "people-lbl", T().key),
      el("span", "mono people-fp-text", short),
      iconBtn(T().copyFingerprint, "⧉", () => {
        void navigator.clipboard?.writeText(c.fp).catch(() => undefined);
      }),
    );
    fp.append(fpRow);
    profile.append(fp);

    const roles = el("div", "people-roles");
    roles.append(section(T().rolePerProject));
    for (const p of projects) {
      const row = el("div", "people-role-row");
      const sel = el("select", "people-control people-role-select");
      sel.setAttribute("aria-label", `${T().rolePerProject}: ${p.name}`);
      for (const r of ROLE_CHOICES) {
        const o = el("option", undefined, r === "" ? T().roleNone : r);
        o.value = r;
        sel.append(o);
      }
      sel.value = c.roles[p.key] ?? "";
      sel.addEventListener("change", () =>
        setRole(c, p.key, sel.value === "" ? null : (sel.value as Role)),
      );
      row.append(el("span", "mono people-role-name", cleanText(p.name, 40)), sel);
      roles.append(row);
    }
    roles.append(el("div", "people-muted", T().roleHint));
    profile.append(roles);

    const together = el("div", "people-together");
    together.append(section(T().together));
    let any = false;
    for (const o of owned) {
      if (o.participants.some((p) => lc(p.login) === c.login && p.state === "joined")) {
        any = true;
        const row = el("div", "people-card");
        row.append(
          el("span", "people-system-dot"),
          el("span", undefined, T().liveSession),
          el("span", "mono people-muted", cleanText(o.files[0] ?? o.project, 40)),
        );
        together.append(row);
      }
    }
    const shared = sharedRooms(c.login);
    for (const r of shared) {
      any = true;
      const row = el("button", "people-card");
      row.type = "button";
      row.append(el("span", undefined, "#"), bdi(cleanText(r, 60)));
      row.addEventListener("click", () => opts.onOpenRoom?.());
      together.append(row);
    }
    if (any) profile.append(together);

    const callsBox = el("div", "people-calls");
    callsBox.append(section(T().calls));
    const mine = history
      .filter((h) => lc(h.peer) === c.login)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, MAX_CALLS);
    if (mine.length === 0) callsBox.append(el("div", "people-muted", T().noCalls));
    for (const h of mine) {
      const kind = h.kind === "video" ? T().kindVideo : T().kindAudio;
      const missed = h.direction === "in" && h.outcome === "missed";
      const label = missed
        ? T().callMissed(kind)
        : h.direction === "out"
          ? T().callOutgoing(kind)
          : T().callIncoming(kind);
      const row = el("div", "people-call-row");
      const l = el("span", missed ? "people-bad" : undefined, label);
      row.append(
        l,
        el("span", "mono people-muted", `${dayLabel(h.startedAt)} ${clock(h.startedAt)}`),
      );
      callsBox.append(row);
    }
    profile.append(callsBox);

    const actions = el("div", "people-actions");
    actions.append(
      btn(T().remove, () => removeContact(c)),
      btn(
        T().block,
        () => {
          if (!window.confirm(T().confirmBlock(at(c.displayLogin)))) return;
          contactAction(() => api.collabBlock({ login: c.login }));
        },
        "people-btn people-btn--danger",
      ),
    );
    profile.append(actions);
  };

  const removeContact = (c: Contact): void => {
    if (!window.confirm(T().confirmRemove(at(c.displayLogin)))) return;
    contactAction(async () => {
      await api.collabRemoveContact({ login: c.login });
      if (selection?.kind === "direct" && selection.login === c.login) {
        selection = undefined;
      }
    });
  };

  const sharedRooms = (login: string): string[] => {
    const out: string[] = [];
    for (const e of rooms) {
      if (e.hosted?.members.some((m) => lc(m) === login)) {
        for (const r of e.hosted.rooms) out.push(r.title || e.project);
      }
      for (const remote of e.remote) {
        if (lc(remote.host) === login) for (const r of remote.rooms) out.push(r.title || e.project);
      }
    }
    return out;
  };

  // ---- empty states + render --------------------------------------------------------------

  const emptyCard = (title: string, body: string, actions: HTMLElement[]): void => {
    const box = el("div", "people-empty-card");
    box.append(
      el("span", "people-empty-ico", "☺"),
      el("h2", "people-empty-title", title),
      el("p", "people-muted", body),
    );
    const row = el("div", "people-empty-actions");
    row.append(...actions);
    box.append(row);
    empty.replaceChildren(box);
  };

  const render = (): void => {
    const signedIn = status?.state === "signed-in";
    const noPeople =
      contacts.filter((c) => c.state === "active" || c.state === "blocked").length === 0 &&
      convs.length === 0;
    if (status !== undefined && !signedIn) {
      shell.hidden = true;
      empty.hidden = false;
      emptyCard(T().signedOutTitle, T().signedOutBody, [
        btn(
          T().signIn,
          () => {
            api.collabSignIn().then(
              () => void loadMeta().then(render),
              () => failWith(T().failed),
            );
          },
          "people-btn people-btn--pri",
        ),
      ]);
      return;
    }
    if (signedIn && noPeople) {
      shell.hidden = true;
      empty.hidden = false;
      emptyCard(T().noContactsTitle, T().noContactsBody, [
        btn(T().createInvite, () => opts.onAddPerson(), "people-btn people-btn--pri"),
        btn(T().pasteInvite, () => opts.onAddPerson()),
      ]);
      return;
    }
    shell.hidden = false;
    empty.hidden = true;
    shell.classList.toggle("people-shell--no-profile", !profileOpen || selection === undefined);

    renderList();
    renderHead();
    renderThread();
    renderPopover();
    renderProfile();

    const has =
      selection !== undefined &&
      (selection.kind === "group"
        ? selectedConv() !== undefined
        : contactOf(selection.login) !== undefined);
    head.hidden = !has;
    thread.hidden = !has;
    composer.hidden = !has;
    if (!has) {
      thread.hidden = false;
      thread.replaceChildren(el("div", "people-note", T().pickConversation));
    }
    let blocked = false;
    let isOffline = false;
    let name = "";
    if (selection?.kind === "direct") {
      const c = contactOf(selection.login);
      if (c !== undefined) {
        blocked = c.state === "blocked";
        isOffline = !blocked && !online(c.login);
        name = at(c.displayLogin);
      }
    } else if (selection?.kind === "group") {
      const g = selectedConv();
      if (g !== undefined) name = groupName(g);
    }
    composer.hidden = !has || blocked;
    input.placeholder = name === "" ? "" : T().messageTo(name);
    input.setAttribute("aria-label", input.placeholder);
    attach.disabled = selectedConv() === undefined;
    offlineNote.hidden = !isOffline;
    offlineNote.textContent = isOffline ? T().offlineQueue(name) : "";
  };

  // ---- wiring (once) ----------------------------------------------------------------------

  search.addEventListener("input", () => {
    query = search.value;
    renderList();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendText();
    }
  });

  api.onChat((update: ChatUpdate) => {
    void guard(api.chatList(), (v) => {
      convs = v;
    }).then(() => {
      const open = selectedConv();
      if ("list" in update || open === undefined || update.conv === open.id) return loadThread();
      render();
      return undefined;
    });
  });
  api.onRooms(() => {
    void loadRooms().then(render);
  });
  api.onCall(() => {
    void guard(api.callStatus(), (v) => {
      history = v.history;
    }).then(render);
  });
  // One onCollab (watchContacts owns it). A push or the view coming back into sight refetches
  // contacts; presence, requests and chats ride along.
  watchContacts(root, api, (list) => {
    contacts = list;
    void loadMeta().then(() => {
      render();
      if (selection !== undefined) void loadThread();
    });
  });

  render();
  void Promise.all([loadMeta(), loadRooms(), loadProjects()]).then(render);
}
