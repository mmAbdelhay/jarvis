import { describe, expect, it, vi } from "vitest";
import type { DebugSession } from "./browser-host.js";
import {
  createDebugBridge,
  type BridgeRequest,
  type BridgeResponse,
  type DebugTabInfo,
} from "./debug-bridge.js";

const PORT = 4567;
const TOKEN = "secret-token";

class FakeSession implements DebugSession {
  attached = false;
  detached = 0;
  attachError: Error | undefined;
  sent: { method: string; params: Record<string, unknown> | undefined }[] = [];
  reply: unknown = { ok: true };
  #events: ((method: string, params: unknown) => void)[] = [];
  #detach: ((reason: string) => void)[] = [];
  attach(): void {
    if (this.attachError !== undefined) throw this.attachError;
    this.attached = true;
  }
  detach(): void {
    this.detached += 1;
  }
  send(method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
    this.sent.push({ method, params });
    return this.reply instanceof Error ? Promise.reject(this.reply) : Promise.resolve(this.reply);
  }
  onEvent(listener: (method: string, params: unknown) => void): void {
    this.#events.push(listener);
  }
  onDetach(listener: (reason: string) => void): void {
    this.#detach.push(listener);
  }
  emit(method: string, params: unknown): void {
    for (const listener of this.#events) listener(method, params);
  }
  detachFromPage(): void {
    for (const listener of this.#detach) listener("target closed");
  }
}

async function setup() {
  let handler: ((request: BridgeRequest) => Promise<BridgeResponse>) | undefined;
  const closed = vi.fn();
  const written: DebugTabInfo[] = [];
  const removed: string[] = [];
  const bridge = createDebugBridge({
    listen: async (handle) => {
      handler = handle;
      return { port: PORT, close: closed };
    },
    token: () => TOKEN,
    writeInfo: (info) => written.push(info),
    removeInfo: (tabId) => removed.push(tabId),
    log: vi.fn(),
  });
  const session = new FakeSession();
  await bridge.start("tab-1", session);
  const call = (request: Partial<BridgeRequest>): Promise<BridgeResponse> =>
    handler!({
      method: "GET",
      url: `/${TOKEN}/info`,
      headers: { host: `127.0.0.1:${PORT}` },
      body: "",
      ...request,
    });
  const send = (body: unknown): Promise<BridgeResponse> =>
    call({
      method: "POST",
      url: `/${TOKEN}/send`,
      headers: { host: `127.0.0.1:${PORT}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { bridge, session, call, send, closed, written, removed };
}

describe("createDebugBridge", () => {
  it("attaches to the page and writes where to reach it", async () => {
    const { session, written, bridge } = await setup();
    expect(session.attached).toBe(true);
    expect(bridge.has("tab-1")).toBe(true);
    expect(written).toEqual([
      {
        tabId: "tab-1",
        port: PORT,
        token: TOKEN,
        url: `http://127.0.0.1:${PORT}/${TOKEN}/`,
      },
    ]);
  });

  it("forwards an allowed command and returns its result", async () => {
    const { send, session } = await setup();
    const response = await send({ method: "Runtime.evaluate", params: { expression: "1+1" } });
    expect(response).toEqual({ status: 200, body: { result: { ok: true } } });
    expect(session.sent).toEqual([{ method: "Runtime.evaluate", params: { expression: "1+1" } }]);
  });

  it.each([
    "Target.getTargets",
    "Browser.close",
    "SystemInfo.getInfo",
    "Storage.clearDataForOrigin",
  ])("refuses %s, which reaches past the page", async (method) => {
    const { send, session } = await setup();
    const response = await send({ method });
    expect(response.status).toBe(400);
    expect(session.sent).toEqual([]);
  });

  it.each([
    ["no method", {}],
    ["a malformed method", { method: "runtime evaluate" }],
    ["array params", { method: "Page.reload", params: [] }],
  ])("refuses a command with %s", async (_label, body) => {
    const { send, session } = await setup();
    expect((await send(body)).status).toBe(400);
    expect(session.sent).toEqual([]);
  });

  it("refuses a wrong token", async () => {
    const { call } = await setup();
    expect((await call({ url: "/nope/info" })).status).toBe(404);
  });

