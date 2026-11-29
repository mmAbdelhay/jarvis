// Live co-editing (B4) in the daemon. The owner's Jarvis is the authority: it loads the shared
// files from its own working tree into one Y.Doc each, relays every update in a star (owner in
// the middle, up to four people), writes the merged text back to disk (debounced, atomic, only to
// the files that were shared and only inside the project) and folds changes made on disk outside
// the session back in. A participant's Jarvis mirrors the docs for its local editor and never
// touches its disk. Both ends talk over the `coedit` PeerLink label; local editors (the
// jarvis-coedit extension in code-server) talk to `editor()` over the loopback socket.
//
// Everything that arrives on a link is untrusted: frames are size-capped and parsed strictly
// (core/collab/coedit.ts), rate-limited per sender, checked against the session's file list, and
// every update is decoded and refused unless it is plain text in the root Y.Text, under the doc
// cap, made under a Yjs client id that sender owns. The role is re-read on every frame. No
// Electron imports.
import { randomBytes } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import {
  COEDIT_MAX_FILES,
  COEDIT_MAX_FRAME_BYTES,
  COEDIT_MAX_FRAMES_PER_SEC,
  COEDIT_MAX_PEOPLE,
  COEDIT_WRITE_DEBOUNCE_MS,
  type CoeditFrame,
  type CoeditParticipant,
  type CoeditPeer,
  type CoeditRateLimiter,
  type CoeditSession,
  type Contact,
  createCoeditRateLimiter,
  createCoeditSession,
  decide,
  type KickReason,
  normalizeLogin,
  parseCoeditFrame,
  roleFor,
  type Selection,
  textFileRejection,
  validateSharedPath,
} from "@jarvis/core";
import { type CollabStore, type PeerLink, writeFileAtomic } from "@jarvis/platform";
import * as Y from "yjs";
import {
  applyChecked,
  checkUpdate,
  chunkUpdate,
  createReassembler,
  fitsDocCap,
  fromB64,
  minimalReplace,
  textOf,
} from "./coedit-doc.js";

export const COEDIT_LABEL = "coedit";
const MAX_WAIT_MS = 2_000;
const POLL_MS = 1_000;
/** Yjs client ids one person may introduce in a session (one per editor window, roughly). */
const MAX_CLAIMS_PER_PERSON = 64;
/** All shared files of one session together. */
const MAX_SESSION_BYTES = 16 * 1024 * 1024;
const MAX_OPEN_PATHS = 256;
const MAX_OPEN_PATH_CHARS = 4096;
const INVITE_TTL_MS = 10 * 60_000;
const MAX_INVITATIONS = 8;
const JOIN_TIMEOUT_MS = 20_000;
/** The owner relays for up to four people, so its frames may come four times as fast. */
const OWNER_FRAMES_PER_SEC = COEDIT_MAX_FRAMES_PER_SEC * COEDIT_MAX_PEOPLE;

export type CoeditFs = {
  realpath(p: string): Promise<string>;
  lstat(p: string): Promise<Pick<Stats, "isFile" | "isSymbolicLink" | "mode" | "size" | "mtimeMs">>;
  readFile(p: string): Promise<Uint8Array>;
  writeAtomic(p: string, data: string, mode: number): Promise<void>;
};

const nodeFs: CoeditFs = {
  realpath: (p) => realpath(p),
  lstat: (p) => lstat(p),
  readFile: (p) => readFile(p),
  writeAtomic: writeFileAtomic,
};

export type CoeditProject = { name: string; path: string; key?: string };

export type CoeditDeps = {
  store: Pick<CollabStore, "contacts" | "contact">;
  /** Our own GitHub login, or undefined when signed out. */
  self(): string | undefined;
  /** jarvis.yaml projects with their collab keys. */
  projects(): Promise<CoeditProject[]>;
  /** The live PeerLink to a contact, dialling when needed. */
  link(mbox: string): Promise<PeerLink>;
  /** True when git ignores `rel` inside `root`. */
  isIgnored(root: string, rel: string): Promise<boolean>;
  /** Desktop notification plus phone push. */
  notify(body: string): void;
  /** `coedit:update` to the renderer and phones. */
  push(status: CoeditStatus): void;
  fs?: CoeditFs;
  now?(): number;
  randomSid?(): string;
  timing?: { debounceMs?: number; maxWaitMs?: number; pollMs?: number; joinTimeoutMs?: number };
  log?(line: string): void;
};

export type CoeditOwnedStatus = {
  sid: string;
  project: string;
  projectKey: string;
  files: string[];
  participants: CoeditParticipant[];
  /** Shared files changed on disk outside the session (merged, or no longer saved). */
  conflicts: string[];
};
export type CoeditJoinedStatus = {
  sid: string;
  owner: string;
  projectKey: string;
  files: string[];
  color: number;
  peers: CoeditPeer[];
  ready: boolean;
};
export type CoeditInvitation = {
  sid: string;
  owner: string;
  projectKey: string;
  files: string[];
  expiresAt: number;
};
export type CoeditStatus = {
  owned: CoeditOwnedStatus[];
  joined: CoeditJoinedStatus[];
  invitations: CoeditInvitation[];
};

export type StartReason =
  | "signed-out"
  | "no-project"
  | "no-project-key"
  | "already-sharing"
  | "no-files"
  | "too-large"
  | "file-refused";
export type StartResult =
  | { ok: true; sid: string }
  | { ok: false; reason: StartReason; file?: string; why?: string };
export type InviteReason =
  | "no-session"
  | "no-contact"
  | "no-role"
  | "offline"
  | "ended"
  | "full"
  | "self"
  | "already";

export type JoinReason =
  | "no-invitation"
  | "signed-out"
  | "no-local-project"
  | "already"
  | "offline"
  | "timeout"
  | "ended"
  | "not-invited"
  | "no-role"
  | "full"
  | "unknown";

/** One local editor connection (already authenticated by the socket). */
export type EditorPeer = { send(text: string): void; close(): void };
export type EditorHandle = { message(text: string): void; closed(): void };

