// M10 Task 3: the push decision, the notifier and its notification kinds
// (the five generic ones, Reviews' three review-* kinds and the Tailscale
// join alert). This is the
// one place that decides what text is allowed to leave the laptop as a push
// notification — every string comes from messages.ts's `pushTitle`/
// `pushBody`, whose only interpolated values are the project name and a
// review push's PR (its repo only when `includeProjectNames` is true; its
// number always). Never a session summary, a comment, a command line, a
// path, a device name or a token.
//
// `shouldNotify` and `buildPushMessage` are pure — an injected clock, no
// timers, no I/O — so the coalescing and payload-shape rules are testable
// without a fake session manager at all. `createNotifier` is the only
// stateful piece: it watches `SessionManager`/`onTurn` for the events that
// can trigger a push, and owns exactly the timers behind the
// "waiting for you" quiet-period heuristic.
import { looksLikePrompt, PROMPT_TAIL_CHARS } from "@jarvis/core";
import type { PrKey, ReviewNotifyKind, Session, SessionManager, Turn } from "@jarvis/core";
import type { ExpoPushMessage } from "@jarvis/remote";
import { PUSH_TTL_SECONDS } from "@jarvis/remote";
import { isPrKey, MAX_PUSH_PROJECT_CHARS } from "@jarvis/wire";
import type { PushKind } from "@jarvis/wire";
import { MESSAGES } from "./messages.js";

/** How long a session's output must stay quiet, with a prompt-looking tail,
 *  before "session-waiting" fires. */
export const WAITING_QUIET_MS = 5_000;
/** The coalescing window: a repeat of the same (device, kind, key) push is
 *  suppressed inside this window (ruling: `shouldNotify` behaviour rule 2). */
export const NOTIFY_COALESCE_MS = 60_000;
/** The coalescing map's size cap — oldest entries evicted first. */
export const NOTIFY_STATE_MAX = 512;

export type NotifyEvent =
  | {
      kind: "session-done" | "session-failed" | "session-waiting";
      sessionId: string;
      project: string | null;
      /** An agent the user typed into a pane: it has no session to open. */
      paneKey?: string;
    }
  | { kind: "command-finished"; paneKey: string; seconds: number; ok: boolean }
  | { kind: "reply"; replyTo: string }
  // Reviews (review-service.ts's onNotify): only the PR's own key — never
  // a comment's author or text.
  | ReviewNotifyEvent
  // A device joined over Tailscale. Carries nothing: the push never names it.
  | { kind: "device-joined" };

export type ReviewNotifyEvent = {
  kind: ReviewNotifyKind;
  /** A digest for quiet hours carries none. */
  pr?: PrKey;
  /** review-digest only: how many updates it stands for. */
  count?: number;
};

/** Every kind a review push can have. */
export const REVIEW_PUSH_KINDS: readonly ReviewNotifyKind[] = [
  "review-comment",
  "review-queued",
  "review-requested",
  "review-ci-failed",
  "review-approved",
  "review-conflict",
  "review-stale",
  "review-digest",
];

export type PushTarget = {
  deviceId: string;
  token: string;
  platform: "ios" | "android";
  language: "ar" | "en";
  /** Which service carries this phone's pushes: Expo's, or the user's own Firebase project. */
  service: "expo" | "fcm";
};

export type NotifyContext = {
  enabled: boolean;
  includeProjectNames: boolean;
  focused: boolean;
  targets: readonly PushTarget[];
  watching(channel: string, key?: string): ReadonlySet<string>;
};

export type NotifyState = { lastSent: ReadonlyMap<string, number> };
export const INITIAL_NOTIFY_STATE: NotifyState = { lastSent: new Map() };

/** `relevantChannels`' key for coalescing: the value a device's activity on
 *  the event's own channel(s) is checked against — a session id, a pane
 *  key, or "" for a reply (which has no per-target key of its own). */
