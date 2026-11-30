// The slice of the VS Code extension API this extension uses, typed here so the package needs no
// @types/vscode and the binding can be tested against a fake. extension.ts hands the real
// `require("vscode")` in; nothing else touches it.

export type Disposable = { dispose(): unknown };

export type Position = { readonly line: number; readonly character: number };
export type Range = { readonly start: Position; readonly end: Position };
export type Selection = Range & { readonly anchor: Position; readonly active: Position };
export type Uri = { readonly scheme: string; readonly fsPath: string };

export type TextDocument = {
  readonly uri: Uri;
  readonly version: number;
  readonly isClosed: boolean;
  getText(): string;
  positionAt(offset: number): Position;
  offsetAt(position: Position): number;
};

export type TextDocumentContentChangeEvent = {
  readonly rangeOffset: number;
  readonly rangeLength: number;
  readonly text: string;
};

export type TextDocumentChangeEvent = {
  readonly document: TextDocument;
  readonly contentChanges: readonly TextDocumentContentChangeEvent[];
};

export type DecorationType = Disposable & { readonly key: string };

export type DecorationOptions = {
  range: Range;
  hoverMessage?: string;
  renderOptions?: { after?: { contentText?: string } };
};

export type TextEditor = {
  readonly document: TextDocument;
  readonly selections: readonly Selection[];
  setDecorations(type: DecorationType, ranges: DecorationOptions[]): void;
};

export type WorkspaceEdit = { replace(uri: Uri, range: Range, text: string): void };

export type Event<T> = (listener: (e: T) => unknown) => Disposable;

export type DecorationRenderOptions = {
  backgroundColor?: string;
  border?: string;
  borderColor?: string;
  borderStyle?: string;
  borderWidth?: string;
  after?: { color?: string; backgroundColor?: string; margin?: string; fontWeight?: string };
};

export type TextDocumentWillSaveEvent = {
  readonly document: TextDocument;
  /** 1 manual, 2 after delay (auto save), 3 focus out. */
  readonly reason: number;
  waitUntil(thenable: Thenable<unknown>): void;
};

export type VscodeApi = {
  Range: new (start: Position, end: Position) => Range;
  WorkspaceEdit: new () => WorkspaceEdit;
  Uri: { file(path: string): Uri; from(parts: { scheme: string; path: string }): Uri };
  workspace: {
    readonly textDocuments: readonly TextDocument[];
    readonly workspaceFolders: readonly { uri: Uri }[] | undefined;
    applyEdit(edit: WorkspaceEdit): Thenable<boolean>;
    openTextDocument(uri: Uri): Thenable<TextDocument>;
    onDidChangeTextDocument: Event<TextDocumentChangeEvent>;
    onDidOpenTextDocument: Event<TextDocument>;
    onDidCloseTextDocument: Event<TextDocument>;
    onWillSaveTextDocument: Event<TextDocumentWillSaveEvent>;
    onDidSaveTextDocument: Event<TextDocument>;
    /** `update(…, true)` writes the user (global) setting. */
    getConfiguration(section: string): {
      get<T>(key: string): T | undefined;
      update(key: string, value: unknown, global: boolean): Thenable<void>;
    };
    fs: {
      readFile(uri: Uri): Thenable<Uint8Array>;
      writeFile(uri: Uri, content: Uint8Array): Thenable<void>;
      delete(uri: Uri): Thenable<void>;
    };
  };
  window: {
    readonly visibleTextEditors: readonly TextEditor[];
    createTextEditorDecorationType(options: DecorationRenderOptions): DecorationType;
    showTextDocument(doc: TextDocument, options?: { preview?: boolean }): Thenable<unknown>;
    onDidChangeTextEditorSelection: Event<{ textEditor: TextEditor }>;
    onDidChangeVisibleTextEditors: Event<readonly TextEditor[]>;
    setStatusBarMessage?(text: string, hideAfterTimeout: number): Disposable;
    showErrorMessage(message: string, ...items: string[]): Thenable<string | undefined>;
    showInformationMessage(message: string, ...items: string[]): Thenable<string | undefined>;
    showWarningMessage(
      message: string,
      options: { modal: boolean },
      ...items: string[]
    ): Thenable<string | undefined>;
  };
};

export type Thenable<T> = PromiseLike<T>;
