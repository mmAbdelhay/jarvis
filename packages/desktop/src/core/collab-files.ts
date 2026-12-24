// File transfer between contacts (collab B1). An offer travels on the `chat`
// label, the receiver accepts or declines it, and the bytes then stream on the
// `file` label in 48 KiB chunks, checked against the offered size and sha256.
//
// The receiver writes nothing before the user accepts. Then it writes only
// inside <downloads>/<login>/ under a sanitized name, through a `.part` file
// that becomes the real file only when every byte arrived and the hash
// matches. A sender that sends more than it announced, or bytes that do not
// hash to what it offered, gets its file deleted and the user is told.
// Both sides must be online: offers are not queued (they expire after 10 min).
// Receiving is bounded: per contact (2 at a time) and overall (4 at a time, 100 MiB in
// flight), by free disk space, and by an inactivity timeout; frames on the `file` label
// are size-checked before parsing and rate-limited per contact.
import { imageDimensions, imageSizeAllowed } from "./image-dimensions.js";
import { createHash, type Hash, randomBytes } from "node:crypto";
import { constants as fsc } from "node:fs";
import {
  chmod,
  readFile,
  writeFile,
  type FileHandle,
  link as fsLink,
  lstat,
  mkdir,
  open,
  readdir,
  rm,
  realpath,
  stat,
  statfs,
  unlink,
} from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  type AttachmentRef,
  type Contact,
  fileLabel,
  normalizeLogin,
  UNSAFE_NAME_CHARS,
} from "@jarvis/core";
import type { CollabStore, PeerLink, TransferRow } from "@jarvis/platform";
import type { ChatFileHandler, ChatUpdate } from "./collab-chat.js";

export const FILE_MAX_BYTES = 25 * 1024 * 1024;
export const FILE_CHUNK_BYTES = 48 * 1024;
/** At most this many unfinished transfers per contact, each direction. */
export const FILE_CONCURRENT_MAX = 2;
export const FILE_OFFER_TTL_MS = 10 * 60_000;
/** At most this many files downloading at once, from everyone together … */
export const FILE_INBOUND_MAX = 4;
/** … and at most this many bytes of them. */
export const FILE_INBOUND_BYTES_MAX = 100 * 1024 * 1024;
/** A download that receives nothing for this long fails. */
export const FILE_INACTIVITY_MS = 60_000;
/** A download must also finish within max(60 s, size at 64 KiB/s), however steadily it drips. */
export const FILE_MIN_DEADLINE_MS = 60_000;
export const FILE_MIN_BYTES_PER_SEC = 64 * 1024;
/** Frames per minute per contact on the `file` label, besides a download's own frames (those
 *  are bounded by the size the user accepted). */
export const FILE_RATE_MAX = 400;
const FILE_RATE_WINDOW_MS = 60_000;
const PROGRESS_PUSH_MS = 1_000;
/** In UTF-8 bytes: most file systems allow 255 per name; the " (n)" suffix needs room. */
const FILE_NAME_MAX_BYTES = 200;
const EXT_MAX_BYTES = 16;
/** Chunks in flight before the sender waits for an ack. */
const WINDOW = 16;
const ACK_EVERY = 8;
const ACK_TIMEOUT_MS = 60_000;
/** A data frame: 48 KiB in base64 (64 KiB) plus the envelope. */
const FILE_FRAME_MAX = 80 * 1024;
const NAME_RAW_MAX = 1024;

const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export type TransferView = Omit<TransferRow, "path"> & {
  /** Saved files only (direction "in", state "done"): where it is. */
  path?: string;
};

export type FilesDeps = {
  store: CollabStore;
  self(): string | undefined;
  now(): number;
  /** The live link to a contact, dialling when there is none. */
  link(contact: Contact): Promise<PeerLink>;
  /** `~/Downloads/Jarvis`; a contact's files go in its `<login>` folder. */
  downloadsRoot(): string;
  push(update: ChatUpdate): void;
  /** An offer arrived: "@login wants to send you a file" (never the name). */
  /** `info`: the contact's name and the file's label ("🎤 Voice message", "📎 name"); compose
   *  shows them only with message previews on. */
  notify(displayLogin: string, info?: { name?: string; preview: string; conv?: string }): void;
  /** A file was offered in `conv`: announce it as a message (chat-ops attachmentLine), so it
   *  takes reactions, threads and pins. Best effort. */
  announce?(conv: string, attachment: AttachmentRef, thread?: string): void;
  log?(line: string): void;
  randomId?(): string;
  /** Bytes free for an unprivileged user on the disk holding `dir` (default: statfs). */
  freeSpace?(dir: string): Promise<number>;
  /** Overrides FILE_INACTIVITY_MS (tests). */
  inactivityMs?: number;
  /** Overrides FILE_MIN_DEADLINE_MS (tests). */
  minDeadlineMs?: number;
  /** Where recorded voice and video clips are kept before they are offered (an app-owned,
   *  0700 folder). Unset: clips cannot be sent. */
  clipsDir?(): string;
  /** Settings → Collaboration → Chat: images from contacts are accepted unasked. Absent: off. */
  autoAcceptImages?(): boolean;
};

