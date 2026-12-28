import { watch as watchDir } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { AgentConfig, SessionStore } from "@jarvis/core";

/**
 * Imports the sessions Jarvis did not start.
 *
 * Every Claude Code session — however it was launched — writes a JSONL
 * transcript to `<configDir>/projects/<escaped-cwd>/<session-id>.jsonl`,
 * carrying every column the `sessions` table has. Jarvis records only the
 * sessions it spawned itself, which on the machine this was designed
 * against is 6 rows against 125 transcripts: the history feature describes
 * about 5% of the work it claims to be a history of.
 *
 * Nothing here has to *produce* that record. It already exists on disk, and
 * this file reads it.
 *
 * Shaped like headlamp.ts: pure helpers first, each pinned by its own test,
 * then a manager whose every piece of I/O arrives through an injected deps
 * object — so the importer is tested against a fake filesystem rather than
 * temp directories and real fs watches.
 */

/**
 * True when `child` is `parent` or lives under it.
 *
 * A separator-aware comparison rather than a bare `startsWith` on the raw
 * strings: `"/a/bc".startsWith("/a/b")` is true and they are unrelated
 * directories. Both the project match and the brain exclusion below depend
 * on getting this right, so it is one function with its own test.
 */
export function isWithin(child: string, parent: string): boolean {
  const a = resolve(child);
  const b = resolve(parent);
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
}

/**
 * Every directory holding transcripts Jarvis knows how to read, with the
 * agent each belongs to.
 *
 * Two vendors, two formats: Claude Code's per-cwd JSONL transcripts, and
 * Copilot's directory per session under `~/.copilot/session-state`.
 *
 * An agent with no `configDir` contributes nothing: there is no directory
 * to look in.
 */
export type TranscriptFormat = "claude" | "copilot";

/** Where each vendor keeps its history when the config does not say, and
 *  what sits under that directory once you are there. Both CLIs put it in
 *  the same place on every machine, which is what lets a fresh install
 *  import anything at all. */
const VENDOR_SOURCES: Record<string, { home: string; sessions: string; format: TranscriptFormat }> =
  {
    anthropic: { home: ".claude", sessions: "projects", format: "claude" },
    github: { home: ".copilot", sessions: "session-state", format: "copilot" },
  };

/**
 * One Copilot session, read from its `workspace.yaml`.
 *
 * Copilot writes a directory per session — `events.jsonl`, a `session.db`,
 * checkpoints — and `workspace.yaml` is the only part of it a row needs. It
 * is read as head bytes like a Claude transcript, so this parses the few
 * top-level scalars it wants by hand rather than pulling a YAML parser into
 * a function that must not throw: the file is machine-written, flat, and
 * the fields are always at the left margin.
 *
 * `name` is the summary and is usually a block scalar (`name: |-`) whose
 * first non-empty line is the closest thing to a title. No model: Copilot
 * does not record one here, and a column that reads as fact is left empty
 * rather than filled from somewhere it does not belong.
 */
export function sessionFromCopilotWorkspace(text: string, path: string): TranscriptSession | null {
  const lines = text.split("\n");
  const scalar = (key: string): string | undefined => {
    const line = lines.find((candidate) => candidate.startsWith(`${key}:`));
    if (line === undefined) return undefined;
    const value = line.slice(key.length + 1).trim();
    return value === "" ? undefined : value;
  };

  const cwd = scalar("cwd");
  if (cwd === undefined) return null;

  const started = Date.parse(scalar("created_at") ?? "");
  const updated = Date.parse(scalar("updated_at") ?? "");
  if (!Number.isFinite(started)) return null;

  // A block scalar leaves "|-" behind; the title is the first indented line
  // under it. A plain `name: something` is taken as it stands.
  const rawName = scalar("name");
  const summary =
    rawName === undefined || rawName.startsWith("|") || rawName.startsWith(">")
      ? (lines
          .slice(lines.findIndex((line) => line.startsWith("name:")) + 1)
          .find((line) => line.startsWith(" ") && line.trim() !== "")
          ?.trim() ?? "")
      : rawName;

  return {
    // The directory name is the session id and matches `id:` inside; the
    // field is read rather than the path parsed, same rule the Claude
    // reader follows about never trusting a directory name.
    id: scalar("id") ?? basename(dirname(path)),
    cwd,
    model: null,
    branch: scalar("branch") ?? "",
    startedAt: started,
    lastActivityAt: Number.isFinite(updated) ? updated : started,
    summary,
  };
}

export function transcriptDirs(
  agents: readonly AgentConfig[],
  home: string,
): { agentId: string; dir: string; format: TranscriptFormat }[] {
  return agents.flatMap((agent) => {
    const source = agent.vendor === undefined ? undefined : VENDOR_SOURCES[agent.vendor];
    if (source === undefined) return [];
    // The configured directory when there is one, the vendor's own
    // otherwise. Only the *import* falls back like this: capacity reading
    // still keys off an explicit configDir, so an agent that has not
    // declared one goes on reporting capacity as unknown rather than
    // guessing at an account from a directory nobody named.
    const base = agent.configDir ?? join(home, source.home);
    return [{ agentId: agent.id, dir: join(base, source.sessions), format: source.format }];
  });
}

/**
 * Where one Claude-format agent keeps its per-process session records
 * (`<configDir>/sessions/<pid>.json`) and its transcripts, resolved the way
 * transcriptDirs resolves them. Null for any other vendor or an unknown id.
 */
export function claudeSessionPaths(
  agents: readonly AgentConfig[],
  home: string,
  agentId: string,
): { sessionsDir: string; transcriptsDir: string } | null {
  const entry = transcriptDirs(agents, home).find((candidate) => candidate.agentId === agentId);
  if (entry === undefined || entry.format !== "claude") return null;
  return { sessionsDir: join(dirname(entry.dir), "sessions"), transcriptsDir: entry.dir };
}

/** What Claude Code's `<configDir>/sessions/<pid>.json` says about the
 *  process: the session it is in and, once it has one, that session's
 *  current name (Claude's own topic name or one set with `/rename`). */
export type ClaudePidRecord = {
  sessionId: string;
  name?: string;
  /** Set when the user gave the name (`/rename`), not Claude. */
  nameByUser?: true;
};

/**
 * Parses a pid file. Null when the text is not (yet) whole JSON — Claude
 * rewrites the file while it runs — or when it names another pid: a file
 * left by an earlier process that held this pid is someone else's session.
 */
