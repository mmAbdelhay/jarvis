import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  SCROLLBACK_FILE_PATTERN,
  parseWorkspace,
  sanitizeScrollback,
  serializeWorkspace,
  type PersistedSession,
  type PersistedTab,
  type TerminalInfo,
  type WorkspaceState,
  type WorkspaceTab,
} from "@jarvis/core";

/**
 * Workspace tabs across restarts: a debounced, atomic save of the tab list
 * to Jarvis's own state directory, and the restore that rebuilds it at
 * startup. Every side effect is injected so both halves are testable pure.
 */

export const WORKSPACE_STATE_FILE = "workspace.json";
export const SAVE_DEBOUNCE_MS = 500;

/** The filesystem the saver and the restore need — synchronous on purpose:
 *  the shutdown path cannot await. */
export type WorkspaceFs = {
  /** Creates the directory, private to the user (0o700). */
  mkdir(dir: string): void;
  /** Undefined when the file does not exist or cannot be read. */
  readFile(path: string): string | undefined;
  /** Private to the user (0o600). */
  writeFile(path: string, data: string): void;
  /** Creates the file only if it does not exist; false when it does. */
  createExclusive(path: string, data: string): boolean;
  rename(from: string, to: string): void;
  readdir(dir: string): string[];
  rm(path: string): void;
};

/** The real filesystem. The state holds everything a terminal printed, so
 *  the directory and its files are readable by the user alone, like the
 *  other stores. */
export function createNodeWorkspaceFs(): WorkspaceFs {
  return {
    mkdir: (dir) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
    },
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    writeFile: (path, data) => writeFileSync(path, data, { encoding: "utf8", mode: 0o600 }),
    createExclusive: (path, data) => {
      try {
        writeFileSync(path, data, { encoding: "utf8", mode: 0o600, flag: "wx" });
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error;
      }
    },
    rename: (from, to) => renameSync(from, to),
    readdir: (dir) => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    },
    rm: (path) => rmSync(path, { force: true }),
  };
}

