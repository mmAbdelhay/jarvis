import { AGENT_INPUT_MARKERS, readAgentInputState } from "./agent-input-state.js";
import { type PendingPrompt, readPrompt, stripAnsi } from "./awaiting-input.js";

export type ClaudeMode = "default" | "auto" | "plan" | "acceptEdits";

const SPINNER_ROW = /^\s*[✻✶✳✢·✽*]\s+(\S.*….*)$/;

// Claude's status row opens on its mode glyph: "⏸ plan mode on", "⏵⏵ auto
// mode on", "⏵⏵ accept edits on". The same words without the glyph — in the
// transcript, or typed into the box — are not a mode.
const MODE_ROWS: readonly [RegExp, ClaudeMode][] = [
  [/^\s*⏸\s*plan mode on\b/i, "plan"],
  [/^\s*⏵⏵\s*auto mode on\b/i, "auto"],
  [/^\s*⏵⏵\s*accept edits on\b/i, "acceptEdits"],
];

/** The words Claude's status row shows in its default mode. */
const DEFAULT_HINT = /^\s*\?\s*for shortcuts\b/i;

/**
 * The mode the status row shows, or undefined when it shows none: the
 * default mode has no row of its own, so only its "? for shortcuts" hint
 * proves a readable default. Unlike readClaudeScreen's `mode`, which is
 * "default" for anything unrecognised, this never guesses.
 */
export function readClaudeMode(screen: string): ClaudeMode | undefined {
  const rows = stripAnsi(screen).split("\n").slice(-40);
  let mode: ClaudeMode | undefined;
  for (const row of rows) {
    for (const [marker, value] of MODE_ROWS) if (marker.test(row)) mode = value;
    if (mode === undefined && DEFAULT_HINT.test(row)) mode = "default";
  }
  return mode;
}

/** A spinner's elapsed time: "6s", "5m 43s", "1h 2m". */
const ELAPSED = /^\d+[hms](?:\s+\d+[hms])*$/;

/** Lines Claude prints when a turn ends — the same set the busy check uses. */
const FINISHED = AGENT_INPUT_MARKERS["anthropic"]?.finished ?? [];

/** Reads Claude Code's prompt, mode and live spinner from the last 40 screen rows. */
export function readClaudeScreen(screen: string): {
  prompt?: PendingPrompt;
  mode: ClaudeMode;
  working?: string;
} {
  const rows = stripAnsi(screen).split("\n").slice(-40);
  const tail = rows.join("\n");
  const prompt = readPrompt(tail);
  let mode: ClaudeMode = "default";
  for (const row of rows) {
    for (const [marker, value] of MODE_ROWS) {
      if (marker.test(row)) mode = value;
    }
  }

  let working: string | undefined;
  if (readAgentInputState(tail, "anthropic") === "busy") {
    // Only rows after the last finished turn: a spinner above it is history,
    // which a draft in the box (busy on its own) must not bring back.
    for (const row of rows.slice(afterLastFinished(rows))) {
      const match = SPINNER_ROW.exec(row);
      if (match === null) continue;
      working = spinnerLabel(match[1] ?? "");
    }
  }
  return { prompt, mode, working };
}

/** What Claude is doing now, from the bottom of its screen. */
export type ClaudeStatus = {
  kind: "working" | "waiting" | "error";
  /** The spinner's elapsed time, as shown. */
  time?: string;
  /** How long until it tries the network again, as shown. */
  retry?: string;
  /** Claude's own words, bounded. */
  detail?: string;
};

const WAITING = /Waiting for API response|will retry in|Retrying in/i;
const API_ERROR = /(?:^|[⎿●]\s*)(API Error\b.*|Unable to connect to Anthropic services.*)$/;
const INTERRUPTIBLE = /esc to interrupt/i;