export function parseClaudePidRecord(text: string, pid: number): ClaudePidRecord | null {
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof record !== "object" || record === null) return null;
  const { pid: recordPid, sessionId, name, nameSource } = record as Record<string, unknown>;
  if (recordPid !== pid || typeof sessionId !== "string") return null;
  if (typeof name !== "string" || name.trim() === "") return { sessionId };
  return {
    sessionId,
    name: name.trim(),
    ...(nameSource === "user" ? { nameByUser: true as const } : {}),
  };
}

/**
 * The newest non-empty `/rename` title in a stretch of transcript — its
 * `{"type":"custom-title","customTitle":…}` records. Lines that do not
 * parse (a tail read cut mid-record, a record being written) are skipped.
 */
export function lastCustomTitle(text: string): string | undefined {
  let title: string | undefined;
  for (const line of text.split("\n")) {
    if (!line.includes('"custom-title"')) continue;
    try {
      const record = JSON.parse(line) as { type?: unknown; customTitle?: unknown };
      if (
        record.type === "custom-title" &&
        typeof record.customTitle === "string" &&
        record.customTitle.trim() !== ""
      ) {
        title = record.customTitle.trim();
      }
    } catch {
      // A fragment, not a record.
    }
  }
  return title;
}

/** The newest non-empty automatic title; malformed transcript fragments are skipped. */
export function lastAiTitle(text: string): string | undefined {
  let title: string | undefined;
  for (const line of text.split("\n")) {
    if (!line.includes('"ai-title"')) continue;
    try {
      const record = JSON.parse(line) as { type?: unknown; aiTitle?: unknown };
      if (
        record.type === "ai-title" &&
        typeof record.aiTitle === "string" &&
        record.aiTitle.trim() !== ""
      ) {
        title = record.aiTitle.trim();
      }
    } catch {
      // A fragment, not a record.
    }
  }
  return title;
}

/** At most the last `maxBytes` of `path`, as text — readHead's mirror, for
 *  records appended late in a transcript (a `/rename`). Rejects when the
 *  file cannot be read. */
export async function readFileTail(path: string, maxBytes: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

/** What one transcript says about its session. Everything else a session
 *  row needs — which agent's directory it was found under, which project
 *  its cwd resolves to — is the importer's to supply. */
export type TranscriptSession = {
  id: string;
  /** Read from the `cwd` field, never from the escaped directory name. */
  cwd: string;
  model: string | null;
  branch: string;
  startedAt: number;
  lastActivityAt: number;
  summary: string;
};

/** How much of a first prompt is kept as the row's one-line summary. */
const SUMMARY_MAX = 200;

/**
 * A session row from the *head* of its transcript plus the file's mtime.
 *
 * Bounded by construction. Only the head is parsed, and the loop stops as
 * soon as it has everything it needs — at the first user prompt in
 * practice; `lastActivityAt` is the mtime rather than the last record's
 * timestamp, so nothing ever seeks to the end. A 40MB transcript costs what
 * a 4KB one costs.
 *
 * The escaped directory name in `path` (`-Users-u-projects-jarvis`) is
 * never parsed: a dash in it could be a path separator or a literal dash,
 * and there is no way to tell. `cwd` inside the file is unambiguous and is
 * the only source. `path` is used for exactly one thing — the file's own
 * name *is* the session id, which is precisely what `--session-id`
 * determines — as the fallback for records that carry no `sessionId`.
 *
 * Returns null when the file is not a session transcript Jarvis can record:
 *
 *  - a malformed or truncated record — the whole file is skipped, because a
 *    partially-parsed transcript would be a quietly wrong row, and one bad
 *    file must not cost the other 124;
 *  - no `cwd` anywhere in the head (an older CLI) — the one field with no
 *    fallback.
 *
 * Every field is `typeof`-checked before use: this is a file written by
 * another program, and the same reasoning applies as to a database row.
 */
export function sessionFromTranscript(
  head: string,
  path: string,
  mtime: number,
): TranscriptSession | null {
  const lines = head.split("\n");
  // A head read is cut mid-line by definition, so an unterminated final
  // line is a fragment rather than a malformed record.
  if (!head.endsWith("\n")) lines.pop();

  let id: string | undefined;
  let cwd: string | undefined;
  let branch: string | undefined;
  let timestamp: string | undefined;
  let model: string | undefined;
  let summary: string | undefined;

  for (const line of lines) {
    if (line.trim() === "") continue;

    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return null;
    }
    if (typeof record !== "object" || record === null) return null;
    const fields = record as Record<string, unknown>;

    id ??= stringField(fields, "sessionId");
    cwd ??= stringField(fields, "cwd");
    branch ??= stringField(fields, "gitBranch");
    timestamp ??= stringField(fields, "timestamp");

    const message = fields["message"];
    if (typeof message === "object" && message !== null) {
      const body = message as Record<string, unknown>;
      model ??= stringField(body, "model");
      // Never replaced once found: the *first* prompt is what a history row
      // is about, and it is also where the scan is allowed to stop.
      if (summary === undefined && fields["type"] === "user") {
        summary = promptText(body["content"]);
      }
    }

    if (
      id !== undefined &&
      cwd !== undefined &&
      branch !== undefined &&
      timestamp !== undefined &&
      model !== undefined &&
      summary !== undefined
    ) {
      break;
    }
  }

  if (cwd === undefined) return null;

  const startedAt = timestamp === undefined ? NaN : Date.parse(timestamp);

  return {
    id: id ?? basename(path, ".jsonl"),
    cwd,
    model: model ?? null,
    branch: branch ?? "",
    // A transcript whose first timestamp is unreadable still happened, and
    // the file's own mtime is the honest lower bound on when.
    startedAt: Number.isNaN(startedAt) ? mtime : startedAt,
    lastActivityAt: mtime,
    summary: summary ?? "",
  };
}

function stringField(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * The text of a user turn, or undefined when the turn carries none.
 *
 * A `content` array is not always a prompt: a tool result comes back
 * through the *user* role, and "ok" is not what a session was about. Only
 * text blocks count.
 */
function promptText(content: unknown): string | undefined {
  if (typeof content === "string") return summaryOf(content);
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const fields = block as Record<string, unknown>;
    if (fields["type"] !== "text") continue;
    const text = fields["text"];
    if (typeof text !== "string") continue;
    const trimmed = summaryOf(text);
    if (trimmed !== undefined) return trimmed;
  }
  return undefined;
}

