// Fix-room thread markers: the messages a PR fix room posts into the PR's chat thread. Like the
// PR markers (pr-threads.ts) they are plain signed thread replies, one readable line (for an
// older peer and previews) plus one machine line, so no new frame or op kind is needed:
//
//   🔒 Fix room closed (merged)
//   jarvis-room-closed:<base64url JSON>
//
// Everything is pure. The parser treats the text as untrusted: a size check before decoding,
// strict per-kind validation, and a readable line that must say what the payload says. Who may
// post a kind is data here (ROOM_MARKER_TRUST); the desktop service enforces it.
import { CALL_ID_RE } from "./call.js";
import { LOGIN_CHARS } from "./chat-ops.js";
import { parsePrKey } from "./pr-threads.js";
import { fromBase64Url, toBase64Url } from "./task-threads.js";

export type FixTaskStatus = "open" | "claimed" | "done" | "confirmed";
export type RoomMarker =
  | {
      kind: "open";
      team: string;
      room: string;
      host: string;
      pr: string;
      members: string[];
      title: string;
    }
  | { kind: "members"; team: string; members: string[]; added: string[]; removed: string[] }
  | { kind: "filed"; team: string; by: string; tasks: number[]; confirmed: number; total: number }
  | {
      kind: "task";
      team: string;
      changes: { n: number; to: FixTaskStatus | "reopened"; by: string }[];
      confirmed: number;
      total: number;
    }
  | {
      kind: "push";
      team: string;
      id: string;
      agent: string;
      branch: string;
      commits: number;
      tasks: number[];
    }
  | { kind: "push-held"; team: string; id: string }
  | { kind: "pushed"; team: string; id: string; sha: string; tasks: number[] }
  | { kind: "human"; team: string; task: number; by: string; reason: string }
  | { kind: "done"; team: string; confirmed: number; total: number }
  | { kind: "closed"; team: string; reason: "merged" | "closed" };

export const ROOM_MARKER_CAPS = {
  payloadBytes: 4000,
  members: 20,
  tasks: 100,
  reason: 200,
} as const;

/** A fix room's team name, its room id and a partyline member name (agent identities). Defined
 *  once here; the desktop copies in rooms-api/collab-peer predate this file. */
export const FIX_TEAM_RE = /^j-[0-9a-f]{12}$/;
export const FIX_ROOM_ID_RE = /^[0-9a-f]{32}$/;
export const PARTYLINE_MEMBER_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;

const LOGIN_RE = new RegExp(`^${LOGIN_CHARS}$`);
const SHA_RE = /^[0-9a-f]{7,40}$/;
const BRANCH_RE = /^(?!-)(?!\/)(?!.*\.\.)(?!.*\/\/)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}$/;
/** C0/C1 controls, bidi marks, zero-width characters and the BOM: never in one line of text a
 *  contact wrote (a name, a title, a reason). */
export const DISPLAY_CONTROLS =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const READABLE_MAX = 200;
const TITLE_MAX = 200;
const LIST_SHOWN = 6;
const MAX_TASK_NO = 100_000;
const MAX_COMMITS = 100_000;
// A task marker carries at most this many changes: 20 of them stay well under the payload cap.
const MAX_CHANGES = 20;
const KINDS = [
  "open",
  "members",
  "filed",
  "task",
  "push",
  "push-held",
  "pushed",
  "human",
  "done",
  "closed",
] as const satisfies readonly RoomMarker["kind"][];

export type RoomTrust = "host" | "member" | "self-host";
/** Who may post a kind: `self-host` — the sender is the payload's host; `member` — the sender is
 *  in the room's last known member list; `host` — the sender is the stored host of that team. */
export const ROOM_MARKER_TRUST: Record<RoomMarker["kind"], RoomTrust> = {
  open: "self-host",
  members: "host",
  filed: "host",
  task: "host",
  push: "member",
  "push-held": "member",
  pushed: "member",
  human: "host",
  done: "host",
  closed: "host",
};

export type RoomNotify = "none" | "added" | "all-but-sender" | "author" | "reviewers";
/** Who a kind notifies. `push` notifies its author, raised locally by the gate and never by
 *  the marker itself. */