function eventKeyOf(event: NotifyEvent): string {
  switch (event.kind) {
    case "session-done":
    case "session-failed":
    case "session-waiting":
      return event.paneKey ?? event.sessionId;
    case "command-finished":
      return event.paneKey;
    case "reply":
    case "device-joined":
      return "";
    case "review-comment":
    case "review-queued":
    case "review-requested":
    case "review-ci-failed":
    case "review-approved":
    case "review-conflict":
    case "review-stale":
    case "review-digest":
      return event.pr ?? "";
  }
}

/** A security alert: what the login lockout notices are on the desktop, so
 *  neither a focused window nor an earlier alert holds it back. */
function isSecurityAlert(event: NotifyEvent): boolean {
  return event.kind === "device-joined";
}

/** The project name an event carries, or `null` for the two kinds that
 *  never have one. Truncation/gating on `includeProjectNames` happens in
 *  `buildPushMessage`, not here. */
function projectOf(event: NotifyEvent): string | null {
  switch (event.kind) {
    case "session-done":
    case "session-failed":
    case "session-waiting":
      return event.project;
    case "command-finished":
    case "reply":
    case "review-comment":
    case "review-queued":
    case "review-requested":
    case "review-ci-failed":
    case "review-approved":
    case "review-conflict":
    case "review-stale":
    case "review-digest":
    case "device-joined":
      return null;
  }
}

/** `command-finished`'s own detail — never the command that ran, only a
 *  duration (rounded to minutes downstream, in messages.ts) and a boolean. */
function detailOf(event: NotifyEvent): { ok: boolean; seconds: number } | undefined {
  return event.kind === "command-finished" ? { ok: event.ok, seconds: event.seconds } : undefined;
}

function sessionIdOf(event: NotifyEvent): string | undefined {
  switch (event.kind) {
    case "session-done":
    case "session-failed":
    case "session-waiting":
      return event.paneKey === undefined ? event.sessionId : undefined;
    case "command-finished":
    case "reply":
    case "review-comment":
    case "review-queued":
    case "review-requested":
    case "review-ci-failed":
    case "review-approved":
    case "review-conflict":
    case "review-stale":
    case "review-digest":
    case "device-joined":
      return undefined;
  }
}

/** The channels a device must be actively watching for this event to be
 *  suppressed instead of pushed — behaviour rule 1. */
export function relevantChannels(event: NotifyEvent): { channel: string; key?: string }[] {
  switch (event.kind) {
    case "session-done":
    case "session-failed":
    case "session-waiting":
      return event.paneKey === undefined
        ? [{ channel: "session:output", key: event.sessionId }, { channel: "sessions:update" }]
        : [
            { channel: "terminal:data", key: event.paneKey },
            { channel: "terminal:attentionChanged" },
          ];
    case "command-finished":
      return [{ channel: "terminal:data", key: event.paneKey }];
    case "reply":
      return [{ channel: "turn:new" }];
    // A phone with the Reviews list or a thread open already sees it.
    case "review-comment":
    case "review-queued":
    case "review-requested":
    case "review-ci-failed":
    case "review-approved":
    case "review-conflict":
    case "review-stale":
    case "review-digest":
      return [{ channel: "reviews:changed" }];
    case "device-joined":
      return [];
  }
}

function watchingDevicesFor(context: NotifyContext, event: NotifyEvent): Set<string> {
  const result = new Set<string>();
  for (const { channel, key } of relevantChannels(event)) {
    for (const deviceId of context.watching(channel, key)) result.add(deviceId);
  }
  return result;
}

/**
 * The pure push decision (behaviour rule 2): nothing when `!enabled` or
 * `focused`; per target, nothing when that device is watching a relevant
 * channel or was already sent this exact (device, kind, key) within
 * NOTIFY_COALESCE_MS. A security alert follows only `enabled`. Never mutates
 * `state` or `context` — every returned state is a fresh value, capped at
 * NOTIFY_STATE_MAX entries (oldest by recorded time evicted first).
 */
