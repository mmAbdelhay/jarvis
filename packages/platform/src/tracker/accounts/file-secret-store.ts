import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, rename, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { SecretStore } from "./secret-store.js";

/** Plain values by key. The file's 0600 mode (and the profile ACL on Windows) keeps them private. */
type Secrets = Record<string, string>;

interface SecretFile {
  v: 1;
  secrets: Secrets;
}

export type RenameFile = (from: string, to: string) => Promise<void>;

export interface FileSecretStoreOptions {
  /** The host OS, from the entry point. On a POSIX platform a file readable by others is tightened to 0600. */
  platform?: NodeJS.Platform;
  /** How long a write waits for another process's lock before failing. */
  lockTimeoutMilliseconds?: number;
  /** For tests: the rename that puts the new file in place. */
  rename?: RenameFile;
}

export const DEFAULT_LOCK_TIMEOUT_MILLISECONDS = 5_000;

/** A lock older than this was left by a process that died mid-write. */
export const STALE_LOCK_MILLISECONDS = 30_000;

const RENAME_ATTEMPTS = 5;

const errorCode = (error: unknown): unknown =>
  error instanceof Error && "code" in error ? error.code : undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What the file holds. `corrupt` is a file we can move aside; `foreign` is another version's, left alone. */
type ReadOutcome =
  | { kind: "ok"; secrets: Secrets }
  | { kind: "corrupt"; message: string }
  | { kind: "foreign"; message: string };

// After the lstat check, O_NOFOLLOW (POSIX only) also refuses a link swapped in before the open.
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/**
 * Keeps secrets in one JSON file `{ v: 1, secrets }`, written atomically at mode 0600 in a 0700
 * directory. The file is read on each call, never at creation; a missing file is empty. Values
 * never appear in errors. Writes hold `<path>.lock` so stores in other processes can't lose them.
 */
export const createFileSecretStore = (
  path: string,
  options: FileSecretStoreOptions = {},
): SecretStore => {
  const lockPath = `${path}.lock`;
  const renameFile = options.rename ?? rename;
  const lockTimeout = options.lockTimeoutMilliseconds ?? DEFAULT_LOCK_TIMEOUT_MILLISECONDS;
  const tightensMode = options.platform !== undefined && options.platform !== "win32";
  const symlinkError = () =>
    new Error(`${path} is a symbolic link; refusing to read or write secrets through it.`);

  // Writes in this process run one at a time; the lock file covers other processes.
  let queue: Promise<unknown> = Promise.resolve();
  const serialized = <Result>(work: () => Promise<Result>): Promise<Result> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  /** Takes the lock. Without `create`, a missing directory means no file: returns false, no lock taken. */
  const acquireLock = async (create: boolean): Promise<boolean> => {
    if (create) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    }
    const deadline = Date.now() + lockTimeout;
    let wait = 10;
    for (;;) {
      try {
        const handle = await open(lockPath, "wx", 0o600);
        await handle.close();
        return true;
      } catch (error) {
        if (!create && errorCode(error) === "ENOENT") {
          return false;
        }
        if (errorCode(error) !== "EEXIST") {
          throw error;
        }
      }
      const age = await stat(lockPath).then(
        (stats) => Date.now() - stats.mtimeMs,
        () => undefined,
      );
      if (age === undefined) {
        // Released between our open and stat: try again at once.
        continue;
      }
      if (age > STALE_LOCK_MILLISECONDS) {
        await unlink(lockPath).catch(() => undefined);
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for another process to finish writing ${path}.`);
      }
      await delay(Math.min(wait, Math.max(deadline - Date.now(), 1)));
      wait = Math.min(wait * 2, 200);
    }
  };

  const locked = (work: () => Promise<void>, create: boolean): Promise<void> =>
    serialized(async () => {
      if (!(await acquireLock(create))) {
        return;
      }
      try {
        return await work();
      } finally {
        await unlink(lockPath).catch(() => undefined);
      }
    });

  const readFileText = async (): Promise<string | undefined> => {
    try {
      if ((await lstat(path)).isSymbolicLink()) {
        throw symlinkError();
      }
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return undefined;
      }
      throw error;
    }
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(path, READ_FLAGS);
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT") {
        return undefined;
      }
      // ELOOP: O_NOFOLLOW met a symlink.
      if (code === "ELOOP") {
        throw symlinkError();
      }
      throw error;
    }
    try {
      const stats = await handle.stat();
      if (tightensMode && (stats.mode & 0o077) !== 0) {
        await handle.chmod(0o600);
      }
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  };

  const readOutcome = async (): Promise<ReadOutcome> => {
    const text = await readFileText();
    if (text === undefined) {
      return { kind: "ok", secrets: {} };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { kind: "corrupt", message: `${path} is not valid JSON.` };
    }
    const shapeMessage = `${path} doesn't have the expected shape.`;
    if (isRecord(parsed) && typeof parsed.v === "number" && parsed.v !== 1) {
      return { kind: "foreign", message: shapeMessage };
    }
    if (
      !isRecord(parsed) ||
      parsed.v !== 1 ||
      !isRecord(parsed.secrets) ||
      !Object.values(parsed.secrets).every((value) => typeof value === "string")
    ) {
      return { kind: "corrupt", message: shapeMessage };
    }
    return { kind: "ok", secrets: parsed.secrets as Secrets };
  };

  const readSecrets = async (): Promise<Secrets> => {
    const outcome = await readOutcome();
    if (outcome.kind !== "ok") {
      throw new Error(outcome.message);
    }
    return outcome.secrets;
  };

  // Windows reports a file another process has open (antivirus, indexer) as EPERM or EBUSY.
  const renameWithRetry = async (from: string, to: string): Promise<void> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await renameFile(from, to);
        return;
      } catch (error) {
        const code = errorCode(error);
        if ((code !== "EPERM" && code !== "EBUSY") || attempt >= RENAME_ATTEMPTS) {
          throw error;
        }
        await delay(10 * 2 ** attempt);
      }
    }
  };

  // Same steps as writePrivateFileAtomic, with the retrying rename.
  const writeSecrets = async (secrets: Secrets): Promise<void> => {
    const file: SecretFile = { v: 1, secrets };
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temporaryPath = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    const handle = await open(temporaryPath, "wx", 0o600);
    try {
      try {
        await handle.writeFile(`${JSON.stringify(file, null, 2)}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await chmod(temporaryPath, 0o600);
      await renameWithRetry(temporaryPath, path);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  };

  return {
    get: async (key) => {
      const secrets = await readSecrets();
      return Object.hasOwn(secrets, key) ? secrets[key] : undefined;
    },
    set: (key, value) =>
      locked(async () => {
        const outcome = await readOutcome();
        if (outcome.kind === "foreign") {
          throw new Error(outcome.message);
        }
        if (outcome.kind === "corrupt") {
          // Keep the unreadable file for the user to inspect, and start over.
          await renameWithRetry(path, `${path}.corrupt-${Date.now()}`);
        }
        const secrets = outcome.kind === "ok" ? outcome.secrets : {};
        // A computed key defines an own property, even for a name like `__proto__`.
        await writeSecrets({ ...secrets, [key]: value });
      }, true),
    delete: (key) =>
      locked(async () => {
        const secrets = await readSecrets();
        if (!Object.hasOwn(secrets, key)) {
          return;
        }
        await writeSecrets(
          Object.fromEntries(Object.entries(secrets).filter(([name]) => name !== key)),
        );
      }, false),
  };
};
