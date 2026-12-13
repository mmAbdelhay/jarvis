// The phone's copy of core's searchPoints (packages/core/src/todos/search.ts).
// The app imports `@jarvis/core` type-only, so the logic is mirrored here;
// todo-search.test.ts runs both against the same fixtures and compares the
// function bodies, so the two cannot drift. Keep the bodies identical.
import type { Point } from "@jarvis/core";

export type PointSearch = { text?: string; tags?: string[] };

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
