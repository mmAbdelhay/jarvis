import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startNodeRendezvous } from "@jarvis/rendezvous/node";
import { afterEach, describe, expect, it } from "vitest";
import type { TableChannel } from "../dispatch.js";
import {
  addCleanup,
  type Client,
  client,
  type Daemon,
  fakeGithub,
  runCleanups,
  scratchHome,
  seedConfig,
  startDaemon,
  until,
  WINDOWS,
} from "./collab-e2e-support.js";

// A1 end to end: partyline agent rooms between two real daemons (scratch HOMEs), a fake GitHub,
// an in-process rendezvous and real WebRTC over loopback. Alice hosts, Bob joins. MCP is driven
// over raw JSON-RPC (R-A1-5); the guard tag stands in for a running guard. Needs `pnpm build`.

afterEach(runCleanups);

const NAMES = { alice: "Alice", bob: "Bob" };
const KEY = "github.com/test/repo";
const TEAM = `j-${createHash("sha256").update(KEY).digest("hex").slice(0, 12)}`;
const GUARD = "0.7.0";
const PRE_EXISTING = "echo pre-existing-hook";

type Remote = { host: string; team: string; status: string };
type RoomsList = { rooms: { project: string; key: string; remote: Remote[] }[] };
type Messages = { messages: { seq: number; from: string; text: string }[]; stale: boolean };
type McpServer = { type: string; url: string; headers: { Authorization: string } };
type Hook = { matcher?: string; hooks: { type: string; command: string }[] };

/** One raw JSON-RPC call. `rst` is a connection the far side reset or closed without a reply. */
async function mcp(
  url: string,
  token: string,
  method: string,
  params: unknown,
): Promise<{ status: number; body: string } | { status: "rst" }> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        // A kept-alive socket would outlive its tunnel stream.
        connection: "close",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(15_000),
    });
    return { status: res.status, body: await res.text() };
  } catch {
    return { status: "rst" };
  }
}

/** A tools/call's text; throws on anything but a 200 with a non-error result. */
async function tool(
  url: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const out = await mcp(url, token, "tools/call", { name, arguments: args });
  if (out.status !== 200) throw new Error(`${name}: ${out.status}`);
  const line = out.body.split("\n").find((l) => l.startsWith("data:")) ?? out.body;
  const json = JSON.parse(line.replace(/^data:\s*/, "")) as {
    result?: { isError?: boolean; content?: { text?: string }[] };
  };
  const text = json.result?.content?.[0]?.text;
  if (json.result?.isError || typeof text !== "string") throw new Error(`${name}: error result`);
  return text;
}

