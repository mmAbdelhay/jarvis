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
  /** The file sidebar and plan panel, as the user left them. */
  explorerOpen?: boolean;
  explorerOpenVertical?: boolean;
  planOpen?: boolean;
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

const ESC = "\x1b";
const MAX_STRING_SEQUENCE = 4096;
const MAX_SGR_STATE = 256;

type Cell = { c: string; s: string };

/** Longest run of identical lines kept; longer runs collapse to one. */
const REPEAT_COLLAPSE_FROM = 3;

/**
 * Reduces a terminal's raw output to the text its screen history showed,
 * safe to replay into a new terminal. It models one line at a time the way
 * a terminal does: a carriage return goes back to column 0 and later text
 * overwrites in place (`abcdef\rxy` is `xycdef`), cursor-forward leaves
 * spaces, erase-in-line clears, and cursor-up/erase-line lets a redrawing
 * program (a spinner, an input box) replace its earlier frame instead of
 * adding another. Colour (SGR) is kept; everything else — OSC (clipboard,
 * titles), DCS/APC/PM, mode changes, queries and C0/C1 controls — is
 * dropped, and so is everything drawn on the alternate screen. A string
 * sequence with no terminator ends at the next BEL, ST or newline, or
 * after 4 KB, so it never swallows the rest of the output; one cut off at
 * the end of the buffer is dropped. Runs of three or more identical lines
 * collapse to one.
 *
 * `dropFirstLine` is for output whose front retention cut: its first line
 * may begin inside an escape sequence, so it is not trusted.
 */
