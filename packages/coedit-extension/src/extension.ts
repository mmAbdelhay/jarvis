// The jarvis-coedit extension's entry point, run by Jarvis's own code-server. It connects to the
// Jarvis daemon over loopback (see client.ts) and binds shared files (see controller.ts). It
// needs no network beyond 127.0.0.1 and contributes no commands: sessions are started, joined
// and ended from Jarvis.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Client, type SocketLike, startClient } from "./client.js";
import { type Controller, createController } from "./controller.js";
import type { Disposable, VscodeApi } from "./vscode-api.js";

type Context = { globalStorageUri: { fsPath: string }; subscriptions: Disposable[] };

let client: Client | undefined;
let controller: Controller | undefined;

export function activate(context: Context): void {
  const WebSocketCtor = (globalThis as { WebSocket?: new (url: string) => SocketLike }).WebSocket;
  if (WebSocketCtor === undefined) {
    console.error(
      "jarvis-coedit: this code-server's Node has no WebSocket; live co-editing is off",
    );
    return;
  }
  const vscode = require("vscode") as VscodeApi;
  const log = (line: string): void => console.error(`jarvis-coedit: ${line}`);
  const ctl = createController(vscode, {
    send: (text) => void client?.send(text),
    storageDir: context.globalStorageUri.fsPath,
    log,
  });
  controller = ctl;
  client = startClient({
    endpointFile: join(context.globalStorageUri.fsPath, "endpoint.json"),
    readFile: (path) => readFile(path, "utf8"),
    WebSocket: WebSocketCtor,
    controller: ctl,
    log,
    warn: (text) => void vscode.window.showWarningMessage(text, { modal: false }),
  });
  context.subscriptions.push({ dispose: deactivate });
}

export function deactivate(): void {
  client?.dispose();
  client = undefined;
  controller?.dispose();
  controller = undefined;
}
