// Pure view helpers for the phone's Todos screens: sections, the flat
// filtered list, search-token parsing, row models and due labels. The screens
// only render what these return.
import type { Point, PointStatus } from "@jarvis/core";
import { type Language, t } from "./i18n";
import {
  chipLabel,
  type ShareChip,
  type ShareInfo,
  shareChips,
  shareOf,
  sharedGroups,
} from "./task-share-model";
import { searchPoints } from "./todo-search";
import type { LinkedSessionView, TodoSnapshotView } from "./todos-store";

// ---- search ------------------------------------------------------------------

export type ParsedSearch = { tags: string[]; text: string };

/**
 * Splits a search box into `+tag` filters and free text. The input is NFC
 * normalised and lowercased; a lone `+` is ignored; repeated tags collapse.
 */
export function parseSearchQuery(raw: string): ParsedSearch {
  const tags: string[] = [];
  const words: string[] = [];
  for (const token of raw.normalize("NFC").toLocaleLowerCase("en").split(/\s+/)) {
    if (token === "") continue;
    if (token.startsWith("+")) {
      const tag = token.slice(1);
      if (tag !== "" && !tags.includes(tag)) tags.push(tag);
    } else words.push(token);
  }
  return { tags, text: words.join(" ") };
}

export type TodoFilter = { listId?: string; search: ParsedSearch };

export function filterActive(filter: TodoFilter): boolean {
  return filter.listId !== undefined || filter.search.text !== "" || filter.search.tags.length > 0;
}

// ---- sections and the flat list ----------------------------------------------

export type TodoSectionKey = "overdue" | "today" | "doing" | "blocked" | "upcoming" | "noDate";
export type TodoSection = { key: TodoSectionKey; points: Point[] };

/** The Today screen's groups in display order; empty ones are left out. */
export function buildSections(snapshot: TodoSnapshotView): TodoSection[] {
  const all: TodoSection[] = [
    { key: "overdue", points: snapshot.today.overdue },
    { key: "today", points: snapshot.today.today },
    { key: "doing", points: snapshot.today.doing },
    { key: "blocked", points: snapshot.today.blocked },
    { key: "upcoming", points: snapshot.upcoming },
  ];
  // What no group above holds, such as a todo made from a chat message: "All" must show it.
  const grouped = new Set(all.flatMap((section) => section.points.map((p) => p.id)));
  const own = new Set(snapshot.lists.filter((l) => l.kind !== "shared").map((l) => l.id));
  all.push({
    key: "noDate",
    points: snapshot.points.filter(
      (p) =>
        p.parentId === undefined && p.status !== "done" && own.has(p.listId) && !grouped.has(p.id),
    ),
  });
  return all.filter((section) => section.points.length > 0);
}

/**
 * The list shown while a project pill or a search is active: open top-level
 * points of the chosen list, narrowed by the search (a point stays when it, or
 * one of its sub-tasks, matches). `expand` holds the points whose sub-tasks
 * must be shown because one of them matched.
 */
export function filteredList(
  snapshot: TodoSnapshotView,
  filter: TodoFilter,
): { points: Point[]; expand: Set<string> } {
  const scope =
    filter.listId === undefined
      ? snapshot.points
      : snapshot.points.filter((p) => p.listId === filter.listId);
  const searching = filter.search.text !== "" || filter.search.tags.length > 0;
  const { matched, expand } = searching
    ? searchPoints(scope, filter.search)
    : { matched: new Set<string>(), expand: new Set<string>() };
  const order = new Map<string, number>();
  for (const section of buildSections(snapshot)) {
    for (const p of section.points) if (!order.has(p.id)) order.set(p.id, order.size);
  }
  const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  const points = scope
    .filter((p) => p.parentId === undefined && p.status !== "done")
    .filter((p) => !searching || matched.has(p.id) || expand.has(p.id))
    .map((p, index) => ({ p, index }))
    .sort((a, b) => rank(a.p.id) - rank(b.p.id) || a.index - b.index)
    .map((entry) => entry.p);
  return { points, expand: searching ? expand : new Set<string>() };
}

/** True when a connection moves into "open" from any other state. */
export function becameOpen(previous: string | undefined, next: string): boolean {
  return next === "open" && previous !== "open";
}

export type SharedGroupKey = "open" | "done" | "stopped";

export type ListItem =
  | { kind: "label"; key: string; section: TodoSectionKey; count: number }
  | { kind: "group"; key: string; group: SharedGroupKey; count: number }
  | { kind: "row"; key: string; id: string };

/**
 * The Shared pill's list: top-level shared points, open ones first, then done, then the ones
 * whose sharing stopped. A search narrows it the way it narrows a list.
 */
