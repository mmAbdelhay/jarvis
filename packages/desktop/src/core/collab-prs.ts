// PR review threads on the desktop core: which threads track a pull request, what GitHub and the
// thread's marker replies say about it, and whose turn it is. The pure rules (marker format,
// derived status, polling delay) live in @jarvis/core's pr-threads.ts; this holds the state
// (the pr_threads table) and the `gh` port.
//
// Trust: a contact's announcement ("jarvis-pr:owner/repo#n") only creates an *offer* the user
// can accept. The laptop asks GitHub about a PR only when the user tracked it, or, for an offer,
// once to see whether the user is the PR's author or a requested reviewer (a small hourly budget,
// so a contact cannot make it poll arbitrary repositories).
import {
  derivePr,
  type PrEvent,
  type PrGhPort,
  type PrChecks,
  type PrGhSnapshot,
  type PrManualState,
  type PrRef,
  type PrStatus,
  type PrTurn,
  PR_MANUAL_STATES,
  parsePrMarker,
  prLinkOf,
  prPollDelay,
  prRefKey,
  prStateLine,
  prTrackLine,
} from "@jarvis/core";
import type { CollabStore, PrThreadRow } from "@jarvis/platform";
import type { FixRoomView } from "./fix-rooms.js";

export type PrMode = "none" | "offered" | "tracking" | "stopped";

/** What a client shows for a PR thread (on the thread's first message and in the Threads list).
 *  `mode: "none"` means the message is a PR link that is not tracked: "Track as PR review". */
export type PrView = {
  repo: string;
  number: number;
  url: string;
  mode: PrMode;
  /** Who announced it (an offer). */
  offeredBy?: string;
  title?: string;
  status?: PrStatus;
  turn?: PrTurn;
  round?: number;
  author?: string;
  /** "ok", "unavailable" (no gh or no access: manual markers only) or "unknown". */
  github?: "ok" | "unavailable" | "unknown";
  checkedAt?: number;
  /** The head commit's checks, when GitHub reports any. */
  checks?: PrChecks;
  events?: PrEvent[];
  /** The PR's fix room, when it has one (from the fix-room service). */
  fixRoom?: FixRoomView;
  /** False when this Jarvis may not open the PR's fix room (not its author nor first tracker). */
  canOpenFixRoom?: false;
  /** Done only by a manual "merged" or "closed" mark, so "Reopen" can undo it. */
  canReopen?: true;
};

export type PrListFilter = "all" | "me" | "them" | "done";

export type PrsDeps = {
  store: CollabStore;
  self(): string | undefined;
  now(): number;
  gh: PrGhPort;
  /** The conversation changed (its messages carry the PR view). */
  push(update: { conv: string }): void;
  /** Posts a signed thread reply (the chat service). It comes back through `onMessage`. */
  send(input: { conv: string; text: string; thread: string }): Promise<unknown>;
  /** True while the app is in use (2-minute polls) rather than idle (10 minutes). */
  active(): boolean;
  /** A GitHub rate-limit gate shared with Reviews: a limit hit by either pauses both. */
  gate?: { blockedUntil(): number; block(until: number): void };
  /** The turn became mine: a notification (and, later, an Activity entry). */
  turnToMe?(info: {
    conv: string;
    root: string;
    repo: string;
    number: number;
    title: string;
    /** Who's marker reply raised it; undefined for a turn found by polling. A marker is also
     *  an unread thread reply, so the phone already counts it once. */
    by?: string;
  }): void;
  /** A thread's derived status changed (the fix-room service closes its room on merged/closed). */
  onStatus?(conv: string, root: string, status: PrStatus): void;
  /** A thread's tracking row or GitHub snapshot was written (fix rooms re-judge held offers). */
  onTouched?(conv: string, root: string): void;
  log?(line: string): void;
};

