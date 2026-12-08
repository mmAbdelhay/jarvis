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
  /** Claude's own working directory (not the shell's): a session is found
   *  by the directory it ran in, so it is only resumed from there. */
  cwd?: string;
};

export type PersistedTerminal = {
  cwd?: string;
  session?: PersistedSession;
  /** File name, beside the state file, holding the saved (sanitised) scrollback. */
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
  /** The pane's retained output, raw. Sanitised on the way to disk. */
  scrollback?: string | undefined;
  /** Whether the front of `scrollback` was cut by retention, so it may
   *  start inside an escape sequence. */
  scrollbackTruncated?: boolean | undefined;
};

/** Matches the files scrollbackFileName produces. */
export const SCROLLBACK_FILE_PATTERN = /^scrollback-\d+-[0-9a-f]{8}\.txt$/;

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Named by tab position and content, so a file the state file points at is
 *  never rewritten with other text: a crash between the two writes still
 *  leaves a consistent pair, and unchanged text is not written again. */
export function scrollbackFileName(order: number, text: string): string {
  return `scrollback-${order}-${fnv1a(text)}.txt`;
}

const SGR_ONLY = /^[0-9;:]*$/;
const SGR_SEQUENCE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;:]*m`, "g");

/**
 * Reduces a terminal's raw output to what is safe to replay into a new
 * terminal: printable text, newlines, tabs and colour (SGR, `CSI … m`).
 * Everything else is dropped — OSC (clipboard writes, titles), DCS/APC/PM,
 * mode changes (alt screen, mouse, paste, focus), queries (which the new
 * terminal would answer into the new shell), cursor movement and C0/C1
 * controls. A bare carriage return becomes "the line's final text", and a
 * sequence cut off at the end is dropped rather than half kept.
 *
 * `dropFirstLine` is for output whose front retention cut: its first line
 * may begin inside an escape sequence, so it is not trusted.
 */
export function sanitizeScrollback(raw: string, options?: { dropFirstLine?: boolean }): string {
  let out = "";
  const n = raw.length;
  let i = 0;
  while (i < n) {
    const ch = raw[i] as string;
    const code = raw.charCodeAt(i);
    if (ch === "\x1b") {
      const next = raw[i + 1];
      if (next === undefined) break;
      if (next === "[") {
        let j = i + 2;
        while (j < n && raw.charCodeAt(j) >= 0x30 && raw.charCodeAt(j) <= 0x3f) j++;
        const paramEnd = j;
        while (j < n && raw.charCodeAt(j) >= 0x20 && raw.charCodeAt(j) <= 0x2f) j++;
        if (j >= n) break;
        const final = raw.charCodeAt(j);
        if (final < 0x40 || final > 0x7e) {
          // Not a CSI after all: drop what was read and carry on after it.
          i = j;
          continue;
        }
        if (raw[j] === "m" && j === paramEnd) {
          const params = raw.slice(i + 2, paramEnd);
          if (SGR_ONLY.test(params)) out += `\x1b[${params}m`;
        }
        i = j + 1;
        continue;
      }
      if (next === "]" || next === "P" || next === "^" || next === "_" || next === "X") {
        // String sequences end at BEL (OSC only) or ST (ESC \).
        let j = i + 2;
        let ended = false;
        while (j < n) {
          if (next === "]" && raw[j] === "\x07") {
            j++;
            ended = true;
            break;
          }
          if (raw[j] === "\x1b" && raw[j + 1] === "\\") {
            j += 2;
            ended = true;
            break;
          }
          j++;
        }
        if (!ended) break;
        i = j;
        continue;
      }
      // ESC, intermediates (charset designation, DECSC...), one final byte.
      let j = i + 1;
      while (j < n && raw.charCodeAt(j) >= 0x20 && raw.charCodeAt(j) <= 0x2f) j++;
      if (j >= n) break;
      i = j + 1;
      continue;
    }
    if (code === 0x0a || code === 0x0d || code === 0x09) {
      out += ch;
    } else if (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f)) {
      out += ch;
    }
    i++;
  }

  const lines = out.replace(/\r\n/g, "\n").split("\n");
  if (options?.dropFirstLine === true) lines.shift();
  const visible = (segment: string): boolean => segment.replace(SGR_SEQUENCE, "") !== "";
  const cleaned = lines.map((line) => {
    const segments = line.split("\r");
    let kept = "";
    for (const segment of segments) if (visible(segment)) kept = segment;
    // A line that set colours ends by resetting them, so none bleeds on.
    return kept.includes("\x1b[") ? `${kept}\x1b[0m` : kept;
  });
  return cleaned.join("\n");
}

const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

/** The last SCROLLBACK_MAX_LINES lines, within SCROLLBACK_MAX_BYTES, always
 *  starting on a line boundary so a cut never begins mid escape sequence. */
export function trimScrollback(text: string): string {
  let out = text;
  const lines = out.split("\n");
  if (lines.length > SCROLLBACK_MAX_LINES) {
    out = lines.slice(lines.length - SCROLLBACK_MAX_LINES).join("\n");
  }
  let bytes = utf8Length(out);
  while (bytes > SCROLLBACK_MAX_BYTES) {
    // Proportional first, so a few very long lines converge in a step or two.
    const drop = Math.max(1, Math.ceil(out.length * (1 - SCROLLBACK_MAX_BYTES / bytes)));
    out = out.slice(drop);
    bytes = utf8Length(out);
    if (bytes <= SCROLLBACK_MAX_BYTES) {
      const newline = out.indexOf("\n");
      out = newline === -1 ? "" : out.slice(newline + 1);
      break;
    }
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
      const scrollback = trimScrollback(
        sanitizeScrollback(info?.scrollback ?? "", {
          dropFirstLine: info?.scrollbackTruncated === true,
        }),
      );
      if (scrollback.trim() !== "") {
        const file = scrollbackFileName(order, scrollback);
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
  if (isString(raw["scrollback"]) && SCROLLBACK_FILE_PATTERN.test(raw["scrollback"])) {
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
      ...(isString(session["cwd"]) && session["cwd"] !== "" ? { cwd: session["cwd"] } : {}),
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
