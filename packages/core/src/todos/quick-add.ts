import { localDay, normalizeTags, TAG_WORD } from "./rules.js";
import type { Priority } from "./types.js";

export type QuickAdd = {
  title: string;
  project?: string;
  priority?: Priority;
  due?: string;
  mention?: string;
  // Present only when the line had `+tag` tokens.
  tags?: string[];
};

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function resolveDue(word: string, today: Date): string | undefined {
  if (word === "today") return localDay(today);
  const offset = (days: number) =>
    localDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days));
  if (word === "tomorrow") return offset(1);
  const dow = WEEKDAYS.indexOf(word);
  if (dow >= 0) {
    // The next such day; the same weekday as today means a week out.
    return offset(((dow - today.getDay() + 6) % 7) + 1);
  }
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(word);
  if (ymd) {
    const [y, m, d] = [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])];
    const date = new Date(y, m - 1, d);
    if (date.getMonth() === m - 1 && date.getDate() === d) return word;
  }
  return undefined;
}

/**
 * Removes each [start, end) span from `text` together with one adjacent
 * space (the one before it, else the one after), so the whitespace inside
 * the rest of the text is kept as typed. The ends are trimmed.
 */
export function removeSpans(text: string, spans: Array<[number, number]>): string {
  let out = text;
  for (const [from, to] of [...spans].sort((a, b) => b[0] - a[0])) {
    let start = from;
    let end = to;
    if (start > 0 && /\s/.test(out[start - 1] ?? "")) start--;
    else if (/\s/.test(out[end] ?? "")) end++;
    out = out.slice(0, start) + out.slice(end);
  }
  return out.trim();
}

/**
 * Pulls `+tag` tokens out of a line, with the same space clean-up as `!p1`.
 * A `+` not followed by a valid word ("C++", "a + b") stays in the title.
 * More than MAX_TAGS distinct tags throws a TodoInputError.
 */
export function extractTags(text: string): { title: string; tags: string[] } {
  const src = text.trim();
  const spans: Array<[number, number]> = [];
  const found: string[] = [];
  for (const m of src.matchAll(/\S+/g)) {
    // Trailing punctuation is not part of the tag: "+auth," is the tag auth.
    const raw = m[0];
    const w = raw.replace(/[.,;:!?)]+$/, "");
    if (!w.startsWith("+") || !TAG_WORD.test(w.slice(1).normalize("NFC"))) continue;
    found.push(w);
    const start = m.index ?? 0;
    // Only the +word goes; punctuation after it closes up to the word before
    // it. At the start of the line there is none, so the punctuation goes too.
    spans.push([start, start === 0 ? start + raw.length : start + w.length]);
  }
  if (found.length === 0) return { title: src, tags: [] };
  return { title: removeSpans(src, spans), tags: normalizeTags(found) };
}

/**
 * Reads quick-add tokens out of a line: `#project`, `!p1`-`!p3`,
 * `due <today|tomorrow|mon..sun|YYYY-MM-DD>`, `+tag` and `@login`. Recognised
 * tokens leave the title, except `@login`, which stays in it for now. The
 * spacing of the rest of the title is kept as typed.
 */
export function parseQuickAdd(text: string, today: Date): QuickAdd {
  const src = text.trim();
  const tokens = [...src.matchAll(/\S+/g)].map((m) => ({
    word: m[0],
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));
  const spans: Array<[number, number]> = [];
  const out: QuickAdd = { title: "" };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!t) continue;
    const w = t.word;
    const lower = w.toLowerCase();
    if (/^#\S+$/.test(w) && out.project === undefined) {
      out.project = w.slice(1);
      spans.push([t.start, t.end]);
    } else if (/^!p[123]$/i.test(w) && out.priority === undefined) {
      out.priority = Number(lower[2]) as Priority;
      spans.push([t.start, t.end]);
    } else if (/^@\S+$/.test(w) && out.mention === undefined) {
      // Sharing is not built yet: the token stays in the title, so "Bump
      // @types/node" is not rewritten. The mention is still reported.
      out.mention = w.slice(1);
    } else if (lower === "due" && out.due === undefined && i + 1 < tokens.length) {
      const next = tokens[i + 1];
      const due = next ? resolveDue(next.word.toLowerCase(), today) : undefined;
      if (due && next) {
        out.due = due;
        spans.push([t.start, next.end]);
        i++;
      }
    }
  }
  const tagged = extractTags(removeSpans(src, spans));
  out.title = tagged.title;
  if (tagged.tags.length > 0) out.tags = tagged.tags;
  return out;
}
