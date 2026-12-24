import { randomBytes } from "node:crypto";
import * as realFs from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { REVIEW_PRUNE_AFTER_MS, reviewCommentKey, TRUSTED_ASSOCIATIONS } from "@jarvis/core";
import type {
  PrKey,
  QueuedComment,
  ReviewComment,
  ReviewCommentWrite,
  ReviewInstruction,
  ReviewsStore,
} from "@jarvis/core";

/** The port plus `requeue`, which the controller adds to `ReviewsStore`. */
export type ReviewStore = ReviewsStore & {
  /** Moves a `history` entry (by reviewCommentKey) to `queued`. Resolves
   *  false, writing nothing, for any other state or an unknown key. */
  requeue(key: string): Promise<boolean>;
};

type Cursor = { etag?: string; since: number };

type FileShape = {
  v: 1;
  cursors: Record<PrKey, Cursor>;
  seeded: Record<string, number>;
  comments: Record<string, QueuedComment>;
  manualLinks: Record<PrKey, string | null>;
  paused: string[];
  notified: string[];
  /** Absent in files written before instructions were kept: read as none. */
  instructions?: ReviewInstruction[];
  /** When each PR was last in a listing; absent in older files. */
  lastSeen?: Record<PrKey, number>;
};

/** The file's shape in memory: `notified` is a Set (a sorted array on disk). */
type State = Omit<FileShape, "notified" | "lastSeen"> & {
  notified: Set<string>;
  lastSeen: Record<PrKey, number>;
};

type Stamp = { mtimeMs: number; size: number };

export type ReviewStoreFs = Pick<
  typeof import("node:fs/promises"),
  "readFile" | "writeFile" | "rename" | "rm" | "mkdir" | "stat" | "chmod"
>;

/** `markSeen` skips a PR already seen within this long, so a poll every minute
 *  is not a file write every minute (the prune window is days). */
const SEEN_GRANULARITY_MS = 3_600_000;
const REPO_PREFIX = "repo:";

function emptyFile(): FileShape {
  return {
    v: 1,
    cursors: {},
    seeded: {},
    comments: {},
    manualLinks: {},
    paused: [],
    notified: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isCursor(value: unknown): value is Cursor {
  return (
    isRecord(value) &&
    typeof value.since === "number" &&
    (value.etag === undefined || typeof value.etag === "string")
  );
}

const KINDS = new Set(["issue", "review-inline", "review-body"]);
const STATES = new Set(["queued", "delivered", "own", "history"]);

function isComment(value: unknown): value is ReviewComment {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.kind === "string" &&
    KINDS.has(value.kind) &&
    typeof value.author === "string" &&
    typeof value.isBot === "boolean" &&
    typeof value.body === "string" &&
    typeof value.createdAt === "number"
  );
}

function isQueuedComment(value: unknown): value is QueuedComment {
  return (
    isRecord(value) &&
    typeof value.prKey === "string" &&
    typeof value.state === "string" &&
    STATES.has(value.state) &&
    isComment(value.comment) &&
    (value.held === undefined || value.held === true) &&
    (value.deliveredTo === undefined || typeof value.deliveredTo === "string") &&
    (value.deliveredAt === undefined || typeof value.deliveredAt === "number")
  );
}

// Every entry is checked, not just the wrapper: one malformed entry is
// treated as the whole file being corrupt (moved aside, start empty). Unknown
// fields are ignored, and `lastSeen` / `instructions` are filtered on read.
function isFileShape(value: unknown): value is FileShape {
  if (!isRecord(value) || value.v !== 1) return false;
  return (
    isRecord(value.cursors) &&
    Object.values(value.cursors).every(isCursor) &&
    isRecord(value.seeded) &&
    Object.values(value.seeded).every((at) => typeof at === "number") &&
    isRecord(value.comments) &&
    Object.values(value.comments).every(isQueuedComment) &&
    isRecord(value.manualLinks) &&
    Object.values(value.manualLinks).every((link) => link === null || typeof link === "string") &&
    isStringArray(value.paused) &&
    isStringArray(value.notified) &&
    // Entries are filtered on read: one bad instruction must not cost the file.
    (value.instructions === undefined || Array.isArray(value.instructions))
  );
}

function isInstruction(value: unknown): value is ReviewInstruction {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.prKey === "string" &&
    (value.kind === "review" || value.kind === "summary") &&
    typeof value.at === "number" &&
    (value.paneKey === undefined || typeof value.paneKey === "string")
  );
}

