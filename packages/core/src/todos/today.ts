import { dueMs, dueState } from "./rules.js";
import type { Point } from "./types.js";

export type TodayGroups = {
  overdue: Point[];
  today: Point[];
  doing: Point[];
  blocked: Point[];
  stale: Point[];
};

const DAY_MS = 86_400_000;

function byUrgency(a: Point, b: Point): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  const ad = a.due ? dueMs(a.due) : Number.POSITIVE_INFINITY;
  const bd = b.due ? dueMs(b.due) : Number.POSITIVE_INFINITY;
  if (ad !== bd) return ad < bd ? -1 : 1;
  return a.createdAt - b.createdAt;
}

/**
 * Sorts open top-level points into the Today view's groups. Each point
 * lands in the first matching of overdue, today, doing, blocked. `stale`
 * (not touched for more than `staleDays`) is independent of those, so a
 * point can be in both.
 */
export function groupToday(points: Point[], now: Date, staleDays = 7): TodayGroups {
  const groups: TodayGroups = { overdue: [], today: [], doing: [], blocked: [], stale: [] };
  const staleBefore = now.getTime() - staleDays * DAY_MS;
  for (const p of points) {
    if (p.parentId || p.status === "done") continue;
    const state = dueState(p.due, now);
    if (state === "overdue") groups.overdue.push(p);
    else if (state === "today") groups.today.push(p);
    else if (p.status === "doing") groups.doing.push(p);
    else if (p.status === "blocked") groups.blocked.push(p);
    if (p.updatedAt < staleBefore) groups.stale.push(p);
  }
  for (const list of Object.values(groups)) list.sort(byUrgency);
  return groups;
}
