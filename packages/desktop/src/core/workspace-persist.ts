import { join } from "node:path";
import {
  parseWorkspace,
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
const SCROLLBACK_FILE = /^scrollback-\d+\.txt$/;
export const SAVE_DEBOUNCE_MS = 500;

/** The filesystem the saver and the restore need — synchronous on purpose:
 *  the shutdown path cannot await. */
export type WorkspaceFs = {
  mkdir(dir: string): void;
  /** Undefined when the file does not exist or cannot be read. */
  readFile(path: string): string | undefined;
  writeFile(path: string, data: string): void;
  rename(from: string, to: string): void;
  readdir(dir: string): string[];
  rm(path: string): void;
};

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
  const lastScrollbacks = new Map<string, string>();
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
      const stale = [...scrollbacks].filter(([file, text]) => lastScrollbacks.get(file) !== text);
      if (comparable === lastState && stale.length === 0) return;

      deps.fs.mkdir(deps.dir);
      // Scrollback first, the state file last: the state file never names a
      // file that is not there yet.
      for (const [file, text] of stale) {
        atomicWrite(join(deps.dir, file), text);
        lastScrollbacks.set(file, text);
      }
      atomicWrite(join(deps.dir, WORKSPACE_STATE_FILE), `${JSON.stringify(workspace)}\n`);
      lastState = comparable;
      for (const file of [...lastScrollbacks.keys()]) {
        if (!scrollbacks.has(file)) lastScrollbacks.delete(file);
      }
      for (const file of deps.fs.readdir(deps.dir)) {
        if (SCROLLBACK_FILE.test(file) && !scrollbacks.has(file)) {
          deps.fs.rm(join(deps.dir, file));
        }
      }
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

export const RESTORED_SEPARATOR =
  "\r\n\x1b[?1049l\x1b[?25h\x1b[0m\x1b[2m── restored · previous session ended ──\x1b[0m\r\n";

export type WorkspaceRestoreDeps = {
  fs: Pick<WorkspaceFs, "readFile">;
  dir: string;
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
    }) => string;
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
  log(message: string): void;
};

/** Where a restored terminal starts: its saved directory, else the
 *  project's, else home. */
async function terminalCwd(
  deps: WorkspaceRestoreDeps,
  tab: PersistedTab,
  projectDir: string,
): Promise<string> {
  for (const candidate of [tab.terminal?.cwd, projectDir]) {
    if (candidate !== undefined && candidate !== "" && (await deps.directoryExists(candidate))) {
      return candidate;
    }
  }
  return deps.home;
}

/** Rebuilds the saved tabs. Never throws: a bad file is logged once and the
 *  workspace starts empty. Returns how many tabs came back. */
export async function restoreWorkspace(deps: WorkspaceRestoreDeps): Promise<number> {
  const text = deps.fs.readFile(join(deps.dir, WORKSPACE_STATE_FILE));
  if (text === undefined) return 0;
  const parsed = parseWorkspace(text);
  if (!parsed.ok) {
    deps.log(`workspace: ignoring saved tabs (${parsed.reason})`);
    return 0;
  }

  let restored = 0;
  let activeId: string | undefined;
  for (const tab of parsed.workspace.tabs) {
    try {
      const projectDir = deps.projects[tab.project];
      // A project removed from config takes its tabs with it.
      if (projectDir === undefined) continue;
      const id = await restoreTab(deps, tab, projectDir);
      if (id === undefined) continue;
      restored++;
      if (tab.order === parsed.workspace.active) activeId = id;
    } catch (error) {
      deps.log(
        `workspace: could not restore a tab: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
  if (activeId !== undefined) deps.tabs.activate(activeId);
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
      const cwd = await terminalCwd(deps, tab, projectDir);
      // Read before the tab exists, so a missing file costs nothing.
      const file = tab.terminal?.scrollback;
      const scrollback = file === undefined ? undefined : deps.fs.readFile(join(deps.dir, file));
      const id = deps.openTerminal(tab.project, cwd);
      if (id === undefined) return undefined;
      if (scrollback !== undefined && scrollback !== "") {
        deps.seedScrollback(id, scrollback + RESTORED_SEPARATOR);
      }
      if (tab.customTitle !== undefined) tabs.rename(id, tab.customTitle);
      const session = tab.terminal?.session;
      if (
        session !== undefined &&
        // Resumed only where it ran: a session is found by its directory.
        cwd === tab.terminal?.cwd &&
        (session.transcriptPath === undefined || deps.fileExists(session.transcriptPath))
      ) {
        const command = deps.resumeCommand(session);
        if (command !== undefined) deps.sendInput(id, `${command}\r`);
      }
      return id;
    }
  }
}