/**
 * A first prompt as a history row should show it.
 *
 * A slash command does not reach the transcript as the user typed it. The
 * CLI records its own markup —
 * `<command-name>/plan</command-name> <command-message>plan</command-message>
 * <command-args>…</command-args>` — and printed raw that fills the row with
 * tags instead of words. On this machine's real history it was 22 of 89
 * imported rows, so a quarter of the feature's output was unreadable.
 *
 * The command and its arguments are recovered as the line the user
 * effectively typed (`/plan add a cluster tab`). Any other markup is
 * stripped to its text rather than shown, because a tag in a summary is
 * never what the reader wants, and an unknown tag is not a reason to give
 * up on the words inside it.
 */
export function summaryOf(text: string): string | undefined {
  if (isLocalCommandNoise(text)) return undefined;
  return trimSummary(readableCommand(text));
}

/**
 * Whether a user turn is the CLI talking to itself rather than the user.
 *
 * Running a slash command writes two extra "user" records: a caveat telling
 * the model to ignore what follows, and the command's own stdout. Neither
 * was typed by anyone. Taken as a session's summary they bury the real
 * prompt — 10 of 96 rows read "Caveat: The messages below were generated by
 * the user while running local commands..." before this existed — so such a
 * turn is skipped and the search continues to the next one.
 */
export function isLocalCommandNoise(text: string): boolean {
  return /^\s*<local-command-(?:caveat|stdout|stderr)>/.test(text);
}

/**
 * CLI markup turned back into the line the user effectively typed.
 *
 * Shared by the history summary and the transcript body: it is one rule
 * about how a slash command is recorded, so fixing it only where it was
 * first noticed would leave the other half wrong. Unlike `summaryOf` this
 * does not truncate — a transcript body is what the reader opened the
 * session for.
 */
export function readableCommand(text: string): string {
  const name = /<command-name>\s*([^<]*?)\s*<\/command-name>/.exec(text);
  if (name !== null) {
    const args = /<command-args>\s*([\s\S]*?)\s*<\/command-args>/.exec(text);
    const argText = args?.[1]?.trim() ?? "";
    const command = name[1] ?? "";
    return argText === "" ? command : `${command} ${argText}`;
  }
  return text.replaceAll(/<[^>]*>/g, " ");
}

/** One line, bounded: a history row shows a line, and a prompt can be an
 *  essay. Whitespace is collapsed so a multi-line prompt does not arrive as
 *  a row full of newlines. */
function trimSummary(text: string): string | undefined {
  const collapsed = text.replaceAll(/\s+/g, " ").trim();
  return collapsed === "" ? undefined : collapsed.slice(0, SUMMARY_MAX);
}

/**
 * The configured project a session's cwd belongs to, by longest path
 * prefix — or null when it belongs to none.
 *
 * Prefix rather than equality, on principle rather than on current
 * evidence, and the distinction is worth stating plainly: measured against
 * the 125 non-brain transcripts on the machine this was designed for,
 * prefix matching resolves exactly the same 30 sessions equality does. It
 * rescues nothing today. It is still right — a session started in
 * `acme/app` belongs to `acme` by any reasonable reading, and the
 * day one is started there equality would file it under nothing — and it
 * costs one comparison. Anyone tempted to simplify it back to equality
 * should know it was a deliberate choice made with the numbers in hand.
 *
 * Longest wins, so a cwd inside a nested configured project resolves to the
 * more specific one.
 *
 * Null is the dominant outcome — 95 of those 125 — and is a normal result,
 * not an error: most work happens in directories the user never declared,
 * and such a row still has projectPath, summary and resume.
 */
export function resolveProject(
  cwd: string,
  projects: Readonly<Record<string, string>>,
): string | null {
  let best: { name: string; length: number } | null = null;
  for (const [name, path] of Object.entries(projects)) {
    if (!isWithin(cwd, path)) continue;
    const length = resolve(path).length;
    if (best === null || length > best.length) best = { name, length };
  }
  return best === null ? null : best.name;
}

/** One transcript file, with the mtime that dates it. `lastActivityAt`
 *  comes from here rather than from the transcript's last record, which is
 *  what keeps the cost of a 40MB transcript equal to a 4KB one. */
export type TranscriptFile = { path: string; mtime: number };

export type ImportWatcher = { close(): void };

/**
 * Everything the importer touches that is not pure. All of it is injected,
 * the same way headlamp.ts injects its spawner and its context lister: the
 * tests then run against a fake filesystem, with no temp directories, no
 * real watches, and no dependence on what happens to be on the machine.
 */
export type SessionImporterDeps = {
  /** Every `*.jsonl` under one transcripts directory, with mtimes. A
   *  missing or unreadable directory yields [] rather than throwing —
   *  though a rejection is survived too. */
  listFiles: (dir: string, format: TranscriptFormat) => Promise<TranscriptFile[]>;
  /** At most the first few KB of a file, as text. Never the whole file. */
  readHead: (path: string) => Promise<string>;
  /** Calls back with a transcript that changed. May throw: a watch that
   *  cannot be established costs the live updates, not the backfill. */
  watch: (dir: string, onChange: (file: TranscriptFile) => void) => ImportWatcher;
  now: () => number;
  store: SessionStore;
  /** The session ids SessionManager is currently running. Called per file
   *  rather than captured once: a session can start between two files, and
   *  the importer must never write live state for one of them. */
  ownedIds: () => ReadonlySet<string>;
  agents: readonly AgentConfig[];
  /** The user's home directory — where an agent that names no configDir is
   *  looked for, since both CLIs keep their history in the same place on
   *  every machine. */
  home: string;
  projects: Readonly<Record<string, string>>;
  /** Sessions at or under this path are the brain talking to itself. */
  brainCwd: string;
  importWindowDays: number;
  log?: (message: string) => void;
};

