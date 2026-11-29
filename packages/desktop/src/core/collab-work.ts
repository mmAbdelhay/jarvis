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
  AGENT_MSG_PER_MINUTE,
  buildEnvelope,
  type Contact,
  cleanAgentText,
  createRateWindow,
  createTerminalText,
  decide,
  isProjectKey,
  MAX_AGENT_TEXT,
  MAX_REPLY_TEXT,
  parseWorkFrame,
  roleFor,
  serializeWorkFrame,
  WORK_LABEL,
  type WorkFrame,
} from "@jarvis/core";
import type { PeerLink } from "@jarvis/platform";

/** How long a session's output must stay quiet before what it printed is offered as the reply. */
export const REPLY_QUIET_MS = 3000;
/** A reply still being written after this long is offered as it stands. */
export const REPLY_MAX_MS = 10 * 60_000;
/** A session Jarvis just started gets this much quiet before the message is pasted in. */
export const START_QUIET_MS = 800;
/** Pending cards one contact may have at a time. */
export const MAX_PENDING_PER_CONTACT = 20;
/** Cards kept in total; the oldest finished ones go first. */
export const MAX_CARDS = 100;
/** Inbound work frames per link per 10 s; more are dropped. */
const LINK_FRAMES_PER_10S = 200;
const RAW_CAPTURE_CHARS = 64 * 1024;

export type WorkCardState =
  | "pending"
  | "waiting-reply"
  | "reply-ready"
  | "sent"
  | "rejected"
  | "applied"
  | "failed"
  | "expired";

/** An incoming request, as the owner's desktop and phone see it. */
export type WorkCard = {
  id: string;
  kind: "agent-msg" | "edit";
  login: string;
  project: string;
  projectName: string;
  state: WorkCardState;
  at: number;
  /** agent-msg: the contact's text, cleaned. */
  text?: string;
  /** agent-msg: the session it went to, once approved. */
  sessionId?: string;
  /** agent-msg: what the agent printed, for the owner to review before sending. */
  reply?: string;
  /** edit */
  title?: string;
  diff?: string;
  paths?: string[];
  /** edit: why it failed. */
  detail?: string;
};

/** Something we sent a contact, and what came back. */
export type WorkOutgoing = {
  id: string;
  kind: "agent-msg" | "edit";
  login: string;
  project: string;
  state: "sent" | "replied" | "declined" | "applied" | "rejected" | "failed";
  at: number;
  text?: string;
  title?: string;
  reply?: string;
  detail?: string;
};

export type WorkSnapshot = {
  cards: WorkCard[];
  outgoing: WorkOutgoing[];
};

export type WorkResult = { ok: true; id?: string } | { ok: false; reason: string };

export type WorkSession = {
  id: string;
  /** Null for a session outside every configured project; it never matches a card. */
  project: string | null;
  projectPath: string;
  state: string;
  lastActivityAt: number;
};

export type WorkProject = { name: string; path: string; key?: string };