export function sharedItems(
  snapshot: TodoSnapshotView,
  search: ParsedSearch,
): { items: ListItem[]; expand: Set<string> } {
  const searching = search.text !== "" || search.tags.length > 0;
  const { matched, expand } = searching
    ? searchPoints(snapshot.points, search)
    : { matched: new Set<string>(), expand: new Set<string>() };
  const keep = (p: Point) => !searching || matched.has(p.id) || expand.has(p.id);
  const groups = sharedGroups(snapshot.points, snapshot.shares);
  const items: ListItem[] = [];
  for (const group of ["open", "done", "stopped"] as const) {
    const points = groups[group].filter(keep);
    if (points.length === 0) continue;
    items.push({ kind: "group", key: `group:${group}`, group, count: points.length });
    for (const p of points) items.push({ kind: "row", key: `${group}:${p.id}`, id: p.id });
  }
  return { items, expand: searching ? expand : new Set<string>() };
}

/** The Today screen as one flat, virtualisable list: section labels and rows. */
export function listItems(
  snapshot: TodoSnapshotView,
  filter: TodoFilter,
): { items: ListItem[]; expand: Set<string> } {
  if (filterActive(filter)) {
    const { points, expand } = filteredList(snapshot, filter);
    return { items: points.map((p) => ({ kind: "row", key: p.id, id: p.id })), expand };
  }
  const items: ListItem[] = [];
  for (const section of buildSections(snapshot)) {
    items.push({
      kind: "label",
      key: `label:${section.key}`,
      section: section.key,
      count: section.points.length,
    });
    for (const p of section.points) {
      items.push({ kind: "row", key: `${section.key}:${p.id}`, id: p.id });
    }
  }
  return { items, expand: new Set<string>() };
}

/**
 * How deep a point sits, as the desktop's depthOf counts it: a top-level point
 * is 0, its sub-task 1, and so on.
 */
export function pointDepth(points: readonly Point[], id: string): number {
  const byId = new Map(points.map((p) => [p.id, p]));
  let depth = 0;
  let cursor = byId.get(id);
  while (cursor?.parentId !== undefined && depth < 16) {
    const parent = byId.get(cursor.parentId);
    if (parent === undefined) break;
    cursor = parent;
    depth += 1;
  }
  return depth;
}

/** The desktop's MAX_DEPTH: its add-sub-task input is hidden at this depth. */
export const MAX_DEPTH = 3;

/** True where the desktop shows the add-sub-task input (`depthOf < MAX_DEPTH`). */
export function canAddSubtask(points: readonly Point[], id: string): boolean {
  return pointDepth(points, id) < MAX_DEPTH;
}

export function childrenByParent(points: readonly Point[]): Map<string, Point[]> {
  const out = new Map<string, Point[]>();
  for (const p of points) {
    if (p.parentId === undefined) continue;
    const list = out.get(p.parentId);
    if (list) list.push(p);
    else out.set(p.parentId, [p]);
  }
  return out;
}

export type ListPill = { id: string | undefined; name: string };

/** The project pills after "All": one per live list. */
export function listPills(snapshot: TodoSnapshotView): ListPill[] {
  return snapshot.lists.filter((l) => !l.archived).map((l) => ({ id: l.id, name: l.name }));
}

export function listName(snapshot: TodoSnapshotView | undefined, listId: string): string {
  const found = [...(snapshot?.lists ?? []), ...(snapshot?.archivedLists ?? [])].find(
    (l) => l.id === listId,
  );
  return found?.name ?? "";
}

/** Up to `limit` points for Home: overdue, then today, then doing, then blocked. */
export function dashboardPoints(snapshot: TodoSnapshotView, limit = 3): Point[] {
  const seen = new Set<string>();
  const out: Point[] = [];
  for (const group of [
    snapshot.today.overdue,
    snapshot.today.today,
    snapshot.today.doing,
    snapshot.today.blocked,
  ]) {
    for (const p of group) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      // A point ticked offline stays in its group until the laptop reloads it.
      if (p.status === "done") continue;
      out.push(p);
    }
  }
  return out.slice(0, limit);
}

export function todosSubtitle(
  language: Language,
  counts: { openToday: number; overdue: number },
): string {
  return t(language, "todos.subtitle", { due: counts.openToday, overdue: counts.overdue });
}

// ---- rows --------------------------------------------------------------------

export type SubtaskProgress = { done: number; total: number; text: string; fraction: number };

