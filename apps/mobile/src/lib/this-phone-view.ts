// What the This phone screen and the switcher's row say, apart from the layout.

import { ltr } from "./bidi";
import type { MessageKey } from "./i18n";
import type { PackName } from "./jarvis-phone";
import type { ThisPhoneState } from "./this-phone-controller";

export function statusKey(state: ThisPhoneState): MessageKey {
  const { linux, busy } = state;
  if (linux.status === "installing" && linux.pack !== undefined)
    return "thisPhone.state.addingPack";
  if (linux.status === "installing" || busy === "installing") return "thisPhone.state.installing";
  if (busy !== undefined) return `thisPhone.busy.${busy}`;
  switch (linux.status) {
    case "unsupported":
    case "not-installed":
      return "thisPhone.state.notInstalled";
    case "stopped":
      if (!state.paired) return "thisPhone.state.notSetUp";
      return linux.saved === true ? "thisPhone.state.saved" : "thisPhone.state.stopped";
    case "starting":
      return "thisPhone.state.starting";
    case "running":
      return "thisPhone.state.running";
    case "failed":
      return "thisPhone.state.failed";
  }
}

/**
 * Why This phone does not answer yet, when its own Linux is the reason: "Reconnecting" says
 * nothing about an install or a start under way. Undefined once Linux runs.
 */
export function linuxWaitKey(state: ThisPhoneState | undefined): MessageKey | undefined {
  if (state === undefined || !state.loaded) return undefined;
  if (state.busy === undefined && state.linux.status === "running") return undefined;
  if (state.busy === undefined && state.linux.status === "stopped") {
    return state.linux.saved === true ? "thisPhone.banner.saved" : "thisPhone.banner.stopped";
  }
  return statusKey(state);
}

export function primaryAction(
  state: ThisPhoneState,
): "install" | "continue" | "start" | "stop" | undefined {
  const { linux, busy, paired } = state;
  if (busy !== undefined || linux.status === "installing") return undefined;
  if (linux.status === "unsupported") return undefined;
  if (linux.status === "not-installed") return "install";
  if (!paired) return "continue";
  return linux.status === "running" || linux.status === "starting" ? "stop" : "start";
}

export function gigabytes(kb: number | undefined): string {
  if (kb === undefined) return "—";
  return ltr(
    kb >= 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GB` : `${Math.round(kb / 1024)} MB`,
  );
}

export type PackState = "installed" | "broken" | "adding" | "missing" | "available";

/** "missing": chosen before, and not in this image (a new one brings none). */
export function packState(state: ThisPhoneState, name: PackName): PackState {
  if (state.linux.status === "installing" && state.linux.pack === name) return "adding";
  if (state.packs.broken.includes(name)) return "broken";
  if (state.packs.installed.includes(name)) return "installed";
  return state.chosen.includes(name) ? "missing" : "available";
}

const SERVICES: Record<string, { title: string; use: MessageKey }> = {
  mysql: { title: "MySQL", use: "thisPhone.service.database" },
  mariadb: { title: "MariaDB", use: "thisPhone.service.database" },
  redis: { title: "Redis", use: "thisPhone.service.cache" },
  meilisearch: { title: "Meilisearch", use: "thisPhone.service.search" },
  mailpit: { title: "Mailpit", use: "thisPhone.service.mail" },
};

/** A service's proper name and what it is for; one this app does not know keeps its own. */
export function serviceLabel(name: string): { title: string; use?: MessageKey } {
  return Object.hasOwn(SERVICES, name)
    ? (SERVICES[name] as { title: string; use: MessageKey })
    : { title: name };
}
