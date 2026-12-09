// A small in-memory stand-in for the VS Code API, for the controller tests. applyEdit behaves
// like the real one in the way that matters here: the document version is captured when the
// edit is requested, and the edit fails when the user typed in between.
import type {
  DecorationOptions,
  DecorationRenderOptions,
  DecorationType,
  Position,
  Range,
  Selection,
  TextDocument,
  TextDocumentChangeEvent,
  TextDocumentWillSaveEvent,
  TextEditor,
  Uri,
  VscodeApi,
} from "./vscode-api.js";

type Listener<T> = (e: T) => unknown;

function emitter<T>() {
  const ls = new Set<Listener<T>>();
  return {
    event: (l: Listener<T>) => {
      ls.add(l);
      return { dispose: () => ls.delete(l) };
    },
    fire: (e: T) => {
      for (const l of [...ls]) l(e);
    },
  };
}

/** The fixtures spell paths POSIX-style ("/q/a.ts"); the controller builds them with the host's
 *  separator, so on Windows "\\q\\a.ts" is read back as "/q/a.ts". A drive-lettered path (a real
 *  temp directory) is left alone. */
export const fixturePath = (p: string): string =>
  /^[A-Za-z]:/.test(p) ? p : p.replaceAll("\\", "/");

export class FakeDoc implements TextDocument {
  version = 1;
  isClosed = false;
  readonly uri: Uri;
  constructor(
    path: string,
    public text: string,
    scheme = "file",
  ) {
    this.uri = { scheme, fsPath: fixturePath(path) };
  }
  getText(): string {
    return this.text;
  }
  positionAt(offset: number): Position {
    const o = Math.max(0, Math.min(offset, this.text.length));
    const before = this.text.slice(0, o);
    const line = before.split("\n").length - 1;
    return { line, character: o - (before.lastIndexOf("\n") + 1) };
  }
  offsetAt(p: Position): number {
    const lines = this.text.split("\n");
    let o = 0;
    for (let i = 0; i < p.line && i < lines.length; i++) o += (lines[i] ?? "").length + 1;
    return Math.min(o + p.character, this.text.length);
  }
}

class FakeRange implements Range {
  constructor(
    readonly start: Position,
    readonly end: Position,
  ) {}
}

type Replace = { uri: Uri; range: Range; text: string };
class FakeWorkspaceEdit {
  readonly replaces: Replace[] = [];
  replace(uri: Uri, range: Range, text: string): void {
    this.replaces.push({ uri, range, text });
  }
}

export class FakeEditor implements TextEditor {
  selections: Selection[] = [];
  readonly decorations = new Map<string, DecorationOptions[]>();
  constructor(readonly document: FakeDoc) {}
  setDecorations(type: DecorationType, ranges: DecorationOptions[]): void {
    this.decorations.set(type.key, ranges);
  }
  select(anchor: number, active: number = anchor): void {
    const a = this.document.positionAt(anchor);
    const h = this.document.positionAt(active);
    this.selections = [{ start: a, end: h, anchor: a, active: h }];
  }
}

