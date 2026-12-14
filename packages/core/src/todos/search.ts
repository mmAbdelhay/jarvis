import type { Point } from "./types.js";

export type PointSearch = { text?: string; tags?: string[] };

/**
 * Filters points by free text and tags.
 * - `text`: trimmed, case-insensitive substring of the title, the notes or
 *   any tag (with or without a leading "+"). Empty matches all.
 * - `tags`: the point must carry all of them.
 * `expand` holds every ancestor of a matched point, so a view can open the
 * path down to it. An ancestor is only in `matched` if it matches itself,
 * and a matched parent does not match its sub-tasks.
 *
 * Mirrored by packages/desktop/src/todo-search.ts for the renderer (which
 * cannot import core values); todo-search.test.ts keeps the two equal.
 */
export function searchPoints(
  points: readonly Point[],
  query: PointSearch,
): { matched: Set<string>; expand: Set<string> } {
  const text = (query.text ?? "").trim().toLocaleLowerCase("en");
  const bare = text.startsWith("+") ? text.slice(1) : text;
  const need = (query.tags ?? []).map((t) =>
    (t.startsWith("+") ? t.slice(1) : t).toLocaleLowerCase("en"),
  );
  const byId = new Map(points.map((p) => [p.id, p]));
  const matched = new Set<string>();
  const expand = new Set<string>();
  for (const p of points) {
    if (!need.every((t) => p.tags.includes(t))) continue;
    if (text !== "") {
      const hit =
        p.title.toLocaleLowerCase("en").includes(text) ||
        (p.notes ?? "").toLocaleLowerCase("en").includes(text) ||
        p.tags.some((t) => t.includes(bare));
      if (!hit) continue;
    }
    matched.add(p.id);
    let cursor = p.parentId === undefined ? undefined : byId.get(p.parentId);
    while (cursor && !expand.has(cursor.id)) {
      expand.add(cursor.id);
      cursor = cursor.parentId === undefined ? undefined : byId.get(cursor.parentId);
    }
  }
  return { matched, expand };
}
