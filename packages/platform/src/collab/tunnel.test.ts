import { createServer as createHttp, request } from "node:http";
import { type Server, Socket, connect, createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import type { Channel } from "./peer-link.js";
import { TUNNEL_CHUNK, type TunnelEnd, createTunnelEnd, pipeTcp } from "./tunnel.js";

type Fake = Channel & { sent: string[]; push(t: string): void };
function fake(): Fake {
  let cb: ((t: string) => void) | undefined;
  const backlog: string[] = [];
  const c: Fake = {
    sent: [],
    send(t) {
      c.sent.push(t);
    },
    onMessage(f) {
      cb = f;
      for (const t of backlog.splice(0)) f(t);
    },
    push(t) {
      if (cb) cb(t);
      else backlog.push(t);
    },
  };
  return c;
}
function pair(): [Channel, Channel] {
  const a = fake();
  const b = fake();
  a.send = (t) => queueMicrotask(() => b.push(t));
  b.send = (t) => queueMicrotask(() => a.push(t));
  return [a, b];
}
const frames = (c: Fake) => c.sent.map((t) => JSON.parse(t));

describe("framing", () => {
  it("round-trips data/end between member and host", async () => {
    const [a, b] = pair();
    const got: string[] = [];
    let ended = false;
    createTunnelEnd({
      channel: b,
      role: "host",
      allowOpen: () => true,
      onOpen(s) {
        s.onData((d) => got.push(Buffer.from(d).toString()));
        s.onEnd(() => {
          ended = true;
        });
      },
    });
    const m = createTunnelEnd({ channel: a, role: "member" });
    const s = m.open();
    s.write(Buffer.from("hello"));
    s.end();
    await new Promise((r) => setTimeout(r, 10));
    expect(got).toEqual(["hello"]);
    expect(ended).toBe(true);
  });

  it("chunks a 200 KiB write into frames of at most 48 KiB", () => {
    const c = fake();
    const s = createTunnelEnd({ channel: c, role: "member" }).open();
    s.write(new Uint8Array(200 * 1024));
    const data = frames(c).filter((f) => f.o === "data");
    expect(data.length).toBe(5);
    let total = 0;
    for (const f of data) {
      const n = Buffer.from(f.d, "base64").length;
      expect(n).toBeLessThanOrEqual(TUNNEL_CHUNK);
      total += n;
    }
    expect(total).toBe(200 * 1024);
  });
});

describe("invalid frames", () => {
  const host = (extra: Partial<Parameters<typeof createTunnelEnd>[0]> = {}) => {
    const c = fake();
    createTunnelEnd({ channel: c, role: "host", allowOpen: () => true, onOpen() {}, ...extra });
    return c;
  };
  const rsts = (c: Fake) => frames(c).filter((f) => f.o === "rst");

  it("rst for unknown op, data for unknown stream, bad d", () => {
    const c = host();
    c.push(JSON.stringify({ s: 5, o: "bogus" }));
    c.push(JSON.stringify({ s: 6, o: "data", d: "AA==" }));
    c.push(JSON.stringify({ s: 7, o: "end" }));
    expect(rsts(c).map((f) => f.s)).toEqual([5, 6, 7]);
  });
  it("drops bad JSON and invalid ids without reply", () => {
    const c = host();
    c.push("nope");
    c.push(JSON.stringify({ s: -1, o: "open" }));
    c.push(JSON.stringify({ s: 2 ** 31, o: "open" }));
    c.push(JSON.stringify({ s: "x", o: "open" }));
    c.push("null");
    expect(c.sent).toEqual([]);
  });
  it("rst for oversize chunk and tears the stream down", () => {
    const c = host();
    c.push(JSON.stringify({ s: 1, o: "open" }));
    c.push(
      JSON.stringify({ s: 1, o: "data", d: Buffer.alloc(TUNNEL_CHUNK + 1).toString("base64") }),
    );
    expect(rsts(c).map((f) => f.s)).toEqual([1]);
    c.push(JSON.stringify({ s: 1, o: "data", d: "AA==" }));
    expect(rsts(c).length).toBe(2);
  });
  it("member rejects open from host side", () => {
    const c = fake();
    createTunnelEnd({ channel: c, role: "member" });
    c.push(JSON.stringify({ s: 3, o: "open" }));
    expect(rsts(c).map((f) => f.s)).toEqual([3]);
  });
  it("rst beyond maxStreams and when allowOpen is false", () => {
    const c = host({ maxStreams: 2 });
    for (const s of [1, 2, 3]) c.push(JSON.stringify({ s, o: "open" }));
    expect(rsts(c).map((f) => f.s)).toEqual([3]);
    const d = host({ allowOpen: () => false });
    d.push(JSON.stringify({ s: 9, o: "open" }));
    expect(rsts(d).map((f) => f.s)).toEqual([9]);
  });
  it("member open() throws beyond maxStreams", () => {
    const m = createTunnelEnd({ channel: fake(), role: "member", maxStreams: 1 });
    m.open();
    expect(() => m.open()).toThrow();
  });
  it("rst when unconsumed buffer exceeds the cap", () => {
    let resetSeen = false;
    const c = host({
      maxBufferedBytes: 100 * 1024,
      onOpen(s) {
        s.onReset(() => {
          resetSeen = true;
        });
      },
    });
    c.push(JSON.stringify({ s: 1, o: "open" }));
    const d = Buffer.alloc(TUNNEL_CHUNK).toString("base64");
    for (let i = 0; i < 3; i++) c.push(JSON.stringify({ s: 1, o: "data", d }));
    expect(rsts(c).map((f) => f.s)).toEqual([1]);
    expect(resetSeen).toBe(true);
  });
});

describe("end-to-end over pipeTcp", () => {
  const cleanup: (() => void)[] = [];
  afterEach(() => {
    for (const f of cleanup.splice(0)) f();
  });

  function setup(port: number): { member: TunnelEnd } {
    const [a, b] = pair();
    createTunnelEnd({
      channel: b,
      role: "host",
      allowOpen: () => true,
      onOpen(stream) {
        const sock = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
        pipeTcp(stream, sock);
      },
    });
    const member = createTunnelEnd({ channel: a, role: "member" });
    cleanup.push(() => member.close());
    return { member };
  }
  // Member side: a local TCP listener turning each connection into a stream.
  async function proxy(member: TunnelEnd): Promise<number> {
    const srv: Server = createServer({ allowHalfOpen: true }, (sock: Socket) =>
      pipeTcp(member.open(), sock),
    );
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    cleanup.push(() => srv.close());
    return (srv.address() as { port: number }).port;
  }

  it("echoes 200 KiB through a raw TCP server", async () => {
    const echo = createServer((s) => s.pipe(s));
    await new Promise<void>((r) => echo.listen(0, "127.0.0.1", r));
    cleanup.push(() => echo.close());
    const { member } = setup((echo.address() as { port: number }).port);
    const port = await proxy(member);
    const payload = Buffer.alloc(200 * 1024, "x");
    const out = await new Promise<Buffer>((resolve) => {
      const chunks: Buffer[] = [];
      const s = connect(port, "127.0.0.1", () => {
        s.write(payload);
        s.end();
      });
      s.on("data", (d) => chunks.push(d));
      s.on("close", () => resolve(Buffer.concat(chunks)));
    });
    expect(out.equals(payload)).toBe(true);
  });

  it("serves HTTP GET and a WebSocket upgrade", async () => {
    const http = createHttp((_req, res) => res.end("pong"));
    const wss = new WebSocketServer({ server: http });
    wss.on("connection", (ws) => ws.on("message", (m) => ws.send(`echo:${m}`)));
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    cleanup.push(() => {
      wss.close();
      http.closeAllConnections();
      http.close();
    });
    const { member } = setup((http.address() as { port: number }).port);
    const port = await proxy(member);

    const body = await new Promise<string>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: "/", agent: false }, (res) => {
        let t = "";
        res.on("data", (d) => {
          t += d;
        });
        res.on("end", () => resolve(t));
      });
      req.on("error", reject);
      req.end();
    });
    expect(body).toBe("pong");

    const reply = await new Promise<string>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
      ws.on("open", () => ws.send("hi"));
      ws.on("message", (m) => {
        resolve(String(m));
        ws.close();
      });
      ws.on("error", reject);
    });
    expect(reply).toBe("echo:hi");
  });

  // Host side serves `handler` per connection; returns a connected member-side client socket.
  async function viaTunnel(
    handler: (sock: Socket) => void,
  ): Promise<{ client: Socket; host: TunnelEnd; member: TunnelEnd; port: number }> {
    const srv = createServer({ allowHalfOpen: true }, handler);
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    cleanup.push(() => srv.close());
    const [a, b] = pair();
    const host = createTunnelEnd({
      channel: b,
      role: "host",
      allowOpen: () => true,
      onOpen(stream) {
        pipeTcp(
          stream,
          connect({
            port: (srv.address() as { port: number }).port,
            host: "127.0.0.1",
            allowHalfOpen: true,
          }),
        );
      },
    });
    const member = createTunnelEnd({ channel: a, role: "member" });
    cleanup.push(() => member.close());
    const port = await proxy(member);
    const client = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
    client.on("error", () => {});
    client.on("end", () => client.end());
    await new Promise<void>((r) => client.on("connect", r));
    return { client, host, member, port };
  }
  const closed = (s: Socket) => new Promise<void>((r) => s.on("close", () => r()));

  it("host close() destroys the member's TCP socket; second close() is a no-op", async () => {
    const { client, host } = await viaTunnel(() => {});
    await new Promise((r) => setTimeout(r, 20));
    const done = closed(client);
    host.close();
    await done;
    expect(() => host.close()).not.toThrow();
  });

  it("propagates a stream reset to the TCP socket", async () => {
    let hostSock: Socket | undefined;
    const { client } = await viaTunnel((s) => {
      hostSock = s;
      s.on("error", () => {});
    });
    await new Promise((r) => setTimeout(r, 20));
    const done = closed(client);
    hostSock?.resetAndDestroy();
    await done;
  });

  it("half-close: member ends while host keeps writing", async () => {
    const { client } = await viaTunnel((s) => {
      s.on("end", () => {
        s.write("late");
        s.end();
      });
      s.resume();
    });
    const chunks: Buffer[] = [];
    client.on("data", (d) => chunks.push(d));
    client.end("req");
    await closed(client);
    expect(Buffer.concat(chunks).toString()).toBe("late");
  });

  it("pipeTcp rejects sockets without allowHalfOpen", () => {
    const s = createTunnelEnd({ channel: fake(), role: "member" }).open();
    expect(() => pipeTcp(s, new Socket())).toThrow(/allowHalfOpen/);
  });
});

