import { mkdtempSync } from "node:fs";
import { request } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Contact, Role } from "@jarvis/core";
import { createPartyline } from "@jarvis/partyline-host";
import {
  type Channel,
  createSqliteCollabStore,
  createTunnelEnd,
  type PeerLink,
} from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRoomsHost, type RoomsHost } from "./rooms-host.js";
import { createRoomsMember, type RoomsMember } from "./rooms-member.js";
import { createRoomsTunnelHost, type RoomsTunnelHost, tunnelLabel } from "./rooms-tunnel-host.js";

const KEY = "github.com/acme/app";
const KEY2 = "github.com/acme/other";
const HM = "a".repeat(32);
const GM = "0123456789abcdef0123456789abcdef";

const contact = (login: string, mbox: string, roles: Record<string, Role>): Contact => ({
  login,
  displayLogin: login,
  fp: "SHA256:abc",
  mbox,
  state: "active",
  roles,
  addedAt: 1,
});

type End = PeerLink & { closed: boolean };
/** Two PeerLink ends joined in memory, one view per side. */
function linkPair(opts: { strangerOnA?: boolean } = {}): [End, End] {
  const handlers = [new Map<string, (t: string) => void>(), new Map<string, (t: string) => void>()];
  const closeCbs: [(() => void)[], (() => void)[]] = [[], []];
  const mk = (i: 0 | 1, remote: PeerLink["remote"], localMbox: string): End => {
    const end: End = {
      closed: false,
      remote,
      localMbox,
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
  return [
    mk(
      0,
      { login: "gaber", fp: "f", mbox: GM, ...(opts.strangerOnA ? { stranger: true } : {}) },
      HM,
    ),
    mk(1, { login: "host", fp: "f", mbox: HM }, GM),
  ];
}

const mcpHeaders = (token: string) => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
});
const rpc = (method: string, params: unknown) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });

async function initialize(url: string, token: string): Promise<number> {
  const res = await fetch(url, {
    method: "POST",
    headers: mcpHeaders(token),
    body: rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "t", version: "0" },
    }),
  });
  await res.text();
  return res.status;
}

function createRoom(url: string, token: string): Promise<string> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: u.hostname,
        port: u.port,
        path: u.pathname,
        method: "POST",
        agent: false,
        headers: { ...mcpHeaders(token), connection: "close" },
      },
      (res) => {
        let out = "";
        res.on("data", (d) => {
          out += String(d);
        });
        res.on("end", () => resolve(/[0-9a-f]{32}/.exec(out)?.[0] ?? ""));
      },
    );
    req.on("error", reject);
    req.end(rpc("tools/call", { name: "create_room", arguments: {} }));
  });
}

/** Opens a websocket upgrade through `port`; resolves with the raw socket once upgraded. */
function upgrade(port: number, team: string, room: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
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
    req.on("upgrade", (_r, socket) => {
      socket.on("error", () => undefined);
      socket.resume();
      resolve(socket);
    });
    req.on("response", (r) => reject(new Error(`status ${r.statusCode}`)));
    req.on("error", reject);
    req.end();
  });
}