export type Clock = {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export type WorkspaceSaverDeps = {
  fs: WorkspaceFs;
  /** The directory holding the state file and the scrollback files. */
  dir: string;
  clock: Clock;
  state(): WorkspaceState;
  restorable(tab: WorkspaceTab): boolean;
  /** Cwd, Claude session and scrollback of a terminal tab, from what the
   *  host has already learned — never a scan. */
  terminalInfo(tab: WorkspaceTab): TerminalInfo | undefined;
  /** Refreshes what terminalInfo answers from (process scans). Awaited
   *  before a debounced write; errors are ignored. */
  refreshTerminals?(): Promise<void>;
  debounceMs?: number;
  log(message: string): void;
};

export type WorkspaceSaver = {
  /** Allows saving; until called every request is ignored, so the tabs a
   *  restore is still opening are never written as if they were the state. */
  start(): void;
  /** A state change happened: write after the debounce. */
  schedule(): void;
  /** Writes now, synchronously, if started and not disposed. */
  flushSync(): void;
  /** No further writes, and the pending one is dropped. */
  dispose(): void;
};

export function createWorkspaceSaver(deps: WorkspaceSaverDeps): WorkspaceSaver {
  const debounceMs = deps.debounceMs ?? SAVE_DEBOUNCE_MS;
  let started = false;
  let disposed = false;
  let timer: unknown;
  let lastState = "";
  const lastScrollbacks = new Set<string>();
  let warned = false;

  function writeNow(): void {
    if (!started || disposed) return;
    try {
      const { workspace, scrollbacks } = serializeWorkspace(deps.state(), {
        savedAt: deps.clock.now(),
        restorable: deps.restorable,
        terminalInfo: deps.terminalInfo,
      });
      const comparable = JSON.stringify({ ...workspace, savedAt: 0 });
      // A file's name carries its content hash, so one already written is
      // never written again.
      const stale = [...scrollbacks].filter(([file]) => !lastScrollbacks.has(file));
      if (comparable === lastState && stale.length === 0) return;

      deps.fs.mkdir(deps.dir);
      // Scrollback first, the state file last: the state file never names a
      // file that is not there yet.
      for (const [file, text] of stale) {
        atomicWrite(join(deps.dir, file), text);
        lastScrollbacks.add(file);
      }
      atomicWrite(join(deps.dir, WORKSPACE_STATE_FILE), `${JSON.stringify(workspace)}\n`);
      lastState = comparable;
      // Only now that the state file names the new set: the old files go,
      // and so does any temp file a crash left behind.
      for (const file of [...lastScrollbacks]) {
        if (!scrollbacks.has(file)) lastScrollbacks.delete(file);
      }
      for (const file of deps.fs.readdir(deps.dir)) {
        const orphan = SCROLLBACK_FILE_PATTERN.test(file) && !scrollbacks.has(file);
        if (orphan || file.endsWith(".tmp")) deps.fs.rm(join(deps.dir, file));
      }
      warned = false;
    } catch (error) {
      if (!warned) {
        warned = true;
        deps.log(
          `workspace: saving tabs failed: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  function atomicWrite(path: string, data: string): void {
    const tmp = `${path}.tmp`;
    deps.fs.writeFile(tmp, data);
    deps.fs.rename(tmp, path);
  }

  function fire(): void {
    timer = undefined;
    if (!started || disposed) return;
    const refresh = deps.refreshTerminals;
    if (refresh === undefined) {
      writeNow();
      return;
    }
    void refresh()
      .catch(() => undefined)
      .then(writeNow);
  }

  return {
    start() {
      started = true;
    },
    schedule() {
      if (!started || disposed) return;
      if (timer !== undefined) deps.clock.clearTimeout(timer);
      timer = deps.clock.setTimeout(fire, debounceMs);
    },
    flushSync() {
      if (timer !== undefined) deps.clock.clearTimeout(timer);
      timer = undefined;
      writeNow();
    },
    dispose() {
      disposed = true;
      if (timer !== undefined) deps.clock.clearTimeout(timer);
      timer = undefined;
    },
  };
}

/** Plain text and colour only: nothing here moves the cursor or changes a
 *  terminal mode, so the new shell's prompt lands on the line below. */
export const RESTORED_SEPARATOR = "\x1b[2m── restored · previous session ended ──\x1b[0m\r\n";

const BAD_FILE = /^workspace\.json\.bad-(\d+)$/;
export const KEEP_BAD_FILES = 3;

/** The text a restored terminal starts with: saved output (sanitised again,
 *  because the file is not trusted), on its own lines, then the separator. */
export function restoredScreen(saved: string): string {
  const body = sanitizeScrollback(saved).replace(/\r?\n/g, "\r\n");
  const lead = body === "" || body.endsWith("\r\n") ? body : `${body}\r\n`;
  return `${lead}${RESTORED_SEPARATOR}`;
}

export type WorkspaceRestoreDeps = {
  fs: Pick<WorkspaceFs, "readFile" | "rename" | "readdir" | "rm">;
  dir: string;
  now(): number;
  /** Project name → directory, from config. */
  projects: Readonly<Record<string, string>>;
  home: string;
  /** TabHost's side. */
  tabs: {
    restoreHosted: (tab: {
      project: string;
      url: string;
      kind: "web" | "editor" | "database" | "cluster" | "chat";
      title: string;
      customTitle?: string | undefined;
      detail?: string | undefined;
    }) => string | undefined;
    openApi(project: string): string;
    openDocker(project: string): string;
    openRoom(project: string): string;
    rename(id: string, title: string): void;
    activate(id: string): void;
  };
  /** Opens a terminal through the terminal handlers; undefined on refusal. */
  openTerminal(project: string, cwd: string): string | undefined;
  seedScrollback(tabId: string, text: string): void;
  sendInput(tabId: string, data: string): void;
  directoryExists(path: string): Promise<boolean>;
  fileExists(path: string): boolean;
  /** The command that resumes `session`, or undefined when its agent no
   *  longer exists. */
  resumeCommand(session: PersistedSession): string | undefined;
  /** A resume was typed into `tabId`: the session stays known to the saver
   *  until a scan has seen its process. */
  onResumed?(tabId: string, session: PersistedSession): void;
  log(message: string): void;
};

/** An unreadable file is set aside before anything can overwrite it, so a
 *  newer build's file survives a downgrade; only the newest few are kept. */
function setAside(deps: WorkspaceRestoreDeps, file: string): void {
  try {
    deps.fs.rename(file, `${file}.bad-${deps.now()}`);
    const bad = deps.fs
      .readdir(deps.dir)
      .map((name) => ({ name, at: Number(BAD_FILE.exec(name)?.[1]) }))
      .filter((entry) => Number.isFinite(entry.at))
      .sort((a, b) => b.at - a.at);
    for (const old of bad.slice(KEEP_BAD_FILES)) deps.fs.rm(join(deps.dir, old.name));
  } catch (error) {
    deps.log(`workspace: could not set the saved tabs aside: ${errorText(error)}`);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Where a restored terminal starts, and whether its Claude session comes
 *  back: only when its agent exists, its transcript is there and the
 *  directory Claude itself ran in is — a session is found by that
 *  directory, so it is resumed from there or not at all. */
async function terminalPlan(
  deps: WorkspaceRestoreDeps,
  tab: PersistedTab,
  projectDir: string,
): Promise<{ cwd: string; resume?: { session: PersistedSession; command: string } }> {
  const session = tab.terminal?.session;
  if (
    session?.cwd !== undefined &&
    (session.transcriptPath === undefined || deps.fileExists(session.transcriptPath)) &&
    (await deps.directoryExists(session.cwd))
  ) {
    const command = deps.resumeCommand(session);
    if (command !== undefined) return { cwd: session.cwd, resume: { session, command } };
  }
  for (const candidate of [tab.terminal?.cwd, projectDir]) {
    if (candidate !== undefined && candidate !== "" && (await deps.directoryExists(candidate))) {
      return { cwd: candidate };
    }
  }
  return { cwd: deps.home };
}

/** Rebuilds the saved tabs. Never throws: a bad file is set aside and the
 *  workspace starts empty. Returns how many tabs came back. */
export async function restoreWorkspace(deps: WorkspaceRestoreDeps): Promise<number> {
  const file = join(deps.dir, WORKSPACE_STATE_FILE);
  const text = deps.fs.readFile(file);
  if (text === undefined) return 0;
  const parsed = parseWorkspace(text);
  if (!parsed.ok) {
    deps.log(`workspace: ignoring saved tabs (${parsed.reason})`);
    setAside(deps, file);
    return 0;
  }

  let restored = 0;
  let activeId: string | undefined;
  let firstId: string | undefined;
  for (const tab of parsed.workspace.tabs) {
    try {
      const projectDir = deps.projects[tab.project];
      // A project removed from config takes its tabs with it.
      if (projectDir === undefined) continue;
      const id = await restoreTab(deps, tab, projectDir);
      if (id === undefined) continue;
      restored++;
      firstId ??= id;
      if (tab.order === parsed.workspace.active) activeId = id;
    } catch (error) {
      deps.log(`workspace: could not restore a tab: ${errorText(error)}`);
    }
  }
  // The saved active tab may be gone (a dropped project, a sign-in tab);
  // the first tab that came back stands in, so something is on screen and
  // a suspended one is rebuilt rather than left blank.
  const toActivate = activeId ?? firstId;
  if (toActivate !== undefined) deps.tabs.activate(toActivate);
  return restored;
}

async function restoreTab(
  deps: WorkspaceRestoreDeps,
  tab: PersistedTab,
  projectDir: string,
): Promise<string | undefined> {
  const { tabs } = deps;
  switch (tab.kind) {
    case "web":
    case "editor":
    case "database":
    case "cluster":
    case "chat": {
      if (tab.url === "") return undefined;
      return tabs.restoreHosted({
        project: tab.project,
        url: tab.url,
        kind: tab.kind,
        title: tab.title,
        customTitle: tab.customTitle,
        detail: tab.detail,
      });
    }
    case "api":
    case "docker":
    case "room": {
      const id =
        tab.kind === "api"
          ? tabs.openApi(tab.project)
          : tab.kind === "docker"
            ? tabs.openDocker(tab.project)
            : tabs.openRoom(tab.project);
      if (tab.customTitle !== undefined) tabs.rename(id, tab.customTitle);
      return id;
    }
    case "terminal": {
      const plan = await terminalPlan(deps, tab, projectDir);
      // Read before the tab exists, so a missing file costs nothing.
      const file = tab.terminal?.scrollback;
      const scrollback = file === undefined ? undefined : deps.fs.readFile(join(deps.dir, file));
      const id = deps.openTerminal(tab.project, plan.cwd);
      if (id === undefined) return undefined;
      if (scrollback !== undefined && scrollback.trim() !== "") {
        deps.seedScrollback(id, restoredScreen(scrollback));
      }
      if (tab.customTitle !== undefined) tabs.rename(id, tab.customTitle);
      if (plan.resume !== undefined) {
        deps.sendInput(id, `${plan.resume.command}\r`);
        deps.onResumed?.(id, plan.resume.session);
      }
      return id;
    }
  }
}

export const WORKSPACE_LOCK_FILE = "workspace.lock";

export type WorkspaceLockDeps = {
  fs: Pick<WorkspaceFs, "readFile" | "createExclusive" | "rm">;
  dir: string;
  pid: number;
  isAlive(pid: number): boolean;
};

/**
 * One core at a time owns the saved workspace: it restores from it and
 * writes to it. Two would resume the same Claude sessions and overwrite
 * each other's file. The lock is a file holding the owner's pid; one whose
 * owner is gone (a crash, a hard exit) is stale and taken over.
 */
export function createWorkspaceLock(deps: WorkspaceLockDeps) {
  const path = join(deps.dir, WORKSPACE_LOCK_FILE);
  let held = false;
  return {
    tryAcquire(): boolean {
      if (held) return true;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (deps.fs.createExclusive(path, `${deps.pid}\n`)) {
          held = true;
          return true;
        }
        const owner = Number.parseInt(deps.fs.readFile(path) ?? "", 10);
        // Ours from an earlier life of this pid, or unreadable, or dead.
        if (Number.isFinite(owner) && owner !== deps.pid && deps.isAlive(owner)) return false;
        deps.fs.rm(path);
      }
      return false;
    },
    release(): void {
      if (!held) return;
      held = false;
      const owner = Number.parseInt(deps.fs.readFile(path) ?? "", 10);
      if (owner === deps.pid) deps.fs.rm(path);
    },
    get held(): boolean {
      return held;
    },
  };
}

export type WorkspaceLock = ReturnType<typeof createWorkspaceLock>;

/**
 * Runs `activate` once the lock is ours: at once when it is free, otherwise
 * as soon as its owner lets go (or dies: a stale lock is taken over). Polled
 * every `intervalMs`; after `slowAfterMs` it keeps going, every
 * `slowIntervalMs`, and never gives up — `onSlow` fires once at that point.
 * This is what carries the tabs from the app's own core to the daemon (and
 * back): the leaving core flushes and releases, the arriving one restores.
 * Returns a cancel.
 */
export function activateWhenLocked(options: {
  lock: Pick<WorkspaceLock, "tryAcquire">;
  clock: Pick<Clock, "now" | "setTimeout" | "clearTimeout">;
  intervalMs: number;
  slowAfterMs: number;
  slowIntervalMs: number;
  activate(): void;
  onSlow(): void;
}): () => void {
  const started = options.clock.now();
  let timer: unknown;
  let cancelled = false;
  let slow = false;
  const attempt = (): void => {
    timer = undefined;
    if (cancelled) return;
    if (options.lock.tryAcquire()) {
      options.activate();
      return;
    }
    if (!slow && options.clock.now() - started >= options.slowAfterMs) {
      slow = true;
      options.onSlow();
    }
    timer = options.clock.setTimeout(attempt, slow ? options.slowIntervalMs : options.intervalMs);
  };
  attempt();
  return () => {
    cancelled = true;
    if (timer !== undefined) options.clock.clearTimeout(timer);
  };
}
