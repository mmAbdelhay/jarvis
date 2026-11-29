// The loopback connection to the Jarvis daemon. The daemon writes `{port, secret}` into this
// extension's global storage each time it starts; the client reads it, says hello with the
// secret, and only after `{"t":"ready"}` passes frames to the controller. A close (the daemon
// restarted or quit) drops every binding and retries with backoff, re-reading the file.

export type SocketLike = {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(
    type: "open" | "message" | "close" | "error",
    l: (e: { data?: unknown }) => void,
  ): void;
};

export type ClientDeps = {
  endpointFile: string;
  readFile(path: string): Promise<string>;
  WebSocket: new (url: string) => SocketLike;
  controller: { connected(): void; disconnected(): void; message(text: string): void };
  log?(line: string): void;
};

export type Client = { send(text: string): boolean; dispose(): void };

const OPEN = 1;
const MIN_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 10_000;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

function parseEndpoint(text: string): { port: number; secret: string } | undefined {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof o !== "object" || o === null) return undefined;
  const { port, secret } = o as { port?: unknown; secret?: unknown };
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)
    return undefined;
  if (typeof secret !== "string" || !SECRET.test(secret)) return undefined;
  return { port, secret };
}

export function startClient(deps: ClientDeps): Client {
  let ws: SocketLike | undefined;
  let ready = false;
  let disposed = false;
  let backoff = MIN_BACKOFF_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const retry = (): void => {
    if (disposed) return;
    clearTimeout(timer);
    timer = setTimeout(() => void dial(), backoff);
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
  };

  async function dial(): Promise<void> {
    if (disposed) return;
    let ep: { port: number; secret: string } | undefined;
    try {
      ep = parseEndpoint(await deps.readFile(deps.endpointFile));
    } catch {
      ep = undefined;
    }
    if (disposed) return;
    if (ep === undefined) {
      retry();
      return;
    }
    const secret = ep.secret;
    const sock = new deps.WebSocket(`ws://127.0.0.1:${ep.port}`);
    ws = sock;
    sock.addEventListener("open", () => sock.send(JSON.stringify({ t: "hello", secret })));
    sock.addEventListener("message", (e) => {
      if (ws !== sock || typeof e.data !== "string") return;
      if (!ready) {
        if (e.data !== '{"t":"ready"}') {
          sock.close();
          return;
        }
        ready = true;
        backoff = MIN_BACKOFF_MS;
        deps.controller.connected();
        return;
      }
      deps.controller.message(e.data);
    });
    sock.addEventListener("close", () => {
      if (ws !== sock) return;
      ws = undefined;
      if (ready) {
        ready = false;
        deps.controller.disconnected();
      }
      retry();
    });
    sock.addEventListener("error", () => deps.log?.("jarvis co-edit socket error"));
  }

  void dial();
  return {
    send(text) {
      if (!ready || ws === undefined || ws.readyState !== OPEN) return false;
      ws.send(text);
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      const sock = ws;
      sock?.close();
      if (ready) {
        ready = false;
        deps.controller.disconnected();
      }
      ws = undefined;
    },
  };
}
