// Shared todos: a point shared into a chat is one thread. The owner's snapshot is the truth;
// members send changes ("ops") and the owner answers with a snapshot or a small "set". All of it
// travels as normal signed chat messages, the same technique as PR threads (pr-threads.ts): one
// readable first line (what an older peer shows) then `jarvis-task*` marker lines, which the
// generic hide rule in chat-ops.ts keeps out of bubbles and previews.
//
//   📌 Fix login · assigned to gaber           ← readable, free text
//   jarvis-task:<taskId>                       ← the thread root's id
//   jarvis-task-owner:<login>
//   jarvis-task-snap:<base64url JSON>          ← full snapshot (owner only)
//   jarvis-task-set:<base64url JSON>           ← small owner update with the next `v`
//   jarvis-task-op:<base64url JSON>            ← a member's one change
//   jarvis-task-state:unshared
//   jarvis-task-resync:<v>                     ← "I have v, send a snapshot"
//
// Everything here is pure (no Node-only imports): the marker format, the caps, how a change or a
// set is applied, and whose turn a task is. The desktop service holds the state.
import { isDue, MAX_TAGS, normalizeTags } from "../todos/rules.js";
import type { PointStatus } from "../todos/types.js";

export type TaskStatus = PointStatus;
export type TaskSub = { id: string; title: string; status: TaskStatus };
export type TaskSnapshot = {
  v: number;
  owner: string;
  assignee?: string;
  title: string;
  notes?: string;
  status: TaskStatus;
  priority: 1 | 2 | 3;
  due?: string;
  subtasks: TaskSub[];
  tags: string[];
  /** Ids of the changes this snapshot applied, so a sender's "waiting" clears exactly. */
  applied?: string[];
};
/** A partial update. `null` clears assignee, due or notes. */
export type TaskFields = Partial<
  Omit<TaskSnapshot, "v" | "owner" | "applied" | "assignee" | "due" | "notes">
> & { assignee?: string | null; due?: string | null; notes?: string | null };
export type TaskSet = { v: number; fields: TaskFields; applied?: string[] };
export type TaskOp =
  | {
      opId: string;
      set: "title" | "notes" | "status" | "priority" | "due";
      to: string | number | null;
    }
  | { opId: string; assign: string | null }
  | { opId: string; addSubtask: string; id: string }
  | { opId: string; subtask: string; status?: TaskStatus; title?: string; remove?: true };
export type TaskMessage = {
  readable: string;
  taskId?: string;
  snap?: TaskSnapshot;
  set?: TaskSet;
  op?: TaskOp;
  owner?: string;
  unshared?: true;
  resync?: number;
};

export const TASK_CAPS = {
  title: 200,
  notes: 2000,
  subtasks: 30,
  subTitle: 200,
  messageBytes: 12288,
  payloadBytes: 12000,
} as const;

const READABLE_MAX = 200;
const ID_MAX = 64;
const APPLIED_MAX = 100;
const MAX_V = 2 ** 31;

export class TaskCapError extends Error {
  reason: "title" | "notes" | "subtasks" | "subTitle" | "tags" | "tooLarge";
  constructor(reason: TaskCapError["reason"]) {
    super(`task over its limit: ${reason}`);
    this.name = "TaskCapError";
    this.reason = reason;
  }
}

// ---- base64url over UTF-8 (no Buffer: core runs in the renderer and on the phone) -------------

const encoder = new TextEncoder();

const byteLength = (s: string): number => encoder.encode(s).length;

