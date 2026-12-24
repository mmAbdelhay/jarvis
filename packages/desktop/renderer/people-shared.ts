// Shared by the People view's modules (list, thread, profile): the one small state object, the
// DOM helpers and the selectors that read it. Nothing here touches the api or the document.
import { formatClock } from "./chat-prefs.js";
import type { Contact, Grant } from "@jarvis/core";
import type { ChatMessageView, ChatSummary } from "../src/core/collab-chat.js";
import type { CoeditOwnedStatus } from "../src/core/collab-coedit.js";
import type { TransferView } from "../src/core/collab-files.js";
import type { CollabStatus } from "../src/core/collab-service.js";
import type {
  WorkBody,
  WorkOutgoing,
  WorkShare,
  WorkViewing,
  WorkViewingText,
} from "../src/core/collab-work.js";
import type { PeopleOutgoing } from "./people-outgoing.js";
import type { PeopleShares } from "./people-share.js";
import type { RoomsListEntry } from "../src/core/rooms-remote.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./collab-text.js";
import { icon } from "./collab-icons.js";
import type { IconName } from "./collab-icons.js";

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
  | "chatMarkThreadsRead"
  | "chatMarkThreadRead"
  | "chatThreads"
  | "collabActivity"
  | "collabActivityRead"
  | "onCollabActivity"
  | "chatPrThreads"
  | "chatTaskThreads"
  | "todosDetail"
  | "todosUpdatePoint"
  | "todosAssign"
  | "todosMakeOwner"
  | "todosUnshare"
  | "todosFromMessage"
  | "todosShareTargets"
  | "chatPrTrack"
  | "chatPrSetState"
  | "chatCreateGroup"
  | "chatReact"
  | "chatEdit"
  | "chatDelete"
  | "chatPin"
  | "chatTyping"
  | "chatMarkUnread"
  | "chatSchedule"
  | "chatScheduled"
  | "chatCancelScheduled"
  | "chatGifStatus"
  | "chatGifSearch"
  | "chatGifMedia"
  | "chatArmClip"
  | "filesOfferClip"
  | "filesOfferData"
  | "filesMedia"
  | "onChatTyping"
  | "plansOpenLink"
  | "chatOfflineCall"
  | "collabNotifyOnline"
  | "chatViewing"
  | "filesPick"
  | "filesOffer"
  | "filesAccept"
  | "filesDecline"
  | "filesList"
  | "roomsList"
  | "roomsMessages"
  | "roomsTasks"
  | "roomsPost"
  | "fixroomOpenOptions"
  | "fixroomOpen"
  | "fixroomSetMembers"
  | "fixroomJoin"
  | "fixroomDecline"
  | "fixroomConnectOptions"
  | "fixroomConnect"
  | "fixroomDisconnect"
  | "fixroomDecidePush"
  | "callStart"
  | "callStatus"
  | "coeditStatus"
  | "workSendMessage"
  | "workRequest"
  | "chatSendToAgent"
  | "workProposeEdit"
  | "workCards"
  | "workBody"
  | "workShareStart"
  | "workShareStop"
  | "workViewing"
  | "listSessions"
  | "workspaceSnapshot"
  | "onChat"
  | "onCollab"
  | "onRooms"
  | "onFixroom"
  | "onCall"
  | "onWork"
  | "onWorkViewing"
>;

export type PeopleOpts = {
  /** The "+" button and the empty state's invite buttons; `paste` focuses the paste side. */
  onAddPerson(focus?: "create" | "paste"): void;
  onOpenInbox(): void;
  /** Places a call through the call window (media, heartbeat, hold); rejects on failure. */
  startCall(logins: string[], kind: "audio" | "video"): Promise<void>;
  /** A room row was chosen: opens that Jarvis project's Room tab. */
  onOpenRoom?(project: string): void;
  /** Sign in with no GitHub app to sign in with: opens Settings → Collaboration instead. */
  onOpenCollabSettings?(): void;
  /** A task card's "Open in Todos" and the "Add to Todos" toast: the Todos page on that point. */
  onOpenTodos?(pointId: string): void;
};