export type SessionImporter = {
  /** One bounded scan of every transcript directory. Resolves to the number
   *  of rows written. */
  backfill(): Promise<number>;
  /** backfill(), then watch each directory for later transcripts. Resolves
   *  to the backfilled count. */
  start(): Promise<number>;
  /** Closes every watcher — called on app quit. */
  stop(): void;
  /**
   * The most recently active transcript for `agentId` whose `cwd` field
   * equals `cwd` exactly (equality, not `resolveProject`'s prefix match —
   * this identifies one running process's own directory, not a project it
   * happens to sit inside), or null when none is found.
   *
   * For the process scan (process-scan.ts): a process running outside
   * Jarvis is found by pid, which no transcript carries, so this is the
   * only link back to its conversation. Never bounded by
   * `importWindowDays` — a process still running is worth a transcript
   * however old the file, unlike backfill()'s own history import.
   *
   * `excludeIds` are sessions Jarvis itself ran: one running in the same
   * directory writes the newest transcript there, and it is that
   * session's, never the scanned process's.
   */
  latestTranscriptFor(
    agentId: string,
    cwd: string,
    excludeIds?: ReadonlySet<string>,
  ): Promise<{ session: TranscriptSession; path: string } | null>;
  /**
   * The transcript of the session process `pid` is in, by Claude Code's
   * own record of it: `<configDir>/sessions/<pid>.json` names the session
   * id. Exact where latestTranscriptFor guesses by directory — but only
   * for a Claude-format agent, and only when the process runs under this
   * agent's configDir; null otherwise, or when the file names another pid.
   */
  transcriptForPid(
    agentId: string,
    pid: number,
  ): Promise<{ session: TranscriptSession; path: string } | null>;
  /**
   * Whether this agent's `<configDir>/sessions/<pid>.json` names `pid` —
   * which of several accounts sharing one binary a running process is.
   * False for a non-Claude agent, or when the file is missing or names
   * another pid.
   */
  claimsPid(agentId: string, pid: number): Promise<boolean>;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Reads transcripts into the sessions table, beside the SessionManager that
 * keeps writing the sessions Jarvis itself spawns.
 *
 * The two writers converge on one row per session rather than fighting,
 * because a Jarvis-spawned agent is launched with `--session-id` (pty.ts)
 * and so writes its transcript under the id SessionManager already minted.
 * Which of them owns which columns is the store's `upsertImported`
 * contract, decided here by `ownedIds()`.
 *
 * The scan is bounded three ways: by the import window (file mtime), by
 * reading only each file's head, and by looking only in the directories
 * `transcriptDirs` names. Nothing here polls.
 */
export function createSessionImporter(deps: SessionImporterDeps): SessionImporter {
  // Asked each time: an account can be added while this runs (a project copied
  // to the phone brings one). `deps.agents` may be a getter for that reason.
  const dirs = () => transcriptDirs(deps.agents, deps.home);
  const watchers: ImportWatcher[] = [];
  // Set by stop(). start() watches only after its backfill, so a stop that
  // lands mid-backfill must keep start() from opening watches nobody closes.
  let stopped = false;

  async function importFile(
    agentId: string,
    file: TranscriptFile,
    format: TranscriptFormat,
  ): Promise<boolean> {
    // Cheapest check first, and it is also what keeps the importer from
    // reading the other things that live in these directories — a Claude
    // transcript is one .jsonl, a Copilot session is a directory whose
    // workspace.yaml is the only part of it this reads.
    const wanted = format === "claude" ? ".jsonl" : "workspace.yaml";
    if (!file.path.endsWith(wanted)) return false;

    let head: string;
    try {
      head = await deps.readHead(file.path);
    } catch {
      // A file listed a moment ago and gone now — a session cleaning up
      // after itself. Not an error worth a line in anyone's log.
      return false;
    }

    const transcript =
      format === "claude"
        ? sessionFromTranscript(head, file.path, file.mtime)
        : sessionFromCopilotWorkspace(head, file.path);
    if (transcript === null) return false;

    // By path, never by a directory name: the exclusion is "this is one of
    // the brain's own sessions", and a hardcoded name silently stops
    // working the day brain.cwd is configured elsewhere. Left in, the
    // brain's monologue outnumbers real sessions two to one and makes
    // history useless.
    if (isWithin(transcript.cwd, deps.brainCwd)) return false;

    const owned = deps.ownedIds().has(transcript.id);

    deps.store.upsertImported(
      {
        id: transcript.id,
        project: resolveProject(transcript.cwd, deps.projects),
        projectPath: transcript.cwd,
        agentId,
        ...(transcript.model === null ? {} : { model: transcript.model }),
        // Never "running". Jarvis cannot see whether a terminal session is
        // alive: Claude Code closes the transcript between writes (lsof
        // shows none held open while sessions run) and session-env
        // directories outlive their sessions, so all that is left is a
        // recency guess — and a guess does not belong in a column that
        // reads as fact. lastActivityAt already carries the recency, so the
        // UI can say "active 4 minutes ago" without Jarvis claiming to know
        // a state it cannot observe.
        state: "done",
        summary: transcript.summary,
        startedAt: transcript.startedAt,
        lastActivityAt: transcript.lastActivityAt,
        endedAt: transcript.lastActivityAt,
        branch: transcript.branch,
        // Where this row came from, so showing the session is a file read
        // rather than a scan of every agent directory for its id.
        transcriptPath: file.path,
      },
      { owned },
    );
    return true;
  }

  async function backfill(): Promise<number> {
    const oldest = deps.now() - deps.importWindowDays * DAY_MS;
    let imported = 0;

    for (const { agentId, dir, format } of dirs()) {
      let files: TranscriptFile[];
      try {
        files = await deps.listFiles(dir, format);
      } catch (error) {
        // An unreadable configDir means that agent contributes nothing —
        // never that the other agents' sessions are lost too.
        deps.log?.(`Session import: cannot read ${dir} (${message(error)})`);
        continue;
      }

      for (const file of files) {
        if (file.mtime < oldest) continue;
        if (await importFile(agentId, file, format)) imported += 1;
      }
    }

    return imported;
  }

  return {
    backfill,

    async start() {
      const imported = await backfill();
      if (stopped) return imported;

      for (const { agentId, dir, format } of dirs()) {
        try {
          watchers.push(
            deps.watch(dir, (file) => {
              // Fire and forget: a watch callback has nobody to return a
              // promise to, and a transcript that fails to import is one
              // row missing until the next launch, not a crash.
              void importFile(agentId, file, format).catch((error) => {
                deps.log?.(`Session import: ${file.path} failed (${message(error)})`);
              });
            }),
          );
        } catch (error) {
          // Logged once, not thrown: what was backfilled is kept and the
          // importer degrades to it. A failed watch must not take down a
          // startup path.
          deps.log?.(`Session import: cannot watch ${dir} (${message(error)})`);
        }
      }

      return imported;
    },

    stop() {
      stopped = true;
      for (const watcher of watchers) watcher.close();
      watchers.length = 0;
    },

    async latestTranscriptFor(agentId, cwd, excludeIds) {
      const entry = dirs().find((candidate) => candidate.agentId === agentId);
      if (entry === undefined) return null;

      let files: TranscriptFile[];
      try {
        files = await deps.listFiles(entry.dir, entry.format);
      } catch {
        return null;
      }

      const wanted = entry.format === "claude" ? ".jsonl" : "workspace.yaml";
      let best: { session: TranscriptSession; path: string } | null = null;
      for (const file of files) {
        if (!file.path.endsWith(wanted)) continue;
        let head: string;
        try {
          head = await deps.readHead(file.path);
        } catch {
          continue;
        }
        const session =
          entry.format === "claude"
            ? sessionFromTranscript(head, file.path, file.mtime)
            : sessionFromCopilotWorkspace(head, file.path);
        if (session === null || session.cwd !== cwd) continue;
        if (excludeIds?.has(session.id) === true) continue;
        if (best === null || session.lastActivityAt > best.session.lastActivityAt) {
          best = { session, path: file.path };
        }
      }
      return best;
    },

    async claimsPid(agentId, pid) {
      const paths = claudeSessionPaths(deps.agents, deps.home, agentId);
      if (paths === null) return false;
      try {
        return (
          parseClaudePidRecord(await deps.readHead(join(paths.sessionsDir, `${pid}.json`)), pid) !==
          null
        );
      } catch {
        return false;
      }
    },

    async transcriptForPid(agentId, pid) {
      const paths = claudeSessionPaths(deps.agents, deps.home, agentId);
      if (paths === null) return null;

      // Beside the transcripts directory, under the same configDir.
      let sessionId: string;
      try {
        const record = parseClaudePidRecord(
          await deps.readHead(join(paths.sessionsDir, `${pid}.json`)),
          pid,
        );
        if (record === null) return null;
        sessionId = record.sessionId;
      } catch {
        return null;
      }

      let files: TranscriptFile[];
      try {
        files = await deps.listFiles(paths.transcriptsDir, "claude");
      } catch {
        return null;
      }
      const file = files.find((candidate) => basename(candidate.path) === `${sessionId}.jsonl`);
      if (file === undefined) return null;
      let head: string;
      try {
        head = await deps.readHead(file.path);
      } catch {
        return null;
      }
      const session = sessionFromTranscript(head, file.path, file.mtime);
      return session === null ? null : { session, path: file.path };
    },
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * How much of a transcript is read. A head, never the file: this is the
 * whole reason a 40MB transcript costs what a 4KB one costs. 64KB is many
 * times the size of an opening exchange, and small enough that 125 of them
 * is nothing.
 */
export const HEAD_BYTES = 64 * 1024;

/** One turn of a recorded conversation, as a view can lay it out. */
export type TranscriptEntry = {
  role: "user" | "assistant";
  /** The words, newlines intact. Empty for a turn that only ran tools. */
  text: string;
  /** Which tools the turn used, named in order. */
  tools: string[];
};

/**
 * A transcript as a conversation, not as a wall of terminal text.
 *
 * This used to emit one CRLF-joined string written straight into xterm,
 * which is the wrong material: a terminal emulator gives monospace, no
 * wrapping control, and no way to tell the user's words from the agent's.
 * Returning turns lets the view style them.
 *
 * Only the conversation survives. A transcript is mostly bookkeeping —
 * attachments, mode switches, cost state, file snapshots, 103 attachment
 * records against 50 user turns in the one measured here — and the CLI's own
 * local-command boilerplate is not something anyone typed. Tool calls are
 * named but never dumped: which tools ran is the shape of a session, while
 * an Edit's input is a whole file and a Bash's output is not in this file at
 * all.
 */
export function parseTranscript(text: string): TranscriptEntry[] {
  return readTurns(text, (name) => name).turns;
}

/** Turns kept for the phone's chat view: enough to scroll back a while. */
export const MAX_CHAT_TURNS = 200;

/**
 * How much of a transcript's end the chat view reads. The view wants the
 * latest turns, not the opening, so this is a tail; it can start mid-record,
 * and that first partial line fails to parse and is skipped like any other.
 */
export const CHAT_TAIL_BYTES = 2 * 1024 * 1024;

/** A tool call as the chat view shows it: what it ran on, and how much it changed.
 *  The optional details are filled only when asked for (`details`). */
export type ChatTool = {
  name: string;
  target?: string;
  added?: number;
  removed?: number;
  command?: string;
  diff?: { sign: "+" | "-"; text: string }[];
  diffCut?: boolean;
  result?: string;
  failed?: boolean;
  running?: boolean;
  /** The files a command changed, by name; their lines are in `diff`. */
  changed?: string;
};

/** One turn of the chat view: a TranscriptEntry whose tools carry their target. */
export type ChatTurn = { role: "user" | "assistant"; text: string; tools: ChatTool[] };

/**
 * A transcript as the phone's chat view lays it out — parseTranscript's
 * turns, same skip and fold rules, but each tool says what it touched (a
 * file's name, a command's first line) and an edit says how many lines it
 * added and removed. Still never the input itself: a count, not the file.
 *
 * Only the last `maxTurns` are kept, oldest first. `model` is the last
 * assistant record's, which is the model the session is running now.
 */
export function parseChatTranscript(
  text: string,
  maxTurns = MAX_CHAT_TURNS,
  details = false,
): { turns: ChatTurn[]; model?: string; contextTokens?: number } {
  const { turns, model } = readTurns(text, chatTool);
  const kept = turns.slice(Math.max(0, turns.length - maxTurns));
  const contextTokens = details ? addToolDetails(text, kept) : undefined;
  return {
    turns: kept,
    ...(model === undefined ? {} : { model }),
    ...(contextTokens === undefined ? {} : { contextTokens }),
  };
}

/** How many of the newest tools carry details, and how much of each: the view
 *  is re-sent on every change, so it has to stay small. */
const DETAIL_TOOLS = 20;
const DETAIL_DIFF_LINES = 40;
const DETAIL_LINE_CHARS = 200;
const DETAIL_COMMAND_CHARS = 2000;
const DETAIL_RESULT_CHARS = 2000;
const DETAIL_RESULT_LINES = 40;

/** Fills the newest tools' command, diff and result, matching the transcript's
 *  calls to `turns`' tools from the end (a cut tail loses the oldest ones).
 *  Returns the tokens the last request held, when the transcript records them. */
function addToolDetails(text: string, turns: ChatTurn[]): number | undefined {
  const calls: { id: unknown; name: string; input: Record<string, unknown> }[] = [];
  const results = new Map<unknown, { failed: boolean; text: string; extra: unknown }>();
  let contextTokens: number | undefined;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const found = claudeConversationRecord(record);
    if (found === undefined) continue;
    const usage = found.body["usage"];
    if (found.role === "assistant" && typeof usage === "object" && usage !== null) {
      const counts = usage as Record<string, unknown>;
      const total = [
        "input_tokens",
        "cache_read_input_tokens",
        "cache_creation_input_tokens",
      ].reduce((sum, key) => sum + (typeof counts[key] === "number" ? counts[key] : 0), 0);
      if (total > 0) contextTokens = total;
    }
    const content = found.body["content"];
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (typeof block !== "object" || block === null) continue;
      const part = block as Record<string, unknown>;
      if (found.role === "assistant" && part["type"] === "tool_use") {
        if (typeof part["name"] !== "string") continue;
        const input =
          typeof part["input"] === "object" && part["input"] !== null ? part["input"] : {};
        calls.push({ id: part["id"], name: part["name"], input: input as Record<string, unknown> });
      } else if (found.role === "user" && part["type"] === "tool_result") {
        results.set(part["tool_use_id"], {
          failed: part["is_error"] === true,
          text: resultText(part["content"]),
          extra: found.fields["toolUseResult"],
        });
      }
    }
  }
  const tools = turns.flatMap((turn) => turn.tools);
  for (let back = 1; back <= Math.min(DETAIL_TOOLS, tools.length, calls.length); back++) {
    const tool = tools[tools.length - back];
    const call = calls[calls.length - back];
    if (tool === undefined || call === undefined || tool.name !== call.name) break;
    const command = call.input["command"];
    if (typeof command === "string" && command !== "") {
      tool.command = command.slice(0, DETAIL_COMMAND_CHARS);
    }
    const result = results.get(call.id);
    let diff = toolDiff(call.name, call.input);
    const edited = bashEdits(result?.extra);
    if (edited !== undefined) {
      diff = edited.diff;
      tool.changed = edited.names;
      tool.added = diff.filter((row) => row.sign === "+").length;
      tool.removed = diff.length - tool.added;
    }
    if (diff.length > 0) tool.diff = diff.slice(0, DETAIL_DIFF_LINES);
    if (diff.length > DETAIL_DIFF_LINES) tool.diffCut = true;
    if (result === undefined) {
      tool.running = true;
      continue;
    }
    tool.failed = result.failed;
    if (result.text !== "") tool.result = result.text;
  }
  return contextTokens;
}

function toolDiff(name: string, input: Record<string, unknown>): NonNullable<ChatTool["diff"]> {
  const out: NonNullable<ChatTool["diff"]> = [];
  const push = (sign: "+" | "-", value: unknown): void => {
    if (typeof value !== "string" || value === "") return;
    const rows = value.split("\n");
    if (rows.at(-1) === "") rows.pop();
    for (const row of rows) out.push({ sign, text: row.slice(0, DETAIL_LINE_CHARS) });
  };
  const change = (edit: unknown): void => {
    if (typeof edit !== "object" || edit === null) return;
    const fields = edit as Record<string, unknown>;
    push("-", fields["old_string"]);
    push("+", fields["new_string"]);
  };
  if (name === "Edit") change(input);
  else if (name === "MultiEdit" && Array.isArray(input["edits"])) input["edits"].forEach(change);
  else if (name === "Write") push("+", input["content"]);
  return out;
}

/** The lines a command changed, as the CLI records them beside its result. */
function bashEdits(
  extra: unknown,
): { names: string; diff: NonNullable<ChatTool["diff"]> } | undefined {
  const record = extra as { bashEditDiff?: { files?: unknown } } | null | undefined;
  const files = record?.bashEditDiff?.files;
  if (!Array.isArray(files)) return undefined;
  const names: string[] = [];
  const diff: NonNullable<ChatTool["diff"]> = [];
  for (const file of files as { filePath?: unknown; hunks?: unknown }[]) {
    if (typeof file?.filePath !== "string" || !Array.isArray(file.hunks)) continue;
    names.push(basename(file.filePath));
    for (const hunk of file.hunks as { lines?: unknown }[]) {
      if (!Array.isArray(hunk?.lines)) continue;
      for (const row of hunk.lines) {
        if (typeof row !== "string" || (row[0] !== "+" && row[0] !== "-")) continue;
        diff.push({ sign: row[0], text: row.slice(1, 1 + DETAIL_LINE_CHARS) });
      }
    }
  }
  return names.length === 0 ? undefined : { names: names.slice(0, 5).join(", "), diff };
}

/** A result's text, bounded and without terminal colours. */
function resultText(content: unknown): string {
  const text = Array.isArray(content)
    ? content
        .map((part) =>
          typeof part === "object" && part !== null && typeof part.text === "string"
            ? part.text
            : "",
        )
        .join("\n")
    : typeof content === "string"
      ? content
      : "";
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping terminal colours is the point.
      .replaceAll(/\x1b\[[0-9;?]*[a-zA-Z]|[\x00-\x08\x0b-\x1f\x7f]/g, "")
      .trim()
      .split("\n")
      .slice(0, DETAIL_RESULT_LINES)
      .join("\n")
      .slice(0, DETAIL_RESULT_CHARS)
  );
}

/** The longest command line a chat tool shows before cutting it. */
const TARGET_CHARS = 80;

export function chatTool(name: string, input: unknown): ChatTool {
  const tool: ChatTool = { name };
  if (typeof input !== "object" || input === null) return tool;
  const fields = input as Record<string, unknown>;
  const target = toolTarget(fields);
  if (target !== undefined) tool.target = target;

  if (name === "Edit") {
    tool.added = lineCount(fields["new_string"]);
    tool.removed = lineCount(fields["old_string"]);
  } else if (name === "MultiEdit" && Array.isArray(fields["edits"])) {
    let added = 0;
    let removed = 0;
    for (const edit of fields["edits"]) {
      if (typeof edit !== "object" || edit === null) continue;
      const change = edit as Record<string, unknown>;
      added += lineCount(change["new_string"]);
      removed += lineCount(change["old_string"]);
    }
    tool.added = added;
    tool.removed = removed;
  } else if (name === "Write") {
    tool.added = lineCount(fields["content"]);
  }
  return tool;
}

/** What a tool call ran on, from the first input field that names it. */
export function toolTarget(fields: Record<string, unknown>): string | undefined {
  const path = fields["file_path"];
  if (typeof path === "string" && path !== "") return basename(path);
  const command = fields["command"];
  if (typeof command === "string" && command !== "") {
    // A command can open on a blank line, or end its lines Windows-style;
    // the first line with something on it is the one that says what ran.
    const first = command.split(/\r?\n/).find((row) => row.trim() !== "");
    if (first !== undefined) {
      return first.length > TARGET_CHARS ? `${first.slice(0, TARGET_CHARS)}…` : first;
    }
  }
  for (const key of ["pattern", "url"]) {
    const value = fields[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return undefined;
}

/** Lines in a string as an editor counts them: a trailing newline ends a line, it does not start one. */
function lineCount(value: unknown): number {
  if (typeof value !== "string" || value === "") return 0;
  const lines = value.split("\n").length;
  return value.endsWith("\n") ? lines - 1 : lines;
}

/** The model the CLI records on an API-error turn it wrote itself. */
const SYNTHETIC_MODEL = "<synthetic>";

/**
 * A parsed transcript record as a conversation turn: its role, whole fields
 * and `message` body. Undefined for anything that is not a user or assistant
 * turn, or that the CLI injected (`isMeta`). The one rule readTurns and the
 * desktop chat document share, so they cannot disagree about which records
 * are conversation.
 */
export function claudeConversationRecord(
  record: unknown,
):
  | { role: "user" | "assistant"; fields: Record<string, unknown>; body: Record<string, unknown> }
  | undefined {
  if (typeof record !== "object" || record === null) return undefined;
  const fields = record as Record<string, unknown>;
  const role = fields["type"];
  if (role !== "user" && role !== "assistant") return undefined;
  // The CLI records its own injections as "user" turns — a skill's entire
  // instruction file, a system reminder — and flags them isMeta. Nobody
  // typed them, and rendered as the user's words a skill's manual dwarfs
  // the conversation it was injected into.
  if (fields["isMeta"] === true) return undefined;
  const message = fields["message"];
  if (typeof message !== "object" || message === null) return undefined;
  return { role, fields, body: message as Record<string, unknown> };
}

/**
 * The model an assistant record names. An API error is written as an
 * assistant record whose model is "<synthetic>": not a model, so it must not
 * replace the real one.
 */
export function claudeRecordModel(
  role: "user" | "assistant",
  body: Record<string, unknown>,
): string | undefined {
  const model = body["model"];
  return role === "assistant" && typeof model === "string" && model !== SYNTHETIC_MODEL
    ? model
    : undefined;
}

type ConversationRecord = NonNullable<ReturnType<typeof claudeConversationRecord>>;

/**
 * A message the person sent while the agent worked. The CLI records it as a
 * `queued_command` attachment and never as a user turn, so without this it
 * is missing from the conversation it steered.
 */
function queuedPrompt(record: unknown): ConversationRecord | undefined {
  if (typeof record !== "object" || record === null) return undefined;
  const fields = record as Record<string, unknown>;
  if (fields["type"] !== "attachment" || fields["isSidechain"] === true) return undefined;
  const attachment = fields["attachment"];
  if (typeof attachment !== "object" || attachment === null) return undefined;
  const queued = attachment as Record<string, unknown>;
  if (queued["type"] !== "queued_command" || queued["commandMode"] !== "prompt") return undefined;
  return {
    role: "user",
    fields: { origin: queued["origin"] },
    body: { content: queued["prompt"] },
  };
}

/** Openings of "user" text the CLI writes itself. */
const CLI_OPENINGS = ["<task-notification>", "[Request interrupted by user"];

/** A "user" record nobody typed: a background task's end, an interruption, another agent's report. */
function isAgentNote({ role, fields, body }: ConversationRecord): boolean {
  if (role !== "user") return false;
  const kind = (fields["origin"] as { kind?: unknown } | null | undefined)?.kind;
  if (kind === "task-notification" || kind === "peer") return true;
  const content = body["content"];
  const first = Array.isArray(content)
    ? (content[0] as { text?: unknown } | null | undefined)?.text
    : content;
  if (typeof first !== "string") return false;
  const text = first.trimStart();
  return CLI_OPENINGS.some((opening) => text.startsWith(opening));
}

/**
 * The conversation in a Claude transcript, with each tool call shaped by
 * `toTool` — the reading both parseTranscript and parseChatTranscript share,
 * so the two can never disagree about which turns exist.
 */
function readTurns<T>(
  text: string,
  toTool: (name: string, input: unknown) => T,
): { turns: { role: "user" | "assistant"; text: string; tools: T[] }[]; model?: string } {
  const entries: { role: "user" | "assistant"; text: string; tools: T[] }[] = [];
  let model: string | undefined;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      // One unreadable line is not a reason to lose the other thousand.
      continue;
    }
    const found = queuedPrompt(record) ?? claudeConversationRecord(record);
    if (found === undefined || isAgentNote(found)) continue;
    const { role, body } = found;
    const next = claudeRecordModel(role, body);
    if (next !== undefined) model = next;
    const turn = transcriptTurn(body["content"], toTool);
    if (turn === undefined) continue;
    if (turn.text === "" && turn.tools.length === 0) continue;

    // An agent's tool calls arrive one record each. Rendered separately they
    // stack a dozen chips down the page, one block apiece, for what is a
    // single stretch of work — so a wordless assistant turn folds its tools
    // into the assistant turn before it. It never folds across the user:
    // the next thing the user said is the boundary that matters.
    const previous = entries.at(-1);
    if (turn.text === "" && role === "assistant" && previous?.role === "assistant") {
      previous.tools.push(...turn.tools);
      continue;
    }
    entries.push({ role, ...turn });
  }
  return model === undefined ? { turns: entries } : { turns: entries, model };
}

/**
 * A Copilot session's `events.jsonl` as a conversation — the counterpart of
 * parseTranscript() for the other format.
 *
 * Copilot records a typed event stream (its published
 * `session-events.schema.json`): a session is `session.start`, then
 * `user.message` and `assistant.message` events among dozens of others —
 * deltas, tool progress, hooks, usage — none of which is the conversation.
 * Only the two message types are read, and only `content` from each, plus
 * the names in an assistant message's `toolRequests`.
 *
 * A user message carrying `source` was injected (a skill's instructions,
 * by the schema's own description, "should be hidden"), and an autopilot
 * continuation was written by the loop, not the user; neither is shown as
 * the user's words. Wordless assistant turns fold into the one before, the
 * same rule parseTranscript follows.
 */
export function parseCopilotTranscript(text: string): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof record !== "object" || record === null) continue;
    const fields = record as Record<string, unknown>;
    const data = fields["data"];
    if (typeof data !== "object" || data === null) continue;
    const body = data as Record<string, unknown>;

    if (fields["type"] === "user.message") {
      if (body["source"] !== undefined || body["isAutopilotContinuation"] === true) continue;
      const content = body["content"];
      if (typeof content !== "string" || content.trim() === "") continue;
      entries.push({ role: "user", text: content.trim(), tools: [] });
      continue;
    }

    if (fields["type"] !== "assistant.message") continue;
    // A sub-agent's messages carry the tool call that spawned them; they are
    // its conversation, not this one.
    if (body["parentToolCallId"] !== undefined) continue;
    const content = body["content"];
    const textPart = typeof content === "string" ? content.trim() : "";
    const tools: string[] = [];
    const requests = body["toolRequests"];
    if (Array.isArray(requests)) {
      for (const request of requests) {
        if (typeof request !== "object" || request === null) continue;
        const name = (request as Record<string, unknown>)["name"];
        tools.push(typeof name === "string" && name !== "" ? name : "tool");
      }
    }
    if (textPart === "" && tools.length === 0) continue;

    const previous = entries.at(-1);
    if (textPart === "" && previous?.role === "assistant") {
      previous.tools.push(...tools);
      continue;
    }
    entries.push({ role: "assistant", text: textPart, tools });
  }
  return entries;
}

