// Whether connected mode runs its notifier and its "Jarvis is connected" foreground service.
// Both need a real paired machine: the first-launch welcome can switch notifications on before
// anything is paired, and then there is nothing to be connected to.
import type { NotifySink } from "./connected-notifier";
import type { MachineId } from "./machine-index";

export function connectedModeGate(input: {
  phase: string;
  connected: boolean | undefined;
  /** Phone push (the laptop's Firebase) is carrying notifications for a closed app. */
  push: boolean;
  machineId: MachineId | null;
  keepConnected: boolean;
  platform: string;
}): { on: boolean; service: boolean; notify: "always" | "foreground" } {
  const on =
    input.phase === "on" && input.machineId !== null && (input.connected === true || input.push);
  return {
    on,
    service: on && input.keepConnected && input.platform === "android",
    // With push, a background message arrives as a push; the local notifier would duplicate it.
    notify: input.push ? "foreground" : "always",
  };
}

/** Whether the boot receiver should post "Jarvis is not connected" after a restart: only in
 *  connected mode with the service wanted. With push active FCM wakes the app, so no note. */
export function bootPolicy(input: { service: boolean; push: boolean }): boolean {
  return input.service && !input.push;
}

/** The flags the native push service reads: `live` is the owner laptop's feed being on screen
 *  and the socket up, so a push for laptop A still posts while the user views laptop B or A's
 *  socket is down. The conversation is only named when it is the one on screen. */
export function appStateFlags(
  active: boolean,
  socketOpen: boolean,
  isOwner: boolean,
  pathname: string,
  conv: string | undefined,
): [boolean, string | null] {
  const live = active && socketOpen && isOwner;
  if (!live) return [false, null];
  const viewing = pathname === "/chat" || pathname === "/thread";
  return [true, viewing && conv !== undefined ? conv : null];
}

/** Wraps a sink so nothing is posted while the app is in the background; withdrawing a
 *  notification always passes. */
export function foregroundSink(inner: NotifySink, isActive: () => boolean): NotifySink {
  return {
    show: (note) => (isActive() ? inner.show(note) : Promise.resolve()),
    showCall: (note) => (isActive() ? inner.showCall(note) : Promise.resolve()),
    cancel: (id) => inner.cancel(id),
    cancelCall: (id) => inner.cancelCall(id),
  };
}