export type Selection = { kind: "direct"; login: string } | { kind: "group"; conv: string };

export type PeopleState = {
  status: CollabStatus | undefined;
  contacts: Contact[];
  presence: Record<string, string>;
  requestCount: number;
  convs: ChatSummary[];
  rooms: RoomsListEntry[];
  projects: Array<{ name: string; key: string }>;
  history: Awaited<ReturnType<PeopleApi["callStatus"]>>["history"];
  owned: CoeditOwnedStatus[];
  selection: Selection | undefined;
  messages: ChatMessageView[];
  transfers: TransferView[];
  profileOpen: boolean;
  query: string;
  /** Shown in a fixed slot above the composer. */
  error: string | undefined;
  /** A conversation the user marked unread: not marked read again until they leave it. */
  holdRead?: string;
  /** "@x is offline. They'll see a missed call…" (beta 5), for that 1:1 only. */
  offlineCall?: { login: string; kind: "audio" | "video" };
  /** Logins with a pending "Notify me when … is online". */
  watching: Set<string>;
  /** What each contact lets us target (their `grants`): their projects and our role. */
  grants: Record<string, Grant[]>;
  /** The left column's tab (Chats · Calls · Groups); Calls shows the Calls page. */
  tab: "chats" | "calls" | "groups";
  /** Shown at the top of the profile. */
  profileError: string | undefined;
  /** The Threads view takes the middle column (no conversation is "in sight" behind it). */
  threadsOpen: boolean;
  /** A thread to open as soon as its conversation has loaded (Threads list, notification). */
  pendingThread?: { conv: string; root: string };
  /** Open that thread's fix room pane once its messages are loaded (Reviews → Open fix room). */
  pendingFixRoom?: { conv: string; root: string };
  /** A message to scroll to and flash once its conversation has loaded (the Todos "From chat" link). */
  pendingMessage?: { conv: string; id: string };
  /** Read-only shares: what I give, what I receive, which viewers are open, and their text. */
  shares: WorkShare[];
  viewing: WorkViewing[];
  viewerOpen: Set<string>;
  viewText: Map<string, WorkViewingText>;
  /** What I sent contacts, and the fetched text of those messages (keyed id + state). */
  outgoing: WorkOutgoing[];
  outBodies: Map<string, WorkBody>;
};

export const newState = (): PeopleState => ({
  status: undefined,
  contacts: [],
  presence: {},
  requestCount: 0,
  convs: [],
  rooms: [],
  projects: [],
  history: [],
  owned: [],
  selection: undefined,
  messages: [],
  transfers: [],
  profileOpen: true,
  query: "",
  error: undefined,
  profileError: undefined,
  threadsOpen: false,
  watching: new Set(),
  grants: {},
  tab: "chats",
  shares: [],
  viewing: [],
  viewerOpen: new Set(),
  viewText: new Map(),
  outgoing: [],
  outBodies: new Map(),
});

/** What the modules need from the view that composes them. */
export type Ctx = {
  readonly shares: PeopleShares;
  readonly outgoing: PeopleOutgoing;
  api: PeopleApi;
  opts: PeopleOpts;
  s: PeopleState;
  render(): void;
  select(next: Selection): void;
  /** Opens a conversation with one of its threads' panels showing. */
  openThread(conv: string, root: string): void;
  /** Opens a conversation and flashes one of its messages. */
  openMessage(conv: string, id: string): void;
  /** The Threads view in the middle column. */
  showThreads(): void;
  /** A conversation, thread or person from a notification or an Activity line. */
  open(target: { conv?: string; login?: string; thread?: string }): void;
  /** The thread panel was opened or closed (told to main so its alerts stay quiet). */
  viewingChanged(): void;
  loadThread(): Promise<void>;
  reloadContacts(): Promise<void>;
  refreshConvs(): Promise<void>;
  fail(message: string, scope?: "main" | "profile"): void;
  /** The Calls tab, showing only the calls with `login` when given (the profile's link). */
  showCalls(login?: string): void;
};