/** "2/5" for a point's sub-tasks; undefined when it has none. */
export function subtaskProgress(children: readonly Point[]): SubtaskProgress | undefined {
  if (children.length === 0) return undefined;
  const done = children.filter((c) => c.status === "done").length;
  return {
    done,
    total: children.length,
    text: `${done}/${children.length}`,
    fraction: done / children.length,
  };
}

export type DueTone = "overdue" | "today" | "upcoming";
export type DueView = { label: string; tone: DueTone };

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function dayStart(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * A due as a short label: "Today", "Tomorrow", a weekday within the week,
 * else "9 Dec". A datetime due that is today reads as its clock time. Digits
 * stay Latin in both languages.
 */
export function dueView(
  due: string | undefined,
  now: Date,
  language: Language,
): DueView | undefined {
  if (due === undefined || due === "") return undefined;
  const match = DATE_ONLY.exec(due);
  const dateOnly = match !== null;
  const at = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date(Date.parse(due));
  if (Number.isNaN(at.getTime())) return undefined;
  const diff = Math.round((dayStart(at) - dayStart(now)) / 86_400_000);
  const overdue = dateOnly ? diff < 0 : at.getTime() < now.getTime();
  const tone: DueTone = overdue ? "overdue" : diff === 0 ? "today" : "upcoming";
  if (diff === 0) {
    if (dateOnly) return { label: t(language, "todos.dueToday"), tone };
    const p = (n: number) => String(n).padStart(2, "0");
    return { label: `${p(at.getHours())}:${p(at.getMinutes())}`, tone };
  }
  if (diff === 1) return { label: t(language, "todos.dueTomorrow"), tone };
  if (diff === -1) return { label: t(language, "todos.dueYesterday"), tone };
  if (diff >= 2 && diff <= 6) {
    return { label: t(language, "todos.weekdays").split(",")[at.getDay()] ?? "", tone };
  }
  const month = t(language, "todos.months").split(",")[at.getMonth()] ?? "";
  return { label: `${at.getDate()} ${month}`, tone };
}

/** A share badge on a row: its words and which colour family it draws in. */
export type RowBadge = { kind: ShareChip["kind"]; label: string };

export type RowModel = {
  id: string;
  title: string;
  priority: 1 | 2 | 3;
  priorityLabel: string;
  tags: string[];
  done: boolean;
  status: PointStatus;
  progress?: SubtaskProgress;
  due?: DueView;
  hasChildren: boolean;
  /** "from @owner" / "with @assignee" / waiting / stopped; none for a private point. */
  badges: RowBadge[];
};

export function rowModel(
  point: Point,
  children: readonly Point[],
  now: Date,
  language: Language,
  share?: ShareInfo,
): RowModel {
  const progress = subtaskProgress(children);
  const due = dueView(point.due, now, language);
  return {
    id: point.id,
    title: point.title,
    priority: point.priority,
    priorityLabel: `P${point.priority}`,
    tags: point.tags,
    done: point.status === "done",
    status: point.status,
    hasChildren: children.length > 0,
    badges: shareBadges(share, language),
    ...(progress ? { progress } : {}),
    ...(due ? { due } : {}),
  };
}

/** The badges of a point's row; an owner's ended share is a plain point again. */
export function shareBadges(share: ShareInfo | undefined, language: Language): RowBadge[] {
  const live = share === undefined ? undefined : shareOf({ x: share }, "x");
  return live === undefined
    ? []
    : shareChips(live).map((chip) => ({ kind: chip.kind, label: chipLabel(chip, language) }));
}

// ---- detail ------------------------------------------------------------------

export const STATUS_ORDER: readonly PointStatus[] = ["todo", "doing", "blocked", "done"];

/** The route param, which may arrive as an array or still percent-encoded. */
export function pointIdFromParam(raw: string | string[] | undefined): string | undefined {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (first === undefined || first === "") return undefined;
  try {
    return decodeURIComponent(first);
  } catch {
    return first;
  }
}

/** A comment's time: the clock time today, else "9 Dec 17:00". */
export function commentTime(at: number, now: Date, language: Language): string {
  const date = new Date(Number.isFinite(at) ? at : 0);
  const p = (n: number) => String(n).padStart(2, "0");
  const clock = `${p(date.getHours())}:${p(date.getMinutes())}`;
  if (dayStart(date) === dayStart(now)) return clock;
  const month = t(language, "todos.months").split(",")[date.getMonth()] ?? "";
  return `${date.getDate()} ${month} ${clock}`;
}

function shortId(id: string): string {
  return id.length > 10 ? `${id.slice(0, 4)}…${id.slice(-3)}` : id;
}

/** "claude · 7f3a…c21 · running". */
export function sessionLine(session: LinkedSessionView): string {
  return [session.agentId, shortId(session.sessionId), session.state].join(" · ");
}
