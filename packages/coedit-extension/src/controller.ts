// The editor side of live co-editing: binds the shared files open in this code-server to the
// daemon's Yjs docs and shows the other people's cursors.
//
// Each bound file keeps two Y.Docs:
// - `ydoc` is the shared doc (what the daemon has);
// - `edoc` mirrors the editor's text exactly.
// The user's changes go into edoc first. Their offsets are always right there, because edoc is
// the text the user typed into. From edoc they are forwarded to ydoc and the daemon. Remote
// changes land in ydoc and reach the editor through a version-checked workspace.applyEdit:
// - The edits are computed against edoc on a scratch copy, so they keep the remote ranges
//   (cursors and folds elsewhere stay put).
// - Only once the editor reports that exact text are they merged into edoc.
// - If the user typed first, the edit fails and is recomputed. The keystroke is already in
//   edoc, and Yjs merges the two.
//
// All edoc's of one daemon connection author under one Yjs client id (set after the first pull,
// so Yjs never sees "its own" structs arrive remotely). The daemon counts client ids per person.
//
// A third doc, `adoc`, holds what the editor and the daemon agree on: the daemon's updates the
// editor already shows, plus this editor's updates the daemon acknowledged (`ack`). When the
// daemon rebuilds a doc (`reset`, with the sha256 of the text it rebuilt from), the user's
// unconfirmed changes are the buffer's difference from adoc's text. They are re-applied only
// when that is exact (see `rebasePlan`); otherwise nothing is merged and nothing is dropped.
//
// The invariant, under any delivery delay: every local keystroke ends up either in the shared
// text or in an "unsynced changes" editor (or file). A binding's unconfirmed text is carried by
// the rebind that replaces it (`covered`), or set aside when the binding goes while an answer
// may still drop it (`unbind`); otherwise each update's answer for a binding already gone
// carries its text (a stale `ack` or `lost`), which is put back or set aside.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { COEDIT_MAX_SELECTIONS, minimalReplace } from "@jarvis/core";
import * as Y from "yjs";
import { diffText } from "./diff.js";
import {
  chunkUpdate,
  createReassembler,
  type EditorSession,
  fromB64,
  parseFromDaemon,
  toB64,
} from "./frames.js";
import type {
  TextDocumentWillSaveEvent,
  DecorationOptions,
  DecorationType,
  Disposable,
  TextDocument,
  TextDocumentContentChangeEvent,
  TextEditor,
  VscodeApi,
} from "./vscode-api.js";

export type ControllerDeps = {
  send(text: string): void;
  /** The extension's global storage directory: the last resort for text that could not be put
   *  in an "unsynced changes" editor. */
  storageDir?: string;
  /** At most one append to a file's "unsynced changes" editor per this long (default 5 s). */
  unsyncedEveryMs?: number;
  /** Trailing delay before a selection change is sent (default 40 ms). */
  cursorDelayMs?: number;
  log?(line: string): void;
};

export type Controller = {
  message(text: string): void;
  connected(): void;
  disconnected(): void;
  dispose(): void;
};

const TEXT = "t";
const LOCAL = Symbol("local");
const REMOTE = Symbol("remote");
const PULL = Symbol("pull");
const MAX_OPEN_REPORT = 256;
/** Consecutive failed applyEdits before a file is let go (a read-only or vanished buffer). */
const MAX_APPLY_FAILURES = 8;
/** Attempts to append to an "unsynced changes" editor before the text goes to a file instead. */
const UNSYNCED_ATTEMPTS = 3;
/** At most one append to a file's "unsynced changes" editor per this long; texts set aside
 *  meanwhile go in one append, each under its own header. */
const UNSYNCED_EVERY_MS = 5_000;

/** One colour per seat; the owner is 0. Readable on light and dark themes. */
export const COLORS = ["#e5534b", "#3b82f6", "#16a34a", "#d97706"];

type Edit = { start: number; end: number; text: string };
type RemoteCursor = { color: number; sel: { a: Y.RelativePosition; h: Y.RelativePosition }[] };

/** A change this editor made in an earlier binding of the file, which the owner dropped (it
 *  never became shared): the daemon's text just before and just after it. */
type Lost = { before: string; after: string; kept?: boolean };

type Binding = {
  session: EditorSession;
  rel: string;
  doc: TextDocument;
  /** The real path of `doc`: its key in `byPath`. */
  at: string;
  /** This binding's generation: every `sv`/`up` carries it and every answer echoes it. */
  g: number;
  ydoc: Y.Doc;
  edoc: Y.Doc;
  /** The first full state arrived from the daemon. */
  ready: boolean;
  /** The daemon's answer to this binding's `sv` has not begun (`state`): updates of the file
   *  arriving now were sent to an earlier binding, and its state holds them. */
  awaiting: boolean;
  /** The editor shows edoc's text (initial sync done). */
  synced: boolean;
  /** `pulled`: how many of `unpulled` the pending update carries into edoc. */
  inFlight?: { expected: string; pending?: Uint8Array; pulled?: number };
  flushQueued: boolean;
  failures: number;
  cursors: Map<string, RemoteCursor>;
  cursorTimer?: ReturnType<typeof setTimeout>;
  sentCursor: boolean;
  dead: boolean;
  /** Participant: the user agreed to save the shared text to their own disk. */
  saveOk: boolean;
  /** Participant: the file's bytes on disk just before a save (null: it did not exist). */
  original?: Promise<Uint8Array | null>;
  /** The daemon's updates already in edoc, and this editor's updates the daemon took. */
  adoc: Y.Doc;
  /** This editor's updates sent to the daemon and not answered yet, oldest first. */
  unacked: Uint8Array[];
  /** The daemon's updates in ydoc not yet in edoc (the editor does not show them yet). */
  unpulled: Uint8Array[];
  /** The doc revision of the daemon's last `ack`. */
  rev: number;
  /** Bound again after a reset: how to treat the changes the user had not had confirmed. */
  rebase?: Rebase;
  /** A reset arrived while an edit to the buffer was in flight. That edit may still land, so
   *  the rebind waits for it (else its text would look like the user's own change). */
  resetting?: { hash: string | undefined };
  /** Changes of earlier bindings the daemon reported lost since this one was bound: the first
   *  state may hold them as agreed text; the rebind after the reset takes them back out. */
  lost: Lost[];
  /** Lost changes to put into the shared text at the first sync, each exactly or not at all. */
  fold: Lost[];
  /** The daemon answered one of this binding's updates "not taken": until a rebind carries the
   *  buffer, its difference from adoc is the only copy of that text. */
  staleSeen: boolean;
  /** The user typed into the buffer before its first state (a first bind): the shared text
   *  replaces it, so what they typed goes aside. */
  typedEarly?: boolean;
  /** The daemon is not taking this binding's updates (`busy`: too many wait on the owner): the
   *  refused ones are the last `refused` of `unacked`; local updates since wait in `held`. Once
   *  every earlier one is answered, all go again under a new generation. */
  paused?: { refused: number; held: Uint8Array[] };
};

