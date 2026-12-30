// The transfers asked for, one running at a time, above the screens so they go on while the app is
// used. What is not finished is kept, so it carries on after Android stops the app or the
// connection drops: the engine asks the receiver how far it got.

import type { MoveJob, MoveResult } from "./move-work";
import type { SecureStore } from "./secure-store";
import { type TransferJob, type TransferResult, TransferFailed, TransferStopped } from "./transfer";

export const QUEUE_KEY = "jarvis.transfers";
/** How often a Claude that is still working is looked at again. */
export const CLAUDE_WAIT_MS = 5_000;

export type QueuedJob = (TransferJob | MoveJob) & { laptopId: string };
export type QueuedMove = MoveJob & { laptopId: string };

type Result = TransferResult | MoveResult;

export type Outcome =
  | { ok: true; result: Result }
  | { ok: false; reason: string; text: string; agents?: string[] };

export type Copied = { at: number; size: number };

export type QueueState = {
  queued: QueuedJob[];
  running?: { job: QueuedJob; done: number; total: number };
  /** Moves that wait for Claude to finish its step, or for an answer it asked for. */
  waitingFor: Record<string, "busy" | "question">;
  /** The connection was lost: resume() goes on. */
  paused: boolean;
  outcomes: Record<string, Outcome>;
  /** What each move of this run was asked with, for asking again with an answer. */
  moves: Record<string, QueuedMove>;
  /** By `<laptop>/<project>`: when this phone last moved it, and how much. */
  copied: Record<string, Copied>;
};

export function jobKey(job: QueuedJob): string {
  const what = job.kind === "session" ? `/${job.sessionId}` : job.kind === "move" ? "#move" : "";
  return `${job.laptopId}/${job.project}${what}<${job.from}`;
}

export type TransferQueueDeps = {
  secrets: SecureStore;
  run(
    job: QueuedJob,
    progress: (done: number, total: number) => void,
    cancelled: () => boolean,
  ): Promise<Result>;
  sleep(ms: number): Promise<void>;
  /** Lets go of the second connection once nothing is left to move. */
  release(): void;
  now(): number;
  log(line: string): void;
};

export type TransferQueue = ReturnType<typeof createTransferQueue>;

export function createTransferQueue(deps: TransferQueueDeps) {
  const listeners = new Set<(state: QueueState) => void>();
  let state: QueueState = {
    queued: [],
    waitingFor: {},
    paused: false,
    outcomes: {},
    moves: {},
    copied: {},
  };
  let cancelling: string | undefined;
  let working = false;
  let loading: Promise<void> | undefined;

  function set(patch: Partial<QueueState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener(state);
  }

  async function save(): Promise<void> {
    try {
      const { queued, copied } = state;
      await deps.secrets.set(QUEUE_KEY, JSON.stringify({ queued, copied }));
    } catch {
      deps.log("transfers: saving the queue failed");
    }
  }

  function isJob(value: unknown): value is QueuedJob {
    const job = value as Partial<Record<string, unknown>> | null;
    return (
      typeof job?.project === "string" &&
      typeof job.laptopId === "string" &&
      typeof job.deviceName === "string" &&
      (job.from === "laptop" || job.from === "phone") &&
      (job.kind === "project" ||
        (job.kind === "session" && typeof job.sessionId === "string") ||
        (job.kind === "move" && Array.isArray(job.chats)))
    );
  }

  function load(): Promise<void> {
    loading ??= (async () => {
      const text = await deps.secrets.get(QUEUE_KEY);
      if (text === undefined) return;
      const raw = JSON.parse(text) as { queued?: unknown; copied?: QueueState["copied"] };
      set({
        queued: Array.isArray(raw.queued) ? raw.queued.filter(isJob) : [],
        copied: typeof raw.copied === "object" && raw.copied !== null ? raw.copied : {},
      });
    })().catch(() => deps.log("transfers: the saved queue was unreadable"));
    return loading;
  }

  const without = (key: string) => state.queued.filter((job) => jobKey(job) !== key);

  const settledWait = (key: string) => {
    const { [key]: _gone, ...waitingFor } = state.waitingFor;
    return waitingFor;
  };

  async function work(): Promise<void> {
    if (working) return;
    working = true;
    /** Moves in a row that had to wait: once all of them do, so does the queue. */
    let turned = 0;
    try {
      for (let job = state.queued[0]; job !== undefined; job = state.queued[0]) {
        const key = jobKey(job);
        const current = job;
        set({ running: { job, done: 0, total: 0 }, paused: false });
        let outcome: Outcome | undefined;
        try {
          const result = await deps.run(
            current,
            (done, total) => set({ running: { job: current, done, total } }),
            () => cancelling === key,
          );
          outcome = { ok: true, result };
          if (result.kind !== "session") {
            const at = { at: deps.now(), size: result.size };
            set({ copied: { ...state.copied, [`${current.laptopId}/${current.project}`]: at } });
          }
        } catch (error) {
          if (error instanceof TransferFailed && error.reason === "interrupted") {
            set({ paused: true });
            return;
          }
          if (
            error instanceof TransferFailed &&
            (error.reason === "busy" || error.reason === "question") &&
            cancelling !== key
          ) {
            // Behind the others, which may have nothing to wait for.
            set({
              queued: [...without(key), job],
              waitingFor: { ...state.waitingFor, [key]: error.reason },
              running: undefined,
            });
            turned += 1;
            if (turned >= state.queued.length) {
              turned = 0;
              await deps.sleep(CLAUDE_WAIT_MS);
            }
            continue;
          }
          if (!(error instanceof TransferStopped)) {
            const failed = error instanceof TransferFailed ? error : undefined;
            if (failed === undefined) deps.log("transfers: a transfer failed unexpectedly");
            outcome = {
              ok: false,
              reason: failed?.reason ?? "failed",
              text: failed?.text ?? "",
              ...(failed?.agents === undefined ? {} : { agents: failed.agents }),
            };
          }
        }
        cancelling = undefined;
        turned = 0;
        set({
          queued: without(key),
          waitingFor: settledWait(key),
          outcomes: outcome === undefined ? state.outcomes : { ...state.outcomes, [key]: outcome },
        });
        await save();
      }
    } finally {
      working = false;
      set({ running: undefined });
      deps.release();
    }
  }

  return {
    get: () => state,
    subscribe(listener: (next: QueueState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load,
    async add(jobs: QueuedJob[]): Promise<void> {
      await load();
      const outcomes = { ...state.outcomes };
      const queued = [...state.queued];
      const moves = { ...state.moves };
      for (const job of jobs) {
        delete outcomes[jobKey(job)];
        if (job.kind === "move") {
          moves[jobKey(job)] = job;
          // How the last move the other way ended says nothing once this one starts.
          delete outcomes[jobKey({ ...job, from: job.from === "laptop" ? "phone" : "laptop" })];
        }
        if (!queued.some((other) => jobKey(other) === jobKey(job))) queued.push(job);
      }
      set({ queued, outcomes, moves, paused: false });
      await save();
      void work();
    },
    /** At app start, on coming back to the front, and on Retry. */
    async resume(): Promise<void> {
      await load();
      if (state.queued.length === 0) return;
      set({ paused: false });
      void work();
    },
    cancel(key: string): void {
      if (state.running !== undefined && jobKey(state.running.job) === key) {
        cancelling = key;
        return;
      }
      set({ queued: without(key), waitingFor: settledWait(key), paused: false });
      void save();
    },
    cancelled: () => cancelling !== undefined,
  };
}