export const T = () => MESSAGES.peopleUi(PRIMARY_LANGUAGE);

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function btn(
  label: string,
  onClick: () => void,
  className = "people-btn",
): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

export function iconBtn(
  label: string,
  name: IconName,
  onClick: () => void,
  size = 16,
): HTMLButtonElement {
  const b = el("button", "people-ibtn");
  b.type = "button";
  b.append(icon(name, size));
  b.setAttribute("aria-label", label);
  b.title = label;
  b.addEventListener("click", onClick);
  return b;
}

/** A button with an icon before its label. */
export function labelBtn(label: string, name: IconName, onClick: () => void): HTMLButtonElement {
  const b = btn("", onClick);
  b.append(icon(name, 15), label);
  return b;
}

export const lc = (s: string): string => s.toLowerCase();
export const at = (login: string): string => `@${cleanText(login, 39)}`;
/** A name wrapped in Unicode isolates, for places that take plain text (placeholders, titles). */
export const isolate = (text: string): string => `⁨${text}⁩`;

/** A path or file name: isolated, left-to-right, monospace. */
export function pathBdi(text: string, max = 200): HTMLElement {
  const b = el("bdi", "mono");
  b.dir = "ltr";
  b.textContent = cleanText(text, max);
  return b;
}

/** A chat timestamp's time, in the format chosen in Settings → Collaboration (chat-prefs.ts). */
export const clock = (ms: number): string => formatClock(ms);

export function dayLabel(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return T().today;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return T().yesterday;
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

export const selKey = (s: Selection | undefined): string =>
  s === undefined ? "" : s.kind === "direct" ? `d:${s.login}` : `g:${s.conv}`;

export const online = (s: PeopleState, login: string): boolean =>
  s.presence[lc(login)] === "online";
export const contactOf = (s: PeopleState, login: string): Contact | undefined =>
  s.contacts.find((c) => c.login === lc(login));
export const projectName = (s: PeopleState, key: string): string =>
  s.projects.find((p) => p.key === key)?.name ?? key;
export const isSelf = (s: PeopleState, login: string): boolean =>
  s.status?.state === "signed-in" && lc(s.status.login) === lc(login);

export function selectedConv(s: PeopleState): ChatSummary | undefined {
  const sel = s.selection;
  if (sel === undefined) return undefined;
  if (sel.kind === "group") return s.convs.find((c) => c.id === sel.conv);
  return s.convs.find((c) => c.kind === "direct" && c.members.some((m) => lc(m) === sel.login));
}

/** A conversation's name for a list: the other person in a 1:1, else the group's title or members. */
export function convLabel(s: PeopleState, conv: string): string {
  const c = s.convs.find((x) => x.id === conv);
  if (c === undefined) return "";
  if (c.kind === "group") return groupName(s, c);
  const other = c.members.find((m) => !isSelf(s, m));
  if (other === undefined) return "";
  const contact = contactOf(s, other);
  return contact !== undefined ? displayName(contact) : at(other);
}

/** The thread-reply part of a conversation's unread count, the rest being its main feed. */
export const threadPart = (c: Pick<ChatSummary, "threadUnread">): number => c.threadUnread ?? 0;

export function groupName(s: PeopleState, g: ChatSummary): string {
  return g.title !== undefined && g.title !== ""
    ? cleanText(g.title, 80)
    : g.members
        .filter((m) => !isSelf(s, m))
        .map((m) => at(m))
        .join(", ");
}

export function displayName(c: Contact): string {
  return c.name !== undefined && cleanText(c.name).trim() !== ""
    ? cleanText(c.name, 60)
    : at(c.displayLogin);
}

export const voiceLabelOff = (who: string): string => T().callOff(isolate(who));
