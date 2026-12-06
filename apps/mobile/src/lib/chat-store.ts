// The phone's people-chat store (B1): conversations, messages and file offers, through the
// paired laptop over the bridge. The phone may list, read, send, mark read and answer file
// offers; creating a group and offering a file stay on the laptop
// (packages/desktop/src/remote-policy.ts).
//
// The phone imports no desktop code: the shapes below mirror
// packages/desktop/src/core/collab-chat.ts (ChatSummary, ChatMessageView) and collab-files.ts
// (TransferView) structurally, parsed field by field. Every message text, login, group title
// and file name is a contact's untrusted text: it is cleaned here, once, at the parse boundary,
// and rendered by <Text> only (never as markup or a link).

import { type AppStateLike, clean } from "./collab-store";
import type { MessageKey } from "./i18n";
import type { RpcClient } from "./rpc-client";

export type ChatSummary = {
  id: string;
  kind: "direct" | "group";
  members: string[];
  title?: string;
  unread: number;
  last?: { from: string; at: number; text: string };
  unreachable: string[];
  /** Members' own reports of other members they can't reach (best effort). */
  cantReach: { from: string; to: string }[];
};

export type ChatMessage = {
  id: string;
  from: string;
  at: number;
  text: string;
  mine: boolean;
  delivered: string[];
  read: string[];
  /** Beta 2 (desktop): the author deleted it (its text is then ""), or edited it. The phone
   *  shows the rest of the new chat (formatting, reactions, threads) as plain text. */
  deleted?: true;
  edited?: true;
};

export type TransferState = "offered" | "accepted" | "streaming" | "done" | "declined" | "failed";

export type Transfer = {
  xfer: string;
  peer: string;
  direction: "in" | "out";
  name: string;
  size: number;
  state: TransferState;
  received: number;
  path?: string;
  error?: string;
};

export type ChatState = {
  phase: "idle" | "loading" | "ready";
  self?: string;
  conversations: ChatSummary[];
  /** The open conversation, or a 1:1 draft to someone with none yet (`to`). */
  open?: { conv: string } | { to: string };
  messages: ChatMessage[];
  transfers: Transfer[];
  sending: boolean;
  /** xfer ids whose Accept/Decline is in flight. */
  busy: string[];
  error?: MessageKey;
};