  it("refuses anything a browser page sends, which carries an Origin", async () => {
    const { call } = await setup();
    const response = await call({
      headers: { host: `127.0.0.1:${PORT}`, origin: "https://evil.example" },
    });
    expect(response.status).toBe(403);
  });

  it("refuses a foreign Host, which is what DNS rebinding looks like", async () => {
    const { call } = await setup();
    expect((await call({ headers: { host: `evil.example:${PORT}` } })).status).toBe(403);
  });

  it("refuses a send that is not JSON-typed, so a form post cannot reach it", async () => {
    const { call } = await setup();
    const response = await call({
      method: "POST",
      url: `/${TOKEN}/send`,
      headers: { host: `127.0.0.1:${PORT}`, "content-type": "text/plain" },
      body: JSON.stringify({ method: "Page.reload" }),
    });
    expect(response.status).toBe(415);
  });

  it("reports a failed command as an error, not a crash", async () => {
    const { send, session } = await setup();
    session.reply = new Error("No node with given id found");
    expect(await send({ method: "DOM.focus", params: { nodeId: 9 } })).toEqual({
      status: 502,
      body: { error: "No node with given id found" },
    });
  });

  it("answers a command the page never answers with an error, not a hang", async () => {
    vi.useFakeTimers();
    try {
      const { send, session } = await setup();
      session.send = () => new Promise(() => undefined);
      const pending = send({ method: "Input.dispatchMouseEvent", params: { type: "mouseWheel" } });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await pending).toEqual({
        status: 502,
        body: { error: "Input.dispatchMouseEvent timed out" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns the page's events after a sequence number", async () => {
    const { call, session } = await setup();
    session.emit("Page.loadEventFired", { timestamp: 1 });
    session.emit("Runtime.consoleAPICalled", { type: "log" });
    const response = await call({ url: `/${TOKEN}/events?after=1` });
    expect(response).toEqual({
      status: 200,
      body: {
        events: [{ seq: 2, method: "Runtime.consoleAPICalled", params: { type: "log" } }],
        next: 2,
      },
    });
  });

  it("holds a long-poll until an event arrives", async () => {
    const { call, session } = await setup();
    const pending = call({ url: `/${TOKEN}/events?after=0&wait=5000` });
    session.emit("Page.frameNavigated", {});
    const response = await pending;
    expect((response.body as { events: unknown[] }).events).toHaveLength(1);
  });

  it("stops when the page detaches: port closed, file gone, nothing to detach", async () => {
    const { session, closed, removed, bridge, call } = await setup();
    session.detachFromPage();
    expect(bridge.has("tab-1")).toBe(false);
    expect(closed).toHaveBeenCalled();
    expect(removed).toEqual(["tab-1"]);
    expect(session.detached).toBe(0);
    expect((await call({})).status).toBe(410);
  });

  it("detaches from the page when told to stop", async () => {
    const { bridge, session, closed } = await setup();
    bridge.stopAll();
    expect(session.detached).toBe(1);
    expect(closed).toHaveBeenCalled();
  });

  it("serves nothing when the page refuses the debugger", async () => {
    const listen = vi.fn();
    const bridge = createDebugBridge({
      listen,
      token: () => TOKEN,
      writeInfo: vi.fn(),
      removeInfo: vi.fn(),
      log: vi.fn(),
    });
    const session = new FakeSession();
    session.attachError = new Error("Another debugger is already attached");
    await bridge.start("tab-1", session);
    expect(listen).not.toHaveBeenCalled();
    expect(bridge.has("tab-1")).toBe(false);
  });

  it("closes a port that opened after the tab was already stopped", async () => {
    let open: (server: { port: number; close(): void }) => void = () => undefined;
    const close = vi.fn();
    const writeInfo = vi.fn();
    const bridge = createDebugBridge({
      listen: () => new Promise((resolve) => (open = resolve)),
      token: () => TOKEN,
      writeInfo,
      removeInfo: vi.fn(),
      log: vi.fn(),
    });
    const started = bridge.start("tab-1", new FakeSession());
    bridge.stop("tab-1");
    open({ port: PORT, close });
    await started;
    expect(close).toHaveBeenCalled();
    expect(writeInfo).not.toHaveBeenCalled();
  });
});
