// My presence status (beta 2, design/collab/beta2/statuses.html): the one I chose (Available,
// Busy, Do not disturb, Be right back, Appear away, Appear offline, Out of office), an optional
// status message with "clear after", and what contacts are shown, which can differ from the
// choice: Away after 10 minutes idle (only from Available) and "In a call" while a call is
// connected. Only the choice is stored; what is shown is computed (`shownStatus`).
//
// Do not disturb is the existing call preference ("dnd", collab-calls.ts): that preference is the
// one source of truth for the DND bit, so the Settings switch, call:setDnd from a phone and this
// status all agree, and calls keep declining exactly as before.
//
// Contacts receive `{ t: "status", ... }` on the ctl label (collab-peer.ts), never the automatic
// reply text. What a contact sends is untrusted: `parseStatusFrame` is strict and size-capped.
import { normalizeLogin } from "@jarvis/core";
import type { CollabStore } from "@jarvis/platform";
import { DND_PREF } from "./collab-calls.js";
import { DISPLAY_CONTROLS } from "./rooms-api.js";

export const CHOSEN_STATUSES = [
  "available",
  "busy",
  "dnd",
  "brb",
  "away",
  "offline",
  "ooo",
] as const;
export type ChosenStatus = (typeof CHOSEN_STATUSES)[number];
/** What a contact is shown: a chosen status, or "in-call" (derived, never stored). */
export type ShownStatus = ChosenStatus | "in-call";
export const SHOWN_STATUSES: readonly ShownStatus[] = [...CHOSEN_STATUSES, "in-call"];

export type StatusMessage = { emoji?: string; text: string };

/** Status message text, in characters (code points). */
export const STATUS_TEXT_MAX = 100;
/** The emoji slot, in UTF-16 units: one emoji, flags and skin tones included. */
export const STATUS_EMOJI_MAX = 16;
export const AUTO_REPLY_MAX = 500;
/** Idle this long with Available chosen: shown as Away. */
export const IDLE_AWAY_MS = 10 * 60_000;
/** An idle report older than this is ignored (the app went away): not idle. */
export const ACTIVITY_STALE_MS = 2 * 60_000;
/** "Clear after" may be at most this far ahead. */
export const UNTIL_MAX_AHEAD_MS = 366 * 86_400_000;
/** A received status frame larger than this is ignored. */
export const STATUS_FRAME_MAX_BYTES = 1024;
/** Starts every automatic reply, so the other side never answers one with its own. */
export const AUTO_REPLY_PREFIX = "[Automatic reply] ";
/** People already answered in one out-of-office period, at most. */
export const REPLIED_MAX = 1000;
const CHECK_MS = 30_000;
export const STATUS_PREF = "status";
export const REPLIED_PREF = "status:replied";

/** What is stored (call_prefs "status"). */
export type MyStatus = {
  status: ChosenStatus;
  message?: StatusMessage;
  /** When status and message clear (back to Available). For Out of office: its end. */
  until?: number;
  /** Out of office only: sent once per person who messages me during this period. */
  autoReply?: string;
  /** When this status was chosen: an out-of-office period starts here. */
  since: number;
};

export type StatusView = {
  chosen: ChosenStatus;
  shown: ShownStatus;
  /** Why `shown` differs from `chosen`. */
  auto?: "idle" | "call";
  message?: StatusMessage;
  until?: number;
  autoReply?: string;
};

/** What a contact told us (validated), and what we tell them. */
export type ContactStatus = { status: ShownStatus; message?: StatusMessage; until?: number };
/** `status:update` and `status:get`. */
export type StatusPush = { mine: StatusView; contacts: Record<string, ContactStatus> };

