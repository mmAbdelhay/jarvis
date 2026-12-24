// The Reviews service (spec §4.2–4.4): ties the pure pieces in
// @jarvis/core's reviews module to real Terminal panes. It owns the poller,
// resolves which pane each PR belongs to, and pastes queued review comments
// into the agent session running there — only through the delivery gate
// (planDelivery), and only after a fresh process scan says an agent is
// still in that pane. Every doubt resolves to "wait": a missed paste only
// delays, a wrong one types into a shell or answers an approval menu.

import {
  AGENT_INPUT_MARKERS,
  compareReviewItems,
  isStaleRequest,
  reviewAttention,
  reviewGroup,
  type ReviewAttention,
  type ReviewGroup,
  buildCommentsMessage,
  buildFixRoomFindingsParts,
  REVIEW_MARKER,
  TRUSTED_ASSOCIATIONS,
  instructionId,
  planDelivery,
  prKey as makePrKey,
  readAgentInputState,
  inputLineHasDraft,
  resolveLink,
  reviewCommentKey,
  reviewInstruction,
  REVIEW_INSTRUCTION_TTL_MS,
  REVIEW_PRUNE_EVERY_MS,
  carrySignals,
  createReviewNotifyGate,
  reviewTransitions,
  type ReviewNotice,
  summaryInstruction,
  type AgentConfig,
  type DeliveryWait,
  type LinkResult,
  type PaneFacts,
  type PaneState,
  type PollOutcome,
  type PrKey,
  type PrSignals,
  type PullRequest,
  type QueuedComment,
  type ReviewComment,
  type ReviewInstruction,
  type ReviewsConfig,
  type ReviewsGh,
  type ReviewThreadInfo,
  type ReviewsGhStatus,
  type ReviewsStore,
} from "@jarvis/core";
import type { ExternalAgentProcess, ShellManager } from "@jarvis/platform";
import { bracketedSubmit } from "./bracketed.js";
import type { TerminalHandlers } from "./ipc.js";

/** Pane output must be quiet this long before an evaluation is triggered. */
export const REVIEW_QUIET_MS = 2_000;
/** Re-evaluation safety net, whatever else happens. */
export const REVIEW_SAFETY_MS = 5_000;
/** A comment waiting this long with no link or no agent is notified. */
export const REVIEW_QUEUED_NOTIFY_MS = 120_000;
/** Lines of a pane's raw log fed to the idle reader. */
export const REVIEW_TAIL_LINES = 400;
/** A pane pasted into reads busy until it prints again — or, if it never
 *  does, for at most this long. */
export const REVIEW_PASTE_HOLD_MS = 60_000;
/** How long a pane directory's branch is reused before git is asked again. */
const BRANCH_TTL_MS = 10_000;
/** How long a PR's review threads (resolved state) are reused before gh is asked again. */
export const REVIEW_THREADS_TTL_MS = 60_000;
/** How long Check out waits for the new pane's first output before typing anyway. */
export const REVIEW_CHECKOUT_DELAY_MS = 1_500;
/** How long a directory with no repository is remembered before gh is asked again. */
const REPO_MISS_TTL_MS = 60_000;

type GhStatus = ReviewsGhStatus;

export type { PollOutcome };

/** Mirrors core's ReviewEvent (poller.ts), kept structural so this module
 *  does not depend on the poller's own export. */
export type ReviewPollerEvent =
  | { kind: "status"; status: GhStatus }
  | { kind: "comments"; prKey: PrKey; added: number; held?: number }
  | { kind: "review-requested"; pr: PullRequest }
  | { kind: "prs"; prs: PullRequest[]; truncated?: string[]; unlisted?: string[] }
  | { kind: "repo-error"; repo: string; message: string }
  | { kind: "rate-limited"; until: number };

export type ReviewPollerOptions = {
  gh: ReviewsGh;
  store: ReviewsStore;
  config: () => ReviewsConfig;
  repos: () => string[];
  schedule: (fn: () => void, ms: number) => () => void;
  now: () => number;
  onEvent: (event: ReviewPollerEvent) => void;
};

export type ReviewPoller = {
  start(): void;
  stop(): void;
  pollNow(opts?: { manual?: boolean }): Promise<PollOutcome>;
};

export type ReviewNotify = ReviewNotice;

export type ReviewWaitReason = Exclude<DeliveryWait, "nothing">;

export type ReviewListItem = {
  pr: PullRequest;
  link: LinkResult;
  /** Count of comments waiting to be delivered. */
  queued: number;
  /** Count of comments already pasted into a pane. */
  delivered: number;
  waitReason: ReviewWaitReason | null;
  /** Newest comment or delivery, epoch ms; 0 when the PR has none. */
  lastActivity: number;
  /** Instructions (review request, summary) still waiting to be pasted. */
  pending: number;
  /** The list section this PR sits in. */
  group: ReviewGroup;
  /** Why it needs you now, or null. The nav badge counts the non-null ones. */
  attention: ReviewAttention;
  /** A review request of mine nobody has touched for two days. */
  stale: boolean;
  /** The tracked people thread for this PR, when there is one. */
  prThread?: ReviewPrThread;
  /** The PR's fix room, only when it has a tracked thread and a room exists for it. */
  fixRoom?: { team: string; state: string };
};

/** The list carries no description, labels or assignees: only `thread()` does. */
function withoutDetails(pr: PullRequest): PullRequest {
  const slim = { ...pr };
  delete slim.body;
  delete slim.labels;
  delete slim.assignees;
  return slim;
}

export type ReviewPrThread = {
  conv: string;
  root: string;
  status: string;
  turn: "me" | "them" | "none";
  /** Present (false) when this machine cannot host a fix room for the PR. */
  canOpenFixRoom?: false;
};

export type ReviewThread = {
  pr: PullRequest;
  link: LinkResult;
  waitReason: ReviewWaitReason | null;
  comments: QueuedComment[];
  /** Instructions waiting to be pasted for this PR, oldest first. */
  pending: { id: string; kind: "review" | "summary"; at: number; paneKey?: string }[];
  /** GitHub's review threads, read when the PR has inline comments; absent when that failed. */
  threads?: ReviewThreadInfo[];
  /** The first configured project whose repository is this PR's; absent when none is. */
  checkoutProject?: string;
  /** The tracked people thread for this PR, when there is one. */
  prThread?: ReviewPrThread;
  /** The PR's fix room, only when it has a tracked thread and a room exists for it. */
  fixRoom?: { team: string; state: string };
  /** The comment ids "Send findings" posts when none is ticked: exactly what the service will send. */
  defaultFindings?: string[];
};

export type ReviewActionOutcome = { ok: true } | { ok: false; error: string };

export type ReviewStatus = {
  paused: string[];
  repos: string[];
  gh: GhStatus | null;
  enabled: boolean;
  /** The last poll error per repository, cleared when it lists PRs again. */
  repoErrors: Record<string, string>;
  /** When GitHub's rate limit lifts (epoch ms); null once a poll lists PRs again. */
  rateLimitedUntil: number | null;
  /** When the poller last finished a tick whose gh status was ok (epoch ms); null before the first. */
  lastOkAt: number | null;
  /** The poll interval from the live config, so a page can tell a dead poller from a quiet one. */
  intervalSeconds: number;
  /** Repositories with more PRs in a role than one listing holds: only the first are shown. */
  truncated: string[];
};

export type DeliveryOutcome = { sent: true } | { sent: false; wait: DeliveryWait };

/** What asking for an instruction answers: pasted now, or kept (`pendingId`)
 *  until the gate opens. `duplicate`: one of that kind was already waiting. */
export type InstructionOutcome =
  | { sent: true }
  | { sent: false; wait: DeliveryWait; pendingId: string; duplicate: boolean };