/** A recorded clip (beta 2): sent as an ordinary file, named so the chat shows a player. */
export type ClipKind = "voice" | "video";
/** Clips are small enough to cross the daemon's control socket in one frame, both ways. */
export const CLIP_MAX_BYTES = 11 * 1024 * 1024;
/** `voice-message-20261203-140512.webm` / `video-clip-20261203-140512.webm`. */
export const CLIP_NAME_RE =
  /^(?:voice-message-\d{8}-\d{6}\.(?:webm|m4a)|video-clip-\d{8}-\d{6}\.webm)$/;
/** Recorded clips are kept this long after they were written, then deleted. */
export const CLIP_KEEP_MS = 7 * 86_400_000;
/** WebM (Matroska EBML) starts with these four bytes. */
const WEBM_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
const B64_STRICT = /^[A-Za-z0-9+/]*={0,2}$/;
/** An MP4/M4A file has "ftyp" at byte 4 (a phone records its voice notes as AAC in M4A). */
const isM4a = (b: Buffer): boolean =>
  b.length >= 12 && b.subarray(4, 8).toString("latin1") === "ftyp";

/** Images a chat shows inline (a phone's photo, a GIF file): by extension and magic bytes. SVG
 *  is never one of them. */
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const AUTO_IMAGE_MAX_PER_HOUR = 20;
export const AUTO_IMAGE_BYTES_PER_HOUR = 64 * 1024 * 1024;
export const AUTO_IMAGE_MIN_FREE = 1024 * 1024 * 1024;
const AUTO_IMAGE_WINDOW_MS = 3_600_000;
const IMAGE_EXT_RE = /\.(?:gif|png|jpe?g|webp)$/i;
const IMAGE_EXT_MIME: Record<string, string> = {
  gif: "image/gif",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};
function imageMime(name: string, b: Buffer): string | undefined {
  const mime = IMAGE_EXT_MIME[name.slice(name.lastIndexOf(".") + 1).toLowerCase()];
  if (mime === undefined || b.length < 12) return undefined;
  const ok =
    mime === "image/gif"
      ? b.subarray(0, 4).toString("latin1") === "GIF8"
      : mime === "image/png"
        ? b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
        : mime === "image/jpeg"
          ? b[0] === 0xff && b[1] === 0xd8
          : b.subarray(0, 4).toString("latin1") === "RIFF" &&
            b.subarray(8, 12).toString("latin1") === "WEBP";
  return ok ? mime : undefined;
}
/** A media reply crosses the phone's bridge (one frame is at most 1 MiB), so a phone reads it in
 *  ranges of at most this many bytes. */
export const MEDIA_RANGE_MAX = 512 * 1024;

export function clipName(kind: ClipKind, at: Date): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  const stamp = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  return `${kind === "voice" ? "voice-message" : "video-clip"}-${stamp}.webm`;
}

export type FilesService = ChatFileHandler & {
  /** Registers the `file` label on a contact link. Idempotent; strangers are ignored. */
  attach(link: PeerLink): void;
  /** Offers a local file to every reachable member of `conv` (one transfer each). */
  offer(input: { conv: string; path: string; thread?: string }): Promise<{ xfers: string[] }>;
  accept(input: { xfer: string }): Promise<void>;
  decline(input: { xfer: string }): Promise<void>;
  list(input?: { conv?: string }): TransferView[];
  /** Writes a recorded clip (WebM, base64) to the clips folder and offers it like a file. */
  offerClip(input: {
    conv: string;
    kind: ClipKind;
    data: string;
    thread?: string;
  }): Promise<{ xfers: string[] }>;
  /** A phone's staged bytes (its photo, file or voice note) offered like a picked file. A voice
   *  note (`voice`) must be WebM or M4A and is named like a recorded clip so the chat plays it. */
  offerBytes(input: {
    conv: string;
    name: string;
    bytes: Uint8Array;
    voice?: boolean;
    /** The thread root the attachment's message belongs to; unset: the conversation's feed. */
    thread?: string;
  }): Promise<{ xfers: string[] }>;
  /** Deletes recorded clips older than CLIP_KEEP_MS (runs at start and after each recording).
   *  Resolves to how many it removed. */
  pruneClips(): Promise<number>;
  /** A finished clip's or image's bytes for the inline player; undefined for anything that is
   *  not one (by name and file header) or is too large. `offset`/`length` read one range (a phone
   *  asks for at most MEDIA_RANGE_MAX at a time); `size` is the whole file's. */
  media(input: {
    xfer: string;
    offset?: number;
    length?: number;
  }): Promise<{ mime: string; data: string; size: number } | undefined>;
  /** Ends every transfer in progress (shutdown); their rows are marked failed. */
  close(): Promise<void>;
};

const utf8 = (s: string): number => Buffer.byteLength(s, "utf8");
/** The longest prefix of `s` within `max` UTF-8 bytes, cut between code points. */
function capUtf8(s: string, max: number): string {
  let out = "";
  let bytes = 0;
  for (const ch of s) {
    const b = utf8(ch);
    if (bytes + b > max) break;
    out += ch;
    bytes += b;
  }
  return out;
}
const trimName = (s: string): string => s.replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");

