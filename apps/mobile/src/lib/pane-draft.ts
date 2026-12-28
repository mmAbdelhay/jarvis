// A message waiting in a terminal pane's compose box for the user to send.
const drafts = new Map<string, string>();

export function setPaneDraft(paneKey: string, text: string): void {
  drafts.set(paneKey, text);
}

export function takePaneDraft(paneKey: string): string | undefined {
  const text = drafts.get(paneKey);
  drafts.delete(paneKey);
  return text;
}