export type PrsService = {
  /** The view of a thread's first message: its PR row, or an offer when its text is a PR link. */
  viewOf(conv: string, root: string, text: string): PrView | undefined;
  /** The same for many messages of one conversation, with one read of the table. */
  forConv(conv: string): (root: string, text: string) => PrView | undefined;
  list(filter: PrListFilter): { conv: string; root: string; view: PrView }[];
  /** Tracks (`on`) or stops tracking a PR thread. Tracking announces it in the thread. */
  track(input: { conv: string; root: string; on: boolean }): Promise<void>;
  /** Posts a manual state; with `onGithub` an approval or a change request is also submitted
   *  on GitHub through `gh`. */
  setState(input: {
    conv: string;
    root: string;
    state: PrManualState;
    onGithub?: boolean;
  }): Promise<{ github?: "ok" | "failed"; error?: string }>;
  /** A message was stored (ours or a member's). True when it made the turn mine and raised the
   *  "your turn" alert (so the ordinary message alert is not raised as well). */
  onMessage(m: {
    conv: string;
    id: string;
    sender: string;
    at: number;
    text: string;
    thread?: string;
  }): boolean;
  /** A message was edited or deleted: a marker may be gone, so its thread is derived again. */
  changed(conv: string, id: string, by?: string): void;
  /** Rows and messages changed underneath ("People on phone"): derive every thread again. What
   *  arrived this way was already said on the other device, so no "your turn" alert. */
  reload(): void;
  /** Polls the tracked PRs that are due. Called on a timer. */
  tick(): Promise<void>;
  /** Resolves when the background checks started so far are done (tests, shutdown). */
  settle(): Promise<void>;
};

const OFFER_CHECKS_PER_HOUR = 10;
const HOUR_MS = 3_600_000;
const POLLS_PER_TICK = 5;
/** How long a PR-side rate limit pauses polling (also Reviews, through the shared gate). */
const RATE_PAUSE_MS = 3 * 60_000;
/** One contact cannot use more than this many of the hourly offer lookups. */
const OFFER_CHECKS_PER_SENDER = 3;
/** Offers kept per conversation; a contact cannot grow the table without bound. */
const OFFERS_PER_CONV = 20;
/** At most one "your turn" alert per thread in this time. */
const TURN_ALERT_GAP_MS = 60_000;

const urlOf = (ref: PrRef): string => `https://github.com/${ref.repo}/pull/${ref.number}`;
const sameRef = (a: PrRef, b: PrRef): boolean =>
  a.number === b.number && a.repo.toLowerCase() === b.repo.toLowerCase();
const terminal = (status: string): boolean => status === "merged" || status === "closed";

function parseSnapshot(json: string): PrGhSnapshot | undefined {
  if (json === "") return undefined;
  try {
    return JSON.parse(json) as PrGhSnapshot;
  } catch {
    return undefined;
  }
}

function eventsOf(json: string): PrEvent[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as PrEvent[]) : [];
  } catch {
    return [];
  }
}

/** Only GitHub's own word is final: it ends polling, and nothing here undoes it. */
function doneOnGithub(row: PrThreadRow): boolean {
  const state = parseSnapshot(row.gh)?.state;
  return state === "MERGED" || state === "CLOSED";
}

function toView(row: PrThreadRow): PrView {
  const checks = parseSnapshot(row.gh)?.checks;
  return {
    repo: row.repo,
    number: row.number,
    url: urlOf(row),
    mode: row.mode as PrMode,
    ...(row.offeredBy === "" ? {} : { offeredBy: row.offeredBy }),
    ...(row.title === "" ? {} : { title: row.title }),
    status: row.status as PrStatus,
    turn: row.turn as PrTurn,
    round: row.round,
    ...(row.author === "" ? {} : { author: row.author }),
    github: row.ghState as "ok" | "unavailable" | "unknown",
    ...(row.checkedAt === 0 ? {} : { checkedAt: row.checkedAt }),
    ...(checks === undefined ? {} : { checks }),
    events: eventsOf(row.events),
    ...(terminal(row.status) && !doneOnGithub(row) ? { canReopen: true as const } : {}),
  };
}