function byCreatedAt(a: QueuedComment, b: QueuedComment): number {
  return a.comment.createdAt - b.comment.createdAt;
}

const sameStamp = (a: Stamp | undefined, b: Stamp | undefined): boolean =>
  a === undefined || b === undefined ? a === b : a.mtimeMs === b.mtimeMs && a.size === b.size;

function toState(file: FileShape): State {
  const lastSeen: Record<PrKey, number> = {};
  if (isRecord(file.lastSeen)) {
    for (const [key, at] of Object.entries(file.lastSeen)) {
      if (typeof at === "number" && Number.isFinite(at)) lastSeen[key] = at;
    }
  }
  const { notified, lastSeen: _ignored, ...rest } = file;
  return { ...rest, notified: new Set(notified), lastSeen };
}

function toFile(state: State): FileShape {
  const { notified, lastSeen, ...rest } = state;
  return {
    ...rest,
    notified: [...notified].sort(),
    ...(Object.keys(lastSeen).length === 0 ? {} : { lastSeen }),
  };
}

/** Every PR key the file holds something for (never the `repo:` cursors). */
function prKeysOf(state: State): Set<PrKey> {
  const keys = new Set<PrKey>();
  for (const key of Object.keys(state.cursors)) if (!key.startsWith(REPO_PREFIX)) keys.add(key);
  for (const entry of Object.values(state.comments)) keys.add(entry.prKey);
  for (const key of Object.keys(state.manualLinks)) keys.add(key);
  for (const item of state.instructions ?? []) keys.add(item.prKey);
  for (const entry of state.notified) {
    const prefix = entry.startsWith("queued|")
      ? "queued|"
      : entry.startsWith("stale|")
        ? "stale|"
        : "";
    if (prefix === "") keys.add(entry);
    else {
      const end = entry.indexOf("|", prefix.length);
      if (end > 0) keys.add(entry.slice(prefix.length, end));
    }
  }
  return keys;
}

/** A key that has no `lastSeen` is taken as seen at `now`, so an old file or a
 *  PR written before it was ever listed is never dropped for lack of a record. */
function backfillSeen(state: State, now: number): boolean {
  let changed = false;
  for (const key of prKeysOf(state)) {
    if (state.lastSeen[key] === undefined) {
      state.lastSeen[key] = now;
      changed = true;
    }
  }
  return changed;
}

/**
 * One JSON file holding the Reviews feature's delivery state, following
 * `createPlanCommentStore`: every call (read or write) runs on a tail queue,
 * and writes are atomic (temp file in the same directory, then renamed into
 * place).
 *
 * Cache: after the first read the store keeps the parsed file and its
 * `stat` stamp (mtimeMs, size). Every queued call first `stat`s the file; a
 * stamp that differs from the one of this store's own last read or write means
 * another core wrote it (the jarvisd hand-over), so it re-reads. A write
 * mutates a deep copy, writes the temp file, renames it, and only then commits
 * the copy and the new stamp, so a failure leaves the cache and the disk as
 * they were. Everything returned is a `structuredClone`.
 *
 * Privacy: the temp file is created 0600 and, on first load, an existing file
 * readable by group/other is `chmod`ed to 0600 (best effort; skipped on win32).
 *
 * A corrupt file (bad JSON or bad shape) is renamed `<file>.bad-<now()>`
 * and the store starts empty, so its bytes are preserved. If that rename
 * fails the call throws and the file stays in place — continuing empty
 * would let the next write replace it. A missing file (ENOENT) is simply
 * empty. Any other read error (EACCES, EMFILE, ...) is rethrown, like
 * plan-comments.ts, so the call fails without writing anything. Malformed
 * instructions are skipped one by one; they never cost the file.
 *
 * `upsertComments`/`applyComments` never change an existing entry's state
 * (except for `own`); they only refresh the comment content. `requeue` is the
 * one way back from `history` to `queued`.
 *
 * Prune: `lastSeen[prKey]` is bumped by `markSeen` (at most hourly per PR);
 * `prune` drops a PR unseen for `REVIEW_PRUNE_AFTER_MS` with its comments,
 * cursor, notified keys, manual link and instructions. `repo:` cursors and
 * `seeded` are never pruned.
 */