/** A file name that is safe as one path segment: no separators, no leading or trailing dots
 *  or spaces, no control, invisible or bidi characters, at most 200 UTF-8 bytes cut between
 *  code points (the extension kept when it can be). */
export function sanitizeFileName(raw: string): string {
  let name = trimName(raw.replace(UNSAFE_NAME_CHARS, "").replace(/[/\\:]/g, "_"));
  if (utf8(name) > FILE_NAME_MAX_BYTES) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && utf8(name.slice(dot)) <= EXT_MAX_BYTES ? name.slice(dot) : "";
    const stem = ext === "" ? name : name.slice(0, dot);
    name = trimName(capUtf8(stem, FILE_NAME_MAX_BYTES - utf8(ext))) + ext;
    name = trimName(name);
  }
  return name === "" ? "file" : name;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

type Inbound = {
  link: PeerLink;
  fh: FileHandle;
  part: string;
  hash: Hash;
  next: number;
  received: number;
  chain: Promise<void>;
  ended: boolean;
  size: number;
  idle?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
};
type Outbound = {
  link: PeerLink;
  acked: number;
  wake?: () => void;
  aborted: boolean;
};

export function createFilesService(deps: FilesDeps): FilesService {
  const { store } = deps;
  const log = deps.log ?? (() => undefined);
  const randomId = deps.randomId ?? (() => randomBytes(16).toString("base64url"));
  const attached = new WeakSet<PeerLink>();
  const inbound = new Map<string, Inbound>();
  const outbound = new Map<string, Outbound>();
  const inactivityMs = deps.inactivityMs ?? FILE_INACTIVITY_MS;
  const minDeadlineMs = deps.minDeadlineMs ?? FILE_MIN_DEADLINE_MS;
  const freeSpace =
    deps.freeSpace ??
    (async (dir: string) => {
      const s = await statfs(dir);
      return Number(s.bavail) * Number(s.bsize);
    });
  const fileRate = new Map<string, { start: number; count: number }>();
  /** Images accepted unasked, by contact (a rolling hour), and the transfers among them. */
  const autoLog = new Map<string, { at: number; size: number }[]>();
  const autoAccepted = new Set<string>();
  const lastProgress = new Map<string, number>();

  /** Each clip lives in a folder of its own under clipsDir: old folders go whole. Only plain
   *  folders directly inside it are looked at; a symlink is never followed. */
  async function pruneClips(): Promise<number> {
    const dir = deps.clipsDir?.();
    if (dir === undefined) return 0;
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      const sub = join(dir, name);
      try {
        const info = await lstat(sub);
        if (!info.isDirectory() || deps.now() - info.mtimeMs < CLIP_KEEP_MS) continue;
        await rm(sub, { recursive: true, force: true });
        removed++;
      } catch {
        // Gone already, or not ours to touch.
      }
    }
    return removed;
  }
  void pruneClips().catch(() => 0);

  // A restart ends every transfer that was under way: its link and state are gone.
  for (const t of store.transfers()) {
    if (t.state === "offered" || t.state === "accepted" || t.state === "streaming") {
      if (t.direction === "in" && t.path?.endsWith(".part")) void unlink(t.path).catch(() => {});
      store.updateTransfer(t.xfer, {
        state: "failed",
        error: "interrupted",
        updatedAt: deps.now(),
      });
    }
  }

  const activeByMbox = (mbox: string): Contact | undefined =>
    store.contacts().find((c) => c.mbox === mbox && c.state === "active");
  const busy = (peer: string, direction: "in" | "out"): number =>
    store
      .transfers()
      .filter(
        (t) =>
          t.peer === peer &&
          t.direction === direction &&
          (t.state === "offered" || t.state === "accepted" || t.state === "streaming") &&
          !(t.state === "offered" && deps.now() - t.createdAt > FILE_OFFER_TTL_MS),
      ).length;

  const sendOn = (
    link: PeerLink,
    label: "chat" | "file",
    frame: Record<string, unknown>,
  ): boolean => {
    try {
      link.channel(label).send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  };

  function update(t: TransferRow, patch: Parameters<CollabStore["updateTransfer"]>[1]): void {
    store.updateTransfer(t.xfer, patch);
    lastProgress.delete(t.xfer);
    deps.push({ conv: t.conv });
  }
  /** Progress: stored, but pushed to clients at most once a second per transfer. */
  function progress(t: TransferRow, patch: Parameters<CollabStore["updateTransfer"]>[1]): void {
    store.updateTransfer(t.xfer, patch);
    const now = deps.now();
    const last = lastProgress.get(t.xfer);
    if (last !== undefined && now - last < PROGRESS_PUSH_MS) return;
    lastProgress.set(t.xfer, now);
    deps.push({ conv: t.conv });
  }

  function rateOk(login: string): boolean {
    const now = deps.now();
    let r = fileRate.get(login);
    if (!r || now - r.start >= FILE_RATE_WINDOW_MS) {
      r = { start: now, count: 0 };
      fileRate.set(login, r);
    }
    r.count++;
    return r.count <= FILE_RATE_MAX;
  }

  /** (Re)arms a download's inactivity timer. */
  function touch(xfer: string, st: Inbound): void {
    if (st.idle) clearTimeout(st.idle);
    st.idle = setTimeout(() => void failIn(xfer, "timed out"), inactivityMs);
    st.idle.unref?.();
  }

  /** Ends a download: its part file removed, its slot freed, the sender told. Never throws. */
  async function failIn(xfer: string, error: string, tell?: PeerLink): Promise<void> {
    try {
      const st = inbound.get(xfer);
      inbound.delete(xfer);
      autoAccepted.delete(xfer);
      if (st) {
        st.ended = true;
        if (st.idle) clearTimeout(st.idle);
        if (st.deadline) clearTimeout(st.deadline);
        await st.fh.close().catch(() => {});
        await unlink(st.part).catch(() => {});
      }
      const t = store.transfer(xfer);
      if (t && t.state !== "done") update(t, { state: "failed", error, updatedAt: deps.now() });
      const link = tell ?? st?.link;
      if (link) sendOn(link, "file", { x: xfer, abort: true });
      if (t) logLimited(`collab files: a file from ${t.peer} failed (${error})`);
    } catch (e) {
      logLimited(`collab files: ${e instanceof Error ? e.message : "error"}`);
    }
  }
  const logged = new Map<string, number>();
  const logLimited = (line: string): void => {
    const now = deps.now();
    const last = logged.get(line);
    if (last !== undefined && now - last < 60_000) return;
    logged.set(line, now);
    if (logged.size > 100) logged.delete(logged.keys().next().value as string);
    log(line);
  };

  function failOut(xfer: string, error: string): void {
    const st = outbound.get(xfer);
    if (st) {
      st.aborted = true;
      st.wake?.();
    }
    outbound.delete(xfer);
    const t = store.transfer(xfer);
    if (t && t.state !== "done" && t.state !== "failed") {
      update(t, { state: "failed", error, updatedAt: deps.now() });
    }
  }

  /** `<downloads>/<login>`, created 0700: a real directory (never a symlink) that resolves to
   *  exactly that folder under the (resolved) downloads root. */
  async function contactDir(login: string): Promise<string> {
    const root = deps.downloadsRoot();
    await mkdir(root, { recursive: true, mode: 0o700 });
    await chmod(root, 0o700);
    const dir = join(root, login);
    await mkdir(dir, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EEXIST") throw e;
    });
    const info = await lstat(dir);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`The Downloads/Jarvis/${login} folder is not a plain folder`);
    }
    if ((await realpath(dir)) !== join(await realpath(root), login)) {
      throw new Error(`The Downloads/Jarvis/${login} folder is not a plain folder`);
    }
    await chmod(dir, 0o700);
    return dir;
  }

  /** A unique final path in `dir` for `name`: "a.txt", then "a (1).txt", … Created atomically
   *  as a hard link of the finished part file, so nothing existing is ever overwritten. */
  async function publish(dir: string, name: string, part: string): Promise<string> {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    for (let i = 0; i < 1000; i++) {
      const candidate = join(dir, i === 0 ? name : `${stem} (${i})${ext}`);
      try {
        await fsLink(part, candidate);
        await unlink(part).catch(() => {});
        return candidate;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
    throw new Error("no free file name");
  }

  // ---- the receiving side ----------------------------------------------------

  async function acceptOffer(xfer: string): Promise<void> {
    const t = store.transfer(xfer);
    if (t?.direction !== "in" || t.state !== "offered") throw new Error("No such file offer");
    if (deps.now() - t.createdAt > FILE_OFFER_TTL_MS) {
      update(t, { state: "failed", error: "expired", updatedAt: deps.now() });
      throw new Error("That offer has expired");
    }
    const contact = store.contact(t.peer);
    if (contact?.state !== "active") throw new Error("Not a contact");
    const inFlight = [...inbound.values()].reduce((n, st) => n + st.size, 0);
    if (inbound.size >= FILE_INBOUND_MAX || inFlight + t.size > FILE_INBOUND_BYTES_MAX) {
      throw new Error("Too many files are downloading; try again when one has finished");
    }
    const dir = await contactDir(contact.login);
    if ((await freeSpace(dir)) < t.size + inFlight) throw new Error("Not enough disk space");
    const link = await deps.link(contact);
    // The checks above awaited: the slot may have been taken meanwhile.
    if (inbound.has(xfer) || store.transfer(xfer)?.state !== "offered") {
      throw new Error("No such file offer");
    }
    if (inbound.size >= FILE_INBOUND_MAX) {
      throw new Error("Too many files are downloading; try again when one has finished");
    }
    const part = join(dir, `.${xfer}.part`);
    const fh = await open(part, "wx", 0o600);
    const st: Inbound = {
      link,
      fh,
      part,
      hash: createHash("sha256"),
      next: 0,
      received: 0,
      chain: Promise.resolve(),
      ended: false,
      size: t.size,
    };
    inbound.set(xfer, st);
    touch(xfer, st);
    // A slow drip that keeps the inactivity timer alive still ends.
    const deadlineMs = Math.max(minDeadlineMs, (t.size / FILE_MIN_BYTES_PER_SEC) * 1000);
    st.deadline = setTimeout(() => void failIn(xfer, "too slow"), deadlineMs);
    st.deadline.unref?.();
    update(t, { state: "accepted", path: part, updatedAt: deps.now() });
    if (!sendOn(link, "chat", { t: "file-accept", xfer })) {
      await failIn(xfer, "offline");
      throw new Error("The sender is offline");
    }
    // An empty file has no chunks: the sender's `done` finishes it.
  }

  function onOffer(link: PeerLink, from: Contact, msg: Record<string, unknown>): void {
    const self = deps.self();
    if (!self) return;
    const { xfer, conv, name, size, sha256 } = msg;
    if (typeof xfer !== "string" || !ID_RE.test(xfer)) return;
    if (typeof conv !== "string" || !ID_RE.test(conv)) return;
    if (typeof name !== "string" || name.length > NAME_RAW_MAX) return;
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return;
    if (typeof sha256 !== "string" || !SHA_RE.test(sha256)) return;
    const c = store.conversation(conv);
    if (!c?.members.includes(from.login) || !c.members.includes(normalizeLogin(self))) return;
    if (store.transfer(xfer)) return;
    if (size > FILE_MAX_BYTES || busy(from.login, "in") >= FILE_CONCURRENT_MAX) {
      sendOn(link, "chat", { t: "file-decline", xfer });
      return;
    }
    const now = deps.now();
    store.putTransfer({
      xfer,
      conv,
      peer: from.login,
      direction: "in",
      name: sanitizeFileName(name),
      size,
      sha256,
      state: "offered",
      received: 0,
      createdAt: now,
      updatedAt: now,
    });
    deps.push({ conv });
    deps.notify(from.displayLogin, {
      ...(from.name === undefined ? {} : { name: from.name }),
      preview: fileLabel(sanitizeFileName(name)),
      conv,
    });
    // A small picture from a contact needs no Accept; a failure leaves the offer for the user.
    const clean = sanitizeFileName(name);
    if (
      deps.autoAcceptImages?.() === true &&
      from.state === "active" &&
      size <= IMAGE_MAX_BYTES &&
      !CLIP_NAME_RE.test(clean) &&
      IMAGE_EXT_RE.test(clean)
    ) {
      void autoAccept(xfer, from.login, size);
    }
  }

  /** Accepts an offered image unasked, within a per-contact hourly budget and a free-space
   *  margin. Any failure leaves the offer for a manual Accept. */
  async function autoAccept(xfer: string, login: string, size: number): Promise<void> {
    const now = deps.now();
    const log = (autoLog.get(login) ?? []).filter((e) => now - e.at < AUTO_IMAGE_WINDOW_MS);
    autoLog.set(login, log);
    if (
      log.length >= AUTO_IMAGE_MAX_PER_HOUR ||
      log.reduce((n, e) => n + e.size, 0) + size > AUTO_IMAGE_BYTES_PER_HOUR
    ) {
      return;
    }
    const entry = { at: now, size };
    log.push(entry);
    autoAccepted.add(xfer);
    if (autoAccepted.size > 500) autoAccepted.delete(autoAccepted.values().next().value as string);
    try {
      const dir = await contactDir(login);
      if ((await freeSpace(dir)) - size < AUTO_IMAGE_MIN_FREE) throw new Error("low disk");
      await acceptOffer(xfer);
    } catch {
      autoAccepted.delete(xfer);
      const i = log.indexOf(entry);
      if (i >= 0) log.splice(i, 1);
    }
  }

  function onData(link: PeerLink, from: Contact, msg: Record<string, unknown>): void {
    const xfer = msg.x;
    if (typeof xfer !== "string") return;
    const st = inbound.get(xfer);
    const t = store.transfer(xfer);
    if (!st || !t || st.link !== link || t.peer !== from.login || st.ended) return;
    if (msg.abort === true) {
      void failIn(xfer, "cancelled by the sender");
      return;
    }
    touch(xfer, st);
    if (msg.done === true) {
      st.chain = st.chain
        .then(() => finish(t, st))
        .catch(() => failIn(xfer, "could not save the file"));
      return;
    }
    const { n, d } = msg;
    if (typeof n !== "number" || n !== st.next || typeof d !== "string" || !B64_RE.test(d)) {
      void failIn(xfer, "out of order");
      return;
    }
    st.next++;
    const bytes = Buffer.from(d, "base64");
    if (bytes.length === 0 || bytes.length > FILE_CHUNK_BYTES) {
      void failIn(xfer, "bad chunk");
      return;
    }
    st.received += bytes.length;
    if (st.received > t.size) {
      void failIn(xfer, "larger than announced");
      return;
    }
    st.hash.update(bytes);
    const received = st.received;
    st.chain = st.chain.then(async () => {
      if (st.ended) return;
      await st.fh.write(bytes);
      if (n % ACK_EVERY === ACK_EVERY - 1) sendOn(link, "file", { x: xfer, ack: n });
      if (n % ACK_EVERY === 0) {
        progress(t, { state: "streaming", received, updatedAt: deps.now() });
      }
    });
    st.chain = st.chain.catch(() => failIn(xfer, "write failed"));
  }

  async function finish(t: TransferRow, st: Inbound): Promise<void> {
    if (st.ended) return;
    if (st.received !== t.size) return failIn(t.xfer, "smaller than announced");
    if (st.hash.digest("hex") !== t.sha256) return failIn(t.xfer, "checksum mismatch");
    let final: string;
    try {
      await st.fh.close();
      // An image taken unasked must be one: the extension alone proves nothing.
      if (autoAccepted.has(t.xfer)) {
        const head = Buffer.alloc(32);
        const fh = await open(st.part, fsc.O_RDONLY);
        const { bytesRead } = await fh.read(head, 0, 32, 0).finally(() => fh.close());
        if (imageMime(t.name, head.subarray(0, bytesRead)) === undefined) {
          return failIn(t.xfer, "not an image");
        }
      }
      final = await publish(resolve(st.part, ".."), t.name, st.part);
    } catch {
      // A full disk, a vanished folder, no free name: the same clean failure as a bad file.
      return failIn(t.xfer, "could not save the file");
    }
    st.ended = true;
    if (st.idle) clearTimeout(st.idle);
    if (st.deadline) clearTimeout(st.deadline);
    inbound.delete(t.xfer);
    autoAccepted.delete(t.xfer);
    update(t, { state: "done", received: st.received, path: final, updatedAt: deps.now() });
    sendOn(st.link, "file", { x: t.xfer, ok: true });
  }

  // ---- the sending side ------------------------------------------------------

  async function stream(t: TransferRow, link: PeerLink): Promise<void> {
    const st: Outbound = { link, acked: -1, aborted: false };
    outbound.set(t.xfer, st);
    update(t, { state: "streaming", updatedAt: deps.now() });
    let fh: FileHandle | undefined;
    try {
      fh = await open(t.path as string, fsc.O_RDONLY);
      const buf = Buffer.alloc(FILE_CHUNK_BYTES);
      const hash = createHash("sha256");
      let sent = 0;
      for (let n = 0; ; n++) {
        while (!st.aborted && n - st.acked > WINDOW) {
          await new Promise<void>((wake) => {
            const timer = setTimeout(() => {
              st.aborted = true;
              wake();
            }, ACK_TIMEOUT_MS);
            timer.unref?.();
            st.wake = () => {
              clearTimeout(timer);
              wake();
            };
          });
          st.wake = undefined;
        }
        if (st.aborted) throw new Error("stopped");
        const { bytesRead } = await fh.read(buf, 0, FILE_CHUNK_BYTES, sent);
        if (bytesRead === 0) break;
        const chunk = buf.subarray(0, bytesRead);
        hash.update(chunk);
        sent += bytesRead;
        if (sent > t.size) throw new Error("the file changed");
        if (!sendOn(link, "file", { x: t.xfer, n, d: chunk.toString("base64") })) {
          throw new Error("link closed");
        }
        if (n % ACK_EVERY === 0) progress(t, { received: sent, updatedAt: deps.now() });
      }
      if (sent !== t.size || hash.digest("hex") !== t.sha256) throw new Error("the file changed");
      store.updateTransfer(t.xfer, { received: sent, updatedAt: deps.now() });
      sendOn(link, "file", { x: t.xfer, done: true });
    } catch (e) {
      if (outbound.has(t.xfer)) {
        sendOn(link, "file", { x: t.xfer, abort: true });
        failOut(t.xfer, e instanceof Error ? e.message : "error");
      }
    } finally {
      await fh?.close().catch(() => {});
    }
  }

  /** A frame of a live download on `link`: its next chunk, its `done`, or its `abort`. */
  function ownDownloadFrame(link: PeerLink, msg: unknown): boolean {
    if (!isObject(msg) || typeof msg.x !== "string") return false;
    const st = inbound.get(msg.x);
    if (!st || st.link !== link || st.ended) return false;
    return msg.n === st.next || msg.done === true || msg.abort === true;
  }

  function onFileLabel(link: PeerLink, text: string): void {
    if (text.length > FILE_FRAME_MAX) return;
    const from = activeByMbox(link.remote.mbox);
    if (!from) return;
    // Only a download's own in-order frames are free (the accepted size bounds them); every
    // other frame counts, malformed ones included. With no download on this link, the check
    // runs before parsing.
    const downloading = [...inbound.values()].some((st) => st.link === link && !st.ended);
    if (!downloading && !rateOk(from.login)) return;
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      msg = undefined;
    }
    if (downloading && !ownDownloadFrame(link, msg) && !rateOk(from.login)) return;
    if (!isObject(msg) || typeof msg.x !== "string") return;
    const xfer = msg.x;
    const out = outbound.get(xfer);
    const t = store.transfer(xfer);
    if (out && t?.direction === "out" && out.link === link && t.peer === from.login) {
      if (typeof msg.ack === "number" && Number.isSafeInteger(msg.ack)) {
        out.acked = Math.max(out.acked, msg.ack);
        out.wake?.();
      } else if (msg.ok === true) {
        outbound.delete(xfer);
        update(t, { state: "done", updatedAt: deps.now() });
      } else if (msg.abort === true) {
        failOut(xfer, "cancelled by the receiver");
      }
      return;
    }
    if (t?.direction === "in") onData(link, from, msg);
  }

  /** Writes `bytes` into a folder of their own under the clips folder and offers the file. */
  async function writeAndOffer(
    conv: string,
    name: string,
    bytes: Buffer,
    thread?: string,
  ): Promise<{ xfers: string[] }> {
    const dir = deps.clipsDir?.();
    if (dir === undefined) throw new Error("Clips are not available");
    if (!store.conversation(conv)) throw new Error("No such conversation");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700).catch(() => {});
    // A folder of its own per file keeps the name readable and never clashes.
    const sub = join(
      dir,
      randomId()
        .replace(/[^A-Za-z0-9]/g, "")
        .slice(0, 16) || "clip",
    );
    await mkdir(sub, { mode: 0o700 });
    const path = join(sub, name);
    await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
    void pruneClips().catch(() => 0);
    return service.offer({ conv, path, ...(thread === undefined ? {} : { thread }) });
  }

  const service: FilesService = {
    attach(link) {
      if (link.remote.stranger || attached.has(link)) return;
      let channel: ReturnType<PeerLink["channel"]>;
      try {
        channel = link.channel("file");
      } catch {
        return;
      }
      attached.add(link);
      channel.onMessage((text) => {
        try {
          onFileLabel(link, text);
        } catch (e) {
          logLimited(`collab files: ${e instanceof Error ? e.message : "error"}`);
        }
      });
      link.onClose(() => {
        for (const [xfer, st] of inbound)
          if (st.link === link) void failIn(xfer, "connection lost");
        for (const [xfer, st] of outbound) if (st.link === link) failOut(xfer, "connection lost");
      });
    },

    onFrame(link, from, msg) {
      const xfer = msg.xfer;
      switch (msg.t) {
        case "file-offer":
          return onOffer(link, from, msg);
        case "file-accept": {
          if (typeof xfer !== "string") return;
          const t = store.transfer(xfer);
          if (t?.direction !== "out" || t.peer !== from.login || t.state !== "offered") return;
          if (deps.now() - t.createdAt > FILE_OFFER_TTL_MS) {
            update(t, { state: "failed", error: "expired", updatedAt: deps.now() });
            return;
          }
          void stream(t, link);
          return;
        }
        case "file-decline": {
          if (typeof xfer !== "string") return;
          const t = store.transfer(xfer);
          if (t?.direction !== "out" || t.peer !== from.login || t.state !== "offered") return;
          update(t, { state: "declined", updatedAt: deps.now() });
          return;
        }
      }
    },

    async offer({ conv, path, thread }) {
      const self = deps.self();
      if (!self) throw new Error("Sign in to send files");
      const me = normalizeLogin(self);
      const c = store.conversation(conv);
      if (!c) throw new Error("No such conversation");
      if (typeof path !== "string" || !isAbsolute(path)) throw new Error("Choose a file");
      const info = await stat(path);
      if (!info.isFile()) throw new Error("Not a file");
      if (info.size > FILE_MAX_BYTES) throw new Error("Files are limited to 25 MiB");
      const hash = createHash("sha256");
      const fh = await open(path, fsc.O_RDONLY);
      try {
        for await (const chunk of fh.createReadStream()) hash.update(chunk as Buffer);
      } finally {
        await fh.close().catch(() => {});
      }
      const sha256 = hash.digest("hex");
      const name = sanitizeFileName(basename(path));
      const xfers: string[] = [];
      for (const login of c.members) {
        if (login === me) continue;
        const contact = store.contact(login);
        if (contact?.state !== "active") continue;
        const xfer = randomId();
        const now = deps.now();
        const row: TransferRow = {
          xfer,
          conv,
          peer: login,
          direction: "out",
          name,
          size: info.size,
          sha256,
          state: "offered",
          received: 0,
          path,
          createdAt: now,
          updatedAt: now,
        };
        if (busy(login, "out") >= FILE_CONCURRENT_MAX) {
          store.putTransfer({ ...row, state: "failed", error: "too many transfers" });
          continue;
        }
        store.putTransfer(row);
        xfers.push(xfer);
        try {
          const link = await deps.link(contact);
          const frame = { t: "file-offer", xfer, conv, name, size: info.size, sha256 };
          if (!sendOn(link, "chat", frame)) throw new Error("closed");
        } catch {
          store.updateTransfer(xfer, { state: "failed", error: "offline", updatedAt: deps.now() });
        }
      }
      deps.push({ conv });
      // One offer reached someone: the conversation gets its message (reactions, threads, pins).
      if (xfers.some((x) => store.transfer(x)?.state !== "failed")) {
        try {
          deps.announce?.(conv, { name, sha256 }, thread);
        } catch {
          // The file still went; only its message is missing.
        }
      }
      return { xfers };
    },

    async accept({ xfer }) {
      // The auto-accept got there first (or is under way): nothing left to do.
      if (autoAccepted.has(xfer)) return;
      // Or it already finished: a late click on a stale card is not a failure.
      const t = store.transfer(xfer);
      if (
        t?.direction === "in" &&
        (t.state === "accepted" || t.state === "streaming" || t.state === "done")
      )
        return;
      await acceptOffer(xfer);
    },

    async decline({ xfer }) {
      const t = store.transfer(xfer);
      if (t?.direction !== "in" || t.state !== "offered") throw new Error("No such file offer");
      update(t, { state: "declined", updatedAt: deps.now() });
      const contact = store.contact(t.peer);
      if (contact?.state !== "active") return;
      try {
        sendOn(await deps.link(contact), "chat", { t: "file-decline", xfer });
      } catch {
        // Offline: their offer simply expires.
      }
    },

    async offerClip({ conv, kind, data, thread }) {
      if (kind !== "voice" && kind !== "video") throw new Error("Unknown clip kind");
      if (typeof data !== "string" || data.length > Math.ceil(CLIP_MAX_BYTES / 3) * 4 + 4) {
        throw new Error("The clip is too long");
      }
      if (!B64_STRICT.test(data)) throw new Error("Not a clip");
      const bytes = Buffer.from(data, "base64");
      if (bytes.byteLength < 4 || bytes.byteLength > CLIP_MAX_BYTES) throw new Error("Not a clip");
      if (!bytes.subarray(0, 4).equals(WEBM_MAGIC)) throw new Error("Not a WebM clip");
      return writeAndOffer(conv, clipName(kind, new Date(deps.now())), bytes, thread);
    },

    async offerBytes({ conv, name, bytes, voice, thread }) {
      const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (buf.byteLength < 1 || buf.byteLength > FILE_MAX_BYTES) {
        throw new Error("Files are limited to 25 MiB");
      }
      if (voice === true) {
        if (buf.byteLength > CLIP_MAX_BYTES) throw new Error("The clip is too long");
        const webm = buf.subarray(0, 4).equals(WEBM_MAGIC);
        if (!webm && !isM4a(buf)) throw new Error("Not a voice message");
        const stamp = clipName("voice", new Date(deps.now())).replace(/\.webm$/, "");
        return writeAndOffer(conv, `${stamp}.${webm ? "webm" : "m4a"}`, buf, thread);
      }
      return writeAndOffer(conv, sanitizeFileName(name), buf, thread);
    },

    pruneClips: () => pruneClips(),

    async media({ xfer, offset, length }) {
      const t = typeof xfer === "string" ? store.transfer(xfer) : undefined;
      if (!t?.path) return undefined;
      const isClip = CLIP_NAME_RE.test(t.name);
      const maybeImage = !isClip && IMAGE_EXT_RE.test(t.name);
      if (!isClip && !maybeImage) return undefined;
      const cap = isClip ? CLIP_MAX_BYTES : IMAGE_MAX_BYTES;
      if (t.size > cap) return undefined;
      // Ours: the file we wrote. Theirs: only once every byte arrived and the hash matched.
      if (t.direction === "in" && t.state !== "done") return undefined;
      let bytes: Buffer;
      try {
        const info = await lstat(t.path);
        if (!info.isFile() || info.size > cap) return undefined;
        bytes = await readFile(t.path);
      } catch {
        return undefined;
      }
      let mime: string | undefined;
      if (isClip) {
        const voice = t.name.startsWith("voice-message-");
        if (t.name.endsWith(".m4a")) mime = isM4a(bytes) ? "audio/mp4" : undefined;
        else if (bytes.subarray(0, 4).equals(WEBM_MAGIC))
          mime = voice ? "audio/webm" : "video/webm";
      } else {
        mime = imageMime(t.name, bytes);
        // Unknown or huge pixel dimensions: a small file can decode to gigabytes.
        if (!imageSizeAllowed(imageDimensions(bytes))) mime = undefined;
      }
      if (mime === undefined) return undefined;
      const from = Number.isSafeInteger(offset) && (offset as number) >= 0 ? (offset as number) : 0;
      const len =
        Number.isSafeInteger(length) && (length as number) > 0
          ? Math.min(length as number, MEDIA_RANGE_MAX)
          : bytes.byteLength;
      return {
        mime,
        data: bytes.subarray(from, from + len).toString("base64"),
        size: bytes.byteLength,
      };
    },

    list(input) {
      return store
        .transfers()
        .filter((t) => input?.conv === undefined || t.conv === input.conv)
        .map(({ path, ...rest }) => ({
          ...rest,
          ...(rest.direction === "in" && rest.state === "done" && path ? { path } : {}),
        }));
    },

    async close() {
      for (const xfer of [...inbound.keys()]) await failIn(xfer, "interrupted");
      for (const xfer of [...outbound.keys()]) failOut(xfer, "interrupted");
    },
  };
  return service;
}
