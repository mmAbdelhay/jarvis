// Desktop alerts for collaboration (beta 5): what the core asks the desktop app to show natively
// (main.ts's desktop-alerts.ts) and to sound (the window), and the status rules behind them.
//
// The core decides *whether* and *how loudly*; the app decides *how* (an Electron Notification
// with a click target, Accept/Decline on a call, the Dock bounce) and skips a message alert for
// the conversation the user is looking at in a focused window.

export type { CollabAlert, CollabAlertKind } from "../collab-alert-types.js";
import type { CollabAlertKind } from "../collab-alert-types.js";

export type StatusNow = "available" | "away" | "busy" | "dnd" | "ooo" | "offline" | string;

/**
 * The status rules. Messages (and missed calls): Do not disturb shows nothing; Busy shows them
 * without sound and sends no phone push; anything else (Appear offline included) is normal.
 * Calls are rung by the call service (Busy rings, Do not disturb declines before this is asked).
 */
export function alertPolicy(
  kind: CollabAlertKind,
  status: StatusNow | undefined,
  soundsOn: boolean,
): { show: boolean; sound: boolean; push: boolean } {
  if (kind === "call" || kind === "call-end")
    return { show: true, sound: false, push: kind === "call" };
  if (status === "dnd") return { show: false, sound: false, push: false };
  if (status === "busy") return { show: true, sound: false, push: false };
  // A fix-room milestone shows and pushes like a message, without the message sound.
  return { show: true, sound: soundsOn && kind === "message", push: true };
}

/** The `kind` a phone push carries (its "Sound for chat messages" switch looks at it): a chat
 *  message says "chat", a call "call", anything else says nothing. A fix-room milestone is a line in a PR thread, so it says "chat" too
 *  and a tap opens that thread. */
export function pushKindOf(kind: CollabAlertKind): "chat" | "call" | undefined {
  return kind === "call" ? "call" : kind === "message" || kind === "fix-room" ? "chat" : undefined;
}

/** "Notify me when @x is online": one-time watches, fired once, dropped when the person is no
 *  longer an active contact. In memory: a restart forgets them. */
export type OnlineWatch = {
  set(login: string, on: boolean): void;
  has(login: string): boolean;
  /** Presence changed: fires (and forgets) the watched logins now online. */
  presence(map: Record<string, string>, active: (login: string) => boolean): string[];
};

export function createOnlineWatch(): OnlineWatch {
  const watched = new Set<string>();
  return {
    set(login, on) {
      const l = login.toLowerCase();
      if (on) {
        if (watched.size < 200) watched.add(l);
      } else watched.delete(l);
    },
    has: (login) => watched.has(login.toLowerCase()),
    presence(map, active) {
      const fired: string[] = [];
      for (const l of [...watched]) {
        if (!active(l)) {
          watched.delete(l);
          continue;
        }
        if (map[l] === "online") {
          watched.delete(l);
          fired.push(l);
        }
      }
      return fired;
    },
  };
}