/**
 * The file holding a session's conversation and the parser that reads it,
 * from the path its row was imported from. A Copilot row points at the
 * session's `workspace.yaml` — the metadata the importer reads — and its
 * conversation is the `events.jsonl` beside it.
 */
export function transcriptSource(path: string): {
  path: string;
  parse: (text: string) => TranscriptEntry[];
} {
  if (basename(path) === "workspace.yaml") {
    return { path: join(dirname(path), "events.jsonl"), parse: parseCopilotTranscript };
  }
  return { path, parse: parseTranscript };
}

/** One message's readable text and the tools it used, each shaped by `toTool`. */
function transcriptTurn<T>(
  content: unknown,
  toTool: (name: string, input: unknown) => T,
): { text: string; tools: T[] } | undefined {
  if (typeof content === "string") {
    if (isLocalCommandNoise(content)) return undefined;
    return { text: readableCommand(content).trim(), tools: [] };
  }
  if (!Array.isArray(content)) return undefined;

  const parts: string[] = [];
  const tools: T[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const fields = block as Record<string, unknown>;
    const kind = fields["type"];
    if (kind === "text") {
      const text = fields["text"];
      if (typeof text === "string" && text.trim() !== "") parts.push(readableCommand(text).trim());
      continue;
    }
    if (kind === "tool_use") {
      const name = fields["name"];
      tools.push(toTool(typeof name === "string" ? name : "tool", fields["input"]));
    }
    // thinking and tool_result are deliberately dropped — see the doc above.
  }
  return { text: parts.join("\n\n"), tools };
}

