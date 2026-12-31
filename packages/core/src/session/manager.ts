import { randomUUID } from "node:crypto";
import type {
  ProcessHandle,
  Session,
  SessionOutput,
  SessionStore,
  Spawner,
  StartInput,
  StreamSnapshot,
} from "./types.js";

/**
 * How much of each session's output is retained so the Session view can show
 * a backlog when it is opened partway through a run (and after the session
 * has already exited). A cap in characters rather than lines because a single
 * line has no bounded length — an agent printing one enormous JSON blob must
 * not be able to grow this without limit. 256 KiB is a few thousand lines of
 * ordinary CLI output: enough that opening a session mid-run shows real
 * context, small enough that a dozen long-lived sessions stay cheap.
 */
const MAX_LOG_CHARS = 256 * 1024;

/** What a *finished* session keeps.
 *
 *  The reason to open a dead session's transcript is to find out why it
 *  stopped, and that is at the end — so the tail is the whole of the value.
 *  The 256 KB a live session needs is ~512 KB resident (JS strings are
 *  UTF-16) held per session forever, with nothing bounding how many sessions
 *  pile up across a day of starting and killing agents. */
const DEAD_LOG_CHARS = 48 * 1024;

/**
 * How long a starting session's output must stay quiet before a queued task
 * is typed into it.
 *
 * An agent under a pty is a terminal UI, and it drops what is typed before
 * it has drawn its input box — so "send as soon as the session exists" loses
 * the task, silently and intermittently. Output going quiet is the signal
 * that the banner is finished and the agent is waiting, and unlike a fixed
 * delay it adapts to how long that actually took on the day.
 */
const READY_QUIET_MS = 400;

/**
 * One-shot timer seam. Defaulted to setTimeout so no production call site
 * changes; injected by tests, which is the only way to assert that nothing
 * was sent *yet* without sleeping. Deliberately not an interval — nothing in
 * this class polls (ruling P16); this fires once and is cleared.
 */
export type Schedule = (fn: () => void, ms: number) => () => void;

const defaultSchedule: Schedule = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

/** A resumed session that exits non-zero, or prints the CLI's "no
 *  conversation found", within this long failed to resume. */
const RESUME_WINDOW_MS = 10_000;

/** Enough of a resumed session's output to quote its first line. */
const RESUME_CAPTURE_CHARS = 4096;

/** What the CLI prints when the id names no conversation. */
const NO_CONVERSATION = /no conversation found/i;

/** Carried between chunks so a message split across two is still seen. */
const RESUME_CARRY_CHARS = 80;

export class SessionManager {
  readonly #spawn: Spawner;
  readonly #store: SessionStore | undefined;
  readonly #sessions = new Map<string, Session>();
  readonly #processes = new Map<string, ProcessHandle>();
  // Settles when the current process of a session has really exited (kill() marks the session dead
  // at once, the process is gone a moment later).
  readonly #exits = new Map<string, Promise<void>>();
  readonly #listeners = new Set<(sessions: Session[]) => void>();
  // Retained output per session, oldest chunk first, trimmed from the front
  // once the session's total passes MAX_LOG_CHARS. Kept after a session ends
  // on purpose: the most common reason to open a session's transcript is to
  // find out why it stopped.
  readonly #logs = new Map<string, string[]>();
  readonly #logSizes = new Map<string, number>();
  // UTF-16 code units emitted per session since it started — ruling 10.
  // Never trimmed by #compactLog: `end` must stay the true total even once
  // retention has cut `text` down to DEAD_LOG_CHARS.
  readonly #emitted = new Map<string, number>();
  // Bug 8: the last cols/rows a resize actually set for this session — kept
  // forever, same lifetime as #logs/#emitted, so a client attaching well
  // after the session started (or ended) still learns its real size rather
  // than guessing. Populated only by `resize`, and only for a session
  // #processes still knows about — see that method's own comment.
  readonly #sizes = new Map<string, { cols: number; rows: number }>();
  readonly #outputListeners = new Set<(output: SessionOutput) => void>();
  // Tasks waiting for their session to finish starting up, with the timer
  // that will deliver them. Cleared on delivery and on session exit, so a
  // session that dies during startup never has its task typed into nothing.
  readonly #pendingTasks = new Map<string, { text: string; cancel: () => void }>();
  readonly #schedule: Schedule;
  // Sessions started with `resume`: what #onExit needs to tell "could not
  // resume" from an ordinary exit. `head` is the start of this run's output
  // (to quote), `carry` the tail of the last chunk, `notFoundLine` the line
  // that said no conversation was found.
  readonly #resuming = new Map<
    string,
    { startedAt: number; head: string; carry: string; notFoundLine?: string }
  >();
  readonly #now: () => number;

