// The phone's "Working together" store (B3 Task 5): the owner reviews, from
// the phone, what contacts asked of their agent — approve or reject a message,
// review and send (or decline) the agent's reply, apply or reject a proposed
// edit AS SENT (an edited diff is desktop-only: dispatch refuses `editedDiff`
// from a phone), stop a share, and watch a share a contact gives.
//
// The phone imports no desktop code: the shapes below mirror
// packages/desktop/src/core/collab-work.ts structurally and are parsed
// defensively field by field. Everything in a card is a contact's text or
// their agent's output — attacker-controlled — so it is cleaned here, once,
// at the parse boundary, and only ever rendered as <Text>.
//
// Fix round I7: the work:update snapshot is light; a card's text, reply and
// diff come from `work:body`, fetched per card when it appears or changes
// state, and the shares received update through `work:viewingUpdate`.

import type { MessageKey } from "./i18n";
import type { AppStateLike } from "./collab-store";
import { clean } from "./collab-store";
import type { RpcClient } from "./rpc-client";

export type WorkCardState =
  | "pending"
  | "waiting-idle"
  | "waiting-reply"
  | "reply-ready"
  | "applying"
  | "sent"
  | "rejected"
  | "applied"
  | "failed"
  | "expired"
  | "ended"
  /** A request the owner answers in the chat. */
  | "in-chat";

/** How the owner handles a pending request. */
export type HandleAs = "agent" | "apply" | "chat";

export type WorkCard = {
  id: string;
  /** `request`: one request; the owner picks how to handle it (HandleAs). */
  kind: "agent-msg" | "edit" | "request";
  login: string;
  projectName: string;
  state: WorkCardState;
  at: number;
  hasReply?: boolean;
  /** The frozen reply's revision; sendReply names the one the owner read. */
  replyRev?: number;
  /** The agent wrote more after the reply was frozen; Refresh makes a new revision. */
  replyMore?: boolean;
  title?: string;
  paths?: string[];
  sensitive?: string[];
  detail?: string;
  /** C1: live-edit held this message back: the session is acting on a room's instructions. */
  guardBlocked?: true;
  /** request: a change (diff) is attached. */
  hasDiff?: true;
  /** request, pending: the change can be applied (their role allows it). */
  canApply?: boolean;
  /** Pending: the live agent sessions it could go to, most recent first. */
  targets?: { id: string; label: string }[];
};

/** A card's bodies from `work:body`: text and reply cleaned; the diff as sent (capped), revealed when shown. */
export type WorkBody = { text?: string; reply?: string; replyRev?: number; diff?: string };

export type WorkShare = {
  id: string;
  login: string;
  kind: "transcript" | "terminal";
  title: string;
};

export type WorkViewing = WorkShare & { state: "live" | "stopped"; seq: number };

/** What a contact lets us target: their project, its name, our role (their `grants`). */
export type WorkGrant = { key: string; name: string; role: string };

/** A request this user sent (light): for the chat's status chip under the asking message. */
export type WorkSent = {
  id: string;
  login: string;
  state: string;
  acked: boolean;
  detail?: string;
  /** The chat message it was asked in (@x-agent). */
  chat?: { conv: string; msg: string };
};

export type WorkState = {
  phase: "idle" | "loading" | "ready";
  cards: WorkCard[];
  /** By contact login; a contact missing here never told us (an older Jarvis). */
  grants: Record<string, WorkGrant[]>;
  sent: WorkSent[];
  /** Shares this owner gives. */
  shares: WorkShare[];
  /** Shares contacts give this owner. */
  viewing: WorkViewing[];
  /** Fetched card bodies by card id. */
  bodies: Record<string, WorkBody>;
  /** Cards whose `work:body` failed; cleared by a good body or `retryBody`. */
  bodyFailed: Record<string, true>;
  /** The text of the share being watched (`watching`). */
  watching?: string;
  watchText: string;
  /** Card or share ids with a request in flight. */
  busy: string[];
  error?: MessageKey;
};

