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
import { createHash } from "node:crypto";
import { basename, join, relative, sep } from "node:path";
import { COEDIT_MAX_SELECTIONS, minimalReplace } from "@jarvis/core";
import * as Y from "yjs";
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
/** One colour per seat; the owner is 0. Readable on light and dark themes. */
export const COLORS = ["#e5534b", "#3b82f6", "#16a34a", "#d97706"];

type Edit = { start: number; end: number; text: string };
type RemoteCursor = { color: number; sel: { a: Y.RelativePosition; h: Y.RelativePosition }[] };

type Binding = {
  session: EditorSession;
  rel: string;
  doc: TextDocument;
  ydoc: Y.Doc;
  edoc: Y.Doc;
  /** The first full state arrived from the daemon. */
  ready: boolean;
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

const REFUSAL_TEXT: Record<string, string> = {
  "too-large": "the shared file would grow past its size limit",
  claims: "this editor is using too many connections to the session",
  refused: "the edit was refused",
  error: "the shared document hit an error",
};

export function createController(vscode: VscodeApi, deps: ControllerDeps): Controller {
  const log = deps.log ?? (() => undefined);
  const sessions = new Map<string, EditorSession>();
  const bindings = new Map<string, Binding>();
  const byPath = new Map<string, Binding>();
  const autoOpened = new Set<string>();
  const reasm = createReassembler();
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

  function bind(session: EditorSession, rel: string, doc: TextDocument, rebase?: Rebase): void {
    const k = keyOf(session.sid, rel);
    if (bindings.has(k) || byPath.has(doc.uri.fsPath)) return;
    const b: Binding = {
      session,
      rel,
      doc,
      ydoc: new Y.Doc(),
      edoc: new Y.Doc(),
      adoc: new Y.Doc(),
      unacked: [],
      unpulled: [],
      rev: 0,
      ready: false,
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
      b.unacked.push(u);
      for (const c of chunkUpdate(u)) send({ t: "up", sid: session.sid, doc: rel, ...c });
    });
    b.edoc.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin === LOCAL && !b.dead) Y.applyUpdate(b.ydoc, u, LOCAL);
    });
    bindings.set(k, b);
    byPath.set(doc.uri.fsPath, b);
    send({ t: "sv", sid: session.sid, doc: rel, d: toB64(Y.encodeStateVector(b.ydoc)) });
  }

  function unbind(b: Binding, tell: boolean): void {
    if (b.dead) return;
    b.dead = true;
    clearTimeout(b.cursorTimer);
    if (tell && b.sentCursor) send({ t: "cur", sid: b.session.sid, doc: b.rel, sel: [] });
    b.cursors.clear();
    render(b);
    bindings.delete(keyOf(b.session.sid, b.rel));
    if (byPath.get(b.doc.uri.fsPath) === b) byPath.delete(b.doc.uri.fsPath);
    b.ydoc.destroy();
    b.edoc.destroy();
    b.adoc.destroy();
  }

  function absOf(session: EditorSession, rel: string): string {
    return join(session.root, ...rel.split("/"));
  }

  function inWorkspace(abs: string): boolean {
    return (vscode.workspace.workspaceFolders ?? []).some((f) => {
      const r = relative(f.uri.fsPath, abs);
      return r !== "" && !r.startsWith(`..${sep}`) && r !== ".." && !r.startsWith(sep);
    });
  }

  function bindOpen(session: EditorSession): void {
    for (const rel of session.files) {
      const abs = absOf(session, rel);
      const doc = vscode.workspace.textDocuments.find(
        (d) => d.uri.scheme === "file" && d.uri.fsPath === abs && !d.isClosed,
      );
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
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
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
    if (b.dead || b.inFlight) return;
    const pending = Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(b.edoc));
    Y.applyUpdate(b.edoc, pending, PULL);
    pulled(b);
    b.edoc.clientID = clientId;
    const target = b.edoc.getText(TEXT).toString();
    const current = b.doc.getText();
    // What the buffer should show: on a first bind the shared text, except that the owner's open
    // buffer (maybe unsaved) is what they see, so it becomes the shared text.
    const plan =
      b.rebase !== undefined
        ? rebasePlan(b, b.rebase, current, target)
        : current === target || b.session.role === "owner"
          ? current
          : target;
    if (plan === current) {
      b.rebase = undefined;
      b.synced = true;
      if (target !== current) replaceLocal(b, current);
      render(b);
      return;
    }
    // The buffer changes first; once it shows `plan`, commit() shares any local part of it.
    const r = minimalReplace(current, plan);
    apply(b, [{ start: r.index, end: r.index + r.remove, text: r.insert }], plan, undefined);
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
        void keepUnsynced(b.rel, current);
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
    void keepUnsynced(b.rel, current);
    return target;
  }

  /** Opens the user's text in a new untitled editor and says why. */
  async function keepUnsynced(rel: string, text: string): Promise<void> {
    const name = basename(rel);
    let uri = vscode.Uri.from({ scheme: "untitled", path: `Your unsynced changes (${name})` });
    for (let n = 2; ; n++) {
      const taken = vscode.workspace.textDocuments.find(
        (d) => d.uri.scheme === "untitled" && d.uri.fsPath === uri.fsPath,
      );
      if (taken === undefined || taken.getText() === "") break;
      uri = vscode.Uri.from({ scheme: "untitled", path: `Your unsynced changes ${n} (${name})` });
    }
    void vscode.window.showWarningMessage(
      `Jarvis could not put your latest edits to ${rel} back after the shared document was ` +
        `rebuilt: it changed meanwhile. The shared text is kept; your text is in ` +
        `"${uri.fsPath}", unsaved.`,
      { modal: false },
    );
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      const we = new vscode.WorkspaceEdit();
      const at = doc.positionAt(doc.getText().length);
      we.replace(doc.uri, new vscode.Range(at, at), text);
      await vscode.workspace.applyEdit(we);
      await vscode.window.showTextDocument(doc, { preview: false });
    } catch {
      log(`could not open the unsynced changes of ${rel}`);
    }
  }

  function flush(b: Binding): void {
    if (b.dead || !b.synced || b.inFlight) return;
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
    // After a reset the buffer may now hold the user's re-applied changes: they go out as one
    // local edit. Otherwise never expected; the editor's text is what the user sees, so it wins.
    if (b.edoc.getText(TEXT).toString() !== b.doc.getText()) replaceLocal(b, b.doc.getText());
    render(b);
    scheduleFlush(b);
  }

  // ---- editor to shared ----

  function replaceLocal(b: Binding, text: string): void {
    const yt = b.edoc.getText(TEXT);
    const r = minimalReplace(yt.toString(), text);
    b.edoc.transact(() => {
      if (r.remove > 0) yt.delete(r.index, r.remove);
      if (r.insert !== "") yt.insert(r.index, r.insert);
    }, LOCAL);
  }

  function onChange(doc: TextDocument, changes: readonly TextDocumentContentChangeEvent[]): void {
    const b = byPath.get(doc.uri.fsPath);
    if (b === undefined || b.doc !== doc || b.dead || changes.length === 0) return;
    const text = doc.getText();
    if (b.inFlight && text === b.inFlight.expected) {
      commit(b);
      return;
    }
    // Before the first sync the shared text is about to replace this buffer anyway.
    if (!b.synced) return;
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

  function onSelection(editor: TextEditor): void {
    const b = byPath.get(editor.document.uri.fsPath);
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
        // Not synced yet: the buffer still has the earlier round's base (or none on a first bind).
        const prior = b.synced
          ? { agreed: b.adoc.getText(TEXT).toString(), known: knownText(b) }
          : b.rebase;
        const rebase =
          prior === undefined
            ? undefined
            : { ...prior, ...(f.h === undefined ? { hash: undefined } : { hash: f.h }) };
        clientId = newClientId();
        reasm.clear(keyOf(f.sid, f.doc));
        unbind(b, false);
        bind(b.session, b.rel, b.doc, rebase);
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
      case "up": {
        const b = bindings.get(keyOf(f.sid, f.doc));
        if (b === undefined) return;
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
        // Answers in order to this binding's updates. Before the first state arrives a binding
        // has sent none: an answer then is for an earlier binding of the same file.
        const b = bindings.get(keyOf(f.sid, f.doc));
        if (b === undefined || !b.ready) return;
        const u = b.unacked.shift();
        if (u === undefined) return;
        if (f.ok) {
          b.rev = f.rev;
          Y.applyUpdate(b.adoc, u, PULL);
        }
        // A stale update stays out of adoc: it is part of the buffer's unconfirmed changes.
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
    const b = byPath.get(e.document.uri.fsPath);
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
    const b = byPath.get(doc.uri.fsPath);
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
        const rel = s.files.find((r) => absOf(s, r) === doc.uri.fsPath);
        if (rel !== undefined) bind(s, rel, doc);
      }
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      reportOpen();
      const b = byPath.get(doc.uri.fsPath);
      if (b !== undefined && b.doc === doc) unbind(b, true);
    }),
    vscode.workspace.onWillSaveTextDocument(onWillSave),
    vscode.workspace.onDidSaveTextDocument((doc) => void onDidSave(doc)),
    vscode.window.onDidChangeTextEditorSelection((e) => onSelection(e.textEditor)),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      for (const b of bindings.values()) render(b);
    }),
  );

  function dropAll(): void {
    for (const b of [...bindings.values()]) unbind(b, false);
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
      dropAll();
    },
    dispose() {
      dropAll();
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
