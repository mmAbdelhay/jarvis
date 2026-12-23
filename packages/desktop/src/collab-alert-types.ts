// The shape of a collaboration alert, shared by the core (core/collab-alerts.ts) and the
// desktop app (main.ts). Kept outside core/ so main.ts reaches the core only through CoreClient.

export type CollabAlertKind =
  | "message"
  | "call"
  | "call-end"
  | "missed-call"
  | "online"
  | "other"
  | "fix-room";

export type CollabAlert = {
  kind: CollabAlertKind;
  title: string;
  body: string;
  /** The conversation a click opens (messages). */
  conv?: string;
  /** A reply's thread: a click opens that thread's panel in `conv`. */
  thread?: string;
  /** The contact a click opens (missed calls, "is online"), or the caller. */
  login?: string;
  /** The fix room a click opens (with `conv` and `thread`: its PR thread). */
  team?: string;
  /** The call (incoming call, its end). */
  call?: string;
  /** The window plays the message sound (never for calls: the call window rings). */
  sound: boolean;
};