export type WorkStore = {
  get(): WorkState;
  subscribe(fn: (state: WorkState) => void): () => void;
  open(): void;
  close(): void;
  refresh(): void;
  /** Fetches a card's body again after it failed. */
  retryBody(id: string): void;
  /** `as` (and `sessionId`): how a pending request is handled. */
  approve(id: string, how?: { as: HandleAs; sessionId?: string }): Promise<void>;
  reject(id: string): Promise<void>;
  /** Sends the reply revision on screen; refused locally when it is not the card's current one. */
  sendReply(id: string): Promise<void>;
  /** Asks the laptop to freeze the agent's newer text as the next reply revision. */
  refreshReply(id: string): Promise<void>;
  stopShare(id: string): Promise<void>;
  /** Opens one incoming share's text (undefined closes it). */
  watch(id: string | undefined): void;
};

// The laptop's own caps (packages/core/src/collab/work.ts) bound these
// already; the phone caps again so a misbehaving laptop cannot flood it.
const MAX_CARDS = 200;
const MAX_TEXT = 8_000;
const MAX_DIFF = 256 * 1024;
const MAX_PATHS = 200;
const MAX_VIEW_TEXT = 64 * 1024;

// The laptop's invisible set (packages/core/src/collab/work.ts) spelled out
// as ranges, since the phone's engine is not relied on for \\p{…}: format
// characters (Cf), private use (Co), controls (Cc) other than newline and
// tab, plus U+00AD, U+034F, Hangul fillers, Mongolian selectors, variation
// selectors, Unicode tags, the line/paragraph separators U+2028/U+2029 and
// the blank Braille pattern U+2800.
const INVISIBLE_SOURCE = [
  "\\u{0000}-\\u{0008}\\u{000B}-\\u{001F}\\u{007F}-\\u{009F}",
  "\\u{00AD}\\u{034F}\\u{0600}-\\u{0605}\\u{061C}\\u{06DD}\\u{070F}\\u{0890}\\u{0891}\\u{08E2}",
  "\\u{115F}\\u{1160}\\u{180B}-\\u{180F}\\u{200B}-\\u{200F}\\u{202A}-\\u{202E}\\u{2060}-\\u{2064}",
  "\\u{2028}\\u{2029}\\u{2066}-\\u{206F}\\u{2800}\\u{3164}\\u{E000}-\\u{F8FF}\\u{FE00}-\\u{FE0F}\\u{FEFF}\\u{FFA0}\\u{FFF9}-\\u{FFFB}",
  "\\u{110BD}\\u{110CD}\\u{13430}-\\u{1343F}\\u{1BCA0}-\\u{1BCA3}\\u{1D173}-\\u{1D17A}",
  "\\u{E0000}-\\u{E007F}\\u{E0100}-\\u{E01EF}\\u{F0000}-\\u{FFFFD}\\u{100000}-\\u{10FFFD}",
].join("");
const INVISIBLE_PATTERN = new RegExp(`[${INVISIBLE_SOURCE}]`, "gu");

/** Multi-line display text: invisible, bidi and control characters other
 *  than newline and tab dropped, capped (keeping the head). */
export function cleanBlock(raw: string, max: number): string {
  const text = raw.replace(/\r\n/g, "\n").replace(INVISIBLE_PATTERN, "");
  return text.length > max ? text.slice(0, max) : text;
}

