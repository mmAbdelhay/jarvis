// The test build's way to install an image or a pack from a file, so a device test can drive it
// over adb with no file picker. Only app.config.ts's JARVIS_AO_TEST build passes links on to here.

import { type ImageSpec, type PackName, imageFields, isPackName } from "./jarvis-phone";

const PREFIX = "jarvis-ao://this-phone-install?";

/** The test app's own external files folder, under both names Android gives it. Only adb and the
 *  app can write there, so no other app on the phone can put a file in the link's reach. */
const FOLDERS = ["/sdcard", "/storage/emulated/0"].map(
  (root) => `${root}/Android/data/dev.jarvis.mobile.ao/files/`,
);

export type DevInstall = { pack?: PackName; image: ImageSpec };

export function parseDevInstall(link: string): DevInstall | undefined {
  if (!link.startsWith(PREFIX)) return undefined;
  const query = new Map<string, string>();
  for (const pair of link.slice(PREFIX.length).split("&")) {
    const at = pair.indexOf("=");
    if (at < 1) continue;
    try {
      query.set(pair.slice(0, at), decodeURIComponent(pair.slice(at + 1)));
    } catch {
      return undefined;
    }
  }
  const source = query.get("path");
  const pack = query.get("pack");
  const fields = imageFields(Object.fromEntries(query));
  if (fields === undefined || source === undefined) return undefined;
  if (!FOLDERS.some((folder) => source.startsWith(folder))) return undefined;
  if (source.split("/").includes("..")) return undefined;
  const image = { ...fields, source };
  if (pack === undefined) return { image };
  return isPackName(pack) ? { pack, image } : undefined;
}

let pending: DevInstall | undefined;
const listeners = new Set<() => void>();

export function stashDevInstall(link: string): boolean {
  const install = parseDevInstall(link);
  if (install === undefined) return false;
  pending = install;
  for (const listener of [...listeners]) listener();
  return true;
}

export function takeDevInstall(): DevInstall | undefined {
  const install = pending;
  pending = undefined;
  return install;
}

export function subscribeDevInstall(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
