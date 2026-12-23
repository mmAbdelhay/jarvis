// The pane list "Ask agent to review" / "Change terminal" offer: every live
// pane of every Terminal tab, labelled "project — tab". Built on the laptop
// (reviews:panes) so the phone gets the same labels as the Reviews page and
// never sees a tab's directory or anything else but the key and the label.
export type ReviewsPaneOption = { paneKey: string; label: string };

type PaneTab = {
  id: string;
  kind: string;
  project: string;
  title?: string;
  customTitle?: string;
};

/** "project — name", with " · n" when a tab has more than one live pane. */
export function labelPanes(
  tabs: readonly PaneTab[],
  livePanes: (tabId: string) => readonly { paneKey: string }[],
  fallback: string,
): ReviewsPaneOption[] {
  const result: ReviewsPaneOption[] = [];
  for (const tab of tabs) {
    if (tab.kind !== "terminal") continue;
    const name = tab.customTitle || tab.title || fallback;
    const live = livePanes(tab.id);
    live.forEach((pane, index) => {
      const suffix = live.length > 1 ? ` · ${index + 1}` : "";
      result.push({ paneKey: pane.paneKey, label: `${tab.project} — ${name}${suffix}` });
    });
  }
  return result;
}
