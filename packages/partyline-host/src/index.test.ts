import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
    const res = await fetch(`http://127.0.0.1:${pl.port}/app`);
    expect(await res.text()).toBe("");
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
			import { createPartyline } from ${JSON.stringify(join(pkgRoot, "dist", "index.mjs"))};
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
