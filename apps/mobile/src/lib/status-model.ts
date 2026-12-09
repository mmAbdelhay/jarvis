// My presence status and my contacts' (beta 2, design/collab/beta2/statuses.html) as phone data.
// The shapes mirror packages/desktop/src/core/collab-status.ts (StatusPush, SetStatusInput)
// structurally; the phone imports nothing from the desktop. Everything a contact sent (message
// text, emoji) is untrusted, so it is parsed strictly and cleaned here, once.

import { clean } from "./collab-store";
import { quickPickTimes } from "./date-time-pick";
import type { MessageKey } from "./i18n";

export const CHOSEN_STATUSES = [
  "available",
  "busy",
  "dnd",
  "brb",
  "away",
  "offline",
  "ooo",
] as const;
export type ChosenStatus = (typeof CHOSEN_STATUSES)[number];
export type ShownStatus = ChosenStatus | "in-call";

export const STATUS_TEXT_MAX = 100;
export const STATUS_EMOJI_MAX = 16;
export const AUTO_REPLY_MAX = 500;
export const UNTIL_MAX_AHEAD_MS = 366 * 86_400_000;

export type StatusMessage = { emoji?: string; text: string };
export type MyStatusView = {
  chosen: ChosenStatus;
  shown: ShownStatus;
  auto?: "idle" | "call";
  message?: StatusMessage;
  until?: number;
  autoReply?: string;
};
export type ContactStatus = { status: ShownStatus; message?: StatusMessage; until?: number };
export type StatusSnapshot = { mine: MyStatusView; contacts: Record<string, ContactStatus> };

/** What `status:set` takes (the laptop validates again; null clears, absent keeps). */
export type SetStatusInput = {
  status: ChosenStatus;
  message?: StatusMessage | null;
  until?: number | null;
  autoReply?: string | null;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isChosen = (v: unknown): v is ChosenStatus =>
  typeof v === "string" && (CHOSEN_STATUSES as readonly string[]).includes(v);
const isShown = (v: unknown): v is ShownStatus => v === "in-call" || isChosen(v);

function parseMessage(v: unknown): StatusMessage | undefined {
  if (!isRecord(v) || typeof v.text !== "string") return undefined;
  const text = clean(v.text, STATUS_TEXT_MAX);
  let emoji: string | undefined;
  if (typeof v.emoji === "string" && v.emoji.length <= STATUS_EMOJI_MAX) {
    const e = clean(v.emoji, STATUS_EMOJI_MAX);
    // An emoji slot holds no letters or digits (it is not a second text field).
    if (e !== "" && !/[\p{L}\p{N}]/u.test(e)) emoji = e;
  }
  if (text === "" && emoji === undefined) return undefined;
  return { ...(emoji === undefined ? {} : { emoji }), text };
}

const parseUntil = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;

function parseMine(v: unknown): MyStatusView | undefined {
  if (!isRecord(v) || !isChosen(v.chosen) || !isShown(v.shown)) return undefined;
  const message = v.message === undefined ? undefined : parseMessage(v.message);
  const until = parseUntil(v.until);
  const autoReply =
    typeof v.autoReply === "string" && v.autoReply !== ""
      ? v.autoReply.slice(0, AUTO_REPLY_MAX)
      : undefined;
  return {
    chosen: v.chosen,
    shown: v.shown,
    ...(v.auto === "idle" || v.auto === "call" ? { auto: v.auto } : {}),
    ...(message === undefined ? {} : { message }),
    ...(until === undefined ? {} : { until }),
    ...(autoReply === undefined ? {} : { autoReply }),
  };
}

/** A `status:get` result or `status:update` push; undefined when malformed. */
export function parseStatusSnapshot(v: unknown): StatusSnapshot | undefined {
  if (!isRecord(v)) return undefined;
  const mine = parseMine(v.mine);
  if (mine === undefined || !isRecord(v.contacts)) return undefined;
  const contacts: Record<string, ContactStatus> = {};
  for (const [login, raw] of Object.entries(v.contacts)) {
    if (!isRecord(raw) || !isShown(raw.status)) continue;
    const message = raw.message === undefined ? undefined : parseMessage(raw.message);
    const until = parseUntil(raw.until);
    contacts[login.toLowerCase()] = {
      status: raw.status,
      ...(message === undefined ? {} : { message }),
      ...(until === undefined ? {} : { until }),
    };
  }
  return { mine, contacts };
}

/** The status list, in the laptop's order. */
export const STATUS_LIST: readonly ChosenStatus[] = CHOSEN_STATUSES;

export const STATUS_LABEL: Record<ShownStatus, MessageKey> = {
  available: "status.available",
  busy: "status.busy",
  dnd: "status.dnd",
  brb: "status.brb",
  away: "status.away",
  offline: "status.offline",
  ooo: "status.ooo",
  "in-call": "status.inCall",
};

/** The short hint under a status in the list (Busy and Do not disturb). */
export const STATUS_HINT: Partial<Record<ChosenStatus, MessageKey>> = {
  busy: "status.busyHint",
  dnd: "status.dndHint",
};

/** The list's own wording where the laptop says "Appear …" (what contacts will see). */
export const STATUS_CHOICE_LABEL: Record<ChosenStatus, MessageKey> = {
  ...STATUS_LABEL,
  away: "status.appearAway",
  offline: "status.appearOffline",
};

/** The dot colour keys; the screens map them onto theme colours. */
export type StatusTone = "good" | "warn" | "bad" | "idle" | "call" | "ooo";
export function statusTone(s: ShownStatus): StatusTone {
  switch (s) {
    case "available":
      return "good";
    case "in-call":
      return "call";
    // statuses.html: Busy and Do not disturb are red, Be right back and Away amber, Out of
    // office purple, offline grey.
    case "busy":
    case "dnd":
      return "bad";
    case "brb":
    case "away":
      return "warn";
    case "ooo":
      return "ooo";
    case "offline":
      return "idle";
  }
}

export type ClearAfter = "hour" | "today" | "week" | "pick" | "never";
export const CLEAR_AFTER: readonly ClearAfter[] = ["hour", "today", "week", "pick", "never"];

/** When "clear after" ends, from `now` (local time). Undefined: never. */
export function clearAfterAt(choice: ClearAfter, now: number, picked?: number): number | undefined {
  const d = new Date(now);
  switch (choice) {
    case "hour":
      return now + 3_600_000;
    case "today":
      d.setHours(23, 59, 59, 999);
      return d.getTime();
    case "week":
      // The end of the coming Saturday (Saturday itself: tonight).
      d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7));
      d.setHours(23, 59, 59, 999);
      return d.getTime();
    case "pick":
      return picked;
    case "never":
      return undefined;
  }
}

