import type { SessionState } from "@jarvis/core";
import { isSubscriptionKey } from "@jarvis/wire";
import type { ClientPlatform } from "./client-platform";
import { platformKey, t, type Language, type MessageKey } from "./i18n";
import type { RpcError } from "./rpc-client";
import type { SendResult } from "./session-input";
import type { SessionStreamView } from "./session-stream";
import { formatSessionElapsed } from "./format";
import type { BarKey } from "./terminal-keys";

export function sessionRouteId(param: unknown): string | undefined {
  return isSubscriptionKey(param) ? param : undefined;
}

export function sendResultKey(result: SendResult): MessageKey | undefined {
  switch (result.kind) {
    case "sent":
    case "empty":
    case "failed":
      return undefined;
    case "ended":
      return "session.ended";
    case "offline":
      return "session.offline";
    case "uncertain":
      return "session.uncertain";
    case "rateLimited":
      return "session.rateLimited";
    case "tooLong":
      return "session.tooLong";
    case "ctrlInvalid":
      return "session.ctrlInvalid";
  }
}

// Fix round 1 (Minor 1): the screen and ComposeBar both turned a
// `SendResult` into displayed text the same way (server text verbatim for
// `failed`, else the mapped key or nothing) — one testable expression
// instead of two copies of the same `? :` chain.
export function sendResultText(
  result: SendResult,
  language: Language,
  platform: ClientPlatform = "native",
): string {
  if (result.kind === "failed") return result.text;
  const key = sendResultKey(result);
  return key ? t(language, platformKey(key, platform)) : "";
}

export function streamStatusKey(view: SessionStreamView): MessageKey | undefined {
  switch (view.phase) {
    case "attaching":
      return "session.attaching";
    case "waiting":
      return "session.waiting";
    case "failed":
      return "session.attachFailed";
    default:
      return undefined;
  }
}

export function isEnded(state: SessionState | undefined): boolean {
  return state === "done" || state === "dead";
}

// Final review M5: a row not yet found in the sessions list has three
// distinct causes, and each needs its own text — showing "Waiting for the
// connection…" for a `sessions:list` remote error was misleading (the
// connection is fine; the call failed). A `remote` error shows the
// laptop's own text verbatim (the same discipline as `sendResultText`);
// any other error kind (`offline`/`timeout`/`unsupported`) has no server
// text to show, so it falls back to a translated, generic "couldn't load"
// message instead of the connection-status copy.
export function notFoundText(
  sessions: { loading: boolean; error?: RpcError },
  language: Language,
): string {
  if (sessions.loading) return t(language, "session.attaching");
  if (sessions.error) {
    return sessions.error.kind === "remote"
      ? sessions.error.text
      : t(language, "session.listFailed");
  }
  return t(language, "session.notFound");
}

export function trimmedAmount(view: SessionStreamView): string {
  const n = view.droppedBytes;
  if (n <= 0) return "";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
}

export const KEY_CAPS: Readonly<Record<BarKey, string>> = {
  esc: "Esc",
  tab: "Tab",
  shiftTab: "⇧Tab",
  ctrl: "Ctrl",
  alt: "Alt",
  ctrlC: "^C",
  ctrlR: "^R",
  left: "←",
  up: "↑",
  down: "↓",
  right: "→",
  backspace: "⌫",
  enter: "⏎",
  pipe: "|",
  tilde: "~",
  slash: "/",
  dash: "-",
  quote: "'",
  dquote: '"',
  ctrlD: "^D",
  ctrlL: "^L",
  ctrlZ: "^Z",
  home: "Home",
  end: "End",
  pageUp: "PgUp",
  pageDown: "PgDn",
};

export const KEY_LABEL_KEYS: Readonly<Record<BarKey, MessageKey>> = {
  esc: "key.esc",
  tab: "key.tab",
  shiftTab: "key.shiftTab",
  ctrl: "key.ctrl",
  alt: "key.alt",
  ctrlC: "key.ctrlC",
  ctrlR: "key.ctrlR",
  left: "key.left",
  up: "key.up",
  down: "key.down",
  right: "key.right",
  backspace: "key.backspace",
  enter: "key.enter",
  pipe: "key.pipe",
  tilde: "key.tilde",
  slash: "key.slash",
  dash: "key.dash",
  quote: "key.quote",
  dquote: "key.dquote",
  ctrlD: "key.ctrlD",
  ctrlL: "key.ctrlL",
  ctrlZ: "key.ctrlZ",
  home: "key.home",
  end: "key.end",
  pageUp: "key.pageUp",
  pageDown: "key.pageDown",
};

/** The header's sub line, "api · claude-main · 18m": where, which agent, how
 *  long (to the end for a finished session). Parts that are empty are left out. */
export function sessionSubtitle(
  row: {
    project: string | null;
    agentId: string;
    startedAt: number;
    endedAt?: number | undefined;
    state: SessionState;
    branch?: string | undefined;
  },
  now: number,
): string {
  const until = isEnded(row.state) && row.endedAt !== undefined ? row.endedAt : now;
  return [row.project, row.agentId, formatSessionElapsed(until - row.startedAt)]
    .filter((part): part is string => part !== null && part !== "")
    .join(" · ");
}

/** The wide header's sub line: the usual one, then "branch" and its name
 *  (drawn mono by the screen). `branch` is undefined when the laptop sent none. */
export function sessionWideSubtitle(
  row: Parameters<typeof sessionSubtitle>[0],
  now: number,
): { text: string; branch: string | undefined } {
  return { text: sessionSubtitle(row, now), branch: row.branch === "" ? undefined : row.branch };
}

/** The Sessions search field's "/" shortcut: a bare "/" outside any text field. */
export function isSearchHotkey(input: {
  key: string;
  targetTag: string | undefined;
  editable?: boolean;
  modified?: boolean;
}): boolean {
  if (input.key !== "/" || input.modified === true || input.editable === true) return false;
  const tag = input.targetTag?.toUpperCase();
  return tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT";
}

/** ⌘Enter or Ctrl+Enter sends from the compose field (web). */
export function isSendChord(input: { key: string; metaKey: boolean; ctrlKey: boolean }): boolean {
  return input.key === "Enter" && (input.metaKey || input.ctrlKey);
}
