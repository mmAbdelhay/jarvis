// How far each agent running in a terminal pane of this window is through its
// to-do list: agent-chat.ts publishes it per pane, and the running pill
// (app.ts) reads it for its tip. Counts only, never the items' text.
//
// A pane that is not on screen reads its agent only when asked, so each entry
// carries when it was last read: the pill asks every pane to read again as
// it is hovered (refreshAgentProgress), and an entry older than STALE_MS is
// left out rather than shown with an old count.

export type AgentProgress = {
  /** The transcript's session id. */
  sessionId: string;
  done: number;
  total: number;
};

/** After this long without a read, a pane's count is not shown. */
export const STALE_MS = 30_000;

type Entry = AgentProgress & { at: number };

const byPane = new Map<string, Entry>();
const sources = new Map<string, () => void>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A listener's failure is its own.
    }
  }
}

/** A pane's progress, or undefined when it has no agent or no to-do list.
 *  Every call counts as a fresh read, even when the counts are unchanged. */
export function setAgentProgress(paneKey: string, progress: AgentProgress | undefined): void {
  const before = byPane.get(paneKey);
  if (progress === undefined) {
    if (!byPane.delete(paneKey)) return;
    changed();
    return;
  }
  const at = Date.now();
  byPane.set(paneKey, { ...progress, at });
  // A stale entry was left out of the pill: read again, it is news even
  // with the same counts.
  if (
    before !== undefined &&
    at - before.at <= STALE_MS &&
    before.sessionId === progress.sessionId &&
    before.done === progress.done &&
    before.total === progress.total
  ) {
    return;
  }
  changed();
}

/** How a pane reads its agent again, quietly; removed with the returned call. */
export function registerProgressSource(paneKey: string, refresh: () => void): () => void {
  sources.set(paneKey, refresh);
  return () => {
    if (sources.get(paneKey) === refresh) sources.delete(paneKey);
  };
}

/** Asks every pane to read its agent again; answers arrive as changes. */
export function refreshAgentProgress(): void {
  for (const refresh of [...sources.values()]) {
    try {
      refresh();
    } catch {
      // That pane keeps what it had.
    }
  }
}

/** Called whenever any pane's progress changes; returns the unsubscribe. */
export function onAgentProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function fresh(entry: Entry | undefined): AgentProgress | undefined {
  if (entry === undefined || Date.now() - entry.at > STALE_MS) return undefined;
  return { sessionId: entry.sessionId, done: entry.done, total: entry.total };
}

/** The progress of a session, by the terminal pane it runs in, else by its
 *  id; undefined when unknown or not read in the last STALE_MS. */
export function progressForSession(session: {
  id: string;
  terminalPaneKey?: string | undefined;
}): AgentProgress | undefined {
  if (session.terminalPaneKey !== undefined) {
    const found = fresh(byPane.get(session.terminalPaneKey));
    if (found !== undefined) return found;
  }
  for (const entry of byPane.values()) {
    if (entry.sessionId === session.id) return fresh(entry);
  }
  return undefined;
}

/** For tests: forget every pane and source. */
export function clearAgentProgress(): void {
  sources.clear();
  if (byPane.size === 0) return;
  byPane.clear();
  changed();
}