/** The one "unsynced changes" editor of a shared file, and the queue of snapshots for it.
 *  `batch`: texts waiting for the next append (one per `UNSYNCED_EVERY_MS`). */
type Unsynced = {
  chain: Promise<void>;
  doc?: TextDocument;
  path?: string;
  lastAt?: number;
  batch?: string[];
  timer?: ReturnType<typeof setTimeout>;
  /** Why the text could not be shared, for the warning shown when its editor is created
   *  (default: the shared document was rebuilt). */
  note?: string;
};

/** A second document of a bound file (the same real file under another path, such as a
 *  symlinked project root): VS Code keeps it apart from the bound one, so what the user types
 *  into it cannot be shared. Its text is kept aside instead (`keepStray`), never dropped. */
type Stray = {
  sid: string;
  rel: string;
  /** The bound copy, named in the warning. */
  live: string;
  timer?: ReturnType<typeof setTimeout>;
  /** The text last kept aside. */
  kept?: string;
};

type Rebase = {
  /** adoc's text: what the buffer's unconfirmed changes are relative to. */
  agreed: string;
  /** The daemon's text as this editor knew it (adoc plus the updates not shown yet). */
  known: string;
  /** sha256 of the text the daemon rebuilt from (absent: unknown, never matches). */
  hash?: string;
  /** The user's text was kept aside (it could not be merged exactly): take the shared text. */
  kept?: string;
};

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const keyOf = (sid: string, rel: string): string => `${sid}\0${rel}`;

/** Exact three-way text merge: the change from `base` to `local` and the one to `remote`, both
 *  applied once. When they overlap or merely touch (an insert at the same place counts) the
 *  result would be a guess, so there is none (undefined). */
export function rebaseText(base: string, local: string, remote: string): string | undefined {
  if (local === base) return remote;
  if (remote === base) return local;
  const l = minimalReplace(base, local);
  const r = minimalReplace(base, remote);
  const [x, y] = r.index < l.index ? [r, l] : [l, r];
  if (x.index + x.remove >= y.index) return undefined;
  return (
    base.slice(0, x.index) +
    x.insert +
    base.slice(x.index + x.remove, y.index) +
    y.insert +
    base.slice(y.index + y.remove)
  );
}

/** A random Yjs client id (uint32, like Yjs' own). */
const newClientId = (): number => globalThis.crypto.getRandomValues(new Uint32Array(1))[0] ?? 1;

/** Shared files a participant's editor does not open by itself: editor and CI configuration,
 *  and manifests whose tasks or scripts run on open or save. */
export function autoOpenRefused(rel: string): boolean {
  const parts = rel.split("/");
  const name = parts.at(-1) ?? "";
  return (
    parts.slice(0, -1).some((p) => p === ".vscode" || p === ".github") ||
    name === "package.json" ||
    name === "tasks.json" ||
    name === "settings.json"
  );
}

/** `p` with every symlink resolved (macOS's /tmp is /private/tmp, say), so a session root and
 *  the paths code-server reports compare equal. A missing tail is resolved through its nearest
 *  existing parent; with no existing parent, `p` itself. */
export function realPathOf(p: string): string {
  let head = p;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync.native(head);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch {
      const up = dirname(head);
      if (up === head) return p;
      tail.push(basename(head));
      head = up;
    }
  }
}

const REAL_CACHE_MAX = 2000;

const REFUSAL_TEXT: Record<string, string> = {
  "too-large": "the shared file would grow past its size limit",
  claims: "this editor is using too many connections to the session",
  refused: "the edit was refused",
  error: "the shared document hit an error",
};

