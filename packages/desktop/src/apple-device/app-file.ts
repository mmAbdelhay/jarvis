// The iPhone and iPad app of a release: downloaded once, checked against the release's own sums,
// and kept as it came. Every signing works on a fresh copy.
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { downloadFile, downloadText } from "../update-download.js";
import { SUMS_NAME } from "../update-asset.js";
import { parseSums, verifyFile } from "../update-verify.js";
import { AppleError } from "./install.js";
import type { Run } from "./tools.js";

const RELEASES = "https://github.com/mmAbdelhay/jarvis/releases/download";

export function createAppFile(deps: {
  run: Run;
  version: string;
  folder: string;
  fetch: typeof fetch;
  /** A file built here instead of a release's, for development. */
  local?: string;
}) {
  const name = `jarvis-mobile-${deps.version}.ipa`;

  async function released(signal: AbortSignal, told: (percent: number) => void): Promise<string> {
    if (deps.local !== undefined) return deps.local;
    const file = join(deps.folder, name);
    const base = `${RELEASES}/v${deps.version}`;
    const sums = await downloadText(`${base}/${SUMS_NAME}`, deps.fetch);
    const kept = await stat(file).then(
      () => true,
      () => false,
    );
    if (sums === undefined) {
      // It was checked when it came, so a renewal works without GitHub.
      if (kept) return file;
      throw new AppleError("offline");
    }
    const expected = parseSums(sums).get(name);
    if (expected === undefined) throw new AppleError("no-app");
    if (kept && (await verifyFile(file, expected))) return file;
    await rm(deps.folder, { recursive: true, force: true });
    await mkdir(deps.folder, { recursive: true });
    const fresh = `${file}.new`;
    const got = await downloadFile({
      url: `${base}/${name}`,
      dest: fresh,
      signal,
      fetch: deps.fetch,
      onProgress: (received, total) => {
        if (total) told(Math.floor((received / total) * 100));
      },
    });
    if (!got.ok) throw new AppleError(got.reason === "http" ? "offline" : "failed");
    if (!(await verifyFile(fresh, expected))) {
      await rm(fresh, { force: true });
      throw new AppleError("failed", "The downloaded app does not match the release");
    }
    await rename(fresh, file);
    return file;
  }

  /** An unpacked copy in `work`, ready to be signed. */
  return async (work: string, signal: AbortSignal, told: (percent: number) => void) => {
    const file = await released(signal, told);
    const folder = join(work, "app");
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    const { code } = await deps.run("/usr/bin/ditto", ["-x", "-k", file, folder], { signal });
    const inside = await readdir(join(folder, "Payload")).catch((): string[] => []);
    const app = inside.find((entry) => entry.endsWith(".app"));
    if (code !== 0 || app === undefined) throw new AppleError("failed", "The app file is damaged");
    return join(folder, "Payload", app);
  };
}