export function createPrsService(deps: PrsDeps): PrsService {
  const { store } = deps;
  const failures = new Map<string, number>();
  const pending = new Set<Promise<unknown>>();
  const offerChecks: { at: number; sender: string }[] = [];
  const lastAlert = new Map<string, number>();
  let ticking = false;
  const touched = (conv: string, root: string): void => {
    try {
      deps.onTouched?.(conv, root);
    } catch (e) {
      deps.log?.(`pr threads: touched: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const key = (conv: string, root: string): string => `${conv}/${root}`;

  const background = (p: Promise<unknown>): void => {
    const tracked = p
      .catch((e: unknown) =>
        deps.log?.(`pr threads: ${e instanceof Error ? e.message : String(e)}`),
      )
      .finally(() => pending.delete(tracked));
    pending.add(tracked);
  };

  /** Derives status, turn, round and timeline from the thread's markers and the cached GitHub
   *  state, stores them and pushes. `by` is who caused it (a marker's sender), to keep us from
   *  being told about our own action. */
  function recompute(conv: string, root: string, by?: string): boolean {
    const row = store.prThread(conv, root);
    const first = store.chatMessage(conv, root);
    const self = deps.self();
    if (row === undefined || first === undefined || self === undefined) return false;
    const markers = store
      .chatThread(conv, root)
      .filter((m) => m.thread === root && m.deleted !== true)
      .flatMap((m) => {
        const marker = parsePrMarker(m.text);
        return marker?.kind === "state" ? [{ from: m.sender, at: m.at, state: marker.state }] : [];
      });
    const snapshot = parseSnapshot(row.gh);
    const d = derivePr({
      self,
      rootFrom: first.sender,
      rootAt: first.at,
      markers,
      direct: store.conversation(conv)?.kind === "direct",
      ...(snapshot === undefined ? {} : { gh: snapshot }),
    });
    const next: PrThreadRow = {
      ...row,
      status: d.status,
      turn: d.turn,
      round: d.round,
      author: d.author,
      manual: markers.at(-1)?.state ?? "",
      events: JSON.stringify(d.events),
    };
    const changed = JSON.stringify(next) !== JSON.stringify(row);
    if (!changed) return false;
    store.putPrThread(next);
    touched(conv, root);
    deps.push({ conv });
    if (next.status !== row.status) {
      try {
        deps.onStatus?.(conv, root, next.status as PrStatus);
      } catch (e) {
        deps.log?.(`pr threads: status hook: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (
      next.mode === "tracking" &&
      row.turn !== "me" &&
      next.turn === "me" &&
      (by === undefined || by.toLowerCase() !== self.toLowerCase()) &&
      deps.turnToMe !== undefined &&
      deps.now() - (lastAlert.get(key(conv, root)) ?? -Infinity) >= TURN_ALERT_GAP_MS
    ) {
      lastAlert.set(key(conv, root), deps.now());
      deps.turnToMe({
        conv,
        root,
        repo: next.repo,
        number: next.number,
        title: next.title,
        ...(by === undefined ? {} : { by }),
      });
      return true;
    }
    return false;
  }

  const blankRow = (
    conv: string,
    root: string,
    ref: PrRef,
    mode: string,
    offeredBy = "",
  ): PrThreadRow => ({
    conv,
    root,
    repo: ref.repo,
    number: ref.number,
    title: "",
    mode,
    offeredBy,
    gh: "",
    ghState: "unknown",
    checkedAt: 0,
    status: "waiting-review",
    turn: "none",
    round: 1,
    author: "",
    manual: "",
    events: "[]",
  });

  /** Stores a `gh pr view` result on the row (title, snapshot, when) and re-derives. */
  function applyResult(
    conv: string,
    root: string,
    result: Awaited<ReturnType<PrGhPort["prState"]>>,
  ): void {
    const row = store.prThread(conv, root);
    if (row === undefined) return;
    const k = key(conv, root);
    if (result.kind === "ok") {
      failures.delete(k);
      store.putPrThread({
        ...row,
        gh: JSON.stringify(result.snapshot),
        ghState: "ok",
        checkedAt: deps.now(),
        title: result.snapshot.title || row.title,
      });
      touched(conv, root);
    } else {
      failures.set(k, (failures.get(k) ?? 0) + 1);
      if (result.kind === "rate-limited") {
        // The real reset time is unknown here, so a short pause; the row backs off by itself.
        deps.gate?.block(deps.now() + RATE_PAUSE_MS);
      }
      store.putPrThread({
        ...row,
        ghState: result.kind === "unavailable" ? "unavailable" : row.ghState,
        checkedAt: deps.now(),
      });
    }
    deps.push({ conv });
    recompute(conv, root);
  }

  /** An offer: accept it by myself when GitHub says I am the author or a requested reviewer. */
  async function considerOffer(
    conv: string,
    root: string,
    ref: PrRef,
    sender: string,
  ): Promise<void> {
    const self = deps.self()?.toLowerCase();
    if (self === undefined) return;
    const now = deps.now();
    while (offerChecks.length > 0 && now - (offerChecks[0] as { at: number }).at > HOUR_MS)
      offerChecks.shift();
    if (offerChecks.length >= OFFER_CHECKS_PER_HOUR) return;
    const from = sender.toLowerCase();
    if (offerChecks.filter((c) => c.sender === from).length >= OFFER_CHECKS_PER_SENDER) return;
    offerChecks.push({ at: now, sender: from });
    const result = await deps.gh.prState(ref);
    if (result.kind !== "ok") return;
    const s = result.snapshot;
    const mine =
      s.author.toLowerCase() === self || s.reviewRequests.some((r) => r.toLowerCase() === self);
    const row = store.prThread(conv, root);
    if (!mine || row === undefined || row.mode !== "offered") return;
    store.putPrThread({ ...row, mode: "tracking" });
    touched(row.conv, row.root);
    applyResult(conv, root, result);
  }

  function rootOf(conv: string, root: string) {
    const first = store.chatMessage(conv, root);
    if (first === undefined || first.deleted === true || first.thread !== undefined) {
      throw new Error("That message cannot be a PR review thread");
    }
    return first;
  }

  function forConv(conv: string): (root: string, text: string) => PrView | undefined {
    const rows = new Map(
      store
        .prThreads()
        .filter((r) => r.conv === conv)
        .map((r) => [r.root, r]),
    );
    return (root, text) => {
      const row = rows.get(root);
      if (row !== undefined) return toView(row);
      if (!text.includes("/pull/")) return undefined;
      const ref = prLinkOf(text);
      return ref === undefined
        ? undefined
        : { repo: ref.repo, number: ref.number, url: urlOf(ref), mode: "none" };
    };
  }

  return {
    viewOf(conv, root, text) {
      return forConv(conv)(root, text);
    },

    forConv,

    list(filter) {
      return store
        .prThreads()
        .filter((r) => r.mode === "tracking")
        .filter((r) => {
          if (filter === "all") return true;
          if (filter === "done") return terminal(r.status);
          return !terminal(r.status) && r.turn === filter;
        })
        .map((r) => ({ conv: r.conv, root: r.root, view: toView(r) }));
    },

    async track({ conv, root, on }) {
      if (deps.self() === undefined) throw new Error("Sign in to GitHub first");
      const existing = store.prThread(conv, root);
      if (!on) {
        if (existing === undefined) return;
        store.putPrThread({ ...existing, mode: "stopped" });
        deps.push({ conv });
        return;
      }
      if (existing?.mode === "tracking") return;
      const first = rootOf(conv, root);
      const ref = prLinkOf(first.text);
      if (ref === undefined) throw new Error("That message is not a pull request link");
      // An offer or a thread I tracked before is already announced; a new one is announced now,
      // so the other side tracks it too (an older Jarvis shows the line as text).
      if (existing === undefined) {
        await deps.send({ conv, text: prTrackLine(ref), thread: root });
      }
      const row = store.prThread(conv, root) ?? blankRow(conv, root, ref, "tracking");
      store.putPrThread({ ...row, mode: "tracking" });
      touched(row.conv, row.root);
      recompute(conv, root);
      deps.push({ conv });
      background(
        deps.gh.prState(ref).then((r) => {
          applyResult(conv, root, r);
        }),
      );
    },

    async setState({ conv, root, state, onGithub }) {
      if (!(PR_MANUAL_STATES as readonly string[]).includes(state)) {
        throw new Error("Unknown PR state");
      }
      const row = store.prThread(conv, root);
      if (row === undefined || row.mode !== "tracking") {
        throw new Error("This thread does not track a pull request");
      }
      await deps.send({ conv, text: prStateLine(state), thread: root });
      if (onGithub !== true || (state !== "approved" && state !== "changes-requested")) return {};
      const res = await deps.gh.submitReview(
        { repo: row.repo, number: row.number },
        state === "approved" ? "approve" : "request-changes",
        state === "approved" ? "Approved (via Jarvis)" : "Changes requested (via Jarvis)",
      );
      if (res.ok) {
        background(deps.gh.prState(row).then((r) => applyResult(conv, root, r)));
        return { github: "ok" };
      }
      return { github: "failed", error: res.error };
    },

    onMessage(m) {
      if (m.thread === undefined) return false;
      const marker = parsePrMarker(m.text);
      if (marker === undefined) return false;
      const first = store.chatMessage(m.conv, m.thread);
      if (first === undefined || first.deleted === true || first.thread !== undefined) return false;
      const self = deps.self();
      if (marker.kind === "state") return recompute(m.conv, m.thread, m.sender);
      // An announcement counts only when the root really links that PR.
      const link = prLinkOf(first.text);
      if (link === undefined || !sameRef(link, marker.ref)) return false;
      if (store.prThread(m.conv, m.thread) !== undefined) {
        return recompute(m.conv, m.thread, m.sender);
      }
      const mine = self !== undefined && m.sender.toLowerCase() === self.toLowerCase();
      if (!mine) {
        const offers = store
          .prThreads()
          .filter((r) => r.conv === m.conv && r.mode === "offered").length;
        if (offers >= OFFERS_PER_CONV) return false;
      }
      store.putPrThread(blankRow(m.conv, m.thread, link, mine ? "tracking" : "offered", m.sender));
      touched(m.conv, m.thread);
      recompute(m.conv, m.thread, m.sender);
      deps.push({ conv: m.conv });
      if (!mine) background(considerOffer(m.conv, m.thread, link, m.sender));
      return false;
    },

    changed(conv, id, by) {
      const msg = store.chatMessage(conv, id);
      if (msg === undefined) return;
      const root = msg.thread ?? msg.id;
      if (store.prThread(conv, root) === undefined) return;
      if (root === id && msg.deleted === true) {
        // The thread's first message is gone: nothing left to track.
        store.deletePrThread(conv, root);
        deps.push({ conv });
        return;
      }
      recompute(conv, root, by ?? msg.sender);
    },

    reload() {
      const self = deps.self();
      for (const row of store.prThreads()) recompute(row.conv, row.root, self);
    },

    async tick() {
      if (ticking) return;
      ticking = true;
      try {
        const now = deps.now();
        if (now < (deps.gate?.blockedUntil() ?? 0)) return;
        const active = deps.active();
        let polled = 0;
        for (const row of store.prThreads()) {
          if (polled >= POLLS_PER_TICK) break;
          if (row.mode !== "tracking") continue;
          if (store.chatMessage(row.conv, row.root) === undefined) {
            // The root was pruned: nothing left to track.
            store.deletePrThread(row.conv, row.root);
            continue;
          }
          // A manual "merged" marker is still checked now and then.
          if (doneOnGithub(row)) continue;
          const k = key(row.conv, row.root);
          const wait = prPollDelay({
            active: active && !terminal(row.status),
            failures: failures.get(k) ?? 0,
          });
          if (row.checkedAt !== 0 && now - row.checkedAt < wait) continue;
          polled += 1;
          try {
            const result = await deps.gh.prState(row);
            applyResult(row.conv, row.root, result);
            if (result.kind === "rate-limited") break;
          } catch (e) {
            failures.set(k, (failures.get(k) ?? 0) + 1);
            const fresh = store.prThread(row.conv, row.root);
            if (fresh !== undefined) store.putPrThread({ ...fresh, checkedAt: deps.now() });
            deps.log?.(
              `pr threads: ${prRefKey(row)}: ${e instanceof Error ? e.message : String(e)}`,
            );
          }
        }
      } finally {
        ticking = false;
      }
    },

    async settle() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
  };
}