export function createController(vscode: VscodeApi, deps: ControllerDeps): Controller {
  const log = deps.log ?? (() => undefined);
  const unsyncedEvery = deps.unsyncedEveryMs ?? UNSYNCED_EVERY_MS;
  const sessions = new Map<string, EditorSession>();
  const bindings = new Map<string, Binding>();
  /** Bindings by the real path of their document (see `realOf`). */
  const byPath = new Map<string, Binding>();
  const realCache = new Map<string, string>();
  const autoOpened = new Set<string>();
  /** Sessions whose participant was already warned that auto save is on. */
  const autoSaveWarned = new Set<string>();
  const reasm = createReassembler();
  const unsynced = new Map<string, Unsynced>();
  const strays = new Map<TextDocument, Stray>();
  let lastFileTs = 0;
  const gens = new Map<string, number>();
  /** `${key}\0${g}`: generations gone whose unconfirmed text is accounted for (carried by the
   *  rebind that replaced them, or set aside): their late answers are ignored. */
  const covered = new Set<string>();
  let waitNote: Disposable | undefined;
  let clientId = newClientId();
  let live = false;
  let disposed = false;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  const subs: Disposable[] = [];

  const send = (frame: object): void => {
    if (live && !disposed) deps.send(JSON.stringify(frame));
  };

  // ---- decorations ----

  let types: { sel: DecorationType; caret: DecorationType }[] | undefined;
  function decoTypes(): { sel: DecorationType; caret: DecorationType }[] {
    types ??= COLORS.map((color) => ({
      sel: vscode.window.createTextEditorDecorationType({ backgroundColor: `${color}40` }),
      caret: vscode.window.createTextEditorDecorationType({
        borderStyle: "solid",
        borderColor: color,
        borderWidth: "0 0 0 2px",
        after: { color: "#ffffff", backgroundColor: color, margin: "0 0 0 2px", fontWeight: "600" },
      }),
    }));
    return types;
  }

  function editorsOf(doc: TextDocument): TextEditor[] {
    return vscode.window.visibleTextEditors.filter((e) => e.document === doc);
  }

  function render(b: Binding): void {
    const eds = editorsOf(b.doc);
    if (eds.length === 0) return;
    const all = decoTypes();
    const sel: DecorationOptions[][] = all.map(() => []);
    const caret: DecorationOptions[][] = all.map(() => []);
    if (!b.dead) {
      const yt = b.edoc.getText(TEXT);
      const at = (r: Y.RelativePosition): number | undefined => {
        const abs = Y.createAbsolutePositionFromRelativePosition(r, b.edoc);
        return abs !== null && abs.type === yt ? abs.index : undefined;
      };
      for (const [who, c] of b.cursors) {
        for (const s of c.sel) {
          const a = at(s.a);
          const h = at(s.h);
          if (a === undefined || h === undefined) continue;
          const head = b.doc.positionAt(h);
          if (a !== h) {
            const [x, y] = a < h ? [a, h] : [h, a];
            sel[c.color]?.push({
              range: new vscode.Range(b.doc.positionAt(x), b.doc.positionAt(y)),
              hoverMessage: `@${who}`,
            });
          }
          caret[c.color]?.push({
            range: new vscode.Range(head, head),
            hoverMessage: `@${who}`,
            renderOptions: { after: { contentText: `@${who}` } },
          });
        }
      }
    }
    for (const ed of eds) {
      all.forEach((t, i) => {
        ed.setDecorations(t.sel, sel[i] ?? []);
        ed.setDecorations(t.caret, caret[i] ?? []);
      });
    }
  }

  // ---- binding ----

  function bind(
    session: EditorSession,
    rel: string,
    doc: TextDocument,
    rebase?: Rebase,
    fold: Lost[] = [],
  ): void {
    const k = keyOf(session.sid, rel);
    const at = realOf(doc.uri.fsPath);
    if (bindings.has(k) || byPath.has(at)) return;
    // A copy the user typed into while another one was live: its text goes aside before the
    // shared text replaces it.
    dropStray(doc, true);
    const g = (gens.get(k) ?? 0) + 1;
    gens.set(k, g);
    const b: Binding = {
      session,
      rel,
      doc,
      at,
      g,
      lost: [],
      fold,
      staleSeen: false,
      ydoc: new Y.Doc(),
      edoc: new Y.Doc(),
      adoc: new Y.Doc(),
      unacked: [],
      unpulled: [],
      rev: 0,
      ready: false,
      awaiting: true,
      synced: false,
      flushQueued: false,
      failures: 0,
      cursors: new Map(),
      sentCursor: false,
      dead: false,
      saveOk: false,
      ...(rebase === undefined ? {} : { rebase }),
    };
    b.ydoc.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin === REMOTE || b.dead) return;
      if (b.paused !== undefined) {
        b.paused.held.push(u);
        return;
      }
      b.unacked.push(u);
      // b.g, not g: a binding resumed after `busy` sends under a new generation.
      for (const c of chunkUpdate(u)) send({ t: "up", sid: session.sid, doc: rel, g: b.g, ...c });
    });
    b.edoc.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin === LOCAL && !b.dead) Y.applyUpdate(b.ydoc, u, LOCAL);
    });
    bindings.set(k, b);
    byPath.set(at, b);
    send({ t: "sv", sid: session.sid, doc: rel, g, d: toB64(Y.encodeStateVector(b.ydoc)) });
    if (session.role === "participant") warnAutoSave(session);
  }

  /** A participant's bound buffer holds the owner's text, so the editor's auto save would write
   *  it over the participant's own file with no one pressing save. The extension's manifest makes
   *  "off" the default (code-server's own default is afterDelay); this covers a user who turned
   *  auto save on: one warning per session, with a button that turns it off. */
  function warnAutoSave(session: EditorSession): void {
    if (autoSaveWarned.has(session.sid)) return;
    autoSaveWarned.add(session.sid);
    const files = vscode.workspace.getConfiguration("files");
    const mode = files.get<string>("autoSave");
    if (mode === undefined || mode === "off") return;
    const off = "Turn off auto save";
    const owner = session.peers.find((p) => p.color === 0)?.login;
    void Promise.resolve(
      vscode.window.showWarningMessage(
        `Auto save is on, so the live files you edit with ${owner === undefined ? "the owner" : `@${owner}`} ` +
          "would be saved over your own copies. Turn auto save off?",
        { modal: false },
        off,
      ),
    ).then(
      (choice) => {
        if (choice === off) void Promise.resolve(files.update("autoSave", "off", true));
      },
      () => undefined,
    );
  }

  /** `carried`: a rebind takes the buffer's unconfirmed text along. `gone`: the daemon is gone,
   *  so nothing sent will be answered. */
  function unbind(b: Binding, tell: boolean, carried = false, gone = false): void {
    if (b.dead) return;
    b.dead = true;
    const k = keyOf(b.session.sid, b.rel);
    if (carried) covered.add(`${k}\0${b.g}`);
    else {
      // Lost changes not put back yet go aside: never dropped with the binding.
      for (const l of [...b.fold, ...b.lost]) if (!l.kept) keepUnsynced(b, l.after);
      // The buffer's unconfirmed text whose answer will not come back with it: already answered
      // "not taken", waiting on a reset's rebind, a first sync, the daemon (busy), or no daemon.
      const pending =
        b.staleSeen ||
        b.resetting !== undefined ||
        b.rebase !== undefined ||
        b.paused !== undefined ||
        b.typedEarly === true ||
        (gone && b.unacked.length > 0);
      if (pending) {
        const text = b.doc.getText();
        const base =
          b.rebase !== undefined && !b.synced
            ? [b.rebase.agreed, b.rebase.kept]
            : [b.adoc.getText(TEXT).toString()];
        if (!base.includes(text)) keepUnsynced(b, text);
        covered.add(`${k}\0${b.g}`);
      }
    }
    if (b.paused !== undefined) noteWaiting();
    clearTimeout(b.cursorTimer);
    if (tell && b.sentCursor) send({ t: "cur", sid: b.session.sid, doc: b.rel, sel: [] });
    // The daemon reports what the owner later drops of this binding's edits as `lost`.
    send({ t: "unbind", sid: b.session.sid, doc: b.rel, g: b.g });
    b.cursors.clear();
    render(b);
    bindings.delete(keyOf(b.session.sid, b.rel));
    if (byPath.get(b.at) === b) byPath.delete(b.at);
    b.ydoc.destroy();
    b.edoc.destroy();
    b.adoc.destroy();
  }

  function realOf(p: string): string {
    let r = realCache.get(p);
    if (r === undefined) {
      if (realCache.size >= REAL_CACHE_MAX) realCache.clear();
      r = realPathOf(p);
      realCache.set(p, r);
    }
    return r;
  }

  function absOf(session: EditorSession, rel: string): string {
    return join(session.root, ...rel.split("/"));
  }

  /** Whether `doc` is the file `rel` of `session`, compared by real path. */
  function isFileOf(session: EditorSession, rel: string, doc: TextDocument): boolean {
    return doc.uri.scheme === "file" && realOf(doc.uri.fsPath) === realOf(absOf(session, rel));
  }

  function inWorkspace(abs: string): boolean {
    const real = realOf(abs);
    return (vscode.workspace.workspaceFolders ?? []).some((f) => {
      const r = relative(realOf(f.uri.fsPath), real);
      return r !== "" && !r.startsWith(`..${sep}`) && r !== ".." && !r.startsWith(sep);
    });
  }

  /** The open documents of `rel` (one file may be open under several paths, through a
   *  symlink), the ones the user sees first. */
  function openCopies(session: EditorSession, rel: string): TextDocument[] {
    const docs = vscode.workspace.textDocuments.filter(
      (d) => !d.isClosed && isFileOf(session, rel, d),
    );
    const seen = new Set(vscode.window.visibleTextEditors.map((e) => e.document));
    return [...docs.filter((d) => seen.has(d)), ...docs.filter((d) => !seen.has(d))];
  }

  function bindOpen(session: EditorSession): void {
    for (const rel of session.files) {
      const doc = openCopies(session, rel)[0];
      if (doc !== undefined) bind(session, rel, doc);
    }
  }

  async function autoOpen(session: EditorSession): Promise<void> {
    if (autoOpened.has(session.sid)) return;
    autoOpened.add(session.sid);
    let first = true;
    for (const rel of session.files) {
      const abs = absOf(session, rel);
      if (!inWorkspace(abs)) continue;
      if (autoOpenRefused(rel)) {
        log(`not opening ${rel} by itself (open it yourself to edit it live)`);
        continue;
      }
      try {
        // The copy already open (bound, or under the workspace's own path for the file) is the
        // one opened and shown: opening the session's real path again would make a second
        // document of the same file that cannot be bound, and the user would type into it.
        const bound = bindings.get(keyOf(session.sid, rel))?.doc;
        const doc =
          (bound !== undefined && !bound.isClosed ? bound : openCopies(session, rel)[0]) ??
          (await vscode.workspace.openTextDocument(vscode.Uri.file(abs)));
        const current = sessions.get(session.sid);
        if (current !== undefined) bind(current, rel, doc);
        if (first) {
          first = false;
          await vscode.window.showTextDocument(doc, { preview: false });
        }
      } catch {
        log(`could not open ${rel} in this checkout`);
      }
    }
  }

  // ---- remote to editor ----

  /** The daemon's text as this editor knows it: adoc plus the updates not shown yet. */
  function knownText(b: Binding): string {
    const k = new Y.Doc();
    try {
      Y.applyUpdate(k, Y.encodeStateAsUpdate(b.adoc));
      for (const u of b.unpulled) Y.applyUpdate(k, u);
      return k.getText(TEXT).toString();
    } finally {
      k.destroy();
    }
  }

  function scheduleFlush(b: Binding): void {
    if (b.flushQueued || b.dead) return;
    b.flushQueued = true;
    queueMicrotask(() => {
      b.flushQueued = false;
      flush(b);
    });
  }

  /** The daemon's updates now in edoc (the first `n` not shown yet) join adoc. */
  function pulled(b: Binding, n = b.unpulled.length): void {
    for (const u of b.unpulled.splice(0, n)) Y.applyUpdate(b.adoc, u, PULL);
  }

  function initialSync(b: Binding): void {
    if (b.dead || b.inFlight || b.resetting) return;
    const pending = Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(b.edoc));
    Y.applyUpdate(b.edoc, pending, PULL);
    pulled(b);
    b.edoc.clientID = clientId;
    const target = b.edoc.getText(TEXT).toString();
    const current = b.doc.getText();
    if (b.typedEarly && b.rebase === undefined) {
      // Never merged by guess into a text it was not made against, never wiped silently.
      b.typedEarly = false;
      if (current !== target && b.session.role !== "owner") keepUnsynced(b, current);
    }
    // What the buffer should show: on a first bind the shared text, except that the owner's open
    // buffer (maybe unsaved) is what they see, so it becomes the shared text.
    const plan = foldLost(
      b,
      b.rebase !== undefined
        ? rebasePlan(b, b.rebase, current, target)
        : current === target || b.session.role === "owner"
          ? current
          : target,
    );
    if (plan === current) {
      b.rebase = undefined;
      b.fold = [];
      b.synced = true;
      if (target !== current) replaceLocal(b, current);
      render(b);
      return;
    }
    // The buffer changes first; once it shows `plan`, commit() shares any local part of it.
    const r = minimalReplace(current, plan);
    apply(b, [{ start: r.index, end: r.index + r.remove, text: r.insert }], plan, undefined);
  }

  /** Binds `b`'s buffer again after a reset, carrying what the user had not had confirmed. */
  function rebind(b: Binding): void {
    if (b.dead || b.resetting === undefined) return;
    const hash = b.resetting.hash;
    const fold = [...b.fold];
    // Not synced yet: the buffer still has the earlier round's base (or none on a first bind),
    // and lost changes are not in it: they are put into the new doc's text at the first sync.
    let prior: Rebase | undefined = b.rebase;
    if (b.synced) {
      let agreed = b.adoc.getText(TEXT).toString();
      let known = knownText(b);
      // This binding's first state may have held lost changes as agreed: taken back out, they
      // are part of the user's unconfirmed changes again. One that cannot be taken out exactly
      // stays agreed and is put back into the new doc at the first sync instead.
      const back: Lost[] = [];
      for (const l of [...b.lost].reverse()) {
        const a = rebaseText(l.after, l.before, agreed);
        const k = a === undefined ? undefined : rebaseText(l.after, l.before, known);
        if (a !== undefined && k !== undefined) {
          agreed = a;
          known = k;
        } else back.unshift(l);
      }
      fold.push(...back);
      prior = { agreed, known };
    } else fold.push(...b.lost);
    b.fold = [];
    b.lost = [];
    unbind(b, false, true);
    bind(b.session, b.rel, b.doc, prior === undefined ? undefined : { ...prior, hash }, fold);
    const next = bindings.get(keyOf(b.session.sid, b.rel));
    if (next !== undefined && prior === undefined && b.typedEarly) next.typedEarly = true;
  }

  /** Puts lost changes into `text`: each exactly (its edit does not touch any other change since
   *  its own base) or, if not, into the "unsynced changes" editor (once). No side effect besides
   *  that, so a retried first sync folds the same. */
  function foldLost(b: Binding, text: string): string {
    let t = text;
    for (const l of b.fold) {
      const m = rebaseText(l.before, l.after, t);
      if (m !== undefined) t = m;
      else if (!l.kept) {
        l.kept = true;
        keepUnsynced(b, l.after);
      }
    }
    return t;
  }

  /** After a reset. The user's unconfirmed changes are `current` against `agreed`; the new doc's
   *  text is `target`. They are re-applied only when that is exact:
   *  - the daemon rebuilt from exactly the text this editor knew (the hash matches) and the
   *    changes since, on each side, do not touch: both are kept, each once;
   *  - else, nobody changed the shared text since what the buffer was based on: the buffer is
   *    kept as one local edit.
   *  Otherwise the shared text is kept and the user's text goes to an "unsynced changes" editor.
   *  Never merged by guess, never dropped silently. */
  function rebasePlan(b: Binding, rb: Rebase, current: string, target: string): string {
    if (rb.kept !== undefined) {
      if (current !== rb.kept && current !== rb.agreed) {
        rb.kept = current;
        keepUnsynced(b, current);
      }
      return target;
    }
    if (current === rb.agreed) return target;
    if (rb.hash !== undefined && sha256(rb.known) === rb.hash) {
      const merged = rebaseText(rb.agreed, current, target);
      if (merged !== undefined) return merged;
    }
    if (target === rb.agreed) return current;
    rb.kept = current;
    keepUnsynced(b, current);
    return target;
  }

  /** Keeps a snapshot of the user's text that could not be shared. Snapshots of one file are
   *  queued, in order, and appended to that file's single "unsynced changes" editor, each under
   *  a header with its time; never lost: when the editor cannot take it, it goes to a file. */
  function keepUnsynced(b: Binding, text: string): void {
    keepUnsyncedAt(b.session.sid, b.rel, text);
  }

  function keepUnsyncedAt(sid: string, rel: string, text: string, note?: string): void {
    const k = keyOf(sid, rel);
    let u = unsynced.get(k);
    if (u === undefined) {
      u = { chain: Promise.resolve() };
      unsynced.set(k, u);
    }
    if (note !== undefined) u.note = note;
    const entry = u;
    const snapshot = `----- Your text of ${rel}, not shared (${new Date().toISOString()}) -----\n${text}`;
    const t = Date.now();
    if (
      entry.batch === undefined &&
      (entry.lastAt === undefined || t - entry.lastAt >= unsyncedEvery)
    ) {
      entry.lastAt = t;
      queueSnapshot(entry, rel, snapshot);
      return;
    }
    // A text keeps arriving aside (an owner taking nothing): one append per interval, not one
    // editor change and warning per keystroke. The same text twice is kept once.
    entry.batch ??= [];
    if (!entry.batch.some((x) => x.endsWith(`-----\n${text}`))) entry.batch.push(snapshot);
    if (entry.timer === undefined) {
      const wait = Math.max(0, (entry.lastAt ?? t) + unsyncedEvery - t);
      entry.timer = setTimeout(() => flushBatch(entry, rel), wait);
    }
  }

  function flushBatch(u: Unsynced, rel: string): void {
    clearTimeout(u.timer);
    u.timer = undefined;
    const batch = u.batch;
    u.batch = undefined;
    if (batch === undefined || batch.length === 0) return;
    u.lastAt = Date.now();
    queueSnapshot(u, rel, batch.join("\n"));
  }

  function queueSnapshot(u: Unsynced, rel: string, snapshot: string): void {
    u.chain = u.chain.then(
      () => saveUnsynced(u, rel, snapshot),
      () => saveUnsynced(u, rel, snapshot),
    );
  }

  /** Texts waiting for their append go now (the extension is going away). */
  function flushBatches(): void {
    for (const [k, u] of unsynced) flushBatch(u, k.slice(k.indexOf("\0") + 1));
  }

  /** One status while any binding waits on the owner (`busy`), gone once none does. */
  function noteWaiting(): void {
    const waiting = [...bindings.values()].find((x) => x.paused !== undefined && !x.dead);
    if (waiting === undefined) {
      waitNote?.dispose();
      waitNote = undefined;
      return;
    }
    if (waitNote !== undefined) return;
    const owner = waiting.session.peers.find((p) => p.color === 0)?.login;
    const who = owner === undefined ? "the session owner" : `@${owner}`;
    waitNote = vscode.window.setStatusBarMessage?.(`Waiting for ${who}…`, 0x7fffffff);
  }

  /** Every update sent before `busy` is answered: the refused ones and those typed since go
   *  again, in order, under a new generation (the daemon takes a generation's updates in order,
   *  so none of them may land after one it refused). */
  function maybeResume(b: Binding): void {
    const p = b.paused;
    if (p === undefined || b.dead || b.unacked.length > p.refused) return;
    const k = keyOf(b.session.sid, b.rel);
    covered.add(`${k}\0${b.g}`);
    const g = (gens.get(k) ?? 0) + 1;
    gens.set(k, g);
    b.g = g;
    b.paused = undefined;
    noteWaiting();
    const sid = b.session.sid;
    send({ t: "sv", sid, doc: b.rel, g, d: toB64(Y.encodeStateVector(b.ydoc)) });
    b.unacked.push(...p.held);
    for (const u of b.unacked)
      for (const c of chunkUpdate(u)) send({ t: "up", sid, doc: b.rel, g, ...c });
  }

  /** A change of a binding gone (generation `g`) the daemon did not take, with its text. */
  function lostChange(sid: string, rel: string, g: number, l: Lost): void {
    const k = keyOf(sid, rel);
    if (covered.has(`${k}\0${g}`)) return;
    const b = bindings.get(k);
    if (b === undefined || b.g === g) {
      keepUnsyncedAt(sid, rel, l.after);
      return;
    }
    // No state yet: the one coming may lack the change: put it in at the first sync. Else the
    // state held it (as agreed): taken out at the rebind after the reset that follows a drop.
    if (b.ready) b.lost.push(l);
    else b.fold.push(l);
  }

  async function saveUnsynced(u: Unsynced, rel: string, snapshot: string): Promise<void> {
    let fresh = false;
    let landed = false;
    try {
      if (u.doc === undefined || u.doc.isClosed) {
        u.path = unsyncedName(u, rel);
        u.doc = await vscode.workspace.openTextDocument(
          vscode.Uri.from({ scheme: "untitled", path: u.path }),
        );
        fresh = true;
      }
      landed = await appendTo(u.doc, snapshot);
    } catch {
      landed = false;
    }
    if (!landed) {
      await saveUnsyncedFile(rel, snapshot);
      return;
    }
    if (fresh) {
      const why =
        u.note ??
        `Jarvis could not put your latest edits to ${rel} back after the shared document was ` +
          "rebuilt: it changed meanwhile. The shared text is kept;";
      u.note = undefined;
      void vscode.window.showWarningMessage(`${why} your text is in "${u.path}", unsaved.`, {
        modal: false,
      });
    }
    try {
      await vscode.window.showTextDocument(u.doc as TextDocument, { preview: false });
    } catch {
      log(`could not show the unsynced changes of ${rel}`);
    }
  }

  /** A name no open untitled editor (or another file's unsynced editor) has. */
  function unsyncedName(u: Unsynced, rel: string): string {
    const name = basename(rel);
    const taken = new Set(
      vscode.workspace.textDocuments
        .filter((d) => d.uri.scheme === "untitled")
        .map((d) => d.uri.fsPath),
    );
    for (const other of unsynced.values()) {
      if (other !== u && other.path !== undefined && !(other.doc?.isClosed ?? false))
        taken.add(other.path);
    }
    for (let n = 1; ; n++) {
      const path =
        n === 1 ? `Your unsynced changes (${name})` : `Your unsynced changes ${n} (${name})`;
      if (!taken.has(path)) return path;
    }
  }

  /** Appends at the end of `doc`, against its current version each time (the user may be typing
   *  in it); false after the last attempt failed. */
  async function appendTo(doc: TextDocument, snapshot: string): Promise<boolean> {
    for (let i = 0; i < UNSYNCED_ATTEMPTS; i++) {
      if (doc.isClosed) return false;
      const cur = doc.getText();
      const gap = cur === "" || cur.endsWith("\n") ? "" : "\n";
      const at = doc.positionAt(cur.length);
      const we = new vscode.WorkspaceEdit();
      we.replace(doc.uri, new vscode.Range(at, at), gap + snapshot);
      let ok = false;
      try {
        ok = await vscode.workspace.applyEdit(we);
      } catch {
        ok = false;
      }
      if (ok) return true;
    }
    return false;
  }

  /** The last resort: a file in the extension's storage, and a warning naming it. */
  async function saveUnsyncedFile(rel: string, snapshot: string): Promise<void> {
    const ts = Math.max(Date.now(), lastFileTs + 1);
    lastFileTs = ts;
    const name = `unsynced-${rel.replace(/[^A-Za-z0-9._-]/g, "_")}-${ts}.txt`;
    const dir = deps.storageDir;
    if (dir !== undefined) {
      const path = join(dir, name);
      try {
        await vscode.workspace.fs.writeFile(
          vscode.Uri.file(path),
          new TextEncoder().encode(snapshot),
        );
        void vscode.window.showWarningMessage(
          `Jarvis could not put your latest edits to ${rel} back after the shared document was ` +
            `rebuilt, nor open an editor for them. The shared text is kept; your text is saved ` +
            `in ${path}.`,
          { modal: false },
        );
        return;
      } catch {
        log(`could not save the unsynced changes of ${rel}`);
      }
    }
    void vscode.window.showErrorMessage(
      `Jarvis could not keep your unsynced edits to ${rel} anywhere. Copy them from the ` +
        "editor's undo history before closing it.",
    );
  }

  function flush(b: Binding): void {
    if (b.dead || !b.synced || b.inFlight || b.resetting) return;
    const pending = Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(b.edoc));
    // Where the pending changes land, measured on a scratch copy of what the editor shows.
    const scratch = new Y.Doc();
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(b.edoc));
    const st = scratch.getText(TEXT);
    const before = st.toString();
    let delta: Y.YTextEvent["delta"] | undefined;
    st.observe((e) => {
      delta = e.delta;
    });
    Y.applyUpdate(scratch, pending);
    const target = st.toString();
    scratch.destroy();
    if (target === before) {
      Y.applyUpdate(b.edoc, pending, PULL);
      pulled(b);
      render(b);
      return;
    }
    apply(b, editsOf(delta, before, target), target, pending, b.unpulled.length);
  }

  function editsOf(
    delta: Y.YTextEvent["delta"] | undefined,
    before: string,
    after: string,
  ): Edit[] {
    if (delta === undefined) {
      const r = minimalReplace(before, after);
      return [{ start: r.index, end: r.index + r.remove, text: r.insert }];
    }
    const out: Edit[] = [];
    let at = 0;
    for (const op of delta) {
      if (op.retain !== undefined) at += op.retain;
      else if (op.delete !== undefined) {
        const last = out.at(-1);
        if (last && last.end === at) last.end += op.delete;
        else out.push({ start: at, end: at + op.delete, text: "" });
        at += op.delete;
      } else if (typeof op.insert === "string") {
        const last = out.at(-1);
        if (last && last.end === at) last.text += op.insert;
        else out.push({ start: at, end: at, text: op.insert });
      }
    }
    return out;
  }

  function apply(
    b: Binding,
    edits: Edit[],
    expected: string,
    pending: Uint8Array | undefined,
    pulledCount = 0,
  ): void {
    const flight =
      pending === undefined ? { expected } : { expected, pending, pulled: pulledCount };
    b.inFlight = flight;
    const we = new vscode.WorkspaceEdit();
    for (const e of edits) {
      we.replace(
        b.doc.uri,
        new vscode.Range(b.doc.positionAt(e.start), b.doc.positionAt(e.end)),
        e.text,
      );
    }
    const settle = (ok: boolean): void => {
      if (b.dead || b.inFlight !== flight) return;
      if (ok && b.doc.getText() === expected) {
        commit(b);
        return;
      }
      b.inFlight = undefined;
      if (b.resetting) {
        rebind(b);
        return;
      }
      b.failures += 1;
      if (b.failures > MAX_APPLY_FAILURES || b.doc.isClosed) {
        log(`gave up applying shared edits to ${b.rel}`);
        unbind(b, true);
        return;
      }
      if (b.synced) scheduleFlush(b);
      else queueMicrotask(() => initialSync(b));
    };
    vscode.workspace.applyEdit(we).then(settle, () => settle(false));
  }

  /** The editor now shows the in-flight text: edoc catches up and the next flush may go. */
  function commit(b: Binding): void {
    const flight = b.inFlight;
    if (flight === undefined) return;
    b.inFlight = undefined;
    b.failures = 0;
    if (flight.pending !== undefined) {
      Y.applyUpdate(b.edoc, flight.pending, PULL);
      pulled(b, flight.pulled);
    }
    b.synced = true;
    b.rebase = undefined;
    b.fold = [];
    if (b.resetting) {
      // The edit landed: what it showed is now agreed, and the reset proceeds from there.
      rebind(b);
      return;
    }
    // After a reset the buffer may now hold the user's re-applied changes: they go out as one
    // local edit. Otherwise never expected; the editor's text is what the user sees, so it wins.
    if (b.edoc.getText(TEXT).toString() !== b.doc.getText()) replaceLocal(b, b.doc.getText());
    render(b);
    scheduleFlush(b);
  }

  // ---- editor to shared ----

  /** The buffer's text as local edits to edoc: only what differs, so text both have keeps its
   *  items (and others' concurrent edits in it stay put). */
  function replaceLocal(b: Binding, text: string): void {
    const yt = b.edoc.getText(TEXT);
    const edits = diffText(yt.toString(), text);
    b.edoc.transact(() => {
      for (const e of edits.reverse()) {
        if (e.end > e.start) yt.delete(e.start, e.end - e.start);
        if (e.text !== "") yt.insert(e.start, e.text);
      }
    }, LOCAL);
  }

  function onChange(doc: TextDocument, changes: readonly TextDocumentContentChangeEvent[]): void {
    const b = byPath.get(realOf(doc.uri.fsPath));
    if (b === undefined || b.dead || changes.length === 0) return;
    if (b.doc !== doc) {
      if (doc.uri.scheme === "file" && !doc.isClosed) strayEdit(b, doc);
      return;
    }
    const text = doc.getText();
    if (b.inFlight && text === b.inFlight.expected) {
      commit(b);
      return;
    }
    // Before a first bind's first sync the shared text is about to replace this buffer: what the
    // user typed goes aside then. Waiting to rebind after a reset (or a rebind's first sync): the
    // change is in the buffer, which the rebind takes as it is.
    if (!b.synced || b.resetting) {
      if (!b.synced && b.rebase === undefined) b.typedEarly = true;
      return;
    }
    const yt = b.edoc.getText(TEXT);
    b.edoc.transact(() => {
      for (const c of [...changes].sort((x, y) => y.rangeOffset - x.rangeOffset)) {
        if (c.rangeLength > 0) yt.delete(c.rangeOffset, c.rangeLength);
        if (c.text !== "") yt.insert(c.rangeOffset, c.text);
      }
    }, LOCAL);
    if (yt.toString() !== text) replaceLocal(b, text);
    render(b);
    scheduleFlush(b);
  }

  /** The user typed into a second copy of the bound file `b`: it is not live, so its text is
   *  kept aside (the latest one, at most once per `unsyncedEvery`) rather than dropped. */
  function strayEdit(b: Binding, doc: TextDocument): void {
    let s = strays.get(doc);
    if (s === undefined) {
      s = { sid: b.session.sid, rel: b.rel, live: b.doc.uri.fsPath };
      strays.set(doc, s);
    }
    const entry = s;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => keepStray(doc, entry), unsyncedEvery);
  }

  function keepStray(doc: TextDocument, s: Stray): void {
    clearTimeout(s.timer);
    s.timer = undefined;
    const text = doc.getText();
    // Nothing of the user's own: the copy holds what is shared (or what was kept already).
    const live = bindings.get(keyOf(s.sid, s.rel));
    if (text === s.kept || (live !== undefined && text === live.doc.getText())) return;
    s.kept = text;
    log(`kept aside edits made in a copy of ${s.rel} that is not live`);
    keepUnsyncedAt(
      s.sid,
      s.rel,
      text,
      `${s.rel} is open twice (under two paths); only ${s.live} is live. What you typed in ` +
        "the other copy was not shared;",
    );
  }

  /** Forgets a second copy (closed, or about to be bound), keeping its text aside first. */
  function dropStray(doc: TextDocument, keep: boolean): void {
    const s = strays.get(doc);
    if (s === undefined) return;
    strays.delete(doc);
    if (keep && s.timer !== undefined) keepStray(doc, s);
    clearTimeout(s.timer);
  }

  function onSelection(editor: TextEditor): void {
    const b = byPath.get(realOf(editor.document.uri.fsPath));
    if (b === undefined || b.doc !== editor.document || b.dead || !b.synced) return;
    clearTimeout(b.cursorTimer);
    b.cursorTimer = setTimeout(() => {
      if (b.dead) return;
      const yt = b.edoc.getText(TEXT);
      const rel = (offset: number): string =>
        toB64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(yt, offset)));
      const sel = editor.selections.slice(0, COEDIT_MAX_SELECTIONS).map((s) => ({
        a: rel(editor.document.offsetAt(s.anchor)),
        h: rel(editor.document.offsetAt(s.active)),
      }));
      b.sentCursor = sel.length > 0;
      send({ t: "cur", sid: b.session.sid, doc: b.rel, sel });
    }, deps.cursorDelayMs ?? 40);
  }

  // ---- daemon frames ----

  function onSessions(list: EditorSession[]): void {
    const next = new Map(list.map((s) => [s.sid, s]));
    for (const b of [...bindings.values()]) {
      const s = next.get(b.session.sid);
      if (s === undefined || !s.files.includes(b.rel) || s.root !== b.session.root)
        unbind(b, false);
    }
    for (const sid of [...sessions.keys()]) if (!next.has(sid)) autoOpened.delete(sid);
    realCache.clear();
    sessions.clear();
    for (const s of list) {
      sessions.set(s.sid, s);
      const logins = new Set(s.peers.map((p) => p.login));
      for (const b of bindings.values()) {
        if (b.session.sid !== s.sid) continue;
        b.session = s;
        for (const who of [...b.cursors.keys()]) if (!logins.has(who)) b.cursors.delete(who);
        render(b);
      }
      bindOpen(s);
      if (s.role === "participant") void autoOpen(s);
    }
  }

  function onCursor(b: Binding, who: string, color: number, sel: { a: string; h: string }[]): void {
    if (who === b.session.me.login) return;
    if (sel.length === 0) {
      b.cursors.delete(who);
    } else {
      try {
        b.cursors.set(who, {
          color,
          sel: sel.map((s) => ({
            a: Y.decodeRelativePosition(fromB64(s.a)),
            h: Y.decodeRelativePosition(fromB64(s.h)),
          })),
        });
      } catch {
        return;
      }
    }
    render(b);
  }

  function message(text: string): void {
    if (disposed) return;
    const f = parseFromDaemon(text);
    if (f === undefined) return;
    switch (f.t) {
      case "ready":
        return;
      case "sessions":
        onSessions(f.sessions);
        return;
      case "reset": {
        // The daemon rebuilt this doc: drop ours and bind again under a fresh client id (the
        // old one is retired for that doc).
        const b = bindings.get(keyOf(f.sid, f.doc));
        if (b === undefined) return;
        clientId = newClientId();
        reasm.clear(keyOf(f.sid, f.doc));
        b.resetting = { hash: f.h };
        if (b.inFlight === undefined) rebind(b);
        return;
      }
      case "error": {
        const b = bindings.get(keyOf(f.sid, f.doc));
        if (b === undefined) return;
        unbind(b, true);
        void vscode.window.showErrorMessage(
          `Jarvis could not share your edit to ${f.doc}: ${REFUSAL_TEXT[f.reason] ?? f.reason}. ` +
            "It is no longer live here; close and reopen the file to share it again.",
        );
        return;
      }
      case "end": {
        for (const b of [...bindings.values()]) if (b.session.sid === f.sid) unbind(b, false);
        sessions.delete(f.sid);
        autoOpened.delete(f.sid);
        return;
      }
      case "state": {
        const b = bindings.get(keyOf(f.sid, f.doc));
        if (b === undefined || b.g !== f.g || !b.awaiting) return;
        b.awaiting = false;
        reasm.clear(keyOf(f.sid, f.doc));
        return;
      }
      case "up": {
        const b = bindings.get(keyOf(f.sid, f.doc));
        if (b === undefined || b.awaiting) return;
        const bytes = reasm.push(keyOf(f.sid, f.doc), f);
        if (bytes === undefined) return;
        try {
          Y.applyUpdate(b.ydoc, bytes, REMOTE);
        } catch {
          log(`bad update for ${f.doc}`);
          return;
        }
        b.unpulled.push(bytes);
        if (!b.ready) {
          b.ready = true;
          initialSync(b);
        } else scheduleFlush(b);
        return;
      }
      case "ack": {
        // Answers in order to this binding's updates. An answer for another generation is for
        // an earlier binding of the same file (answers wait on the owner, so they may arrive
        // after this binding's first state): ignored; the daemon reports what it lost as `lost`.
        const b = bindings.get(keyOf(f.sid, f.doc));
        if (b === undefined || f.g !== b.g) {
          // For a binding gone (closed while this was on its way): its text is kept unless
          // that binding's unconfirmed text was carried or set aside already.
          if (!f.ok && f.before !== undefined && f.after !== undefined)
            lostChange(f.sid, f.doc, f.g, { before: f.before, after: f.after });
          return;
        }
        const u = b.unacked.shift();
        if (u === undefined) return;
        if (f.ok) {
          b.rev = f.rev;
          Y.applyUpdate(b.adoc, u, PULL);
        } else b.staleSeen = true;
        // A stale update stays out of adoc: it is part of the buffer's unconfirmed changes.
        maybeResume(b);
        return;
      }
      case "lost": {
        // An earlier binding's change the owner dropped. With a binding of the file it is put
        // back at the coming rebind (or first sync); without one it goes aside.
        lostChange(f.sid, f.doc, f.g, { before: f.before, after: f.after });
        return;
      }
      case "busy": {
        // The daemon is not taking this file's edits: too many wait on the owner. The refused
        // update (and every later one of this generation) stays in the buffer; nothing more is
        // sent until the earlier ones are answered, then all go again (maybeResume).
        const b = bindings.get(keyOf(f.sid, f.doc));
        if (b === undefined || b.g !== f.g) return;
        b.paused ??= { refused: 0, held: [] };
        b.paused.refused += 1;
        noteWaiting();
        maybeResume(b);
        return;
      }
      case "cur": {
        const b = bindings.get(keyOf(f.sid, f.doc));
        if (b === undefined || f.who === undefined || f.color === undefined) return;
        onCursor(b, f.who, f.color, f.sel);
        return;
      }
    }
  }

  // ---- participant saves ----
  //
  // A participant's bound buffer holds the owner's text; saving it would write that over the
  // participant's own checkout. VS Code cannot cancel a save from an extension, so the bytes on
  // disk are read before the save lands and put back unless the user says to keep the save.

  function onWillSave(e: TextDocumentWillSaveEvent): void {
    const b = byPath.get(realOf(e.document.uri.fsPath));
    if (b === undefined || b.doc !== e.document || b.dead) return;
    if (b.session.role !== "participant" || b.saveOk) return;
    const original = Promise.resolve(vscode.workspace.fs.readFile(e.document.uri)).then(
      (bytes) => bytes,
      () => null,
    );
    b.original = original;
    e.waitUntil(original.then(() => undefined));
  }

  async function onDidSave(doc: TextDocument): Promise<void> {
    const b = byPath.get(realOf(doc.uri.fsPath));
    if (b === undefined || b.doc !== doc || b.original === undefined) return;
    const original = b.original;
    b.original = undefined;
    const keep = "Keep it on my disk";
    const owner = b.session.peers.find((p) => p.color === 0)?.login;
    const choice = await vscode.window.showWarningMessage(
      `You saved ${owner === undefined ? "the" : `@${owner}'s`} live version of ${b.rel} ` +
        "over your own copy. Keep it?",
      { modal: true },
      keep,
    );
    if (choice === keep) {
      b.saveOk = true;
      return;
    }
    // Unbound first: when the editor reloads the restored file, nothing is sent to the session.
    unbind(b, true);
    const bytes = await original;
    try {
      if (bytes === null) await vscode.workspace.fs.delete(doc.uri);
      else await vscode.workspace.fs.writeFile(doc.uri, bytes);
    } catch {
      log(`could not restore ${b.rel}`);
      return;
    }
    void vscode.window.showInformationMessage(
      `Put your own ${b.rel} back on disk; it is no longer live here.`,
    );
  }

  // ---- open files (for "share what I have open") ----

  function reportOpen(): void {
    clearTimeout(openTimer);
    openTimer = setTimeout(() => {
      const files = vscode.workspace.textDocuments
        .filter((d) => d.uri.scheme === "file" && !d.isClosed)
        .map((d) => d.uri.fsPath)
        .slice(0, MAX_OPEN_REPORT);
      send({ t: "open", files });
    }, 0);
  }

  subs.push(
    vscode.workspace.onDidChangeTextDocument((e) => onChange(e.document, e.contentChanges)),
    vscode.workspace.onDidOpenTextDocument((doc) => {
      reportOpen();
      if (doc.uri.scheme !== "file") return;
      for (const s of sessions.values()) {
        const rel = s.files.find((r) => isFileOf(s, r, doc));
        if (rel !== undefined) bind(s, rel, doc);
      }
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      reportOpen();
      dropStray(doc, true);
      const b = byPath.get(realOf(doc.uri.fsPath));
      if (b === undefined || b.doc !== doc) return;
      unbind(b, true);
      // Another copy of the file still open (under another path) becomes the live one.
      const s = sessions.get(b.session.sid);
      if (s !== undefined) bindOpen(s);
    }),
    vscode.workspace.onWillSaveTextDocument(onWillSave),
    vscode.workspace.onDidSaveTextDocument((doc) => void onDidSave(doc)),
    vscode.window.onDidChangeTextEditorSelection((e) => onSelection(e.textEditor)),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      for (const b of bindings.values()) render(b);
    }),
  );

  function dropAll(gone = false): void {
    for (const b of [...bindings.values()]) unbind(b, false, false, gone);
    sessions.clear();
    autoOpened.clear();
  }

  return {
    message,
    connected() {
      live = true;
      clientId = newClientId();
      reportOpen();
    },
    disconnected() {
      live = false;
      dropAll(true);
    },
    dispose() {
      dropAll();
      for (const doc of [...strays.keys()]) dropStray(doc, true);
      flushBatches();
      waitNote?.dispose();
      disposed = true;
      clearTimeout(openTimer);
      for (const s of subs) s.dispose();
      for (const t of types ?? []) {
        t.sel.dispose();
        t.caret.dispose();
      }
    },
  };
}
