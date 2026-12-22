// What a fix-room milestone and a pending-push change say to the laptop's window and to paired
// phones, built from the services' own readable lines. Only fixed fields are copied: nothing else
// a service object carries can reach an alert, a phone push or the activity log. No Electron imports.
import type { CollabAlert } from "../collab-alert-types.js";
import type { FixPush } from "./fix-push.js";
import type { FixRoomUpdate } from "./fix-room-api.js";
import type { FixRoomAlert } from "./fix-rooms.js";

const GENERIC = "Fix room update";

export function fixRoomAlertParts(
  alert: FixRoomAlert,
  opts: { previews: boolean; projectNames: boolean },
): {
  alert: Omit<CollabAlert, "sound">;
  pushBody: string;
  activity: { kind: "pr"; title: string; body: string };
} {
  return {
    alert: {
      kind: "fix-room",
      title: "Jarvis",
      body: opts.previews ? alert.text : GENERIC,
      conv: alert.conv,
      thread: alert.thread,
      team: alert.team,
    },
    pushBody: opts.projectNames ? alert.text : GENERIC,
    activity: { kind: "pr", title: opts.previews ? alert.text : GENERIC, body: "" },
  };
}

const CODE = /^[a-z][a-z-]{0,39}$/;

/** The `fixroom:update` payload: the waiting requests, and a finished connect's outcome as a code. */
export function fixRoomUpdate(
  pending: ReturnType<FixPush["pending"]>,
  connect?: { sessionId: string; error?: string },
): FixRoomUpdate {
  if (connect === undefined) return { pending };
  return {
    pending,
    connect: {
      sessionId: connect.sessionId,
      ...(connect.error === undefined
        ? {}
        : { error: CODE.test(connect.error) ? connect.error : "start-failed" }),
    },
  };
}
