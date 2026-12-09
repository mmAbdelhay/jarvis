// Do Not Disturb is one setting shown in two places (the top bar's status and Settings →
// Collaboration). Whichever changes it announces the new state on `document`.
export const DND_EVENT = "jarvis:dnd";

export function announceDnd(on: boolean): void {
  document.dispatchEvent(new CustomEvent(DND_EVENT, { detail: on }));
}