export function readClaudeStatus(screen: string): ClaudeStatus | undefined {
  const { prompt, working } = readClaudeScreen(screen);
  if (prompt !== undefined) return undefined;
  const all = stripAnsi(screen).split("\n").slice(-40);
  const rows = all.slice(afterLastFinished(all));
  // Only the last rows: older text is the conversation, not the state.
  const bottom = rows.filter((row) => row.trim() !== "").slice(-10);
  const waiting = bottom.findIndex((row) => WAITING.test(row));
  if (waiting !== -1) {
    // A narrow pane wraps the line, so the next rows are read with it.
    const text = bottom
      .slice(waiting, waiting + 3)
      .map((row) => row.trim())
      .join(" ");
    const retry = /(?:will retry|retrying) in ((?:\d+\s*[hms]\s*)+|\d+ seconds?)/i.exec(text)?.[1];
    return {
      kind: "waiting",
      ...(retry === undefined ? {} : { retry: retry.trim() }),
      detail: text
        .replace(/^\S\s+/, "")
        .replace(/\s*─.*$/, "")
        .slice(0, 160),
    };
  }
  if (working !== undefined || bottom.some((row) => INTERRUPTIBLE.test(row))) {
    const time = /\s((?:\d+[hms]\s*)+)$/.exec(working ?? "")?.[1];
    return {
      kind: "working",
      ...(time === undefined ? {} : { time: time.trim() }),
      ...(working === undefined ? {} : { detail: working.replace(/\s(?:\d+[hms]\s*)+$/, "") }),
    };
  }
  for (const row of bottom.slice(-6)) {
    const error = API_ERROR.exec(row.trim())?.[1];
    if (error !== undefined) return { kind: "error", detail: error.slice(0, 160) };
  }
  return undefined;
}

/** The index after the last finished-turn row, or 0 when there is none. */
function afterLastFinished(rows: readonly string[]): number {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = (rows[i] ?? "").trim();
    if (FINISHED.some((marker) => marker.test(row))) return i + 1;
  }
  return 0;
}

/**
 * "Crunching… (6s · ↓ 235 tokens · thinking)" → "Crunching… 6s": the
 * parenthetical keeps its elapsed time and loses the rest, and an older
 * build's bare "· esc to interrupt" tail goes too.
 */
function spinnerLabel(text: string): string {
  const label = text.replace(/\s*\(([^)]*)\)\s*$/, (_, inside: string) => {
    const first = inside.split("·")[0]?.trim() ?? "";
    return ELAPSED.test(first) ? ` ${first}` : "";
  });
  return label.replace(/\s*·\s*esc to interrupt.*$/i, "").trim();
}

// The edges of the box an agent's CLI draws around its question.
const BOX_EDGES = /^[\s│┃║|]+|[\s│┃║|]+$/g;
const BOX_RULE = /^[\s╭╮╰╯┌┐└┘─━═]*$/;
const SOLID_RULE = /[─━═]{8,}/;
const OPTION_ROW = /^(❯\s*)?(\d{1,2})\.\s+\S/;
/** A numbered row behind a mark that is not a pointer Jarvis knows. */
const UNKNOWN_ROW = /^[^\d\s❯]\s*\d{1,2}\.\s/;
/** An agent's own input line, drawn under the text of a finished turn. */
const INPUT_ROW = /^[❯›>](?!\s*\d{1,2}\.\s)/;
const FOOTER = /\b(esc|enter)\b(?! to interrupt)/i;
const YES_NO_END = /[([]y\/n[)\]]\s*[?:›>]?$/i;
/** A footer and a hint at most: more text below means the question is over. */
const MAX_AFTER_PROMPT = 2;
/** What a question is about can be a long command; the rest of a page is not. */
const MAX_ABOUT_ROWS = 30;

/**
 * The rows from `start` that continue the option above them, counted from `start`: the
 * pane was too narrow for its next word. A row whose first word would have fitted is the
 * option's own description, not more of its label.
 */
function wrappedRows(raw: readonly string[], start: number): Set<number> {
  const width = Math.max(...raw.map((row) => row.trimEnd().length));
  const found = new Set<number>();
  let textAt: number | undefined;
  for (let i = start; i < raw.length; i++) {
    const row = (raw[i] ?? "").replace(/[\s│┃║|]+$/, "");
    const option = /^[\s│┃║|]*(?:[❯›>]\s*)?\d{1,2}\.\s+(?=\S)/.exec(row);
    if (option !== null) {
      textAt = option[0].length;
      continue;
    }
    const indent = /^[\s│┃║|]*/.exec(row)?.[0].length ?? 0;
    const above = (raw[i - 1] ?? "").replace(/[\s│┃║|]+$/, "");
    const word = row.slice(indent).split(/\s/)[0] ?? "";
    // Two columns: a box's edge and its padding.
    const full = above.length + 1 + word.length > width - 2;
    if (textAt === undefined || word === "" || indent < textAt || !full) textAt = undefined;
    else found.add(i - start);
  }
  return found;
}

