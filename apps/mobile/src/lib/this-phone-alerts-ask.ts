// What still keeps This phone silent: its own Linux has no laptop to push for it, so a message, a
// call or a waiting question only shows if Android lets this app notify, and keep running.
import type { PushPermission } from "./notifications";

export type AlertsAsk = "allow" | "settings" | "battery";

export function alertsAsk(
  permission: PushPermission | undefined,
  /** Jarvis's own Notifications switch (Settings). */
  switchedOn: boolean,
  /** Undefined: this phone cannot tell. */
  ignoresBattery: boolean | undefined,
): AlertsAsk | undefined {
  if (permission === undefined) return undefined;
  if (permission === "blocked") return "settings";
  if (permission !== "granted" || !switchedOn) return "allow";
  return ignoresBattery === false ? "battery" : undefined;
}
