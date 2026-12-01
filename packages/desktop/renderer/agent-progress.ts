// How far each agent running in a terminal pane of this window is through its
// to-do list: agent-chat.ts publishes it per pane, and the running pill
// (app.ts) reads it for its tip. Counts only, never the items' text.

export type AgentProgress = {
  /** The transcript's session id. */
  sessionId: string;
  done: number;
  total: number;
};

const byPane = new Map<string, AgentProgress>();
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

/** A pane's progress, or undefined when it has no agent or no to-do list. */
export function setAgentProgress(paneKey: string, progress: AgentProgress | undefined): void {
  const before = byPane.get(paneKey);
  if (progress === undefined) {
    if (!byPane.delete(paneKey)) return;
  } else {
    if (
      before !== undefined &&
      before.sessionId === progress.sessionId &&
      before.done === progress.done &&
      before.total === progress.total
    ) {
      return;
    }
    byPane.set(paneKey, { ...progress });
  }
  changed();
}

/** Called whenever any pane's progress changes; returns the unsubscribe. */
export function onAgentProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The progress of a session: by the terminal pane it runs in, else by its id. */
export function progressForSession(session: {
  id: string;
  terminalPaneKey?: string | undefined;
}): AgentProgress | undefined {
  if (session.terminalPaneKey !== undefined) {
    const found = byPane.get(session.terminalPaneKey);
    if (found !== undefined) return found;
  }
  for (const progress of byPane.values()) {
    if (progress.sessionId === session.id) return progress;
  }
  return undefined;
}

/** For tests: forget every pane. */
export function clearAgentProgress(): void {
  if (byPane.size === 0) return;
  byPane.clear();
  changed();
}