export function createReviewStore(
  filePath: string,
  now: () => number = Date.now,
  fs: ReviewStoreFs = realFs,
  /** The caller reads process.platform at the edge (platform-convention.test.ts). */
  platform: NodeJS.Platform = "linux",
): ReviewStore {
  let tail: Promise<unknown> = Promise.resolve();
  let cache: State | undefined;
  /** The file's stamp when `cache` was read or written (undefined: no file). */
  let stamp: Stamp | undefined;
  let modeChecked = false;

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  }

  // A failed rename propagates: the corrupt file must not be overwritten.
  async function moveAside(): Promise<void> {
    await fs.rename(filePath, `${filePath}.bad-${now()}`);
  }

  async function statFile(): Promise<{ stamp: Stamp; mode: number } | undefined> {
    try {
      const st = await fs.stat(filePath);
      return { stamp: { mtimeMs: st.mtimeMs, size: st.size }, mode: st.mode };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async function readAll(): Promise<State> {
    let text: string;
    try {
      text = await fs.readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return toState(emptyFile());
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (isFileShape(parsed)) {
      if (parsed.instructions !== undefined) {
        parsed.instructions = (parsed.instructions as unknown[]).filter(isInstruction);
      }
      return toState(parsed);
    }
    await moveAside();
    return toState(emptyFile());
  }

  /** The cached state, re-read when the file is not the one this store last saw. */
  async function current(): Promise<State> {
    const seen = await statFile();
    if (cache !== undefined && sameStamp(seen?.stamp, stamp)) return cache;
    const first = cache === undefined;
    const state = await readAll();
    if (first && seen !== undefined) backfillSeen(state, now());
    if (!modeChecked) {
      modeChecked = true;
      if (seen !== undefined && platform !== "win32" && (seen.mode & 0o077) !== 0) {
        // Best effort: a filesystem without modes must not take Reviews down.
        await fs.chmod(filePath, 0o600).catch(() => undefined);
      }
    }
    // The stamp is the one taken before the read: a write that raced the read
    // shows as a different stamp on the next call and is read again.
    cache = state;
    stamp = seen?.stamp;
    return state;
  }

  async function writeAll(draft: State): Promise<void> {
    const dir = dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    const tempPath = join(dir, `.${basename(filePath)}.tmp-${randomBytes(8).toString("hex")}`);
    try {
      await fs.writeFile(tempPath, JSON.stringify(toFile(draft), null, 2), {
        encoding: "utf8",
        ...(platform === "win32" ? {} : { mode: 0o600 }),
      });
      await fs.rename(tempPath, filePath);
    } catch (error) {
      await fs.rm(tempPath, { force: true });
      throw error;
    }
    cache = draft;
    stamp = (await statFile().catch(() => undefined))?.stamp;
  }

  function read<T>(pick: (data: State) => T): Promise<T> {
    return enqueue(async () => structuredClone(pick(await current())));
  }

  /** `change` works on a deep copy and returns false when nothing changed
   *  (so nothing is written); anything else is its result. */
  function mutate<T>(change: (draft: State) => T | false): Promise<T | false> {
    return enqueue(async () => {
      const draft = structuredClone(await current());
      const result = change(draft);
      if (result === false) return false;
      await writeAll(draft);
      return result;
    });
  }

  /** `modify`: a change that reports "changed" as anything but false. */
  async function modify(change: (data: State) => boolean | undefined): Promise<void> {
    await mutate((draft) => change(draft) !== false);
  }

  function upsert(data: State, prKey: PrKey, writes: readonly ReviewCommentWrite[]): boolean {
    if (writes.length === 0) return false;
    for (const { comment, state, held } of writes) {
      const key = reviewCommentKey(prKey, comment.kind, comment.id);
      const existing = data.comments[key];
      if (state === "own") {
        data.comments[key] = { prKey, comment, state: "own" };
      } else {
        // An existing entry keeps its state and delivery fields; only the
        // content is refreshed, so an edited comment shows its latest body.
        if (existing === undefined) {
          data.comments[key] = { prKey, comment, state, ...(held === true ? { held } : {}) };
        } else if (
          (existing.state === "queued" || existing.state === "history") &&
          existing.comment.body !== comment.body &&
          !TRUSTED_ASSOCIATIONS.has(comment.association ?? "NONE")
        ) {
          // Not delivered yet and an outsider changed the text: whatever was approved is not
          // what is there now. It goes back to held and needs a fresh Send to session.
          data.comments[key] = { ...existing, comment, state: "history", held: true };
        } else {
          data.comments[key] = { ...existing, comment };
        }
      }
    }
    return true;
  }

  return {
    cursor(prKey) {
      return read((data) => {
        const cursor = data.cursors[prKey];
        return cursor === undefined ? undefined : { ...cursor };
      });
    },

    setCursor(prKey, cursor) {
      return modify((data) => {
        data.cursors[prKey] =
          cursor.etag === undefined
            ? { since: cursor.since }
            : { etag: cursor.etag, since: cursor.since };
      });
    },

    isFirstRun(repo) {
      return read((data) => data.seeded[repo] === undefined);
    },

    markSeeded(repo, at) {
      return modify((data) => {
        data.seeded[repo] = at;
      });
    },

    upsertComments(prKey, comments, state) {
      return modify((data) =>
        upsert(
          data,
          prKey,
          comments.map((comment) => ({ comment, state })),
        ),
      );
    },

    applyComments(prKey, writes) {
      return modify((data) => upsert(data, prKey, writes));
    },

    markDelivered(ids, paneKey, at) {
      return modify((data) => {
        let changed = false;
        for (const id of ids) {
          const existing = data.comments[id];
          if (existing === undefined || existing.state === "own") continue;
          data.comments[id] = {
            ...existing,
            state: "delivered",
            deliveredTo: paneKey,
            deliveredAt: at,
          };
          changed = true;
        }
        return changed;
      });
    },

    async requeue(key) {
      return (
        (await mutate((data) => {
          const existing = data.comments[key];
          if (existing === undefined || existing.state !== "history") return false;
          // Approving a held comment: it is no longer held.
          const { held: _held, ...rest } = existing;
          data.comments[key] = { ...rest, state: "queued" };
          return true as const;
        })) === true
      );
    },

    markOwn(prKey, comment) {
      return modify((data) => {
        data.comments[reviewCommentKey(prKey, comment.kind, comment.id)] = {
          prKey,
          comment,
          state: "own",
        };
      });
    },

    listQueued(prKey) {
      return read((data) =>
        Object.values(data.comments)
          .filter(
            (entry) => entry.state === "queued" && (prKey === undefined || entry.prKey === prKey),
          )
          .sort(byCreatedAt),
      );
    },

    thread(prKey) {
      return read((data) =>
        Object.values(data.comments)
          .filter((entry) => entry.prKey === prKey)
          .sort(byCreatedAt),
      );
    },

    threads(prKeys) {
      return read((data) => {
        const out = new Map<PrKey, QueuedComment[]>(prKeys.map((key) => [key, []]));
        for (const entry of Object.values(data.comments)) out.get(entry.prKey)?.push(entry);
        for (const list of out.values()) list.sort(byCreatedAt);
        return out;
      });
    },

    markSeen(prKeys, at) {
      return modify((data) => {
        let changed = false;
        for (const key of prKeys) {
          const before = data.lastSeen[key];
          if (before !== undefined && at < before + SEEN_GRANULARITY_MS) continue;
          data.lastSeen[key] = at;
          changed = true;
        }
        return changed;
      });
    },

    async prune(at, skipRepos = []) {
      const dropped = await mutate((data) => {
        const backfilled = backfillSeen(data, at);
        const cutoff = at - REVIEW_PRUNE_AFTER_MS;
        const skip = new Set(skipRepos.map((repo) => repo.toLowerCase()));
        const gone = Object.entries(data.lastSeen)
          .filter(([key, seenAt]) => {
            if (seenAt >= cutoff) return false;
            return !skip.has(key.slice(0, key.lastIndexOf("#")).toLowerCase());
          })
          .map(([key]) => key);
        // A stale-request marker is per day: any older than 2 days goes on every prune.
        const today = Math.floor(at / 86_400_000);
        let staleDropped = false;
        for (const entry of [...data.notified]) {
          if (!entry.startsWith("stale|")) continue;
          const day = Number(entry.slice(entry.lastIndexOf("|") + 1));
          if (!Number.isFinite(day) || day < today - 2) {
            data.notified.delete(entry);
            staleDropped = true;
          }
        }
        if (gone.length === 0) return backfilled || staleDropped ? 0 : false;
        const lower = new Set(gone.map((key) => key.toLowerCase()));
        const goneSet = new Set(gone);
        for (const [id, entry] of Object.entries(data.comments)) {
          if (goneSet.has(entry.prKey)) delete data.comments[id];
        }
        for (const key of gone) {
          delete data.cursors[key];
          delete data.manualLinks[key];
          delete data.lastSeen[key];
        }
        for (const entry of [...data.notified]) {
          const lowered = entry.toLowerCase();
          const prefix = lowered.startsWith("queued|")
            ? "queued|"
            : lowered.startsWith("stale|")
              ? "stale|"
              : "";
          const target =
            prefix === ""
              ? lowered
              : lowered.slice(prefix.length, lowered.indexOf("|", prefix.length));
          if (lower.has(target)) data.notified.delete(entry);
        }
        if (data.instructions !== undefined) {
          data.instructions = data.instructions.filter((item) => !goneSet.has(item.prKey));
        }
        return gone.length;
      });
      return dropped === false ? 0 : dropped;
    },

    manualLinks() {
      return read((data) => new Map(Object.entries(data.manualLinks)));
    },

    setManualLink(prKey, paneKey) {
      return modify((data) => {
        data.manualLinks[prKey] = paneKey;
      });
    },

    paused() {
      return read((data) => new Set(data.paused));
    },

    setPaused(paneKey, paused) {
      return modify((data) => {
        const has = data.paused.includes(paneKey);
        if (has === paused) return false;
        data.paused = paused
          ? [...data.paused, paneKey]
          : data.paused.filter((key) => key !== paneKey);
      });
    },

    forgetPanes(isGone) {
      return modify((data) => {
        let changed = false;
        for (const [prKey, paneKey] of Object.entries(data.manualLinks)) {
          if (paneKey !== null && isGone(paneKey)) {
            delete data.manualLinks[prKey];
            changed = true;
          }
        }
        const paused = data.paused.filter((paneKey) => !isGone(paneKey));
        if (paused.length !== data.paused.length) {
          data.paused = paused;
          changed = true;
        }
        return changed;
      });
    },

    wasNotified(key) {
      return read((data) => data.notified.has(key));
    },

    markNotified(key) {
      return modify((data) => {
        if (data.notified.has(key)) return false;
        data.notified.add(key);
      });
    },

    instructions() {
      return read((data) => [...(data.instructions ?? [])].sort((a, b) => a.at - b.at));
    },

    putInstruction(instruction) {
      return modify((data) => {
        data.instructions = [
          ...(data.instructions ?? []).filter((i) => i.id !== instruction.id),
          { ...instruction },
        ];
      });
    },

    async dropInstruction(id) {
      return (
        (await mutate((data) => {
          const rest = (data.instructions ?? []).filter((i) => i.id !== id);
          if (rest.length === (data.instructions ?? []).length) return false;
          data.instructions = rest;
          return true as const;
        })) === true
      );
    },
  };
}
