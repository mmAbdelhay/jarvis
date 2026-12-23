// Notifications without Firebase: while the app is connected to its laptop (in the foreground
// or kept alive by the Android foreground service), this turns the laptop's own live feed into
// local notifications: new messages ("Name: preview", honouring the preview switch), incoming
// calls (rung full-screen with Accept and Decline), missed calls, new requests and connect
// requests. Pure logic over an injected sink, so it is unit tested without a device.
//
// It reads nothing a normal screen does not already read: chat:update, call:event,
// collab:update and work:update, plus chat:list and the two snapshot reads that set the
// baseline. The first read of each is silent: only what is NEW afterwards notifies.

import { type CallView, parseCallEvent } from "./call-store";
import { parseConversations, parsePushRequest, parseThreads } from "./chat-store";
import { pushWantsLabel } from "./pr-model";
import { parseRequests } from "./collab-store";
import { hideMarkerLines } from "./chat-markup";
import type { Language } from "./i18n";
import { t } from "./i18n";
import type { RpcClient } from "./rpc-client";
import { parseSnapshot } from "./work-store";

export type NoteChannel = "messages" | "quiet" | "requests" | "missed";

export type LocalNote = {
  /** Replaces an earlier note with the same id (one per conversation, one per request). */
  id: string;
  channel: NoteChannel;
  title: string;
  body: string;
  /** Read back by the tap planner (local-tap.ts): only `kind` and an id, never text. */
  data: {
    kind: "chat" | "inbox" | "call" | "home";
    conv?: string;
    thread?: string;
    call?: string;
  };
};

export type CallNote = {
  id: string;
  title: string;
  body: string;
  video: boolean;
  acceptLabel: string;
  declineLabel: string;
  /** The caller's login, for the lock-screen call screen's avatar. */
  caller?: string;
  /** The app language reads right to left. */
  rtl?: boolean;
};

export type NotifySink = {
  show(note: LocalNote): Promise<void>;
  cancel(id: string): Promise<void>;
  showCall(note: CallNote): Promise<void>;
  cancelCall(id: string): Promise<void>;
};

/** How loud a message may be: Busy is silent, Do not disturb shows nothing. */
export type NoteVolume = "normal" | "silent" | "none";

export type NotifierDeps = {
  client: Pick<RpcClient, "call" | "onPush" | "onState" | "subscribe" | "unsubscribe" | "state"> &
    Partial<Pick<RpcClient, "pinSubscription">>;
  sink: NotifySink;
  language(): Language;
  /** "Show message previews in notifications". */
  previews(): boolean;
  /** From my status: Busy silent, Do not disturb nothing. */
  volume(): NoteVolume;
  /** The app is on screen (AppState active). */
  foreground(): boolean;
  /** A conversation on screen right now (foreground chat): its messages need no note. */
  viewing(): string | undefined;
  /** The thread on screen (its first message), when the thread screen is up: only that
   *  thread's replies need no note, and the conversation's main chat does. */
  viewingThread?(): string | undefined;
  /** A display name for a login, when the phone knows one. */
  nameOf(login: string): string | undefined;
  log(line: string): void;
};

export type Notifier = {
  start(): void;
  stop(): void;
  /** Keeps the four feeds on the wire while the app is in the background. Without it the
   *  client drops every subscription on a background (rpc-client.ts `setAppActive`) and
   *  nothing would arrive; the foreground service is what makes it worth holding them. */
  setKeepAlive(on: boolean): void;
};

const FEEDS = [
  "chat:update",
  "call:event",
  "collab:update",
  "work:update",
  "fixroom:update",
] as const;

