// The phone's bottom tabs, in order, kept out of app/(tabs)/_layout.tsx so the list is
// unit testable. People (Phone-People.dc.html) sits next to the Dashboard.

import type { IconName } from "./icon-paths";

export const TAB_NAMES = [
  "dashboard",
  "people",
  "voice",
  "tracker",
  "workspace",
  // Not on the bar: Workspace leads to it, and links to /sessions keep working.
  "sessions",
] as const;

export type TabName = (typeof TAB_NAMES)[number];

/** The phone bar's order (beta 6): two tabs, the Talk button (voice), two tabs — the mic in
 *  the exact middle. Changes is a section of Workspace, not a slot. */
export const PHONE_BAR_ORDER: readonly TabName[] = [
  "dashboard",
  "people",
  "voice",
  "tracker",
  "workspace",
];

/** Each tab's icon (icon-paths.ts), as PhoneTabBar draws it. */
export const TAB_ICONS: Record<TabName, IconName> = {
  dashboard: "home",
  people: "people",
  sessions: "sessions",
  voice: "mic",
  tracker: "track",
  workspace: "workspace",
};

/** The tab badge: hidden at zero, capped so it fits the pill. */
export function tabBadge(count: number): string | undefined {
  if (!Number.isFinite(count) || count <= 0) return undefined;
  return count > 99 ? "99+" : String(Math.floor(count));
}

/** Where /changes leads on a phone: Workspace's Changes section, keeping the session. */
export function changesRedirect(sessionId: string | undefined): {
  pathname: "/workspace";
  params: { section: "changes"; session?: string };
} {
  return {
    pathname: "/workspace",
    params:
      sessionId === undefined ? { section: "changes" } : { section: "changes", session: sessionId },
  };
}
