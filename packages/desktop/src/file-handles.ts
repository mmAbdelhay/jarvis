// B1 fix round (item 12): the renderer never names a file path to send. The host's own native
// picker (files:pick, desktop-only.ts) remembers the chosen path here and gives the renderer an
// opaque, single-use, short-lived handle bound to the window that asked; main.ts swaps that
// handle back for the path when the same window forwards files:offer to the core. A raw `path`
// from the renderer, or a handle from another window, is refused.
import { randomBytes } from "node:crypto";
import { basename } from "node:path";

export const FILE_HANDLE_TTL_MS = 10 * 60_000;
export const FILE_HANDLES_MAX = 32;
const HANDLE_RE = /^[A-Za-z0-9_-]{22}$/;

export type PickedFile = { handle: string; name: string };

export type FileHandles = {
  /** Remembers a path the user picked in window `owner` (its webContents id); returns its handle. */
  remember(path: string, owner: number): PickedFile;
  /** The path for a handle, once: the handle is spent. Undefined if unknown, expired or picked
   *  in another window. */
  take(handle: unknown, owner: number): string | undefined;
};

export function createFileHandles(now: () => number = Date.now): FileHandles {
  const byHandle = new Map<string, { path: string; at: number; owner: number }>();
  const prune = (): void => {
    const t = now();
    for (const [h, e] of byHandle) if (t - e.at > FILE_HANDLE_TTL_MS) byHandle.delete(h);
    // Oldest first (insertion order).
    while (byHandle.size >= FILE_HANDLES_MAX) {
      const first = byHandle.keys().next().value;
      if (first === undefined) break;
      byHandle.delete(first);
    }
  };
  return {
    remember(path, owner) {
      prune();
      const handle = randomBytes(16).toString("base64url").slice(0, 22);
      byHandle.set(handle, { path, at: now(), owner });
      return { handle, name: basename(path) };
    },
    take(handle, owner) {
      if (typeof handle !== "string" || !HANDLE_RE.test(handle)) return undefined;
      const e = byHandle.get(handle);
      byHandle.delete(handle);
      if (!e || e.owner !== owner || now() - e.at > FILE_HANDLE_TTL_MS) return undefined;
      return e.path;
    },
  };
}

/**
 * The renderer's arguments for a core channel, as main.ts forwards them. Only files:offer is
 * rewritten: `{conv, handle}` becomes `{conv, path}`; anything else (a raw path, an unknown or
 * spent handle) throws, so the core never sees a renderer-chosen path.
 */
export function rendererArgs(
  channel: string,
  args: unknown[],
  handles: FileHandles,
  owner: number,
): unknown[] {
  if (channel !== "files:offer") return args;
  const input = args[0];
  if (typeof input !== "object" || input === null || "path" in input) {
    throw new Error("Pick the file again");
  }
  const { conv, handle, thread } = input as { conv?: unknown; handle?: unknown; thread?: unknown };
  const path = handles.take(handle, owner);
  if (path === undefined) throw new Error("Pick the file again");
  return [{ conv, path, ...(thread === undefined ? {} : { thread }) }];
}
