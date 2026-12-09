// B3, working together: talk to my agent, proposed edits, view-only shares.
//
// Everything on the `work` label comes from a contact and is untrusted: frames
// are parsed strictly (core/collab/work.ts), the sender must be an active
// contact on a contact link, every action is checked against
// decide(roleFor(contact, projectKey), action), and the owner approves where
// the matrix says "ask". Cards live in memory only: a restart ends every live
// session they would act on.
import { randomBytes } from "node:crypto";
import {
  agentReplyText,
  isWorkChatRef,
  type WorkChatRef,
  NO_ANSWER_MS,
  REFUSALS_PER_MINUTE,
  type RefusalReason,
  cleanGrantName,
  type Grant,
  MAX_GRANTS,
  AGENT_MSG_PER_MINUTE,
  buildEnvelope,
  type Contact,
  cleanAgentText,
  createRateWindow,
  createTerminalText,
  decide,
  EDIT_PROPOSE_PER_MINUTE,
  envelopeNonce,
  isProjectKey,
  hasDraft,
  looksBusy,
  looksLikePrompt,
  MAX_AGENT_TEXT,
  MAX_DETAIL,
  MAX_DIFF_BYTES,
  MAX_REPLY_TEXT,
  MAX_SHARE_CHUNK,
  MAX_TITLE,
  parseWorkFrame,
  PROMPT_TAIL_CHARS,
  roleFor,
  SHARE_BYTES_PER_SECOND,
  sensitivePaths,
  serializeWorkFrame,
  validateDiff,
  WORK_LABEL,
  type WorkFrame,
} from "@jarvis/core";
import type { PeerLink } from "@jarvis/platform";
import type { ApplyResult } from "./collab-apply.js";

/** How long a session's output must stay quiet before its transcript is read for the reply. */
export const REPLY_QUIET_MS = 3000;
/** A reply still being written after this long is offered as it stands, and capture ends. */
export const REPLY_MAX_MS = 10 * 60_000;
/** I4: output quiet this long, with no busy or permission prompt showing, counts as idle. */
export const IDLE_QUIET_MS = 1500;
/** I4: a message waits at most this long for its agent to be idle, then expires. */
export const HOLD_MAX_MS = 10 * 60_000;
/** How often held messages and live captures are checked. */
export const WORK_POLL_MS = 500;
/** I7: viewing updates reach the renderer and phone at most twice a second. */
export const VIEWING_PUSH_MS = 500;
/** One share-offer notification per contact per this long. */
export const SHARE_NOTIFY_MS = 30_000;
/** Pending cards one contact may have at a time. */
export const MAX_PENDING_PER_CONTACT = 20;
/** Cards kept in total; the oldest finished ones go first. */
export const MAX_CARDS = 100;
/** Inbound work frames per link per 10 s; more are dropped. */
const LINK_FRAMES_PER_10S = 200;
/** R-B3-4: one share-data per tick; 4 ticks a second keeps a share at 64 KiB/s. */
export const SHARE_TICK_MS = 250;
const SHARE_TICK_BYTES = Math.min(MAX_SHARE_CHUNK, (SHARE_BYTES_PER_SECOND * SHARE_TICK_MS) / 1000);
/** Unsent share text held at most; older text is dropped with a marker. */
const SHARE_BUFFER_CHARS = 256 * 1024;
/** How much of a session's or pane's backlog a new viewer gets. */
const SHARE_BACKLOG_CHARS = 32 * 1024;
/** Incoming shares kept at once, and the text tail kept for each. */
export const MAX_VIEWING = 8;
export const VIEWING_TEXT_CHARS = 32 * 1024;

export type WorkCardState =
  | "pending"
  /** I4: approved, held until the agent sits idle at its prompt. */
  | "waiting-idle"
  | "waiting-reply"
  | "reply-ready"
  | "applying"
  | "sent"
  | "rejected"
  | "applied"
  | "failed"
  | "expired"
  /** The agent session ended before a reply was ready. */
  | "ended"
  /** A request the owner chose to answer in the chat. */
  | "in-chat";

/** A live Claude Code session a pending message could go to, most recent first. */
export type WorkTarget = {
  id: string;
  label: string;
  /** C1: the session is acting on a room's instructions (its room guard's mark is set). */
  roomGuard?: true;
};

/** C1: shown on a card whose live-edit message was held back by a room guard. */
export const GUARD_BLOCKED_TEXT = "This session is blocked by a room guard";

/**
 * An incoming request, as the owner's desktop and phone see it. I7: light —
 * the text, diff and reply bodies come from `work:body`, one card at a time.
 */
export type WorkCard = {
  id: string;
  /**
   * `request`: one request, pending, that the owner handles as an agent message (it becomes
   * `agent-msg`), as a change to apply (it becomes `edit`), or in the chat (`in-chat`).
   */
  kind: "agent-msg" | "edit" | "request";
  login: string;
  project: string;
  projectName: string;
  state: WorkCardState;
  at: number;
  /** agent-msg: the session it went to, once approved. */
  sessionId?: string;
  /** agent-msg, pending: the live Claude Code sessions the owner may pick, most recent first. */
  targets?: WorkTarget[];
  /** agent-msg: a reply is ready to review (its text is in the body). */
  hasReply?: boolean;
  /**
   * agent-msg: the revision of the frozen reply. It changes only when the
   * owner asks for the newer text (`work:refreshReply`); `work:sendReply`
   * must name the revision the owner reviewed.
   */
  replyRev?: number;
  /** agent-msg: the agent wrote more after the reply was frozen; Refresh shows it. */
  replyMore?: boolean;
  /**
   * agent-msg, pending: C1 — live-edit would have delivered it, but the session
   * is guard-marked (acting on a room's instructions), so the owner decides.
   */
  guardBlocked?: true;
  /** edit */
  title?: string;
  paths?: string[];
  /** edit: the paths that can run code or change repository behaviour. */
  sensitive?: string[];
  /** edit: why it failed (git's own message; the owner's eyes only). */
  detail?: string;
  /** request: a change (diff) is attached; its paths and sensitive paths are set. */
  hasDiff?: true;
  /** request, pending: the change can be applied (a diff, and their role allows apply-edit). */
  canApply?: boolean;
  /** Asked in a chat (@x-agent), checked: the reviewed reply is also posted in that chat. */
  inChat?: true;
};

/** Something we sent a contact, and what came back. Light, like a card. */
export type WorkOutgoing = {
  id: string;
  kind: "agent-msg" | "edit" | "request";
  login: string;
  project: string;
  /**
   * `refused`: their Jarvis dropped it before the owner saw it; `detail` is the reason code.
   * `no-answer`: no answer at all within a minute (their build may be too old for it).
   */
  state:
    | "sent"
    | "replied"
    | "declined"
    | "applied"
    | "rejected"
    | "failed"
    | "in-chat"
    | "refused"
    | "no-answer";
  /** Their Jarvis confirmed it reached a card or the agent. */
  acked?: true;
  /** Asked in a chat (@x-agent): the message it came from, for the thread's status chip. */
  chat?: WorkChatRef;
  at: number;
  title?: string;
  hasReply?: boolean;
  detail?: string;
};

/** I7: a card's or an outgoing item's bodies, fetched on demand. */
export type WorkBody = {
  id: string;
  /** agent-msg: the contact's text (or ours), cleaned. */
  text?: string;
  /** agent-msg: the reply (ours to review, or theirs). */
  reply?: string;
  /** agent-msg card: the revision `reply` is; send it back with `work:sendReply`. */
  replyRev?: number;
  /** edit: the proposed diff. */
  diff?: string;
};

/** A view-only share this owner is giving a contact. */
export type WorkShare = {
  id: string;
  login: string;
  kind: "transcript" | "terminal";
  title: string;
  at: number;
};

/** A share a contact is giving us. `seq` is the last chunk received (-1: none yet). */
export type WorkViewing = {
  id: string;
  login: string;
  kind: "transcript" | "terminal";
  title: string;
  state: "live" | "stopped";
  seq: number;
  at: number;
};

export type WorkViewingText = WorkViewing & { text: string };

