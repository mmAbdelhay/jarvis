import { localDay } from "./rules.js";
import type { Priority } from "./types.js";

export type QuickAdd = {
  title: string;
  project?: string;
  priority?: Priority;
  due?: string;
  mention?: string;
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
 * Reads quick-add tokens out of a line: `#project`, `!p1`-`!p3`,
 * `due <today|tomorrow|mon..sun|YYYY-MM-DD>` and `@login`. Recognised
 * tokens leave the title, except `@login`, which stays in it for now.
 */
export function parseQuickAdd(text: string, today: Date): QuickAdd {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  const out: QuickAdd = { title: "" };
  for (let i = 0; i < words.length; i++) {
    const w = words[i] ?? "";
    const lower = w.toLowerCase();
    if (/^#\S+$/.test(w) && out.project === undefined) {
      out.project = w.slice(1);
    } else if (/^!p[123]$/i.test(w) && out.priority === undefined) {
      out.priority = Number(lower[2]) as Priority;
    } else if (/^@\S+$/.test(w) && out.mention === undefined) {
      // Sharing is not built yet: the token stays in the title, so "Bump
      // @types/node" is not rewritten. The mention is still reported.
      out.mention = w.slice(1);
      kept.push(w);
    } else if (lower === "due" && out.due === undefined && i + 1 < words.length) {
      const due = resolveDue((words[i + 1] ?? "").toLowerCase(), today);
      if (due) {
        out.due = due;
        i++;
      } else kept.push(w);
    } else kept.push(w);
  }
  out.title = kept.join(" ");
  return out;
}