/** `about`: the rows that say what is asked, such as the command to run. */
export type PanePrompt = PendingPrompt & { about: string[] };

/**
 * The question at the bottom of any agent's screen (Claude Code, Copilot, Codex), when it
 * offers a real choice: a numbered menu or a yes/no. Stricter than readPrompt, because the
 * answer is typed: a wrong reading would choose another option or send the person's draft.
 * A menu needs exactly one row under a known pointer; when unsure, there is no question.
 */
export function readPanePrompt(screen: string): PanePrompt | undefined {
  const raw = stripAnsi(screen).split("\n").slice(-40);
  const all = raw.map((row) =>
    row
      .replace(BOX_EDGES, "")
      // Other CLIs point at the highlighted row with "›" or ">".
      .replace(/^[›>]\s*(?=\d{1,2}\.\s)/, "❯ ")
      // A footer "press enter to confirm" under a menu is not the question.
      .replace(/^(press )?enter to confirm\b.*$/i, "Esc to cancel"),
  );
  const prompt = readPrompt(all.filter((row) => !BOX_RULE.test(row)).join("\n"));
  if (prompt === undefined || prompt.options.length < 2) return undefined;
  const asked = all.lastIndexOf(prompt.question);
  if (asked === -1) return undefined;
  const below = all.slice(asked + 1);
  const wraps = wrappedRows(raw, asked + 1);
  const isOption = (row: string) => OPTION_ROW.test(row);
  const first = below.findIndex(isOption);
  const after = below
    .map((row, i) => (wraps.has(i) ? "" : row))
    .slice(below.findLastIndex(isOption) + 1)
    .filter((row) => !BOX_RULE.test(row));
  if (below.some((row) => INPUT_ROW.test(row) || UNKNOWN_ROW.test(row))) return undefined;
  if (first === -1) {
    // Typed as a letter, so only while the question is the last thing there.
    if (!YES_NO_END.test(prompt.question) || after.some((row) => !FOOTER.test(row))) {
      return undefined;
    }
  } else {
    const options = below.filter(isOption);
    const inOrder = options.every((row, i) => Number(OPTION_ROW.exec(row)?.[2]) === i + 1);
    if (!inOrder || options.length !== prompt.options.length) return undefined;
    if (options.filter((row) => row.startsWith("❯")).length !== 1) return undefined;
    // A rule between them is the top of an input box holding a numbered draft.
    if (below.slice(0, first).some((row) => SOLID_RULE.test(row))) return undefined;
    if (after.length > MAX_AFTER_PROMPT) return undefined;
    if (after.length > 0 && !after.some((row) => FOOTER.test(row))) return undefined;
  }
  const top = all.slice(0, asked).findLastIndex((row) => SOLID_RULE.test(row));
  const about = [...all.slice(top + 1, asked), ...below.slice(0, Math.max(first, 0))]
    .filter((row) => !BOX_RULE.test(row) && !/^[╌┄┈\s]+$/.test(row) && !SPINNER_ROW.test(row))
    // The mark before a running tool blinks.
    .map((row) => row.replace(/^[⏺●•]\s*/, ""));
  // Whole, as the person must see what they allow: "always allow access to" which folder?
  const labels: string[] = [];
  below.forEach((row, i) => {
    if (isOption(row)) labels.push(row.replace(/^(❯\s*)?\d{1,2}\.\s+/, ""));
    else if (wraps.has(i)) labels.push(`${labels.pop() ?? ""} ${row}`);
  });
  return {
    ...prompt,
    options: prompt.options.map((option, i) => ({ ...option, label: labels[i] ?? option.label })),
    about: about.length > MAX_ABOUT_ROWS ? ["…", ...about.slice(-MAX_ABOUT_ROWS)] : about,
  };
}
