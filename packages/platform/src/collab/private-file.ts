import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Writes `data` to `path` so it is never observable half-written or
 * world-readable: parent dir 0700, temp file in the same dir at 0600, then
 * rename over the target. The temp file is removed if anything fails.
 */
export async function writePrivateFileAtomic(path: string, data: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await replaceAtomic(path, data, 0o600);
}

/**
 * Replaces `path` atomically with `data` at `mode` (the caller passes the file's own mode).
 * The temp file sits in the same directory, which must already exist: nothing is created
 * around the target. The temp file is removed if anything fails.
 */
export async function writeFileAtomic(path: string, data: string, mode: number): Promise<void> {
  await replaceAtomic(path, data, mode);
}

/** Exclusive temp file, written and fsynced before the rename; removed on any failure. */
async function replaceAtomic(path: string, data: string, mode: number): Promise<void> {
  const tmpPath = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  const fh = await open(tmpPath, "wx", mode);
  try {
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await chmod(tmpPath, mode);
    await rename(tmpPath, path);
  } catch (error) {
    await unlink(tmpPath).catch(() => undefined);
    throw error;
  }
}
