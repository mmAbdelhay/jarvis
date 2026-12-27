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
import { createHash, randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import {
  COEDIT_MAX_DOC_BYTES,
  COEDIT_MAX_FILES,
  COEDIT_MAX_FRAME_BYTES,
  COEDIT_MAX_FRAMES_PER_SEC,
  COEDIT_MAX_PEOPLE,
  COEDIT_MAX_SYNC_BYTES,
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
  parseEditorFrame,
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
  clientsOf,
  createReassembler,
  fits,
  fromB64,
  insertedText,
  minimalReplace,
  needsCompaction,
  type SizeTracker,
  sizeTracker,
  textOf,
  toB64,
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
/** An invitation not answered by a join this long is flagged on the owner's row: the invitee
 *  drops invitations from someone they haven't allowed `chat` on the project (R-B4-5), and
 *  never says so. */
const INVITE_UNANSWERED_MS = 15_000;
/** The owner relays for up to four people, so its frames may come four times as fast. */
const OWNER_FRAMES_PER_SEC = COEDIT_MAX_FRAMES_PER_SEC * COEDIT_MAX_PEOPLE;
/** Cursor frames one person (or one editor) may send a second; the rest are dropped. */
const CURSORS_PER_SEC = 20;
/** A person may ask for one doc's state once a second. */
const SV_INTERVAL_MS = 1_000;
/** One invitation notification per contact in this window; repeats for a session never notify. */
const INVITE_NOTIFY_MS = 30_000;
const MAX_INVITE_NOTES = 256;
/** Pending invitations kept from one contact (inside MAX_INVITATIONS). */
const MAX_INVITATIONS_PER_CONTACT = 2;
/** A participant's resync (an empty state vector after its copy broke) may skip the 1/s limit
 *  this often. */
const RESYNC_INTERVAL_MS = 5_000;
/** A doc is compacted at most this often. */
const COMPACT_EVERY_MS = 30_000;
/** Replaced copies of a doc kept to read late edits back from: an editor that froze, or a machine
 *  that was busy, may be several rebuilds behind when its last keys arrive. */
const KEEP_REPLACED = 8;
/** After a Yjs error a doc is rebuilt at most this often; failing again sooner ends the session. */
const RECOVER_EVERY_MS = 10_000;
/** Most updates of one editor to one doc waiting on the owner; past it the editor is told to
 *  wait (`busy`) and keeps its text aside. */
const IN_FLIGHT_CAP = 4096;
/** After a participant's doc is replaced, how long its editors wait for the owner's state before
 *  the session is left (a doc without the owner's state must never reach an editor). */
const GATE_TIMEOUT_MS = 10_000;
/** A participant's resync state vector is sent again after this, doubling up to 10 s: the owner
 *  answers one a second at most, so a repeated one may be ignored. */
const RESYNC_RETRY_MS = 250;
const RESYNC_RETRY_MAX_MS = 10_000;

/** The identity a path had when it was checked: an open must land on this very file. */
export type FileId = { dev: number; ino: number };

export type CoeditFs = {
  realpath(p: string): Promise<string>;
  lstat(
    p: string,
  ): Promise<
    Pick<Stats, "isFile" | "isSymbolicLink" | "mode" | "size" | "mtimeMs" | "dev" | "ino">
  >;
  /** Reads `p` without following a final symlink, only when it is still the file `expect`. */
  readFile(p: string, expect: FileId): Promise<Uint8Array>;
  /** Replaces `p` atomically, only when it is still the file `expect`. */
  writeAtomic(p: string, data: string, mode: number, expect: FileId): Promise<void>;
};

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const changedUnder = (): Error =>
  Object.assign(new Error("the file changed while it was opened"), { code: "ECHANGED" });

/** Opens `p` (a real path) with O_NOFOLLOW where the platform has it, then checks the descriptor
 *  against the file that was stat'ed AND against a fresh resolve of the path taken after the
 *  open: a file or a parent directory swapped between the check and the open is never used. */
async function openChecked(p: string, expect: FileId, afterOpen?: (p: string) => Promise<void>) {
  const fh = await open(p, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    await afterOpen?.(p);
    const st = await fh.stat();
    if (!st.isFile() || st.dev !== expect.dev || st.ino !== expect.ino) throw changedUnder();
    if ((await realpath(p)) !== p) throw changedUnder();
    const now = await lstat(p);
    if (now.dev !== st.dev || now.ino !== st.ino) throw changedUnder();
    return fh;
  } catch (e) {
    await fh.close();
    throw e;
  }
}

/** The real-disk CoeditFs. `afterOpen` runs right after each open (tests swap paths there). */
export function createNodeCoeditFs(afterOpen?: (p: string) => Promise<void>): CoeditFs {
  return {
    realpath: (p) => realpath(p),
    lstat: (p) => lstat(p),
    async readFile(p, expect) {
      const fh = await openChecked(p, expect, afterOpen);
      try {
        return await fh.readFile();
      } finally {
        await fh.close();
      }
    },
    async writeAtomic(p, data, mode, expect) {
      await (await openChecked(p, expect, afterOpen)).close();
      await writeFileAtomic(p, data, mode);
    },
  };
}

export const nodeCoeditFs: CoeditFs = createNodeCoeditFs();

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
  /** Opens `file` (relative to `root`) in this laptop's editor for `project`. Resolves false when
   *  it can't (no such file in the checkout, the editor failed to start). The editor extension
   *  binds a shared file opened under a session's root, so the open is enough to edit it live. */
  openInEditor?(input: { project: string; root: string; file: string }): Promise<boolean>;
  fs?: CoeditFs;
  now?(): number;
  randomSid?(): string;
  timing?: {
    debounceMs?: number;
    maxWaitMs?: number;
    pollMs?: number;
    joinTimeoutMs?: number;
    inviteUnansweredMs?: number;
  };
  /** Compaction thresholds (tests). */
  compaction?: { minBytes?: number; everyMs?: number };
  /** Most updates of one editor to one doc that may wait on the owner (tests; default 4096). */
  inFlightCap?: number;
  log?(line: string): void;
};

/** Why the owner's own edit could not be shared. */
export type EditRefusal = "too-large" | "claims" | "refused" | "error";
export type CoeditOwnedStatus = {
  sid: string;
  project: string;
  projectKey: string;
  files: string[];
  /** `unanswered`: still invited, with no join after a while (see INVITE_UNANSWERED_MS). */
  participants: (CoeditParticipant & { unanswered?: true })[];
  /** Shared files changed on disk outside the session (merged, or no longer saved). */
  conflicts: string[];
  /** Shared files where an edit from this laptop's editor was refused, or a Yjs error forced a
   *  rebuild. */
  problems: { file: string; reason: EditRefusal }[];
};
export type CoeditJoinedStatus = {
  sid: string;
  owner: string;
  /** This laptop's own login in the session, so a view can leave it out of "Also here". */
  me: string;
  projectKey: string;
  files: string[];
  color: number;
  peers: CoeditPeer[];
  ready: boolean;
  /** Files where this laptop's edits wait: text the owner dropped with no editor open to take
   *  it back (`unsynced`), or too many edits waiting on the owner (`waiting`). */
  problems: { file: string; reason: JoinedProblem }[];
};
export type JoinedProblem = "unsynced" | "waiting";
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

export type OpenReason = "no-session" | "no-file" | "no-local-project" | "no-editor" | "failed";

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
  | "mismatch"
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
  /** Opens one of a session's shared files in this laptop's editor (owner or participant). */
  open(input: {
    sid: string;
    file: string;
  }): Promise<{ ok: true } | { ok: false; reason: OpenReason }>;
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
  cursors20: CoeditRateLimiter;
  /** `${sid}\0${doc}` -> generation of this editor's latest binding of it; negative once that
   *  binding ended (`unbind`). Answers carry it; frames of another generation are dropped. */
  gens: Map<string, number>;
  /** `${sid}\0${doc}` -> the binding generation told `busy`: its later updates are not taken
   *  either (so none lands after one that was refused) until the editor binds again (`sv`). */
  blocked: Map<string, number>;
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
  size: SizeTracker;
  /** The last encoded state known to be good (load, rebuild, each poll tick). */
  good: Uint8Array;
  goodStale: boolean;
  /** Yjs client ids of earlier lineages of this doc: updates still using them are stale. */
  retired: Set<number>;
  compactedAt?: number;
  /** Compaction was due but waited for the 30 s spacing. */
  compactDue?: boolean;
  /** Counts the doc's accepted updates; local editors get it in each `ack`. */
  rev: number;
  /** When a Yjs error last forced a rebuild. */
  recoveredAt?: number;
  /** The docs the last rebuilds replaced, newest first: a late edit of the owner's editor made
   *  against one is read back as text there, so its stale answer carries it. */
  replaced?: Y.Doc[];
};