export function shouldNotify(
  state: NotifyState,
  context: NotifyContext,
  event: NotifyEvent,
  now: number,
): { targets: PushTarget[]; state: NotifyState } {
  if (!context.enabled) return { targets: [], state };
  if (isSecurityAlert(event)) return { targets: [...context.targets], state };
  if (context.focused) return { targets: [], state };

  const watchingDevices = watchingDevicesFor(context, event);
  const key = eventKeyOf(event);
  const targets: PushTarget[] = [];
  const nextEntries = new Map(state.lastSent);
  let grew = false;

  for (const target of context.targets) {
    if (watchingDevices.has(target.deviceId)) continue;
    const stateKey = `${target.deviceId}\u0000${event.kind}\u0000${key}`;
    const last = nextEntries.get(stateKey);
    if (last !== undefined && last > now - NOTIFY_COALESCE_MS) continue;
    targets.push(target);
    nextEntries.set(stateKey, now);
    grew = true;
  }

  if (!grew) return { targets, state };

  let finalEntries = nextEntries;
  if (finalEntries.size > NOTIFY_STATE_MAX) {
    const sortedOldestFirst = [...finalEntries.entries()].sort((a, b) => a[1] - b[1]);
    finalEntries = new Map(sortedOldestFirst.slice(sortedOldestFirst.length - NOTIFY_STATE_MAX));
  }

  return { targets, state: { lastSent: finalEntries } };
}

/**
 * The payload for one target — behaviour rule 3. `project` reaches the
 * message only when `includeProjectNames` is true and the event carries
 * one, truncated to MAX_PUSH_PROJECT_CHARS; `data` never carries anything
 * else beyond `kind`, the target's own `device` id (a phone holding many
 * machines finds which one sent this by it; an old phone drops the key), a
 * validated `sessionId` (session-* kinds only), that same `project`, and a
 * review's `pr` under the same switch.
 */
export function buildPushMessage(
  target: PushTarget,
  event: NotifyEvent,
  includeProjectNames: boolean,
): ExpoPushMessage {
  const rawProject = projectOf(event);
  const project =
    includeProjectNames && rawProject ? rawProject.slice(0, MAX_PUSH_PROJECT_CHARS) : undefined;
  const detail = detailOf(event);
  const sessionId = sessionIdOf(event);
  const pr = prOf(event);
  // The body names the PR number always, its `owner/name` only under the
  // same includeProjectNames switch that gates a project name — the repo
  // is the same kind of "what am I working on" detail.
  const hash = pr === undefined ? -1 : pr.lastIndexOf("#");
  const prLabel =
    pr === undefined
      ? undefined
      : {
          number: Number(pr.slice(hash + 1)),
          ...(includeProjectNames ? { repo: pr.slice(0, hash) } : {}),
        };

  const data: Record<string, string> = { kind: event.kind, device: target.deviceId };
  if (sessionId !== undefined) data.sessionId = sessionId;
  if ("paneKey" in event && event.kind === "session-waiting" && event.paneKey !== undefined) {
    data.pane = event.paneKey;
  }
  if (project !== undefined) data.project = project;
  // Gated exactly like `project`: `owner/name` is a repo name, and with
  // project names off it must not reach Expo/APNs/FCM at all. Without it
  // the phone opens the Reviews list instead of the PR's thread.
  if (pr !== undefined && includeProjectNames) data.pr = pr;

  return {
    to: target.token,
    title: MESSAGES.pushTitle(target.language),
    body: MESSAGES.pushBody(
      event.kind,
      project,
      target.language,
      detail,
      prLabel,
      event.kind === "review-digest" ? event.count : undefined,
    ),
    data,
    sound: "default",
    priority: "high",
    channelId: "jarvis",
    ttl: PUSH_TTL_SECONDS,
  };
}