export type Coedit = {
  /** Registers the `coedit` channel on a non-stranger link. Idempotent. */
  attach(link: PeerLink): void;
  /** A contact's role or state changed (or the contact is gone): re-check its seats now. */
  roleChanged(login: string, projectKey?: string): void;
  start(input: { project: string; files: string[] | "open" }): Promise<StartResult>;
  invite(input: {
    sid: string;
    login: string;
  }): Promise<{ ok: true } | { ok: false; reason: InviteReason }>;
  kick(input: { sid: string; login: string }): Promise<{ ok: boolean }>;
  end(input: { sid: string }): Promise<{ ok: boolean }>;
  /** Participant: joins a session we were invited to (needs a local checkout of the project). */
  join(input: { sid: string }): Promise<{ ok: true } | { ok: false; reason: JoinReason }>;
  leave(input: { sid: string }): Promise<{ ok: boolean }>;
  status(): CoeditStatus;
  editor(peer: EditorPeer): EditorHandle;
  close(): Promise<void>;
};

type EditorConn = {
  peer: EditorPeer;
  /** `${sid}\0${doc}` this editor asked for (sent `sv`); it gets every update on them. */
  subs: Set<string>;
  /** Docs this editor showed a cursor in, cleared for the others when it goes. */
  cursors: Set<string>;
  reasm: ReturnType<typeof createReassembler>;
  open: string[];
};

type OwnedDoc = {
  rel: string;
  /** The file's real path, checked to be inside the project at load. */
  abs: string;
  doc: Y.Doc;
  lastDisk: string;
  mode: number;
  stat: { mtimeMs: number; size: number };
  gone: boolean;
  timer?: ReturnType<typeof setTimeout>;
  dirtySince?: number;
  chain: Promise<void>;
};

type Person = { login: string; mbox: string; reasm: ReturnType<typeof createReassembler> };

type Owned = {
  session: CoeditSession;
  project: string;
  root: string;
  rootReal: string;
  docs: Map<string, OwnedDoc>;
  /** Joined participants, by login. */
  people: Map<string, Person>;
  /** Mailbox of every invited or joined login. */
  mboxes: Map<string, string>;
  /** Yjs client id -> the login that introduced it. */
  claims: Map<number, string>;
  conflicts: Set<string>;
  poll?: ReturnType<typeof setInterval>;
  ended: boolean;
};

type Invitation = {
  sid: string;
  owner: string;
  ownerDisplay: string;
  ownerMbox: string;
  projectKey: string;
  files: string[];
  expiresAt: number;
};

/** A session we joined as a participant: docs mirrored from the owner, never written to disk. */
type Joined = {
  sid: string;
  owner: string;
  ownerDisplay: string;
  ownerMbox: string;
  projectKey: string;
  root: string;
  me: string;
  files: string[];
  color: number;
  peers: CoeditPeer[];
  docs: Map<string, Y.Doc>;
  /** Docs whose initial state has arrived. */
  ready: Set<string>;
  reasm: ReturnType<typeof createReassembler>;
  limiter: CoeditRateLimiter;
  state: "joining" | "joined" | "gone";
  settle?: (r: { ok: true } | { ok: false; reason: JoinReason }) => void;
  timer?: ReturnType<typeof setTimeout>;
};

const LOAD = Symbol("load");
const FROM_OWNER = Symbol("owner");
const DISK = Symbol("disk");
const key = (sid: string, doc: string): string => `${sid}\0${doc}`;
const errCode = (e: unknown): string | undefined =>
  typeof e === "object" && e !== null && "code" in e
    ? String((e as { code: unknown }).code)
    : undefined;

type LoadFailure = { ok: false; why: string };
type Loaded = {
  ok: true;
  rel: string;
  abs: string;
  text: string;
  mode: number;
  stat: { mtimeMs: number; size: number };
};

