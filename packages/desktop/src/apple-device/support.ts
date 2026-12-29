// Xcode's copy of what an iPhone's or iPad's iOS is made of. Without it the debugger reads all of
// that from the device itself, a small piece at a time, and does not finish while the app waits
// (wake.ts). It is some gigabytes, once for every iOS version of a device, and Xcode only makes it
// by itself while its window is open.
import { access, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ReachedDevice, Run } from "./tools.js";

const PREPARE_MS = 90 * 60_000;

type Kept = Pick<ReachedDevice, "productType" | "os" | "build">;

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

export function createAppleSupport(deps: { run: Run; home: string }) {
  /** One at a time for each: a second question waits for the first. */
  const running = new Map<string, Promise<boolean>>();
  /** Xcode said it is done, whatever it calls the folder. */
  const done = new Set<string>();
  /** Xcode could not. The debugger gets one try without, then Xcode is asked again. */
  const failed = new Set<string>();

  const nameOf = ({ productType, os, build }: Kept) => `${productType} ${os} (${build})`;

  async function ready(device: Kept): Promise<boolean> {
    const name = nameOf(device);
    // Nothing to ask Xcode for.
    if (device.productType === "" || device.os === "" || done.has(name)) return true;
    if (running.has(name)) return false;
    if (failed.delete(name)) return true;
    const folder = join(deps.home, "Library/Developer/Xcode/iOS DeviceSupport", name);
    const inside = await readdir(folder).catch((): string[] => []);
    return inside.some((file) => !file.startsWith(".")) && !(await exists(join(folder, ".tmp")));
  }

  function prepare(device: Kept, signal: AbortSignal): Promise<boolean> {
    const name = nameOf(device);
    const already = running.get(name);
    if (already !== undefined) return already;
    const args = ["xcodebuild", "-prepareDeviceSupport", "-platform", "iOS"];
    const which = ["-osVersion", device.os, "-modelCode", device.productType];
    const work = deps
      .run("/usr/bin/xcrun", [...args, ...which], { cwd: deps.home, signal, ms: PREPARE_MS })
      .then(
        ({ code }) => code === 0,
        () => false,
      )
      .then((ok) => {
        (ok ? done : failed).add(name);
        return ok;
      })
      .finally(() => running.delete(name));
    running.set(name, work);
    return work;
  }

  return { ready, prepare, preparing: (device: Kept) => running.has(nameOf(device)) };
}
