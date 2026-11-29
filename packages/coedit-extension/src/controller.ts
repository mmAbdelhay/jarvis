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
import { join, relative, sep } from "node:path";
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
  inFlight?: { expected: string; pending?: Uint8Array };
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
  /** The shared text as of the last update from the daemon: what both ends last agreed on. */
  base?: string;
  /** Bound again after a reset: the text the old binding had agreed on, so edits made since
   *  (typed during the round trip, or sent and dropped as stale) are put back on the new doc. */
  rebase?: string;
};

const keyOf = (sid: string, rel: string): string => `${sid}\0${rel}`;

/** Three-way text merge: the changes from `base` to `local` and to `remote`, both kept when they
 *  touch different places; where they overlap, the local text (what the user sees) wins. */
export function rebaseText(base: string, local: string, remote: string): string {
  if (local === base) return remote;
  if (remote === base || remote === local) return local;
  const l = minimalReplace(base, local);
  const r = minimalReplace(base, remote);
  const [x, y] = r.index + r.remove <= l.index ? [r, l] : [l, r];
  if (x.index + x.remove > y.index) return local;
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

  function bind(session: EditorSession, rel: string, doc: TextDocument, rebase?: string): void {
    const k = keyOf(session.sid, rel);
    if (bindings.has(k) || byPath.has(doc.uri.fsPath)) return;
    const b: Binding = {
      session,
      rel,
      doc,
      ydoc: new Y.Doc(),
      edoc: new Y.Doc(),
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

  function scheduleFlush(b: Binding): void {
    if (b.flushQueued || b.dead) return;
    b.flushQueued = true;
    queueMicrotask(() => {
      b.flushQueued = false;
      flush(b);
    });
  }

  function initialSync(b: Binding): void {
    if (b.dead || b.inFlight) return;
    const pending = Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(b.edoc));
    Y.applyUpdate(b.edoc, pending, PULL);
    b.edoc.clientID = clientId;
    const target = b.edoc.getText(TEXT).toString();
    const current = b.doc.getText();
    if (b.rebase !== undefined) {
      // After a reset: what the user changed since the old doc's last agreed text goes onto the
      // new doc as a local edit; what others changed meanwhile comes into the buffer.
      const merged = rebaseText(b.rebase, current, target);
      b.rebase = undefined;
      if (merged !== target) replaceLocal(b, merged);
      if (current === merged) {
        b.synced = true;
        render(b);
        return;
      }
      const r = minimalReplace(current, merged);
      apply(b, [{ start: r.index, end: r.index + r.remove, text: r.insert }], merged, undefined);
      return;
    }
    if (current === target) {
      b.synced = true;
      render(b);
      return;
    }
    if (b.session.role === "owner") {
      // The owner's open buffer (maybe unsaved) is what they see: it becomes the shared text.
      b.synced = true;
      replaceLocal(b, current);
      render(b);
      return;
    }
    const r = minimalReplace(current, target);
    apply(b, [{ start: r.index, end: r.index + r.remove, text: r.insert }], target, undefined);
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
      render(b);
      return;
    }
    apply(b, editsOf(delta, before, target), target, pending);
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
  ): void {
    const flight = pending === undefined ? { expected } : { expected, pending };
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
    if (flight.pending !== undefined) Y.applyUpdate(b.edoc, flight.pending, PULL);
    b.synced = true;
    // Never expected; if it happens the editor's text is what the user sees, so it wins.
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
        const agreed = b.base ?? b.edoc.getText(TEXT).toString();
        clientId = newClientId();
        reasm.clear(keyOf(f.sid, f.doc));
        unbind(b, false);
        bind(b.session, b.rel, b.doc, agreed);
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
        b.base = b.ydoc.getText(TEXT).toString();
        if (!b.ready) {
          b.ready = true;
          initialSync(b);
        } else scheduleFlush(b);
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