async function scratchRepo(home: string): Promise<string> {
  const repo = join(home, "repo");
  await mkdir(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-q");
  git("remote", "add", "origin", `https://${KEY}.git`);
  return repo;
}

/** A Jarvis-managed agent config dir (R-A1-2) that already has a hook of its own. */
async function agentConfigDir(home: string): Promise<string> {
  const dir = join(home, "agent-cfg");
  await mkdir(dir, { recursive: true });
  const settings = {
    hooks: {
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: PRE_EXISTING }] }],
    },
  };
  await writeFile(join(dir, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
  return dir;
}

const mcpFile = (configDir: string): string => join(configDir, `jarvis-rooms.${TEAM}.mcp.json`);

async function servers(configDir: string): Promise<Record<string, McpServer>> {
  try {
    const text = await readFile(mcpFile(configDir), "utf8");
    return (JSON.parse(text) as { mcpServers: Record<string, McpServer> }).mcpServers;
  } catch {
    return {};
  }
}
const bearer = (s: McpServer | undefined): string =>
  (s?.headers.Authorization ?? "").replace(/^Bearer /, "");

describe.skipIf(WINDOWS)("rooms A1, daemons over a real rendezvous and WebRTC", () => {
  it("joins, posts through the member proxy, revokes, rejoins, survives the host going away, and installs the guard", async () => {
    const github = await fakeGithub(NAMES);
    addCleanup(() => github.close());
    const rendezvous = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
    addCleanup(() => rendezvous.close());

    const homes: Record<string, string> = {};
    const cfgDirs: Record<string, string> = {};
    const clients: Record<string, Client> = {};
    const daemons: Record<string, Daemon> = {};
    for (const login of Object.keys(NAMES)) {
      const home = await scratchHome();
      homes[login] = home;
      const repo = await scratchRepo(home);
      cfgDirs[login] = await agentConfigDir(home);
      await seedConfig(
        home,
        github.forLogin(login),
        { url: rendezvous.url },
        {
          agents: {
            [`claude-${login}`]: `{ command: claude, configDir: ${JSON.stringify(cfgDirs[login])}, vendor: anthropic }`,
          },
          projects: { repo },
        },
      );
      daemons[login] = startDaemon(home);
      const c = await client(home);
      addCleanup(() => c.stop());
      clients[login] = c;
    }
    const at = (login: string): Client => clients[login] as Client;
    const invoke = <T>(login: string, channel: TableChannel, ...args: unknown[]) =>
      at(login).invoke(channel, args) as Promise<T>;
    const bobStatus = async (): Promise<string | undefined> =>
      (await invoke<RoomsList>("bob", "rooms:list")).rooms
        .find((r) => r.key === KEY)
        ?.remote.find((x) => x.host === "alice")?.status;
    const bobCfg = cfgDirs["bob"] as string;
    const proxyServer = `rooms-${TEAM}-alice`;

    // 1. Contacts, and Alice gives Bob agent-chat on the project key.
    for (const login of Object.keys(NAMES)) await invoke(login, "collab:signIn");
    for (const login of Object.keys(NAMES)) {
      expect(
        await until(
          () => invoke<{ state: string; rendezvous?: string }>(login, "collab:status"),
          (s) => s.state === "signed-in" && s.rendezvous === "ready",
        ),
      ).toMatchObject({ state: "signed-in", rendezvous: "ready" });
    }
    const { uri } = await invoke<{ uri: string }>("alice", "collab:createInvite", {});
    expect(await invoke("bob", "collab:acceptInvite", { uri })).toMatchObject({ ok: true });
    await until(
      () => invoke<{ login: string }[]>("alice", "collab:requests"),
      (r) => r.some((x) => x.login === "bob"),
    );
    await invoke("alice", "collab:approve", { login: "bob" });
    const bobSeesAlice = await until(
      () => invoke<{ login: string; state: string }[]>("bob", "collab:contacts"),
      (cs) => cs.some((c) => c.login === "alice" && c.state === "active"),
    );
    expect(bobSeesAlice).toContainEqual(
      expect.objectContaining({ login: "alice", state: "active" }),
    );
    await until(
      async () => (await invoke<Record<string, string>>("bob", "collab:presence"))["alice"],
      (p) => p === "online",
    );
    await invoke("alice", "collab:setRole", { login: "bob", projectId: KEY, role: "agent-chat" });

    // 2. Bob joins; his room list shows Alice's room as ready.
    expect(await invoke("bob", "rooms:join", { projectKey: KEY, host: "alice" })).toEqual({
      ok: true,
    });
    expect(await until(bobStatus, (s) => s === "ready", 20_000)).toBe("ready");

    // 6 (set up by the join). The guard went into Bob's Jarvis-managed config dir next to the hook
    // that was there, and the MCP config carries the member proxy, owner-only.
    const settings = JSON.parse(await readFile(join(bobCfg, "settings.json"), "utf8")) as {
      hooks: Record<string, Hook[]>;
    };
    const commands = Object.values(settings.hooks)
      .flat()
      .flatMap((h) => h.hooks.map((x) => x.command));
    expect(commands.filter((c) => /partyline[\\/]room-guard\.mjs/.test(c))).toHaveLength(3);
    expect(Object.keys(settings.hooks).sort()).toEqual([
      "PostToolUse",
      "PreToolUse",
      "UserPromptSubmit",
    ]);
    expect(commands).toContain(PRE_EXISTING);
    const mode = (await stat(mcpFile(bobCfg))).mode & 0o777;
    expect(mode).toBe(0o600);

    // 3. Through Bob's member proxy with Bob's member token, both read from that 0600 file.
    const first = (await servers(bobCfg))[proxyServer];
    expect(first?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const proxyUrl = first?.url as string;
    const bobToken = bearer(first);
    expect(bobToken).toMatch(/^[0-9a-f]{64}$/);
    const created = await tool(proxyUrl, bobToken, "create_room", {});
    const room = /[0-9a-f]{32}/.exec(created)?.[0] as string;
    expect(room).toMatch(/^[0-9a-f]{32}$/);
    expect(
      await tool(proxyUrl, bobToken, "post_message", { room, text: "hello from bob" }),
    ).toMatch(/#1 from bob-agent/);
    // Alice reads her own partyline directly, with her own member token.
    const aliceRead = await invoke<Messages>("alice", "rooms:messages", {
      projectKey: KEY,
      roomId: room,
    });
    expect(aliceRead.stale).toBe(false);
    expect(aliceRead.messages).toContainEqual(
      expect.objectContaining({ from: "bob-agent", text: "hello from bob" }),
    );

    // 4. Alice lowers Bob to chat: his list says not-allowed, and his old token stops working.
    await invoke("alice", "collab:setRole", { login: "bob", projectId: KEY, role: "chat" });
    expect(await until(bobStatus, (s) => s === "not-allowed", 20_000)).toBe("not-allowed");
    const refused = await mcp(proxyUrl, bobToken, "tools/call", {
      name: "read_messages",
      arguments: { room, since: 0, guard: GUARD },
    });
    // 401 from partyline (member gone), or the tunnel's reset (the proxy's 503 "room host
    // refused" when nothing came back, or a dropped connection).
    if (refused.status === 503) expect(refused.body).toContain("room host refused");
    else expect([401, "rst"]).toContain(refused.status);
    // The agent's MCP config drops the server too (rewritten just after the status flips).
    expect(
      await until(
        async () => proxyServer in (await servers(bobCfg)),
        (present) => !present,
        10_000,
      ),
    ).toBe(false);

    // 5. The role comes back and Bob joins again with a fresh token.
    await invoke("alice", "collab:setRole", { login: "bob", projectId: KEY, role: "agent-chat" });
    expect(await invoke("bob", "rooms:join", { projectKey: KEY, host: "alice" })).toEqual({
      ok: true,
    });
    expect(await until(bobStatus, (s) => s === "ready", 20_000)).toBe("ready");
    const again = await until(
      async () => (await servers(bobCfg))[proxyServer],
      (s) => s !== undefined,
    );
    const newToken = bearer(again);
    expect(newToken).toMatch(/^[0-9a-f]{64}$/);
    expect(newToken).not.toBe(bobToken);
    const read = await tool(again?.url as string, newToken, "read_messages", {
      room,
      since: 0,
      guard: GUARD,
    });
    expect(read).toContain("hello from bob");
    // Alice's own agent (prepared once the team existed) reads her partyline directly too.
    const aliceDirect = await until(
      async () => (await servers(cfgDirs["alice"] as string))[`rooms-${TEAM}`],
      (s) => s !== undefined,
    );
    expect(aliceDirect?.url).not.toBe(again?.url);
    expect(
      await tool(aliceDirect?.url as string, bearer(aliceDirect), "read_messages", {
        room,
        since: 0,
        guard: GUARD,
      }),
    ).toContain("hello from bob");
    // Bob's history is cached as he reads it.
    const live = await invoke<Messages>("bob", "rooms:messages", {
      projectKey: KEY,
      host: "alice",
      roomId: room,
    });
    expect(live.stale).toBe(false);
    expect(live.messages.map((m) => m.text)).toContain("hello from bob");

    // Alice goes away: Bob's proxy answers 503 fast, and his cached history stays readable.
    await at("alice").stop();
    await (daemons["alice"] as Daemon).stop();
    const started = Date.now();
    const offline = await mcp(again?.url as string, newToken, "tools/call", {
      name: "read_messages",
      arguments: { room, since: 0, guard: GUARD },
    });
    const took = Date.now() - started;
    expect(offline).toEqual({ status: 503, body: JSON.stringify({ error: "room host offline" }) });
    // The member proxy's link deadline is 2 s; the margin covers the loopback round-trip.
    expect(took).toBeLessThan(2_500);
    const cached = await invoke<Messages>("bob", "rooms:messages", {
      projectKey: KEY,
      host: "alice",
      roomId: room,
    });
    expect(cached.stale).toBe(true);
    expect(cached.messages).toContainEqual(
      expect.objectContaining({ from: "bob-agent", text: "hello from bob" }),
    );
  }, 300_000);
});