export const ROOM_MARKER_NOTIFY: Record<RoomMarker["kind"], RoomNotify> = {
  open: "added",
  members: "added",
  filed: "all-but-sender",
  task: "none",
  push: "author",
  "push-held": "none",
  pushed: "reviewers",
  human: "all-but-sender",
  done: "all-but-sender",
  closed: "none",
};

// ---- validation -----------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const isCount = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const isTeam = (x: unknown): x is string => typeof x === "string" && FIX_TEAM_RE.test(x);
const isMemberName = (x: unknown): x is string =>
  typeof x === "string" && PARTYLINE_MEMBER_RE.test(x);

function login(x: unknown): string | undefined {
  if (typeof x !== "string") return undefined;
  const l = x.toLowerCase();
  return LOGIN_RE.test(l) ? l : undefined;
}

function logins(x: unknown, max: number): string[] | undefined {
  if (!Array.isArray(x) || x.length > max) return undefined;
  const out: string[] = [];
  for (const v of x) {
    const l = login(v);
    if (l === undefined) return undefined;
    if (!out.includes(l)) out.push(l);
  }
  return out;
}

function taskNo(x: unknown): x is number {
  return Number.isSafeInteger(x) && (x as number) >= 1 && (x as number) <= MAX_TASK_NO;
}

function taskNos(x: unknown, min = 0): number[] | undefined {
  if (!Array.isArray(x) || x.length > ROOM_MARKER_CAPS.tasks || x.length < min) return undefined;
  return x.every(taskNo) ? [...(x as number[])] : undefined;
}

/** `confirmed ≤ total ≤ 100`, both whole numbers. */
function counts(o: Obj): { confirmed: number; total: number } | undefined {
  const { confirmed, total } = o;
  if (!isCount(confirmed) || !isCount(total)) return undefined;
  return total <= ROOM_MARKER_CAPS.tasks && confirmed <= total ? { confirmed, total } : undefined;
}

const TASK_TO: readonly string[] = ["open", "claimed", "done", "confirmed", "reopened"];

/** The marker with only its known fields, normalised (logins lowercased), or undefined when any
 *  field is out of range. Used by both the parser and the formatter. */
function normalize(kind: string, o: Obj): RoomMarker | undefined {
  if (!isTeam(o.team)) return undefined;
  const team = o.team;
  switch (kind) {
    case "open": {
      const host = login(o.host);
      const members = logins(o.members, ROOM_MARKER_CAPS.members);
      const { room, pr } = o;
      const title = typeof o.title === "string" ? o.title.replace(DISPLAY_CONTROLS, "") : undefined;
      if (host === undefined || members === undefined) return undefined;
      if (typeof room !== "string" || !FIX_ROOM_ID_RE.test(room)) return undefined;
      if (title === undefined || title.length > TITLE_MAX) return undefined;
      if (typeof pr !== "string") return undefined;
      if (parsePrKey(pr) === undefined) return undefined;
      return { kind, team, room, host, pr, members, title };
    }
    case "members": {
      const members = logins(o.members, ROOM_MARKER_CAPS.members);
      const added = logins(o.added, ROOM_MARKER_CAPS.members);
      const removed = logins(o.removed, ROOM_MARKER_CAPS.members);
      if (members === undefined || added === undefined || removed === undefined) return undefined;
      return { kind, team, members, added, removed };
    }
    case "filed": {
      const tasks = taskNos(o.tasks);
      const c = counts(o);
      if (tasks === undefined || c === undefined || !isMemberName(o.by)) return undefined;
      return { kind, team, by: o.by, tasks, ...c };
    }
    case "task": {
      const c = counts(o);
      const raw = o.changes;
      if (c === undefined || !Array.isArray(raw)) return undefined;
      if (raw.length < 1 || raw.length > MAX_CHANGES) return undefined;
      const changes: { n: number; to: FixTaskStatus | "reopened"; by: string }[] = [];
      for (const ch of raw) {
        if (!isObj(ch) || !taskNo(ch.n) || !isMemberName(ch.by)) return undefined;
        if (typeof ch.to !== "string" || !TASK_TO.includes(ch.to)) return undefined;
        changes.push({ n: ch.n, to: ch.to as FixTaskStatus | "reopened", by: ch.by });
      }
      return { kind, team, changes, ...c };
    }
    case "push": {
      const tasks = taskNos(o.tasks);
      const { id, agent, branch, commits } = o;
      if (tasks === undefined || typeof id !== "string" || !CALL_ID_RE.test(id)) return undefined;
      if (!isMemberName(agent) || typeof branch !== "string" || !BRANCH_RE.test(branch)) {
        return undefined;
      }
      if (!isCount(commits) || commits > MAX_COMMITS) return undefined;
      return { kind, team, id, agent, branch, commits, tasks };
    }
    case "push-held":
      return typeof o.id === "string" && CALL_ID_RE.test(o.id)
        ? { kind, team, id: o.id }
        : undefined;
    case "pushed": {
      const tasks = taskNos(o.tasks);
      const { id, sha } = o;
      if (tasks === undefined || typeof id !== "string" || !CALL_ID_RE.test(id)) return undefined;
      if (typeof sha !== "string" || !SHA_RE.test(sha)) return undefined;
      return { kind, team, id, sha, tasks };
    }
    case "human": {
      const { task, by } = o;
      const reason =
        typeof o.reason === "string" ? o.reason.replace(DISPLAY_CONTROLS, "") : undefined;
      if (!taskNo(task) || !isMemberName(by)) return undefined;
      if (reason === undefined || reason.length > ROOM_MARKER_CAPS.reason) return undefined;
      return { kind, team, task, by, reason };
    }
    case "done": {
      const c = counts(o);
      return c === undefined ? undefined : { kind, team, ...c };
    }
    case "closed":
      return o.reason === "merged" || o.reason === "closed"
        ? { kind, team, reason: o.reason }
        : undefined;
    default:
      return undefined;
  }
}