/**
 * Whether a path relative to an agent's `projects/` directory is a session
 * transcript.
 *
 * Sessions live exactly one level down — `<escaped-cwd>/<session-id>.jsonl` —
 * and a recursive listing reaches further than that. Two levels deeper sit
 * the subagent transcripts, which carry their PARENT's `sessionId` and `cwd`:
 * import one and it upserts onto the parent's row, replacing the user's own
 * summary, start time and model with a subagent's. Seen on real data before
 * this guard existed — one session's summary became "You are implementing
 * Task 5 of a plan…", its startedAt an hour late and its model the
 * subagent's — and there were 810 such files against 369 real sessions, so
 * the wrong value won far more often than the right one.
 */
export function isSessionTranscriptEntry(entry: string): boolean {
  if (!entry.endsWith(".jsonl")) return false;
  return entry.split(sep).length === 2;
}

/**
 * The real filesystem behind `listFiles`, `readHead` and `watch`.
 *
 * Kept to the three functions and nothing else, so that what the importer's
 * own tests cannot cover is only the syscalls themselves. Every failure
 * here is "some directory on this machine is not what we expected", and
 * none of them is worth taking a startup path down over.
 */
export function createFsImportDeps(): Pick<
  SessionImporterDeps,
  "listFiles" | "readHead" | "watch"
