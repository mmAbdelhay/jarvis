import { mkdtempSync } from "node:fs";
import { request } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Contact, Role } from "@jarvis/core";
import { createPartyline } from "@jarvis/partyline-host";
import { createSqliteCollabStore, type Channel, type PeerLink } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRoomsHost, type RoomsHost } from "./rooms-host.js";
import { createRoomsMember, type RoomsMember } from "./rooms-member.js";
import { createRoomsTunnelHost, type RoomsTunnelHost } from "./rooms-tunnel-host.js";

const KEY = "github.com/acme/app";
const HOST_MBOX = "a".repeat(32);
const GUEST_MBOX = "0123456789abcdef0123456789abcdef";

const contact = (roles: Record<string, Role>, over: Partial<Contact> = {}): Contact => ({
  login: "gaber",
  displayLogin: "GaBer",
  fp: "SHA256:abc",
  mbox: GUEST_MBOX,
  state: "active",
  roles,
  addedAt: 1,
  ...over,
});

/** Two PeerLink ends joined in memory; labels must be registered on both sides to deliver. */
function linkPair(remoteOfHost: { stranger?: boolean } = {}) {
  type End = PeerLink & { closed: boolean };
  const handlers = [new Map<string, (t: string) => void>(), new Map<string, (t: string) => void>()];
  const closeCbs: [(() => void)[], (() => void)[]] = [[], []];
  const mk = (i: 0 | 1, remote: PeerLink["remote"]): End => {
    const end: End = {
      closed: false,
      remote,
      channel(label): Channel {
        if (remote.stranger && label !== "ctl") throw new Error("stranger-link");
        return {
          send(text) {
            if (end.closed) return;
            queueMicrotask(() => handlers[1 - i]?.get(label)?.(text));
          },
          onMessage(cb) {
            handlers[i]?.set(label, cb);
          },
        };
      },
      onClose(cb) {
        closeCbs[i].push(cb);
      },
      close() {
        if (end.closed) return;
        end.closed = true;
        for (const c of closeCbs[i]) c();
      },
    };
    return end;
  };
  // member's view of the host, host's view of the member
  const member = mk(0, { login: "host", fp: "f", mbox: HOST_MBOX });
  const host = mk(1, { login: "gaber", fp: "f", mbox: GUEST_MBOX, ...remoteOfHost });
  return { member, host };
}

