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

import type { MessageKey } from "./i18n";
import type { AppStateLike } from "./collab-store";
import { clean } from "./collab-store";
import type { RpcClient } from "./rpc-client";

export type WorkCardState =
  | "pending"
  | "waiting-reply"
  | "reply-ready"
  | "applying"
  | "sent"
  | "rejected"
  | "applied"
  | "failed"
  | "expired";

export type WorkCard = {
  id: string;
  kind: "agent-msg" | "edit";
  login: string;
  projectName: string;
  state: WorkCardState;
  at: number;
  text?: string;
  reply?: string;
  title?: string;
  diff?: string;
  paths?: string[];
  detail?: string;
};

export type WorkShare = {
  id: string;
  login: string;
  kind: "transcript" | "terminal";
  title: string;
};

export type WorkViewing = WorkShare & { state: "live" | "stopped"; seq: number };

export type WorkState = {
  phase: "idle" | "loading" | "ready";
  cards: WorkCard[];
  /** Shares this owner gives. */
  shares: WorkShare[];
  /** Shares contacts give this owner. */
  viewing: WorkViewing[];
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
  approve(id: string): Promise<void>;
  reject(id: string): Promise<void>;
  sendReply(id: string): Promise<void>;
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

const DROP_PATTERN = /[\u{061C}\u{200B}-\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2069}\u{FEFF}]/gu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: deliberately matches control code points to strip them.
const CONTROL_PATTERN = /[\x00-\x08\x0B-\x1F\x7F-\x9F]/g;

/** Multi-line display text: bidi/invisible marks and control characters other
 *  than newline and tab dropped, capped (keeping the head). */
export function cleanBlock(raw: string, max: number): string {
  const text = raw.replace(DROP_PATTERN, "").replace(CONTROL_PATTERN, "");
  return text.length > max ? text.slice(0, max) : text;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

const CARD_STATES = new Set<string>([
  "pending",
  "waiting-reply",
  "reply-ready",
  "applying",
  "sent",
  "rejected",
  "applied",
  "failed",
  "expired",
]);
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const optBlock = (v: unknown, max: number): string | undefined =>
  typeof v === "string" ? cleanBlock(v, max) : undefined;

export function parseCard(v: unknown): WorkCard | undefined {
  if (
    !isRecord(v) ||
    typeof v.id !== "string" ||
    !ID_PATTERN.test(v.id) ||
    (v.kind !== "agent-msg" && v.kind !== "edit") ||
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
  const text = optBlock(v.text, MAX_TEXT);
  const reply = optBlock(v.reply, MAX_TEXT);
  const diff = optBlock(v.diff, MAX_DIFF);
  const detail = optBlock(v.detail, 500);
  if (text !== undefined) card.text = text;
  if (reply !== undefined) card.reply = reply;
  if (diff !== undefined) card.diff = diff;
  if (detail !== undefined) card.detail = detail;
  if (typeof v.title === "string") card.title = clean(v.title, 120);
  if (Array.isArray(v.paths))
    card.paths = v.paths
      .filter((p): p is string => typeof p === "string")
      .slice(0, MAX_PATHS)
      .map((p) => clean(p, 300));
  return card;
}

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

export function parseSnapshot(
  v: unknown,
): Pick<WorkState, "cards" | "shares" | "viewing"> | undefined {
  if (!isRecord(v)) return undefined;
  const cards = list(v.cards, parseCard);
  const shares = list(v.shares, parseShare);
  const viewing = list(v.viewing, parseViewing);
  if (!cards || !shares || !viewing) return undefined;
  return { cards, shares, viewing };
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
  offline: "work.fail.offline",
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
    shares: [],
    viewing: [],
    watchText: "",
    busy: [],
  };
  let visible = false;
  let attached = false;
  let generation = 0;
  let watchedSeq = Number.NaN;
  let watchInFlight = false;
  let unsubscribePush: (() => void) | undefined;
  let unsubscribeState: (() => void) | undefined;
  let appStateSub: { remove(): void } | undefined;

  function setState(patch: Partial<WorkState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener(state);
  }

  function applySnapshot(value: unknown): boolean {
    const parsed = parseSnapshot(value);
    if (parsed === undefined) return false;
    const watching =
      state.watching !== undefined && parsed.viewing.some((v) => v.id === state.watching)
        ? state.watching
        : undefined;
    setState({ ...parsed, watching, ...(watching === undefined ? { watchText: "" } : {}) });
    refreshWatch();
    return true;
  }

  function attach(): void {
    if (!visible || attached) return;
    attached = true;
    generation += 1;
    unsubscribePush = deps.client.onPush("work:update", (payload) => {
      if (attached) applySnapshot(payload);
    });
    deps.client.subscribe("work:update");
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
    unsubscribePush?.();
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
    approve: (id) => act("work:approve", id, { id }),
    reject: (id) => act("work:reject", id, { id }),
    sendReply: (id) => act("work:sendReply", id, { id }),
    stopShare: (id) => act("work:shareStop", id, { id }),
    watch(id) {
      watchedSeq = Number.NaN;
      setState({ watching: id, watchText: "" });
      refreshWatch();
    },
  };
}