export type ReviewServiceDeps = {
  shells: Pick<ShellManager, "panes" | "log" | "write" | "onOutput" | "onShellExit">;
  /** The pane's rendered screen (pane-screen.ts), read in place of its raw
   *  log when present: an agent that redraws in place (Claude Code) leaves
   *  a raw log the idle markers cannot read. */
  screenText?(paneKey: string): string | undefined;
  terminal: Pick<TerminalHandlers, "paneCwd" | "lastKeystrokeAt">;
  /** The current git branch of a directory, undefined outside a repository. */
  branchOf(cwd: string): Promise<string | undefined>;
  gh: ReviewsGh;
  store: ReviewsStore;
  /** A fresh `listAgentProcesses` run — never a cached result. */
  scanAgents(): Promise<readonly ExternalAgentProcess[]>;
  /** The configured agents, read live: their vendors pick the idle markers. */
  agents(): readonly AgentConfig[];
  config(): ReviewsConfig;
  /** Configured project directories, whose repositories are polled. */
  projectDirs(): readonly string[];
  createPoller(options: ReviewPollerOptions): ReviewPoller;
  now(): number;
  /** One-shot timer; returns its cancel. */
  schedule(fn: () => void, ms: number): () => void;
  /** Comment time in the pasted message; local HH:MM by default. */
  fmtTime?(ms: number): string;
  /** Opens a Terminal tab in a configured project; `value` is the new tab id, its first paneKey. */
  openTerminal(project: string): { ok: true; value: string } | { ok: false };
  /** Configured projects, name → directory, in config order. */
  projects(): Readonly<Record<string, string>>;
  /** Tracked PR threads from People, read on every list/thread call. */
  prThreads?(): readonly {
    conv: string;
    root: string;
    repo: string;
    number: number;
    status?: string;
    turn?: "me" | "them" | "none";
    fixRoom?: { team: string; state: string };
    canOpenFixRoom?: false;
  }[];
  /** Posts text to a PR fix room as the user (the fix-room API's post, bound late). */
  postToFixRoom?(team: string, text: string): Promise<void>;
};

export type ReviewService = {
  status(): Promise<ReviewStatus>;
  list(): Promise<ReviewListItem[]>;
  thread(prKey: PrKey): Promise<ReviewThread | undefined>;
  /** The known PR's URL, answered from memory: no store read. */
  prUrl(prKey: PrKey): string | undefined;
  reply(prKey: PrKey, body: string, inReplyTo?: string): Promise<ReviewComment>;
  link(prKey: PrKey, paneKey: string | null): Promise<void>;
  pause(paneKey: string, paused: boolean): Promise<void>;
  requeue(prKey: PrKey, commentId: string): Promise<boolean>;
  /** The `owner/name` of the repository a pane works in (SEC-4). */
  repoOfPane(paneKey: string): Promise<string | undefined>;
  deliverNow(prKey: PrKey): Promise<DeliveryOutcome>;
  sendReview(prKey: PrKey, paneKey: string): Promise<InstructionOutcome>;
  postSummary(prKey: PrKey): Promise<InstructionOutcome>;
  /** Drops a waiting instruction; false when it is not waiting any more. */
  cancelInstruction(prKey: PrKey, id: string): Promise<boolean>;
  /** Approves or requests changes on GitHub as the user. Never on the user's own PR. */
  submitReview(
    prKey: PrKey,
    kind: "approve" | "request-changes",
    body: string,
  ): Promise<ReviewActionOutcome>;
  resolveThread(prKey: PrKey, threadId: string, resolved: boolean): Promise<ReviewActionOutcome>;
  /** Posts the chosen queued/history comments of a PR to its fix room, framed as untrusted. */
  sendFindings(
    prKey: PrKey,
    team: string,
    commentIds: readonly string[],
  ): Promise<ReviewActionOutcome>;
  /** Opens a Terminal tab on the PR's project, types `gh pr checkout N` and links the pane. */
  checkout(
    prKey: PrKey,
  ): Promise<{ ok: true; paneKey: string } | { ok: false; reason: "no-project" | "failed" }>;
  /** `manual` (the page's Check now) is held back within the poller's minimum gap. */
  pollNow(opts?: { manual?: boolean }): Promise<PollOutcome>;
  /** Adds a repository to the poll set — one a pane's output named (a PR an
   *  agent opened there) that no project or pane directory led to. */
  trackRepo(repo: string): void;
  /** The delivery gate's view of one pane, from a fresh process scan. Shared
   *  with the Plan panel's send (Task 14). agentPresent and idleSupported
   *  distinguish an absent process from a vendor without idle markers;
   *  hasAgent keeps the conservative review-delivery interpretation. */
  paneStateOf(
    paneKey: string,
  ): Promise<PaneState & { agentPresent?: boolean; idleSupported?: boolean }>;
  /** Register any successful external paste so reviews wait for fresh output. */
  notePaste(paneKey: string): void;
  onChanged(cb: (prKey: PrKey | null) => void): () => void;
  onNotify(cb: (e: ReviewNotify) => void): () => void;
  /** Resolves once no evaluation is running or queued. */
  whenIdle(): Promise<void>;
  dispose(): void;
};

function defaultTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The last `count` lines of `text`, without splitting the whole log. */
export function lastLinesOf(text: string, count: number): string {
  let at = text.length;
  for (let i = 0; i < count; i++) {
    const nl = text.lastIndexOf("\n", at - 1);
    if (nl === -1) return text;
    at = nl;
  }
  return text.slice(at + 1);
}

const lower = (key: string): string => key.toLowerCase();