async function initialize(base: string, token: string): Promise<number> {
  const res = await fetch(`${base}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "0" },
      },
    }),
  });
  await res.text();
  return res.status;
}

const ignore = (): void => undefined;

describe("rooms tunnel (member proxy and host end)", () => {
  let dir: string;
  let store: ReturnType<typeof createSqliteCollabStore>;
  let rooms: RoomsHost;
  let tunnelHost: RoomsTunnelHost;
  let member: RoomsMember;
  let dialed: number[];
  let links: ReturnType<typeof linkPair>;
  let linkFor: () => Promise<PeerLink>;
  let sockets: Socket[];

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "rooms-tunnel-"));
    store = createSqliteCollabStore(join(dir, "collab.db"));
    sockets = [];
    dialed = [];
    rooms = createRoomsHost({
      store,
      dbPath: join(dir, "partyline", "rooms.db"),
      load: async () => ({ createPartyline }),
      projects: async () => [{ name: "app", key: KEY }],
      now: () => 5,
    });
    tunnelHost = createRoomsTunnelHost({
      store,
      rooms,
      connect: (o) => {
        dialed.push(o.port);
        const s = connect(o);
        sockets.push(s);
        return s;
      },
    });
    store.upsertContact(contact({ [KEY]: "agent-chat" }));
    store.upsertContact(
      contact({}, { login: "host", displayLogin: "Host", mbox: HOST_MBOX, fp: "SHA256:h" }),
    );
    links = linkPair();
    tunnelHost.attach(links.host);
    linkFor = async () => links.member;
    member = createRoomsMember({ store, link: () => linkFor(), connectDeadlineMs: 300 });
  });
  afterEach(async () => {
    await member.close();
    tunnelHost.close();
    await rooms.close();
    store.close();
  });

  const join_ = async (): Promise<string> => {
    const r = await rooms.handleJoin(store.contact("gaber") as Contact, KEY);
    if (!r.ok) throw new Error("join");
    return r.members[0]?.token ?? "";
  };

  it("serves an MCP initialize through the tunnel and dials only the partyline port", async () => {
    const token = await join_();
    const { url } = await member.ensureProxy("host");
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(await initialize(url, token)).toBe(200);
    expect(await initialize(url, "0".repeat(64))).toBe(401);
    expect(dialed.length).toBeGreaterThan(0);
    expect(new Set(dialed)).toEqual(new Set([rooms.port()]));
  });

  it("upgrades a websocket to a room stream", async () => {
    const token = await join_();
    const { url, port } = await member.ensureProxy("host");
    const team = store.partylineTeam(KEY);
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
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
    const room = /[0-9a-f]{32}/.exec(await res.text())?.[0];
    expect(room).toBeDefined();
    const upgraded = await new Promise<number>((resolve, reject) => {
      const req = request({
        host: "127.0.0.1",
        port,
        path: `/t/${team}/rooms/${room}/ws?since=0`,
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": Buffer.from("0123456789abcdef").toString("base64"),
        },
      });
      req.on("upgrade", (r, socket) => {
        socket.destroy();
        resolve(r.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
    expect(upgraded).toBe(101);
  });

  it("revoking the role resets an open stream and refuses new ones", async () => {
    await join_();
    const { port } = await member.ensureProxy("host");
    const open = connect({ host: "127.0.0.1", port });
    open.on("error", ignore);
    await new Promise((r) => open.once("connect", r));
    open.write("GET /health HTTP/1.1\r\nHost: x\r\n\r\n");
    open.resume();
    await new Promise((r) => setTimeout(r, 100));
    const closed = new Promise<void>((r) => open.once("close", () => r()));
    store.setRole("gaber", KEY, undefined);
    await rooms.revoke("gaber", KEY);
    await closed;
    const again = connect({ host: "127.0.0.1", port });
    again.on("error", ignore);
    const before = dialed.length;
    again.resume();
    again.write("GET / HTTP/1.1\r\nHost: x\r\n\r\n");
    await new Promise<void>((r) => again.once("close", () => r()));
    expect(dialed.length).toBe(before);
  });

  it("answers 503 within 2 s when the link is down", async () => {
    linkFor = () => new Promise<PeerLink>(() => undefined);
    const { url } = await member.ensureProxy("host");
    const started = Date.now();
    const res = await fetch(url, { method: "POST", body: "{}" });
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({ error: "room host offline" });
    expect(Date.now() - started).toBeLessThan(2000);
    linkFor = () => Promise.reject(new Error("down"));
    const res2 = await fetch(url, { method: "POST", body: "{}" });
    expect(res2.status).toBe(503);
  });

  it("gives a stranger link no partyline channel", () => {
    const stranger = linkPair({ stranger: true });
    let asked: string[] = [];
    const spy = {
      ...stranger.host,
      remote: stranger.host.remote,
      channel: (l: string) => {
        asked = [...asked, l];
        return stranger.host.channel(l);
      },
    } as PeerLink;
    tunnelHost.attach(spy);
    expect(asked).toEqual([]);
  });

  it("refuses an inactive or role-less contact on every open", async () => {
    const { port } = await member.ensureProxy("host");
    store.setRole("gaber", KEY, undefined);
    const c = connect({ host: "127.0.0.1", port });
    c.on("error", ignore);
    c.resume();
    c.write("GET / HTTP/1.1\r\nHost: x\r\n\r\n");
    await new Promise<void>((r) => c.once("close", () => r()));
    expect(dialed).toEqual([]);
  });

  it("caps open streams per link", async () => {
    tunnelHost.close();
    tunnelHost = createRoomsTunnelHost({
      store,
      rooms,
      maxStreams: 2,
      connect: (o) => {
        dialed.push(o.port);
        return connect(o);
      },
    });
    links = linkPair();
    tunnelHost.attach(links.host);
    linkFor = async () => links.member;
    await join_();
    const { port } = await member.ensureProxy("host");
    const held: Socket[] = [];
    for (let i = 0; i < 3; i++) {
      const s = connect({ host: "127.0.0.1", port });
      s.on("error", ignore);
      s.resume();
      held.push(s);
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(dialed.length).toBe(2);
    expect(held[2]?.destroyed).toBe(true);
    for (const s of held) s.destroy();
  });
});