export function createCoedit(deps: CoeditDeps): Coedit {
  const fs = deps.fs ?? nodeFs;
  const now = deps.now ?? Date.now;
  const debounceMs = deps.timing?.debounceMs ?? COEDIT_WRITE_DEBOUNCE_MS;
  const maxWaitMs = deps.timing?.maxWaitMs ?? MAX_WAIT_MS;
  const pollMs = deps.timing?.pollMs ?? POLL_MS;
  const randomSid = deps.randomSid ?? (() => randomBytes(16).toString("base64url"));
  const log = (line: string): void => deps.log?.(`coedit: ${line}`);

  const owned = new Map<string, Owned>();
  const invitations = new Map<string, Invitation>();
  const joinedSessions = new Map<string, Joined>();
  const editors = new Set<EditorConn>();
  const links = new Map<string, PeerLink>();
  const attached = new WeakSet<PeerLink>();
  /** Frames from each contact's mailbox to our owned sessions. */
  const inbound = new Map<string, CoeditRateLimiter>();
  let closed = false;

  // ---- plumbing ----

  const changed = (): void => {
    try {
      deps.push(status());
    } catch (e) {
      log(`push failed: ${e instanceof Error ? e.message : "error"}`);
    }
  };

  function sendLink(mbox: string, frame: CoeditFrame): void {
    const link = links.get(mbox);
    if (link === undefined) return;
    try {
      link.channel(COEDIT_LABEL).send(JSON.stringify(frame));
    } catch (e) {
      log(`send failed: ${e instanceof Error ? e.message : "error"}`);
    }
  }

  function sendEditor(conn: EditorConn, frame: unknown): void {
    try {
      conn.peer.send(JSON.stringify(frame));
    } catch {
      // A dead editor socket is cleaned up by its close.
    }
  }

  const upFrames = (sid: string, doc: string, update: Uint8Array): CoeditFrame[] =>
    chunkUpdate(update).map((c) => ({ t: "up", sid, doc, ...c }));

  function activeContact(mbox: string): Contact | undefined {
    const c = deps.store.contacts().find((x) => x.mbox === mbox);
    return c?.state === "active" ? c : undefined;
  }

  function limiterFor(map: Map<string, CoeditRateLimiter>, k: string, perSec: number) {
    let l = map.get(k);
    if (l === undefined) {
      l = createCoeditRateLimiter({ perSec });
      map.set(k, l);
    }
    return l;
  }

  // ---- what editors see ----

  type EditorSession = {
    sid: string;
    root: string;
    files: string[];
    role: "owner" | "participant";
    me: CoeditPeer;
    peers: CoeditPeer[];
  };

  function ownedPeers(o: Owned): CoeditPeer[] {
    return [
      { login: o.session.owner, color: 0 },
      ...o.session
        .participants()
        .filter((p) => p.state === "joined")
        .map((p) => ({ login: p.login, color: p.color })),
    ];
  }

  function editorSessions(): EditorSession[] {
    const out: EditorSession[] = [];
    for (const o of owned.values()) {
      if (o.ended) continue;
      out.push({
        sid: o.session.sid,
        root: o.root,
        files: [...o.session.files],
        role: "owner",
        me: { login: o.session.owner, color: 0 },
        peers: ownedPeers(o),
      });
    }
    for (const j of joinedSessions.values()) {
      if (!isReady(j)) continue;
      out.push({
        sid: j.sid,
        root: j.root,
        files: [...j.files],
        role: "participant",
        me: { login: j.me, color: j.color },
        peers: j.peers,
      });
    }
    return out;
  }

  const isReady = (j: Joined): boolean => j.state === "joined" && j.ready.size === j.docs.size;

  function sessionsChanged(): void {
    const frame = { t: "sessions", sessions: editorSessions() };
    for (const conn of editors) sendEditor(conn, frame);
  }

  // ---- owner: disk ----

  async function loadFile(rootReal: string, rel: string): Promise<Loaded | LoadFailure> {
    const v = validateSharedPath(rel);
    if (!v.ok) return { ok: false, why: v.reason };
    const candidate = `${rootReal}${sep}${rel.split("/").join(sep)}`;
    let st: Awaited<ReturnType<CoeditFs["lstat"]>>;
    try {
      st = await fs.lstat(candidate);
    } catch (e) {
      return { ok: false, why: errCode(e) === "ENOENT" ? "missing" : "unreadable" };
    }
    if (!st.isFile() || st.isSymbolicLink()) return { ok: false, why: "not-a-file" };
    let abs: string;
    try {
      abs = await fs.realpath(candidate);
    } catch {
      return { ok: false, why: "unreadable" };
    }
    const inside = relative(rootReal, abs);
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
      return { ok: false, why: "outside" };
    }
    if (inside.split(sep).some((s) => s.toLowerCase() === ".git")) return { ok: false, why: "git" };
    try {
      if (await deps.isIgnored(rootReal, rel)) return { ok: false, why: "ignored" };
    } catch {
      return { ok: false, why: "ignored" };
    }
    let bytes: Uint8Array;
    try {
      bytes = await fs.readFile(abs);
    } catch {
      return { ok: false, why: "unreadable" };
    }
    const rejection = textFileRejection(bytes);
    if (rejection !== undefined) return { ok: false, why: rejection };
    return {
      ok: true,
      rel,
      abs,
      text: new TextDecoder().decode(bytes),
      mode: st.mode & 0o777,
      stat: { mtimeMs: st.mtimeMs, size: st.size },
    };
  }

  function conflict(o: Owned, od: OwnedDoc, body: string): void {
    o.conflicts.add(od.rel);
    deps.notify(body);
    changed();
  }

  function markGone(o: Owned, od: OwnedDoc, why: string): void {
    if (od.gone) return;
    od.gone = true;
    clearTimeout(od.timer);
    conflict(o, od, `Live session: ${od.rel} ${why} outside the session; it is no longer saved`);
  }

  /** Folds the disk text `d` into the doc: the change since the last read or write, applied as an
   *  edit from "disk". Session edits not yet written keep their place when the two do not overlap;
   *  where they do, the disk wins and a conflict is reported. */
  function mergeDisk(o: Owned, od: OwnedDoc, d: string): void {
    const ytext = textOf(od.doc);
    const t = ytext.toString();
    const l = od.lastDisk;
    od.lastDisk = d;
    if (d === t || d === l) return;
    const disk = minimalReplace(l, d);
    const ours = minimalReplace(l, t);
    let at = disk.index;
    let remove = disk.remove;
    let insert = disk.insert;
    if (t !== l) {
      if (
        disk.index >= ours.index + ours.remove &&
        !(ours.remove === 0 && disk.index === ours.index)
      ) {
        at = disk.index + ours.insert.length - ours.remove;
      } else if (
        disk.index + disk.remove <= ours.index &&
        !(disk.remove === 0 && disk.index === ours.index)
      ) {
        at = disk.index;
      } else {
        const all = minimalReplace(t, d);
        at = all.index;
        remove = all.remove;
        insert = all.insert;
      }
    }
    od.doc.transact(() => {
      if (remove > 0) ytext.delete(at, remove);
      if (insert !== "") ytext.insert(at, insert);
    }, DISK);
    if (t !== l)
      conflict(
        o,
        od,
        `Live session: ${od.rel} was changed on disk during the session; the change was merged`,
      );
  }

  /** Reads the file when it changed since we last saw it; false when it is gone. */
  async function readDisk(o: Owned, od: OwnedDoc): Promise<boolean> {
    let st: Awaited<ReturnType<CoeditFs["lstat"]>>;
    try {
      st = await fs.lstat(od.abs);
    } catch (e) {
      if (errCode(e) === "ENOENT") markGone(o, od, "was deleted");
      return false;
    }
    if (!st.isFile() || st.isSymbolicLink()) {
      markGone(o, od, "was replaced");
      return false;
    }
    if (st.mtimeMs === od.stat.mtimeMs && st.size === od.stat.size) return true;
    let bytes: Uint8Array;
    try {
      bytes = await fs.readFile(od.abs);
    } catch {
      return false;
    }
    if (od.gone) return false;
    if (textFileRejection(bytes) !== undefined) {
      markGone(o, od, "stopped being a shareable text file");
      return false;
    }
    od.stat = { mtimeMs: st.mtimeMs, size: st.size };
    mergeDisk(o, od, new TextDecoder().decode(bytes));
    return true;
  }

  async function writeNow(o: Owned, od: OwnedDoc): Promise<void> {
    if (od.gone) return;
    if (!(await readDisk(o, od))) return;
    const text = textOf(od.doc).toString();
    if (text === od.lastDisk) return;
    // The path must still resolve to itself inside the project (no directory swapped for a link).
    let real: string;
    try {
      real = await fs.realpath(od.abs);
    } catch {
      return markGone(o, od, "was moved");
    }
    const inside = relative(o.rootReal, real);
    if (real !== od.abs || inside.startsWith("..") || isAbsolute(inside)) {
      return markGone(o, od, "was moved");
    }
    try {
      await fs.writeAtomic(od.abs, text, od.mode);
      od.lastDisk = text;
      const st = await fs.lstat(od.abs);
      od.stat = { mtimeMs: st.mtimeMs, size: st.size };
    } catch (e) {
      log(`write failed: ${errCode(e) ?? "error"}`);
    }
  }

  function queue(od: OwnedDoc, job: () => Promise<void>): Promise<void> {
    od.chain = od.chain.then(job).catch((e: unknown) => {
      log(`disk: ${e instanceof Error ? e.message : "error"}`);
    });
    return od.chain;
  }

  function scheduleWrite(o: Owned, od: OwnedDoc): void {
    if (od.gone || o.ended) return;
    const t = now();
    od.dirtySince ??= t;
    clearTimeout(od.timer);
    const wait = Math.max(0, Math.min(debounceMs, maxWaitMs - (t - od.dirtySince)));
    od.timer = setTimeout(() => {
      od.timer = undefined;
      od.dirtySince = undefined;
      void queue(od, () => writeNow(o, od));
    }, wait);
    od.timer.unref?.();
  }

  // ---- owner: relay ----

  function onOwnedUpdate(o: Owned, od: OwnedDoc, update: Uint8Array, origin: unknown): void {
    if (o.ended) return;
    const k = key(o.session.sid, od.rel);
    const frames = upFrames(o.session.sid, od.rel, update);
    for (const conn of editors) {
      if (conn !== origin && conn.subs.has(k)) for (const f of frames) sendEditor(conn, f);
    }
    for (const p of o.people.values()) {
      if (p !== origin) for (const f of frames) sendLink(p.mbox, f);
    }
    if (origin !== LOAD) scheduleWrite(o, od);
  }

  function relayCursor(o: Owned, frame: CoeditFrame & { t: "cur" }, from: unknown): void {
    const k = key(o.session.sid, frame.doc);
    for (const conn of editors) if (conn !== from && conn.subs.has(k)) sendEditor(conn, frame);
    for (const p of o.people.values()) if (p !== from) sendLink(p.mbox, frame);
  }

  function broadcastPeers(o: Owned): void {
    const peers = ownedPeers(o);
    for (const p of o.people.values()) sendLink(p.mbox, { t: "peers", sid: o.session.sid, peers });
    sessionsChanged();
  }

  function dropSeat(o: Owned, login: string, reason?: KickReason): void {
    const removed = reason === undefined ? o.session.leave(login) : o.session.kick(login);
    if (!removed) return;
    const mbox = o.mboxes.get(login);
    o.mboxes.delete(login);
    const person = o.people.get(login);
    o.people.delete(login);
    for (const [id, who] of o.claims) if (who === login) o.claims.delete(id);
    if (reason !== undefined && mbox !== undefined) {
      sendLink(mbox, { t: "kicked", sid: o.session.sid, reason });
    }
    if (person !== undefined) broadcastPeers(o);
    changed();
  }

  /** Applies an update from `login` (a participant, or the owner's own editor). */
  function applyFrom(
    o: Owned,
    od: OwnedDoc,
    bytes: Uint8Array,
    login: string,
    origin: unknown,
  ): boolean {
    const check = checkUpdate(bytes);
    if (!check.ok) return false;
    let mine = 0;
    for (const [, who] of o.claims) if (who === login) mine++;
    for (const id of check.clients) {
      const who = o.claims.get(id);
      if (who !== undefined && who !== login) return false;
      if (who === undefined) {
        if (++mine > MAX_CLAIMS_PER_PERSON) return false;
      }
    }
    if (!fitsDocCap(od.doc, check.inserted, bytes.byteLength)) return false;
    for (const id of check.clients) if (!o.claims.has(id)) o.claims.set(id, login);
    if (applyChecked(od.doc, bytes, origin).pending) log("dropped an update with missing history");
    return true;
  }

  function handleOwned(o: Owned, link: PeerLink, c: Contact, f: CoeditFrame): void {
    const login = c.login;
    const sid = o.session.sid;
    const role = roleFor(c, o.session.projectKey);
    if (f.t === "join") {
      const r = o.session.join(login, role);
      if (!r.ok) {
        link.channel(COEDIT_LABEL).send(JSON.stringify({ t: "denied", sid, reason: r.reason }));
        if (r.reason === "no-role") dropSeat(o, login);
        return;
      }
      if (o.mboxes.get(login) !== link.remote.mbox) {
        dropSeat(o, login);
        return;
      }
      const person: Person = { login, mbox: link.remote.mbox, reasm: createReassembler() };
      o.people.set(login, person);
      sendLink(person.mbox, {
        t: "joined",
        sid,
        files: [...o.session.files],
        color: r.color,
        peers: ownedPeers(o),
      });
      for (const od of o.docs.values()) {
        for (const fr of upFrames(sid, od.rel, Y.encodeStateAsUpdate(od.doc)))
          sendLink(person.mbox, fr);
      }
      broadcastPeers(o);
      deps.notify(`@${c.displayLogin} joined your live session`);
      changed();
      return;
    }
    if (f.t === "leave") {
      dropSeat(o, login);
      return;
    }
    const person = o.people.get(login);
    if (person === undefined || person.mbox !== link.remote.mbox) return;
    // R-B4-3: the role is re-read on every frame; losing it ends the seat at once.
    if (!o.session.mayEdit(login, role)) {
      dropSeat(o, login, "no-role");
      return;
    }
    if (f.t !== "sv" && f.t !== "up" && f.t !== "cur") return;
    const od = o.docs.get(f.doc);
    if (od === undefined) {
      log(`dropped a frame for a file that is not shared`);
      return;
    }
    if (f.t === "sv") {
      let diff: Uint8Array;
      try {
        diff = Y.encodeStateAsUpdate(od.doc, fromB64(f.d));
      } catch {
        return;
      }
      for (const fr of upFrames(sid, od.rel, diff)) sendLink(person.mbox, fr);
      return;
    }
    if (f.t === "up") {
      const bytes = person.reasm.push(od.rel, f);
      if (bytes === undefined) return;
      if (bytes === "bad" || !applyFrom(o, od, bytes, login, person)) {
        log(`refused an update from @${login}`);
        dropSeat(o, login, "kicked");
      }
      return;
    }
    if (f.who !== undefined || f.color !== undefined) return;
    const color = o.session.participants().find((p) => p.login === login)?.color ?? 0;
    relayCursor(o, { t: "cur", sid, doc: f.doc, sel: f.sel, who: login, color }, person);
  }

  // ---- links ----

  function onFrame(link: PeerLink, text: string): void {
    if (closed || text.length > COEDIT_MAX_FRAME_BYTES) return;
    const f = parseCoeditFrame(text);
    if (f === undefined) return;
    const c = activeContact(link.remote.mbox);
    if (c === undefined) return;
    const o = owned.get(f.sid);
    if (o !== undefined && !o.ended) {
      if (!limiterFor(inbound, link.remote.mbox, COEDIT_MAX_FRAMES_PER_SEC).take(now())) {
        if (o.session.isJoined(c.login)) dropSeat(o, c.login, "rate");
        return;
      }
      handleOwned(o, link, c, f);
      return;
    }
    const j = joinedSessions.get(f.sid);
    if (j !== undefined && j.ownerMbox === link.remote.mbox) {
      handleJoined(j, f);
      return;
    }
    if (f.t === "invite") {
      if (limiterFor(inbound, link.remote.mbox, COEDIT_MAX_FRAMES_PER_SEC).take(now())) {
        onInvite(c, f);
      }
      return;
    }
    const inv = invitations.get(f.sid);
    if (inv?.ownerMbox === link.remote.mbox && (f.t === "kicked" || f.t === "end")) {
      invitations.delete(f.sid);
      changed();
    }
  }

  // ---- participant ----

  function pruneInvitations(): void {
    const t = now();
    for (const [sid, inv] of invitations) if (inv.expiresAt <= t) invitations.delete(sid);
  }

  function onInvite(c: Contact, f: CoeditFrame & { t: "invite" }): void {
    if (joinedSessions.has(f.sid)) return;
    pruneInvitations();
    invitations.delete(f.sid);
    invitations.set(f.sid, {
      sid: f.sid,
      owner: c.login,
      ownerDisplay: c.displayLogin,
      ownerMbox: c.mbox,
      projectKey: f.project,
      files: f.files,
      expiresAt: now() + INVITE_TTL_MS,
    });
    while (invitations.size > MAX_INVITATIONS) {
      const oldest = invitations.keys().next().value;
      if (oldest === undefined) break;
      invitations.delete(oldest);
    }
    deps.notify(`@${c.displayLogin} invited you to a live session on ${f.project}`);
    changed();
  }

  function teardownJoined(j: Joined, note?: string): void {
    if (j.state === "gone") return;
    const wasJoining = j.state === "joining";
    j.state = "gone";
    clearTimeout(j.timer);
    joinedSessions.delete(j.sid);
    for (const d of j.docs.values()) d.destroy();
    j.reasm.clear();
    for (const conn of editors) {
      sendEditor(conn, { t: "end", sid: j.sid });
      for (const k of [...conn.subs]) if (k.startsWith(`${j.sid}\0`)) conn.subs.delete(k);
      for (const k of [...conn.cursors]) if (k.startsWith(`${j.sid}\0`)) conn.cursors.delete(k);
    }
    if (wasJoining) j.settle?.({ ok: false, reason: "ended" });
    if (note !== undefined) deps.notify(note);
    sessionsChanged();
    changed();
  }

  function onJoinedUpdate(j: Joined, rel: string, update: Uint8Array, origin: unknown): void {
    if (j.state !== "joined") return;
    const k = key(j.sid, rel);
    const frames = upFrames(j.sid, rel, update);
    for (const conn of editors) {
      if (conn !== origin && conn.subs.has(k)) for (const f of frames) sendEditor(conn, f);
    }
    if (origin !== FROM_OWNER) for (const f of frames) sendLink(j.ownerMbox, f);
  }

  function handleJoined(j: Joined, f: CoeditFrame): void {
    if (!j.limiter.take(now())) {
      sendLink(j.ownerMbox, { t: "leave", sid: j.sid });
      teardownJoined(j, `Left @${j.ownerDisplay}'s live session: too many messages`);
      return;
    }
    switch (f.t) {
      case "joined": {
        if (j.state !== "joining") return;
        j.state = "joined";
        clearTimeout(j.timer);
        j.files = f.files;
        j.color = f.color;
        j.peers = f.peers;
        for (const rel of f.files) {
          const doc = new Y.Doc();
          doc.on("update", (u: Uint8Array, origin: unknown) => onJoinedUpdate(j, rel, u, origin));
          j.docs.set(rel, doc);
        }
        j.settle?.({ ok: true });
        if (isReady(j)) sessionsChanged();
        changed();
        return;
      }
      case "denied":
        if (j.state !== "joining") return;
        j.state = "gone";
        clearTimeout(j.timer);
        joinedSessions.delete(j.sid);
        j.settle?.({ ok: false, reason: f.reason });
        changed();
        return;
      case "kicked":
        teardownJoined(j, `You were removed from @${j.ownerDisplay}'s live session`);
        return;
      case "end":
        teardownJoined(j, `@${j.ownerDisplay} ended the live session`);
        return;
      case "peers":
        if (j.state !== "joined") return;
        j.peers = f.peers;
        sessionsChanged();
        changed();
        return;
      case "up": {
        if (j.state !== "joined") return;
        const doc = j.docs.get(f.doc);
        if (doc === undefined) return;
        const bytes = j.reasm.push(f.doc, f);
        if (bytes === undefined) return;
        const check = bytes === "bad" ? undefined : checkUpdate(bytes);
        if (bytes === "bad" || !check?.ok || !fitsDocCap(doc, check.inserted, bytes.byteLength)) {
          log("refused an update from the owner");
          return;
        }
        applyChecked(doc, bytes, FROM_OWNER);
        const before = isReady(j);
        j.ready.add(f.doc);
        if (!before && isReady(j)) {
          sessionsChanged();
          changed();
        }
        return;
      }
      case "cur": {
        if (j.state !== "joined" || f.who === undefined || !j.docs.has(f.doc)) return;
        const k = key(j.sid, f.doc);
        for (const conn of editors) if (conn.subs.has(k)) sendEditor(conn, f);
        return;
      }
      default:
        return;
    }
  }

  function editorJoined(j: Joined, conn: EditorConn, f: CoeditFrame): void {
    if (j.state !== "joined") return;
    if (f.t !== "sv" && f.t !== "up" && f.t !== "cur") return;
    const doc = j.docs.get(f.doc);
    if (doc === undefined) return;
    const k = key(j.sid, f.doc);
    if (f.t === "sv") {
      conn.subs.add(k);
      let diff: Uint8Array;
      try {
        diff = Y.encodeStateAsUpdate(doc, fromB64(f.d));
      } catch {
        return;
      }
      for (const fr of upFrames(j.sid, f.doc, diff)) sendEditor(conn, fr);
      return;
    }
    if (f.t === "up") {
      const bytes = conn.reasm.push(k, f);
      if (bytes === undefined) return;
      const check = bytes === "bad" ? undefined : checkUpdate(bytes);
      if (bytes === "bad" || !check?.ok || !fitsDocCap(doc, check.inserted, bytes.byteLength)) {
        log("refused an update from the local editor");
        return;
      }
      applyChecked(doc, bytes, conn);
      return;
    }
    if (f.who !== undefined || f.color !== undefined) return;
    if (f.sel.length > 0) conn.cursors.add(k);
    else conn.cursors.delete(k);
    sendLink(j.ownerMbox, { t: "cur", sid: j.sid, doc: f.doc, sel: f.sel });
  }

  function linkClosed(link: PeerLink): void {
    const mbox = link.remote.mbox;
    if (links.get(mbox) !== link) return;
    links.delete(mbox);
    inbound.delete(mbox);
    for (const o of owned.values()) {
      for (const p of [...o.people.values()]) if (p.mbox === mbox) dropSeat(o, p.login);
    }
    for (const j of [...joinedSessions.values()]) {
      if (j.ownerMbox === mbox) {
        teardownJoined(j, `Lost the connection to @${j.ownerDisplay}'s live session`);
      }
    }
  }

  // ---- editors ----

  function relOf(o: Owned, abs: string): string | undefined {
    for (const base of [o.root, o.rootReal]) {
      const r = relative(base, abs);
      if (r !== "" && !r.startsWith("..") && !isAbsolute(r)) return r.split(sep).join("/");
    }
    return undefined;
  }

  function editorOwned(o: Owned, conn: EditorConn, f: CoeditFrame): void {
    if (f.t !== "sv" && f.t !== "up" && f.t !== "cur") return;
    const od = o.docs.get(f.doc);
    if (od === undefined) return;
    const sid = o.session.sid;
    const k = key(sid, f.doc);
    if (f.t === "sv") {
      conn.subs.add(k);
      let diff: Uint8Array;
      try {
        diff = Y.encodeStateAsUpdate(od.doc, fromB64(f.d));
      } catch {
        return;
      }
      for (const fr of upFrames(sid, f.doc, diff)) sendEditor(conn, fr);
      return;
    }
    if (f.t === "up") {
      const bytes = conn.reasm.push(k, f);
      if (bytes === undefined) return;
      if (bytes === "bad" || !applyFrom(o, od, bytes, o.session.owner, conn)) {
        log("refused an update from the local editor");
      }
      return;
    }
    if (f.who !== undefined || f.color !== undefined) return;
    if (f.sel.length > 0) conn.cursors.add(k);
    else conn.cursors.delete(k);
    relayCursor(o, { t: "cur", sid, doc: f.doc, sel: f.sel, who: o.session.owner, color: 0 }, conn);
  }

  function parseOpen(text: string): string[] | undefined {
    let o: unknown;
    try {
      o = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (typeof o !== "object" || o === null || (o as { t?: unknown }).t !== "open")
      return undefined;
    const files = (o as { files?: unknown }).files;
    if (!Array.isArray(files) || files.length > MAX_OPEN_PATHS) return undefined;
    const ok = files.every(
      (p) =>
        typeof p === "string" &&
        p.length <= MAX_OPEN_PATH_CHARS &&
        isAbsolute(p) &&
        !p.includes("\0"),
    );
    return ok ? (files as string[]) : undefined;
  }

  // ---- owner: lifecycle ----

  async function endOwned(o: Owned): Promise<void> {
    if (o.ended) return;
    o.ended = true;
    const sid = o.session.sid;
    for (const mbox of o.mboxes.values()) sendLink(mbox, { t: "end", sid });
    o.session.end();
    clearInterval(o.poll);
    for (const conn of editors) {
      sendEditor(conn, { t: "end", sid });
      for (const k of [...conn.subs]) if (k.startsWith(`${sid}\0`)) conn.subs.delete(k);
      for (const k of [...conn.cursors]) if (k.startsWith(`${sid}\0`)) conn.cursors.delete(k);
    }
    // One last write of what the session holds, then nothing more touches the disk.
    await Promise.all(
      [...o.docs.values()].map((od) => {
        clearTimeout(od.timer);
        return queue(od, () => writeNow(o, od));
      }),
    );
    for (const od of o.docs.values()) {
      od.gone = true;
      od.doc.destroy();
    }
    owned.delete(sid);
    sessionsChanged();
    changed();
  }

  function status(): CoeditStatus {
    pruneInvitations();
    return {
      owned: [...owned.values()]
        .filter((o) => !o.ended)
        .map((o) => ({
          sid: o.session.sid,
          project: o.project,
          projectKey: o.session.projectKey,
          files: [...o.session.files],
          participants: o.session.participants(),
          conflicts: [...o.conflicts],
        })),
      joined: [...joinedSessions.values()]
        .filter((j) => j.state === "joined")
        .map((j) => ({
          sid: j.sid,
          owner: j.owner,
          projectKey: j.projectKey,
          files: [...j.files],
          color: j.color,
          peers: j.peers.map((p) => ({ ...p })),
          ready: isReady(j),
        })),
      invitations: [...invitations.values()].map((i) => ({
        sid: i.sid,
        owner: i.owner,
        projectKey: i.projectKey,
        files: [...i.files],
        expiresAt: i.expiresAt,
      })),
    };
  }

  const api: Coedit = {
    attach(link) {
      if (closed || attached.has(link)) return;
      if (link.remote.stranger) return;
      attached.add(link);
      links.set(link.remote.mbox, link);
      try {
        link.channel(COEDIT_LABEL).onMessage((text) => onFrame(link, text));
      } catch (e) {
        log(`no channel: ${e instanceof Error ? e.message : "error"}`);
        return;
      }
      link.onClose(() => linkClosed(link));
    },

    roleChanged(login, projectKey) {
      const who = normalizeLogin(login);
      const c = deps.store.contact(who);
      for (const o of [...owned.values()]) {
        if (o.ended) continue;
        if (projectKey !== undefined && projectKey !== o.session.projectKey) continue;
        if (!o.session.isJoined(who) && !o.session.isInvited(who)) continue;
        const ok =
          c?.state === "active" &&
          decide(roleFor(c, o.session.projectKey), "live-edit") === "allow";
        if (!ok) dropSeat(o, who, "no-role");
      }
      // Participant side: an owner who is no longer an active contact takes its session along.
      if (c?.state === "active") return;
      for (const j of [...joinedSessions.values()]) {
        if (j.owner !== who) continue;
        sendLink(j.ownerMbox, { t: "leave", sid: j.sid });
        teardownJoined(j);
      }
      for (const [sid, inv] of invitations) if (inv.owner === who) invitations.delete(sid);
      changed();
    },

    async start({ project, files }) {
      const self = deps.self();
      if (self === undefined) return { ok: false, reason: "signed-out" };
      const p = (await deps.projects()).find((x) => x.name === project);
      if (p === undefined) return { ok: false, reason: "no-project" };
      if (p.key === undefined) return { ok: false, reason: "no-project-key" };
      const projectKey = p.key;
      if ([...owned.values()].some((o) => !o.ended && o.session.projectKey === projectKey)) {
        return { ok: false, reason: "already-sharing" };
      }
      let rootReal: string;
      try {
        rootReal = await fs.realpath(p.path);
      } catch {
        return { ok: false, reason: "no-project" };
      }
      const loaded: Loaded[] = [];
      if (files === "open") {
        const probe = { root: p.path, rootReal } as Owned;
        const wanted = new Set<string>();
        for (const conn of editors) {
          for (const abs of conn.open) {
            const rel = relOf(probe, abs);
            if (rel !== undefined && validateSharedPath(rel).ok) wanted.add(rel);
          }
        }
        for (const rel of [...wanted].slice(0, COEDIT_MAX_FILES)) {
          const r = await loadFile(rootReal, rel);
          if (r.ok) loaded.push(r);
        }
        if (loaded.length === 0) return { ok: false, reason: "no-files" };
      } else {
        const unique = [...new Set(files)];
        if (unique.length === 0 || unique.length > COEDIT_MAX_FILES) {
          return { ok: false, reason: "no-files" };
        }
        for (const rel of unique) {
          const r = await loadFile(rootReal, rel);
          if (!r.ok) return { ok: false, reason: "file-refused", file: rel, why: r.why };
          loaded.push(r);
        }
      }
      if (loaded.reduce((n, l) => n + l.text.length, 0) > MAX_SESSION_BYTES) {
        return { ok: false, reason: "too-large" };
      }
      if (closed) return { ok: false, reason: "no-project" };
      if ([...owned.values()].some((o) => !o.ended && o.session.projectKey === projectKey)) {
        return { ok: false, reason: "already-sharing" };
      }
      const sid = randomSid();
      const o: Owned = {
        session: createCoeditSession({
          sid,
          owner: self,
          projectKey,
          files: loaded.map((l) => l.rel),
        }),
        project: p.name,
        root: p.path,
        rootReal,
        docs: new Map(),
        people: new Map(),
        mboxes: new Map(),
        claims: new Map(),
        conflicts: new Set(),
        ended: false,
      };
      for (const l of loaded) {
        const doc = new Y.Doc();
        const od: OwnedDoc = {
          rel: l.rel,
          abs: l.abs,
          doc,
          lastDisk: l.text,
          mode: l.mode,
          stat: l.stat,
          gone: false,
          chain: Promise.resolve(),
        };
        o.claims.set(doc.clientID, o.session.owner);
        doc.on("update", (u: Uint8Array, origin: unknown) => onOwnedUpdate(o, od, u, origin));
        doc.transact(() => textOf(doc).insert(0, l.text), LOAD);
        o.docs.set(l.rel, od);
      }
      o.poll = setInterval(() => {
        for (const od of o.docs.values()) {
          if (!od.gone && !o.ended) void queue(od, async () => void (await readDisk(o, od)));
        }
      }, pollMs);
      o.poll.unref?.();
      owned.set(sid, o);
      sessionsChanged();
      changed();
      return { ok: true, sid };
    },

    async invite({ sid, login }) {
      const o = owned.get(sid);
      if (o === undefined || o.ended) return { ok: false, reason: "no-session" };
      const c = deps.store.contact(normalizeLogin(login));
      if (c === undefined || c.state !== "active") return { ok: false, reason: "no-contact" };
      if (decide(roleFor(c, o.session.projectKey), "live-edit") !== "allow") {
        return { ok: false, reason: "no-role" };
      }
      const r = o.session.invite(c.login);
      if (!r.ok) return r;
      o.mboxes.set(c.login, c.mbox);
      let link: PeerLink;
      try {
        link = await deps.link(c.mbox);
      } catch {
        o.session.leave(c.login);
        o.mboxes.delete(c.login);
        return { ok: false, reason: "offline" };
      }
      if (o.ended || !o.session.isInvited(c.login)) return { ok: false, reason: "ended" };
      api.attach(link);
      links.set(c.mbox, link);
      sendLink(c.mbox, {
        t: "invite",
        sid,
        project: o.session.projectKey,
        files: [...o.session.files],
      });
      changed();
      return { ok: true };
    },

    async kick({ sid, login }) {
      const o = owned.get(sid);
      const who = normalizeLogin(login);
      if (o === undefined || o.ended) return { ok: false };
      if (!o.session.isJoined(who) && !o.session.isInvited(who)) return { ok: false };
      dropSeat(o, who, "kicked");
      return { ok: true };
    },

    async end({ sid }) {
      const o = owned.get(sid);
      if (o === undefined || o.ended) return { ok: false };
      await endOwned(o);
      return { ok: true };
    },

    async join({ sid }) {
      pruneInvitations();
      const inv = invitations.get(sid);
      if (inv === undefined) return { ok: false, reason: "no-invitation" };
      if (joinedSessions.has(sid)) return { ok: false, reason: "already" };
      const me = deps.self();
      if (me === undefined) return { ok: false, reason: "signed-out" };
      let projects: CoeditProject[];
      try {
        projects = await deps.projects();
      } catch {
        projects = [];
      }
      const local = projects.find((p) => p.key === inv.projectKey);
      if (local === undefined) return { ok: false, reason: "no-local-project" };
      let link = links.get(inv.ownerMbox);
      if (link === undefined) {
        try {
          link = await deps.link(inv.ownerMbox);
        } catch {
          return { ok: false, reason: "offline" };
        }
        api.attach(link);
        links.set(inv.ownerMbox, link);
      }
      if (closed || invitations.get(sid) !== inv || joinedSessions.has(sid)) {
        return { ok: false, reason: "no-invitation" };
      }
      invitations.delete(sid);
      const j: Joined = {
        sid,
        owner: inv.owner,
        ownerDisplay: inv.ownerDisplay,
        ownerMbox: inv.ownerMbox,
        projectKey: inv.projectKey,
        root: local.path,
        me: normalizeLogin(me),
        files: inv.files,
        color: 0,
        peers: [],
        docs: new Map(),
        ready: new Set(),
        reasm: createReassembler(),
        limiter: createCoeditRateLimiter({ perSec: OWNER_FRAMES_PER_SEC }),
        state: "joining",
      };
      joinedSessions.set(sid, j);
      const result = new Promise<{ ok: true } | { ok: false; reason: JoinReason }>((resolve) => {
        j.settle = resolve;
      });
      j.timer = setTimeout(() => {
        if (j.state !== "joining") return;
        sendLink(j.ownerMbox, { t: "leave", sid });
        j.state = "gone";
        joinedSessions.delete(sid);
        j.settle?.({ ok: false, reason: "timeout" });
      }, deps.timing?.joinTimeoutMs ?? JOIN_TIMEOUT_MS);
      j.timer.unref?.();
      sendLink(j.ownerMbox, { t: "join", sid });
      changed();
      return result;
    },

    async leave({ sid }) {
      const j = joinedSessions.get(sid);
      if (j === undefined) return { ok: false };
      sendLink(j.ownerMbox, { t: "leave", sid });
      teardownJoined(j);
      return { ok: true };
    },

    status,

    editor(peer) {
      const conn: EditorConn = {
        peer,
        subs: new Set(),
        cursors: new Set(),
        reasm: createReassembler(),
        open: [],
      };
      editors.add(conn);
      sendEditor(conn, { t: "sessions", sessions: editorSessions() });
      return {
        message(text) {
          if (closed || !editors.has(conn) || text.length > COEDIT_MAX_FRAME_BYTES) return;
          const open = text.includes('"open"') ? parseOpen(text) : undefined;
          if (open !== undefined) {
            conn.open = open;
            return;
          }
          const f = parseCoeditFrame(text);
          if (f === undefined) return;
          const o = owned.get(f.sid);
          if (o !== undefined && !o.ended) {
            editorOwned(o, conn, f);
            return;
          }
          const j = joinedSessions.get(f.sid);
          if (j !== undefined) editorJoined(j, conn, f);
        },
        closed() {
          if (!editors.delete(conn)) return;
          for (const k of conn.cursors) {
            const [sid, doc] = k.split("\0") as [string, string];
            const o = owned.get(sid);
            if (o !== undefined && !o.ended) {
              const cur = {
                t: "cur" as const,
                sid,
                doc,
                sel: [] as Selection[],
                who: o.session.owner,
                color: 0,
              };
              relayCursor(o, cur, conn);
            }
            const j = joinedSessions.get(sid);
            if (j?.state === "joined") sendLink(j.ownerMbox, { t: "cur", sid, doc, sel: [] });
          }
        },
      };
    },

    async close() {
      if (closed) return;
      await Promise.all([...owned.values()].map((o) => endOwned(o)));
      for (const j of [...joinedSessions.values()]) {
        sendLink(j.ownerMbox, { t: "leave", sid: j.sid });
        teardownJoined(j);
      }
      closed = true;
      for (const conn of editors) conn.peer.close();
      editors.clear();
    },
  };
  return api;
}
