// The "Active" list on phone Home: the live sessions, the ones waiting for
// the user first. Pure, so the ordering and the sub line are unit tested.
import type { ChangeCount, ChangeCountsView } from "./change-counts";
import type { SessionSummary } from "./dashboard-store";
import { formatSessionElapsed } from "./format";
import { type Language, t } from "./i18n";
import { PANE_PREFIX } from "./pane-attention";
import { sessionLabelOf } from "./sessions-store";

export type ActiveRow = {
  id: string;
  title: string;
  /** Its project, else the folder it runs in; empty when neither is known. */
  folder: string;
  agentId: string;
  waiting: boolean;
  /** Found by the process scan, not started by Jarvis. */
  external: boolean;
  /** What a tap opens: the session, or the terminal an agent was typed into. Absent for one
   *  outside Jarvis, which cannot be opened. */
  openId?: string;
  startedAt: number;
  counts?: ChangeCount;
};

function isLive(session: SessionSummary): boolean {
  return session.state === "starting" || session.state === "running" || session.state === "waiting";
}

function openTarget(session: SessionSummary): { openId?: string } {
  if (session.origin !== "external") return { openId: session.id };
  return session.terminalPaneKey === undefined
    ? {}
    : { openId: `${PANE_PREFIX}${session.terminalPaneKey}` };
}

/** Whether a counted agent was only found by the scan, which cannot tell working from idle. */
export function countsUnknown(sessions: readonly SessionSummary[]): boolean {
  return sessions.some((session) => session.state === "running" && session.origin === "external");
}

/** Live sessions, waiting first, then the most recently started. */
export function activeRows(
  sessions: readonly SessionSummary[],
  counts: ChangeCountsView,
): ActiveRow[] {
  return sessions
    .filter(isLive)
    .map((session) => {
      const known = Object.hasOwn(counts, session.id) ? counts[session.id] : undefined;
      return {
        id: session.id,
        title: session.summary,
        folder: sessionLabelOf(session.project, session.projectPath),
        agentId: session.agentId,
        waiting: session.state === "waiting",
        external: session.origin === "external",
        ...openTarget(session),
        startedAt: session.startedAt,
        ...(known === undefined ? {} : { counts: known }),
      };
    })
    .sort((a, b) => Number(b.waiting) - Number(a.waiting) || b.startedAt - a.startedAt);
}

/** How many agents Home's headline says are working: every running or
 *  waiting session, the ones found outside Jarvis included. */
export function workingCount(sessions: readonly SessionSummary[]): number {
  return sessions.filter((session) => session.state === "running" || session.state === "waiting")
    .length;
}

/** What the laptop's process scan says of a session before its transcript is matched
 *  (packages/desktop/src/messages.ts): the same line for every row, in the laptop's language. */
const GENERIC = new Set([
  "",
  "Running outside Jarvis",
  "Running in a Jarvis terminal",
  "قيد التشغيل خارج جارفيس",
  "قيد التشغيل في طرفية جارفيس",
]);
export const isGenericSummary = (summary: string): boolean => GENERIC.has(summary);

/** The one name of a session on every screen: its summary, or for one found by the scan and not
 *  matched yet its project or folder, else its agent. */
export function sessionTitle(row: { summary: string; label: string; agentId: string }): string {
  if (!isGenericSummary(row.summary)) return row.summary;
  return row.label !== "" ? row.label : row.agentId;
}

export const activeTitle = (row: ActiveRow): string =>
  sessionTitle({ summary: row.title, label: row.folder, agentId: row.agentId });

/** "project · agent · waiting" or "project · agent · running 14m"; an
 *  row titled by its project does not say it twice. */
export function activeSubtitle(language: Language, row: ActiveRow, now: number): string {
  const status = row.external
    ? t(language, row.openId === undefined ? "sessions.external" : "sessions.inJarvisTerminal")
    : row.waiting
      ? t(language, "home.waiting")
      : t(language, "home.running", { time: formatSessionElapsed(now - row.startedAt) });
  return [isGenericSummary(row.title) ? null : row.folder, row.agentId, status]
    .filter((part): part is string => part !== null && part !== "")
    .join(" · ");
}
