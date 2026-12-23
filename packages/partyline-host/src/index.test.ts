import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createPartyline, type Partyline } from "./index.js";

const pkgRoot = fileURLToPath(new URL("..", import.meta.url));
let dir: string;
let pl: Partyline;
let token: string;
let seq = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "partyline-host-"));
  pl = await createPartyline({ dbPath: join(dir, "rooms.db"), host: "127.0.0.1", port: 0 });
  pl.addTeam("j-test");
  token = pl.addMember("j-test", "alice-claude");
});

afterAll(async () => {
  await pl.close();
  rmSync(dir, { recursive: true, force: true });
});

function rpc(port: number, bearer: string, method: string, params: unknown): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }),
  });
}

const init = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "t", version: "0" },
};

async function call(bearer: string, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await rpc(pl.port, bearer, "tools/call", { name, arguments: args });
  expect(res.status).toBe(200);
  const body = await res.text();
  const line = body.split("\n").find((l) => l.startsWith("data:")) ?? body;
  const json = JSON.parse(line.replace(/^data:\s*/, ""));
  const text = json.result?.content?.[0]?.text ?? JSON.stringify(json);

  return json.result?.isError || json.error ? `ERROR ${text}` : text;
}

describe("partyline-host", () => {
  it("binds loopback only", () => {
    expect(pl.port).toBeGreaterThan(0);
    expect(pl.members("j-test")).toEqual(["alice-claude"]);
  });

  it("initialize needs a known token", async () => {
    expect((await rpc(pl.port, token, "initialize", init)).status).toBe(200);
    expect((await rpc(pl.port, "0".repeat(64), "initialize", init)).status).toBe(401);
  });

  it("mints 64-hex tokens and rejects invalid names", () => {
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(() => pl.addTeam("Bad_Team")).toThrow();
    expect(() => pl.addMember("j-test", "Bad Name")).toThrow();
    expect(() => pl.addMember("nope", "x")).toThrow();
    expect(() => pl.addMember("j-test", "x", "short")).toThrow();
    const fixed = "ab".repeat(32);
    expect(pl.addMember("j-test", "restored-claude", fixed)).toBe(fixed);
    expect(() => pl.addMember("j-test", "other-claude", fixed)).toThrow(/already/);
    pl.removeMember("j-test", "restored-claude");
  });

  it("rooms: post and read need the guard tag", async () => {
    const created = await call(token, "create_room", {});
    const room = /[0-9a-f]{32}/.exec(created)?.[0] as string;
    expect(room).toBeTruthy();
    expect(await call(token, "post_message", { room, text: "hello" })).not.toMatch(/^ERROR/);
    expect(await call(token, "read_messages", { room, since: 0 })).toMatch(/^ERROR.*guard/s);
    const read = await call(token, "read_messages", { room, since: 0, guard: "0.7.0" });
    expect(read).toContain("hello");
  });

  it("a member added live works and a removed one gets 401", async () => {
    const bob = pl.addMember("j-test", "bob-claude");
    expect((await rpc(pl.port, bob, "initialize", init)).status).toBe(200);
    pl.removeMember("j-test", "bob-claude");
    expect((await rpc(pl.port, bob, "initialize", init)).status).toBe(401);
    expect(pl.members("j-test")).toEqual(["alice-claude"]);
  });

  it("the websocket gives catch-up and live frames", async () => {
    const created = await call(token, "create_room", {});
    const room = /[0-9a-f]{32}/.exec(created)?.[0] as string;
    await call(token, "post_message", { room, text: "one" });
    const frames: string[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${pl.port}/t/j-test/rooms/${room}/ws?since=0`);
    ws.on("message", (d) => frames.push(String(d)));
    await new Promise((r) => ws.once("open", r));
    await vi_waitFor(() => frames.length >= 1);
    expect(frames[0]).toContain("new message");
    await call(token, "post_message", { room, text: "two" });
    await vi_waitFor(() => frames.length >= 2);
    expect(frames[1]).toContain("#2");
    ws.close();
  });

  it("serves no /app page", async () => {
    expect((await fetch(`http://127.0.0.1:${pl.port}/app`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${pl.port}/app/app.js`)).status).toBe(404);
  });

  it("answers 401 to /mcp while no team has a member", async () => {
    const empty = await createPartyline({ dbPath: join(dir, "e.db"), host: "127.0.0.1", port: 0 });
    empty.addTeam("t1");
    expect((await rpc(empty.port, "0".repeat(64), "initialize", init)).status).toBe(401);
    await empty.close();
  });

  it("rejects a non-loopback host", async () => {
    await expect(
      createPartyline({ dbPath: join(dir, "n.db"), host: "0.0.0.0" as "127.0.0.1", port: 0 }),
    ).rejects.toThrow(/127\.0\.0\.1/);
  });

  it("survives bad websocket frames and a rejected upgrade", async () => {
    const created = await call(token, "create_room", {});
    const room = /[0-9a-f]{32}/.exec(created)?.[0] as string;
    const url = `ws://127.0.0.1:${pl.port}/t/j-test/rooms/${room}/ws`;
    const big = new WebSocket(url);
    await new Promise((r) => big.once("open", r));
    big.on("error", () => {});
    big.send("x".repeat(10_000));
    await new Promise((r) => big.once("close", r));
    const bad = new WebSocket(url);
    await new Promise((r) => bad.once("open", r));
    bad.on("error", () => {});
    // A masked text frame (opcode 1) holding invalid UTF-8, written raw.
    (bad as unknown as { _socket: import("node:net").Socket })._socket.write(
      Buffer.from([0x81, 0x82, 0, 0, 0, 0, 0xff, 0xfe]),
    );
    await new Promise((r) => bad.once("close", r));
    const missing = new WebSocket(`ws://127.0.0.1:${pl.port}/t/j-test/rooms/${"0".repeat(32)}/ws`);
    const status = await new Promise<number>((resolve) => {
      missing.on("error", () => {});
      missing.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    });
    expect(status).toBe(404);
    const ok = new WebSocket(`${url}?since=0`);
    await new Promise((r) => ok.once("open", r));
    ok.close();
    expect((await rpc(pl.port, token, "initialize", init)).status).toBe(200);
  });

  it("lists a team's rooms without a token, and no other team's", async () => {
    const other = await createPartyline({ dbPath: join(dir, "l.db"), host: "127.0.0.1", port: 0 });
    other.addTeam("t1");
    other.addTeam("t2");
    const t1 = other.addMember("t1", "a-b");
    const t2 = other.addMember("t2", "c-d");
    const mk = async (tok: string): Promise<string> => {
      const res = await fetch(`http://127.0.0.1:${other.port}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${tok}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "create_room", arguments: {} },
        }),
      });
      return /[0-9a-f]{32}/.exec(await res.text())?.[0] as string;
    };
    const r1 = await mk(t1);
    await mk(t2);
    expect(await other.listRooms("nope")).toEqual([]);
    const rooms = await other.listRooms("t1");
    expect(rooms.map((r) => r.id)).toEqual([r1]);
    expect(rooms[0]).toMatchObject({ closed: null, lastSeq: 0 });
    await other.close();
  });

  it("onPost fires once per pushed message with team, room and seq", async () => {
    const created = await call(token, "create_room", {});
    const room = /[0-9a-f]{32}/.exec(created)?.[0] as string;
    const events: [string, string, number][] = [];
    const off = pl.onPost?.((t, r, s) => events.push([t, r, s]));
    expect(off).toBeTypeOf("function");
    await call(token, "post_message", { room, text: "secret text" });
    expect(events).toEqual([["j-test", room, 1]]);
    expect(JSON.stringify(events)).not.toContain("secret text");
    // One task update may push more than one message in partyline, so only bound it from below.
    const before = events.length;
    await call(token, "add_task", { room, title: "a task" });
    expect(events.length).toBeGreaterThan(before);
    expect(events.map((e) => e[2])).toEqual([...events.map((e) => e[2])].sort((a, b) => a - b));
    off?.();
    const n = events.length;
    await call(token, "post_message", { room, text: "again" });
    expect(events.length).toBe(n);
  });

  it("a throwing onPost listener does not break the post", async () => {
    const created = await call(token, "create_room", {});
    const room = /[0-9a-f]{32}/.exec(created)?.[0] as string;
    const seen: number[] = [];
    const offBad = pl.onPost?.(() => {
      throw new Error("boom");
    });
    const offGood = pl.onPost?.((_t, _r, s) => seen.push(s));
    expect(await call(token, "post_message", { room, text: "hi" })).not.toMatch(/^ERROR/);
    expect(seen).toEqual([1]);
    offBad?.();
    offGood?.();
  });

  it("closeRoom ends watch streams and a later post is refused", async () => {
    const created = await call(token, "create_room", {});
    const room = /[0-9a-f]{32}/.exec(created)?.[0] as string;
    const ws = new WebSocket(`ws://127.0.0.1:${pl.port}/t/j-test/rooms/${room}/ws?since=0`);
    const closed = new Promise<number>((r) => ws.once("close", (code) => r(code)));
    await new Promise((r) => ws.once("open", r));
    expect(await pl.closeRoom?.("j-test", room)).toEqual({ alreadyClosed: false });
    expect(await closed).toBe(1000);
    expect(await call(token, "post_message", { room, text: "late" })).toMatch(/^ERROR/);
    expect(await pl.closeRoom?.("j-test", room)).toEqual({ alreadyClosed: true });
  });

  it("close() resolves fast with a websocket open, and the client sees 1001", async () => {
    const other = await createPartyline({ dbPath: join(dir, "c.db"), host: "127.0.0.1", port: 0 });
    other.addTeam("t1");
    const t = other.addMember("t1", "a-b");
    const res = await fetch(`http://127.0.0.1:${other.port}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${t}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "create_room", arguments: {} },
      }),
    });
    const room = /[0-9a-f]{32}/.exec(await res.text())?.[0] as string;
    const ws = new WebSocket(`ws://127.0.0.1:${other.port}/t/t1/rooms/${room}/ws`);
    await new Promise((r) => ws.once("open", r));
    const closed = new Promise<number>((r) => ws.once("close", (c) => r(c)));
    const started = Date.now();
    await other.close();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await closed).toBe(1001);
  });

  it("honours a fixed origin", async () => {
    const other = await createPartyline({
      dbPath: join(dir, "o.db"),
      host: "127.0.0.1",
      port: 0,
      origin: "http://127.0.0.1:9",
    });
    other.addTeam("t1");
    const t = other.addMember("t1", "a-b");
    const res = await fetch(`http://127.0.0.1:${other.port}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${t}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: init }),
    });
    expect(res.status).toBe(200);
    await other.close();
  });
});

async function vi_waitFor(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !cond(); i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  expect(cond()).toBe(true);
}

describe("bundle", () => {
  it("runs under plain node", async () => {
    execFileSync(process.execPath, [join(pkgRoot, "scripts", "bundle.mjs")], { cwd: pkgRoot });
    const script = `
			import { createPartyline } from ${JSON.stringify(pathToFileURL(join(pkgRoot, "dist", "index.mjs")).href)};
			const pl = await createPartyline({ dbPath: ${JSON.stringify(join(dir, "b.db"))}, host: "127.0.0.1", port: 0 });
			pl.addTeam("t1"); const tok = pl.addMember("t1", "a-b");
			const r = await fetch("http://127.0.0.1:" + pl.port + "/mcp", { method: "POST",
				headers: { authorization: "Bearer " + tok, "content-type": "application/json", accept: "application/json, text/event-stream" },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: ${JSON.stringify(init)} }) });
			console.log("STATUS", r.status);
			await pl.close();`;
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], { cwd: dir });
      let text = "";
      child.stdout.on("data", (d) => {
        text += d;
      });
      child.stderr.on("data", (d) => {
        text += d;
      });
      child.on("close", (code) => (code === 0 ? resolve(text) : reject(new Error(text))));
    });
    expect(out).toContain("STATUS 200");
  }, 60_000);
});
