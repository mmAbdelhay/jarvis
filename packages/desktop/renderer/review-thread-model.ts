// The shape of a PR's thread for display: replies nested under the comment
// they answer, inline threads grouped by file, everything else in the
// conversation. Pure data in, pure data out: no DOM here.
import type { QueuedComment, ReviewThreadInfo } from "@jarvis/core";

export type ThreadNode = {
  entry: QueuedComment;
  replies: QueuedComment[];
  resolved: boolean;
  outdated: boolean;
  threadId?: string;
};

export type ThreadModel = {
  conversation: ThreadNode[];
  files: { path: string; threads: ThreadNode[] }[];
};

const byTime = (a: QueuedComment, b: QueuedComment): number =>
  a.comment.createdAt - b.comment.createdAt || a.comment.id.localeCompare(b.comment.id);

export function buildThreadModel(
  comments: readonly QueuedComment[],
  threads?: readonly ReviewThreadInfo[],
): ThreadModel {
  const byId = new Map(comments.map((entry) => [entry.comment.id, entry]));
  /** The top-level comment a reply hangs under (a reply to a reply goes to the root). */
  const rootOf = (entry: QueuedComment): string | undefined => {
    let at = entry;
    const seen = new Set<string>([at.comment.id]);
    while (at.comment.inReplyTo !== undefined) {
      const parent = byId.get(at.comment.inReplyTo);
      if (parent === undefined || seen.has(parent.comment.id)) break;
      if (parent.comment.inReplyTo === undefined) return parent.comment.id;
      seen.add(parent.comment.id);
      at = parent;
    }
    return undefined;
  };

  const repliesOf = new Map<string, QueuedComment[]>();
  const tops: QueuedComment[] = [];
  for (const entry of comments) {
    const root = rootOf(entry);
    if (root === undefined) {
      tops.push(entry);
      continue;
    }
    const list = repliesOf.get(root) ?? [];
    list.push(entry);
    repliesOf.set(root, list);
  }

  const nodeOf = (entry: QueuedComment): ThreadNode => {
    const info = threads?.find((t) => t.rootCommentId === entry.comment.id);
    return {
      entry,
      replies: (repliesOf.get(entry.comment.id) ?? []).sort(byTime),
      resolved: info?.resolved === true,
      outdated: info === undefined ? entry.comment.line === undefined : info.outdated,
      ...(info === undefined ? {} : { threadId: info.id }),
    };
  };

  const conversation: ThreadNode[] = [];
  const byPath = new Map<string, ThreadNode[]>();
  for (const entry of [...tops].sort(byTime)) {
    const { comment } = entry;
    if (comment.kind !== "review-inline" || comment.path === undefined) {
      conversation.push(nodeOf(entry));
      continue;
    }
    const list = byPath.get(comment.path) ?? [];
    list.push(nodeOf(entry));
    byPath.set(comment.path, list);
  }
  const files = [...byPath].map(([path, list]) => ({ path, threads: list }));
  // Tops were visited oldest first, so each file's first thread is its oldest.
  files.sort(
    (a, b) =>
      (a.threads[0]?.entry.comment.createdAt ?? 0) - (b.threads[0]?.entry.comment.createdAt ?? 0),
  );
  return { conversation, files };
}