  // `store` is optional so every existing `new SessionManager(spawner)`
  // call site (production and test) keeps working unchanged; passing one
  // wires session history persistence with no polling — every state
  // transition already flows through #persist below.
  constructor(
    spawn: Spawner,
    store?: SessionStore,
    options?: { schedule?: Schedule; now?: () => number },
  ) {
    this.#spawn = spawn;
    this.#store = store;
    this.#schedule = options?.schedule ?? defaultSchedule;
    this.#now = options?.now ?? Date.now;
  }

  start(input: StartInput): Session {
    const now = this.#now();
    const id = input.session?.id ?? randomUUID();
    const resume = input.session?.resume === true;
    const previous = this.#sessions.get(id);
    if (previous !== undefined && previous.state !== "dead" && previous.state !== "done") {
      throw new Error("session-live");
    }
    if (resume && input.agent.vendor !== undefined && input.agent.vendor !== "anthropic") {
      throw new Error("resume-unsupported");
    }
    const session: Session = {
      id,
      project: input.project,
      projectPath: input.projectPath,
      ...(input.repositories ? { repositories: structuredClone(input.repositories) } : {}),
      agentId: input.agent.id,
      ...(input.agent.model === undefined ? {} : { model: input.agent.model }),
      state: "starting",
      summary: "",
      startedAt: now,
      lastActivityAt: now,
    };

    this.#sessions.set(id, session);

    let handle: ProcessHandle;
    try {
      handle = resume
        ? this.#spawn(input.agent, input.projectPath, id, { resume: true })
        : this.#spawn(input.agent, input.projectPath, id);
    } catch (error) {
      if (previous === undefined) this.#sessions.delete(id);
      else this.#sessions.set(id, previous);
      throw error;
    }
    if (resume) this.#resuming.set(id, { startedAt: now, head: "", carry: "" });
    this.#processes.set(id, handle);
    handle.onOutput((chunk) => this.#onOutput(id, chunk));
    handle.onExit((code) => this.#onExit(id, code));
    this.#exits.set(id, new Promise<void>((resolve) => handle.onExit(() => resolve())));

    this.#persist(session);
    this.#emit();
    return session;
  }

  /**
   * Submits a line of text to a session, as if it had been typed and
   * entered. The terminator is a carriage return, not a newline: sessions
   * run under a pty, where CR is what the Enter key sends and what a line
   * editor waits for — an LF is passed through as ordinary whitespace and
   * the line simply sits there unsubmitted.
   */
  send(id: string, text: string): void {
    const handle = this.#processes.get(id);
    if (handle === undefined) throw new Error(`No session ${id}`);
    handle.write(`${text}\r`);
  }

  /**
   * Submits `text` to a session once it has finished starting up — the task
   * a user gave in the same breath as "start a session in acme".
   *
   * It cannot be sent immediately: the agent is a terminal UI that ignores
   * input typed before its prompt exists. So the text is held until the
   * session's output has been quiet for READY_QUIET_MS, which is the
   * observable end of its startup banner.
   *
   * An empty or whitespace-only task is dropped rather than submitted: a
   * bare carriage return would put the agent into an empty turn. An unknown
   * id is ignored for the same reason `write` ignores one — this is called
   * on a session that may already have failed to start, and taking the
   * user's turn down over it would be worse than losing the task.
   */
  sendWhenReady(id: string, text: string): void {
    if (text.trim() === "") return;
    if (!this.#processes.has(id)) return;
    this.#pendingTasks.get(id)?.cancel();
    this.#pendingTasks.set(id, { text, cancel: () => {} });
    this.#armTask(id);
  }

  // Restarted on every chunk: a banner arriving in four pieces is one agent
  // still starting, not four chances to interrupt it.
  #armTask(id: string): void {
    const pending = this.#pendingTasks.get(id);
    if (pending === undefined) return;
    pending.cancel();
    pending.cancel = this.#schedule(() => {
      this.#pendingTasks.delete(id);
      // The session can still have died between the last chunk and this
      // timer; `send` throws on an unknown id, and this runs outside any
      // caller's try/catch.
      if (!this.#processes.has(id)) return;
      this.send(id, pending.text);
    }, READY_QUIET_MS);
  }

  /**
   * Raw input, written to the process exactly as given — no trailing
   * newline, no translation. This is what a terminal's keystrokes travel
   * through (including control bytes: Ctrl-C, arrow keys, Escape), which
   * `send` above cannot express because it always appends a newline.
   * Unknown ids are ignored rather than throwing: keystrokes can be in
   * flight from the renderer at the instant a session exits, and losing a
   * race with a dead process is not an error worth surfacing to the user.
   */
  write(id: string, data: string): void {
    this.#processes.get(id)?.write(data);
  }

  /**
   * Tell one session's terminal its new size. Ignored for a session whose
   * process is not running under a pty (no `resize`) and for unknown ids —
   * the renderer resizes on every layout change, including ones that land
   * after a session has ended.
   */
  resize(id: string, cols: number, rows: number): void {
    const handle = this.#processes.get(id);
    if (handle === undefined) return;
    // Recorded even when `handle.resize` itself is absent (a piped process
    // with no pty): the caller's own idea of this session's size is real
    // regardless of whether there was a terminal underneath to tell.
    this.#sizes.set(id, { cols, rows });
    handle.resize?.(cols, rows);
  }

  kill(id: string): void {
    const handle = this.#processes.get(id);
    if (handle === undefined) throw new Error(`No session ${id}`);
    handle.kill();
    this.#update(id, { state: "dead" });
  }

  /** Resolves once the session's process has exited (at once for an unknown id). A restart under
   *  the same id waits for this: the old process's exit must not land on the new session. */
  exited(id: string): Promise<void> {
    return this.#exits.get(id) ?? Promise.resolve();
  }

  list(): Session[] {
    return [...this.#sessions.values()];
  }

  get(id: string): Session | undefined {
    return this.#sessions.get(id);
  }

  /** The OS pids of every agent this manager currently runs, for the
   *  process scan (process-scan.ts) to exclude — a pty child reported here
   *  must never also be listed as a session running "outside Jarvis".
   *  Read from the live ProcessHandle rather than the Session row, since a
   *  spawner that reports no pid (a test double) must not poison the set
   *  with `undefined`. */
  ownedPids(): ReadonlySet<number> {
    const pids = new Set<number>();
    for (const handle of this.#processes.values()) {
      if (handle.pid !== undefined) pids.add(handle.pid);
    }
    return pids;
  }

  onChange(listener: (sessions: Session[]) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Live output, chunk by chunk, for every session at once — the subscriber
   * filters by `sessionId`. One stream rather than a per-session
   * subscription because the only consumer (the IPC layer) forwards
   * everything to a single renderer channel anyway, and a per-session
   * subscription would need its own teardown on every session exit.
   */
  onOutput(listener: (output: SessionOutput) => void): () => void {
    this.#outputListeners.add(listener);
    return () => this.#outputListeners.delete(listener);
  }

  /**
   * The retained transcript for one session, as a single string. An unknown
   * id (or a session that has produced no output yet) returns "" rather than
   * throwing: the Session view asks for this the moment a row is clicked,
   * which routinely happens before the agent has printed its first line.
   */
  log(id: string): string {
    return (this.#logs.get(id) ?? []).join("");
  }

  /**
   * A cursor onto this session's retained transcript: `text` is `log(id)`,
   * `end` is the true count of UTF-16 code units emitted since the session
   * started (ruling 10). An unknown id returns `{ text: "", end: 0 }`, same
   * as `log`.
   */
  snapshot(id: string): StreamSnapshot {
    const size = this.#sizes.get(id);
    return {
      text: this.log(id),
      end: this.#emitted.get(id) ?? 0,
      ...(size === undefined ? {} : size),
    };
  }

  #onOutput(id: string, chunk: string): void {
    // `offset` is the count *before* this chunk, so the log append (and the
    // counter update) must happen before any listener runs — the M1
    // invariant a listener reading `snapshot().end` relies on.
    const offset = this.#emitted.get(id) ?? 0;
    this.#appendLog(id, chunk);
    this.#emitted.set(id, offset + chunk.length);
    this.#armTask(id);
    this.#watchResume(id, chunk);
    for (const listener of [...this.#outputListeners]) listener({ sessionId: id, chunk, offset });
    const summary = lastNonEmptyLine(chunk);
    this.#update(id, {
      state: "running",
      ...(summary === undefined ? {} : { summary }),
    });
  }

  // Same shape as ShellManager's appendChunk (M5): drop a whole front chunk
  // only when the remainder — size minus that chunk's own length — is still
  // at or above the cap, so the retained tail always equals
  // (old + chunk).slice(-MAX_LOG_CHARS) exactly. Dropping it whenever the
  // *pre-removal* total merely exceeded the cap (the old condition here)
  // could throw away a chunk the tail window still cuts through the middle
  // of, undershooting by up to that chunk's own length.
  #appendLog(id: string, chunk: string): void {
    const chunks = this.#logs.get(id) ?? [];
    chunks.push(chunk);
    let size = (this.#logSizes.get(id) ?? 0) + chunk.length;
    // The last chunk is never dropped, so a single chunk larger than the cap
    // is truncated from its own front rather than vanishing entirely —
    // losing the newest output would defeat the point of the transcript.
    while (chunks.length > 1 && size - (chunks[0]?.length ?? 0) >= MAX_LOG_CHARS) {
      size -= chunks.shift()?.length ?? 0;
    }
    if (size > MAX_LOG_CHARS) {
      const excess = size - MAX_LOG_CHARS;
      const front = chunks[0] ?? "";
      chunks[0] = front.slice(excess);
      size = MAX_LOG_CHARS;
    }
    this.#logs.set(id, chunks);
    this.#logSizes.set(id, size);
  }

  #onExit(id: string, code: number): void {
    // A task still waiting to be typed in dies with the session. The process
    // is gone, so there is nothing to type it into, and a task queued for a
    // session that failed to start must not survive to surprise anyone.
    const pending = this.#pendingTasks.get(id);
    if (pending !== undefined) {
      pending.cancel();
      this.#pendingTasks.delete(id);
    }
    const failure = this.#resumeFailure(id, code);
    if (failure !== undefined) {
      // Never restarted fresh: the old conversation stays untouched on disk
      // and the user is told why it did not come back.
      this.#update(id, { state: "dead", exitCode: code, summary: failure });
    } else {
      this.#update(id, { state: code === 0 ? "done" : "dead", exitCode: code });
    }
    this.#resuming.delete(id);
    this.#compactLog(id);
  }

  #watchResume(id: string, chunk: string): void {
    const resuming = this.#resuming.get(id);
    if (resuming === undefined) return;
    if (resuming.head.length < RESUME_CAPTURE_CHARS) resuming.head += chunk;
    const text = (resuming.carry + chunk).replace(ANSI_PATTERN, "");
    resuming.carry = text.slice(-RESUME_CARRY_CHARS);
    if (resuming.notFoundLine !== undefined) return;
    const hit = NO_CONVERSATION.exec(text);
    if (hit === null) return;
    const lineStart = Math.max(
      text.lastIndexOf("\n", hit.index),
      text.lastIndexOf("\r", hit.index),
    );
    const rest = text.slice(lineStart + 1);
    resuming.notFoundLine = rest.split(/\r\n|\r|\n/)[0]?.trim() ?? hit[0];
  }

  /** "Could not resume: …" when a resumed session exited early with a
   *  non-zero code or after the CLI said no conversation was found;
   *  undefined for any other exit. */
  #resumeFailure(id: string, code: number): string | undefined {
    const resuming = this.#resuming.get(id);
    if (resuming === undefined) return undefined;
    if (this.#now() - resuming.startedAt > RESUME_WINDOW_MS) return undefined;
    if (code === 0 && resuming.notFoundLine === undefined) return undefined;
    const first =
      resuming.notFoundLine ??
      resuming.head
        .replace(ANSI_PATTERN, "")
        .split(/\r\n|\r|\n/)
        .map((line) => line.trim())
        .find((line) => line !== "" && !isDecorationOnly(line));
    return `Could not resume: ${first ?? "the session exited without output"}`;
  }

  /** Trims a finished session's transcript to its tail — see DEAD_LOG_CHARS.
   *  Compacted rather than dropped: the log is kept after exit on purpose,
   *  and the end of it is the part anyone came for. */
  #compactLog(id: string): void {
    const chunks = this.#logs.get(id);
    if (chunks === undefined) return;
    const joined = chunks.join("");
    if (joined.length <= DEAD_LOG_CHARS) return;
    const tail = joined.slice(joined.length - DEAD_LOG_CHARS);
    this.#logs.set(id, [tail]);
    this.#logSizes.set(id, tail.length);
  }