export function fakeVscode(
  opts: { files?: Record<string, string>; folders?: string[]; autoSave?: string } = {},
) {
  const files = new Map(Object.entries(opts.files ?? {}).map(([k, v]) => [fixturePath(k), v]));
  /** Settings by full key; `files.autoSave` is "off" unless a test says otherwise. */
  const config = new Map<string, unknown>([["files.autoSave", opts.autoSave ?? "off"]]);
  /** Every setting the extension wrote, in order. */
  const configUpdates: { key: string; value: unknown; global: boolean }[] = [];
  const docs: FakeDoc[] = [];
  const editors: FakeEditor[] = [];
  const changed = emitter<TextDocumentChangeEvent>();
  const opened = emitter<TextDocument>();
  const closedE = emitter<TextDocument>();
  const selection = emitter<{ textEditor: TextEditor }>();
  const visible = emitter<readonly TextEditor[]>();
  const willSave = emitter<TextDocumentWillSaveEvent>();
  const didSave = emitter<TextDocument>();
  /** What is on disk (the save guard reads and restores it). */
  const disk = new Map<string, Uint8Array>();
  const messages: { level: "error" | "info" | "warning"; text: string }[] = [];
  /** Every status-bar message shown, and how many are still showing. */
  const status: string[] = [];
  let showing = 0;
  /** The button the user clicks on the next modal warning (undefined: dismissed). */
  const answers: (string | undefined)[] = [];
  const types: { key: string; options: DecorationRenderOptions }[] = [];
  /** When set, applyEdit waits for it before applying (to let a test type in between). */
  let gate: Promise<void> | undefined;
  const applied: Replace[][] = [];
  /** When it says so, applyEdit on that document fails (a read-only or busy buffer). */
  let refuse: ((doc: FakeDoc) => boolean) | undefined;

  function change(doc: FakeDoc, edits: { start: number; end: number; text: string }[]): void {
    const sorted = [...edits].sort((x, y) => y.start - x.start);
    for (const e of sorted) doc.text = doc.text.slice(0, e.start) + e.text + doc.text.slice(e.end);
    doc.version += 1;
    changed.fire({
      document: doc,
      contentChanges: sorted.map((e) => ({
        rangeOffset: e.start,
        rangeLength: e.end - e.start,
        text: e.text,
      })),
    });
  }

  const api: VscodeApi = {
    Range: FakeRange,
    WorkspaceEdit: FakeWorkspaceEdit,
    Uri: {
      file: (path: string) => ({ scheme: "file", fsPath: fixturePath(path) }),
      from: ({ scheme, path }: { scheme: string; path: string }) => ({
        scheme,
        fsPath: fixturePath(path),
      }),
    },
    workspace: {
      get textDocuments() {
        return docs.filter((d) => !d.isClosed);
      },
      get workspaceFolders() {
        return (opts.folders ?? []).map((f) => ({
          uri: { scheme: "file", fsPath: fixturePath(f) },
        }));
      },
      async applyEdit(edit) {
        const e = edit as FakeWorkspaceEdit;
        const versions = e.replaces.map((r) => {
          const d = docs.find(
            (x) => x.uri.scheme === r.uri.scheme && x.uri.fsPath === r.uri.fsPath && !x.isClosed,
          );
          return { d, v: d?.version };
        });
        await (gate ?? Promise.resolve());
        await Promise.resolve();
        for (const { d, v } of versions) if (d === undefined || d.version !== v) return false;
        const doc = versions[0]?.d;
        if (doc === undefined) return true;
        if (refuse?.(doc)) return false;
        applied.push(e.replaces);
        change(
          doc,
          e.replaces.map((r) => ({
            start: doc.offsetAt(r.range.start),
            end: doc.offsetAt(r.range.end),
            text: r.text,
          })),
        );
        return true;
      },
      async openTextDocument(uri) {
        const existing = docs.find(
          (d) => d.uri.scheme === uri.scheme && d.uri.fsPath === uri.fsPath && !d.isClosed,
        );
        if (existing) return existing;
        if (uri.scheme === "untitled") {
          const u = new FakeDoc(uri.fsPath, "", "untitled");
          docs.push(u);
          opened.fire(u);
          return u;
        }
        const text = files.get(uri.fsPath);
        if (text === undefined) throw new Error("ENOENT");
        const d = new FakeDoc(uri.fsPath, text);
        docs.push(d);
        opened.fire(d);
        return d;
      },
      onDidChangeTextDocument: changed.event,
      onDidOpenTextDocument: opened.event,
      onDidCloseTextDocument: closedE.event,
      onWillSaveTextDocument: willSave.event,
      onDidSaveTextDocument: didSave.event,
      getConfiguration(section: string) {
        return {
          get: <T>(key: string) => config.get(`${section}.${key}`) as T | undefined,
          async update(key: string, value: unknown, global: boolean) {
            config.set(`${section}.${key}`, value);
            configUpdates.push({ key: `${section}.${key}`, value, global });
          },
        };
      },
      fs: {
        async readFile(uri) {
          const b = disk.get(uri.fsPath);
          if (b === undefined) throw new Error("ENOENT");
          return b;
        },
        async writeFile(uri, content) {
          disk.set(uri.fsPath, content);
        },
        async delete(uri) {
          disk.delete(uri.fsPath);
        },
      },
    },
    window: {
      get visibleTextEditors() {
        return editors;
      },
      createTextEditorDecorationType(options) {
        const t = { key: `deco${types.length}`, options };
        types.push(t);
        return { key: t.key, dispose: () => undefined };
      },
      async showTextDocument(doc) {
        let ed = editors.find((x) => x.document === doc);
        if (!ed) {
          ed = new FakeEditor(doc as FakeDoc);
          editors.push(ed);
          visible.fire(editors);
        }
        return ed;
      },
      onDidChangeTextEditorSelection: selection.event,
      onDidChangeVisibleTextEditors: visible.event,
      async showErrorMessage(text) {
        messages.push({ level: "error", text });
        return undefined;
      },
      async showInformationMessage(text) {
        messages.push({ level: "info", text });
        return undefined;
      },
      async showWarningMessage(text) {
        messages.push({ level: "warning", text });
        return answers.shift();
      },
      setStatusBarMessage(text) {
        status.push(text);
        showing += 1;
        let gone = false;
        return {
          dispose() {
            if (!gone) showing -= 1;
            gone = true;
          },
        };
      },
    },
  };

  return {
    api,
    docs,
    editors,
    types,
    applied,
    disk,
    messages,
    answers,
    status,
    configUpdates,
    statusVisible: () => showing > 0,
    /** Saves like VS Code: will-save participants first (awaited), then the write, then did-save. */
    async save(doc: FakeDoc, reason = 1): Promise<void> {
      const waits: PromiseLike<unknown>[] = [];
      willSave.fire({ document: doc, reason, waitUntil: (t) => waits.push(t) });
      await Promise.all(waits);
      disk.set(doc.uri.fsPath, new TextEncoder().encode(doc.text));
      didSave.fire(doc);
    },
    /** Opens a document as if the user did (fires onDidOpenTextDocument). */
    open(path: string, text: string): FakeDoc {
      const d = new FakeDoc(path, text);
      docs.push(d);
      opened.fire(d);
      return d;
    },
    show(doc: FakeDoc): FakeEditor {
      const ed = new FakeEditor(doc);
      editors.push(ed);
      visible.fire(editors);
      return ed;
    },
    close(doc: FakeDoc): void {
      doc.isClosed = true;
      const i = editors.findIndex((e) => e.document === doc);
      if (i >= 0) editors.splice(i, 1);
      closedE.fire(doc);
    },
    /** The user types: replace [start, end) with text. */
    type(doc: FakeDoc, start: number, end: number, text: string): void {
      change(doc, [{ start, end, text }]);
    },
    multi(doc: FakeDoc, edits: { start: number; end: number; text: string }[]): void {
      change(doc, edits);
    },
    select(editor: FakeEditor, anchor: number, active?: number): void {
      editor.select(anchor, active);
      selection.fire({ textEditor: editor });
    },
    refuseEdits(fn: ((doc: FakeDoc) => boolean) | undefined): void {
      refuse = fn;
    },
    hold(): () => void {
      let release!: () => void;
      gate = new Promise<void>((r) => {
        release = r;
      });
      return () => {
        gate = undefined;
        release();
      };
    },
  };
}