type Person = {
  login: string;
  mbox: string;
  reasm: ReturnType<typeof createReassembler>;
  /** Doc -> when this person last asked for its state. */
  svAt: Map<string, number>;
  /** Doc -> when this person last resynced it (an empty state vector past the 1/s limit). */
  resyncAt: Map<string, number>;
  cursors: CoeditRateLimiter;
  /** Doc -> how many resets this person was sent; their updates carry the count they knew. */
  epochs: Map<string, number>;
};

/** Who introduced a Yjs client id; `via` is the local editor connection for the owner's own.
 *  `daemon` marks the id of a doc this daemon built itself: it never counts toward a limit. */
type Claim = { login: string; via?: EditorConn; released: boolean; daemon?: true };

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
  /** Yjs client id -> who introduced it. Released claims stay owned but no longer count. */
  claims: Map<number, Claim>;
  conflicts: Set<string>;
  problems: Map<string, EditRefusal>;
  /** Invited logins with no join yet, by when their invitation counts as unanswered. */
  inviteTimers: Map<string, ReturnType<typeof setTimeout>>;
  unanswered: Set<string>;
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

type JoinedDoc = {
  doc: Y.Doc;
  size: SizeTracker;
  retired: Set<number>;
  rev: number;
  /** What the owner has: its updates plus ours it took. The base of a dropped edit's text. */
  confirmed: Y.Doc;
  /** The docs before this one (after resets), newest first: late edits are read there. */
  replaced: Y.Doc[];
  /** Replaced, and the owner's state for it has not arrived yet: editors' `sv` wait here (they
   *  would bind to an empty doc and blank their buffer) and their updates are stale. */
  gate?: Gate;
};

type Gate = {
  /** Each editor's latest binding waiting for its first state, and its state vector. */
  held: Map<EditorConn, { g: number; sv: Uint8Array }>;
  /** After the owner's reset: its next complete update is the whole state. After our own
   *  resync, the owner answers with a reset first (until then nothing opens the gate). */
  stateNext: boolean;
  timer: ReturnType<typeof setTimeout>;
  /** Resync only: the next retry of our state vector to the owner. */
  retry?: ReturnType<typeof setTimeout>;
};

/** A dropped edit as text: `before` -> `after`. */
type LostText = { before: string; after: string };

/** A local editor's update waiting to be answered: `ok` so far, and the sequence numbers of the
 *  forwarded parts the owner has not answered yet. Answers go out in order, per editor and doc,
 *  to the binding (`g`) that sent it; when that binding is gone, a dropped one is sent back as
 *  text (`lost`) so it is never lost silently (R-F6-1). */
type PendingAck = {
  rel: string;
  ok: boolean;
  waits: Set<number>;
  g: number;
  /** The first sequence number of what was forwarded, and the forwarded update itself. */
  q?: number;
  update?: Uint8Array;
  /** The owner took all of it (it is in `confirmed`). */
  confirmed?: boolean;
  lost?: LostText;
};

/** A session we joined as a participant: docs mirrored from the owner, never written to disk. */
type Joined = {
  sid: string;
  owner: string;
  ownerDisplay: string;
  ownerMbox: string;
  projectKey: string;
  root: string;
  /** `root` with symlinks resolved: what editors match their open files against. */
  rootReal: string;
  me: string;
  files: string[];
  color: number;
  peers: CoeditPeer[];
  docs: Map<string, JoinedDoc>;
  /** Docs whose initial state has arrived. */
  ready: Set<string>;
  reasm: ReturnType<typeof createReassembler>;
  limiter: CoeditRateLimiter;
  /** Sequence number of our last update sent to the owner (R-B4-7). */
  upSeq: number;
  /** Doc -> how many resets the owner sent us; our updates carry it. */
  epochs: Map<string, number>;
  /** Our updates the owner has not answered yet, by sequence number. */
  waits: Map<number, PendingAck>;
  /** Per editor, per doc: its updates in arrival order, answered from the head once settled.
   *  Kept after the editor goes, until the owner answered them all. */
  acks: Map<EditorConn, Map<string, PendingAck[]>>;
  /** Dropped text no editor could take yet: sent to the next binding of its doc. */
  held: { rel: string; lost: LostText }[];
  problems: Map<string, JoinedProblem>;
  /** The update the last local editor apply forwarded (read right after the apply). */
  forwarded?: Uint8Array;
  state: "joining" | "joined" | "gone";
  settle?: (r: { ok: true } | { ok: false; reason: JoinReason }) => void;
  timer?: ReturnType<typeof setTimeout>;
};