describe("robustness", () => {
  const rsts = (c: Fake) => frames(c).filter((f) => f.o === "rst");

  it("close() sends rst for every open stream", () => {
    const c = fake();
    const m = createTunnelEnd({ channel: c, role: "member" });
    const a = m.open();
    const b = m.open();
    m.close();
    m.close();
    expect(rsts(c).map((f) => f.s)).toEqual([a.id, b.id]);
  });

  it("a throwing onData resets that stream only", () => {
    const c = fake();
    createTunnelEnd({
      channel: c,
      role: "host",
      allowOpen: () => true,
      onOpen(s) {
        if (s.id === 1)
          s.onData(() => {
            throw new Error("boom");
          });
        else s.onData(() => {});
      },
    });
    c.push(JSON.stringify({ s: 1, o: "open" }));
    c.push(JSON.stringify({ s: 2, o: "open" }));
    expect(() => c.push(JSON.stringify({ s: 1, o: "data", d: "AA==" }))).not.toThrow();
    c.push(JSON.stringify({ s: 2, o: "data", d: "AA==" }));
    expect(rsts(c).map((f) => f.s)).toEqual([1]);
  });

  it("a throwing onOpen unregisters and rsts; a throwing allowOpen denies", () => {
    const c = fake();
    let n = 0;
    createTunnelEnd({
      channel: c,
      role: "host",
      allowOpen: () => {
        if (n++ === 1) throw new Error("x");
        return true;
      },
      onOpen(s) {
        if (s.id === 1) throw new Error("boom");
      },
    });
    c.push(JSON.stringify({ s: 1, o: "open" }));
    c.push(JSON.stringify({ s: 2, o: "open" }));
    expect(rsts(c).map((f) => f.s)).toEqual([1, 2]);
    c.push(JSON.stringify({ s: 1, o: "data", d: "AA==" }));
    expect(rsts(c).length).toBe(3);
  });

  it("rejects non-strict base64 and empty data", () => {
    const c = fake();
    createTunnelEnd({ channel: c, role: "host", allowOpen: () => true, onOpen() {} });
    const bad = ["", "AA=", "A", "A A=", "AA==AA==", "@@@@", "AAAA=A=="];
    bad.forEach((d, i) => {
      c.push(JSON.stringify({ s: 10 + i, o: "open" }));
      c.push(JSON.stringify({ s: 10 + i, o: "data", d }));
    });
    expect(rsts(c).length).toBe(bad.length);
  });

  it("after a peer rst, the id can be opened again", () => {
    const c = fake();
    let opened = 0;
    createTunnelEnd({
      channel: c,
      role: "host",
      allowOpen: () => true,
      onOpen() {
        opened++;
      },
    });
    c.push(JSON.stringify({ s: 4, o: "open" }));
    c.push(JSON.stringify({ s: 4, o: "rst" }));
    c.push(JSON.stringify({ s: 4, o: "open" }));
    expect(opened).toBe(2);
    expect(rsts(c)).toEqual([]);
  });
});