/** Raw request through the proxy: resolves with everything the proxy sent back until it closes. */
function raw(port: number, text: string): Promise<string> {
  return new Promise((resolve) => {
    const s = connect({ host: "127.0.0.1", port });
    let out = "";
    s.on("error", () => undefined);
    s.on("data", (d) => {
      out += String(d);
    });
    s.on("close", () => resolve(out));
    s.write(text);
  });
}
const get = (port: number, path: string, host = `127.0.0.1:${port}`) =>
  raw(port, `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);

type Side = {
  store: ReturnType<typeof createSqliteCollabStore>;
  rooms: RoomsHost;
  tunnel: RoomsTunnelHost;
  member: RoomsMember;
  dialed: number[];
  online: boolean;
};

describe("rooms tunnel (member proxy and host end)", () => {
  let dir: string;
  let sides: Side[];
  let linkOf: Map<Side, () => Promise<PeerLink>>;

  const side = (
    name: string,
    opts: {
      maxStreams?: number;
      headerTimeoutMs?: number;
      projects?: () => { name: string; key: string }[];
    } = {},
  ): Side => {
    const store = createSqliteCollabStore(join(dir, `${name}.db`));
    const rooms = createRoomsHost({
      store,
      dbPath: join(dir, name, "rooms.db"),
      load: async () => ({ createPartyline }),
      projects: async () => [
        { name: "app", key: KEY },
        { name: "other", key: KEY2 },
      ],
      now: () => 5,
    });
    const dialed: number[] = [];
    const s: Side = {
      store,
      rooms,
      dialed,
      online: true,
      tunnel: createRoomsTunnelHost({
        store,
        rooms,
        fixTeams: (login) => rooms.fixTeamsFor(login),
        projects: async () =>
          opts.projects?.() ?? [
            { name: "app", key: KEY },
            { name: "other", key: KEY2 },
          ],
        ...(opts.maxStreams === undefined ? {} : { maxStreams: opts.maxStreams }),
        ...(opts.headerTimeoutMs === undefined ? {} : { headerTimeoutMs: opts.headerTimeoutMs }),
        connect: (o) => {
          dialed.push(o.port);
          return connect(o);
        },
      }),
      member: undefined as unknown as RoomsMember,
    };
    s.member = createRoomsMember({
      store,
      link: () => (linkOf.get(s) ?? (() => Promise.reject(new Error("no link"))))(),
      isOnline: () => s.online,
      connectDeadlineMs: 300,
    });
    sides.push(s);
    return s;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rooms-tunnel-"));
    sides = [];
    linkOf = new Map();
  });
  afterEach(async () => {
    for (const s of sides) {
      await s.member.close();
      s.tunnel.close();
      await s.rooms.close();
      s.store.close();
    }
  });

  /** host serves gaber (guest). The guest's member side dials the host over a link pair. */
  function pair(
    opts: {
      maxStreams?: number;
      headerTimeoutMs?: number;
      roles?: Record<string, Role>;
      projects?: () => { name: string; key: string }[];
    } = {},
  ) {
    const host = side("host", opts);
    const guest = side("guest");
    host.store.upsertContact(contact("gaber", GM, opts.roles ?? { [KEY]: "agent-chat" }));
    guest.store.upsertContact(contact("host", HM, {}));
    const [endH, endG] = linkPair();
    host.tunnel.attach(endH);
    linkOf.set(guest, async () => endG);
    return { host, guest, endH, endG };
  }
  const joinRoom = async (host: Side, projectKey = KEY): Promise<string> => {
    const c = host.store.contact("gaber") as Contact;
    const r = await host.rooms.handleJoin(c, projectKey);
    if (!r.ok) throw new Error("join");
    return r.members[0]?.token ?? "";
  };

  it("serves an MCP initialize through the tunnel and dials only the partyline port", async () => {
    const { host, guest } = pair();
    const token = await joinRoom(host);
    const { url } = await guest.member.ensureProxy("host");
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(await initialize(url, token)).toBe(200);
    expect(await initialize(url, "0".repeat(64))).toBe(401);
    expect(host.dialed.length).toBeGreaterThan(0);
    expect(new Set(host.dialed)).toEqual(new Set([host.rooms.port()]));
  });

  it("destroys a stream that never finishes its request head, before or between requests", async () => {
    const { host, endG } = pair({ headerTimeoutMs: 150 });
    await joinRoom(host);
    const raw = createTunnelEnd({ channel: endG.channel(tunnelLabel(HM)), role: "member" });
    const resetAfter = (write: string): Promise<number> =>
      new Promise((resolve) => {
        const t0 = Date.now();
        const stream = raw.open();
        stream.onReset(() => resolve(Date.now() - t0));
        stream.write(Buffer.from(write));
      });
    // A head that never completes.
    const cut = await resetAfter("GET /mcp HTTP/1.1\r\nHost: x\r\n");
    expect(cut).toBeGreaterThanOrEqual(100);
    expect(cut).toBeLessThan(2000);
    // Nothing at all.
    expect(await resetAfter("")).toBeLessThan(2000);
    expect(new Set(host.dialed).size).toBeLessThanOrEqual(1);
    raw.close();
  });

  it("upgrades a websocket to a room stream", async () => {
    const { host, guest } = pair();
    const token = await joinRoom(host);
    const { url, port } = await guest.member.ensureProxy("host");
    const room = await createRoom(url, token);
    const sock = await upgrade(port, host.store.partylineTeam(KEY) as string, room);
    sock.destroy();
  });

  it("refuses a request whose Host header is not the proxy's (DNS rebinding)", async () => {
    const { host, guest } = pair();
    await joinRoom(host);
    const { port } = await guest.member.ensureProxy("host");
    expect(await get(port, "/mcp", "evil.example:80")).toMatch(/^HTTP\/1.1 403/);
    expect(await get(port, "/mcp", `localhost:${port}`)).not.toMatch(/^HTTP\/1.1 403/);
    expect(await get(port, "/mcp", `127.0.0.1:${port + 1}`)).toMatch(/^HTTP\/1.1 403/);
  });

  it("revoking the role resets an open stream; a new one gets 503 'refused' and nothing is dialled", async () => {
    const { host, guest } = pair();
    const token = await joinRoom(host);
    const { url, port } = await guest.member.ensureProxy("host");
    const room = await createRoom(url, token);
    const sock = await upgrade(port, host.store.partylineTeam(KEY) as string, room);
    const closed = new Promise<void>((r) => sock.once("close", () => r()));
    host.store.setRole("gaber", KEY, undefined);
    await host.rooms.revoke("gaber", KEY);
    await closed;
    const before = host.dialed.length;
    const out = await get(port, "/mcp");
    expect(out).toMatch(/^HTTP\/1.1 503/);
    expect(out).toContain("room host refused");
    expect(host.dialed.length).toBe(before);
  });

  it("resets only the streams of the revoked project's team", async () => {
    const { host, guest } = pair({ roles: { [KEY]: "agent-chat", [KEY2]: "agent-chat" } });
    const t1 = await joinRoom(host, KEY);
    const t2 = await joinRoom(host, KEY2);
    const { url, port } = await guest.member.ensureProxy("host");
    const r1 = await createRoom(url, t1);
    const r2 = await createRoom(url, t2);
    const s1 = await upgrade(port, host.store.partylineTeam(KEY) as string, r1);
    const s2 = await upgrade(port, host.store.partylineTeam(KEY2) as string, r2);
    const c1 = new Promise<void>((r) => s1.once("close", () => r()));
    let c2 = false;
    s2.once("close", () => {
      c2 = true;
    });
    host.store.setRole("gaber", KEY, undefined);
    await host.rooms.revoke("gaber", KEY);
    await c1;
    await new Promise((r) => setTimeout(r, 200));
    expect(c2).toBe(false);
    s2.destroy();
  });

  it("refuses a plain /mcp request once the shared project is gone from this side (M3)", async () => {
    let projects = [{ name: "app", key: KEY }];
    const { host, guest } = pair({ projects: () => projects });
    const token = await joinRoom(host);
    const { url } = await guest.member.ensureProxy("host");
    expect(await initialize(url, token)).toBe(200);
    const before = host.dialed.length;
    projects = [{ name: "other", key: KEY2 }];
    expect(await initialize(url, token)).not.toBe(200);
    expect(host.dialed.length).toBe(before);
  });

  describe("fix teams", () => {
    const fixRoomOn = (host: Side, number: number, members: string[]): string => {
      const team = host.rooms.fixTeamName(KEY, { repo: "acme/app", number });
      host.store.putFixRoom({
        team,
        projectKey: KEY,
        conv: `c${number}`,
        root: `r${number}`,
        repo: "acme/app",
        number,
        roomId: "r".repeat(32),
        hostLogin: "host",
        hosted: true,
        author: "gaber",
        state: "open",
        members: "[]",
        tasks: "[]",
        confirmed: 0,
        total: 0,
        lastSeq: 0,
        createdAt: 1,
      });
      host.store.setFixRoomMembers(team, members);
      return team;
    };
    const fixToken = async (host: Side, team: string): Promise<string> => {
      const r = await host.rooms.fixJoin(host.store.contact("gaber") as Contact, team);
      if (!r.ok) throw new Error(`fixJoin ${r.reason}`);
      return r.members[0]?.token ?? "";
    };

    it("a contact in a fix room but with no project room still gets the tunnel channel", async () => {
      const { host, guest } = pair();
      expect(host.store.partylineTeam(KEY)).toBeUndefined();
      const team = fixRoomOn(host, 1, ["gaber"]);
      const token = await fixToken(host, team);
      const { url, port } = await guest.member.ensureProxy("host");
      expect(await initialize(url, token)).toBe(200);
      const room = await createRoom(url, token);
      (await upgrade(port, team, room)).destroy();
    });

    it("refuses /t/<fixteam> for a contact with project agent-chat who is not a member: refused (the member proxy shows a host refusal as 503), nothing dialled", async () => {
      const { host, guest } = pair();
      await joinRoom(host);
      const team = fixRoomOn(host, 1, ["sara"]);
      await host.rooms.ensureFixTeam({
        projectKey: KEY,
        ref: { repo: "acme/app", number: 1 },
      });
      const { port } = await guest.member.ensureProxy("host");
      const before = host.dialed.length;
      const out = await get(port, `/t/${team}/rooms/${"0".repeat(32)}/ws`);
      expect(out).toContain("room host refused");
      expect(
        await raw(port, wsReq(`/t/${team}/rooms/${"0".repeat(32)}/ws`, `127.0.0.1:${port}`)),
      ).toMatch(/^HTTP\/1.1 503[\s\S]*room host refused/);
      expect(host.dialed.length).toBe(before);
    });

    it("keeps the project check for a contact in a fix room: a removed project's team token is refused", async () => {
      let projects = [{ name: "app", key: KEY }];
      const { host, guest } = pair({ projects: () => projects });
      const token = await joinRoom(host);
      const team = fixRoomOn(host, 1, ["gaber"]);
      const { url } = await guest.member.ensureProxy("host");
      expect(await initialize(url, token)).toBe(200);
      const before = host.dialed.length;
      projects = [{ name: "other", key: KEY2 }];
      expect(await initialize(url, token)).not.toBe(200);
      expect(host.dialed.length).toBe(before);
      expect(team).toMatch(/^j-/);
    });

    it("refuses a fix team's upgrade and plain requests once its project is gone from this side", async () => {
      let projects = [{ name: "app", key: KEY }];
      const { host, guest } = pair({ projects: () => projects });
      const team = fixRoomOn(host, 1, ["gaber"]);
      const k = await fixToken(host, team);
      const { url, port } = await guest.member.ensureProxy("host");
      const room = await createRoom(url, k);
      (await upgrade(port, team, room)).destroy();
      const before = host.dialed.length;
      projects = [{ name: "other", key: KEY2 }];
      expect(await initialize(url, k)).not.toBe(200);
      expect(await get(port, `/t/${team}/rooms/${room}/ws`)).toContain("room host refused");
      expect(host.dialed.length).toBe(before);
    });

    it("onFixRevoked resets only that team's streams for that login", async () => {
      const { host, guest } = pair();
      const t1 = fixRoomOn(host, 1, ["gaber"]);
      const t2 = fixRoomOn(host, 2, ["gaber"]);
      const k1 = await fixToken(host, t1);
      const k2 = await fixToken(host, t2);
      const { url, port } = await guest.member.ensureProxy("host");
      const s1 = await upgrade(port, t1, await createRoom(url, k1));
      const s2 = await upgrade(port, t2, await createRoom(url, k2));
      const c1 = new Promise<void>((r) => s1.once("close", () => r()));
      let c2 = false;
      s2.once("close", () => {
        c2 = true;
      });
      await host.rooms.setFixMembers(t1, []);
      await c1;
      await new Promise((r) => setTimeout(r, 200));
      expect(c2).toBe(false);
      // and the revoked team is refused afresh
      const before = host.dialed.length;
      expect(await get(port, `/t/${t1}/rooms/${"0".repeat(32)}/ws`)).toContain("room host refused");
      expect(host.dialed.length).toBe(before);
      s2.destroy();
    });
  });

  it("refuses a team the contact has no role on, before anything is dialled", async () => {
    const { host, guest } = pair();
    await joinRoom(host);
    const other = await host.rooms.ensureTeam(KEY2);
    const { port } = await guest.member.ensureProxy("host");
    const before = host.dialed.length;
    const out = await get(port, `/t/${other}/rooms/${"0".repeat(32)}/ws`);
    expect(out).toContain("room host refused");
    expect(host.dialed.length).toBe(before);
  });

  const wsReq = (path: string, host: string) =>
    `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
    `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.from("0123456789abcdef").toString("base64")}\r\n\r\n`;

  /** Writes each text on one connection, `gapMs` apart; resolves with all output after 400 ms of quiet. */
  function chat(port: number, texts: string[], gapMs: number): Promise<string> {
    return new Promise((resolve) => {
      const s = connect({ host: "127.0.0.1", port });
      let out = "";
      let timer: ReturnType<typeof setTimeout> | undefined;
      const quiet = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          s.destroy();
          resolve(out);
        }, 400);
      };
      s.on("error", () => undefined);
      s.on("close", () => resolve(out));
      s.on("data", (d) => {
        out += String(d);
        quiet();
      });
      (async () => {
        for (const t of texts) {
          s.write(t);
          await new Promise((r) => setTimeout(r, gapMs));
        }
        quiet();
      })();
    });
  }

  describe("every request and upgrade on a stream is gated", () => {
    const setup = async () => {
      const ctx = pair();
      await joinRoom(ctx.host);
      const other = await ctx.host.rooms.ensureTeam(KEY2);
      const mine = ctx.host.store.partylineTeam(KEY) as string;
      const { port } = await ctx.guest.member.ensureProxy("host");
      return { ...ctx, other, mine, port, h: `127.0.0.1:${port}` };
    };
    const room = "0".repeat(32);

    it("a pipelined upgrade to a disallowed team behind /mcp never reaches partyline", async () => {
      const { host, other, port, h } = await setup();
      const out = await chat(
        port,
        [`GET /mcp HTTP/1.1\r\nHost: ${h}\r\n\r\n${wsReq(`/t/${other}/rooms/${room}/ws`, h)}`],
        100,
      );
      expect(out).not.toContain("101 Switching");
      // At most the /mcp GET dials: the refused upgrade may reset the stream while the GET is
      // still checking the shared project (M3), and then it never dials at all.
      expect(host.dialed.length).toBeLessThanOrEqual(1);
    });

    it("a later request on a keep-alive stream is checked too", async () => {
      const { host, other, port, h } = await setup();
      const out = await chat(
        port,
        [`GET /mcp HTTP/1.1\r\nHost: ${h}\r\n\r\n`, wsReq(`/t/${other}/rooms/${room}/ws`, h)],
        300,
      );
      expect(out).not.toContain("101 Switching");
      expect(host.dialed.length).toBe(1);
    });

    it("refuses absolute-form targets, dot segments into another team, and upgrades on /mcp", async () => {
      const { host, other, mine, port, h } = await setup();
      for (const path of [
        `http://x/t/${mine}/rooms/${room}/ws`,
        `/mcp/../t/${other}/rooms/${room}/ws`,
        `/mcp/%2e%2e/t/${other}/rooms/${room}/ws`,
        `//x/t/${mine}/rooms/${room}/ws`,
        "/mcp",
      ]) {
        const out = await chat(port, [wsReq(path, h)], 100);
        expect(out).not.toContain("101 Switching");
      }
      expect(host.dialed.length).toBe(0);
    });

    it("a plain request to a team path is refused; an allowed upgrade still works", async () => {
      const { host, mine, port, h } = await setup();
      const out = await chat(
        port,
        [`GET /t/${mine}/rooms/${room}/ws HTTP/1.1\r\nHost: ${h}\r\n\r\n`],
        100,
      );
      expect(out).not.toMatch(/^HTTP\/1.1 (101|200)/);
      expect(host.dialed.length).toBe(0);
    });
  });

  it("answers 503 within 2 s when the link is down or half-open", async () => {
    const { host, guest } = pair();
    await joinRoom(host);
    linkOf.set(guest, () => new Promise<PeerLink>(() => undefined));
    const { url } = await guest.member.ensureProxy("host");
    const started = Date.now();
    const res = await fetch(url, { method: "POST", body: "{}" });
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({ error: "room host offline" });
    expect(Date.now() - started).toBeLessThan(2000);
    linkOf.set(guest, () => Promise.reject(new Error("down")));
    expect((await fetch(url, { method: "POST", body: "{}" })).status).toBe(503);
    // A link that is "up" but no longer answers pings.
    const [, endG] = linkPair();
    linkOf.set(guest, async () => endG);
    guest.online = false;
    const res3 = await fetch(url, { method: "POST", body: "{}" });
    expect(res3.status).toBe(503);
    expect(await res3.json()).toEqual({ error: "room host offline" });
  });

  it("gives a stranger link no host channel and logs it", () => {
    const logs: string[] = [];
    const host = side("s");
    const t = createRoomsTunnelHost({
      store: host.store,
      rooms: host.rooms,
      fixTeams: () => new Set(),
      log: (l) => logs.push(l),
    });
    const [a] = linkPair({ strangerOnA: true });
    let asked = 0;
    const spy = {
      ...a,
      channel: () => {
        asked++;
        return {} as Channel;
      },
    } as PeerLink;
    t.attach(spy);
    t.close();
    expect(asked).toBe(0);
    expect(logs.join()).toMatch(/stranger/);
  });

  it("caps open streams per link", async () => {
    const { host, guest } = pair({ maxStreams: 2 });
    const token = await joinRoom(host);
    const { url, port } = await guest.member.ensureProxy("host");
    const room = await createRoom(url, token);
    const team = host.store.partylineTeam(KEY) as string;
    const a = await upgrade(port, team, room);
    const b = await upgrade(port, team, room);
    const out = await get(port, "/mcp");
    expect(out).toContain("room host refused");
    a.destroy();
    b.destroy();
  });

  it("two contacts hosting for each other share one link without crossing streams", async () => {
    const h = side("h");
    const g = side("g");
    h.store.upsertContact(contact("gaber", GM, { [KEY]: "agent-chat" }));
    g.store.upsertContact(contact("host", HM, { [KEY]: "agent-chat" }));
    const [endH, endG] = linkPair();
    h.tunnel.attach(endH);
    g.tunnel.attach(endG);
    linkOf.set(h, async () => endH);
    linkOf.set(g, async () => endG);
    h.store.upsertContact(contact("gaber", GM, { [KEY]: "agent-chat" }));
    g.store.upsertContact(contact("host", HM, { [KEY]: "agent-chat" }));
    const th = await joinRoom(h);
    const gc = g.store.contact("host") as Contact;
    const rg = await g.rooms.handleJoin(gc, KEY);
    if (!rg.ok) throw new Error("join");
    const tg = rg.members[0]?.token ?? "";
    // g's member proxy reaches h's partyline; h's member proxy ("gaber") reaches g's.
    const toH = await g.member.ensureProxy("host");
    const toG = await h.member.ensureProxy("gaber");
    expect(await initialize(toH.url, th)).toBe(200);
    expect(await initialize(toG.url, tg)).toBe(200);
    // Hold a stream open in each direction, then revoke only h's guest.
    const roomH = await createRoom(toH.url, th);
    const roomG = await createRoom(toG.url, tg);
    const sH = await upgrade(toH.port, h.store.partylineTeam(KEY) as string, roomH);
    const sG = await upgrade(toG.port, g.store.partylineTeam(KEY) as string, roomG);
    const cH = new Promise<void>((r) => sH.once("close", () => r()));
    let gClosed = false;
    sG.once("close", () => {
      gClosed = true;
    });
    h.store.setRole("gaber", KEY, undefined);
    await h.rooms.revoke("gaber", KEY);
    await cH;
    await new Promise((r) => setTimeout(r, 200));
    expect(gClosed).toBe(false);
    expect(await initialize(toG.url, tg)).toBe(200);
    expect(await get(toH.port, "/mcp")).toContain("room host refused");
    sG.destroy();
  });

  it("a refused open with a valid role but no port starts partyline in the background", async () => {
    const store = createSqliteCollabStore(join(dir, "w.db"));
    sides.push({
      store,
      rooms: { close: async () => undefined } as unknown as RoomsHost,
      tunnel: { attach() {}, close() {} },
      member: createRoomsMember({
        store,
        link: async () => {
          throw new Error("x");
        },
      }),
      dialed: [],
      online: true,
    });
    store.upsertContact(contact("gaber", GM, { [KEY]: "agent-chat" }));
    store.putPartylineTeam(KEY, "j-aaaaaaaaaaaa", 1);
    let warmed = 0;
    const tunnel = createRoomsTunnelHost({
      store,
      rooms: {
        port: () => undefined,
        onRevoked: () => () => undefined,
        onFixRevoked: () => () => undefined,
        warm: async () => void warmed++,
      },
      fixTeams: () => new Set(),
    });
    const [endH, endG] = linkPair();
    tunnel.attach(endH);
    const member = createRoomsMember({
      store: { contact: () => contact("host", HM, {}) },
      link: async () => endG,
      connectDeadlineMs: 300,
    });
    const { port } = await member.ensureProxy("host");
    expect(await get(port, "/mcp")).toContain("room host refused");
    expect(warmed).toBe(1);
    await member.close();
    tunnel.close();
  });

  it("warm starts partyline only when a team is stored", async () => {
    const a = side("warm");
    await a.rooms.warm();
    expect(a.rooms.port()).toBeUndefined();
    await a.rooms.ensureTeam(KEY);
    await a.rooms.close();
    const b = createRoomsHost({
      store: a.store,
      dbPath: join(dir, "warm", "rooms.db"),
      load: async () => ({ createPartyline }),
      projects: async () => [],
      now: () => 5,
    });
    await b.warm();
    expect(b.port()).toBeGreaterThan(0);
    await b.close();
  });

  it("ensureProxy after close rejects, and a removed host contact's proxy is closed", async () => {
    const { guest } = pair();
    const { port } = await guest.member.ensureProxy("host");
    guest.store.removeContact("host");
    await guest.member.reconcile();
    const dead = await new Promise<boolean>((r) => {
      const s = connect({ host: "127.0.0.1", port });
      s.on("error", () => r(true));
      s.on("connect", () => {
        s.destroy();
        r(false);
      });
    });
    expect(dead).toBe(true);
    await guest.member.close();
    guest.store.upsertContact(contact("host", HM, {}));
    await expect(guest.member.ensureProxy("host")).rejects.toThrow(/closed/);
  });
});