export type WorkDeps = {
  /** Every stored contact; only active ones count. */
  contacts(): Contact[];
  link(mbox: string): Promise<PeerLink>;
  projects(): Promise<WorkProject[]>;
  sessions: {
    list(): WorkSession[];
    write(id: string, data: string): void;
    /** Starts the project's routed agent; throws when it cannot. */
    start(projectName: string): { id: string };
    onOutput(listener: (output: { sessionId: string; chunk: string }) => void): () => void;
  };
  /** The desktop notification (and phone push). Never carries a contact's text. */
  notify(body: string): void;
  push(snapshot: WorkSnapshot): void;
  now(): number;
  timers: {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  newId?(): string;
  log(line: string): void;
};

export type WorkService = {
  attach(link: PeerLink): void;
  snapshot(): WorkSnapshot;
  cards(): WorkCard[];
  outgoing(): WorkOutgoing[];
  approve(input: unknown): Promise<WorkResult>;
  reject(input: unknown): Promise<WorkResult>;
  sendReply(input: unknown): Promise<WorkResult>;
  sendMessage(input: unknown): Promise<WorkResult>;
  /** Roles or contacts changed: pending cards that lost their role expire. */
  reconcile(): void;
  close(): void;
};

type Capture = {
  sessionId: string;
  envelope: string;
  text: { push(chunk: string): string };
  raw: string;
  quiet: unknown;
  max: unknown;
};

type CardEntry = {
  card: WorkCard;
  /** The id the contact chose; frames back to them carry it. */
  remoteId: string;
  mbox: string;
  capture?: Capture;
};

const LOGIN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const LIVE = (s: WorkSession): boolean => s.state !== "done" && s.state !== "dead";

export function createWorkService(deps: WorkDeps): WorkService {
  const newId = deps.newId ?? (() => randomBytes(16).toString("base64url"));
  const cards = new Map<string, CardEntry>();
  const outgoing = new Map<string, WorkOutgoing>();
  const attached = new WeakSet<PeerLink>();
  const agentRate = createRateWindow(AGENT_MSG_PER_MINUTE, 60_000, deps.now);
  /** login + session the owner turned "auto-send replies" on for. */
  const autoSend = new Set<string>();
  let closed = false;

  const activeContact = (login: string): Contact | undefined => {
    const c = deps.contacts().find((x) => x.login === login);
    return c?.state === "active" ? c : undefined;
  };
  const contactByMbox = (mbox: string): Contact | undefined => {
    const c = deps.contacts().find((x) => x.mbox === mbox);
    return c?.state === "active" ? c : undefined;
  };
  const allowed = (login: string, project: string, action: "message-agent") => {
    const c = activeContact(login);
    return c === undefined ? "deny" : decide(roleFor(c, project), action);
  };

  const snapshot = (): WorkSnapshot => ({
    cards: [...cards.values()].map((e) => ({ ...e.card })).sort((a, b) => b.at - a.at),
    outgoing: [...outgoing.values()].map((o) => ({ ...o })).sort((a, b) => b.at - a.at),
  });
  const push = (): void => {
    if (!closed) deps.push(snapshot());
  };

  function prune(): void {
    if (cards.size <= MAX_CARDS) return;
    const done = [...cards.entries()]
      .filter(([, e]) => !["pending", "waiting-reply", "reply-ready"].includes(e.card.state))
      .sort(([, a], [, b]) => a.card.at - b.card.at);
    for (const [id] of done) {
      if (cards.size <= MAX_CARDS) break;
      cards.delete(id);
    }
    if (outgoing.size > MAX_CARDS) {
      const old = [...outgoing.values()].sort((a, b) => a.at - b.at);
      for (const o of old.slice(0, outgoing.size - MAX_CARDS)) outgoing.delete(o.id);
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

  /** What the agent printed, minus the echo of the pasted envelope; the tail, capped. */
  function replyText(capture: Capture): string {
    const echoed = new Set(
      capture.envelope
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== ""),
    );
    const lines = capture.raw
      .split("\n")
      .map((l) => l.replace(/\s+$/, ""))
      .filter((l) => !echoed.has(l.trim()))
      .filter((l) => !/^\s*\[(?:Message from|End of message from) @/.test(l));
    const text = lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return cleanAgentText(text, Number.MAX_SAFE_INTEGER).slice(-MAX_REPLY_TEXT);
  }

  function settle(entry: CardEntry, final: boolean): void {
    const c = entry.capture;
    if (!c) return;
    const text = replyText(c);
    if (text === "" && !final) return;
    const first = entry.card.state === "waiting-reply";
    entry.card.reply = text;
    entry.card.state = "reply-ready";
    if (final) {
      deps.timers.clearTimeout(c.quiet);
    }
    const conv = `${entry.card.login}\n${c.sessionId}`;
    if (autoSend.has(conv) && text !== "") {
      void sendReplyFor(entry);
      return;
    }
    if (first) deps.notify(`Your agent replied to @${entry.card.login}: review before sending`);
    push();
  }

  function onSessionOutput(output: { sessionId: string; chunk: string }): void {
    for (const entry of cards.values()) {
      const c = entry.capture;
      // Only the session the owner approved for this message (Review Focus 4).
      if (!c || c.sessionId !== output.sessionId) continue;
      c.raw = (c.raw + c.text.push(output.chunk)).slice(-RAW_CAPTURE_CHARS);
      deps.timers.clearTimeout(c.quiet);
      c.quiet = deps.timers.setTimeout(() => settle(entry, false), REPLY_QUIET_MS);
    }
  }
  const offOutput = deps.sessions.onOutput(onSessionOutput);

  function startCapture(entry: CardEntry, sessionId: string, envelope: string): void {
    stopCapture(entry);
    const capture: Capture = {
      sessionId,
      envelope,
      text: createTerminalText(),
      raw: "",
      quiet: undefined,
      max: undefined,
    };
    capture.max = deps.timers.setTimeout(() => settle(entry, true), REPLY_MAX_MS);
    entry.capture = capture;
  }

  /** R-B3-1: the message goes in as one bracketed paste, then Enter. */
  function inject(entry: CardEntry, sessionId: string): void {
    const envelope = buildEnvelope(entry.card.login, entry.card.text ?? "");
    startCapture(entry, sessionId, envelope);
    deps.sessions.write(sessionId, `\u001b[200~${envelope}\u001b[201~`);
    deps.timers.setTimeout(() => {
      if (entry.capture?.sessionId === sessionId) deps.sessions.write(sessionId, "\r");
    }, 150);
    entry.card.sessionId = sessionId;
    entry.card.state = "waiting-reply";
  }

  /** Waits for a just-started agent to finish drawing, then injects. */
  function injectWhenReady(entry: CardEntry, sessionId: string): void {
    let timer: unknown;
    const arm = () => {
      deps.timers.clearTimeout(timer);
      timer = deps.timers.setTimeout(() => {
        off();
        if (entry.card.state !== "waiting-reply" || entry.card.sessionId !== sessionId) return;
        inject(entry, sessionId);
        push();
      }, START_QUIET_MS);
    };
    const off = deps.sessions.onOutput((o) => {
      if (o.sessionId === sessionId) arm();
    });
    entry.card.sessionId = sessionId;
    entry.card.state = "waiting-reply";
    arm();
  }

  function liveSessionsFor(project: WorkProject): WorkSession[] {
    return deps.sessions
      .list()
      .filter((s) => LIVE(s) && s.project === project.name)
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  }

  // ---- inbound ---------------------------------------------------------

  async function onAgentMsg(
    contact: Contact,
    frame: Extract<WorkFrame, { type: "agent-msg" }>,
  ): Promise<void> {
    if (!agentRate.allow(contact.login)) return;
    if ([...cards.values()].some((e) => e.card.login === contact.login && e.remoteId === frame.id))
      return;
    const pending = [...cards.values()].filter(
      (e) => e.card.login === contact.login && e.card.state === "pending",
    ).length;
    if (pending >= MAX_PENDING_PER_CONTACT) return;
    const decision = decide(roleFor(contact, frame.project), "message-agent");
    if (decision === "deny") return;
    const project = await projectFor(frame.project);
    if (project === undefined) return;
    const text = cleanAgentText(frame.text).trim();
    if (text === "") return;
    const entry: CardEntry = {
      remoteId: frame.id,
      mbox: contact.mbox,
      card: {
        id: newId(),
        kind: "agent-msg",
        login: contact.login,
        project: frame.project,
        projectName: project.name,
        state: "pending",
        at: deps.now(),
        text,
      },
    };
    cards.set(entry.card.id, entry);
    prune();
    // "allow" (live-edit) skips the card only when a live session is there to take it:
    // starting an agent always needs the owner.
    const live = liveSessionsFor(project);
    const target =
      frame.session === undefined ? live[0] : (live.find((s) => s.id === frame.session) ?? live[0]);
    if (decision === "allow" && target !== undefined) {
      inject(entry, target.id);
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
    if (mine === undefined || mine.kind !== "agent-msg" || mine.login !== contact.login) return;
    if (mine.state !== "sent" && mine.state !== "replied") return;
    const text = cleanAgentText(frame.text, MAX_REPLY_TEXT).trim();
    mine.state = text === "" ? "declined" : "replied";
    if (text !== "") mine.reply = text;
    deps.notify(
      text === "" ? `@${contact.login} declined your message` : `@${contact.login}'s agent replied`,
    );
    push();
  }

  async function onFrame(link: PeerLink, frame: WorkFrame): Promise<void> {
    const contact = contactByMbox(link.remote.mbox);
    if (contact === undefined || contact.login !== link.remote.login.toLowerCase()) return;
    switch (frame.type) {
      case "agent-msg":
        return onAgentMsg(contact, frame);
      case "agent-reply":
        return onAgentReply(contact, frame);
      default:
        return;
    }
  }

  // ---- owner actions ---------------------------------------------------

  const cardArg = (input: unknown): CardEntry | undefined => {
    if (!isObject(input) || typeof input["id"] !== "string") return undefined;
    return cards.get(input["id"]);
  };

  async function sendReplyFor(entry: CardEntry): Promise<WorkResult> {
    const card = entry.card;
    if (card.kind !== "agent-msg" || card.state !== "reply-ready" || !entry.capture) {
      return { ok: false, reason: "not-ready" };
    }
    if (allowed(card.login, card.project, "message-agent") === "deny") {
      expire(entry);
      push();
      return { ok: false, reason: "no-role" };
    }
    const reply = card.reply ?? "";
    if (reply === "") return { ok: false, reason: "empty" };
    const sent = await send(entry.mbox, {
      type: "agent-reply",
      id: entry.remoteId,
      text: reply,
      final: true,
    });
    if (!sent) return { ok: false, reason: "offline" };
    stopCapture(entry);
    card.state = "sent";
    push();
    return { ok: true };
  }

  function expire(entry: CardEntry): void {
    stopCapture(entry);
    entry.card.state = "expired";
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

    async approve(input) {
      const entry = cardArg(input);
      if (!entry || !isObject(input)) return { ok: false, reason: "unknown-card" };
      const card = entry.card;
      if (card.state !== "pending") return { ok: false, reason: "not-pending" };
      if (card.kind !== "agent-msg") return { ok: false, reason: "unsupported" };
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
      const live = liveSessionsFor(project);
      if (asked !== undefined) {
        // Only a live session of this card's own project.
        const chosen = live.find((s) => s.id === asked);
        if (chosen === undefined) return { ok: false, reason: "unknown-session" };
        inject(entry, chosen.id);
      } else if (live[0] !== undefined) {
        inject(entry, live[0].id);
      } else {
        let started: { id: string };
        try {
          started = deps.sessions.start(project.name);
        } catch (e) {
          deps.log(`work: start failed: ${e instanceof Error ? e.message : "error"}`);
          return { ok: false, reason: "start-failed" };
        }
        injectWhenReady(entry, started.id);
      }
      push();
      return { ok: true };
    },

    async reject(input) {
      const entry = cardArg(input);
      if (!entry) return { ok: false, reason: "unknown-card" };
      const card = entry.card;
      if (!["pending", "waiting-reply", "reply-ready"].includes(card.state)) {
        return { ok: false, reason: "not-pending" };
      }
      stopCapture(entry);
      card.state = "rejected";
      push();
      if (card.kind === "agent-msg") {
        await send(entry.mbox, { type: "agent-reply", id: entry.remoteId, text: "", final: true });
      }
      return { ok: true };
    },

    async sendReply(input) {
      const entry = cardArg(input);
      if (!entry || !isObject(input)) return { ok: false, reason: "unknown-card" };
      const auto = input["autoSend"];
      if (auto !== undefined && typeof auto !== "boolean") return { ok: false, reason: "invalid" };
      const result = await sendReplyFor(entry);
      if (result.ok && auto === true && entry.card.sessionId !== undefined) {
        autoSend.add(`${entry.card.login}\n${entry.card.sessionId}`);
      }
      return result;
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
      outgoing.set(id, {
        id,
        kind: "agent-msg",
        login,
        project,
        state: "sent",
        at: deps.now(),
        text: clean,
      });
      prune();
      push();
      return { ok: true, id };
    },

    reconcile() {
      let changed = false;
      for (const entry of cards.values()) {
        const live = ["pending", "waiting-reply", "reply-ready"].includes(entry.card.state);
        if (!live) continue;
        const action = entry.card.kind === "agent-msg" ? "message-agent" : "propose-edit";
        const c = activeContact(entry.card.login);
        const decision = c === undefined ? "deny" : decide(roleFor(c, entry.card.project), action);
        if (decision !== "deny") continue;
        expire(entry);
        changed = true;
      }
      if (changed) push();
    },

    close() {
      closed = true;
      offOutput();
      for (const entry of cards.values()) stopCapture(entry);
    },
  };
}