export function createReviewService(deps: ReviewServiceDeps): ReviewService {
  const startedAt = deps.now();
  const fmtTime = deps.fmtTime ?? defaultTime;
  const changedListeners = new Set<(prKey: PrKey | null) => void>();
  const notifyListeners = new Set<(e: ReviewNotify) => void>();

  let ghStatus: GhStatus | null = null;
  /** When the store was last pruned; unset until the first clean tick. */
  let lastPruneAt: number | undefined;
  const repoErrors = new Map<string, string>();
  let rateLimitedUntil: number | null = null;
  let truncated: string[] = [];
  let lastOkAt: number | null = null;
  /** Known PRs, keyed by lowercased prKey (gh's casing is kept on the PR).
   *  Replaced by reference on every poll, never cleared and refilled, so a
   *  read that took a snapshot is never torn by the next tick. */
  let prs = new Map<string, PullRequest>();
  /** What the last push already told the page (R2: push on a change of the
   *  derived output, not because a tick ran). */
  let lastStatusSig: string | undefined;
  let lastListSig: string | undefined;
  const lastStamps = new Map<string, string>();
  /** A prs event arrived whose derived output has not been compared yet. */
  let derivedDirty = false;
  const links = new Map<string, LinkResult>();
  const waits = new Map<string, ReviewWaitReason>();
  /** Instructions waiting for the gate, by id; loaded from the store at start. */
  const pending = new Map<string, ReviewInstruction>();
  /** Why each waiting instruction was last held back. */
  const instructionWaits = new Map<string, DeliveryWait>();

  const lastOutput = new Map<string, number>();
  /** Panes pasted into that have printed nothing since, with the paste time. */
  const awaitingOutput = new Map<string, number>();
  /** Comment keys pasted in this process — never pasted again, even when the
   *  store failed to record the delivery. */
  const pastedIds = new Set<string>();
  const seenPanes = new Set<string>();
  const quietTimers = new Map<string, () => void>();
  /** `missAt` is set once the lookup found no repository (or failed). */
  const repoCache = new Map<string, { value: Promise<string | undefined>; missAt?: number }>();
  /** Repositories that failed in the current poller tick (repo-error precedes prs). */
  const tickErrors = new Set<string>();
  const branchCache = new Map<string, { at: number; value: Promise<string | undefined> }>();
  /** First time each queued comment was seen waiting on no-link/no-agent/unsupported. */
  const waitingSince = new Map<string, number>();

  let disposed = false;
  let chain: Promise<unknown> = Promise.resolve();
  let queuedRun: Promise<void> | undefined;
  let cancelSafety: (() => void) | undefined;

  const changed = (key: PrKey | null): void => {
    for (const cb of changedListeners) cb(key);
  };
  /** Every notice goes through the gate: quiet hours hold it, a burst for one PR groups. */
  const notifyGate = createReviewNotifyGate({
    now: deps.now,
    schedule: deps.schedule,
    quietHours: () => deps.config().quietHours,
    emit: (e) => {
      for (const cb of notifyListeners) cb(e);
    },
  });
  const notify = (e: ReviewNotify): void => notifyGate.push(e);
  /** The CI / approval / conflict state each PR had at the last listing (memory only,
   *  so a restart is a first sighting and never notifies). */
  let lastSignals = new Map<string, PrSignals>();

  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn);
    chain = run.catch((error: unknown) => {
      console.error(`reviews: ${error instanceof Error ? error.message : String(error)}`);
    });
    return run;
  }

  /** Coalesced evaluation: at most one queued behind the running one. */
  function requestEvaluation(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (queuedRun !== undefined) return queuedRun;
    const run = exclusive(async () => {
      queuedRun = undefined;
      if (!disposed) {
        await evaluate();
        await syncDerived();
      }
    });
    queuedRun = run.catch(() => {});
    return queuedRun;
  }

  function armSafety(): void {
    if (disposed) return;
    cancelSafety = deps.schedule(() => {
      void requestEvaluation();
      armSafety();
    }, REVIEW_SAFETY_MS);
  }

  function repoOf(cwd: string): Promise<string | undefined> {
    const hit = repoCache.get(cwd);
    if (
      hit !== undefined &&
      (hit.missAt === undefined || deps.now() - hit.missAt < REPO_MISS_TTL_MS)
    ) {
      return hit.value;
    }
    const entry: { value: Promise<string | undefined>; missAt?: number } = {
      value: deps.gh.repoOf(cwd).catch(() => undefined),
    };
    // A miss is only reused briefly: gh may be logged in, or the remote added, later.
    entry.value = entry.value.then((repo) => {
      if (repo === undefined) entry.missAt = deps.now();
      return repo;
    });
    repoCache.set(cwd, entry);
    return entry.value;
  }

  function branchOf(cwd: string): Promise<string | undefined> {
    const now = deps.now();
    const hit = branchCache.get(cwd);
    if (hit !== undefined && now - hit.at < BRANCH_TTL_MS) return hit.value;
    const value = deps.branchOf(cwd).catch(() => undefined);
    branchCache.set(cwd, { at: now, value });
    return value;
  }

  async function paneFacts(): Promise<PaneFacts[]> {
    return Promise.all(
      deps.shells.panes().map(async ({ paneKey, exited }): Promise<PaneFacts> => {
        if (exited) return { paneKey, exited };
        const cwd = deps.terminal.paneCwd(paneKey);
        if (cwd === undefined) return { paneKey, exited };
        const [repo, branch] = await Promise.all([repoOf(cwd), branchOf(cwd)]);
        return {
          paneKey,
          exited,
          ...(repo === undefined ? {} : { repo }),
          ...(branch === undefined ? {} : { branch }),
        };
      }),
    );
  }

  async function paneStateOf(paneKey: string): ReturnType<ReviewService["paneStateOf"]> {
    const [processes, paused] = await Promise.all([deps.scanAgents(), deps.store.paused()]);
    const now = deps.now();
    // The newest agent in the pane is the one at its prompt (an agent
    // started from inside another's shell tool is its child). Only one in
    // the terminal's foreground process group counts: a job sent to the
    // background (`claude &`, bg) is not where a paste lands — the shell or
    // another job is — so it reads as no agent at all.
    const found = processes
      .filter((p) => p.terminalPaneKey === paneKey && p.foreground === true)
      .sort((a, b) => b.startedAt - a.startedAt)[0];
    const vendor =
      found === undefined ? undefined : deps.agents().find((a) => a.id === found.agentId)?.vendor;
    const tail = lastLinesOf(
      deps.screenText?.(paneKey) ?? deps.shells.log(paneKey),
      REVIEW_TAIL_LINES,
    );
    const pastedAt = awaitingOutput.get(paneKey);
    // The paste is not on screen yet: the tail still shows the box it was
    // pasted into, empty. Until the pane prints again it is busy.
    const holding = pastedAt !== undefined && now - pastedAt < REVIEW_PASTE_HOLD_MS;
    const read = readAgentInputState(tail, vendor ?? "");
    const input = holding && read === "idle-input" ? "busy" : read;
    const keystroke = deps.terminal.lastKeystrokeAt(paneKey);
    return {
      agentPresent: found !== undefined,
      idleSupported: vendor !== undefined && Object.hasOwn(AGENT_INPUT_MARKERS, vendor),
      // Unsupported vendors are a distinct refusal, even for forced delivery.
      // Plans continue to use agentPresent and idleSupported independently.
      unsupported:
        found !== undefined &&
        (vendor === undefined || !Object.hasOwn(AGENT_INPUT_MARKERS, vendor)),
      hasAgent:
        found !== undefined &&
        vendor !== undefined &&
        (input !== "unknown" || !Object.hasOwn(AGENT_INPUT_MARKERS, vendor)),
      input,
      draft: vendor === undefined ? false : inputLineHasDraft(tail, vendor),
      quietMs: now - (lastOutput.get(paneKey) ?? startedAt),
      sinceKeystrokeMs: keystroke === undefined ? Number.POSITIVE_INFINITY : now - keystroke,
      paused: paused.has(paneKey),
    };
  }

  function notePaste(paneKey: string): void {
    const at = deps.now();
    lastOutput.set(paneKey, at);
    awaitingOutput.set(paneKey, at);
  }

  /** Writes `text` as one bracketed paste; false when the write threw. */
  function paste(paneKey: string, text: string): boolean {
    // dispose() may have run while this evaluation awaited the scan.
    if (disposed) return false;
    try {
      deps.shells.write(paneKey, bracketedSubmit(text));
      notePaste(paneKey);
      return true;
    } catch (error) {
      console.error(
        `reviews: write to ${paneKey} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  /** Delivers one PR's queued comments if the gate allows; returns the plan's verdict. */
  async function deliverPr(
    key: string,
    queued: QueuedComment[],
    link: LinkResult,
    force: boolean,
  ): Promise<DeliveryOutcome> {
    const pr = prs.get(key);
    if (pr === undefined) return { sent: false, wait: "no-link" };
    // The scan inside paneStateOf runs right here, immediately before the
    // write: nothing else awaits between it and shells.write.
    const pane = link.kind === "linked" ? await paneStateOf(link.paneKey) : undefined;
    const plan = planDelivery({
      now: deps.now(),
      queued,
      link,
      ...(pane === undefined ? {} : { pane }),
      batchMs: deps.config().batchSeconds * 1000,
      force,
    });
    if ("wait" in plan) return { sent: false, wait: plan.wait };
    if (link.kind !== "linked") return { sent: false, wait: "no-link" };
    const message = buildCommentsMessage(
      pr,
      plan.send.map((q) => q.comment),
      fmtTime,
    );
    if (!paste(link.paneKey, message)) return { sent: false, wait: "busy" };
    const ids = plan.send.map((q) => reviewCommentKey(q.prKey, q.comment.kind, q.comment.id));
    for (const id of ids) pastedIds.add(id);
    try {
      await deps.store.markDelivered(ids, link.paneKey, deps.now());
    } catch (error) {
      console.error(
        `reviews: pasted but could not record delivery: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return { sent: true };
  }

  /** The same gate for an instruction: one synthetic, already-batched item. */
  async function deliverInstruction(
    item: ReviewInstruction,
    pr: PullRequest,
    link: LinkResult,
  ): Promise<DeliveryOutcome> {
    const target: LinkResult =
      item.paneKey === undefined
        ? link
        : deps.shells.panes().some((p) => p.paneKey === item.paneKey && !p.exited)
          ? { kind: "linked", paneKey: item.paneKey, how: "manual" }
          : { kind: "none" };
    const pane = target.kind === "linked" ? await paneStateOf(target.paneKey) : undefined;
    const synthetic: QueuedComment = {
      prKey: item.prKey,
      comment: {
        id: "instruction",
        kind: "issue",
        author: "",
        isBot: false,
        body: "",
        createdAt: 0,
      },
      state: "queued",
    };
    const plan = planDelivery({
      now: deps.now(),
      queued: [synthetic],
      link: target,
      ...(pane === undefined ? {} : { pane }),
      batchMs: 0,
      force: false,
    });
    if ("wait" in plan) return { sent: false, wait: plan.wait };
    if (target.kind !== "linked") return { sent: false, wait: "no-link" };
    const text = item.kind === "review" ? reviewInstruction(pr) : summaryInstruction(pr);
    return paste(target.paneKey, text) ? { sent: true } : { sent: false, wait: "busy" };
  }

  async function trackQueuedNotify(
    key: string,
    queued: QueuedComment[],
    wait: DeliveryWait,
  ): Promise<void> {
    const ids = queued.map((q) => reviewCommentKey(q.prKey, q.comment.kind, q.comment.id));
    if (
      wait !== "no-link" &&
      wait !== "no-agent" &&
      wait !== "unsupported" &&
      wait !== "ambiguous"
    ) {
      for (const id of ids) waitingSince.delete(id);
      return;
    }
    const now = deps.now();
    const due: string[] = [];
    for (const id of ids) {
      const since = waitingSince.get(id) ?? now;
      waitingSince.set(id, since);
      if (
        now - since >= REVIEW_QUEUED_NOTIFY_MS &&
        !(await deps.store.wasNotified(`queued|${id}`))
      ) {
        due.push(id);
      }
    }
    if (due.length === 0) return;
    for (const id of due) await deps.store.markNotified(`queued|${id}`);
    const pr = prs.get(key);
    if (deps.config().notify.queued && pr !== undefined) {
      notify({ kind: "review-queued", pr: makePrKey(pr.repo, pr.number) });
    }
  }

  /** Forgets an instruction (memory first, so a read never shows it again),
   *  then removes it from the store. Pushes the PR's change. */
  async function dropInstruction(item: ReviewInstruction): Promise<boolean> {
    const had = pending.delete(item.id);
    instructionWaits.delete(item.id);
    let stored = false;
    try {
      stored = await deps.store.dropInstruction(item.id);
    } catch (error) {
      console.error(
        `reviews: could not remove an instruction: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (had || stored) changed(item.prKey);
    return had || stored;
  }

  /** Drops every instruction asked for more than a day ago. */
  async function expireInstructions(): Promise<void> {
    const now = deps.now();
    for (const item of [...pending.values()]) {
      if (now - item.at > REVIEW_INSTRUCTION_TTL_MS) await dropInstruction(item);
    }
  }

  function instructionsOf(key: string): ReviewInstruction[] {
    return [...pending.values()]
      .filter((i) => lower(i.prKey) === key)
      .sort((a, b) => a.at - b.at || (a.kind < b.kind ? -1 : 1));
  }

  /** One pass over every PR; `forceKey` is a lowercased prKey for "Deliver now". */
  async function evaluate(forceKey?: string): Promise<DeliveryOutcome | undefined> {
    let forced: DeliveryOutcome | undefined;
    await expireInstructions();
    const cfg = deps.config();
    // Listen off: nothing is pasted, whatever is queued (read live each pass).
    if (!cfg.enabled) return forceKey === undefined ? undefined : { sent: false, wait: "paused" };
    const queuedAll = await deps.store.listQueued();
    const byPr = new Map<string, QueuedComment[]>();
    for (const q of queuedAll) {
      if (q.state !== "queued") continue;
      if (pastedIds.has(reviewCommentKey(q.prKey, q.comment.kind, q.comment.id))) continue;
      const key = lower(q.prKey);
      const list = byPr.get(key) ?? [];
      list.push(q);
      byPr.set(key, list);
    }
    const snapshot = [...prs];
    if (snapshot.length === 0) return undefined;

    const [facts, manualRaw] = await Promise.all([paneFacts(), deps.store.manualLinks()]);
    for (const pane of facts) if (!pane.exited) rememberRepo(pane);

    for (const [key, pr] of snapshot) {
      const canonical = makePrKey(pr.repo, pr.number);
      const link = resolveLink(pr, facts, manualFor(manualRaw, canonical), cfg.autoLink);
      const before = JSON.stringify([links.get(key), waits.get(key)]);
      links.set(key, link);

      const queued = byPr.get(key) ?? [];
      if (queued.length === 0) {
        waits.delete(key);
      } else {
        const outcome = await deliverPr(key, queued, link, key === forceKey);
        if (key === forceKey) forced = outcome;
        if (outcome.sent) {
          waits.delete(key);
          for (const q of queued)
            waitingSince.delete(reviewCommentKey(q.prKey, q.comment.kind, q.comment.id));
        } else {
          if (outcome.wait === "nothing") waits.delete(key);
          else waits.set(key, outcome.wait);
          await trackQueuedNotify(key, queued, outcome.wait);
        }
        if (outcome.sent) changed(canonical);
      }

      for (const instruction of instructionsOf(key)) {
        const outcome = await deliverInstruction(instruction, pr, link);
        if (outcome.sent) await dropInstruction(instruction);
        else instructionWaits.set(instruction.id, outcome.wait);
      }

      if (JSON.stringify([links.get(key), waits.get(key)]) !== before) changed(canonical);
    }
    return forced;
  }

  // The store keeps prKeys as gh wrote them; lookups ignore case.
  function manualFor(
    raw: ReadonlyMap<PrKey, string | null>,
    canonical: PrKey,
  ): Map<PrKey, string | null> {
    const out = new Map<PrKey, string | null>();
    for (const [k, v] of raw) if (lower(k) === lower(canonical)) out.set(canonical, v);
    return out;
  }

  const knownRepos = new Set<string>();
  function rememberRepo(pane: PaneFacts): void {
    if (pane.repo !== undefined) knownRepos.add(pane.repo);
  }

  /** Looks up every configured project directory's repository (live config). */
  function discoverProjects(): Promise<unknown> {
    return Promise.allSettled(
      deps.projectDirs().map((dir) =>
        repoOf(dir).then((repo) => {
          if (repo !== undefined) knownRepos.add(repo);
        }),
      ),
    );
  }

  /** Repositories to poll: configured ones, plus those of project dirs and open panes. */
  function pollRepos(): string[] {
    // Picks up projects added in Settings; a new one is polled from the next tick.
    void discoverProjects();
    return currentRepos();
  }

  /** The repositories the poller read on its latest tick. */
  let lastPolled = new Set<string>();
  function currentRepos(): string[] {
    // Everything here is synchronous: no await between reading the config,
    // the known repositories and the result.
    const cfg = deps.config();
    const out = new Map<string, string>();
    for (const [repo, on] of Object.entries(cfg.repos)) if (on) out.set(lower(repo), repo);
    for (const repo of knownRepos) if (!out.has(lower(repo))) out.set(lower(repo), repo);
    return [...out.values()];
  }
  const missedByPoll = (): boolean => currentRepos().some((r) => !lastPolled.has(lower(r)));

  function onPollerEvent(event: ReviewPollerEvent): void {
    if (disposed) return;
    const cfg = deps.config();
    switch (event.kind) {
      case "status":
        ghStatus = event.status;
        void exclusive(pushStatusIfChanged);
        return;
      case "repo-error":
        repoErrors.set(event.repo, event.message);
        tickErrors.add(lower(event.repo));
        void exclusive(pushStatusIfChanged);
        return;
      case "rate-limited":
        rateLimitedUntil = event.until;
        void exclusive(pushStatusIfChanged);
        return;
      case "prs": {
        rateLimitedUntil = null;
        truncated = [...(event.truncated ?? [])];
        lastOkAt = deps.now();
        // Only repos that listed this tick lose their error; a failed repo
        // keeps its last known PRs (and so its links and queue).
        for (const repo of repoErrors.keys()) {
          if (!tickErrors.has(lower(repo))) repoErrors.delete(repo);
        }
        const kept = [...prs.values()].filter((pr) => tickErrors.has(lower(pr.repo)));
        const erroredRepos = new Set(tickErrors);
        tickErrors.clear();
        // What listed without error is seen now (a failed repo's kept PRs are
        // not, or an outage would age them); a tick with gh ok may prune.
        const seenKeys = event.prs
          .filter((pr) => !erroredRepos.has(lower(pr.repo)))
          .map((pr) => makePrKey(pr.repo, pr.number));
        // A repo that failed, or that the poller has not listed yet, cannot say what is
        // gone: its PRs stay out of the prune (the rest still prune).
        // Repos the poller carried over without listing (a rate limit) are skipped too.
        const unlisted = new Set((event.unlisted ?? []).map(lower));
        const skipRepos = new Set([...erroredRepos, ...unlisted]);
        for (const repo of currentRepos())
          if (!lastPolled.has(lower(repo))) skipRepos.add(lower(repo));
        void exclusive(() => markSeenAndPrune(seenKeys, [...skipRepos]));
        const next = new Map<string, PullRequest>();
        for (const pr of [...kept, ...event.prs])
          next.set(lower(makePrKey(pr.repo, pr.number)), pr);
        prs = next;
        detectTransitions(event.prs, skipRepos);
        // A PR gone from a listing that worked takes its waiting instructions
        // with it; a repo that failed this tick keeps them.
        for (const item of [...pending.values()]) {
          const repo = lower(item.prKey.slice(0, item.prKey.lastIndexOf("#")));
          // Only a repo that listed this tick (polled, no error) can say it is gone.
          if (
            !next.has(lower(item.prKey)) &&
            !erroredRepos.has(repo) &&
            !unlisted.has(repo) &&
            lastPolled.has(repo)
          ) {
            void exclusive(async () => {
              // Not a newer request that took this one's place.
              if (pending.get(item.id) === item) await dropInstruction(item);
            });
          }
        }
        // The pushes follow the evaluation that reads the new map, and only
        // for what differs from the last push (syncDerived).
        derivedDirty = true;
        void requestEvaluation();
        return;
      }
      case "comments":
        // A new inline comment may start a thread the cached list does not know yet.
        threadCache.delete(lower(event.prKey));
        if (cfg.notify.comment) notify({ kind: "review-comment", pr: event.prKey });
        changed(event.prKey);
        void requestEvaluation();
        return;
      case "review-requested":
        if (cfg.notify.requested) {
          notify({ kind: "review-requested", pr: makePrKey(event.pr.repo, event.pr.number) });
        }
        changed(makePrKey(event.pr.repo, event.pr.number));
        return;
      default:
        // A newer poller's event kind this service does not know: ignored.
        return;
    }
  }

  const NOTIFY_SWITCH = {
    "review-ci-failed": "ciFailed",
    "review-approved": "approved",
    "review-conflict": "conflicts",
  } as const;

  /** Whether each PR was a stale request at the last listing (memory only: a restart is a
   *  first sighting, so an already-stale PR is never announced). */
  let lastStale = new Map<string, boolean>();
  /** When each PR last raised a stale notice: at most one per 24 h. */
  const staleNoticeAt = new Map<string, number>();

  /** On each listing: what changed on my PRs since the last one, and requests that just went
   *  stale. `skipRepos` (failed, unlisted or not yet polled) keep what they last said. */
  function detectTransitions(listed: readonly PullRequest[], skipRepos: ReadonlySet<string>) {
    const cfg = deps.config();
    const at = deps.now();
    const nextSignals = new Map<string, PrSignals>();
    const nextStale = new Map<string, boolean>();
    const repoOfKey = (key: string): string => lower(key.slice(0, key.lastIndexOf("#")));
    for (const [key, signals] of lastSignals) {
      if (skipRepos.has(repoOfKey(key))) nextSignals.set(key, signals);
    }
    for (const [key, stale] of lastStale) {
      if (skipRepos.has(repoOfKey(key))) nextStale.set(key, stale);
    }
    const newlyStale: PrKey[] = [];
    for (const pr of listed) {
      if (skipRepos.has(lower(pr.repo))) continue;
      const prKey = makePrKey(pr.repo, pr.number);
      const key = lower(prKey);
      const signals = carrySignals(lastSignals.get(key), {
        role: pr.role,
        ...(pr.checks !== undefined ? { checks: pr.checks } : {}),
        ...(pr.reviewDecision !== undefined ? { reviewDecision: pr.reviewDecision } : {}),
        ...(pr.mergeable !== undefined ? { mergeable: pr.mergeable } : {}),
      });
      for (const kind of reviewTransitions(lastSignals.get(key), signals)) {
        if (cfg.notify[NOTIFY_SWITCH[kind]]) notify({ kind, pr: prKey });
      }
      nextSignals.set(key, signals);
      const stale = isStaleRequest(pr, at);
      nextStale.set(key, stale);
      if (stale && lastStale.get(key) === false) {
        const last = staleNoticeAt.get(key);
        if (last === undefined || at - last >= 86_400_000) {
          staleNoticeAt.set(key, at);
          newlyStale.push(prKey);
        }
      }
    }
    lastSignals = nextSignals;
    lastStale = nextStale;
    for (const key of staleNoticeAt.keys()) if (!nextStale.has(key)) staleNoticeAt.delete(key);
    if (!cfg.notify.stale || newlyStale.length === 0) return;
    const [only] = newlyStale;
    if (newlyStale.length === 1 && only !== undefined) notify({ kind: "review-stale", pr: only });
    else notify({ kind: "review-stale", count: newlyStale.length });
  }

  async function markSeenAndPrune(
    seenKeys: readonly PrKey[],
    skipRepos: readonly string[],
  ): Promise<void> {
    const at = deps.now();
    if (seenKeys.length > 0) await deps.store.markSeen(seenKeys, at);
    if (
      ghStatus?.kind !== "ok" ||
      (lastPruneAt !== undefined && at - lastPruneAt < REVIEW_PRUNE_EVERY_MS)
    )
      return;
    // Set first: a failing prune is tried again tomorrow, not every tick.
    lastPruneAt = at;
    await deps.store.prune(at, skipRepos);
  }

  async function buildStatus(): Promise<ReviewStatus> {
    return {
      paused: [...(await deps.store.paused())],
      repos: currentRepos(),
      gh: ghStatus,
      enabled: deps.config().enabled,
      repoErrors: Object.fromEntries(repoErrors),
      rateLimitedUntil,
      lastOkAt,
      intervalSeconds: deps.config().intervalSeconds,
      truncated,
    };
  }

  /** The status without what changes on every tick (the last good read's time). */
  const statusSignature = (status: ReviewStatus): string =>
    JSON.stringify(status, (key, value: unknown) => (key === "lastOkAt" ? undefined : value));

  /** The list's items without `lastActivity`, which moves with every comment. */
  const listSignature = (items: readonly ReviewListItem[]): string =>
    JSON.stringify(items.map(({ lastActivity: _lastActivity, ...rest }) => rest));

  /** What a thread shows, cheaply: a changed count, newest comment, body
   *  length or any state moves it, so a history-only write is seen. */
  function threadStamp(thread: readonly QueuedComment[]): string {
    let newest = 0;
    let bodies = 0;
    for (const q of thread) {
      newest = Math.max(newest, q.comment.createdAt);
      bodies += q.comment.body.length;
    }
    return `${thread.length}|${newest}|${bodies}|${thread.map((q) => q.state).join(",")}`;
  }

  /** `changed(null)` only when the status differs from the last one pushed. */
  async function pushStatusIfChanged(): Promise<void> {
    const sig = statusSignature(await buildStatus());
    if (sig === lastStatusSig) return;
    lastStatusSig = sig;
    changed(null);
  }

  /** After a prs event: push the list when it changed, and each PR whose
   *  thread changed. Runs behind the evaluation, so links are current. */
  async function syncDerived(): Promise<void> {
    if (!derivedDirty) return;
    derivedDirty = false;
    await pushStatusIfChanged();
    const { items, stamps } = await derive([...prs]);
    if (disposed) return;
    const sig = listSignature(items);
    const listChanged = sig !== lastListSig;
    lastListSig = sig;
    const touched: PrKey[] = [];
    for (const [key, { canonical, stamp }] of stamps) {
      const before = lastStamps.get(key);
      lastStamps.set(key, stamp);
      // A PR seen for the first time is covered by the list push.
      if (before !== undefined && before !== stamp) touched.push(canonical);
    }
    for (const key of [...lastStamps.keys()]) if (!stamps.has(key)) lastStamps.delete(key);
    if (listChanged) changed(null);
    for (const canonical of touched) changed(canonical);
  }

  /** The tracked PR thread for this PR (case-insensitive repo#number) and its fix room, from one
   *  read of the people PRs; the room only when there is a thread. */
  function prThreadWithRoom(pr: PullRequest): {
    prThread?: ReviewPrThread;
    fixRoom?: { team: string; state: string };
  } {
    const wanted = `${pr.repo}#${pr.number}`.toLowerCase();
    const hit = deps.prThreads?.().find((t) => `${t.repo}#${t.number}`.toLowerCase() === wanted);
    if (hit === undefined) return {};
    const status = hit.status ?? "none";
    const done = status === "merged" || status === "closed";
    return {
      prThread: {
        conv: hit.conv,
        root: hit.root,
        status,
        turn: done ? "none" : (hit.turn ?? "none"),
        ...(hit.canOpenFixRoom === false ? { canOpenFixRoom: false as const } : {}),
      },
      ...(hit.fixRoom === undefined
        ? {}
        : { fixRoom: { team: hit.fixRoom.team, state: hit.fixRoom.state } }),
    };
  }

  function fixRoomOfPr(pr: PullRequest): { team: string; state: string } | undefined {
    return prThreadWithRoom(pr).fixRoom;
  }

  /** The list's items and each PR's thread stamp, from one thread read per PR
   *  over a snapshot taken before any await. */
  async function derive(snapshot: readonly [string, PullRequest][]): Promise<{
    items: ReviewListItem[];
    stamps: Map<string, { canonical: PrKey; stamp: string }>;
  }> {
    const items: ReviewListItem[] = [];
    const stamps = new Map<string, { canonical: PrKey; stamp: string }>();
    const threads = await deps.store.threads(
      snapshot.map(([, pr]) => makePrKey(pr.repo, pr.number)),
    );
    for (const [key, pr] of snapshot) {
      const canonical = makePrKey(pr.repo, pr.number);
      const thread = threads.get(canonical) ?? [];
      let lastActivity = 0;
      for (const q of thread) {
        lastActivity = Math.max(lastActivity, q.comment.createdAt, q.deliveredAt ?? 0);
      }
      const link = links.get(key) ?? { kind: "none" as const };
      const queued = thread.filter((q) => q.state === "queued").length;
      const waitReason = waits.get(key) ?? null;
      const { prThread, fixRoom } = prThreadWithRoom(pr);
      items.push({
        pr: withoutDetails(pr),
        link,
        queued,
        delivered: thread.filter((q) => q.state === "delivered").length,
        waitReason,
        lastActivity,
        pending: instructionsOf(key).length,
        group: reviewGroup(pr),
        attention: reviewAttention({
          pr,
          queued,
          linked: link.kind === "linked",
          waitReason,
          ...(prThread === undefined ? {} : { prThreadTurn: prThread.turn }),
        }),
        stale: isStaleRequest(pr, deps.now()),
        ...(prThread === undefined ? {} : { prThread }),
        ...(fixRoom === undefined ? {} : { fixRoom }),
      });
      stamps.set(key, { canonical, stamp: threadStamp(thread) });
    }
    return { items: items.sort(compareReviewItems), stamps };
  }

  const poller = deps.createPoller({
    gh: deps.gh,
    store: deps.store,
    config: deps.config,
    repos: () => {
      const repos = pollRepos();
      lastPolled = new Set(repos.map(lower));
      return repos;
    },
    schedule: deps.schedule,
    now: deps.now,
    onEvent: onPollerEvent,
  });

  /** Checkouts waiting for a new pane's first output, by paneKey. */
  const outputWaiters = new Map<string, () => void>();
  /** Review threads per PR, with when they were read; a promise so concurrent reads share one call. */
  const threadCache = new Map<
    string,
    { at: number; value: Promise<ReviewThreadInfo[] | undefined> }
  >();

  const stopOutput = deps.shells.onOutput(({ paneKey }) => {
    if (disposed) return;
    const waiter = outputWaiters.get(paneKey);
    if (waiter !== undefined) {
      outputWaiters.delete(paneKey);
      waiter();
    }
    lastOutput.set(paneKey, deps.now());
    awaitingOutput.delete(paneKey);
    if (!seenPanes.has(paneKey)) {
      seenPanes.add(paneKey);
      void requestEvaluation();
    }
    quietTimers.get(paneKey)?.();
    quietTimers.set(
      paneKey,
      deps.schedule(() => {
        quietTimers.delete(paneKey);
        void requestEvaluation();
      }, REVIEW_QUIET_MS),
    );
  });
  const stopExit = deps.shells.onShellExit(({ paneKey }) => {
    if (disposed) return;
    seenPanes.delete(paneKey);
    lastOutput.delete(paneKey);
    awaitingOutput.delete(paneKey);
    quietTimers.get(paneKey)?.();
    quietTimers.delete(paneKey);
    // Pane keys are reused (tab-N restarts each launch): a link or pause
    // to a pane that is gone must not follow its key to a new pane.
    void exclusive(async () => {
      await deps.store.forgetPanes((key) => key === paneKey);
      for (const item of [...pending.values()]) {
        if (item.paneKey !== paneKey) continue;
        const { paneKey: _gone, ...unpinned } = item;
        pending.set(item.id, unpinned);
        await deps.store.putInstruction(unpinned);
        changed(item.prKey);
      }
      changed(null);
    });
    void requestEvaluation();
  });

  // Links and pauses saved for panes that are not live now (a previous
  // launch's tab-N) are dropped before the first evaluation reads them.
  void exclusive(async () => {
    const live = new Set(
      deps.shells
        .panes()
        .filter((p) => !p.exited)
        .map((p) => p.paneKey),
    );
    await deps.store.forgetPanes((key) => !live.has(key));
  });
  // Instructions that were still waiting when the app last closed.
  const instructionsLoaded = exclusive(async () => {
    try {
      for (const stored of await deps.store.instructions()) {
        // Pane keys are reused across launches: a pinned request follows the
        // unpinned rule instead of landing in whatever has that key now.
        const { paneKey: _gone, ...item } = stored;
        pending.set(item.id, item);
        if (stored.paneKey !== undefined) await deps.store.putInstruction(item);
      }
    } catch (error) {
      console.error(
        `reviews: could not read waiting instructions: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  });
  poller.start();
  armSafety();
  // Project repositories are learned up front; the first results should
  // not wait a whole interval for them.
  // A tick already in flight may have read the repo list before discovery
  // finished: then one more poll follows it.
  void discoverProjects().then(async () => {
    if (disposed) return;
    await poller.pollNow().catch(() => {});
    if (!disposed && missedByPoll()) await poller.pollNow().catch(() => {});
  });

  /** The first configured project (config order) whose repository is the PR's, case-insensitive. */
  async function projectFor(pr: PullRequest): Promise<string | undefined> {
    for (const [name, dir] of Object.entries(deps.projects())) {
      if ((await repoOf(dir))?.toLowerCase() === pr.repo.toLowerCase()) return name;
    }
    return undefined;
  }

  /** What "Send findings" posts with nothing ticked: waiting or history comments that are not
   *  held, not bots or Jarvis's own, not in a resolved or outdated thread, and, under the
   *  collaborators rule, from a trusted author. Ticking a comment is the only way past this. */
  function defaultFindingIds(
    comments: readonly QueuedComment[],
    threads: readonly ReviewThreadInfo[] | undefined,
  ): string[] {
    const trustAll = deps.config().trust === "anyone";
    const byId = new Map(comments.map((q) => [q.comment.id, q.comment]));
    const rootOf = (c: ReviewComment): string => {
      let at = c;
      const seen = new Set<string>([at.id]);
      while (at.inReplyTo !== undefined) {
        const parent = byId.get(at.inReplyTo);
        if (parent === undefined || seen.has(parent.id)) break;
        seen.add(parent.id);
        at = parent;
      }
      return at.id;
    };
    const out: string[] = [];
    for (const q of comments) {
      const c = q.comment;
      if (q.state !== "queued" && q.state !== "history") continue;
      if (q.held === true || c.isBot || c.body.includes(REVIEW_MARKER)) continue;
      if (!trustAll && !TRUSTED_ASSOCIATIONS.has(c.association ?? "NONE")) continue;
      if (c.kind === "review-inline") {
        // Without GitHub's thread state an inline comment cannot be shown to be open.
        const info = threads?.find((t) => t.rootCommentId === rootOf(c));
        if (info === undefined || info.resolved || info.outdated) continue;
      }
      out.push(c.id);
    }
    return out;
  }

  function threadsOf(pr: PullRequest): Promise<ReviewThreadInfo[] | undefined> {
    const key = lower(makePrKey(pr.repo, pr.number));
    const hit = threadCache.get(key);
    if (hit !== undefined && deps.now() - hit.at < REVIEW_THREADS_TTL_MS) return hit.value;
    const entry = { at: deps.now(), value: deps.gh.reviewThreads(pr).catch(() => undefined) };
    threadCache.set(key, entry);
    // A failed read is not kept for the minute: the next open asks again.
    void entry.value.then((value) => {
      if (value === undefined && threadCache.get(key) === entry) threadCache.delete(key);
    });
    return entry.value;
  }

  const failure = (error: unknown): { ok: false; error: string } => ({
    ok: false,
    error:
      (error instanceof Error ? error.message : String(error)).trim().slice(0, 300) || "failed",
  });

  async function checkoutOnce(
    prKey: PrKey,
    pr: PullRequest,
  ): Promise<{ ok: true; paneKey: string } | { ok: false; reason: "no-project" | "failed" }> {
    const project = await projectFor(pr);
    if (project === undefined) return { ok: false, reason: "no-project" };
    const opened = deps.openTerminal(project);
    if (!opened.ok) return { ok: false, reason: "failed" };
    const paneKey = opened.value;
    // Wait for the shell's first output (its prompt), or a fixed delay, whichever is first.
    await new Promise<void>((resolve) => {
      let cancel = () => {};
      const done = () => {
        cancel();
        outputWaiters.delete(paneKey);
        resolve();
      };
      outputWaiters.set(paneKey, done);
      cancel = deps.schedule(done, REVIEW_CHECKOUT_DELAY_MS);
    });
    if (disposed) return { ok: false, reason: "failed" };
    // Typed into a visible user pane (shell input, not a gh child process); number is an integer.
    deps.shells.write(paneKey, `gh pr checkout ${Number(pr.number)}\r`);
    notePaste(paneKey);
    await setLink(prKey, paneKey);
    return { ok: true, paneKey };
  }

  /** PRs with a checkout in flight. */
  const checkingOut = new Set<string>();

  async function setLink(prKey: PrKey, paneKey: string | null): Promise<void> {
    const pr = prs.get(lower(prKey));
    await exclusive(() =>
      deps.store.setManualLink(pr === undefined ? prKey : makePrKey(pr.repo, pr.number), paneKey),
    );
    changed(prKey);
    await requestEvaluation();
  }

  function prOrThrow(prKey: PrKey): PullRequest {
    const pr = prs.get(lower(prKey));
    if (pr === undefined) throw new Error(`Unknown pull request: ${prKey}`);
    return pr;
  }

  async function queueInstruction(
    kind: ReviewInstruction["kind"],
    pr: PullRequest,
    paneKey?: string,
  ): Promise<InstructionOutcome> {
    return exclusive(async () => {
      const prKey = makePrKey(pr.repo, pr.number);
      const key = lower(prKey);
      const id = instructionId(kind, prKey);
      // One per kind per PR: a repeat changes nothing and says so.
      const waiting = pending.get(id);
      if (waiting !== undefined && deps.now() - waiting.at > REVIEW_INSTRUCTION_TTL_MS) {
        await dropInstruction(waiting);
      }
      if (pending.has(id)) {
        return {
          sent: false,
          wait: instructionWaits.get(id) ?? "busy",
          pendingId: id,
          duplicate: true,
        } as const;
      }
      const item: ReviewInstruction = {
        id,
        prKey,
        kind,
        ...(paneKey === undefined ? {} : { paneKey }),
        at: deps.now(),
      };
      // Listen off: kept for when it is back on, never pasted now.
      const outcome: DeliveryOutcome = !deps.config().enabled
        ? { sent: false, wait: "paused" }
        : await deliverInstruction(item, pr, links.get(key) ?? { kind: "none" });
      if (outcome.sent) return { sent: true } as const;
      await deps.store.putInstruction(item);
      pending.set(id, item);
      instructionWaits.set(id, outcome.wait);
      changed(prKey);
      return { sent: false, wait: outcome.wait, pendingId: id, duplicate: false } as const;
    });
  }

  async function countsFor(prKey: PrKey): Promise<QueuedComment[]> {
    const pr = prs.get(lower(prKey));
    return pr === undefined ? [] : deps.store.thread(makePrKey(pr.repo, pr.number));
  }

  return {
    status: buildStatus,

    async list() {
      // The snapshot is taken before the first await: a prs event arriving
      // during the reads replaces the map, it does not tear this listing.
      const snapshot = [...prs];
      await instructionsLoaded;
      return (await derive(snapshot)).items;
    },

    prUrl: (prKey) => prs.get(lower(prKey))?.url,

    async thread(prKey) {
      await instructionsLoaded;
      const key = lower(prKey);
      const pr = prs.get(key);
      if (pr === undefined) return undefined;
      const comments = await deps.store.thread(makePrKey(pr.repo, pr.number));
      // Thread state only matters where there are inline comments to resolve.
      const threads = comments.some((q) => q.comment.kind === "review-inline")
        ? await threadsOf(pr)
        : undefined;
      const checkoutProject = await projectFor(pr);
      const { prThread, fixRoom } = prThreadWithRoom(pr);
      return {
        pr,
        ...(prThread === undefined ? {} : { prThread }),
        ...(fixRoom === undefined ? {} : { fixRoom }),
        ...(fixRoom === undefined ? {} : { defaultFindings: defaultFindingIds(comments, threads) }),
        link: links.get(key) ?? { kind: "none" },
        waitReason: waits.get(key) ?? null,
        comments,
        ...(threads === undefined ? {} : { threads }),
        ...(checkoutProject === undefined ? {} : { checkoutProject }),
        pending: instructionsOf(key).map(({ id, kind, at, paneKey }) => ({
          id,
          kind,
          at,
          ...(paneKey === undefined ? {} : { paneKey }),
        })),
      };
    },

    async reply(prKey, body, inReplyTo) {
      const pr = prOrThrow(prKey);
      const canonical = makePrKey(pr.repo, pr.number);
      // GitHub only accepts a reply to a top-level review comment: when the
      // target is itself a reply, post to its parent.
      let target = inReplyTo;
      if (target !== undefined) {
        const known = (await deps.store.thread(canonical)).find((e) => e.comment.id === target);
        if (known?.comment.inReplyTo !== undefined) target = known.comment.inReplyTo;
      }
      const posted =
        target === undefined
          ? await deps.gh.postComment(pr, body)
          : await deps.gh.replyToReviewComment(pr, target, body);
      await deps.store.markOwn(canonical, posted);
      changed(canonical);
      return posted;
    },

    // Link and pause are written through the same queue as a pane exit's
    // forget, so one set on a quickly restarted pane (same key) lands after
    // the old shell's forget instead of being wiped by it.
    link: setLink,

    async pause(paneKey, paused) {
      await exclusive(() => deps.store.setPaused(paneKey, paused));
      changed(null);
      await requestEvaluation();
    },

    async repoOfPane(paneKey) {
      const cwd = deps.terminal.paneCwd(paneKey);
      return cwd === undefined ? undefined : repoOf(cwd);
    },

    async sendFindings(prKey, team, commentIds) {
      const pr = prs.get(lower(prKey));
      if (pr === undefined) return { ok: false, error: "unknown PR" };
      if (deps.postToFixRoom === undefined) return { ok: false, error: "no fix room" };
      // Only this PR's own fix room: the team must be the one its tracked thread carries.
      const room = fixRoomOfPr(pr);
      if (room?.team !== team) return { ok: false, error: "no fix room" };
      // Only a joined or open room takes a post; a closed, offered or denied one does not.
      if (room.state !== "joined" && room.state !== "open") {
        return { ok: false, error: "the fix room is not open" };
      }
      const stored = await deps.store.thread(makePrKey(pr.repo, pr.number));
      // Nothing ticked: the default set, with the trust rule applied here. Ticked ids are the
      // user's own choice, so an outsider's comment goes in, framed as untrusted like the rest.
      const wanted = new Set(
        commentIds.length > 0
          ? commentIds
          : defaultFindingIds(
              stored,
              stored.some((q) => q.comment.kind === "review-inline")
                ? await threadsOf(pr)
                : undefined,
            ),
      );
      const comments = stored
        .filter(
          (q) =>
            wanted.has(q.comment.id) &&
            (q.state === "queued" || q.state === "history") &&
            q.held !== true &&
            !q.comment.body.includes(REVIEW_MARKER),
        )
        .map((q) => q.comment);
      if (comments.length === 0) return { ok: false, error: "nothing to send" };
      try {
        const built = buildFixRoomFindingsParts(pr, comments, fmtTime);
        if (built.included === 0) return { ok: false, error: "findings too long to send" };
        await deps.postToFixRoom(team, built.text);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: (error instanceof Error ? error.message : "").slice(0, 300) || "post failed",
        };
      }
    },

    async requeue(prKey, commentId) {
      const thread = await countsFor(prKey);
      const entry = thread.find((q) => q.comment.id === commentId && q.state === "history");
      if (entry === undefined) return false;
      const ok = await deps.store.requeue(
        reviewCommentKey(entry.prKey, entry.comment.kind, entry.comment.id),
      );
      if (ok) {
        changed(entry.prKey);
        void requestEvaluation();
      }
      return ok;
    },

    deliverNow(prKey) {
      return exclusive(async () => {
        const outcome = await evaluate(lower(prKey));
        return outcome ?? { sent: false, wait: "nothing" };
      });
    },

    sendReview(prKey, paneKey) {
      return queueInstruction("review", prOrThrow(prKey), paneKey);
    },

    postSummary(prKey) {
      return queueInstruction("summary", prOrThrow(prKey));
    },

    cancelInstruction(prKey, id) {
      return exclusive(async () => {
        const item = pending.get(id);
        // The id must belong to the PR the caller named.
        if (item === undefined || lower(item.prKey) !== lower(prKey)) return false;
        return dropInstruction(item);
      });
    },

    async submitReview(prKey, kind, body) {
      const pr = prs.get(lower(prKey));
      if (pr === undefined) return failure(new Error("Unknown pull request"));
      // GitHub refuses a review of one's own PR; the button is never offered, and neither is the call.
      if (pr.role === "mine") return failure(new Error("Cannot review your own pull request"));
      try {
        await deps.gh.submitReview(pr, kind, body);
      } catch (error) {
        return failure(error);
      }
      // Not a manual check: the row's decision updates without spending the user's Check now.
      await poller.pollNow().catch(() => {});
      return { ok: true };
    },

    async resolveThread(prKey, threadId, resolved) {
      const pr = prs.get(lower(prKey));
      if (pr === undefined) return failure(new Error("Unknown pull request"));
      // Thread ids are global on GitHub: only one of this PR's own threads may be written to.
      const known = await threadsOf(pr);
      if (known === undefined || !known.some((t) => t.id === threadId)) {
        return failure(new Error("Unknown thread"));
      }
      try {
        await deps.gh.resolveThread(pr, threadId, resolved);
      } catch (error) {
        return failure(error);
      }
      threadCache.delete(lower(makePrKey(pr.repo, pr.number)));
      changed(makePrKey(pr.repo, pr.number));
      await poller.pollNow().catch(() => {});
      return { ok: true };
    },

    async checkout(prKey) {
      const pr = prs.get(lower(prKey));
      if (pr === undefined) return { ok: false, reason: "failed" };
      // A click on the laptop and a tap on the phone must not open two tabs.
      const lock = lower(prKey);
      if (checkingOut.has(lock)) return { ok: false, reason: "failed" };
      checkingOut.add(lock);
      try {
        return await checkoutOnce(prKey, pr);
      } finally {
        checkingOut.delete(lock);
      }
    },

    async pollNow(opts) {
      const outcome = await poller.pollNow(opts);
      if (outcome.ran) await requestEvaluation();
      return outcome;
    },

    trackRepo(repo) {
      if (!disposed) knownRepos.add(repo);
    },

    paneStateOf,
    notePaste,

    onChanged(cb) {
      changedListeners.add(cb);
      return () => changedListeners.delete(cb);
    },

    onNotify(cb) {
      notifyListeners.add(cb);
      return () => notifyListeners.delete(cb);
    },

    async whenIdle() {
      for (;;) {
        const current = chain;
        await current;
        if (current === chain && queuedRun === undefined) return;
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      poller.stop();
      cancelSafety?.();
      for (const cancel of quietTimers.values()) cancel();
      quietTimers.clear();
      stopOutput();
      stopExit();
      changedListeners.clear();
      notifyListeners.clear();
      notifyGate.dispose();
    },
  };
}