export type SetStatusInput = {
  status: ChosenStatus;
  /** null clears; absent keeps. */
  message?: StatusMessage | null;
  until?: number | null;
  autoReply?: string | null;
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isChosen = (v: unknown): v is ChosenStatus =>
  typeof v === "string" && (CHOSEN_STATUSES as readonly string[]).includes(v);
const isShown = (v: unknown): v is ShownStatus =>
  typeof v === "string" && (SHOWN_STATUSES as readonly string[]).includes(v);
const clean = (s: string): string => s.replace(DISPLAY_CONTROLS, "").trim();
const chars = (s: string): number => [...s].length;

/** A status message from anywhere (input, store or a contact): cleaned and capped, or undefined
 *  when it is malformed or too long. An empty one is "no message" (null). */
export function cleanMessage(v: unknown): StatusMessage | null | undefined {
  if (!isObject(v)) return undefined;
  const keys = Object.keys(v).sort().join(",");
  if (keys !== "text" && keys !== "emoji,text") return undefined;
  const { text, emoji } = v;
  if (typeof text !== "string" || text.length > STATUS_TEXT_MAX * 4) return undefined;
  if (emoji !== undefined && (typeof emoji !== "string" || emoji.length > STATUS_EMOJI_MAX)) {
    return undefined;
  }
  const t = clean(text);
  if (chars(t) > STATUS_TEXT_MAX) return undefined;
  const e = typeof emoji === "string" ? clean(emoji) : "";
  // An emoji slot holds no letters or digits (it is not a second text field).
  if (/[\p{L}\p{N}]/u.test(e)) return undefined;
  if (t === "" && e === "") return null;
  return { ...(e === "" ? {} : { emoji: e }), text: t };
}

/** Strict: a `status` ctl frame from a contact, or undefined. Appear offline carries nothing. */
export function parseStatusFrame(j: Record<string, unknown>): ContactStatus | undefined {
  if (j["t"] !== "status") return undefined;
  if (Buffer.byteLength(JSON.stringify(j), "utf8") > STATUS_FRAME_MAX_BYTES) return undefined;
  const keys = Object.keys(j).sort().join(",");
  if (
    keys !== "status,t" &&
    keys !== "message,status,t" &&
    keys !== "status,t,until" &&
    keys !== "message,status,t,until"
  ) {
    return undefined;
  }
  const { status, message, until } = j;
  if (!isShown(status)) return undefined;
  if (status === "offline" && keys !== "status,t") return undefined;
  if (
    until !== undefined &&
    (typeof until !== "number" || !Number.isSafeInteger(until) || until <= 0)
  ) {
    return undefined;
  }
  let msg: StatusMessage | undefined;
  if (message !== undefined) {
    const m = cleanMessage(message);
    if (m === undefined) return undefined;
    if (m !== null) msg = m;
  }
  return {
    status,
    ...(msg === undefined ? {} : { message: msg }),
    ...(typeof until === "number" ? { until } : {}),
  };
}

/** The status shown for a stored choice. Appear offline, Do not disturb and Out of office are
 *  never overridden; a connected call shows "In a call" over the others; idle turns only
 *  Available into Away. */
export function shownStatus(
  chosen: ChosenStatus,
  ctx: { idle: boolean; inCall: boolean },
): { shown: ShownStatus; auto?: "idle" | "call" } {
  if (chosen === "offline" || chosen === "dnd" || chosen === "ooo") return { shown: chosen };
  if (ctx.inCall) return { shown: "in-call", auto: "call" };
  if (chosen === "available" && ctx.idle) return { shown: "away", auto: "idle" };
  return { shown: chosen };
}

/** What contacts receive for a view: Appear offline sends the bare status, nothing else. */
export function wireOf(view: StatusView): ContactStatus {
  if (view.shown === "offline") return { status: "offline" };
  return {
    status: view.shown,
    ...(view.message === undefined ? {} : { message: view.message }),
    ...(view.until === undefined ? {} : { until: view.until }),
  };
}

/** Parses the stored record; anything unreadable is Available. */
export function readStored(raw: string | undefined): MyStatus {
  const fallback: MyStatus = { status: "available", since: 0 };
  if (raw === undefined) return fallback;
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (!isObject(j) || !isChosen(j["status"])) return fallback;
  const since = typeof j["since"] === "number" && Number.isFinite(j["since"]) ? j["since"] : 0;
  const message = j["message"] === undefined ? undefined : cleanMessage(j["message"]);
  const until = j["until"];
  const autoReply = j["autoReply"];
  return {
    status: j["status"],
    since,
    ...(message ? { message } : {}),
    ...(typeof until === "number" && Number.isFinite(until) ? { until } : {}),
    ...(typeof autoReply === "string" && autoReply !== "" && j["status"] === "ooo"
      ? { autoReply: autoReply.slice(0, AUTO_REPLY_MAX) }
      : {}),
  };
}

export type SetResult = { ok: true; status: MyStatus } | { ok: false; error: string };

/** Applies a request to the current record. Validates everything: the renderer is not trusted
 *  with sizes either. */
export function applySet(current: MyStatus, input: unknown, now: number): SetResult {
  if (!isObject(input)) return { ok: false, error: "malformed" };
  for (const k of Object.keys(input)) {
    if (k !== "status" && k !== "message" && k !== "until" && k !== "autoReply") {
      return { ok: false, error: "malformed" };
    }
  }
  const { status, message, until, autoReply } = input;
  if (!isChosen(status)) return { ok: false, error: "bad-status" };
  let nextMessage = current.message;
  if (message === null) nextMessage = undefined;
  else if (message !== undefined) {
    const m = cleanMessage(message);
    if (m === undefined) return { ok: false, error: "bad-message" };
    nextMessage = m ?? undefined;
  }
  let nextUntil = current.until;
  if (until === null) nextUntil = undefined;
  else if (until !== undefined) {
    if (typeof until !== "number" || !Number.isSafeInteger(until)) {
      return { ok: false, error: "bad-until" };
    }
    if (until <= now || until > now + UNTIL_MAX_AHEAD_MS) return { ok: false, error: "bad-until" };
    nextUntil = until;
  }
  let nextReply = status === "ooo" ? current.autoReply : undefined;
  if (autoReply === null) nextReply = undefined;
  else if (autoReply !== undefined) {
    if (typeof autoReply !== "string" || autoReply.length > AUTO_REPLY_MAX * 4) {
      return { ok: false, error: "bad-reply" };
    }
    const r = clean(autoReply.replace(/\s+/g, " "));
    if (chars(r) > AUTO_REPLY_MAX) return { ok: false, error: "bad-reply" };
    nextReply = status === "ooo" && r !== "" ? r : undefined;
  }
  // The same status chosen again keeps its period (an out-of-office edit is not a new absence).
  const since = status === current.status ? current.since : now;
  return {
    ok: true,
    status: {
      status,
      since,
      ...(nextMessage === undefined ? {} : { message: nextMessage }),
      ...(nextUntil === undefined ? {} : { until: nextUntil }),
      ...(nextReply === undefined ? {} : { autoReply: nextReply }),
    },
  };
}

export const isAutoReply = (text: string): boolean => text.startsWith(AUTO_REPLY_PREFIX);

type StatusTimers = {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
};

export type StatusServiceDeps = {
  store: Pick<
    CollabStore,
    "callPref" | "setCallPref" | "contact" | "conversation" | "chatMessages"
  >;
  now(): number;
  /** The signed-in login; undefined while signed out. */
  self(): string | undefined;
  /** A call is connected now. */
  inCall(): boolean;
  /** What contacts told us (collab-peer), for the ones shown online. */
  contactStatuses(): Record<string, ContactStatus>;
  /** What contacts see of us changed: send it to the connected ones. */
  broadcast(): void;
  push(update: StatusPush): void;
  /** Sends a 1:1 chat message (the automatic reply). */
  sendChat(login: string, text: string): Promise<unknown>;
  timers?: StatusTimers;
  log?(line: string): void;
};

export type StatusService = {
  get(): StatusPush;
  /** Validated; throws on a bad request. */
  set(input: unknown): StatusPush;
  /** Back to Available, no message. */
  reset(): StatusPush;
  /** The desktop app's idle report: `{ idleMs }` (Electron powerMonitor). */
  activity(input: unknown): void;
  /** Something status depends on changed (a call, the DND switch, a contact's status). */
  refresh(): void;
  /** What contacts are told now. */
  wire(): ContactStatus;
  /** Notifications other than calls stay quiet (Busy, Do not disturb). */
  quiet(): boolean;
  /** A chat conversation changed (chat:update `{conv}`): maybe the automatic reply. */
  chatChanged(conv: string): void;
  stop(): void;
};

export function createStatusService(deps: StatusServiceDeps): StatusService {
  const { store } = deps;
  const log = deps.log ?? (() => undefined);
  const timers: StatusTimers = deps.timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  };
  let idleReport: { idle: boolean; at: number } | undefined;
  let lastWire = "";
  let lastPush = "";
  let expiryTimer: unknown;
  let expiryAt: number | undefined;
  let stopped = false;
  const check = timers.setInterval(() => refresh(), CHECK_MS);
  (check as { unref?: () => void } | undefined)?.unref?.();

  const save = (s: MyStatus): void => {
    store.setCallPref(STATUS_PREF, JSON.stringify(s));
    const dnd = s.status === "dnd" ? "1" : "0";
    if ((store.callPref(DND_PREF) === "1" ? "1" : "0") !== dnd) store.setCallPref(DND_PREF, dnd);
  };

  /** The stored choice, with the DND preference applied and an expired one reset. */
  function load(): MyStatus {
    let s = readStored(store.callPref(STATUS_PREF));
    const dnd = store.callPref(DND_PREF) === "1";
    if (dnd && s.status !== "dnd") s = { ...s, status: "dnd", since: deps.now() };
    else if (!dnd && s.status === "dnd") s = { status: "available", since: deps.now() };
    if (s.until !== undefined && s.until <= deps.now()) {
      s = { status: "available", since: deps.now() };
      save(s);
    }
    return s;
  }

  const idle = (): boolean =>
    idleReport?.idle === true && deps.now() - idleReport.at < ACTIVITY_STALE_MS;

  function view(): StatusView {
    const s = load();
    let inCall = false;
    try {
      inCall = deps.inCall();
    } catch {
      inCall = false;
    }
    const { shown, auto } = shownStatus(s.status, { idle: idle(), inCall });
    return {
      chosen: s.status,
      shown,
      ...(auto === undefined ? {} : { auto }),
      ...(s.message === undefined ? {} : { message: s.message }),
      ...(s.until === undefined ? {} : { until: s.until }),
      ...(s.autoReply === undefined ? {} : { autoReply: s.autoReply }),
    };
  }

  function contacts(): Record<string, ContactStatus> {
    try {
      return deps.contactStatuses();
    } catch {
      return {};
    }
  }

  const snapshot = (): StatusPush => ({ mine: view(), contacts: contacts() });

  function armExpiry(until: number | undefined): void {
    if (until === expiryAt) return;
    if (expiryTimer !== undefined) timers.clearTimeout(expiryTimer);
    expiryTimer = undefined;
    expiryAt = until;
    if (until === undefined || stopped) return;
    const ms = Math.min(Math.max(until - deps.now(), 0) + 50, 2 ** 31 - 1);
    expiryTimer = timers.setTimeout(() => {
      expiryTimer = undefined;
      expiryAt = undefined;
      refresh();
    }, ms);
    (expiryTimer as { unref?: () => void } | undefined)?.unref?.();
  }

  function refresh(): void {
    if (stopped) return;
    const snap = snapshot();
    armExpiry(snap.mine.until);
    const w = JSON.stringify(wireOf(snap.mine));
    if (w !== lastWire) {
      lastWire = w;
      try {
        deps.broadcast();
      } catch (e) {
        log(`status broadcast: ${String(e)}`);
      }
    }
    const p = JSON.stringify(snap);
    if (p === lastPush) return;
    lastPush = p;
    deps.push(snap);
  }

  function repliedSet(since: number): Set<string> {
    const raw = store.callPref(REPLIED_PREF);
    if (raw === undefined) return new Set();
    try {
      const j = JSON.parse(raw) as { since?: unknown; logins?: unknown };
      if (j.since !== since || !Array.isArray(j.logins)) return new Set();
      return new Set(j.logins.filter((l): l is string => typeof l === "string"));
    } catch {
      return new Set();
    }
  }

  return {
    get: () => {
      const snap = snapshot();
      armExpiry(snap.mine.until);
      return snap;
    },
    set(input) {
      const r = applySet(load(), input, deps.now());
      if (!r.ok) throw new Error(`Invalid status: ${r.error}`);
      save(r.status);
      refresh();
      return snapshot();
    },
    reset() {
      save({ status: "available", since: deps.now() });
      refresh();
      return snapshot();
    },
    activity(input) {
      if (!isObject(input)) return;
      const ms = input["idleMs"];
      if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return;
      idleReport = { idle: ms >= IDLE_AWAY_MS, at: deps.now() };
      refresh();
    },
    refresh,
    wire: () => wireOf(view()),
    // Busy and Do not disturb (whose Settings copy already promised "Messages still arrive
    // quietly"); calls are decided elsewhere (Busy rings, DND declines).
    quiet: () => {
      const st = load().status;
      return st === "busy" || st === "dnd";
    },
    chatChanged(conv) {
      const s = load();
      if (s.status !== "ooo" || s.autoReply === undefined) return;
      const selfLogin = deps.self();
      if (selfLogin === undefined) return;
      const self = normalizeLogin(selfLogin);
      const c = store.conversation(conv);
      if (c === undefined || c.kind !== "direct") return;
      const other = c.members.find((m) => m !== self);
      if (other === undefined) return;
      // Contacts only: never a stranger, a pending or a blocked one.
      if (store.contact(other)?.state !== "active") return;
      const replied = repliedSet(s.since);
      if (replied.has(other)) return;
      const asked = store
        .chatMessages(conv, 20)
        .some((m) => m.sender === other && m.receivedAt >= s.since && !isAutoReply(m.text));
      if (!asked) return;
      // Stored before sending: a second push while the send is in flight finds it.
      replied.add(other);
      const logins = [...replied].slice(-REPLIED_MAX);
      store.setCallPref(REPLIED_PREF, JSON.stringify({ since: s.since, logins }));
      void deps
        .sendChat(other, `${AUTO_REPLY_PREFIX}${s.autoReply}`)
        .catch((e: unknown) => log(`status auto-reply: ${String(e)}`));
    },
    stop() {
      stopped = true;
      timers.clearInterval(check);
      if (expiryTimer !== undefined) timers.clearTimeout(expiryTimer);
      expiryTimer = undefined;
    },
  };
}
