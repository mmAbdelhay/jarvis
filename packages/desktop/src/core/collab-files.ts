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
import { createHash, type Hash, randomBytes } from "node:crypto";
import { constants as fsc } from "node:fs";
import { type FileHandle, link as fsLink, mkdir, open, stat, unlink } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { type Contact, normalizeLogin } from "@jarvis/core";
import type { CollabStore, PeerLink, TransferRow } from "@jarvis/platform";
import type { ChatFileHandler, ChatUpdate } from "./collab-chat.js";

export const FILE_MAX_BYTES = 25 * 1024 * 1024;
export const FILE_CHUNK_BYTES = 48 * 1024;
/** At most this many unfinished transfers per contact, each direction. */
export const FILE_CONCURRENT_MAX = 2;
export const FILE_OFFER_TTL_MS = 10 * 60_000;
const FILE_NAME_MAX = 200;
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
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
const NAME_STRIP = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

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
  notify(displayLogin: string): void;
  log?(line: string): void;
  randomId?(): string;
};

export type FilesService = ChatFileHandler & {
  /** Registers the `file` label on a contact link. Idempotent; strangers are ignored. */
  attach(link: PeerLink): void;
  /** Offers a local file to every reachable member of `conv` (one transfer each). */
  offer(input: { conv: string; path: string }): Promise<{ xfers: string[] }>;
  accept(input: { xfer: string }): Promise<void>;
  decline(input: { xfer: string }): Promise<void>;
  list(input?: { conv?: string }): TransferView[];
  /** Ends every transfer in progress (shutdown); their rows are marked failed. */
  close(): Promise<void>;
};

/** A file name that is safe as one path segment: no separators, no leading dots, no control
 *  characters, at most 200 characters (the extension kept when it can be). */
export function sanitizeFileName(raw: string): string {
  let name = raw
    .replace(NAME_STRIP, "")
    .replace(/[/\\:]/g, "_")
    .trim();
  name = name.replace(/^[.\s]+/, "");
  if (name.length > FILE_NAME_MAX) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    name = name.slice(0, FILE_NAME_MAX - ext.length) + ext;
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
    deps.push({ conv: t.conv });
  }

  async function failIn(xfer: string, error: string, tell?: PeerLink): Promise<void> {
    const st = inbound.get(xfer);
    inbound.delete(xfer);
    if (st) {
      st.ended = true;
      await st.fh.close().catch(() => {});
      await unlink(st.part).catch(() => {});
    }
    const t = store.transfer(xfer);
    if (t) update(t, { state: "failed", error, updatedAt: deps.now() });
    const link = tell ?? st?.link;
    if (link) sendOn(link, "file", { x: xfer, abort: true });
    if (t) logLimited(`collab files: a file from ${t.peer} failed (${error})`);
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
    deps.notify(from.displayLogin);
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
    if (msg.done === true) {
      st.chain = st.chain.then(() => finish(t, st));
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
        store.updateTransfer(xfer, { state: "streaming", received, updatedAt: deps.now() });
        deps.push({ conv: t.conv });
      }
    });
    st.chain = st.chain.catch(() => failIn(xfer, "write failed"));
  }

  async function finish(t: TransferRow, st: Inbound): Promise<void> {
    if (st.ended) return;
    if (st.received !== t.size) return failIn(t.xfer, "smaller than announced");
    if (st.hash.digest("hex") !== t.sha256) return failIn(t.xfer, "checksum mismatch");
    st.ended = true;
    inbound.delete(t.xfer);
    await st.fh.close();
    const final = await publish(resolve(st.part, ".."), t.name, st.part);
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
        if (n % ACK_EVERY === 0) {
          store.updateTransfer(t.xfer, { received: sent, updatedAt: deps.now() });
          deps.push({ conv: t.conv });
        }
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

  function onFileLabel(link: PeerLink, text: string): void {
    const from = activeByMbox(link.remote.mbox);
    if (!from || text.length > FILE_FRAME_MAX) return;
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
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

  return {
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

    async offer({ conv, path }) {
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
      return { xfers };
    },

    async accept({ xfer }) {
      const t = store.transfer(xfer);
      if (t?.direction !== "in" || t.state !== "offered") throw new Error("No such file offer");
      if (deps.now() - t.createdAt > FILE_OFFER_TTL_MS) {
        update(t, { state: "failed", error: "expired", updatedAt: deps.now() });
        throw new Error("That offer has expired");
      }
      const contact = store.contact(t.peer);
      if (contact?.state !== "active") throw new Error("Not a contact");
      const link = await deps.link(contact);
      const dir = join(deps.downloadsRoot(), contact.login);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const part = join(dir, `.${xfer}.part`);
      if (resolve(part).slice(0, resolve(dir).length) !== resolve(dir)) throw new Error("bad path");
      const fh = await open(part, "wx", 0o600);
      inbound.set(xfer, {
        link,
        fh,
        part,
        hash: createHash("sha256"),
        next: 0,
        received: 0,
        chain: Promise.resolve(),
        ended: false,
      });
      update(t, { state: "accepted", path: part, updatedAt: deps.now() });
      if (!sendOn(link, "chat", { t: "file-accept", xfer })) {
        await failIn(xfer, "offline");
        throw new Error("The sender is offline");
      }
      // An empty file has no chunks: the sender's `done` finishes it.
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
}