export type NotifierDeps = {
  /** An agent session is waiting at a question, whether or not any push goes out. */
  asking?(project: string | null, account: string | undefined): void;
  sessions: Pick<SessionManager, "onChange" | "onOutput" | "get" | "log" | "list">;
  onTurn(cb: (turn: Turn) => void): () => void;
  context(): NotifyContext;
  send(messages: ExpoPushMessage[]): void;
  /** M12 Task 3, rule 7: called with the same device ids `send` is about to
   *  reach — never a token, a title, a body or a project. */
  audit(entries: readonly { deviceId: string; kind: PushKind }[]): void;
  now(): number;
  timers: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
  log(line: string): void;
};

export type Notifier = {
  commandFinished(paneKey: string, seconds: number, ok: boolean): void;
  /** An agent in a pane asks a question; `label` is its project and account. */
  paneWaiting(paneKey: string, label: string): void;
  /** Reviews: review-service.ts's onNotify, routed here by compose.ts. */
  review(event: ReviewNotifyEvent): void;
  /** A device joined over Tailscale: remote-access.ts's onDeviceJoined. */
  deviceJoined(): void;
  dispose(): void;
};

/** A review event's validated PR key, or undefined for every other kind
 *  (and for a key that fails @jarvis/wire's own `isPrKey` — a push never
 *  carries a `pr` the phone would refuse). */
function prOf(event: NotifyEvent): PrKey | undefined {
  switch (event.kind) {
    case "review-comment":
    case "review-queued":
    case "review-requested":
    case "review-ci-failed":
    case "review-approved":
    case "review-conflict":
    case "review-stale":
    case "review-digest":
      return event.pr !== undefined && isPrKey(event.pr) ? event.pr : undefined;
    default:
      return undefined;
  }
}

/** Logging's `suppressed=` word (behaviour rule 6) — counts and category
 *  only, never a reason that could carry a project name or similar. */
function suppressReason(
  context: NotifyContext,
  event: NotifyEvent,
  sentTargets: readonly PushTarget[],
): "off" | "focused" | "watching" | "coalesced" | "none" {
  if (!context.enabled) return "off";
  if (isSecurityAlert(event)) return "none";
  if (context.focused) return "focused";
  if (sentTargets.length > 0) return "none";
  if (context.targets.length === 0) return "none";
  const watchingDevices = watchingDevicesFor(context, event);
  const allWatching = context.targets.every((target) => watchingDevices.has(target.deviceId));
  return allWatching ? "watching" : "coalesced";
}

/**
 * Wires SessionManager/onTurn/commandFinished into `shouldNotify` +
 * `buildPushMessage` + `deps.send` (behaviour rules 4-7). Every timer this
 * function arms goes through `deps.timers`, so `dispose()` — and a
 * session's own end — can clear it without a real clock.
 */