export type WorkSnapshot = {
  cards: WorkCard[];
  outgoing: WorkOutgoing[];
  /** Shares we give: the owner's "Sharing … with @login" banner. */
  shares: WorkShare[];
  /** Shares we receive; their text comes from `work:viewing`. */
  viewing: WorkViewing[];
  /** What each contact lets us target (their `grants`): their project keys, names, our role.
   *  Absent from an older core. */
  grants?: Record<string, Grant[]>;
};

export type WorkResult = { ok: true; id?: string } | { ok: false; reason: string };

export type WorkSession = {
  id: string;
  /** Null for a session outside every configured project; it never matches a card. */
  project: string | null;
  projectPath: string;
  state: string;
  lastActivityAt: number;
  summary?: string;
  /** I4: a Claude Code agent (vendor anthropic, or a command named claude*). Nothing else gets a message. */
  claude: boolean;
};

/** One transcript turn, as `session:transcript` reads it. */
export type WorkTurn = { role: "user" | "assistant"; text: string };

export type WorkProject = { name: string; path: string; key?: string };

export type WorkDeps = {
  /** Every stored contact; only active ones count. */
  contacts(): Contact[];
  link(mbox: string): Promise<PeerLink>;
  projects(): Promise<WorkProject[]>;
  sessions: {
    list(): WorkSession[];
    write(id: string, data: string): void;
    /** Starts the project's routed agent; throws when it cannot (`not-claude` for any other agent). */
    start(projectName: string): { id: string };
    /** I5: the session's transcript turns, the same source as `session:transcript`. */
    transcript(id: string): Promise<WorkTurn[]>;
    onOutput(listener: (output: { sessionId: string; chunk: string }) => void): () => void;
    /** The session's retained output, for a new viewer. */
    backlog(id: string): string;
  };
  terminals: {
    /** The pane's project name; null when its tab has none; undefined for no such pane. */
    projectOf(paneKey: string): string | null | undefined;
    backlog(paneKey: string): string;
    onOutput(listener: (output: { paneKey: string; chunk: string }) => void): () => void;
  };
  /**
   * C1: the partyline room guard of a session's agent. Absent: no session has one.
   * `installed`: the agent runs with the guard. `marked`: the guard's "instructed
   * by a room" mark is set for the session. `mark`: sets (keeps) that mark, so
   * the contact's text is weighed like a room's; throws when it cannot.
   */
  guard?: {
    installed(sessionId: string): boolean;
    marked(sessionId: string): boolean;
    mark(sessionId: string): void;
  };
  /** R-B3-3: validate again, confine, `git apply --check`, then `git apply`. Never commits. */
  applyDiff(projectPath: string, diff: string): Promise<ApplyResult>;
  /** The desktop notification (and phone push). Never carries a contact's text. */
  notify(body: string): void;
  push(snapshot: WorkSnapshot): void;
  /** I7: incoming shares changed (new text); throttled to VIEWING_PUSH_MS. */
  pushViewing(viewing: WorkViewing[]): void;
  now(): number;
  timers: {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  newId?(): string;
  log(line: string): void;
  /** The chat, for requests asked there (@x-agent). Absent: replies stay in the Inbox. */
  chat?: {
    /** `from` wrote message `msg` in conversation `conv` (one we are in). */
    has(conv: string, msg: string, from: string): boolean;
    /** Posts `text` in conversation `conv` as us. */
    post(conv: string, text: string): Promise<boolean>;
  };
  /** Where the contacts' grants to us are kept (collab.db contact_grants). Absent: none kept. */
  grants?: {
    all(): Record<string, Grant[]>;
    set(login: string, grants: Grant[]): void;
    clear(login: string): void;
  };
};

export type WorkService = {
  attach(link: PeerLink): void;
  snapshot(): WorkSnapshot;
  cards(): WorkCard[];
  outgoing(): WorkOutgoing[];
  /** I7: one card's or outgoing item's bodies; undefined for an unknown id. */
  body(input: unknown): WorkBody | undefined;
  /**
   * `remote`: the call came from a paired phone. I2: a diff touching a
   * sensitive path is never applied from a phone, and on the desktop only with
   * `confirmSensitive: true` (the owner's extra confirmation).
   */
  approve(input: unknown, from?: { remote?: boolean }): Promise<WorkResult>;
  reject(input: unknown): Promise<WorkResult>;
  /** `{id, rev}`: sends the reply revision the owner reviewed; `stale` when it moved. */
  sendReply(input: unknown): Promise<WorkResult>;
  /** `{id}`: freezes the agent's newer text as the next reply revision. */
  refreshReply(input: unknown): Promise<WorkResult>;
  sendMessage(input: unknown): Promise<WorkResult>;
  proposeEdit(input: unknown): Promise<WorkResult>;
  /** `{login, project, text, diff?}`: one request; the owner picks how to handle it. */
  request(input: unknown): Promise<WorkResult>;
  /** Desktop-only: `{login, sessionId}` or `{login, terminalId}`. */
  shareStart(input: unknown): Promise<WorkResult>;
  /** Ends a share we give, or one we view (telling its owner). */
  shareStop(input: unknown): Promise<WorkResult>;
  /** Incoming shares with their text; `{id}` narrows to one. */
  viewing(input: unknown): WorkViewingText[];
  /** Roles or contacts changed: pending cards that lost their role expire, each connected
   *  contact is told what it may target now (if that changed), and grants from people who are
   *  no longer active contacts are forgotten. */
  reconcile(): void;
  /** Project names may have changed: re-sends the grants that differ. */
  refreshGrants(): Promise<void>;
  close(): void;
};

type Capture = {
  sessionId: string;
  /** The envelope's marker nonce: the reply is the agent's turns after it. */
  nonce: string;
  quiet: unknown;
  max: unknown;
  /** Bumped per transcript read, so a late read cannot overwrite a newer one. */
  reads: number;
};

type CardEntry = {
  card: WorkCard;
  body: WorkBody;
  /** The id the contact chose; frames back to them carry it. */
  remoteId: string;
  mbox: string;
  capture?: Capture;
  /** Newer reply text read after the reply was frozen; shown only after Refresh. */
  latest?: string;
  /** waiting-idle: when the hold started. */
  heldAt?: number;
  /** Delivered by live-edit without the owner's approval. */
  auto?: boolean;
  /** Asked in this chat message (checked): the reviewed reply is posted there too. */
  chat?: WorkChatRef;
};

const BODY_KEYS = ["text", "reply", "diff"] as const;

type ShareEntry = {
  share: WorkShare;
  mbox: string;
  projectKey: string;
  seq: number;
  pending: string;
  text: { push(chunk: string): string };
  off: () => void;
  timer: unknown;
};

/** The longest prefix of `text` within `maxBytes` of UTF-8, never splitting a surrogate pair. */
function takeChunk(text: string, maxBytes: number): string {
  let bytes = 0;
  let end = 0;
  while (end < text.length) {
    const code = text.codePointAt(end) as number;
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += code > 0xffff ? 2 : 1;
  }
  return text.slice(0, end);
}

const LOGIN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const LIVE = (s: WorkSession): boolean => s.state !== "done" && s.state !== "dead";
/** Card states that can still change; a lost role expires them. */
const OPEN_STATES: readonly WorkCardState[] = [
  "pending",
  "waiting-idle",
  "waiting-reply",
  "reply-ready",
];
type Action = "message-agent" | "propose-edit" | "apply-edit";

export function createWorkService(deps: WorkDeps): WorkService {
  const newId = deps.newId ?? (() => randomBytes(16).toString("base64url"));
  const cards = new Map<string, CardEntry>();
  const outgoing = new Map<string, WorkOutgoing>();
  const attached = new WeakSet<PeerLink>();
  const agentRate = createRateWindow(AGENT_MSG_PER_MINUTE, 60_000, deps.now);
  const editRate = createRateWindow(EDIT_PROPOSE_PER_MINUTE, 60_000, deps.now);
  const outgoingBodies = new Map<string, WorkBody>();
  /** When each session last printed anything, for the idle check. */
  const lastOutput = new Map<string, number>();
  /** Last share-offer notification per contact. */
  const shareNotified = new Map<string, number>();
  const shares = new Map<string, ShareEntry>();
  const viewings = new Map<string, WorkViewingText>();
  let closed = false;

  const activeContact = (login: string): Contact | undefined => {
    const c = deps.contacts().find((x) => x.login === login);
    return c?.state === "active" ? c : undefined;
  };
  const contactByMbox = (mbox: string): Contact | undefined => {
    const c = deps.contacts().find((x) => x.mbox === mbox);
    return c?.state === "active" ? c : undefined;
  };
  const allowed = (login: string, project: string, action: Action) => {
    const c = activeContact(login);
    return c === undefined ? "deny" : decide(roleFor(c, project), action);
  };

  /** C1: a session acting on a room's instructions; a guard that cannot be read counts as marked. */
  const guardMarked = (sessionId: string): boolean => {
    if (deps.guard === undefined) return false;
    try {
      return deps.guard.marked(sessionId);
    } catch {
      return true;
    }
  };
  const targetsFor = (projectName: string): WorkTarget[] =>
    liveSessionsFor(projectName).map((s) => {
      const target: WorkTarget = {
        id: s.id,
        label: cleanTitle(s.summary ?? "") || s.id.slice(0, 8),
      };
      if (guardMarked(s.id)) target.roomGuard = true;
      return target;
    });
  const snapshot = (): WorkSnapshot => ({
    cards: [...cards.values()]
      .map((e) => {
        const card = { ...e.card };
        if ((card.kind === "agent-msg" || card.kind === "request") && card.state === "pending") {
          card.targets = targetsFor(card.projectName);
        }
        if (card.kind === "request" && card.state === "pending") {
          card.canApply =
            card.hasDiff === true &&
            allowed(card.login, card.project, "propose-edit") !== "deny" &&
            allowed(card.login, card.project, "apply-edit") !== "deny";
        }
        return card;
      })
      .sort((a, b) => b.at - a.at),
    outgoing: [...outgoing.values()].map((o) => ({ ...o })).sort((a, b) => b.at - a.at),
    shares: [...shares.values()].map((e) => ({ ...e.share })).sort((a, b) => b.at - a.at),
    viewing: [...viewings.values()].map(({ text: _text, ...v }) => v).sort((a, b) => b.at - a.at),
    grants: grantsToUs(),
  });

  // ---- grants: what each contact may target here, told to them -----------------------------

  /** Links up now, so a role change reaches the contact at once. */
  const liveLinks = new Set<PeerLink>();
  const sentGrants = new WeakMap<PeerLink, string>();
  const grantsToUs = (): Record<string, Grant[]> => {
    const all = deps.grants?.all() ?? {};
    const out: Record<string, Grant[]> = {};
    for (const [login, list] of Object.entries(all)) {
      if (activeContact(login) !== undefined) out[login] = list;
    }
    return out;
  };
  /** The projects `c` has a role on here (and still here), by name — never a path. */
  function grantsFor(c: Contact, projects: WorkProject[]): Grant[] {
    const out: Grant[] = [];
    for (const [key, role] of Object.entries(c.roles)) {
      if (!isProjectKey(key) || out.length >= MAX_GRANTS) continue;
      const p = projects.find((x) => x.key === key);
      // A project no longer here is not offered: their request would be dropped.
      if (p === undefined) continue;
      out.push({ key, name: cleanGrantName(p.name) || key, role });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  async function sendGrants(link: PeerLink): Promise<void> {
    const projects = await deps.projects().catch(() => [] as WorkProject[]);
    // Read the roles after the await, so a later change is never overtaken by an older send.
    const c = contactByMbox(link.remote.mbox);
    if (c === undefined || closed) return;
    const raw = serializeWorkFrame({ type: "grants", projects: grantsFor(c, projects) });
    if (raw === undefined || sentGrants.get(link) === raw) return;
    try {
      link.channel(WORK_LABEL).send(raw);
      sentGrants.set(link, raw);
    } catch {
      // The link is going; the next one sends them.
    }
  }
  async function refreshGrants(): Promise<void> {
    await Promise.all([...liveLinks].map((l) => sendGrants(l)));
  }
  const push = (): void => {
    if (closed) return;
    deps.push(snapshot());
    schedulePoll();
  };

  const viewingList = (): WorkViewing[] =>
    [...viewings.values()].map(({ text: _text, ...v }) => v).sort((a, b) => b.at - a.at);

  function prune(): void {
    if (cards.size <= MAX_CARDS) return;
    const done = [...cards.entries()]
      .filter(([, e]) => !OPEN_STATES.includes(e.card.state) && e.card.state !== "applying")
      .sort(([, a], [, b]) => a.card.at - b.card.at);
    for (const [id] of done) {
      if (cards.size <= MAX_CARDS) break;
      cards.delete(id);
    }
    if (outgoing.size > MAX_CARDS) {
      const old = [...outgoing.values()].sort((a, b) => a.at - b.at);
      for (const o of old.slice(0, outgoing.size - MAX_CARDS)) {
        outgoing.delete(o.id);
        outgoingBodies.delete(o.id);
      }
    }
  }

  async function send(mbox: string, frame: WorkFrame): Promise<boolean> {
    const raw = serializeWorkFrame(frame);
    if (raw === undefined) return false;
    try {
      const link = await deps.link(mbox);
      link.channel(WORK_LABEL).send(raw);
      return true;
    } catch (e) {
      deps.log(`work: send failed: ${e instanceof Error ? e.message : "error"}`);
      return false;
    }
  }

  async function projectFor(key: string): Promise<WorkProject | undefined> {
    const all = await deps.projects();
    return all
      .filter((p) => p.key === key && p.name !== "")
      .sort((a, b) => a.name.localeCompare(b.name))[0];
  }

  // ---- capture ---------------------------------------------------------

  function stopCapture(entry: CardEntry): void {
    const c = entry.capture;
    if (!c) return;
    deps.timers.clearTimeout(c.quiet);
    deps.timers.clearTimeout(c.max);
    entry.capture = undefined;
  }

  /**
   * I5: the reply is the agent's transcript turns after the user turn that
   * carries this envelope's nonce, joined, cleaned and capped. Never the pty
   * screen, which can show anything the session printed.
   */
  function replyFrom(turns: WorkTurn[], nonce: string): string {
    const marker = `#${nonce}`;
    let at = -1;
    for (let i = turns.length - 1; i >= 0; i--) {
      const t = turns[i];
      if (t?.role === "user" && t.text.includes(marker)) {
        at = i;
        break;
      }
    }
    if (at === -1) return "";
    const said: string[] = [];
    for (const t of turns.slice(at + 1)) {
      if (t.role === "user") break;
      if (t.text.trim() !== "") said.push(t.text.trim());
    }
    const text = cleanAgentText(said.join("\n\n"), Number.MAX_SAFE_INTEGER)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return text.length > MAX_REPLY_TEXT ? text.slice(0, MAX_REPLY_TEXT) : text;
  }

  async function settle(entry: CardEntry, final: boolean): Promise<void> {
    const c = entry.capture;
    if (!c) return;
    const read = ++c.reads;
    let turns: WorkTurn[];
    try {
      turns = await deps.sessions.transcript(c.sessionId);
    } catch {
      turns = [];
    }
    // Sent, expired, ended or re-read while this one was in flight.
    if (entry.capture !== c || c.reads !== read) return;
    const text = replyFrom(turns, c.nonce);
    if (final) stopCapture(entry);
    if (entry.card.state === "reply-ready") {
      // Frozen: what the owner reviews never changes under them. Newer text
      // waits behind Refresh, which makes a new revision.
      if (text === "" || text === entry.body.reply || text === entry.latest) return;
      entry.latest = text;
      entry.card.replyMore = true;
      push();
      return;
    }
    if (text === "") {
      if (final && entry.card.state === "waiting-reply") push();
      return;
    }
    if (entry.card.state !== "waiting-reply") return;
    entry.body.reply = text;
    entry.body.replyRev = 1;
    entry.card.replyRev = 1;
    entry.card.hasReply = true;
    entry.card.state = "reply-ready";
    deps.notify(`Your agent replied to @${entry.card.login}: review before sending`);
    push();
  }

  function onSessionOutput(output: { sessionId: string; chunk: string }): void {
    lastOutput.set(output.sessionId, deps.now());
    for (const entry of cards.values()) {
      const c = entry.capture;
      // Only the session the owner approved for this message (Review Focus 4).
      if (!c || c.sessionId !== output.sessionId) continue;
      deps.timers.clearTimeout(c.quiet);
      c.quiet = deps.timers.setTimeout(() => void settle(entry, false), REPLY_QUIET_MS);
    }
  }
  const offOutput = deps.sessions.onOutput(onSessionOutput);

  /** R-B3-1: the message goes in as one bracketed paste, then Enter. */
  function inject(entry: CardEntry, sessionId: string): void {
    // C1: live-edit never puts a contact's text into a session a room is instructing.
    if (entry.auto === true && guardMarked(sessionId)) {
      holdForOwner(entry);
      return;
    }
    // C1: a session with a room guard gets (keeps) the guard's mark first, so the
    // contact's text is weighed like a room's and the paste cannot lift it.
    try {
      if (deps.guard?.installed(sessionId) === true) deps.guard.mark(sessionId);
    } catch (e) {
      deps.log(`work: room guard mark failed: ${e instanceof Error ? e.message : "error"}`);
      stopCapture(entry);
      entry.heldAt = undefined;
      entry.card.state = "failed";
      entry.card.detail = "the room guard could not be updated";
      return;
    }
    const nonce = envelopeNonce();
    const envelope = buildEnvelope(entry.card.login, entry.body.text ?? "", nonce);
    stopCapture(entry);
    const capture: Capture = { sessionId, nonce, quiet: undefined, max: undefined, reads: 0 };
    capture.max = deps.timers.setTimeout(() => void settle(entry, true), REPLY_MAX_MS);
    entry.capture = capture;
    entry.heldAt = undefined;
    // Never append a contact's message to the owner's half-typed draft: clear
    // the input line (Ctrl-U) first when the screen shows text after the prompt.
    let tail = "";
    try {
      tail = deps.sessions.backlog(sessionId).slice(-PROMPT_TAIL_CHARS);
    } catch {
      tail = "";
    }
    if (hasDraft(tail)) deps.sessions.write(sessionId, "\u0015");
    deps.sessions.write(sessionId, `\u001b[200~${envelope}\u001b[201~`);
    deps.timers.setTimeout(() => {
      if (entry.capture === capture) deps.sessions.write(sessionId, "\r");
    }, 150);
    entry.card.sessionId = sessionId;
    entry.card.state = "waiting-reply";
  }

  /**
   * I4: idle at its own prompt — a live Claude Code session whose output has
   * been quiet for IDLE_QUIET_MS and whose screen shows neither its busy hint
   * nor a permission prompt (typing there would answer the prompt).
   */
  function idle(session: WorkSession): boolean {
    if (!LIVE(session) || !session.claude) return false;
    const last = lastOutput.get(session.id);
    if (last !== undefined && deps.now() - last < IDLE_QUIET_MS) return false;
    let tail: string;
    try {
      tail = deps.sessions.backlog(session.id).slice(-PROMPT_TAIL_CHARS);
    } catch {
      return false;
    }
    // Nothing drawn yet (a session just started) is not a prompt.
    if (tail.trim() === "") return false;
    return !looksBusy(tail) && !looksLikePrompt(tail);
  }

  /** C1: back to the owner, who must approve; the card says why. */
  function holdForOwner(entry: CardEntry): void {
    stopCapture(entry);
    entry.auto = false;
    entry.heldAt = undefined;
    delete entry.card.sessionId;
    entry.card.state = "pending";
    entry.card.guardBlocked = true;
    deps.notify(`@${entry.card.login} wants to message your agent in ${entry.card.projectName}`);
  }

  /** Approved: held until the session is idle, then injected. */
  function deliver(entry: CardEntry, sessionId: string): void {
    entry.card.sessionId = sessionId;
    entry.card.state = "waiting-idle";
    entry.heldAt = deps.now();
    // A session that is already idle takes the message now.
    check();
  }

  let pollTimer: unknown;
  function schedulePoll(): void {
    if (closed || pollTimer !== undefined) return;
    const busy = [...cards.values()].some(
      (e) => e.card.state === "waiting-idle" || e.capture !== undefined,
    );
    if (!busy) return;
    pollTimer = deps.timers.setTimeout(() => {
      pollTimer = undefined;
      check();
    }, WORK_POLL_MS);
  }

  /** Held messages go in once idle or expire; a capture ends with its session. */
  function check(): void {
    if (closed) return;
    let changed = false;
    const list = deps.sessions.list();
    for (const entry of cards.values()) {
      const held = entry.card.state === "waiting-idle";
      if (!held && entry.capture === undefined) continue;
      const id = held ? entry.card.sessionId : entry.capture?.sessionId;
      const session = list.find((s) => s.id === id);
      if (session === undefined || !LIVE(session) || !session.claude) {
        stopCapture(entry);
        if (held || entry.card.state === "waiting-reply") entry.card.state = "ended";
        changed = true;
        continue;
      }
      if (!held) continue;
      if (deps.now() - (entry.heldAt ?? 0) >= HOLD_MAX_MS) {
        expire(entry);
        changed = true;
      } else if (idle(session)) {
        inject(entry, session.id);
        changed = true;
      }
    }
    if (changed) push();
    schedulePoll();
  }

  function liveSessionsFor(projectName: string): WorkSession[] {
    return deps.sessions
      .list()
      .filter((s) => LIVE(s) && s.claude && s.project === projectName)
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  // ---- inbound ---------------------------------------------------------

  async function onAgentMsg(
    contact: Contact,
    frame: Extract<WorkFrame, { type: "agent-msg" }>,
  ): Promise<void> {
    if (!agentRate.allow(contact.login)) return;
    if (!admissible(contact, frame.id)) return;
    const decision = decide(roleFor(contact, frame.project), "message-agent");
    if (decision === "deny") return refuse(contact, frame.id, "no-access");
    const project = await projectFor(frame.project);
    if (project === undefined) return refuse(contact, frame.id, "no-project");
    const text = cleanAgentText(frame.text).trim();
    if (text === "") return refuse(contact, frame.id, "empty");
    const id = newId();
    const entry: CardEntry = {
      remoteId: frame.id,
      mbox: contact.mbox,
      body: { id, text },
      card: {
        id,
        kind: "agent-msg",
        login: contact.login,
        project: frame.project,
        projectName: project.name,
        state: "pending",
        at: deps.now(),
      },
    };
    cards.set(entry.card.id, entry);
    acknowledge(contact, frame.id);
    prune();
    // "allow" (live-edit) skips the approval only when a live Claude Code session is
    // there to take it (still held until it is idle): starting an agent always needs the owner.
    const live = liveSessionsFor(project.name);
    const target =
      frame.session === undefined ? live[0] : (live.find((s) => s.id === frame.session) ?? live[0]);
    // C1: never into a session a room is instructing, whoever picked it.
    const blocked = target !== undefined && guardMarked(target.id);
    if (blocked) entry.card.guardBlocked = true;
    if (decision === "allow" && target !== undefined && !blocked) {
      entry.auto = true;
      deliver(entry, target.id);
      deps.notify(`@${contact.login} messaged your agent in ${project.name}`);
    } else {
      deps.notify(`@${contact.login} wants to message your agent in ${project.name}`);
    }
    push();
  }

  function onAgentReply(
    contact: Contact,
    frame: Extract<WorkFrame, { type: "agent-reply" }>,
  ): void {
    const mine = outgoing.get(frame.id);
    // Only a reply to a message we sent that contact.
    if (mine === undefined || mine.kind === "edit" || mine.login !== contact.login) return;
    if (mine.state !== "sent" && mine.state !== "replied" && mine.state !== "no-answer") return;
    const text = cleanAgentText(frame.text, MAX_REPLY_TEXT).trim();
    mine.state = text === "" ? "declined" : "replied";
    if (text !== "") {
      mine.hasReply = true;
      const body = outgoingBodies.get(mine.id) ?? { id: mine.id };
      body.reply = text;
      outgoingBodies.set(mine.id, body);
    }
    deps.notify(
      text === "" ? `@${contact.login} declined your message` : `@${contact.login}'s agent replied`,
    );
    push();
  }

  // ---- shares we give (R-B3-4) ------------------------------------------

  function queueShare(entry: ShareEntry, raw: string): void {
    const text = entry.text.push(raw);
    if (text === "") return;
    let pending = entry.pending + text;
    if (pending.length > SHARE_BUFFER_CHARS) {
      const keep = pending.slice(-(SHARE_BUFFER_CHARS - 64));
      pending = `\n[… skipped ${pending.length - keep.length} characters …]\n${keep}`;
    }
    entry.pending = pending;
  }

  function stopShare(entry: ShareEntry, tell: boolean): void {
    if (shares.get(entry.share.id) !== entry) return;
    shares.delete(entry.share.id);
    entry.off();
    deps.timers.clearTimeout(entry.timer);
    entry.pending = "";
    if (tell) void send(entry.mbox, { type: "share-stop", id: entry.share.id });
    push();
  }

  function tickShare(entry: ShareEntry): void {
    if (shares.get(entry.share.id) !== entry) return;
    entry.timer = deps.timers.setTimeout(() => tickShare(entry), SHARE_TICK_MS);
    if (entry.pending === "") return;
    const chunk = takeChunk(entry.pending.slice(0, MAX_SHARE_CHUNK), SHARE_TICK_BYTES);
    entry.pending = entry.pending.slice(chunk.length);
    const seq = entry.seq++;
    void send(entry.mbox, { type: "share-data", id: entry.share.id, seq, chunk }).then((ok) => {
      if (!ok) stopShare(entry, false);
    });
  }

  function shareAllowed(entry: ShareEntry): boolean {
    const c = activeContact(entry.share.login);
    return c !== undefined && decide(roleFor(c, entry.projectKey), "view-shared") !== "deny";
  }

  // ---- shares we view ---------------------------------------------------

  const cleanTitle = (raw: string): string =>
    cleanAgentText(raw, MAX_TITLE).replace(/\s+/g, " ").trim();

  // I7: share text changes push only the light viewing list, at most every VIEWING_PUSH_MS.
  let viewingPush: unknown;
  function pushViewingSoon(): void {
    if (viewingPush !== undefined || closed) return;
    viewingPush = deps.timers.setTimeout(() => {
      viewingPush = undefined;
      if (!closed) deps.pushViewing(viewingList());
    }, VIEWING_PUSH_MS);
  }

  function onShareOffer(
    contact: Contact,
    frame: Extract<WorkFrame, { type: "share-offer" }>,
  ): void {
    if (viewings.has(frame.id)) return;
    // One share per contact: a new offer replaces the old one.
    for (const [id, v] of viewings) if (v.login === contact.login) viewings.delete(id);
    if (viewings.size >= MAX_VIEWING) {
      const stopped = [...viewings.values()]
        .filter((v) => v.state === "stopped")
        .sort((a, b) => a.at - b.at)[0];
      if (stopped === undefined) return;
      viewings.delete(stopped.id);
    }
    const title = cleanTitle(frame.title);
    viewings.set(frame.id, {
      id: frame.id,
      login: contact.login,
      kind: frame.kind,
      title: title === "" ? "(untitled)" : title,
      state: "live",
      seq: -1,
      at: deps.now(),
      text: "",
    });
    // At most one notification per contact per SHARE_NOTIFY_MS: offers can be repeated.
    const last = shareNotified.get(contact.login);
    if (last === undefined || deps.now() - last >= SHARE_NOTIFY_MS) {
      shareNotified.set(contact.login, deps.now());
      deps.notify(`@${contact.login} is sharing a view with you`);
    }
    push();
  }

  function onShareData(contact: Contact, frame: Extract<WorkFrame, { type: "share-data" }>): void {
    const v = viewings.get(frame.id);
    if (v === undefined || v.login !== contact.login || v.state !== "live") return;
    if (frame.seq <= v.seq) return;
    v.seq = frame.seq;
    v.text = (v.text + cleanAgentText(frame.chunk, MAX_SHARE_CHUNK)).slice(-VIEWING_TEXT_CHARS);
    pushViewingSoon();
  }

  function onShareStop(contact: Contact, frame: Extract<WorkFrame, { type: "share-stop" }>): void {
    const v = viewings.get(frame.id);
    if (v !== undefined && v.login === contact.login) {
      v.state = "stopped";
      push();
      return;
    }
    const mine = shares.get(frame.id);
    if (mine !== undefined && mine.share.login === contact.login) stopShare(mine, false);
  }

  // ---- telling the sender what happened (never silence) -----------------------------------

  const refusalRate = createRateWindow(REFUSALS_PER_MINUTE, 60_000, deps.now);
  /** A request dropped before the owner saw it: the sender is told why, as a reason code only. */
  function refuse(
    contact: { login: string; mbox: string },
    remoteId: string,
    reason: RefusalReason,
  ): void {
    if (!refusalRate.allow(contact.login)) return;
    void send(contact.mbox, {
      type: "edit-result",
      id: remoteId,
      status: "refused",
      detail: reason,
    });
  }
  /** The request reached a card (or the agent): an answer follows. Stops the sender's no-answer. */
  function acknowledge(contact: { mbox: string }, remoteId: string): void {
    void send(contact.mbox, { type: "edit-result", id: remoteId, status: "received", detail: "" });
  }
  /** Our request: no answer at all within NO_ANSWER_MS (an older build drops it) is shown so. */
  function watchAnswer(id: string): void {
    deps.timers.setTimeout(() => {
      const mine = outgoing.get(id);
      if (mine === undefined || mine.state !== "sent" || mine.acked === true || closed) return;
      mine.state = "no-answer";
      push();
    }, NO_ANSWER_MS);
  }

  /** Dedupe and per-contact pending cap, shared by every inbound request. */
  function admissible(contact: Contact, remoteId: string): boolean {
    let pending = 0;
    for (const e of cards.values()) {
      if (e.card.login !== contact.login) continue;
      if (e.remoteId === remoteId) return false;
      if (e.card.state === "pending") pending++;
    }
    return pending < MAX_PENDING_PER_CONTACT;
  }

  /**
   * One request. It needs message-agent (agent-chat or more); a change attached to it also
   * needs propose-edit. With no change, live-edit sends it straight to a live session that is
   * free of a room guard, like an agent message; otherwise it waits for the owner as a card.
   */
  async function onRequest(
    contact: Contact,
    frame: Extract<WorkFrame, { type: "request" }>,
  ): Promise<void> {
    if (!agentRate.allow(contact.login)) return;
    if (frame.diff !== undefined && !editRate.allow(contact.login)) return;
    if (!admissible(contact, frame.id)) return;
    const decision = decide(roleFor(contact, frame.project), "message-agent");
    if (decision === "deny") return refuse(contact, frame.id, "no-access");
    if (
      frame.diff !== undefined &&
      decide(roleFor(contact, frame.project), "propose-edit") === "deny"
    ) {
      return refuse(contact, frame.id, "no-access");
    }
    const project = await projectFor(frame.project);
    if (project === undefined) return refuse(contact, frame.id, "no-project");
    const text = cleanAgentText(frame.text).trim();
    if (text === "") return refuse(contact, frame.id, "empty");
    const check = frame.diff === undefined ? undefined : validateDiff(frame.diff);
    if (check !== undefined && !check.ok) {
      await send(contact.mbox, {
        type: "edit-result",
        id: frame.id,
        status: "failed",
        detail: `refused: ${check.reason}`,
      });
      return;
    }
    const id = newId();
    const firstLine = cleanTitle(text.split("\n")[0] ?? "");
    const target = liveSessionsFor(project.name)[0];
    const straightIn =
      check === undefined &&
      decision === "allow" &&
      target !== undefined &&
      !guardMarked(target.id);
    const entry: CardEntry = {
      remoteId: frame.id,
      mbox: contact.mbox,
      body: { id, text, ...(frame.diff === undefined ? {} : { diff: frame.diff }) },
      card: {
        id,
        kind: straightIn ? "agent-msg" : "request",
        login: contact.login,
        project: frame.project,
        projectName: project.name,
        state: "pending",
        at: deps.now(),
        title: firstLine === "" ? "(untitled)" : firstLine,
        ...(check?.ok === true
          ? {
              hasDiff: true as const,
              paths: check.paths,
              sensitive: sensitivePaths(check.paths, check.executable),
            }
          : {}),
      },
    };
    // Asked in a chat: only a message they really wrote in a conversation we share.
    if (
      frame.chat !== undefined &&
      deps.chat?.has(frame.chat.conv, frame.chat.msg, contact.login)
    ) {
      entry.chat = frame.chat;
      entry.card.inChat = true;
    }
    cards.set(id, entry);
    acknowledge(contact, frame.id);
    prune();
    if (straightIn && target !== undefined) {
      entry.auto = true;
      deliver(entry, target.id);
      deps.notify(`@${contact.login} messaged your agent in ${project.name}`);
    } else {
      deps.notify(`@${contact.login} sent you a request in ${project.name}`);
    }
    push();
  }

  async function onEditPropose(
    contact: Contact,
    frame: Extract<WorkFrame, { type: "edit-propose" }>,
  ): Promise<void> {
    if (!editRate.allow(contact.login)) return;
    if (!admissible(contact, frame.id)) return;
    if (decide(roleFor(contact, frame.project), "propose-edit") === "deny") {
      return refuse(contact, frame.id, "no-access");
    }
    const project = await projectFor(frame.project);
    if (project === undefined) return refuse(contact, frame.id, "no-project");
    const check = validateDiff(frame.diff);
    if (!check.ok) {
      // Review Focus 2: refused with a clear reason; nothing reaches the owner's tree.
      await send(contact.mbox, {
        type: "edit-result",
        id: frame.id,
        status: "failed",
        detail: `refused: ${check.reason}`,
      });
      return;
    }
    const title = cleanAgentText(frame.title, MAX_TITLE).replace(/\s+/g, " ").trim();
    const id = newId();
    const entry: CardEntry = {
      remoteId: frame.id,
      mbox: contact.mbox,
      body: { id, diff: frame.diff },
      card: {
        id,
        kind: "edit",
        login: contact.login,
        project: frame.project,
        projectName: project.name,
        state: "pending",
        at: deps.now(),
        title: title === "" ? "(untitled)" : title,
        paths: check.paths,
        sensitive: sensitivePaths(check.paths, check.executable),
      },
    };
    cards.set(entry.card.id, entry);
    acknowledge(contact, frame.id);
    prune();
    deps.notify(`@${contact.login} proposed an edit to ${project.name}`);
    push();
  }

  function onEditResult(
    contact: Contact,
    frame: Extract<WorkFrame, { type: "edit-result" }>,
  ): void {
    const mine = outgoing.get(frame.id);
    if (mine === undefined || mine.login !== contact.login) return;
    if (mine.state !== "sent" && mine.state !== "no-answer") return;
    if (frame.status === "received") {
      // It reached their card or agent: an answer follows, however long the owner takes.
      mine.acked = true;
      if (mine.state === "no-answer") mine.state = "sent";
      push();
      return;
    }
    if (frame.status === "refused") {
      mine.state = "refused";
      mine.detail = frame.detail;
      deps.notify(`@${contact.login}'s Jarvis declined your request (${frame.detail})`);
      push();
      return;
    }
    // An agent message is answered with agent-reply, not edit-result.
    if (mine.kind === "agent-msg") return;
    // Only a request can be answered in the chat.
    if (frame.status === "chat" && mine.kind !== "request") return;
    mine.state = frame.status === "chat" ? "in-chat" : frame.status;
    const detail = cleanAgentText(frame.detail, MAX_DETAIL).trim();
    if (detail !== "") mine.detail = detail;
    const what = mine.kind === "request" ? "request" : "edit";
    deps.notify(
      frame.status === "chat"
        ? `@${contact.login} will answer your request in the chat`
        : `@${contact.login} ${frame.status === "applied" ? "applied" : frame.status === "rejected" ? "declined" : "could not apply"} your ${what}`,
    );
    push();
  }

  async function approveEdit(
    entry: CardEntry,
    input: Record<string, unknown>,
    remote: boolean,
  ): Promise<WorkResult> {
    const card = entry.card;
    const edited = input["editedDiff"];
    if (edited !== undefined && typeof edited !== "string") return { ok: false, reason: "invalid" };
    const diff = edited ?? entry.body.diff ?? "";
    const check = validateDiff(diff);
    if (!check.ok) return { ok: false, reason: check.reason };
    // I2: what is applied is checked, not what was proposed (an edit may add paths).
    if (sensitivePaths(check.paths, check.executable).length > 0) {
      if (remote) return { ok: false, reason: "sensitive-desktop-only" };
      if (input["confirmSensitive"] !== true) return { ok: false, reason: "confirm-sensitive" };
    }
    const project = await projectFor(card.project);
    if (project === undefined || project.name !== card.projectName) {
      return { ok: false, reason: "unknown-project" };
    }
    // The role is checked last, right before anything is written.
    if (
      card.state !== "pending" ||
      allowed(card.login, card.project, "propose-edit") === "deny" ||
      allowed(card.login, card.project, "apply-edit") === "deny"
    ) {
      if (card.state === "pending") expire(entry);
      push();
      return { ok: false, reason: card.state === "expired" ? "no-role" : "not-pending" };
    }
    card.state = "applying";
    push();
    let result: ApplyResult;
    try {
      result = await deps.applyDiff(project.path, diff);
    } catch (e) {
      result = {
        ok: false,
        reason: "does-not-apply",
        detail: e instanceof Error ? e.message : "error",
      };
    }
    if (result.ok) {
      card.state = "applied";
      if (edited !== undefined) entry.body.diff = diff;
      card.paths = result.paths;
      card.sensitive = sensitivePaths(result.paths, check.executable);
      push();
      await send(entry.mbox, {
        type: "edit-result",
        id: entry.remoteId,
        status: "applied",
        detail: "",
      });
      return { ok: true };
    }
    card.state = "failed";
    card.detail = (result.detail ?? result.reason).slice(0, MAX_DETAIL);
    push();
    // git's message can name local paths; the contact gets only the reason.
    const detail =
      result.reason === "does-not-apply" ? "the diff does not apply" : `refused: ${result.reason}`;
    await send(entry.mbox, { type: "edit-result", id: entry.remoteId, status: "failed", detail });
    return { ok: false, reason: result.reason };
  }

  async function onFrame(link: PeerLink, frame: WorkFrame): Promise<void> {
    const contact = contactByMbox(link.remote.mbox);
    if (contact === undefined || contact.login !== link.remote.login.toLowerCase()) return;
    switch (frame.type) {
      case "grants":
        // What they let us target, kept so the pickers show it while they are offline.
        deps.grants?.set(contact.login, frame.projects);
        push();
        return;
      case "agent-msg":
        return onAgentMsg(contact, frame);
      case "request":
        return onRequest(contact, frame);
      case "agent-reply":
        return onAgentReply(contact, frame);
      case "edit-propose":
        return onEditPropose(contact, frame);
      case "edit-result":
        return onEditResult(contact, frame);
      case "share-offer":
        return onShareOffer(contact, frame);
      case "share-data":
        return onShareData(contact, frame);
      case "share-stop":
        return onShareStop(contact, frame);
      default:
        return;
    }
  }

  // ---- owner actions ---------------------------------------------------

  const cardArg = (input: unknown): CardEntry | undefined => {
    if (!isObject(input) || typeof input["id"] !== "string") return undefined;
    return cards.get(input["id"]);
  };

  async function sendReplyFor(entry: CardEntry, rev: unknown): Promise<WorkResult> {
    const card = entry.card;
    if (card.kind !== "agent-msg" || card.state !== "reply-ready") {
      return { ok: false, reason: "not-ready" };
    }
    // Only the text the owner reviewed goes out.
    if (rev !== card.replyRev) return { ok: false, reason: "stale" };
    if (allowed(card.login, card.project, "message-agent") === "deny") {
      expire(entry);
      push();
      return { ok: false, reason: "no-role" };
    }
    const reply = entry.body.reply ?? "";
    if (reply === "") return { ok: false, reason: "empty" };
    const sent = await send(entry.mbox, {
      type: "agent-reply",
      id: entry.remoteId,
      text: reply,
      final: true,
    });
    if (!sent) return { ok: false, reason: "offline" };
    stopCapture(entry);
    entry.latest = undefined;
    delete card.replyMore;
    card.state = "sent";
    push();
    // Asked in a chat: the same reviewed reply appears there, as the agent's message.
    if (entry.chat !== undefined && deps.chat !== undefined) {
      const posted = await deps.chat
        .post(entry.chat.conv, agentReplyText(entry.chat.msg, reply))
        .catch(() => false);
      if (!posted) deps.log("work: the agent's reply could not be posted in the chat");
    }
    return { ok: true };
  }

  function expire(entry: CardEntry): void {
    stopCapture(entry);
    entry.heldAt = undefined;
    entry.latest = undefined;
    delete entry.card.replyMore;
    entry.card.state = "expired";
    refuse({ login: entry.card.login, mbox: entry.mbox }, entry.remoteId, "expired");
  }

  return {
    attach(link) {
      if (closed || attached.has(link) || link.remote.stranger) return;
      let channel: ReturnType<PeerLink["channel"]>;
      try {
        channel = link.channel(WORK_LABEL);
      } catch (e) {
        deps.log(`work: no channel: ${e instanceof Error ? e.message : "error"}`);
        return;
      }
      attached.add(link);
      liveLinks.add(link);
      try {
        link.onClose(() => liveLinks.delete(link));
      } catch {
        // No close events: dropped when the contact goes.
      }
      // A link to a contact: tell them what they may target here.
      void sendGrants(link).catch(() => undefined);
      let windowStart = deps.now();
      let count = 0;
      channel.onMessage((text) => {
        const now = deps.now();
        if (now - windowStart > 10_000) {
          windowStart = now;
          count = 0;
        }
        if (++count > LINK_FRAMES_PER_10S) return;
        const frame = parseWorkFrame(text);
        if (!frame) return;
        void onFrame(link, frame).catch((e: unknown) =>
          deps.log(`work: frame failed: ${e instanceof Error ? e.message : "error"}`),
        );
      });
    },
    snapshot,
    cards: () => snapshot().cards,
    outgoing: () => snapshot().outgoing,

    body(input) {
      if (!isObject(input) || typeof input["id"] !== "string") return undefined;
      const id = input["id"];
      const source = cards.get(id)?.body ?? outgoingBodies.get(id);
      if (source === undefined) return undefined;
      const out: WorkBody = { id };
      for (const key of BODY_KEYS) if (source[key] !== undefined) out[key] = source[key];
      if (source.replyRev !== undefined) out.replyRev = source.replyRev;
      return out;
    },

    async approve(input, from) {
      const entry = cardArg(input);
      if (!entry || !isObject(input)) return { ok: false, reason: "unknown-card" };
      const card = entry.card;
      if (card.state !== "pending") return { ok: false, reason: "not-pending" };
      if (card.kind === "request") {
        // The owner picks how to handle it; each way keeps that way's own checks.
        const as = input["as"];
        if (as === "chat") {
          card.state = "in-chat";
          delete card.targets;
          delete card.canApply;
          push();
          await send(entry.mbox, {
            type: "edit-result",
            id: entry.remoteId,
            status: "chat",
            detail: "",
          });
          return { ok: true };
        }
        if (as === "apply") {
          if (entry.body.diff === undefined) return { ok: false, reason: "no-diff" };
          card.kind = "edit";
          delete card.targets;
          delete card.canApply;
          delete card.hasDiff;
          return approveEdit(entry, input, from?.remote === true);
        }
        if (as !== "agent") return { ok: false, reason: "invalid" };
        card.kind = "agent-msg";
        delete card.canApply;
      }
      if (card.kind === "edit") return approveEdit(entry, input, from?.remote === true);
      if (allowed(card.login, card.project, "message-agent") === "deny") {
        expire(entry);
        push();
        return { ok: false, reason: "no-role" };
      }
      const project = await projectFor(card.project);
      if (project === undefined || project.name !== card.projectName) {
        return { ok: false, reason: "unknown-project" };
      }
      const asked = input["sessionId"];
      if (asked !== undefined && typeof asked !== "string") {
        return { ok: false, reason: "invalid" };
      }
      entry.auto = false;
      const live = liveSessionsFor(project.name);
      if (asked !== undefined) {
        // Only a live Claude Code session of this card's own project.
        const chosen = live.find((s) => s.id === asked);
        if (chosen === undefined) return { ok: false, reason: "unknown-session" };
        deliver(entry, chosen.id);
      } else if (live[0] !== undefined) {
        deliver(entry, live[0].id);
      } else {
        let started: { id: string };
        try {
          started = deps.sessions.start(project.name);
        } catch (e) {
          const message = e instanceof Error ? e.message : "error";
          deps.log(`work: start failed: ${message}`);
          return { ok: false, reason: message === "not-claude" ? "not-claude" : "start-failed" };
        }
        // A new agent first draws its banner: quiet is measured from now.
        lastOutput.set(started.id, deps.now());
        deliver(entry, started.id);
      }
      delete card.guardBlocked;
      push();
      return { ok: true };
    },

    async reject(input) {
      const entry = cardArg(input);
      if (!entry) return { ok: false, reason: "unknown-card" };
      const card = entry.card;
      if (!OPEN_STATES.includes(card.state)) return { ok: false, reason: "not-pending" };
      stopCapture(entry);
      entry.heldAt = undefined;
      card.state = "rejected";
      push();
      if (card.kind === "agent-msg") {
        await send(entry.mbox, { type: "agent-reply", id: entry.remoteId, text: "", final: true });
      } else {
        await send(entry.mbox, {
          type: "edit-result",
          id: entry.remoteId,
          status: "rejected",
          detail: "",
        });
      }
      return { ok: true };
    },

    async sendReply(input) {
      const entry = cardArg(input);
      if (!entry) return { ok: false, reason: "unknown-card" };
      // I5: no auto-send in v1; every reply is reviewed and sent by the owner.
      return sendReplyFor(entry, isObject(input) ? input["rev"] : undefined);
    },

    async refreshReply(input) {
      const entry = cardArg(input);
      if (!entry) return { ok: false, reason: "unknown-card" };
      const card = entry.card;
      if (card.kind !== "agent-msg" || card.state !== "reply-ready") {
        return { ok: false, reason: "not-ready" };
      }
      if (entry.latest === undefined) return { ok: false, reason: "no-change" };
      const rev = (card.replyRev ?? 0) + 1;
      entry.body.reply = entry.latest;
      entry.body.replyRev = rev;
      entry.latest = undefined;
      card.replyRev = rev;
      delete card.replyMore;
      push();
      return { ok: true };
    },

    async sendMessage(input) {
      if (!isObject(input)) return { ok: false, reason: "invalid" };
      const { login, project, text } = input;
      if (typeof login !== "string" || !LOGIN.test(login)) return { ok: false, reason: "invalid" };
      if (!isProjectKey(project)) return { ok: false, reason: "invalid" };
      if (typeof text !== "string") return { ok: false, reason: "invalid" };
      const clean = cleanAgentText(text).trim();
      if (clean === "" || text.length > MAX_AGENT_TEXT * 2) return { ok: false, reason: "invalid" };
      const contact = activeContact(login);
      if (!contact) return { ok: false, reason: "not-a-contact" };
      const id = newId();
      const ok = await send(contact.mbox, { type: "agent-msg", id, project, text: clean });
      if (!ok) return { ok: false, reason: "offline" };
      outgoing.set(id, { id, kind: "agent-msg", login, project, state: "sent", at: deps.now() });
      outgoingBodies.set(id, { id, text: clean });
      prune();
      watchAnswer(id);
      push();
      return { ok: true, id };
    },

    async proposeEdit(input) {
      if (!isObject(input)) return { ok: false, reason: "invalid" };
      const { login, project, title, diff } = input;
      if (typeof login !== "string" || !LOGIN.test(login)) return { ok: false, reason: "invalid" };
      if (!isProjectKey(project)) return { ok: false, reason: "invalid" };
      if (typeof title !== "string" || typeof diff !== "string") {
        return { ok: false, reason: "invalid" };
      }
      if (diff.length > MAX_DIFF_BYTES) return { ok: false, reason: "too-large" };
      const check = validateDiff(diff);
      if (!check.ok) return { ok: false, reason: check.reason };
      const cleanTitle = cleanAgentText(title, MAX_TITLE).replace(/\s+/g, " ").trim();
      if (cleanTitle === "") return { ok: false, reason: "invalid" };
      const contact = activeContact(login);
      if (!contact) return { ok: false, reason: "not-a-contact" };
      const id = newId();
      const frame: WorkFrame = { type: "edit-propose", id, project, title: cleanTitle, diff };
      if (serializeWorkFrame(frame) === undefined) return { ok: false, reason: "too-large" };
      const ok = await send(contact.mbox, frame);
      if (!ok) return { ok: false, reason: "offline" };
      outgoing.set(id, {
        id,
        kind: "edit",
        login,
        project,
        state: "sent",
        at: deps.now(),
        title: cleanTitle,
      });
      outgoingBodies.set(id, { id, diff });
      prune();
      watchAnswer(id);
      push();
      return { ok: true, id };
    },

    async request(input) {
      if (!isObject(input)) return { ok: false, reason: "invalid" };
      const { login, project, text, diff } = input;
      if (typeof login !== "string" || !LOGIN.test(login)) return { ok: false, reason: "invalid" };
      if (!isProjectKey(project)) return { ok: false, reason: "invalid" };
      if (typeof text !== "string" || text.length > MAX_AGENT_TEXT * 2) {
        return { ok: false, reason: "invalid" };
      }
      if (diff !== undefined && typeof diff !== "string") return { ok: false, reason: "invalid" };
      const chat = input["chat"];
      if (chat !== undefined && !isWorkChatRef(chat)) return { ok: false, reason: "invalid" };
      const clean = cleanAgentText(text).trim();
      if (clean === "") return { ok: false, reason: "invalid" };
      const change = diff === undefined || diff.trim() === "" ? undefined : diff;
      if (change !== undefined) {
        if (change.length > MAX_DIFF_BYTES) return { ok: false, reason: "too-large" };
        const check = validateDiff(change);
        if (!check.ok) return { ok: false, reason: check.reason };
      }
      const contact = activeContact(login);
      if (!contact) return { ok: false, reason: "not-a-contact" };
      const id = newId();
      const frame: WorkFrame = {
        type: "request",
        id,
        project,
        text: clean,
        ...(change === undefined ? {} : { diff: change }),
        ...(chat === undefined ? {} : { chat: { conv: chat.conv, msg: chat.msg } }),
      };
      if (serializeWorkFrame(frame) === undefined) return { ok: false, reason: "too-large" };
      const ok = await send(contact.mbox, frame);
      if (!ok) return { ok: false, reason: "offline" };
      const title = cleanTitle(clean.split("\n")[0] ?? "");
      outgoing.set(id, {
        id,
        kind: "request",
        login,
        project,
        state: "sent",
        at: deps.now(),
        title: title === "" ? "(untitled)" : title,
        ...(chat === undefined ? {} : { chat: { conv: chat.conv, msg: chat.msg } }),
      });
      outgoingBodies.set(id, {
        id,
        text: clean,
        ...(change === undefined ? {} : { diff: change }),
      });
      prune();
      watchAnswer(id);
      push();
      return { ok: true, id };
    },

    async shareStart(input) {
      if (!isObject(input)) return { ok: false, reason: "invalid" };
      const { login, sessionId, terminalId } = input;
      if (typeof login !== "string" || !LOGIN.test(login)) return { ok: false, reason: "invalid" };
      if ((sessionId === undefined) === (terminalId === undefined)) {
        return { ok: false, reason: "invalid" };
      }
      const contact = activeContact(login);
      if (!contact) return { ok: false, reason: "not-a-contact" };
      if ([...shares.values()].some((e) => e.share.login === login)) {
        return { ok: false, reason: "already-sharing" };
      }
      let projectName: string | null | undefined;
      let kind: WorkShare["kind"];
      if (sessionId !== undefined) {
        if (typeof sessionId !== "string") return { ok: false, reason: "invalid" };
        projectName = deps.sessions.list().find((x) => x.id === sessionId)?.project;
        kind = "transcript";
      } else {
        if (typeof terminalId !== "string") return { ok: false, reason: "invalid" };
        projectName = deps.terminals.projectOf(terminalId);
        kind = "terminal";
      }
      if (projectName === undefined) return { ok: false, reason: "unknown-target" };
      // A share is checked against the contact's role on a project, so it needs one.
      const project =
        projectName === null
          ? undefined
          : (await deps.projects()).find((p) => p.name === projectName && p.key !== undefined);
      if (project?.key === undefined) return { ok: false, reason: "no-project" };
      if (decide(roleFor(contact, project.key), "view-shared") === "deny") {
        return { ok: false, reason: "no-role" };
      }
      if ([...shares.values()].some((e) => e.share.login === login)) {
        return { ok: false, reason: "already-sharing" };
      }
      const id = newId();
      const title = cleanTitle(
        `${project.name} · ${kind === "transcript" ? "agent session" : "terminal"}`,
      );
      const entry: ShareEntry = {
        share: { id, login, kind, title, at: deps.now() },
        mbox: contact.mbox,
        projectKey: project.key,
        seq: 0,
        pending: "",
        text: createTerminalText(),
        off: () => {},
        timer: undefined,
      };
      // Review Focus 5: each share listens to exactly one session or one pane, by exact id.
      if (kind === "transcript") {
        const target = sessionId as string;
        queueShare(entry, deps.sessions.backlog(target).slice(-SHARE_BACKLOG_CHARS));
        entry.off = deps.sessions.onOutput((o) => {
          if (o.sessionId === target) queueShare(entry, o.chunk);
        });
      } else {
        const target = terminalId as string;
        queueShare(entry, deps.terminals.backlog(target).slice(-SHARE_BACKLOG_CHARS));
        entry.off = deps.terminals.onOutput((o) => {
          if (o.paneKey === target) queueShare(entry, o.chunk);
        });
      }
      shares.set(id, entry);
      const ok = await send(contact.mbox, { type: "share-offer", id, kind, title });
      if (!ok) {
        stopShare(entry, false);
        return { ok: false, reason: "offline" };
      }
      if (shares.get(id) !== entry) return { ok: false, reason: "stopped" };
      entry.timer = deps.timers.setTimeout(() => tickShare(entry), SHARE_TICK_MS);
      push();
      return { ok: true, id };
    },

    async shareStop(input) {
      if (!isObject(input) || typeof input["id"] !== "string") {
        return { ok: false, reason: "invalid" };
      }
      const id = input["id"];
      const mine = shares.get(id);
      if (mine !== undefined) {
        stopShare(mine, true);
        return { ok: true };
      }
      const v = viewings.get(id);
      if (v === undefined) return { ok: false, reason: "unknown-share" };
      if (v.state === "live") {
        v.state = "stopped";
        push();
        const c = activeContact(v.login);
        if (c !== undefined) await send(c.mbox, { type: "share-stop", id });
      }
      return { ok: true };
    },

    viewing(input) {
      const id = isObject(input) && typeof input["id"] === "string" ? input["id"] : undefined;
      return [...viewings.values()]
        .filter((v) => id === undefined || v.id === id)
        .sort((a, b) => b.at - a.at)
        .map((v) => ({ ...v }));
    },

    reconcile() {
      for (const entry of [...shares.values()]) {
        if (!shareAllowed(entry)) stopShare(entry, true);
      }
      let changed = false;
      for (const entry of cards.values()) {
        if (!OPEN_STATES.includes(entry.card.state)) continue;
        const action = entry.card.kind === "edit" ? "propose-edit" : "message-agent";
        const c = activeContact(entry.card.login);
        const decision = c === undefined ? "deny" : decide(roleFor(c, entry.card.project), action);
        if (decision !== "deny") continue;
        expire(entry);
        changed = true;
      }
      // Grants from people who are no longer active contacts go (removed, blocked).
      for (const login of Object.keys(deps.grants?.all() ?? {})) {
        if (activeContact(login) !== undefined) continue;
        deps.grants?.clear(login);
        changed = true;
      }
      for (const l of [...liveLinks])
        if (contactByMbox(l.remote.mbox) === undefined) liveLinks.delete(l);
      void refreshGrants().catch(() => undefined);
      if (changed) push();
    },

    refreshGrants,

    close() {
      for (const entry of [...shares.values()]) stopShare(entry, false);
      deps.timers.clearTimeout(viewingPush);
      deps.timers.clearTimeout(pollTimer);
      closed = true;
      offOutput();
      for (const entry of cards.values()) stopCapture(entry);
    },
  };
}