const sameFiles = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().join("\0") === [...b].sort().join("\0");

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
  const fs = deps.fs ?? nodeCoeditFs;
  const compactMinBytes = deps.compaction?.minBytes;
  const inFlightCap = deps.inFlightCap ?? IN_FLIGHT_CAP;
  const compactEveryMs = deps.compaction?.everyMs ?? COMPACT_EVERY_MS;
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
  /** Invitation notifications already shown: per (contact, session), and per contact's last. */
  const invitesNoted = new Set<string>();
  const inviteNotedAt = new Map<string, number>();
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

  /** Tells a local editor its edit to `doc` was not taken (it shows the error and unbinds). */
  function refuseEditor(conn: EditorConn, sid: string, doc: string, reason: EditRefusal): void {
    sendEditor(conn, { t: "error", sid, doc, reason });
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
        root: o.rootReal,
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
        root: j.rootReal,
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
      bytes = await fs.readFile(abs, { dev: st.dev, ino: st.ino });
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

  // Push bodies (M4) never name a file or project: they leave the machine. The status lists the file.
  function conflict(o: Owned, od: OwnedDoc, body: string): void {
    o.conflicts.add(od.rel);
    log(`${od.rel}: ${body}`);
    deps.notify(`Live session: a shared file ${body}`);
    changed();
  }

  function markGone(o: Owned, od: OwnedDoc, why: string): void {
    if (od.gone) return;
    od.gone = true;
    clearTimeout(od.timer);
    conflict(o, od, `${why} outside the session; it is no longer saved`);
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
    if (t !== l) conflict(o, od, "was changed on disk during the session; the change was merged");
  }

  const insideRoot = (o: Owned, real: string): boolean => {
    const inside = relative(o.rootReal, real);
    return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
  };

  /** True while the shared path still resolves to exactly the file loaded at start, inside the
   *  project: a parent directory swapped for a symlink makes it gone, never read through. */
  async function stillResolves(o: Owned, od: OwnedDoc): Promise<boolean> {
    let real: string;
    try {
      real = await fs.realpath(od.abs);
    } catch (e) {
      if (errCode(e) === "ENOENT") markGone(o, od, "was deleted");
      return false;
    }
    if (real !== od.abs || !insideRoot(o, real)) {
      markGone(o, od, "was moved");
      return false;
    }
    return true;
  }

  /** Reads the file when it changed since we last saw it. Returns its current stat, or
   *  undefined when it is gone or could not be checked. */
  async function readDisk(
    o: Owned,
    od: OwnedDoc,
  ): Promise<Awaited<ReturnType<CoeditFs["lstat"]>> | undefined> {
    if (od.gone || !(await stillResolves(o, od))) return undefined;
    let st: Awaited<ReturnType<CoeditFs["lstat"]>>;
    try {
      st = await fs.lstat(od.abs);
    } catch (e) {
      if (errCode(e) === "ENOENT") markGone(o, od, "was deleted");
      return undefined;
    }
    if (!st.isFile() || st.isSymbolicLink()) {
      markGone(o, od, "was replaced");
      return undefined;
    }
    if (st.mtimeMs === od.stat.mtimeMs && st.size === od.stat.size) return st;
    let bytes: Uint8Array;
    try {
      bytes = await fs.readFile(od.abs, { dev: st.dev, ino: st.ino });
    } catch (e) {
      // Swapped between the stat and the open (or a link now): nothing is read this time.
      if (errCode(e) === "ECHANGED" || errCode(e) === "ELOOP")
        log("a shared file changed under a read");
      return undefined;
    }
    if (od.gone) return undefined;
    if (textFileRejection(bytes) !== undefined) {
      markGone(o, od, "stopped being a shareable text file");
      return undefined;
    }
    od.stat = { mtimeMs: st.mtimeMs, size: st.size };
    mergeDisk(o, od, new TextDecoder().decode(bytes));
    return st;
  }

  async function writeNow(o: Owned, od: OwnedDoc): Promise<void> {
    if (od.gone) return;
    const before = await readDisk(o, od);
    if (before === undefined) return;
    // The file's own mode as it is now (chmod during the session is kept).
    od.mode = before.mode & 0o777;
    const text = textOf(od.doc).toString();
    if (text === od.lastDisk) return;
    // Checked again right before the write: no directory swapped for a link since the read.
    if (!(await stillResolves(o, od))) return;
    try {
      await fs.writeAtomic(od.abs, text, od.mode, { dev: before.dev, ino: before.ino });
      od.lastDisk = text;
      const st = await fs.lstat(od.abs);
      od.stat = { mtimeMs: st.mtimeMs, size: st.size };
    } catch (e) {
      log(`write failed: ${errCode(e) ?? "error"}`);
      // Replaced between the read and the write: read it again, then write.
      if (errCode(e) === "ECHANGED" || errCode(e) === "ELOOP") scheduleWrite(o, od);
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

  /** A joined person whose contact changed mailbox (or stopped being active) loses the seat:
   *  nothing more is relayed to the old mailbox. */
  function seated(o: Owned, p: Person): boolean {
    const c = deps.store.contact(p.login);
    if (c?.state === "active" && c.mbox === p.mbox) return true;
    queueMicrotask(() => {
      if (o.people.get(p.login) === p) dropSeat(o, p.login);
    });
    return false;
  }

  function onOwnedUpdate(o: Owned, od: OwnedDoc, update: Uint8Array, origin: unknown): void {
    od.size.grew(update.byteLength);
    od.goodStale = true;
    od.rev++;
    if (o.ended) return;
    const k = key(o.session.sid, od.rel);
    const frames = upFrames(o.session.sid, od.rel, update);
    for (const conn of editors) {
      if (conn !== origin && conn.subs.has(k)) for (const f of frames) sendEditor(conn, f);
    }
    for (const p of o.people.values()) {
      if (p !== origin && seated(o, p)) for (const f of frames) sendLink(p.mbox, f);
    }
    if (origin !== LOAD) scheduleWrite(o, od);
  }

  function relayCursor(o: Owned, frame: CoeditFrame & { t: "cur" }, from: unknown): void {
    const k = key(o.session.sid, frame.doc);
    for (const conn of editors) if (conn !== from && conn.subs.has(k)) sendEditor(conn, frame);
    for (const p of o.people.values()) if (p !== from && seated(o, p)) sendLink(p.mbox, frame);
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
    for (const [id, claim] of o.claims) if (claim.login === login) o.claims.delete(id);
    if (reason !== undefined && mbox !== undefined) {
      sendLink(mbox, { t: "kicked", sid: o.session.sid, reason });
    }
    if (person !== undefined) broadcastPeers(o);
    changed();
  }

  function newOwnedDoc(o: Owned, od: OwnedDoc, build: (doc: Y.Doc) => void): Y.Doc {
    const doc = new Y.Doc();
    build(doc);
    o.claims.set(doc.clientID, { login: o.session.owner, released: false, daemon: true });
    doc.on("update", (u: Uint8Array, origin: unknown) => {
      // A replaced doc still reads late edits back as text: never shared from there.
      if (od.doc === doc) onOwnedUpdate(o, od, u, origin);
    });
    return doc;
  }

  /** Client ids still present in a live shared doc of `o` (other than `skip`). */
  function liveClients(o: Owned, skip?: OwnedDoc): Set<number> {
    const ids = new Set<number>();
    for (const other of o.docs.values()) {
      if (other === skip || other.gone) continue;
      for (const id of clientsOf(other.doc)) ids.add(id);
    }
    return ids;
  }

  /** Retires the client ids of a doc's old lineage (updates still carrying them are stale for
   *  this doc). Their claims are deleted, unless another shared doc still holds them. */
  function retire(o: Owned, od: OwnedDoc, old: Y.Doc): void {
    const elsewhere = liveClients(o, od);
    for (const id of clientsOf(old)) {
      od.retired.add(id);
      if (!elsewhere.has(id)) o.claims.delete(id);
    }
  }

  /** Replaces a doc with a fresh one holding `from` (its text, to drop history; or the last good
   *  state, to undo an update). Everyone who has the doc is told to drop theirs: participants
   *  get the new full state right behind the `reset`, local editors ask again with `sv`.
   *  Updates still made against the old doc carry retired client ids and are dropped as stale. */
  function rebuild(o: Owned, od: OwnedDoc, from: "text" | "good"): void {
    const old = od.doc;
    let text: string;
    try {
      text = textOf(old).toString();
    } catch {
      text = od.lastDisk;
    }
    retire(o, od, old);
    let doc: Y.Doc | undefined;
    if (from === "good") {
      try {
        doc = newOwnedDoc(o, od, (d) => Y.applyUpdate(d, od.good, LOAD));
      } catch {
        doc = undefined;
      }
    }
    doc ??= newOwnedDoc(o, od, (d) => d.transact(() => textOf(d).insert(0, text), LOAD));
    od.doc = doc;
    od.replaced = keepReplaced(old, od.replaced);
    for (const id of clientsOf(doc)) od.retired.delete(id);
    od.size = sizeTracker(doc);
    od.good = Y.encodeStateAsUpdate(doc);
    od.goodStale = false;
    const sid = o.session.sid;
    const k = key(sid, od.rel);
    // The hash of the text the new doc holds: an editor re-applies its unconfirmed changes only
    // when its own confirmed text hashes the same (then the merge is exact).
    const h = sha256Hex(textOf(doc).toString());
    for (const conn of editors) {
      if (!conn.subs.delete(k)) continue;
      conn.reasm.clear(k);
      sendEditor(conn, { t: "reset", sid, doc: od.rel, h });
    }
    const frames = upFrames(sid, od.rel, od.good);
    for (const p of o.people.values()) {
      if (!seated(o, p)) continue;
      p.epochs.set(od.rel, (p.epochs.get(od.rel) ?? 0) + 1);
      sendLink(p.mbox, { t: "reset", sid, doc: od.rel, h });
      for (const f of frames) sendLink(p.mbox, f);
    }
    if (textOf(doc).toString() !== text) scheduleWrite(o, od);
    log(from === "text" ? `rebuilt ${od.rel} from its text` : `restored ${od.rel}`);
  }

  /** After Yjs threw on a doc: rebuild it from its current text when that still reads (no edit
   *  already merged is lost), else from the last good state; either way the panel says so. */
  function recover(o: Owned, od: OwnedDoc): void {
    const t = now();
    if (od.recoveredAt !== undefined && t - od.recoveredAt < RECOVER_EVERY_MS) {
      // Failing again this soon: rebuilding over and over helps nobody, so the session ends.
      log(`${od.rel} keeps failing; ending the live session`);
      o.problems.set(od.rel, "error");
      deps.notify("Your live session ended: a shared file kept failing");
      void endOwned(o);
      return;
    }
    od.recoveredAt = t;
    let readable = true;
    try {
      textOf(od.doc).toString();
    } catch {
      readable = false;
    }
    rebuild(o, od, readable ? "text" : "good");
    o.problems.set(od.rel, "error");
    changed();
  }

  /** Each poll tick: remember the doc as good, or compact it when history dominates (at most
   *  once per doc every 30 s). */
  function maintain(o: Owned, od: OwnedDoc): void {
    if (od.gone || o.ended) return;
    const spaced = (t: number) =>
      od.compactedAt === undefined || t - od.compactedAt >= compactEveryMs;
    if (!od.goodStale) {
      // Nothing changed since the last encode: the cached verdict stands until the spacing ends.
      if (od.compactDue && spaced(now())) {
        od.compactedAt = now();
        od.compactDue = false;
        rebuild(o, od, "text");
      }
      return;
    }
    let enc: Uint8Array;
    try {
      enc = Y.encodeStateAsUpdate(od.doc);
    } catch {
      recover(o, od);
      return;
    }
    od.size.set(enc.byteLength);
    const t = now();
    od.compactDue = needsCompaction(enc.byteLength, textOf(od.doc).length, compactMinBytes);
    if (od.compactDue && spaced(t)) {
      od.compactedAt = t;
      od.compactDue = false;
      rebuild(o, od, "text");
      return;
    }
    od.good = enc;
    od.goodStale = false;
  }

  /** `missing-history`: part of the update depended on history this doc does not have and was
   *  dropped; the sender is told it was not taken (stale), never "ok". */
  type ApplyResult = "ok" | "stale" | "missing-history" | EditRefusal | "threw";

  /** Applies an update from `login` (a participant, or the owner's own editor via `conn`). */
  function applyFrom(
    o: Owned,
    od: OwnedDoc,
    bytes: Uint8Array,
    login: string,
    origin: unknown,
    conn?: EditorConn,
  ): ApplyResult {
    const check = checkUpdate(bytes);
    if (!check.ok) return "refused";
    for (const id of check.clients) if (od.retired.has(id)) return "stale";
    let mine = 0;
    for (const claim of o.claims.values()) {
      if (claim.login === login && !claim.released && !claim.daemon) mine++;
    }
    for (const id of check.clients) {
      const claim = o.claims.get(id);
      if (claim !== undefined && claim.login !== login) return "claims";
      if (claim === undefined || claim.released) {
        if (++mine > MAX_CLAIMS_PER_PERSON) return "claims";
      }
    }
    if (!od.size.fits(bytes.byteLength, COEDIT_MAX_DOC_BYTES)) return "too-large";
    for (const id of check.clients) {
      const claim = o.claims.get(id);
      if (claim === undefined || claim.released) {
        o.claims.set(
          id,
          conn === undefined ? { login, released: false } : { login, via: conn, released: false },
        );
      }
    }
    const r = applyChecked(od.doc, bytes, origin);
    if (!r.ok) {
      recover(o, od);
      return "threw";
    }
    // The estimate is an upper bound; past the cap, measure, and undo the update when it is over.
    if (od.size.estimate > COEDIT_MAX_DOC_BYTES) {
      const exact = od.size.measure();
      if (exact === undefined) {
        recover(o, od);
        return "threw";
      }
      if (exact > COEDIT_MAX_DOC_BYTES) {
        rebuild(o, od, "good");
        return "too-large";
      }
    }
    if (r.pending) {
      log("dropped an update with missing history");
      return "missing-history";
    }
    return "ok";
  }

  /** The full state of a doc, rebuilding it from the last good state when Yjs throws. */
  function fullState(o: Owned, od: OwnedDoc): Uint8Array {
    try {
      return Y.encodeStateAsUpdate(od.doc);
    } catch {
      recover(o, od);
      return od.good;
    }
  }

  function handleOwned(o: Owned, link: PeerLink, c: Contact, f: CoeditFrame): void {
    const login = c.login;
    const sid = o.session.sid;
    const role = roleFor(c, o.session.projectKey);
    if (f.t === "join") {
      // A repeated join from the same seat gets nothing: no second full state, no notification.
      if (o.people.get(login)?.mbox === link.remote.mbox) return;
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
      const person: Person = {
        login,
        mbox: link.remote.mbox,
        reasm: createReassembler(),
        svAt: new Map(),
        resyncAt: new Map(),
        cursors: createCoeditRateLimiter({ perSec: CURSORS_PER_SEC }),
        epochs: new Map(),
      };
      o.people.set(login, person);
      sendLink(person.mbox, {
        t: "joined",
        sid,
        files: [...o.session.files],
        color: r.color,
        peers: ownedPeers(o),
      });
      for (const od of o.docs.values()) {
        for (const fr of upFrames(sid, od.rel, fullState(o, od))) sendLink(person.mbox, fr);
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
      const t = now();
      const sv = fromB64(f.d);
      const last = person.svAt.get(od.rel);
      if (last !== undefined && t - last < SV_INTERVAL_MS) {
        // An empty state vector is a resync after the participant's copy broke: it may skip
        // the 1/s limit once every 5 s, or its doc would stay empty.
        const resynced = person.resyncAt.get(od.rel);
        const resync = sv.length === 1 && sv[0] === 0;
        if (!resync || (resynced !== undefined && t - resynced < RESYNC_INTERVAL_MS)) return;
        person.resyncAt.set(od.rel, t);
      }
      person.svAt.set(od.rel, t);
      let diff: Uint8Array;
      try {
        diff = Y.encodeStateAsUpdate(od.doc, sv);
      } catch {
        log(`refused a state vector from @${login}`);
        dropSeat(o, login, "kicked");
        return;
      }
      if (sv.length === 1 && sv[0] === 0) {
        // A resync: answered like a rebuild, for this person only (a reset, then the whole
        // state right behind it). Their daemon knows the state by the reset in front of it, and
        // their updates made against the broken copy become stale.
        person.epochs.set(od.rel, (person.epochs.get(od.rel) ?? 0) + 1);
        const h = sha256Hex(textOf(od.doc).toString());
        sendLink(person.mbox, { t: "reset", sid, doc: od.rel, h });
      }
      for (const fr of upFrames(sid, od.rel, diff)) sendLink(person.mbox, fr);
      return;
    }
    if (f.t === "up") {
      const bytes = person.reasm.push(od.rel, f);
      if (bytes === undefined) return;
      // R-B4-7: an update made before the participant saw the latest reset of this doc is stale.
      // Its bytes are checked first: garbage is refused (and kicks) whatever its epoch.
      const r =
        bytes === "bad" || !checkUpdate(bytes).ok
          ? "refused"
          : f.e !== undefined && f.e !== (person.epochs.get(od.rel) ?? 0)
            ? "stale"
            : applyFrom(o, od, bytes, login, person);
      if (r !== "ok" && r !== "stale" && r !== "missing-history") {
        log(`refused an update from @${login} (${r})`);
        dropSeat(o, login, "kicked");
        return;
      }
      // Every sequenced update is answered, so the participant tells its editor only what we took.
      if (f.q !== undefined)
        sendLink(person.mbox, { t: "ack", sid, doc: od.rel, q: f.q, ok: r === "ok" });
      return;
    }
    if (f.who !== undefined || f.color !== undefined) return;
    if (!person.cursors.take(now())) return;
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

  /** At accept time the inviter must still be an active contact, at the same mailbox and login, with at
   *  least chat on the project (R-B4-5): a contact removed or demoted since is not joined. */
  function inviterStillMay(inv: Invitation): boolean {
    const c = activeContact(inv.ownerMbox);
    return (
      c !== undefined &&
      c.login === inv.owner &&
      decide(roleFor(c, inv.projectKey), "chat") === "allow"
    );
  }

  function onInvite(c: Contact, f: CoeditFrame & { t: "invite" }): void {
    if (joinedSessions.has(f.sid)) return;
    // R-B4-5: an active contact with at least chat on that project may invite us; joining is
    // the consent (the owner still needs live-edit from us for every frame we send).
    if (decide(roleFor(c, f.project), "chat") !== "allow") return;
    pruneInvitations();
    invitations.delete(f.sid);
    const theirs = [...invitations.values()].filter((i) => i.ownerMbox === c.mbox);
    while (theirs.length >= MAX_INVITATIONS_PER_CONTACT) {
      const oldest = theirs.shift();
      if (oldest !== undefined) invitations.delete(oldest.sid);
    }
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
    const t = now();
    const once = `${c.mbox}\0${f.sid}`;
    const last = inviteNotedAt.get(c.mbox);
    if (!invitesNoted.has(once) && (last === undefined || t - last >= INVITE_NOTIFY_MS)) {
      if (invitesNoted.size >= MAX_INVITE_NOTES) invitesNoted.clear();
      invitesNoted.add(once);
      inviteNotedAt.set(c.mbox, t);
      deps.notify(`@${c.displayLogin} invited you to a live session`);
    }
    changed();
  }

  function teardownJoined(j: Joined, note?: string): void {
    if (j.state === "gone") return;
    const wasJoining = j.state === "joining";
    j.state = "gone";
    clearTimeout(j.timer);
    joinedSessions.delete(j.sid);
    settleWaits(j);
    for (const d of j.docs.values()) {
      closeGate(d);
      d.doc.destroy();
      d.confirmed.destroy();
      for (const old of d.replaced) old.destroy();
    }
    j.reasm.clear();
    for (const conn of editors) {
      sendEditor(conn, { t: "end", sid: j.sid });
      for (const k of [...conn.subs]) if (k.startsWith(`${j.sid}\0`)) conn.subs.delete(k);
      for (const k of [...conn.cursors]) if (k.startsWith(`${j.sid}\0`)) conn.cursors.delete(k);
    }
    if (wasJoining) j.settle?.({ ok: false, reason: "ended" });
    if (note !== undefined) deps.notify(note);
    if (j.held.length > 0) {
      // No editor took it back: the user hears that edits were lost; the log names the files.
      const files = [...new Set(j.held.map((h) => h.rel))].join(", ");
      deps.notify(`Some edits in @${j.ownerDisplay}'s live session were not taken`);
      log(`edits to ${files} were not taken`);
      log(`dropped edits with no editor to take them back (${j.held.length})`);
    }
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
    if (origin === FROM_OWNER) return;
    j.forwarded = update;
    // R-B4-7: numbered and stamped with the resets we have seen; the owner answers each.
    const q = ++j.upSeq;
    const e = j.epochs.get(rel) ?? 0;
    for (const f of frames) sendLink(j.ownerMbox, { ...f, q, e } as CoeditFrame);
  }

  /** Answers a local editor's updates to `rel` from the head of its queue while they are settled:
   *  to the binding that sent each, or, when that binding is gone, a dropped one goes back as
   *  text (`lost`). */
  function flushAcks(j: Joined, conn: EditorConn, rel: string): void {
    const byRel = j.acks.get(conn);
    const queue = byRel?.get(rel);
    if (byRel === undefined || queue === undefined) return;
    const k = key(j.sid, rel);
    while (queue.length > 0 && (queue[0] as PendingAck).waits.size === 0) {
      const a = queue.shift() as PendingAck;
      if (editors.has(conn) && (conn.gens.get(k) ?? 0) === a.g) {
        const rev = j.docs.get(rel)?.rev ?? 0;
        // A stale answer carries the edit's text: if the binding is gone by the time it lands
        // (the user closed the file meanwhile), the editor still keeps it.
        const lost = a.ok ? undefined : a.lost;
        sendEditor(conn, { t: "ack", sid: j.sid, doc: rel, rev, ok: a.ok, g: a.g, ...lost });
      } else if (!a.ok && a.lost !== undefined) {
        deliverLost(j, rel, a.lost, conn, a.g);
      }
    }
    if (queue.length > 0) return;
    byRel.delete(rel);
    if (byRel.size === 0) j.acks.delete(conn);
    if (j.problems.get(rel) === "waiting" && j.problems.delete(rel)) changed();
  }

  /** Sends dropped text to an editor that can take it back: the one that made it (its binding
   *  of the doc, if any, puts it back), else one with the doc bound, else any (it keeps the text
   *  in an unsynced changes editor). With none, it is held for the next binding of the doc. */
  function deliverLost(j: Joined, rel: string, lost: LostText, from?: EditorConn, g = 0): void {
    const k = key(j.sid, rel);
    const frame = (gen: number) => ({ t: "lost", sid: j.sid, doc: rel, g: gen, ...lost });
    if (from !== undefined && editors.has(from)) {
      sendEditor(from, frame(g));
      return;
    }
    const to = [...editors].find((c) => (c.gens.get(k) ?? 0) > 0) ?? editors.values().next().value;
    if (to !== undefined) {
      sendEditor(to, frame(0));
      return;
    }
    j.held.push({ rel, lost });
    if (j.problems.get(rel) !== "unsynced") {
      j.problems.set(rel, "unsynced");
      changed();
    }
  }

  /** Gives held dropped text of `rel` to a binding about to get its first state. */
  function deliverHeld(j: Joined, rel: string, conn: EditorConn): void {
    if (!j.held.some((h) => h.rel === rel)) return;
    for (const h of j.held)
      if (h.rel === rel) sendEditor(conn, { t: "lost", sid: j.sid, doc: rel, g: 0, ...h.lost });
    j.held = j.held.filter((h) => h.rel !== rel);
    if (j.problems.get(rel) === "unsynced" && j.problems.delete(rel)) changed();
  }

  /** The text of each of `targets` (our updates to `rel` the owner may drop): `before` is the
   *  owner's text plus our earlier updates it has not taken yet, `after` adds the update. */
  function noteIntents(j: Joined, rel: string, targets: Iterable<PendingAck>): void {
    const jd = j.docs.get(rel);
    const need = new Set(
      [...targets].filter((a) => a.lost === undefined && a.update !== undefined && !a.confirmed),
    );
    if (jd === undefined || need.size === 0) return;
    const open: PendingAck[] = [];
    for (const byRel of j.acks.values())
      for (const a of byRel.get(rel) ?? [])
        if (a.update !== undefined && a.q !== undefined && !a.confirmed) open.push(a);
    open.sort((x, y) => (x.q as number) - (y.q as number));
    const scratch = new Y.Doc();
    try {
      const text = textOf(scratch);
      Y.applyUpdate(scratch, Y.encodeStateAsUpdate(jd.confirmed));
      let left = need.size;
      for (const a of open) {
        if (left === 0) break;
        const before = text.toString();
        Y.applyUpdate(scratch, a.update as Uint8Array);
        if (!need.has(a)) continue;
        left--;
        const after = text.toString();
        if (after !== before) a.lost = { before, after };
      }
    } catch {
      log("could not read back an edit the owner may drop");
    } finally {
      scratch.destroy();
    }
  }

  /** Every update of ours to `rel` not taken yet. */
  function openAcks(j: Joined, rel: string): PendingAck[] {
    const out: PendingAck[] = [];
    for (const byRel of j.acks.values())
      for (const a of byRel.get(rel) ?? []) if (!a.confirmed) out.push(a);
    return out;
  }

  /** Settles every update still waiting on the owner (for `rel`, or all) as not taken: after a
   *  reset the owner drops them as stale, and after the link is gone nobody will answer. */
  function settleWaits(j: Joined, rel?: string): void {
    const hit = new Map<string, PendingAck[]>();
    for (const [q, a] of j.waits) {
      if (rel !== undefined && a.rel !== rel) continue;
      a.ok = false;
      a.waits.clear();
      j.waits.delete(q);
      hit.set(a.rel, [...(hit.get(a.rel) ?? []), a]);
    }
    for (const [r, list] of hit) noteIntents(j, r, list);
    for (const [conn, byRel] of [...j.acks]) {
      for (const r of [...byRel.keys()]) if (rel === undefined || r === rel) flushAcks(j, conn, r);
    }
  }

  function ownerAck(j: Joined, f: CoeditFrame & { t: "ack" }): void {
    const a = j.waits.get(f.q);
    if (a === undefined || a.rel !== f.doc) return;
    j.waits.delete(f.q);
    a.waits.delete(f.q);
    a.ok &&= f.ok;
    if (a.waits.size > 0) return;
    const jd = j.docs.get(a.rel);
    if (a.ok) {
      a.confirmed = true;
      if (a.update !== undefined && jd !== undefined) {
        try {
          Y.applyUpdate(jd.confirmed, a.update);
        } catch {
          log("could not mirror an update the owner took");
        }
      }
    } else {
      // Dropped with no reset (it needed history the owner lacks, or was refused): our copy
      // now differs from the owner's, so it starts over from the owner's state.
      noteIntents(j, a.rel, [a]);
      if (jd !== undefined) replaceJoinedDoc(j, a.rel, jd, true);
    }
    for (const [conn, byRel] of [...j.acks])
      if (byRel.get(a.rel)?.includes(a)) flushAcks(j, conn, a.rel);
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
        // The files must be exactly the ones we were invited to.
        if (!sameFiles(f.files, j.files)) {
          sendLink(j.ownerMbox, { t: "leave", sid: j.sid });
          j.state = "gone";
          clearTimeout(j.timer);
          joinedSessions.delete(j.sid);
          j.settle?.({ ok: false, reason: "mismatch" });
          changed();
          return;
        }
        j.state = "joined";
        clearTimeout(j.timer);
        j.color = f.color;
        j.peers = f.peers;
        for (const rel of j.files) j.docs.set(rel, newJoinedDoc(j, rel));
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
      case "reset": {
        if (j.state !== "joined") return;
        const jd = j.docs.get(f.doc);
        if (jd === undefined) return;
        // The owner rebuilt this doc; its new full state follows. Our updates it has not
        // answered were made against the old doc: it drops them, so our editors hear "not
        // taken" before the reset (and re-apply that text onto the new doc).
        j.epochs.set(f.doc, (j.epochs.get(f.doc) ?? 0) + 1);
        settleWaits(j, f.doc);
        replaceJoinedDoc(j, f.doc, jd, false, f.h);
        return;
      }
      case "ack":
        if (j.state === "joined") ownerAck(j, f);
        return;
      case "up": {
        if (j.state !== "joined") return;
        const jd = j.docs.get(f.doc);
        if (jd === undefined) return;
        const bytes = j.reasm.push(f.doc, f);
        if (bytes === undefined) return;
        const check = bytes === "bad" ? undefined : checkUpdate(bytes);
        // A full state from the owner may be larger than the edit cap: a sanity cap applies.
        if (
          bytes === "bad" ||
          !check?.ok ||
          !jd.size.fits(bytes.byteLength, COEDIT_MAX_SYNC_BYTES)
        ) {
          log("refused an update from the owner");
          return;
        }
        const applied = applyChecked(jd.doc, bytes, FROM_OWNER);
        if (!applied.ok) {
          sendLink(j.ownerMbox, { t: "leave", sid: j.sid });
          teardownJoined(j, `Left @${j.ownerDisplay}'s live session: it sent a broken update`);
          return;
        }
        try {
          Y.applyUpdate(jd.confirmed, bytes);
        } catch {
          log("could not mirror an update from the owner");
        }
        // The first update after the owner's reset is its state for the replaced doc: from now
        // on editors may bind to it (never to a doc without it, which would blank them).
        if (!applied.pending && jd.gate?.stateNext === true) openGate(j, f.doc, jd);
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

  function newJoinedDoc(
    j: Joined,
    rel: string,
    retired = new Set<number>(),
    replaced: Y.Doc[] = [],
  ): JoinedDoc {
    const doc = new Y.Doc();
    const jd: JoinedDoc = {
      doc,
      size: sizeTracker(doc),
      retired,
      rev: 0,
      confirmed: new Y.Doc(),
      replaced,
    };
    doc.on("update", (u: Uint8Array, origin: unknown) => {
      // A replaced doc still takes late edits (to read them back as text): never forwarded.
      if (j.docs.get(rel) !== jd) return;
      jd.size.grew(u.byteLength);
      jd.rev++;
      onJoinedUpdate(j, rel, u, origin);
    });
    return jd;
  }

  /** Swaps a joined doc for an empty one and tells local editors to bind again. `resync` asks
   *  the owner for the full state (after our own copy broke); after an owner's `reset` the
   *  full state is already on its way. */
  function replaceJoinedDoc(
    j: Joined,
    rel: string,
    old: JoinedDoc,
    resync = false,
    h?: string,
  ): void {
    // Our editors' updates made against the old doc are stale for the new one (after a reset
    // they bind again under a fresh client id): read back as text in the old doc, never applied
    // to the new one, where they would miss history.
    const retired = new Set(old.retired);
    for (const id of clientsOf(old.doc)) retired.add(id);
    // What the owner may still drop is read back as text against the old doc first.
    noteIntents(j, rel, openAcks(j, rel));
    old.confirmed.destroy();
    // A doc that never got the owner's state is not what late edits were made against: the
    // ones before it stay the place to read them.
    let replaced = old.replaced;
    if (old.gate !== undefined && replaced.length > 0) old.doc.destroy();
    else replaced = keepReplaced(old.doc, replaced);
    const jd = newJoinedDoc(j, rel, retired, replaced);
    j.docs.set(rel, jd);
    j.reasm.clear(rel);
    // Until the owner's state is in, editors binding again wait (an empty doc would blank them).
    const held = old.gate?.held ?? new Map<EditorConn, { g: number; sv: Uint8Array }>();
    closeGate(old);
    const timer = setTimeout(() => {
      if (j.docs.get(rel) !== jd || jd.gate === undefined || j.state === "gone") return;
      log("the owner did not send a replaced doc's state; leaving");
      sendLink(j.ownerMbox, { t: "leave", sid: j.sid });
      teardownJoined(j, `Left @${j.ownerDisplay}'s live session: it stopped sending a shared file`);
    }, GATE_TIMEOUT_MS);
    timer.unref?.();
    jd.gate = { held, timer, stateNext: !resync };
    const k = key(j.sid, rel);
    for (const conn of editors) {
      if (!conn.subs.delete(k)) continue;
      conn.reasm.clear(k);
      sendEditor(conn, { t: "reset", sid: j.sid, doc: rel, ...(h === undefined ? {} : { h }) });
    }
    if (resync) askState(j, rel, jd, RESYNC_RETRY_MS);
  }

  /** Asks the owner for the whole doc (an empty state vector), again after `wait` (doubling, up
   *  to 10 s) until its state arrived: the owner may ignore a repeated ask. */
  function askState(j: Joined, rel: string, jd: JoinedDoc, wait: number): void {
    const gate = jd.gate;
    if (gate === undefined || j.state === "gone" || j.docs.get(rel) !== jd) return;
    sendLink(j.ownerMbox, { t: "sv", sid: j.sid, doc: rel, d: toB64(new Uint8Array([0])) });
    gate.retry = setTimeout(
      () => askState(j, rel, jd, Math.min(wait * 2, RESYNC_RETRY_MAX_MS)),
      wait,
    );
    gate.retry.unref?.();
  }

  function closeGate(jd: JoinedDoc): void {
    if (jd.gate === undefined) return;
    clearTimeout(jd.gate.timer);
    clearTimeout(jd.gate.retry);
    jd.gate = undefined;
  }

  /** The owner's state for a replaced doc is in: the editors that waited get their first state. */
  function openGate(j: Joined, rel: string, jd: JoinedDoc): void {
    const gate = jd.gate;
    if (gate === undefined) return;
    closeGate(jd);
    const k = key(j.sid, rel);
    for (const [conn, w] of gate.held) {
      if (!editors.has(conn) || conn.gens.get(k) !== w.g) continue;
      answerSv(j, conn, rel, jd, w.sv);
    }
  }

  /** Gives an editor's binding of `rel` its first state: from now on it gets every update. */
  function answerSv(j: Joined, conn: EditorConn, rel: string, jd: JoinedDoc, sv: Uint8Array) {
    const k = key(j.sid, rel);
    conn.subs.add(k);
    // Text dropped while no editor had this doc goes into this binding's first state.
    deliverHeld(j, rel, conn);
    let diff: Uint8Array;
    try {
      diff = Y.encodeStateAsUpdate(jd.doc, sv);
    } catch {
      conn.peer.close();
      return;
    }
    // Marks where binding g's stream starts: updates sent before (to an earlier binding of the
    // file) may still be on their way, and must not be taken as its first state.
    sendEditor(conn, { t: "state", sid: j.sid, doc: rel, g: conn.gens.get(k) ?? 0 });
    for (const fr of upFrames(j.sid, rel, diff)) sendEditor(conn, fr);
  }

  /** `old` before the docs replaced earlier; the oldest past the limit goes. */
  function keepReplaced(old: Y.Doc, earlier: Y.Doc[] = []): Y.Doc[] {
    for (const gone of earlier.slice(KEEP_REPLACED - 1)) gone.destroy();
    return [old, ...earlier.slice(0, KEEP_REPLACED - 1)];
  }

  /** A late edit made against one of the docs resets `replaced`, as text there (that doc keeps
   *  it, so a following late edit reads on top of it). One older than all of them still comes
   *  back as the text typed, on its own. */
  function lateText(replaced: Y.Doc[] = [], update: Uint8Array): LostText | undefined {
    for (const doc of replaced) {
      if (!fits(doc, update)) continue;
      const text = textOf(doc);
      const before = text.toString();
      if (!applyChecked(doc, update, LOAD).ok) continue;
      const after = text.toString();
      return after === before ? undefined : { before, after };
    }
    const typed = insertedText(update);
    return typed === "" ? undefined : { before: "", after: typed };
  }

  /** Starts binding generation `g` of `k` on this editor: each bind uses a larger one (0 only
   *  for an editor that never sends one). */
  function bindGen(conn: EditorConn, k: string, g: number): boolean {
    const last = Math.abs(conn.gens.get(k) ?? 0);
    if (!(g > last || (g === 0 && last === 0))) return false;
    conn.gens.set(k, g);
    conn.blocked.delete(k);
    return true;
  }

  function editorJoined(j: Joined, conn: EditorConn, f: CoeditFrame, g: number): void {
    if (j.state !== "joined") return;
    if (f.t !== "sv" && f.t !== "up" && f.t !== "cur") return;
    const jd = j.docs.get(f.doc);
    if (jd === undefined) return;
    const k = key(j.sid, f.doc);
    if (f.t === "sv") {
      if (!bindGen(conn, k, g)) return;
      const sv = fromB64(f.d);
      if (jd.gate !== undefined) {
        jd.gate.held.set(conn, { g, sv });
        return;
      }
      answerSv(j, conn, f.doc, jd, sv);
      return;
    }
    if (f.t === "up") {
      if ((conn.gens.get(k) ?? 0) !== g) return;
      const bytes = conn.reasm.push(k, f);
      if (bytes === undefined) return;
      // Every complete update is answered, in order: taken (ok) or not (stale / refused). What
      // we forward is "taken" only once the owner says so (R-B4-7).
      const rel = f.doc;
      let byRel = j.acks.get(conn);
      if (byRel === undefined) {
        byRel = new Map();
        j.acks.set(conn, byRel);
      }
      let queue = byRel.get(rel);
      if (queue === undefined) {
        queue = [];
        byRel.set(rel, queue);
      }
      if (queue.length >= inFlightCap || conn.blocked.get(k) === g) {
        // Never dropped: the editor holds this and every later edit until its earlier ones are
        // answered, then sends them again under a new binding (none lands after a refused one).
        conn.blocked.set(k, g);
        sendEditor(conn, { t: "busy", sid: j.sid, doc: rel, g });
        if (j.problems.get(rel) === undefined) {
          j.problems.set(rel, "waiting");
          changed();
        }
        return;
      }
      const pending: PendingAck = { rel, ok: true, waits: new Set(), g };
      queue.push(pending);
      const sentBefore = j.upSeq;
      const ack = (ok: boolean) => {
        pending.ok &&= ok;
        if (j.upSeq > sentBefore) {
          pending.q = sentBefore + 1;
          pending.update = j.forwarded;
        } else if (ok) pending.confirmed = true;
        j.forwarded = undefined;
        for (let q = sentBefore + 1; q <= j.upSeq; q++) {
          pending.waits.add(q);
          j.waits.set(q, pending);
        }
        flushAcks(j, conn, rel);
      };
      const check = bytes === "bad" ? undefined : checkUpdate(bytes);
      if (!check?.ok) {
        ack(false);
        refuseEditor(conn, j.sid, f.doc, "refused");
        return;
      }
      if (jd.gate !== undefined || [...check.clients].some((id) => jd.retired.has(id))) {
        // Made against a doc since replaced (or before the owner's state for the new one is
        // in): read back as text in the old doc, in case its binding is gone by the answer.
        pending.lost = lateText(jd.replaced, bytes as Uint8Array);
        ack(false);
        return;
      }
      if (!jd.size.fits((bytes as Uint8Array).byteLength, COEDIT_MAX_DOC_BYTES)) {
        ack(false);
        refuseEditor(conn, j.sid, f.doc, "too-large");
        return;
      }
      const applied = applyChecked(jd.doc, bytes as Uint8Array, conn);
      if (!applied.ok) {
        // Our copy may hold part of the update: start it over from the owner's state.
        log("a local editor update broke the doc; resyncing");
        j.forwarded = undefined;
        pending.ok = false;
        flushAcks(j, conn, rel);
        replaceJoinedDoc(j, f.doc, jd, true);
        conn.peer.close();
        return;
      }
      // Part of it needed history this copy lacks and was dropped: not taken as sent. With none
      // of it forwarded (an editor's first keys, made against a replaced doc) its text goes back.
      if (applied.pending && j.upSeq === sentBefore)
        pending.lost = lateText(jd.replaced, bytes as Uint8Array);
      ack(!applied.pending);
      return;
    }
    if (f.who !== undefined || f.color !== undefined) return;
    if (!conn.cursors20.take(now())) return;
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

  function editorOwned(o: Owned, conn: EditorConn, f: CoeditFrame, g: number): void {
    if (f.t !== "sv" && f.t !== "up" && f.t !== "cur") return;
    const od = o.docs.get(f.doc);
    if (od === undefined) return;
    const sid = o.session.sid;
    const k = key(sid, f.doc);
    if (f.t === "sv") {
      if (!bindGen(conn, k, g)) return;
      conn.subs.add(k);
      let diff: Uint8Array;
      try {
        diff = Y.encodeStateAsUpdate(od.doc, fromB64(f.d));
      } catch {
        conn.peer.close();
        return;
      }
      sendEditor(conn, { t: "state", sid, doc: f.doc, g });
      for (const fr of upFrames(sid, f.doc, diff)) sendEditor(conn, fr);
      return;
    }
    if (f.t === "up") {
      if ((conn.gens.get(k) ?? 0) !== g) return;
      const bytes = conn.reasm.push(k, f);
      if (bytes === undefined) return;
      const revBefore = od.rev;
      const r = bytes === "bad" ? "refused" : applyFrom(o, od, bytes, o.session.owner, conn, conn);
      // Every complete update is answered, in order: taken (ok) or not (stale / refused). A
      // rebuild inside applyFrom sends its reset first; the editor ignores the answer then. A
      // stale one carries its text (made against the replaced doc), in case its binding is gone
      // by the time the answer lands.
      const late = r === "stale" || (r === "missing-history" && od.rev === revBefore);
      const lost = late && bytes !== "bad" ? lateText(od.replaced, bytes) : undefined;
      sendEditor(conn, { t: "ack", sid, doc: od.rel, rev: od.rev, ok: r === "ok", g, ...lost });
      if (r === "ok") {
        if (o.problems.delete(od.rel)) changed();
        return;
      }
      if (r === "stale" || r === "missing-history") return;
      // The owner's own edit is never dropped silently: the editor and the panel both say so.
      const reason: EditRefusal = r === "threw" ? "error" : r;
      log(`refused an update from the local editor (${reason})`);
      o.problems.set(od.rel, reason);
      refuseEditor(conn, sid, od.rel, reason);
      changed();
      if (r === "threw") conn.peer.close();
      return;
    }
    if (f.who !== undefined || f.color !== undefined) return;
    if (!conn.cursors20.take(now())) return;
    if (f.sel.length > 0) conn.cursors.add(k);
    else conn.cursors.delete(k);
    relayCursor(o, { t: "cur", sid, doc: f.doc, sel: f.sel, who: o.session.owner, color: 0 }, conn);
  }

  /** A binding of `doc` on this editor ended: it stops getting the doc's updates. */
  function unbindEditor(conn: EditorConn, sid: string, doc: string, g: number): void {
    const k = key(sid, doc);
    if ((conn.gens.get(k) ?? 0) !== g || g === 0) return;
    conn.gens.set(k, -g);
    conn.subs.delete(k);
    conn.reasm.clear(k);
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
    for (const t of o.inviteTimers.values()) clearTimeout(t);
    o.inviteTimers.clear();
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
      for (const old of od.replaced ?? []) old.destroy();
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
          participants: o.session
            .participants()
            .map((p) =>
              p.state === "invited" && o.unanswered.has(p.login)
                ? { ...p, unanswered: true as const }
                : p,
            ),
          conflicts: [...o.conflicts],
          problems: [...o.problems].map(([file, reason]) => ({ file, reason })),
        })),
      joined: [...joinedSessions.values()]
        .filter((j) => j.state === "joined")
        .map((j) => ({
          sid: j.sid,
          owner: j.owner,
          me: j.me,
          projectKey: j.projectKey,
          files: [...j.files],
          color: j.color,
          peers: j.peers.map((p) => ({ ...p })),
          ready: isReady(j),
          problems: [...j.problems].map(([file, reason]) => ({ file, reason })),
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
        const seen = new Set<string>();
        for (const rel of wanted) {
          if (loaded.length >= COEDIT_MAX_FILES) break;
          const r = await loadFile(rootReal, rel);
          if (r.ok && !seen.has(r.abs)) {
            seen.add(r.abs);
            loaded.push(r);
          }
        }
        if (loaded.length === 0) return { ok: false, reason: "no-files" };
      } else {
        const unique = [...new Set(files)];
        if (unique.length === 0 || unique.length > COEDIT_MAX_FILES) {
          return { ok: false, reason: "no-files" };
        }
        const seen = new Set<string>();
        for (const rel of unique) {
          const r = await loadFile(rootReal, rel);
          if (!r.ok) return { ok: false, reason: "file-refused", file: rel, why: r.why };
          // Two names for one file (through a linked directory) would write it twice: one wins.
          if (seen.has(r.abs)) continue;
          seen.add(r.abs);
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
        problems: new Map(),
        inviteTimers: new Map(),
        unanswered: new Set(),
        ended: false,
      };
      for (const l of loaded) {
        const od = {
          rel: l.rel,
          abs: l.abs,
          lastDisk: l.text,
          mode: l.mode,
          stat: l.stat,
          gone: false,
          chain: Promise.resolve(),
          retired: new Set<number>(),
          rev: 0,
        } as Partial<OwnedDoc> as OwnedDoc;
        od.doc = newOwnedDoc(o, od, (d) => d.transact(() => textOf(d).insert(0, l.text), LOAD));
        od.size = sizeTracker(od.doc);
        od.good = Y.encodeStateAsUpdate(od.doc);
        od.goodStale = false;
        o.docs.set(l.rel, od);
      }
      o.poll = setInterval(() => {
        for (const od of o.docs.values()) {
          if (od.gone || o.ended) continue;
          void queue(od, async () => {
            await readDisk(o, od);
            maintain(o, od);
          });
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
      const who = c.login;
      clearTimeout(o.inviteTimers.get(who));
      o.unanswered.delete(who);
      const timer = setTimeout(() => {
        o.inviteTimers.delete(who);
        if (o.ended || !o.session.isInvited(who)) return;
        o.unanswered.add(who);
        changed();
      }, deps.timing?.inviteUnansweredMs ?? INVITE_UNANSWERED_MS);
      timer.unref?.();
      o.inviteTimers.set(who, timer);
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
      if (!inviterStillMay(inv)) {
        invitations.delete(sid);
        return { ok: false, reason: "not-invited" };
      }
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
      let rootReal: string;
      try {
        rootReal = await fs.realpath(local.path);
      } catch {
        rootReal = local.path;
      }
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
      if (!inviterStillMay(inv)) {
        invitations.delete(sid);
        return { ok: false, reason: "not-invited" };
      }
      invitations.delete(sid);
      const j: Joined = {
        sid,
        owner: inv.owner,
        ownerDisplay: inv.ownerDisplay,
        ownerMbox: inv.ownerMbox,
        projectKey: inv.projectKey,
        root: local.path,
        rootReal,
        me: normalizeLogin(me),
        files: inv.files,
        color: 0,
        peers: [],
        docs: new Map(),
        ready: new Set(),
        reasm: createReassembler(COEDIT_MAX_SYNC_BYTES),
        limiter: createCoeditRateLimiter({ perSec: OWNER_FRAMES_PER_SEC }),
        upSeq: 0,
        epochs: new Map(),
        waits: new Map(),
        acks: new Map(),
        held: [],
        problems: new Map(),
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

    async open({ sid, file }) {
      let target: { project: string; root: string; files: readonly string[] } | undefined;
      const o = owned.get(sid);
      if (o !== undefined && !o.ended) {
        target = { project: o.project, root: o.root, files: o.session.files };
      } else {
        const j = joinedSessions.get(sid);
        if (j === undefined || j.state !== "joined") return { ok: false, reason: "no-session" };
        if (!j.files.includes(file)) return { ok: false, reason: "no-file" };
        let projects: CoeditProject[];
        try {
          projects = await deps.projects();
        } catch {
          projects = [];
        }
        const local = projects.find((p) => p.key === j.projectKey && p.path === j.root);
        if (local === undefined) return { ok: false, reason: "no-local-project" };
        target = { project: local.name, root: j.root, files: j.files };
      }
      if (!target.files.includes(file)) return { ok: false, reason: "no-file" };
      if (deps.openInEditor === undefined) return { ok: false, reason: "no-editor" };
      try {
        const opened = await deps.openInEditor({
          project: target.project,
          root: target.root,
          file,
        });
        return opened ? { ok: true } : { ok: false, reason: "failed" };
      } catch {
        return { ok: false, reason: "failed" };
      }
    },

    status,

    editor(peer) {
      const conn: EditorConn = {
        peer,
        subs: new Set(),
        cursors: new Set(),
        reasm: createReassembler(),
        open: [],
        cursors20: createCoeditRateLimiter({ perSec: CURSORS_PER_SEC }),
        gens: new Map(),
        blocked: new Map(),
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
          const e = parseEditorFrame(text);
          if (e === undefined) return;
          if ("t" in e) {
            unbindEditor(conn, e.sid, e.doc, e.g);
            return;
          }
          const { f, g } = e;
          const o = owned.get(f.sid);
          if (o !== undefined && !o.ended) {
            editorOwned(o, conn, f, g);
            return;
          }
          const j = joinedSessions.get(f.sid);
          if (j !== undefined) editorJoined(j, conn, f, g);
        },
        closed() {
          if (!editors.delete(conn)) return;
          // Its updates still waiting on the owner stay queued: what the owner drops of them
          // goes back to another editor as text (`lost`).
          for (const j of joinedSessions.values())
            for (const rel of [...(j.acks.get(conn)?.keys() ?? [])]) flushAcks(j, conn, rel);
          // The client ids this editor introduced are released: deleted when no live doc holds
          // them, else kept as the owner's (so nobody else continues them) but not counted.
          for (const o of owned.values()) {
            const live = liveClients(o);
            for (const [id, claim] of o.claims) {
              if (claim.via !== conn) continue;
              if (live.has(id)) claim.released = true;
              else o.claims.delete(id);
            }
          }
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