export function createNotifier(deps: NotifierDeps): Notifier {
  const { sessions, onTurn, context, send, audit, now, timers, log } = deps;

  let state: NotifyState = INITIAL_NOTIFY_STATE;
  let disposed = false;

  // Previous session-list snapshot, by id, for diffing state transitions on
  // the next onChange call. Seeded from the live list at creation — not
  // left empty — so a session already "running" before this notifier
  // existed (e.g. one still in flight from before a restart) is correctly
  // diffed against on the very first onChange, rather than read as "seen
  // for the first time already done" and silently skipped. Only `state` is
  // kept — an earlier `exitCode` field here was never read back (the
  // session-failed check below reads the *current* session's `exitCode`,
  // never a previous one) — deferred M10 Task 3 minor, dropped here.
  let previous = new Map<string, Pick<Session, "state">>(
    sessions.list().map((s) => [s.id, { state: s.state }]),
  );

  // One quiet timer per session with output pending "waiting" evaluation,
  // and one "already flagged this quiet episode" marker per session — both
  // cleared the instant a session ends (behaviour rule 4).
  const quietTimers = new Map<string, unknown>();
  const waitingFlagged = new Set<string>();

  function clearQuiet(id: string): void {
    const handle = quietTimers.get(id);
    if (handle === undefined) return;
    timers.clearTimeout(handle);
    quietTimers.delete(id);
  }

  function armQuiet(id: string): void {
    clearQuiet(id);
    const handle = timers.setTimeout(() => {
      quietTimers.delete(id);
      const session = sessions.get(id);
      if (session === undefined || session.state !== "running") return;
      const tail = sessions.log(id).slice(-PROMPT_TAIL_CHARS);
      if (!looksLikePrompt(tail)) return;
      if (waitingFlagged.has(id)) return;
      waitingFlagged.add(id);
      deps.asking?.(session.project, session.agentId);
      emit({ kind: "session-waiting", sessionId: id, project: session.project });
    }, WAITING_QUIET_MS);
    quietTimers.set(id, handle);
  }

  function emit(event: NotifyEvent): void {
    if (disposed) return;
    const ctx = context();
    const result = shouldNotify(state, ctx, event, now());
    state = result.state;
    const reason = suppressReason(ctx, event, result.targets);
    log(`notify: ${event.kind} targets=${result.targets.length} suppressed=${reason}`);
    if (result.targets.length === 0) return;
    const messages = result.targets.map((target) =>
      buildPushMessage(target, event, ctx.includeProjectNames),
    );
    // Rule 7: audited immediately before send, in its own try/catch — a
    // throwing audit must never stop the push itself from going out.
    try {
      audit(result.targets.map((target) => ({ deviceId: target.deviceId, kind: event.kind })));
    } catch {
      log("notify: audit threw");
    }
    try {
      send(messages);
    } catch {
      log(`notify: ${event.kind} send threw`);
    }
  }

  const unsubscribeChange = sessions.onChange((list) => {
    if (disposed) return;
    const current = new Map(list.map((session) => [session.id, session]));
    for (const [id, session] of current) {
      const prevEntry = previous.get(id);
      if (prevEntry !== undefined && prevEntry.state !== session.state) {
        if (session.state === "done") {
          emit({ kind: "session-done", sessionId: id, project: session.project });
        } else if (session.state === "dead" && session.exitCode !== undefined) {
          emit({ kind: "session-failed", sessionId: id, project: session.project });
        }
        // A transition to "dead" with no exitCode (a manual kill) — nothing.
      }
      // A session seen for the first time already done/dead (prevEntry
      // undefined) — nothing, deliberately: this is not a transition.
      if (session.state === "done" || session.state === "dead") {
        clearQuiet(id);
        waitingFlagged.delete(id);
      }
    }
    previous = new Map([...current].map(([id, session]) => [id, { state: session.state }]));
  });

  const unsubscribeOutput = sessions.onOutput(({ sessionId }) => {
    if (disposed) return;
    waitingFlagged.delete(sessionId);
    armQuiet(sessionId);
  });

  const unsubscribeTurn = onTurn((turn) => {
    if (disposed) return;
    if (turn.role === "assistant" && turn.replyTo !== undefined) {
      emit({ kind: "reply", replyTo: turn.replyTo });
    }
  });

  function commandFinished(paneKey: string, seconds: number, ok: boolean): void {
    if (disposed) return;
    emit({ kind: "command-finished", paneKey, seconds, ok });
  }

  function paneWaiting(paneKey: string, label: string): void {
    if (disposed) return;
    emit({ kind: "session-waiting", sessionId: "", paneKey, project: label });
  }

  function review(event: ReviewNotifyEvent): void {
    if (disposed) return;
    emit({
      kind: event.kind,
      ...(event.pr !== undefined ? { pr: event.pr } : {}),
      ...(event.count !== undefined ? { count: event.count } : {}),
    });
  }

  function deviceJoined(): void {
    if (disposed) return;
    emit({ kind: "device-joined" });
  }

  function dispose(): void {
    disposed = true;
    unsubscribeChange();
    unsubscribeOutput();
    unsubscribeTurn();
    for (const handle of quietTimers.values()) timers.clearTimeout(handle);
    quietTimers.clear();
    waitingFlagged.clear();
  }

  return { commandFinished, paneWaiting, review, deviceJoined, dispose };
}