> {
  return {
    async listFiles(dir, format) {
      // Copilot keeps a directory per session and the metadata in one file
      // inside it, so the listing is one level deep and names that file
      // rather than globbing for an extension.
      if (format === "copilot") {
        let sessions: string[];
        try {
          sessions = await readdir(dir);
        } catch {
          // Copilot not installed, or never run. Contributes nothing.
          return [];
        }
        const found: TranscriptFile[] = [];
        for (const session of sessions) {
          const path = join(dir, session, "workspace.yaml");
          try {
            const info = await stat(path);
            if (!info.isFile()) continue;
            found.push({ path, mtime: info.mtimeMs });
          } catch {
            // A session directory with no workspace.yaml — a crash
            // mid-write, or a shape this does not know. Skipped, not fatal.
          }
        }
        return found;
      }

      let entries: string[];
      try {
        // Recursive because transcripts sit one level down, in a directory
        // per escaped cwd — a name this code never parses. Recursion goes
        // deeper than that, though, so isSessionTranscriptEntry keeps only
        // the one level that holds sessions.
        entries = await readdir(dir, { recursive: true });
      } catch {
        // A configDir that does not exist yet is the ordinary case for a
        // freshly configured agent, not an error: it contributes nothing.
        return [];
      }

      const files: TranscriptFile[] = [];
      for (const entry of entries) {
        if (!isSessionTranscriptEntry(entry)) continue;
        const path = join(dir, entry);
        try {
          const info = await stat(path);
          if (!info.isFile()) continue;
          files.push({ path, mtime: info.mtimeMs });
        } catch {
          // Listed a moment ago, gone now.
        }
      }
      return files;
    },

    async readHead(path) {
      const handle = await open(path, "r");
      try {
        const buffer = Buffer.alloc(HEAD_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
        return buffer.subarray(0, bytesRead).toString("utf8");
      } finally {
        await handle.close();
      }
    },

    watch(dir, onChange) {
      const watcher = watchDir(dir, { recursive: true }, (_event, filename) => {
        // Either format's metadata file. A Copilot session announces itself
        // by its workspace.yaml the same way a Claude one does by its
        // transcript; everything else under these directories is noise.
        const name = filename?.toString() ?? "";
        if (!name.endsWith(".jsonl") && !name.endsWith("workspace.yaml")) return;
        const path = join(dir, name);
        // The stat is what dates the change; a watch event carries no
        // mtime of its own, and mtime is where lastActivityAt comes from.
        void stat(path)
          .then((info) => {
            if (info.isFile()) onChange({ path, mtime: info.mtimeMs });
          })
          .catch(() => {
            // A transcript that vanished between the event and the stat.
          });
      });
      // An error on the watcher (the directory removed under it) must not
      // reach the process as an unhandled 'error' event.
      watcher.on("error", () => watcher.close());
      return { close: () => watcher.close() };
    },
  };
}