export function toBase64Url(text: string): string {
  const bytes = encoder.encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(b64: string): string | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(b64) || b64.length % 4 === 1) return undefined;
  try {
    const std = b64.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(std + "=".repeat((4 - (std.length % 4)) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** A random 22-character URL-safe id (128 bits). */
export function newTaskId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// ---- validation helpers (untrusted input) ---------------------------------------------------

// A GitHub login: 1-39 letters, digits or single hyphens, not starting or ending with one.
const LOGIN_RE = /^(?!-)(?!.*--)[a-z0-9-]{1,39}(?<!-)$/;
const TASK_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const STATUSES: readonly string[] = ["todo", "doing", "blocked", "done"];
// The generic hide rule from chat-ops.ts (hideMarkerLines).
const MARKER_LINE_RE = /^jarvis-[a-z][a-z-]{0,30}:\S*$/;
const TASK_LINE_RE = /^jarvis-task(?:-([a-z]+))?:(\S*)$/;

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const isInt = (x: unknown, min: number, max = MAX_V): x is number =>
  typeof x === "number" && Number.isInteger(x) && x >= min && x <= max;
const isStr = (x: unknown, max: number): x is string => typeof x === "string" && x.length <= max;
const isStatusValue = (x: unknown): x is TaskStatus =>
  typeof x === "string" && STATUSES.includes(x);

function login(x: unknown): string | undefined {
  if (typeof x !== "string") return undefined;
  const l = x.toLowerCase();
  return LOGIN_RE.test(l) ? l : undefined;
}

function idList(x: unknown): string[] | undefined {
  if (!Array.isArray(x) || x.length > APPLIED_MAX) return undefined;
  return x.every((i) => typeof i === "string" && i.length >= 1 && i.length <= ID_MAX)
    ? (x as string[])
    : undefined;
}

function subList(x: unknown): TaskSub[] | undefined {
  if (!Array.isArray(x) || x.length > TASK_CAPS.subtasks) return undefined;
  const out: TaskSub[] = [];
  for (const s of x) {
    if (!isObj(s)) return undefined;
    const { id, title, status } = s;
    if (!isStr(id, ID_MAX) || id === "" || !isStr(title, TASK_CAPS.subTitle) || title === "") {
      return undefined;
    }
    if (!isStatusValue(status)) return undefined;
    out.push({ id, title, status });
  }
  return out;
}

function tagList(x: unknown): string[] | undefined {
  try {
    return normalizeTags(x);
  } catch {
    return undefined;
  }
}

/** The fields shared by a snapshot and a set. `undefined` for the whole result = invalid; a
 *  `null` value (clear) is only taken when `allowNull`. */
function fieldsOf(o: Record<string, unknown>, allowNull: boolean): TaskFields | undefined {
  const out: TaskFields = {};
  const nullable = (k: "assignee" | "due" | "notes"): boolean => o[k] === null && allowNull;
  if (o.title !== undefined) {
    if (!isStr(o.title, TASK_CAPS.title) || o.title === "") return undefined;
    out.title = o.title;
  }
  if (o.notes !== undefined) {
    if (nullable("notes")) out.notes = null;
    else if (isStr(o.notes, TASK_CAPS.notes)) out.notes = o.notes;
    else return undefined;
  }
  if (o.status !== undefined) {
    if (!isStatusValue(o.status)) return undefined;
    out.status = o.status;
  }
  if (o.priority !== undefined) {
    if (!isInt(o.priority, 1, 3)) return undefined;
    out.priority = o.priority as 1 | 2 | 3;
  }
  if (o.due !== undefined) {
    if (nullable("due")) out.due = null;
    else if (isDue(o.due)) out.due = o.due;
    else return undefined;
  }
  if (o.assignee !== undefined) {
    if (nullable("assignee")) out.assignee = null;
    else {
      const a = login(o.assignee);
      if (a === undefined) return undefined;
      out.assignee = a;
    }
  }
  if (o.subtasks !== undefined) {
    const s = subList(o.subtasks);
    if (s === undefined) return undefined;
    out.subtasks = s;
  }
  if (o.tags !== undefined) {
    const t = tagList(o.tags);
    if (t === undefined) return undefined;
    out.tags = t;
  }
  return out;
}

function snapOf(x: unknown): TaskSnapshot | undefined {
  if (!isObj(x) || !isInt(x.v, 1)) return undefined;
  const owner = login(x.owner);
  const f = fieldsOf(x, false);
  if (owner === undefined || f === undefined) return undefined;
  if (f.title === undefined || f.status === undefined || f.priority === undefined) return undefined;
  if (f.subtasks === undefined || f.tags === undefined) return undefined;
  const snap: TaskSnapshot = {
    v: x.v,
    owner,
    title: f.title,
    status: f.status,
    priority: f.priority,
    subtasks: f.subtasks,
    tags: f.tags,
  };
  if (f.assignee) snap.assignee = f.assignee;
  if (f.notes) snap.notes = f.notes;
  if (f.due) snap.due = f.due;
  if (x.applied !== undefined) {
    const applied = idList(x.applied);
    if (applied === undefined) return undefined;
    snap.applied = applied;
  }
  return snap;
}

function setOf(x: unknown): TaskSet | undefined {
  if (!isObj(x) || !isInt(x.v, 1) || !isObj(x.fields)) return undefined;
  const fields = fieldsOf(x.fields, true);
  if (fields === undefined) return undefined;
  const set: TaskSet = { v: x.v, fields };
  if (x.applied !== undefined) {
    const applied = idList(x.applied);
    if (applied === undefined) return undefined;
    set.applied = applied;
  }
  return set;
}

const OP_FIELDS = ["title", "notes", "status", "priority", "due"] as const;

function opOf(x: unknown): TaskOp | undefined {
  if (!isObj(x) || !isStr(x.opId, ID_MAX) || x.opId === "") return undefined;
  const opId = x.opId;
  if (x.set !== undefined) {
    const field = OP_FIELDS.find((f) => f === x.set);
    if (field === undefined) return undefined;
    const to = x.to;
    const ok =
      field === "title"
        ? isStr(to, TASK_CAPS.title) && to !== ""
        : field === "notes"
          ? to === null || isStr(to, TASK_CAPS.notes)
          : field === "status"
            ? isStatusValue(to)
            : field === "priority"
              ? isInt(to, 1, 3)
              : to === null || isDue(to);
    return ok ? { opId, set: field, to: to as string | number | null } : undefined;
  }
  if (x.assign !== undefined) {
    if (x.assign === null) return { opId, assign: null };
    const a = login(x.assign);
    return a === undefined ? undefined : { opId, assign: a };
  }
  if (x.addSubtask !== undefined) {
    if (!isStr(x.addSubtask, TASK_CAPS.subTitle) || x.addSubtask === "") return undefined;
    if (!isStr(x.id, ID_MAX) || x.id === "") return undefined;
    return { opId, addSubtask: x.addSubtask, id: x.id };
  }
  if (x.subtask !== undefined) {
    if (!isStr(x.subtask, ID_MAX) || x.subtask === "") return undefined;
    const op: TaskOp = { opId, subtask: x.subtask };
    if (x.status !== undefined) {
      if (!isStatusValue(x.status)) return undefined;
      op.status = x.status;
    }
    if (x.title !== undefined) {
      if (!isStr(x.title, TASK_CAPS.subTitle) || x.title === "") return undefined;
      op.title = x.title;
    }
    if (x.remove !== undefined) {
      if (x.remove !== true) return undefined;
      op.remove = true;
    }
    return op;
  }
  return undefined;
}

// ---- caps -----------------------------------------------------------------------------------

/** Throws a `TaskCapError` when a snapshot is over a cap, or its encoded form would not fit. */
export function checkTaskCaps(s: Omit<TaskSnapshot, "v" | "owner">): void {
  if (s.title === "" || s.title.length > TASK_CAPS.title) throw new TaskCapError("title");
  if (s.notes !== undefined && s.notes.length > TASK_CAPS.notes) throw new TaskCapError("notes");
  if (s.subtasks.length > TASK_CAPS.subtasks) throw new TaskCapError("subtasks");
  if (s.subtasks.some((t) => t.title === "" || t.title.length > TASK_CAPS.subTitle)) {
    throw new TaskCapError("subTitle");
  }
  if (s.tags.length > MAX_TAGS) throw new TaskCapError("tags");
  // Worst case for the parts this omits: the biggest `v` and a 39-character owner.
  const json = JSON.stringify({ v: MAX_V, owner: "x".repeat(39), ...s });
  if (Math.ceil((byteLength(json) * 4) / 3) > TASK_CAPS.payloadBytes) {
    throw new TaskCapError("tooLarge");
  }
}

// ---- format and parse -----------------------------------------------------------------------

const payload = (x: unknown): string => {
  const b64 = toBase64Url(JSON.stringify(x));
  if (b64.length > TASK_CAPS.payloadBytes) throw new TaskCapError("tooLarge");
  return b64;
};

/** The chat text for a task message: the readable line, then one marker per line. Throws
 *  `TaskCapError` over a cap (nothing is truncated). */
export function formatTaskMessage(m: TaskMessage): string {
  if (m.readable === "" || m.readable.length > READABLE_MAX || m.readable.includes("\n")) {
    throw new Error("task message needs a one-line readable text of at most 200 characters");
  }
  if (MARKER_LINE_RE.test(m.readable)) throw new Error("readable line must not be a marker");
  const lines = [m.readable];
  if (m.taskId !== undefined) {
    if (!TASK_ID_RE.test(m.taskId)) throw new Error("malformed task id");
    lines.push(`jarvis-task:${m.taskId}`);
  }
  if (m.owner !== undefined) {
    if (login(m.owner) !== m.owner) throw new Error("malformed owner login");
    lines.push(`jarvis-task-owner:${m.owner}`);
  }
  if (m.snap !== undefined) {
    checkTaskCaps(m.snap);
    lines.push(`jarvis-task-snap:${payload(m.snap)}`);
  }
  if (m.set !== undefined) {
    checkFieldCaps(m.set.fields);
    lines.push(`jarvis-task-set:${payload(m.set)}`);
  }
  if (m.op !== undefined) {
    checkOpCaps(m.op);
    lines.push(`jarvis-task-op:${payload(m.op)}`);
  }
  if (m.unshared) lines.push("jarvis-task-state:unshared");
  if (m.resync !== undefined) {
    if (!isInt(m.resync, 0)) throw new Error("malformed resync version");
  }
  if (m.resync !== undefined) lines.push(`jarvis-task-resync:${m.resync}`);
  const text = lines.join("\n");
  if (byteLength(text) > TASK_CAPS.messageBytes) throw new TaskCapError("tooLarge");
  // Whatever a peer would reject, we refuse to send.
  if (parseTaskMessage(text) === undefined) {
    throw new Error("task message would be rejected by peers");
  }
  return text;
}

function checkFieldCaps(f: TaskFields): void {
  if (f.title !== undefined && (f.title === "" || f.title.length > TASK_CAPS.title)) {
    throw new TaskCapError("title");
  }
  if (typeof f.notes === "string" && f.notes.length > TASK_CAPS.notes) {
    throw new TaskCapError("notes");
  }
  if (f.subtasks !== undefined) {
    if (f.subtasks.length > TASK_CAPS.subtasks) throw new TaskCapError("subtasks");
    if (f.subtasks.some((t) => t.title === "" || t.title.length > TASK_CAPS.subTitle)) {
      throw new TaskCapError("subTitle");
    }
  }
  if (f.tags !== undefined && f.tags.length > MAX_TAGS) throw new TaskCapError("tags");
}

function checkOpCaps(op: TaskOp): void {
  if ("set" in op) {
    if (op.set === "title" && (typeof op.to !== "string" || op.to.length > TASK_CAPS.title)) {
      throw new TaskCapError("title");
    }
    if (op.set === "notes" && typeof op.to === "string" && op.to.length > TASK_CAPS.notes) {
      throw new TaskCapError("notes");
    }
  } else if ("addSubtask" in op && op.addSubtask.length > TASK_CAPS.subTitle) {
    throw new TaskCapError("subTitle");
  } else if ("subtask" in op && (op.title?.length ?? 0) > TASK_CAPS.subTitle) {
    throw new TaskCapError("subTitle");
  }
}

/** Cheap check: is any line after the first a whole `jarvis-task*:value` marker line? Prose that
 *  merely starts with "jarvis-task" (a file name, a branch) is not one. */
export function isTaskText(text: string): boolean {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .slice(1)
    .some((l) => TASK_LINE_RE.test(l));
}

function decodePayload(b64: string): unknown {
  if (b64.length > TASK_CAPS.payloadBytes) return undefined;
  const json = fromBase64Url(b64);
  if (json === undefined) return undefined;
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** The task message in `text`, or undefined when it is not one. Untrusted: a malformed or
 *  out-of-range marker makes the whole text plain text. Unknown `jarvis-task-*` kinds are
 *  ignored, so a later version can add one. */
export function parseTaskMessage(text: string): TaskMessage | undefined {
  const lines = text.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  const readable = lines[0] as string;
  if (lines.length < 2 || readable === "" || readable.length > READABLE_MAX) return undefined;
  if (MARKER_LINE_RE.test(readable)) return undefined;
  const msg: TaskMessage = { readable };
  const seen = new Set<string>();
  for (const line of lines.slice(1)) {
    const hit = TASK_LINE_RE.exec(line);
    if (hit === null) return undefined;
    const kind = hit[1] ?? "";
    const value = hit[2] as string;
    if (!["", "snap", "set", "op", "owner", "state", "resync"].includes(kind)) continue;
    if (seen.has(kind)) return undefined;
    seen.add(kind);
    switch (kind) {
      case "": {
        if (!TASK_ID_RE.test(value)) return undefined;
        msg.taskId = value;
        break;
      }
      case "owner": {
        const o = login(value);
        if (o === undefined) return undefined;
        msg.owner = o;
        break;
      }
      case "state": {
        if (value !== "unshared") return undefined;
        msg.unshared = true;
        break;
      }
      case "resync": {
        if (!/^\d{1,10}$/.test(value) || Number(value) > MAX_V) return undefined;
        msg.resync = Number(value);
        break;
      }
      default: {
        const raw = decodePayload(value);
        if (raw === undefined) return undefined;
        if (kind === "snap") {
          const snap = snapOf(raw);
          if (snap === undefined) return undefined;
          try {
            checkTaskCaps(snap);
          } catch {
            return undefined;
          }
          msg.snap = snap;
        } else if (kind === "set") {
          const set = setOf(raw);
          if (set === undefined) return undefined;
          msg.set = set;
        } else {
          const op = opOf(raw);
          if (op === undefined) return undefined;
          msg.op = op;
        }
      }
    }
  }
  return seen.size === 0 ? undefined : msg;
}

// ---- applying changes -----------------------------------------------------------------------

/** One member's change applied to a snapshot. Pure: it changes the content only. The caller (the
 *  owner's service) bumps `v` and records `applied`, once for a coalesced batch. `same` means the
 *  change did nothing; `caps` that it would break a limit or is not valid. */
export function applyTaskOp(
  s: TaskSnapshot,
  op: TaskOp,
): { next: TaskSnapshot } | { dropped: "no-subtask" | "caps" | "same" } {
  const done = (next: TaskSnapshot): { next: TaskSnapshot } | { dropped: "caps" } => {
    try {
      checkTaskCaps(next);
    } catch {
      return { dropped: "caps" };
    }
    return { next };
  };
  if ("set" in op) {
    const to = op.to;
    switch (op.set) {
      case "title":
        if (typeof to !== "string" || to === "" || to.length > TASK_CAPS.title) {
          return { dropped: "caps" };
        }
        return to === s.title ? { dropped: "same" } : done({ ...s, title: to });
      case "notes": {
        if (to !== null && (typeof to !== "string" || to.length > TASK_CAPS.notes)) {
          return { dropped: "caps" };
        }
        const notes = to === "" || to === null ? undefined : to;
        if (notes === s.notes) return { dropped: "same" };
        const { notes: _old, ...rest } = s;
        return done(notes === undefined ? rest : { ...rest, notes });
      }
      case "status":
        if (!isStatusValue(to)) return { dropped: "caps" };
        return to === s.status ? { dropped: "same" } : done({ ...s, status: to });
      case "priority":
        if (!isInt(to, 1, 3)) return { dropped: "caps" };
        return to === s.priority ? { dropped: "same" } : done({ ...s, priority: to as 1 | 2 | 3 });
      case "due": {
        if (to !== null && !isDue(to)) return { dropped: "caps" };
        const due = to ?? undefined;
        if (due === s.due) return { dropped: "same" };
        const { due: _old, ...rest } = s;
        return done(due === undefined ? rest : { ...rest, due });
      }
    }
  }
  if ("assign" in op) {
    const a = op.assign === null ? undefined : login(op.assign);
    if (op.assign !== null && a === undefined) return { dropped: "caps" };
    if (a === s.assignee) return { dropped: "same" };
    const { assignee: _old, ...rest } = s;
    return done(a === undefined ? rest : { ...rest, assignee: a });
  }
  if ("addSubtask" in op) {
    if (s.subtasks.some((t) => t.id === op.id)) return { dropped: "same" };
    if (
      s.subtasks.length >= TASK_CAPS.subtasks ||
      op.addSubtask === "" ||
      op.addSubtask.length > TASK_CAPS.subTitle
    ) {
      return { dropped: "caps" };
    }
    const sub: TaskSub = { id: op.id, title: op.addSubtask, status: "todo" };
    return done({ ...s, subtasks: [...s.subtasks, sub] });
  }
  const cur = s.subtasks.find((t) => t.id === op.subtask);
  if (cur === undefined) return { dropped: "no-subtask" };
  if (op.remove === true) {
    return done({ ...s, subtasks: s.subtasks.filter((t) => t.id !== op.subtask) });
  }
  if (op.title !== undefined && (op.title === "" || op.title.length > TASK_CAPS.subTitle)) {
    return { dropped: "caps" };
  }
  const status = op.status ?? cur.status;
  const title = op.title ?? cur.title;
  if (status === cur.status && title === cur.title) return { dropped: "same" };
  return done({
    ...s,
    subtasks: s.subtasks.map((t) => (t.id === op.subtask ? { ...t, status, title } : t)),
  });
}

/** The owner's small update applied to a mirror: `"gap"` unless it is the very next version. */
export function applyTaskSet(s: TaskSnapshot, set: TaskSet): TaskSnapshot | "gap" {
  if (set.v !== s.v + 1) return "gap";
  const { assignee, due, notes, ...plain } = set.fields;
  const next: TaskSnapshot = { ...s, v: set.v };
  Object.assign(next, plain);
  if (assignee === null) delete next.assignee;
  else if (assignee !== undefined) next.assignee = assignee;
  if (due === null) delete next.due;
  else if (due !== undefined) next.due = due;
  if (notes === null) delete next.notes;
  else if (notes !== undefined) next.notes = notes;
  if (set.applied === undefined) delete next.applied;
  else next.applied = set.applied;
  return next;
}

// ---- turn -----------------------------------------------------------------------------------

/** The login a task waits on: the assignee while todo or doing, the owner when blocked or
 *  unassigned, nobody when done or unshared. */
export function taskTurn(s: TaskSnapshot, unshared: boolean): string | undefined {
  if (unshared || s.status === "done") return undefined;
  if (s.status === "blocked" || s.assignee === undefined) return s.owner;
  return s.assignee;
}

export function taskWaiting(
  s: TaskSnapshot,
  self: string,
  unshared: boolean,
): "me" | "them" | "none" {
  const me = self.toLowerCase();
  const turn = taskTurn(s, unshared);
  if (turn === undefined) return "none";
  if (me !== s.owner && me !== s.assignee) return "none";
  return turn === me ? "me" : "them";
}

export type TaskLoud = "assigned" | "done" | "owner";

/** Whether a new snapshot is worth an unread, a notification and a push for `self`. */
export function loudFor(
  prev: TaskSnapshot | undefined,
  next: TaskSnapshot,
  self: string,
): TaskLoud | undefined {
  const me = self.toLowerCase();
  if (next.assignee === me && prev?.assignee !== me) return "assigned";
  if (next.owner === me && prev !== undefined && prev.status !== "done" && next.status === "done") {
    return "done";
  }
  if (next.owner === me && prev?.owner !== me) return "owner";
  return undefined;
}