/** Each invisible character (tabs and newlines kept) shown as ⟨U+XXXX⟩. */
export function revealInvisible(raw: string): string {
  return raw.replace(
    INVISIBLE_PATTERN,
    (c) => `⟨U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

const CARD_STATES = new Set<string>([
  "pending",
  "waiting-idle",
  "waiting-reply",
  "reply-ready",
  "applying",
  "sent",
  "rejected",
  "applied",
  "failed",
  "expired",
  "ended",
  "in-chat",
]);
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const optBlock = (v: unknown, max: number): string | undefined =>
  typeof v === "string" ? cleanBlock(v, max) : undefined;

const isRevision = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

export function parseCard(v: unknown): WorkCard | undefined {
  if (
    !isRecord(v) ||
    typeof v.id !== "string" ||
    !ID_PATTERN.test(v.id) ||
    (v.kind !== "agent-msg" && v.kind !== "edit" && v.kind !== "request") ||
    typeof v.login !== "string" ||
    typeof v.state !== "string" ||
    !CARD_STATES.has(v.state)
  )
    return undefined;
  const card: WorkCard = {
    id: v.id,
    kind: v.kind,
    login: clean(v.login),
    projectName: typeof v.projectName === "string" ? clean(v.projectName, 120) : "",
    state: v.state as WorkCardState,
    at: typeof v.at === "number" ? v.at : 0,
  };
  const detail = optBlock(v.detail, 500);
  if (detail !== undefined) card.detail = detail;
  if (v.hasReply === true) card.hasReply = true;
  if (isRevision(v.replyRev)) card.replyRev = v.replyRev;
  if (v.replyMore === true) card.replyMore = true;
  if (v.guardBlocked === true) card.guardBlocked = true;
  if (v.hasDiff === true) card.hasDiff = true;
  if (typeof v.canApply === "boolean") card.canApply = v.canApply;
  if (Array.isArray(v.targets)) {
    card.targets = v.targets
      .filter(
        (x): x is { id: string; label: string } =>
          isRecord(x) &&
          typeof x.id === "string" &&
          ID_PATTERN.test(x.id) &&
          typeof x.label === "string",
      )
      .slice(0, 20)
      .map((x) => ({ id: x.id, label: clean(x.label, 80) }));
  }
  if (typeof v.title === "string") card.title = clean(v.title, 120);
  const paths = pathList(v.paths);
  if (paths !== undefined) card.paths = paths;
  const sensitive = pathList(v.sensitive);
  if (sensitive !== undefined) card.sensitive = sensitive;
  return card;
}

function pathList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v
    .filter((p): p is string => typeof p === "string")
    .slice(0, MAX_PATHS)
    .map((p) => clean(p, 300));
}

/** A `work:body` answer for card `id`, or undefined when it is not one. */
export function parseBody(v: unknown, id: string): WorkBody | undefined {
  if (!isRecord(v) || v.id !== id) return undefined;
  const body: WorkBody = {};
  const text = optBlock(v.text, MAX_TEXT);
  const reply = optBlock(v.reply, MAX_TEXT);
  if (text !== undefined) body.text = text;
  if (reply !== undefined) body.reply = reply;
  if (isRevision(v.replyRev)) body.replyRev = v.replyRev;
  if (typeof v.diff === "string") body.diff = v.diff.slice(0, MAX_DIFF);
  return body;
}

/** Cards whose body is worth fetching: the open ones the owner acts on. */
const BODY_STATES = new Set(["pending", "waiting-idle", "waiting-reply", "reply-ready"]);

function parseShare(v: unknown): WorkShare | undefined {
  if (
    !isRecord(v) ||
    typeof v.id !== "string" ||
    !ID_PATTERN.test(v.id) ||
    typeof v.login !== "string" ||
    (v.kind !== "transcript" && v.kind !== "terminal") ||
    typeof v.title !== "string"
  )
    return undefined;
  return { id: v.id, login: clean(v.login), kind: v.kind, title: clean(v.title, 120) };
}

function parseViewing(v: unknown): WorkViewing | undefined {
  const share = parseShare(v);
  if (share === undefined || !isRecord(v)) return undefined;
  if ((v.state !== "live" && v.state !== "stopped") || typeof v.seq !== "number") return undefined;
  return { ...share, state: v.state, seq: v.seq };
}

function list<T>(v: unknown, parse: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: T[] = [];
  for (const item of v.slice(0, MAX_CARDS)) {
    const parsed = parse(item);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

export function parseViewingList(v: unknown): WorkViewing[] | undefined {
  return isRecord(v) ? list(v.viewing, parseViewing) : undefined;
}

export function parseSnapshot(
  v: unknown,
): Pick<WorkState, "cards" | "shares" | "viewing" | "grants" | "sent"> | undefined {
  if (!isRecord(v)) return undefined;
  const cards = list(v.cards, parseCard);
  const shares = list(v.shares, parseShare);
  const viewing = list(v.viewing, parseViewing);
  if (!cards || !shares || !viewing) return undefined;
  return { cards, shares, viewing, grants: parseGrants(v.grants), sent: parseSent(v.outgoing) };
}

const KEY_RE = /^[a-z0-9._-]+(?:\/[a-z0-9._-]+)+$/;
const ROLE_SET = new Set(["viewer", "chat", "agent-chat", "propose-edits", "live-edit"]);
const CHAT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** The contacts' grants (absent on an older laptop: none known). */
export function parseGrants(v: unknown): Record<string, WorkGrant[]> {
  const out: Record<string, WorkGrant[]> = {};
  if (!isRecord(v)) return out;
  for (const [login, raw] of Object.entries(v).slice(0, 500)) {
    if (!Array.isArray(raw)) continue;
    out[login.toLowerCase()] = raw
      .filter(
        (g): g is WorkGrant =>
          isRecord(g) &&
          typeof g.key === "string" &&
          KEY_RE.test(g.key) &&
          typeof g.name === "string" &&
          typeof g.role === "string" &&
          ROLE_SET.has(g.role),
      )
      .slice(0, 50)
      .map((g) => ({ key: g.key, name: clean(g.name, 60), role: g.role }));
  }
  return out;
}

/** What we sent (only the fields the chat chip needs). */
export function parseSent(v: unknown): WorkSent[] {
  if (!Array.isArray(v)) return [];
  const out: WorkSent[] = [];
  for (const o of v.slice(0, 200)) {
    if (!isRecord(o) || typeof o.id !== "string" || !ID_PATTERN.test(o.id)) continue;
    if (typeof o.login !== "string" || typeof o.state !== "string") continue;
    const item: WorkSent = {
      id: o.id,
      login: clean(o.login, 39).toLowerCase(),
      state: clean(o.state, 20),
      acked: o.acked === true,
    };
    if (typeof o.detail === "string") item.detail = clean(o.detail, 40);
    const chat = o.chat;
    if (
      isRecord(chat) &&
      typeof chat.conv === "string" &&
      CHAT_ID_RE.test(chat.conv) &&
      typeof chat.msg === "string" &&
      CHAT_ID_RE.test(chat.msg)
    ) {
      item.chat = { conv: chat.conv, msg: chat.msg };
    }
    out.push(item);
  }
  return out;
}

const REASON_KEY: Record<string, MessageKey> = {
  "no-role": "work.fail.no-role",
  "not-pending": "work.fail.not-pending",
  "unknown-session": "work.fail.unknown-session",
  "start-failed": "work.fail.start-failed",
  "does-not-apply": "work.fail.does-not-apply",
  "not-a-repo": "work.fail.not-a-repo",
  symlink: "work.fail.refused",
  path: "work.fail.refused",
  "git-dir": "work.fail.refused",
  binary: "work.fail.refused",
  mode: "work.fail.refused",
  malformed: "work.fail.refused",
  "too-large": "work.fail.refused",
  invisible: "work.fail.refused",
  "not-claude": "work.fail.not-claude",
  offline: "work.fail.offline",
  stale: "work.fail.stale",
  "sensitive-desktop-only": "work.sensitiveLaptop",
};

/** The i18n key for a laptop refusal code. */
export function reasonKey(reason: unknown): MessageKey {
  return (typeof reason === "string" ? REASON_KEY[reason] : undefined) ?? "work.fail.generic";
}

export function createWorkStore(deps: { client: RpcClient; appState?: AppStateLike }): WorkStore {
  const listeners = new Set<(state: WorkState) => void>();
  let state: WorkState = {
    phase: "idle",
    cards: [],
    grants: {},
    sent: [],
    shares: [],
    viewing: [],
    bodies: {},
    bodyFailed: {},
    watchText: "",
    busy: [],
  };
  /** The state each body was fetched for, by card id. */
  const bodyKeys = new Map<string, string>();
  let visible = false;
  let attached = false;
  let generation = 0;
  let watchedSeq = Number.NaN;
  let watchInFlight = false;
  let unsubscribePush: (() => void) | undefined;
  let unsubscribeViewing: (() => void) | undefined;
  let unsubscribeState: (() => void) | undefined;
  let appStateSub: { remove(): void } | undefined;

  function setState(patch: Partial<WorkState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener(state);
  }

  function applyViewing(viewing: WorkViewing[], rest: Partial<WorkState> = {}): void {
    const watching =
      state.watching !== undefined && viewing.some((v) => v.id === state.watching)
        ? state.watching
        : undefined;
    setState({ ...rest, viewing, watching, ...(watching === undefined ? { watchText: "" } : {}) });
    refreshWatch();
  }

  function applySnapshot(value: unknown): boolean {
    const parsed = parseSnapshot(value);
    if (parsed === undefined) return false;
    const ids = new Set(parsed.cards.map((c) => c.id));
    const bodies: Record<string, WorkBody> = {};
    for (const [id, body] of Object.entries(state.bodies)) if (ids.has(id)) bodies[id] = body;
    const bodyFailed: Record<string, true> = {};
    for (const id of Object.keys(state.bodyFailed)) if (ids.has(id)) bodyFailed[id] = true;
    for (const id of [...bodyKeys.keys()]) if (!ids.has(id)) bodyKeys.delete(id);
    applyViewing(parsed.viewing, {
      cards: parsed.cards,
      shares: parsed.shares,
      grants: parsed.grants,
      sent: parsed.sent,
      bodies,
      bodyFailed,
    });
    fetchBodies();
    return true;
  }

  /** Fetches the body of each open card whose state moved since its last fetch. */
  function fetchBodies(): void {
    if (!attached) return;
    const gen = generation;
    for (const card of state.cards) {
      if (!BODY_STATES.has(card.state)) continue;
      // The reply revision is part of the key: a new revision is read again.
      const key = `${card.state}:${card.hasReply === true}:${card.replyRev ?? 0}`;
      if (bodyKeys.get(card.id) === key) continue;
      bodyKeys.set(card.id, key);
      void deps.client
        .call("work:body", [{ id: card.id }], { whenNotOpen: "reject" })
        .then((result) => {
          if (!attached || gen !== generation) return;
          const body = result.ok ? parseBody(result.value, card.id) : undefined;
          if (body === undefined) {
            if (bodyKeys.get(card.id) === key) bodyKeys.delete(card.id);
            if (state.cards.some((c) => c.id === card.id)) {
              setState({ bodyFailed: { ...state.bodyFailed, [card.id]: true } });
            }
            return;
          }
          if (!state.cards.some((c) => c.id === card.id)) return;
          const { [card.id]: _cleared, ...stillFailed } = state.bodyFailed;
          setState({ bodies: { ...state.bodies, [card.id]: body }, bodyFailed: stillFailed });
        });
    }
  }

  function attach(): void {
    if (!visible || attached) return;
    attached = true;
    generation += 1;
    unsubscribePush = deps.client.onPush("work:update", (payload) => {
      if (attached) applySnapshot(payload);
    });
    deps.client.subscribe("work:update");
    unsubscribeViewing = deps.client.onPush("work:viewingUpdate", (payload) => {
      if (!attached) return;
      const viewing = parseViewingList(payload);
      if (viewing !== undefined) applyViewing(viewing);
    });
    deps.client.subscribe("work:viewingUpdate");
    unsubscribeState = deps.client.onState((s) => {
      if (s === "open") load();
    });
    load();
  }

  function detach(): void {
    if (!attached) return;
    attached = false;
    generation += 1;
    deps.client.unsubscribe("work:update");
    deps.client.unsubscribe("work:viewingUpdate");
    unsubscribePush?.();
    unsubscribeViewing?.();
    unsubscribeViewing = undefined;
    // A re-attach reads every body again.
    bodyKeys.clear();
    unsubscribeState?.();
    unsubscribePush = undefined;
    unsubscribeState = undefined;
  }

  function load(): void {
    const gen = generation;
    void deps.client.call("work:cards", [], { whenNotOpen: "reject" }).then((result) => {
      if (!attached || gen !== generation) return;
      if (!result.ok || !applySnapshot(result.value)) setState({ error: "work.err.load" });
      else setState({ phase: "ready", error: undefined });
    });
  }

  /** Re-reads the watched share's text when its seq (or state) moved. */
  function refreshWatch(): void {
    const id = state.watching;
    if (id === undefined || watchInFlight || !attached) return;
    const meta = state.viewing.find((v) => v.id === id);
    const mark = meta === undefined ? Number.NaN : meta.seq + (meta.state === "stopped" ? 0.5 : 0);
    if (mark === watchedSeq) return;
    watchedSeq = mark;
    watchInFlight = true;
    const gen = generation;
    void deps.client.call("work:viewing", [{ id }], { whenNotOpen: "reject" }).then((result) => {
      watchInFlight = false;
      if (!attached || gen !== generation || state.watching !== id) return;
      if (result.ok && Array.isArray(result.value)) {
        const item = result.value.find((v: unknown) => isRecord(v) && v.id === id) as
          | Record<string, unknown>
          | undefined;
        if (item !== undefined && typeof item.text === "string") {
          const text = cleanBlock(item.text, Number.POSITIVE_INFINITY);
          setState({ watchText: text.length > MAX_VIEW_TEXT ? text.slice(-MAX_VIEW_TEXT) : text });
        }
      }
      // A push may have advanced the seq while this read was in flight.
      refreshWatch();
    });
  }

  async function act(channel: string, id: string, input: Record<string, unknown>): Promise<void> {
    if (state.busy.includes(id)) return;
    setState({ busy: [...state.busy, id], error: undefined });
    const result = await deps.client.call(channel, [input], { whenNotOpen: "reject" });
    const v = result.ok ? result.value : undefined;
    const refused = !isRecord(v) || v.ok !== true;
    setState({
      busy: state.busy.filter((b) => b !== id),
      ...(refused ? { error: isRecord(v) ? reasonKey(v.reason) : "work.fail.generic" } : {}),
    });
    // The work:update push may be late (a reconnecting phone): read again.
    if (attached) load();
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
      watchedSeq = Number.NaN;
      setState({ phase: "idle", busy: [], watching: undefined, watchText: "" });
    },
    refresh() {
      if (attached) load();
    },
    retryBody(id) {
      if (!attached) return;
      const { [id]: _cleared, ...rest } = state.bodyFailed;
      setState({ bodyFailed: rest });
      bodyKeys.delete(id);
      fetchBodies();
    },
    approve: (id, how) => act("work:approve", id, { id, ...(how ?? {}) }),
    reject: (id) => act("work:reject", id, { id }),
    sendReply(id) {
      const card = state.cards.find((c) => c.id === id);
      const rev = state.bodies[id]?.replyRev;
      // Only the revision the owner is looking at goes out.
      if (card?.replyRev === undefined || rev !== card.replyRev) {
        setState({ error: "work.fail.stale" });
        return Promise.resolve();
      }
      return act("work:sendReply", id, { id, rev });
    },
    refreshReply: (id) => act("work:refreshReply", id, { id }),
    stopShare: (id) => act("work:shareStop", id, { id }),
    watch(id) {
      watchedSeq = Number.NaN;
      setState({ watching: id, watchText: "" });
      refreshWatch();
    },
  };
}