export type StatusDraft = {
  status: ChosenStatus;
  emoji: string;
  text: string;
  clearAfter: ClearAfter;
  picked?: number;
  /** Out of office only. */
  autoReply: string;
  autoReplyOn: boolean;
};

export type DraftError = "tooLong" | "badDate" | "replyTooLong";
export const DRAFT_ERROR_KEY: Record<DraftError, MessageKey> = {
  tooLong: "status.tooLong",
  badDate: "status.badDate",
  replyTooLong: "status.replyTooLong",
};

const chars = (s: string): number => [...s].length;

/** The `status:set` input for a draft, or why it cannot be saved. Out of office needs an end. */
export function buildSetInput(
  draft: StatusDraft,
  now: number,
): { ok: true; input: SetStatusInput } | { ok: false; error: DraftError } {
  const text = draft.text.trim();
  const emoji = draft.emoji.trim();
  if (chars(text) > STATUS_TEXT_MAX) return { ok: false, error: "tooLong" };
  const ooo = draft.status === "ooo";
  // Out of office has no "never": its end is the picked date (or the chosen shortcut).
  const choice: ClearAfter = ooo && draft.clearAfter === "never" ? "pick" : draft.clearAfter;
  const until = clearAfterAt(choice, now, draft.picked);
  if (
    (choice === "pick" && (until === undefined || until <= now)) ||
    (until !== undefined && (until <= now || until > now + UNTIL_MAX_AHEAD_MS))
  ) {
    return { ok: false, error: "badDate" };
  }
  const reply = ooo && draft.autoReplyOn ? draft.autoReply.replace(/\s+/g, " ").trim() : "";
  if (chars(reply) > AUTO_REPLY_MAX) return { ok: false, error: "replyTooLong" };
  return {
    ok: true,
    input: {
      status: draft.status,
      message: text === "" && emoji === "" ? null : { ...(emoji === "" ? {} : { emoji }), text },
      until: until ?? null,
      autoReply: reply === "" ? null : reply,
    },
  };
}

/** A draft that starts from what is set now. */
export function draftFrom(
  mine: MyStatusView | undefined,
  status: ChosenStatus,
  now: number,
): StatusDraft {
  const keep = mine !== undefined && mine.chosen === status;
  const until = keep ? mine.until : undefined;
  return {
    status,
    emoji: mine?.message?.emoji ?? "",
    text: mine?.message?.text ?? "",
    clearAfter: until !== undefined || status === "ooo" ? "pick" : "never",
    // Out of office starts on tomorrow 9:00, the picker's own first quick pick.
    ...(until !== undefined
      ? { picked: until }
      : status === "ooo"
        ? { picked: quickPickTimes(now).tomorrow }
        : {}),
    autoReply: keep ? (mine.autoReply ?? "") : "",
    autoReplyOn: keep && mine.autoReply !== undefined,
  };
}

/** What a contact's status says in one line ("🏝 Out of office until Sun"), or undefined for
 *  nothing special (Available with no message). */
export type OooBanner = { until?: number };
export function oooBanner(s: ContactStatus | undefined, now: number): OooBanner | undefined {
  if (s === undefined || s.status !== "ooo") return undefined;
  if (s.until !== undefined && s.until <= now) return undefined;
  return s.until === undefined ? {} : { until: s.until };
}

/** The contact's current status, dropping an expired one (the laptop clears them, but a phone
 *  that was asleep may still hold the last push). */
export function liveContactStatus(
  s: ContactStatus | undefined,
  now: number,
): ContactStatus | undefined {
  if (s === undefined) return undefined;
  if (s.until !== undefined && s.until <= now) {
    return undefined;
  }
  return s;
}

/** The glyph drawn inside a status dot (design/collab/beta2/statuses.html), so a status is
 *  never told apart by colour alone: Available check, Do not disturb minus, Be right back and
 *  Away a clock, Out of office an arrow, Appear offline a cross on an empty ring. Busy and
 *  In a call are the plain filled dot. */
export type StatusGlyph = "check" | "minus" | "clock" | "close" | "arrowRight" | undefined;
export function statusGlyph(s: ShownStatus): StatusGlyph {
  switch (s) {
    case "available":
      return "check";
    case "dnd":
      return "minus";
    case "brb":
    case "away":
      return "clock";
    case "offline":
      return "close";
    case "ooo":
      return "arrowRight";
    case "busy":
    case "in-call":
      return undefined;
  }
}
