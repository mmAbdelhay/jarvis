// Chat media on the phone: a clip's or image's bytes come from the laptop over the bridge
// (chat-store media(), read in ranges), are written once to the app's cache, and the player or
// <Image> reads the file. The names and the cache decisions are pure and tested; the native file
// write is a thin adapter (expo-file-system is loaded lazily, as native-recording-files does).

declare function require(id: string): unknown;

const EXT: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "video/webm": "webm",
  "image/gif": "gif",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** A cache file name from the transfer id and the type the laptop said (never a name a contact
 *  chose): `chat-media-<xfer>.<ext>`; undefined for a type the phone does not show. */
export function mediaCacheName(xfer: string, mime: string): string | undefined {
  const ext = EXT[mime];
  if (ext === undefined || !/^[A-Za-z0-9_-]{1,64}$/.test(xfer)) return undefined;
  return `chat-media-${xfer}.${ext}`;
}

export type MediaKind = "audio" | "video" | "image";
export function mediaKindOf(mime: string): MediaKind | undefined {
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("image/")) return "image";
  return undefined;
}

/** Whether this phone can play the container: iOS has no WebM/Opus decoder. */
export function canPlayAudio(mime: string, os: string): boolean {
  if (mime === "audio/mp4") return true;
  if (mime === "audio/webm") return os !== "ios";
  return false;
}

export type MediaFiles = {
  /** Writes base64 bytes to the cache under `name`; the file:// uri. */
  write(name: string, base64: string): string;
  remove(uri: string): void;
};

type FsModule = {
  File: new (
    ...parts: unknown[]
  ) => {
    uri: string;
    create(o?: { overwrite?: boolean; intermediates?: boolean }): void;
    write(content: string, o?: { encoding?: string }): void;
    delete(): void;
  };
  Paths: { cache: unknown };
};

export function buildMediaFiles(load: () => FsModule): MediaFiles {
  return {
    write(name, base64) {
      const { File, Paths } = load();
      const f = new File(Paths.cache, name);
      f.create({ overwrite: true, intermediates: true });
      f.write(base64, { encoding: "base64" });
      return f.uri;
    },
    remove(uri) {
      try {
        const { File } = load();
        new File(uri).delete();
      } catch {
        // Best effort.
      }
    },
  };
}

export const nativeMediaFiles: MediaFiles = buildMediaFiles(
  () => require("expo-file-system") as FsModule,
);

export type MediaFetch = (xfer: string) => Promise<{ mime: string; data: string } | undefined>;
export type MediaResult =
  | { ok: true; uri: string; mime: string }
  | { ok: false; reason: "unavailable" | "unsupported" };

/**
 * One transfer's media as a local file: fetched once (concurrent callers share the request) and
 * kept for the rest of the session; a failure is not cached, so the card's retry fetches again.
 */
export function createMediaCache(deps: { fetch: MediaFetch; files: MediaFiles }) {
  const done = new Map<string, MediaResult & { ok: true }>();
  const pending = new Map<string, Promise<MediaResult>>();
  return {
    get(xfer: string): Promise<MediaResult> {
      const hit = done.get(xfer);
      if (hit !== undefined) return Promise.resolve(hit);
      const running = pending.get(xfer);
      if (running !== undefined) return running;
      const p = (async (): Promise<MediaResult> => {
        try {
          const got = await deps.fetch(xfer);
          if (got === undefined) return { ok: false, reason: "unavailable" };
          const name = mediaCacheName(xfer, got.mime);
          if (name === undefined) return { ok: false, reason: "unsupported" };
          const uri = deps.files.write(name, got.data);
          const result = { ok: true as const, uri, mime: got.mime };
          done.set(xfer, result);
          return result;
        } catch {
          return { ok: false, reason: "unavailable" };
        } finally {
          pending.delete(xfer);
        }
      })();
      pending.set(xfer, p);
      return p;
    },
    clear(): void {
      for (const r of done.values()) deps.files.remove(r.uri);
      done.clear();
    },
  };
}
export type MediaCache = ReturnType<typeof createMediaCache>;