export type ChatStore = {
  get(): ChatState;
  subscribe(fn: (state: ChatState) => void): () => void;
  open(): void;
  close(): void;
  refresh(): void;
  select(conv: string): void;
  /** Opens the 1:1 with `login`, or a draft to them when there is none yet. */
  startDirect(login: string): void;
  back(): void;
  send(text: string): Promise<boolean>;
  accept(xfer: string): Promise<void>;
  decline(xfer: string): Promise<void>;
  /** A message mentioning @agent-login-agent: sent, and also a Request to that member's agent
   *  on `project` (chat:sendToAgent). The reason when it went nowhere. */
  sendToAgent(
    text: string,
    agent: string,
    project: string,
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** The contact is offline: leaves them a missed call (chat:offlineCall), as the laptop does. */
  offlineCall(to: string, kind: "audio" | "video"): Promise<boolean>;
};

export const MAX_TEXT_BYTES = 16 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
// Copied from @jarvis/wire (GITHUB_LOGIN_PATTERN), as collab-store does.
const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const DROP_PATTERN = /[\u{061C}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them.
const CONTROL_PATTERN = /[\x00-\x08\x0B-\x1F\x7F-\x9F]/g;
const LIST_MAX = 500;
const MESSAGES_MAX = 1000;
const TRANSFER_STATES = new Set<string>([
  "offered",
  "accepted",
  "streaming",
  "done",
  "declined",
  "failed",
]);

/** Message text: bidi/invisible marks and control characters dropped, newlines and tabs kept. */
export function cleanText(raw: string, max = MAX_TEXT_BYTES): string {
  const cleaned = raw.replace(DROP_PATTERN, "").replace(CONTROL_PATTERN, "");
  return [...cleaned].slice(0, max).join("");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const isLogin = (v: unknown): v is string => typeof v === "string" && GITHUB_LOGIN_PATTERN.test(v);
const isId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);
const isCount = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const logins = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.length <= 4 && v.every(isLogin) ? [...v] : undefined;

export function parseConversations(v: unknown): ChatSummary[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ChatSummary[] = [];
  for (const c of v.slice(0, LIST_MAX)) {
    if (!isRecord(c) || !isId(c.id) || (c.kind !== "direct" && c.kind !== "group"))
      return undefined;
    const members = logins(c.members);
    const unreachable = logins(c.unreachable) ?? [];
    const cantReach = Array.isArray(c.cantReach)
      ? c.cantReach
          .slice(0, 16)
          .filter(
            (r): r is { from: string; to: string } =>
              isRecord(r) && isLogin(r.from) && isLogin(r.to),
          )
          .map((r) => ({ from: r.from, to: r.to }))
      : [];
    if (members === undefined || !isCount(c.unread)) return undefined;
    const title = typeof c.title === "string" ? clean(c.title, 80) : "";
    const last = c.last;
    out.push({
      id: c.id,
      kind: c.kind,
      members,
      ...(title === "" ? {} : { title }),
      unread: c.unread,
      ...(isRecord(last) && isLogin(last.from) && isCount(last.at) && typeof last.text === "string"
        ? { last: { from: last.from, at: last.at, text: clean(last.text, 120) } }
        : {}),
      unreachable,
      cantReach,
    });
  }
  return out;
}

export function parseMessages(v: unknown): ChatMessage[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: ChatMessage[] = [];
  for (const m of v.slice(-MESSAGES_MAX)) {
    if (
      !isRecord(m) ||
      !isId(m.id) ||
      !isLogin(m.from) ||
      !isCount(m.at) ||
      typeof m.text !== "string" ||
      typeof m.mine !== "boolean"
    )
      return undefined;
    out.push({
      id: m.id,
      from: m.from,
      at: m.at,
      // A desktop file announcement ("📎 name [att:<sha256>]") reads as "📎 name" here.
      text: cleanText(m.text).replace(/ \[att:[0-9a-f]{64}\]$/, ""),
      mine: m.mine,
      delivered: Array.isArray(m.delivered) ? m.delivered.filter(isLogin) : [],
      read: Array.isArray(m.read) ? m.read.filter(isLogin) : [],
      ...(m.deleted === true ? { deleted: true as const } : {}),
      ...(m.edited === true && m.deleted !== true ? { edited: true as const } : {}),
    });
  }
  return out;
}

export function parseTransfers(v: unknown): Transfer[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: Transfer[] = [];
  for (const t of v.slice(0, LIST_MAX)) {
    if (
      !isRecord(t) ||
      !isId(t.xfer) ||
      !isLogin(t.peer) ||
      (t.direction !== "in" && t.direction !== "out") ||
      typeof t.name !== "string" ||
      !isCount(t.size) ||
      typeof t.state !== "string" ||
      !TRANSFER_STATES.has(t.state) ||
      !isCount(t.received)
    )
      return undefined;
    out.push({
      xfer: t.xfer,
      peer: t.peer,
      direction: t.direction,
      name: clean(t.name, 200) || "file",
      size: t.size,
      state: t.state as TransferState,
      received: t.received,
      ...(typeof t.path === "string" ? { path: clean(t.path, 1024) } : {}),
      ...(typeof t.error === "string" ? { error: clean(t.error, 200) } : {}),
    });
  }
  return out;
}

/** The name of a conversation: its title, else the other members' logins. */
export function conversationName(c: ChatSummary, self: string | undefined): string {
  if (c.title !== undefined) return c.title;
  const others = c.members.filter((m) => m.toLowerCase() !== self?.toLowerCase());
  return others.map((m) => `@${m}`).join(", ");
}

/** "sent" | "delivered" | "read" for our own message, against everyone else in it. */
export function receiptOf(m: ChatMessage, memberCount: number): "sent" | "delivered" | "read" {
  const others = Math.max(1, memberCount - 1);
  if (m.read.length >= others) return "read";
  if (m.delivered.length >= others) return "delivered";
  return "sent";
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function createChatStore(deps: { client: RpcClient; appState?: AppStateLike }): ChatStore {
  const listeners = new Set<(state: ChatState) => void>();
  let state: ChatState = {
    phase: "idle",
    conversations: [],
    messages: [],
    transfers: [],
    sending: false,
    busy: [],
  };
  let visible = false;
  let attached = false;
  let generation = 0;
  let unsubscribePush: (() => void) | undefined;
  let unsubscribeState: (() => void) | undefined;
  let appStateSub: { remove(): void } | undefined;

  function setState(patch: Partial<ChatState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener(state);
  }
  const openConv = (): string | undefined =>
    state.open !== undefined && "conv" in state.open ? state.open.conv : undefined;

  const call = (channel: string, args: unknown[] = []) =>
    deps.client.call(channel, args, { whenNotOpen: "reject" });

  async function loadList(gen = generation): Promise<void> {
    if (state.self === undefined) {
      const status = await call("collab:status");
      if (!attached || gen !== generation) return;
      if (status.ok && isRecord(status.value) && isLogin(status.value.login)) {
        setState({ self: status.value.login });
      }
    }
    const result = await call("chat:list");
    if (!attached || gen !== generation) return;
    const conversations = result.ok ? parseConversations(result.value) : undefined;
    if (conversations === undefined) setState({ error: "chat.err.list", phase: "ready" });
    else setState({ conversations, phase: "ready" });
  }

  async function loadOpen(gen = generation): Promise<void> {
    const conv = openConv();
    if (conv === undefined) return;
    const [m, t] = await Promise.all([
      call("chat:messages", [{ conv }]),
      call("files:list", [{ conv }]),
    ]);
    if (!attached || gen !== generation || openConv() !== conv) return;
    const messages = m.ok ? parseMessages(m.value) : undefined;
    const transfers = t.ok ? parseTransfers(t.value) : undefined;
    if (messages === undefined || transfers === undefined) {
      setState({ error: "chat.err.messages" });
      return;
    }
    setState({ messages, transfers });
    if (state.conversations.find((c) => c.id === conv)?.unread) {
      const read = await call("chat:markRead", [{ conv }]);
      if (read.ok && attached && gen === generation) {
        setState({
          conversations: state.conversations.map((c) => (c.id === conv ? { ...c, unread: 0 } : c)),
        });
      }
    }
  }

  function applyUpdate(payload: unknown): void {
    if (!attached || !isRecord(payload)) return;
    const gen = generation;
    void loadList(gen).then(() => {
      if (payload.conv !== undefined && payload.conv === openConv()) void loadOpen(gen);
    });
  }

  function attach(): void {
    if (!visible || attached) return;
    attached = true;
    generation += 1;
    unsubscribePush = deps.client.onPush("chat:update", (payload) => applyUpdate(payload));
    deps.client.subscribe("chat:update");
    unsubscribeState = deps.client.onState((s) => {
      if (s === "open") reload();
    });
    reload();
  }

  function detach(): void {
    if (!attached) return;
    attached = false;
    generation += 1;
    deps.client.unsubscribe("chat:update");
    unsubscribePush?.();
    unsubscribeState?.();
    unsubscribePush = undefined;
    unsubscribeState = undefined;
  }

  function reload(): void {
    const gen = generation;
    setState({ error: undefined });
    void loadList(gen).then(() => loadOpen(gen));
  }

  function select(conv: string): void {
    if (!isId(conv)) return;
    setState({ open: { conv }, messages: [], transfers: [], error: undefined });
    if (attached) void loadOpen();
  }

  async function answer(channel: "files:accept" | "files:decline", xfer: string): Promise<void> {
    if (state.busy.includes(xfer)) return;
    setState({ busy: [...state.busy, xfer], error: undefined });
    const result = await call(channel, [{ xfer }]);
    setState({
      busy: state.busy.filter((b) => b !== xfer),
      ...(result.ok ? {} : { error: "chat.err.file" as const }),
    });
    if (attached) void loadOpen();
  }

  return {
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    open() {
      if (visible) return;
      visible = true;
      setState({ phase: "loading" });
      // A backgrounded app (or hidden web tab) stops listening and resumes on return.
      appStateSub = deps.appState?.addEventListener("change", (next) => {
        if (next === "active") attach();
        else detach();
      });
      attach();
    },
    close() {
      if (!visible) return;
      detach();
      visible = false;
      appStateSub?.remove();
      appStateSub = undefined;
      setState({ phase: "idle", busy: [], sending: false });
    },
    refresh() {
      if (attached) reload();
    },
    select,
    startDirect(raw) {
      const login = raw.trim().replace(/^@/, "");
      if (!isLogin(login)) {
        setState({ error: "chat.err.login" });
        return;
      }
      const existing = state.conversations.find(
        (c) =>
          c.kind === "direct" && c.members.some((m) => m.toLowerCase() === login.toLowerCase()),
      );
      if (existing !== undefined) {
        select(existing.id);
        return;
      }
      setState({ open: { to: login }, messages: [], transfers: [], error: undefined });
    },
    back() {
      setState({ open: undefined, messages: [], transfers: [], error: undefined });
    },
    async send(text) {
      const target = state.open;
      if (target === undefined || state.sending || text.trim() === "") return false;
      if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
        setState({ error: "chat.err.tooLong" });
        return false;
      }
      setState({ sending: true, error: undefined });
      const result = await call("chat:send", [{ ...target, text }]);
      const sent =
        result.ok && isRecord(result.value) && isId(result.value.conv)
          ? result.value.conv
          : undefined;
      setState({
        sending: false,
        ...(sent === undefined ? { error: "chat.err.send" as const } : { open: { conv: sent } }),
      });
      if (sent !== undefined && attached) {
        const gen = generation;
        void loadList(gen).then(() => loadOpen(gen));
      }
      return sent !== undefined;
    },
    accept: (xfer) => answer("files:accept", xfer),
    decline: (xfer) => answer("files:decline", xfer),
    async sendToAgent(text, agent, project) {
      const target = state.open;
      if (target === undefined || state.sending) return { ok: false, reason: "busy" };
      if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
        setState({ error: "chat.err.tooLong" });
        return { ok: false, reason: "too-long" };
      }
      setState({ sending: true, error: undefined });
      const result = await call("chat:sendToAgent", [{ ...target, text, agent, project }]);
      const v = result.ok && isRecord(result.value) ? result.value : undefined;
      const sent = v !== undefined && v.ok === true && isId(v.conv) ? v.conv : undefined;
      setState({
        sending: false,
        ...(sent === undefined ? { error: "chat.err.send" as const } : { open: { conv: sent } }),
      });
      if (sent !== undefined && attached) {
        const gen = generation;
        void loadList(gen).then(() => loadOpen(gen));
      }
      if (sent === undefined) {
        return {
          ok: false,
          reason: v !== undefined && typeof v.reason === "string" ? v.reason : "failed",
        };
      }
      const request = isRecord(v?.request) ? v.request : undefined;
      if (request?.ok !== true) {
        return {
          ok: false,
          reason: typeof request?.reason === "string" ? request.reason : "failed",
        };
      }
      return { ok: true };
    },
    async offlineCall(to, kind) {
      if (!GITHUB_LOGIN_PATTERN.test(to)) return false;
      const result = await call("chat:offlineCall", [{ to, kind }]);
      if (!result.ok) setState({ error: "chat.err.send" });
      else if (attached) {
        const gen = generation;
        void loadOpen(gen);
      }
      return result.ok;
    },
  };
}