/** "Name: preview", or the fixed line when previews are off or there is nothing to show. */
export function messageBody(
  language: Language,
  from: string,
  name: string | undefined,
  preview: string,
  previews: boolean,
): string {
  const text = hideMarkerLines(preview).replace(/\s+/g, " ").trim();
  if (!previews || text === "") return t(language, "notify.sentMessage", { login: from });
  const who = name !== undefined && name.trim() !== "" ? name.trim() : `@${from}`;
  return `${who}: ${text.length > 140 ? `${text.slice(0, 139)}…` : text}`;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const MISSED_REASONS = new Set(["missed", "no-answer", "cancelled"]);
/** Calls seen ringing, remembered to tell a missed call from a declined one. */
const MAX_RINGING = 32;

export function createConnectedNotifier(deps: NotifierDeps): Notifier {
  let running = false;
  const offs: Array<() => void> = [];
  let self: string | undefined;
  /** conv -> unread count last seen. Undefined until the first list: silent baseline. */
  let unread: Map<string, number> | undefined;
  /** conv -> unread in its main chat; "conv/root" -> unread in that thread (last seen). */
  let mainUnread = new Map<string, number>();
  let threadUnread = new Map<string, number>();
  /** conv -> its thread replies unread (from the list), to see when they grew. */
  let beforeThreadPart = new Map<string, number>();
  let seenRequests: Set<string> | undefined;
  let seenCards: Set<string> | undefined;
  let seenPushes: Set<string> | undefined;
  const ringing = new Map<string, { caller: string; video: boolean }>();
  let listGeneration = 0;
  let keepAlive = false;
  /** Opened at least once this run: only then is a later "locked" an idle lock. */
  let wasOpen = false;
  let lockNoted = false;

  function applyPins(): void {
    for (const feed of FEEDS) deps.client.pinSubscription?.(feed, running && keepAlive);
  }

  const call = (channel: string, args: unknown[] = []) =>
    deps.client.call(channel, args, { whenNotOpen: "reject" });
  const lang = () => deps.language();
  const emit = (note: LocalNote) => {
    void deps.sink.show(note).catch((e: unknown) => deps.log(`notify: show failed ${kind(e)}`));
  };
  const kind = (e: unknown) => (e instanceof Error ? e.name : typeof e);

  async function readSelf(): Promise<void> {
    if (self !== undefined) return;
    const r = await call("collab:status");
    if (r.ok && isRecord(r.value) && typeof r.value.login === "string") {
      self = r.value.login.toLowerCase();
    }
  }

  async function checkChats(): Promise<void> {
    const generation = ++listGeneration;
    await readSelf();
    const r = await call("chat:list");
    if (!running || generation !== listGeneration) return;
    const list = r.ok ? parseConversations(r.value) : undefined;
    if (list === undefined) return;
    const before = unread;
    const beforeMain = mainUnread;
    const beforeThreads = threadUnread;
    // The thread list (a scan on the laptop) is read only when a conversation's thread replies
    // grew, which the list already says; otherwise a main-chat message is all there can be.
    const threadGrew =
      before !== undefined && list.some((c) => c.threadUnread > (beforeThreadPart.get(c.id) ?? 0));
    let threads: ReturnType<typeof parseThreads>;
    if (threadGrew) {
      const tr = await call("chat:threads");
      if (!running || generation !== listGeneration) return;
      threads = tr.ok ? parseThreads(tr.value) : undefined;
    }
    const next = new Map<string, number>();
    const nextMain = new Map<string, number>();
    const nextThreads = new Map<string, number>(threadGrew ? [] : beforeThreads);
    const nextPart = new Map<string, number>();
    for (const c of list) {
      nextPart.set(c.id, c.threadUnread);
      // A conversation whose unread thread replies went down (a thread was read) keeps no
      // per-thread baseline: the counts it holds are stale, and a new reply in a thread read
      // before would otherwise look like no growth.
      if (!threadGrew && c.threadUnread < (beforeThreadPart.get(c.id) ?? 0)) {
        for (const k of [...nextThreads.keys()])
          if (k.startsWith(`${c.id}/`)) nextThreads.delete(k);
      }
      next.set(c.id, c.unread);
      nextMain.set(c.id, Math.max(0, c.unread - c.threadUnread));
    }
    for (const x of threads ?? []) nextThreads.set(`${x.conv}/${x.root}`, x.unread);
    beforeThreadPart = nextPart;
    unread = next;
    mainUnread = nextMain;
    threadUnread = nextThreads;
    if (before === undefined) return; // The silent baseline.
    const volume = deps.volume();
    if (volume === "none") return;
    const channel = volume === "silent" ? "quiet" : "messages";
    const onScreen = (conv: string, thread?: string): boolean =>
      deps.foreground() &&
      deps.viewing() === conv &&
      (deps.viewingThread?.() ?? undefined) === thread;
    for (const c of list) {
      const was = before.get(c.id) ?? 0;
      if (c.unread <= was) continue;
      const mainUp = Math.max(0, c.unread - c.threadUnread) > (beforeMain.get(c.id) ?? 0);
      if (mainUp || threads === undefined) {
        if (c.last === undefined) continue;
        if (self !== undefined && c.last.from.toLowerCase() === self) continue;
        if (onScreen(c.id)) continue;
        const from = c.last.from;
        emit({
          id: `chat:${c.id}`,
          channel,
          title: t(lang(), "app.title"),
          body: messageBody(lang(), from, deps.nameOf(from), c.last.text, deps.previews()),
          data: { kind: "chat", conv: c.id },
        });
        continue;
      }
      // Only thread replies grew: one note for the thread that moved most recently.
      const grown = threads
        .filter(
          (x) => x.conv === c.id && x.unread > (beforeThreads.get(`${x.conv}/${x.root}`) ?? 0),
        )
        .sort((a, b) => b.lastReplyAt - a.lastReplyAt)[0];
      const last = grown?.last;
      if (grown === undefined || last === undefined) continue;
      if (self !== undefined && last.from.toLowerCase() === self) continue;
      if (onScreen(c.id, grown.root)) continue;
      emit({
        id: `chat:${c.id}:${grown.root}`,
        channel,
        title: t(lang(), "app.title"),
        body: messageBody(lang(), last.from, deps.nameOf(last.from), last.text, deps.previews()),
        data: { kind: "chat", conv: c.id, thread: grown.root },
      });
    }
  }

  function onCallView(view: CallView): void {
    const incoming =
      view.direction === "in" &&
      view.phase === "ringing" &&
      view.owner === undefined &&
      view.status[view.self] === "ringing";
    if (incoming) {
      if (ringing.has(view.call)) return;
      if (ringing.size >= MAX_RINGING) {
        const oldest = ringing.keys().next().value;
        if (oldest !== undefined) ringing.delete(oldest);
      }
      const video = view.kind === "video";
      ringing.set(view.call, { caller: view.caller, video });
      const who = deps.nameOf(view.caller) ?? `@${view.caller}`;
      void deps.sink
        .showCall({
          id: view.call,
          title: who,
          body: t(lang(), video ? "notify.incomingVideo" : "notify.incomingVoice"),
          video,
          acceptLabel: t(lang(), "notify.accept"),
          declineLabel: t(lang(), "notify.decline"),
          caller: view.caller,
          rtl: lang() === "ar",
        })
        .catch((e: unknown) => deps.log(`notify: call failed ${kind(e)}`));
      return;
    }
    // Answered here or elsewhere, declined, or over: the ring stops either way.
    if (ringing.has(view.call)) void deps.sink.cancelCall(view.call).catch(() => undefined);
  }

  function onCallPush(payload: unknown): void {
    const event = parseCallEvent(payload);
    if (event === undefined) return;
    if (event.type === "update") onCallView(event.call);
    if (event.type === "ended") {
      void deps.sink.cancelCall(event.call).catch(() => undefined);
      const was = ringing.get(event.call);
      if (was !== undefined) {
        ringing.delete(event.call);
        if (MISSED_REASONS.has(event.reason) && deps.volume() !== "none") {
          const who = deps.nameOf(was.caller) ?? `@${was.caller}`;
          emit({
            id: `missed:${event.call}`,
            channel: deps.volume() === "silent" ? "quiet" : "missed",
            title: t(lang(), "notify.missedTitle"),
            body: t(lang(), was.video ? "notify.missedVideo" : "notify.missedVoice", { who }),
            data: { kind: "inbox" },
          });
        }
      }
    }
  }

  function noteRequests(value: unknown): void {
    const requests = parseRequests(value);
    if (requests === undefined) return;
    const now = new Set(requests.map((r) => r.login));
    const before = seenRequests;
    seenRequests = now;
    if (before === undefined || deps.volume() === "none") return;
    for (const r of requests) {
      if (before.has(r.login)) continue;
      emit({
        id: `req:${r.login}`,
        channel: "requests",
        title: t(lang(), "notify.connectTitle"),
        body: t(lang(), "notify.connectBody", { who: r.name ?? `@${r.displayLogin}` }),
        data: { kind: "inbox" },
      });
    }
  }

  function noteCards(value: unknown): void {
    const snap = parseSnapshot(value);
    if (snap === undefined) return;
    const waiting = snap.cards.filter((c) => c.state === "pending" || c.state === "reply-ready");
    const now = new Set(waiting.map((c) => `${c.id}:${c.state}`));
    const before = seenCards;
    seenCards = now;
    if (before === undefined || deps.volume() === "none") return;
    for (const c of waiting) {
      if (before.has(`${c.id}:${c.state}`)) continue;
      emit({
        id: `work:${c.id}`,
        channel: "requests",
        title: t(lang(), "notify.requestTitle"),
        body: t(lang(), c.state === "reply-ready" ? "notify.replyReady" : "notify.requestBody", {
          who: `@${c.login}`,
        }),
        data: { kind: "inbox" },
      });
    }
  }

  /** A fix-room push request waiting for the author: one note per new request id. */
  function notePushes(value: unknown): void {
    const list = isRecord(value) && !Array.isArray(value) ? value.pending : value;
    if (!Array.isArray(list)) return;
    const waiting = list.flatMap((x) => {
      const r = parsePushRequest(x);
      return r === undefined ? [] : [r];
    });
    const before = seenPushes;
    seenPushes = new Set(waiting.map((r) => r.id));
    if (before === undefined || deps.volume() === "none") return;
    for (const r of waiting) {
      if (before.has(r.id)) continue;
      emit({
        id: `push:${r.id}`,
        channel: "requests",
        title: t(lang(), "fix.push.kind"),
        body: deps.previews() ? pushWantsLabel(r, lang()) : t(lang(), "fix.push.onlyYou"),
        data: { kind: "inbox" },
      });
    }
  }

  async function baseline(): Promise<void> {
    const [requests, cards, pushes] = await Promise.all([
      call("collab:requests"),
      call("work:cards"),
      call("fixroom:pending"),
    ]);
    if (!running) return;
    // Silent: what is already waiting was never "new".
    if (requests.ok && seenRequests === undefined) noteRequests(requests.value);
    if (cards.ok && seenCards === undefined) noteCards(cards.value);
    if (seenPushes === undefined) {
      if (pushes.ok) notePushes(pushes.value);
      // A failed read (an older laptop, a blip): nothing was seen, so the first real request alerts.
      else seenPushes = new Set();
    }
    await checkChats();
  }

  return {
    start() {
      if (running) return;
      running = true;
      offs.push(
        deps.client.onPush("chat:update", () => void checkChats()),
        deps.client.onPush("call:event", onCallPush),
        deps.client.onPush("collab:update", (p) => {
          if (isRecord(p) && "requests" in p) noteRequests(p.requests);
        }),
        deps.client.onPush("work:update", noteCards),
        deps.client.onPush("fixroom:update", notePushes),
        deps.client.onState((s) => {
          if (s === "open") {
            wasOpen = true;
            if (lockNoted) {
              lockNoted = false;
              void deps.sink.cancel("locked").catch(() => undefined);
            }
            void baseline();
          } else if (s === "locked" && wasOpen && !deps.foreground() && !lockNoted) {
            // The idle lock (Settings) ended the session while the app is away: the laptop
            // refuses everything but sign-in, so nothing can arrive until it is unlocked.
            lockNoted = true;
            emit({
              id: "locked",
              channel: "quiet",
              title: t(lang(), "app.title"),
              body: t(lang(), "notify.locked"),
              data: { kind: "home" },
            });
          }
        }),
      );
      for (const channel of FEEDS) {
        deps.client.subscribe(channel);
        offs.push(() => {
          deps.client.pinSubscription?.(channel, false);
          deps.client.unsubscribe(channel);
        });
      }
      if (deps.client.state() === "open") {
        wasOpen = true;
        void baseline();
      }
      applyPins();
    },
    setKeepAlive(on) {
      keepAlive = on;
      if (running) applyPins();
    },
    stop() {
      if (!running) return;
      running = false;
      listGeneration += 1;
      for (const off of offs.splice(0)) off();
      wasOpen = false;
      lockNoted = false;
      void deps.sink.cancel("locked").catch(() => undefined);
      for (const id of ringing.keys()) void deps.sink.cancelCall(id).catch(() => undefined);
      ringing.clear();
      unread = undefined;
      mainUnread = new Map();
      threadUnread = new Map();
      beforeThreadPart = new Map();
      seenRequests = undefined;
      seenCards = undefined;
      seenPushes = undefined;
    },
  };
}
