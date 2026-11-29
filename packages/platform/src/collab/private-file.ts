import { randomBytes } from "node:crypto";
import { chmod, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Writes `data` to `path` so it is never observable half-written or
 * world-readable: parent dir 0700, temp file in the same dir at 0600, then
 * rename over the target. The temp file is removed if anything fails.
 */
export async function writePrivateFileAtomic(path: string, data: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmpPath = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmpPath, data, { mode: 0o600 });
  try {
    await chmod(tmpPath, 0o600);
    await rename(tmpPath, path);
  } catch (error) {
    await unlink(tmpPath).catch(() => undefined);
    throw error;
  }
}

/**
 * Replaces `path` atomically with `data` at `mode` (the caller passes the file's own mode).
 * The temp file sits in the same directory, which must already exist: nothing is created
 * around the target. The temp file is removed if anything fails.
 */
export async function writeFileAtomic(path: string, data: string, mode: number): Promise<void> {
  const tmpPath = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmpPath, data, { mode, flag: "wx" });
  try {
    await chmod(tmpPath, mode);
    await rename(tmpPath, path);
  } catch (error) {
    await unlink(tmpPath).catch(() => undefined);
    throw error;
  }
}
