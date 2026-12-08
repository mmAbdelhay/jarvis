import type { TabKind, WorkspaceState, WorkspaceTab } from "./types.js";

/**
 * The on-disk form of the Workspace, pure: what a restart keeps of the tab
 * list, how it is written and how a file of unknown provenance is read back.
 * Nothing here touches a disk or a process; the desktop's workspace-persist
 * does that around these functions.
 *
 * Only what means something after a restart is kept. Loading, errors,
 * history flags, playing video and page full screen describe a page that no
 * longer exists, so they are never written.
 */

export const WORKSPACE_FILE_VERSION = 1;
/** How much of a terminal's output is kept: the last lines, and a byte cap
 *  because one line has no bounded length. */
export const SCROLLBACK_MAX_LINES = 2000;
export const SCROLLBACK_MAX_BYTES = 256 * 1024;

const TAB_KINDS: ReadonlySet<string> = new Set<TabKind>([
  "web",
  "editor",
  "database",
  "terminal",
  "api",
  "cluster",
  "docker",
  "room",
  "chat",
]);

/** A Claude Code session that was running in a terminal pane. */
export type PersistedSession = {
  sessionId: string;
  /** The agent account that ran it. */
  agentId: string;
  /** Where its transcript was, so a restore can tell it still exists. */
  transcriptPath?: string;
};

export type PersistedTerminal = {
  cwd?: string;
  session?: PersistedSession;
  /** File name, beside the state file, holding the saved scrollback. */
  scrollback?: string;
};

export type PersistedTab = {
  project: string;
  kind: TabKind;
  url: string;
  title: string;
  customTitle?: string;
  detail?: string;
  order: number;
  terminal?: PersistedTerminal;
};

export type PersistedWorkspace = {
  version: typeof WORKSPACE_FILE_VERSION;
  savedAt: number;
  /** `order` of the active tab, if any. */
  active: number | null;
  tabs: PersistedTab[];
};

/** What the host knows about a terminal tab beyond tab state. */
export type TerminalInfo = {
  cwd?: string | undefined;
  session?: PersistedSession | undefined;
  scrollback?: string | undefined;
};

export function scrollbackFileName(order: number): string {
  return `scrollback-${order}.txt`;
}

/** The last SCROLLBACK_MAX_LINES lines, within SCROLLBACK_MAX_BYTES, always
 *  starting on a line boundary so a cut never begins mid escape sequence. */
export function trimScrollback(text: string): string {
  let out = text;
  const lines = out.split("\n");
  if (lines.length > SCROLLBACK_MAX_LINES) {
    out = lines.slice(lines.length - SCROLLBACK_MAX_LINES).join("\n");
  }
  if (out.length > SCROLLBACK_MAX_BYTES) {
    out = out.slice(out.length - SCROLLBACK_MAX_BYTES);
    const newline = out.indexOf("\n");
    out = newline === -1 ? "" : out.slice(newline + 1);
  }
  return out;
}

export type SerializeOptions = {
  savedAt: number;
  /** False for a tab that cannot be meaningfully restored. */
  restorable(tab: WorkspaceTab): boolean;
  terminalInfo(tab: WorkspaceTab): TerminalInfo | undefined;
};

export function serializeWorkspace(
  state: WorkspaceState,
  options: SerializeOptions,
): { workspace: PersistedWorkspace; scrollbacks: Map<string, string> } {
  const scrollbacks = new Map<string, string>();
  const tabs: PersistedTab[] = [];
  let active: number | null = null;
  for (const tab of state.tabs) {
    if (!options.restorable(tab)) continue;
    const order = tabs.length;
    const persisted: PersistedTab = {
      project: tab.project,
      kind: tab.kind,
      url: tab.url,
      title: tab.title,
      ...(tab.customTitle === undefined ? {} : { customTitle: tab.customTitle }),
      ...(tab.detail === undefined ? {} : { detail: tab.detail }),
      order,
    };
    if (tab.kind === "terminal") {
      const info = options.terminalInfo(tab);
      const terminal: PersistedTerminal = {};
      if (info?.cwd !== undefined) terminal.cwd = info.cwd;
      if (info?.session !== undefined) terminal.session = info.session;
      const scrollback = trimScrollback(info?.scrollback ?? "");
      if (scrollback !== "") {
        const file = scrollbackFileName(order);
        scrollbacks.set(file, scrollback);
        terminal.scrollback = file;
      }
      persisted.terminal = terminal;
    }
    if (tab.id === state.activeTabId) active = order;
    tabs.push(persisted);
  }
  return {
    workspace: { version: WORKSPACE_FILE_VERSION, savedAt: options.savedAt, active, tabs },
    scrollbacks,
  };
}

const isString = (value: unknown): value is string => typeof value === "string";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseTerminal(raw: unknown): PersistedTerminal | undefined {
  if (!isRecord(raw)) return undefined;
  const terminal: PersistedTerminal = {};
  if (isString(raw["cwd"]) && raw["cwd"] !== "") terminal.cwd = raw["cwd"];
  if (isString(raw["scrollback"]) && /^scrollback-\d+\.txt$/.test(raw["scrollback"])) {
    terminal.scrollback = raw["scrollback"];
  }
  const session = raw["session"];
  if (
    isRecord(session) &&
    isString(session["sessionId"]) &&
    isString(session["agentId"]) &&
    session["sessionId"] !== "" &&
    session["agentId"] !== ""
  ) {
    terminal.session = {
      sessionId: session["sessionId"],
      agentId: session["agentId"],
      ...(isString(session["transcriptPath"]) ? { transcriptPath: session["transcriptPath"] } : {}),
    };
  }
  return terminal;
}

export type ParseResult =
  | { ok: true; workspace: PersistedWorkspace }
  | { ok: false; reason: string };

/** Reads a state file's text. Never throws: anything unreadable, or of a
 *  version this build does not know, is a refusal with a reason. */
export function parseWorkspace(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not valid JSON" };
  }
  if (!isRecord(raw)) return { ok: false, reason: "not an object" };
  if (raw["version"] !== WORKSPACE_FILE_VERSION) {
    return { ok: false, reason: `unknown version ${String(raw["version"])}` };
  }
  if (!Array.isArray(raw["tabs"])) return { ok: false, reason: "no tab list" };

  const parsed: PersistedTab[] = [];
  for (const entry of raw["tabs"] as unknown[]) {
    if (!isRecord(entry)) continue;
    const { project, kind, url, title } = entry;
    if (!isString(project) || !isString(kind) || !TAB_KINDS.has(kind)) continue;
    const tab: PersistedTab = {
      project,
      kind: kind as TabKind,
      url: isString(url) ? url : "",
      title: isString(title) ? title : "",
      order: typeof entry["order"] === "number" ? entry["order"] : parsed.length,
    };
    if (isString(entry["customTitle"]) && entry["customTitle"] !== "") {
      tab.customTitle = entry["customTitle"];
    }
    if (isString(entry["detail"]) && entry["detail"] !== "") tab.detail = entry["detail"];
    if (kind === "terminal") {
      const terminal = parseTerminal(entry["terminal"]);
      if (terminal !== undefined) tab.terminal = terminal;
    }
    parsed.push(tab);
  }
  parsed.sort((a, b) => a.order - b.order);
  const active = typeof raw["active"] === "number" ? raw["active"] : null;
  return {
    ok: true,
    workspace: {
      version: WORKSPACE_FILE_VERSION,
      savedAt: typeof raw["savedAt"] === "number" ? raw["savedAt"] : 0,
      active,
      tabs: parsed,
    },
  };
}