  #update(id: string, patch: Partial<Session>): void {
    const existing = this.#sessions.get(id);
    if (existing === undefined) return;
    if (existing.state === "dead" || existing.state === "done") return;
    const next: Session = { ...existing, ...patch, lastActivityAt: Date.now() };
    if ((next.state === "dead" || next.state === "done") && next.endedAt === undefined) {
      next.endedAt = next.lastActivityAt;
    }
    this.#sessions.set(id, next);
    this.#persist(next);
    this.#emit();
  }

  #persist(session: Session): void {
    this.#store?.upsert(session);
  }

  #emit(): void {
    const snapshot = this.list();
    for (const listener of [...this.#listeners]) listener(snapshot);
  }
}

/**
 * Matches ANSI escape sequences: CSI (colour, cursor moves, erases), OSC
 * (window title and other string commands, terminated by BEL or ST), and
 * the short two-character escapes. A pty-hosted agent draws its whole UI
 * out of these, so a summary taken from raw output would otherwise be a
 * row of cursor-positioning noise rather than words.
 */
const ANSI_PATTERN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching ESC and BEL literally is the point — stripping them is what this pattern is for.
  /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)?|[@-Z\\-_])/g;

/**
 * The last line of output with anything to say, for the dashboard row's
 * one-line summary. Escape sequences are stripped first, and lines left
 * with nothing but box-drawing or whitespace are skipped: a terminal UI
 * redraws its frame constantly, and "│" is not a summary of anything.
 */
function lastNonEmptyLine(chunk: string): string | undefined {
  const lines = chunk
    .replace(ANSI_PATTERN, "")
    // A pty ends lines with CRLF, and a redraw uses bare CR to return to
    // the start of the line — both split here so neither shows up as a
    // stray character inside the summary.
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !isDecorationOnly(line));
  return lines.at(-1);
}

// Box-drawing, block and geometric-shape ranges, plus the spinner glyphs
// and bullets a CLI animates with. A line made only of these is chrome.
const DECORATION_ONLY =
  /^[\s\u2500-\u257F\u2580-\u259F\u25A0-\u25FF\u2022\u00B7\u283F-\u28FF*=_.-]+$/;

function isDecorationOnly(line: string): boolean {
  return DECORATION_ONLY.test(line);
}