export function sanitizeScrollback(raw: string, options?: { dropFirstLine?: boolean }): string {
  const text = raw.replaceAll("\u009b", `${ESC}[`).replaceAll("\u009d", `${ESC}]`);
  const n = text.length;
  const lines: Cell[][] = [[]];
  let row = 0;
  let x = 0;
  let sgr = "";
  let alt = false;

  const write = (ch: string): void => {
    if (alt) return;
    const line = lines[row] as Cell[];
    while (line.length < x) line.push({ c: " ", s: "" });
    line[x] = { c: ch, s: sgr };
    x++;
  };
  const newline = (): void => {
    if (alt) return;
    row++;
    if (row === lines.length) lines.push([]);
    x = 0;
  };
  const num = (value: string | undefined, fallback: number): number => {
    const parsed = Number.parseInt(value ?? "", 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };

  let i = 0;
  while (i < n) {
    const ch = text[i] as string;
    const code = text.charCodeAt(i);
    if (ch === ESC) {
      const next = text[i + 1];
      if (next === undefined) break;
      if (next === "[") {
        let j = i + 2;
        while (j < n && text.charCodeAt(j) >= 0x30 && text.charCodeAt(j) <= 0x3f) j++;
        const paramEnd = j;
        while (j < n && text.charCodeAt(j) >= 0x20 && text.charCodeAt(j) <= 0x2f) j++;
        if (j >= n) break;
        const final = text[j] as string;
        const finalCode = text.charCodeAt(j);
        if (finalCode < 0x40 || finalCode > 0x7e) {
          i = j; // Not a CSI after all; carry on at the stray byte.
          continue;
        }
        const params = text.slice(i + 2, paramEnd);
        const plain = j === paramEnd; // no intermediates
        const first = params.split(";")[0];
        if (params.startsWith("?")) {
          if (plain && (final === "h" || final === "l")) {
            const modes = params.slice(1).split(";");
            if (modes.some((m) => m === "47" || m === "1047" || m === "1049")) alt = final === "h";
          }
        } else if (plain && /^[0-9;:]*$/.test(params)) {
          const line = lines[row] as Cell[];
          if (final === "m") {
            const reset = params === "" || /^0*(;0*)*$/.test(params);
            if (reset) sgr = "";
            else if (sgr.length < MAX_SGR_STATE) sgr += `${ESC}[${params}m`;
          } else if (!alt) {
            if (final === "C") x += num(first, 1);
            else if (final === "D") x = Math.max(0, x - num(first, 1));
            else if (final === "G") x = num(first, 1) - 1;
            else if (final === "A") row = Math.max(0, row - num(first, 1));
            else if (final === "B") row = Math.min(lines.length - 1, row + num(first, 1));
            else if (final === "K") {
              const mode = first === undefined || first === "" ? 0 : Number(first);
              if (mode === 0) line.length = Math.min(line.length, x);
              else if (mode === 1) {
                for (let k = 0; k <= Math.min(x, line.length - 1); k++) line[k] = { c: " ", s: "" };
              } else if (mode === 2) line.length = 0;
            } else if (final === "J" && (first === undefined || first === "" || first === "0")) {
              line.length = Math.min(line.length, x);
              lines.length = row + 1;
            }
          }
        }
        i = j + 1;
        continue;
      }
      if (next === "]" || next === "P" || next === "^" || next === "_" || next === "X") {
        // Ends at BEL, ST or a newline, or after 4 KB; at the end of the
        // buffer it is dropped as it stands.
        const limit = Math.min(n, i + 2 + MAX_STRING_SEQUENCE);
        let j = i + 2;
        let end = -1;
        while (j < limit) {
          if (text[j] === "\x07") {
            end = j + 1;
            break;
          }
          if (text[j] === ESC && text[j + 1] === "\\") {
            end = j + 2;
            break;
          }
          if (text[j] === "\n") {
            end = j;
            break;
          }
          j++;
        }
        if (end === -1) {
          if (limit === n) break;
          end = limit;
        }
        i = end;
        continue;
      }
      // ESC, intermediates (charset designation...), one final byte.
      let j = i + 1;
      while (j < n && text.charCodeAt(j) >= 0x20 && text.charCodeAt(j) <= 0x2f) j++;
      if (j >= n) break;
      i = j + 1;
      continue;
    }
    if (ch === "\n") newline();
    else if (ch === "\r") {
      if (!alt) x = 0;
    } else if (ch === "\t") {
      if (!alt) {
        const stop = x + (8 - (x % 8));
        const line = lines[row] as Cell[];
        if (line.length > x) x = stop;
        else while (x < stop) write(" ");
      }
    } else if (ch === "\b") {
      if (!alt) x = Math.max(0, x - 1);
    } else if (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f)) write(ch);
    i++;
  }

  if (options?.dropFirstLine === true) lines.shift();
  const rendered = lines.map((line) => {
    let end = line.length;
    while (end > 0 && (line[end - 1] as Cell).c === " " && (line[end - 1] as Cell).s === "") end--;
    let out = "";
    let current = "";
    for (let k = 0; k < end; k++) {
      const cell = line[k] as Cell;
      if (cell.s !== current) {
        out += (current === "" ? "" : `${ESC}[0m`) + cell.s;
        current = cell.s;
      }
      out += cell.c;
    }
    return current === "" ? out : `${out}${ESC}[0m`;
  });
  const collapsed: string[] = [];
  for (let k = 0; k < rendered.length; ) {
    let run = k;
    while (run + 1 < rendered.length && rendered[run + 1] === rendered[k]) run++;
    const count = run - k + 1;
    collapsed.push(
      ...(rendered.slice(k, k + (count >= REPEAT_COLLAPSE_FROM ? 1 : count)) as string[]),
    );
    k = run + 1;
  }
  return collapsed.join("\n");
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
      if (tab.explorerOpen !== undefined) terminal.explorerOpen = tab.explorerOpen;
      if (tab.explorerOpenVertical !== undefined) {
        terminal.explorerOpenVertical = tab.explorerOpenVertical;
      }
      if (tab.planOpen !== undefined) terminal.planOpen = tab.planOpen;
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
  if (typeof raw["explorerOpen"] === "boolean") terminal.explorerOpen = raw["explorerOpen"];
  if (typeof raw["explorerOpenVertical"] === "boolean") {
    terminal.explorerOpenVertical = raw["explorerOpenVertical"];
  }
  if (typeof raw["planOpen"] === "boolean") terminal.planOpen = raw["planOpen"];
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
