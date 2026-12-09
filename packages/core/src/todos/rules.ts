import type { PointStatus, Point, Priority } from "./types.js";

export class TodoInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TodoInputError";
  }
}

const MAX_TITLE = 500;
const MAX_NOTES = 20_000;
const MAX_COMMENT = 5_000;
const MAX_LIST_NAME = 80;

function trimmed(s: unknown, what: string): string {
  if (typeof s !== "string") throw new TodoInputError(`${what} must be text`);
  return s.trim();
}

function required(s: unknown, what: string, max: number): string {
  const v = trimmed(s, what);
  if (!v) throw new TodoInputError(`${what} is required`);
  if (v.length > max) throw new TodoInputError(`${what} is longer than ${max} characters`);
  return v;
}

export function validateTitle(s: unknown): string {
  return required(s, "title", MAX_TITLE);
}

// Notes may be empty (that clears them).
export function validateNotes(s: unknown): string {
  const v = trimmed(s, "notes");
  if (v.length > MAX_NOTES)
    throw new TodoInputError(`notes are longer than ${MAX_NOTES} characters`);
  return v;
}

export function validateComment(s: unknown): string {
  return required(s, "comment", MAX_COMMENT);
}

export function validateListName(s: unknown): string {
  return required(s, "list name", MAX_LIST_NAME);
}

export const MAX_TAGS = 10;

/** A tag word: letters, marks, digits, "_" and "-" in any script, 1-32 long, with at least one letter (so "+1" and phone numbers are not tags). */
export const TAG_WORD = /^(?=[\p{N}\p{M}_-]*\p{L})[\p{L}\p{M}\p{N}_-]{1,32}$/u;

/**
 * Checks a tag list: each item is a valid word (a leading "+" is allowed and
 * dropped), lowercased; the result is sorted and unique. More than MAX_TAGS,
 * or anything that is not a valid word, throws a TodoInputError.
 */
export function normalizeTags(x: unknown): string[] {
  if (!Array.isArray(x)) throw new TodoInputError("tags must be a list");
  const out = new Set<string>();
  for (const item of x) {
    if (typeof item !== "string") throw new TodoInputError("a tag must be text");
    const word = (item.startsWith("+") ? item.slice(1) : item).normalize("NFC");
    if (!TAG_WORD.test(word)) throw new TodoInputError(`invalid tag: ${item}`);
    out.add(word.toLocaleLowerCase("en"));
  }
  if (out.size > MAX_TAGS) throw new TodoInputError(`at most ${MAX_TAGS} tags`);
  return [...out].sort();
}

export function isPriority(x: unknown): x is Priority {
  return x === 1 || x === 2 || x === 3;
}

const STATUSES: readonly PointStatus[] = ["todo", "doing", "blocked", "done"];

export function isStatus(x: unknown): x is PointStatus {
  return typeof x === "string" && (STATUSES as readonly string[]).includes(x);
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

function validDateOnly(s: string): boolean {
  const m = DATE_ONLY.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d;
}

// A due is a calendar date (YYYY-MM-DD) or an ISO datetime.
export function isDue(x: unknown): x is string {
  if (typeof x !== "string") return false;
  if (DATE_ONLY.test(x)) return validDateOnly(x);
  return DATE_TIME.test(x) && !Number.isNaN(Date.parse(x));
}

/** The local calendar day of `d` as YYYY-MM-DD. */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** A due as a timestamp; a date-only due counts from local midnight. */
export function dueMs(due: string): number {
  const m = DATE_ONLY.exec(due);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Date.parse(due);
}

export type DueState = "none" | "overdue" | "today" | "upcoming";

/**
 * Where a due sits against `now`. "Today" is the local calendar day. A date
 * due is overdue once its day has ended; a datetime due is overdue the
 * moment it passes.
 */
export function dueState(due: string | undefined, now: Date): DueState {
  if (!due) return "none";
  const today = localDay(now);
  if (DATE_ONLY.test(due)) {
    if (due < today) return "overdue";
    return due === today ? "today" : "upcoming";
  }
  const at = Date.parse(due);
  if (Number.isNaN(at)) return "none";
  if (at < now.getTime()) return "overdue";
  return localDay(new Date(at)) === today ? "today" : "upcoming";
}

/** `rootId` and all its descendants, depth-first in input order. */
export function subtreeIds(points: Point[], rootId: string): string[] {
  const children = new Map<string, string[]>();
  for (const p of points) {
    if (!p.parentId) continue;
    const list = children.get(p.parentId);
    if (list) list.push(p.id);
    else children.set(p.parentId, [p.id]);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
    for (const c of children.get(id) ?? []) walk(c);
  };
  walk(rootId);
  return out;
}

/** Done against total among the direct children of `parentId`. */
export function progress(points: Point[], parentId: string): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const p of points) {
    if (p.parentId !== parentId) continue;
    total++;
    if (p.status === "done") done++;
  }
  return { done, total };
}