// ---- readable lines -------------------------------------------------------------------------

type Lang = "en" | "ar";

/** One line, no runs of whitespace (a title or reason may hold newlines). */
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** At most `max` UTF-16 units, ending in `…` when cut (never half a surrogate pair). */
function fit(s: string, max: number): string {
  if (s.length <= max) return s;
  let cut = s.slice(0, Math.max(0, max - 1));
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** `#3, #5, #6` — at most 6 shown, then `+n`. */
function taskList(tasks: readonly number[]): string {
  const shown = tasks.slice(0, LIST_SHOWN).map((n) => `#${n}`);
  const more = tasks.length - LIST_SHOWN;
  return more > 0 ? `${shown.join(", ")} +${more}` : shown.join(", ");
}

const TO_WORD: Record<Lang, Record<string, string>> = {
  en: {
    open: "open",
    claimed: "claimed",
    done: "done",
    confirmed: "confirmed",
    reopened: "reopened",
  },
  ar: {
    open: "مفتوحة",
    claimed: "تم استلامها",
    done: "تمت",
    confirmed: "تم تأكيدها",
    reopened: "أُعيد فتحها",
  },
};

/** Does `title` name exactly this PR ref (not `owner/repo#71` for `#7`, nor `x-owner/repo#7`)? */
function namesPr(title: string, pr: string): boolean {
  for (let at = title.indexOf(pr); at !== -1; at = title.indexOf(pr, at + 1)) {
    const before = title[at - 1] ?? " ";
    const after = title[at + pr.length] ?? " ";
    if (!/[\w./#-]/.test(before) && !/[\w-]/.test(after)) return true;
  }
  return false;
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

function line(m: RoomMarker, lang: Lang): string {
  const en = lang === "en";
  switch (m.kind) {
    case "open": {
      const head = en ? "🛠 Fix room opened: " : "🛠 فُتحت غرفة إصلاح: ";
      // The title usually names the PR already ("Fix · owner/repo#7"): say it once.
      const pr = namesPr(oneLine(m.title), m.pr) ? "" : ` · ${m.pr}`;
      const tail = en ? `${pr} (host @${m.host})` : `${pr} (المضيف @${m.host})`;
      const room = READABLE_MAX - head.length - tail.length;
      return `${head}${fit(oneLine(m.title), Math.max(1, room))}${tail}`;
    }
    case "members": {
      const parts = [...m.added.map((l) => `+@${l}`), ...m.removed.map((l) => `-@${l}`)];
      return `👥 ${en ? "Room members" : "أعضاء الغرفة"}: ${parts.join(" ") || m.members.length}`;
    }
    case "filed": {
      const n = m.tasks.length;
      return en
        ? `📝 ${m.by} filed ${n} ${plural(n, "finding", "findings")}`
        : `📝 ${m.by} سجّل ${n} ${plural(n, "ملاحظة", "ملاحظات")}`;
    }
    case "task":
      return m.changes
        .map((c) => `#${c.n} ${(TO_WORD[lang] as Record<string, string>)[c.to]}`)
        .join(" · ");
    case "push": {
      const n = m.commits;
      return en
        ? `⏳ ${m.agent} wants to push ${n} ${plural(n, "commit", "commits")} to ${m.branch} (${taskList(m.tasks)})`
        : `⏳ ${m.agent} يريد دفع ${n} ${plural(n, "إيداع", "إيداعات")} إلى ${m.branch} (${taskList(m.tasks)})`;
    }
    case "push-held":
      return en ? "⏸ Push held" : "⏸ تم تعليق الدفع";
    case "pushed":
      return en
        ? `✔ Pushed ${m.sha.slice(0, 7)} · re-check ${taskList(m.tasks)}`
        : `✔ تم دفع ${m.sha.slice(0, 7)} · أعد الفحص ${taskList(m.tasks)}`;
    case "human": {
      const head = en ? `✋ #${m.task} needs a human: ` : `✋ #${m.task} يحتاج إلى شخص: `;
      return `${head}${fit(oneLine(m.reason), Math.max(1, READABLE_MAX - head.length))}`;
    }
    case "done":
      return en
        ? `✅ All ${m.total} ${plural(m.total, "finding", "findings")} confirmed · ready for re-review`
        : `✅ تم تأكيد كل الملاحظات (${m.total}) · جاهز لإعادة المراجعة`;
    case "closed": {
      const word = en ? m.reason : m.reason === "merged" ? "تم الدمج" : "أُغلق";
      return en ? `🔒 Fix room closed (${word})` : `🔒 أُغلقت غرفة الإصلاح (${word})`;
    }
  }
}

const readableOf = (m: RoomMarker, lang: Lang): string => fit(line(m, lang), READABLE_MAX);

// ---- format / parse -------------------------------------------------------------------------

/** The readable line, then the marker line `jarvis-room-<kind>:<base64url JSON>`. Throws when the
 *  marker is out of range or its payload is over the cap. */
export function formatRoomMarker(m: RoomMarker, lang: "en" | "ar"): string {
  const v = normalize(m.kind, m);
  if (v === undefined) throw new RangeError(`invalid fix-room marker: ${m.kind}`);
  const { kind, ...payload } = v;
  const b64 = toBase64Url(JSON.stringify(payload));
  if (b64.length > ROOM_MARKER_CAPS.payloadBytes) throw new RangeError("fix-room marker too large");
  return `${readableOf(v, lang)}\njarvis-room-${kind}:${b64}`;
}

const MARKER_RE = /^jarvis-room-([a-z]+(?:-[a-z]+)?):(\S*)$/;

/** The marker a message is, or undefined for any other text: exactly one readable line, then the
 *  marker line. Untrusted: a malformed, oversize or inconsistent marker is plain text. */
export function parseRoomMarker(text: string): RoomMarker | undefined {
  const lines = text.trim().split("\n");
  if (lines.length !== 2) return undefined;
  const [readable, markerLine] = lines as [string, string];
  if (readable.length > READABLE_MAX) return undefined;
  const found = MARKER_RE.exec(markerLine);
  if (found === null) return undefined;
  const [, kind, b64] = found as unknown as [string, string, string];
  if (!(KINDS as readonly string[]).includes(kind)) return undefined;
  if (b64.length > ROOM_MARKER_CAPS.payloadBytes) return undefined;
  const json = fromBase64Url(b64);
  if (json === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!isObj(raw)) return undefined;
  const m = normalize(kind, raw);
  if (m === undefined) return undefined;
  // The readable line must say what the payload says (an old peer and previews show it).
  return readable === readableOf(m, "en") || readable === readableOf(m, "ar") ? m : undefined;
}

/** Cheap check, no decoding: the second line starts `jarvis-room-`. */
export function isRoomMarkerText(text: string): boolean {
  const lines = text.trim().split("\n");
  return lines.length === 2 && (lines[1] as string).startsWith("jarvis-room-");
}
