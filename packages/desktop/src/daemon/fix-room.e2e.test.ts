import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chatPreview, parseRoomMarker } from "@jarvis/core";
import { startNodeRendezvous } from "@jarvis/rendezvous/node";
import { afterEach, describe, expect, it } from "vitest";
import type { TableChannel } from "../dispatch.js";
import {
  addCleanup,
  type Client,
  client,
  fakeGithub,
  runCleanups,
  scratchHome,
  seedConfig,
  startDaemon,
  until,
  WINDOWS,
} from "./collab-e2e-support.js";

// PR fix rooms end to end: three real daemons (scratch HOMEs), a fake GitHub, a fake `gh` on the
// daemons' PATH, an in-process rendezvous and real WebRTC over loopback. Alice is the PR author and
// hosts the room, Bob reviews and is chosen, Carol is an agent-chat contact in the conversation who
// is not chosen. MCP is driven over raw JSON-RPC. No real `claude` runs: Bob's agent session is a
// stored row (fix_sessions) that stands in for a guard that has checked in. The push gate is unit
// tested. Needs `pnpm build`.

afterEach(runCleanups);

const NAMES = { alice: "Alice", bob: "Bob", carol: "Carol" };
const KEY = "github.com/test/repo";
const PROJECT_TEAM = `j-${createHash("sha256").update(KEY).digest("hex").slice(0, 12)}`;
const PR_URL = "https://github.com/test/repo/pull/7";
const HEAD_OID = "0123456789abcdef0123456789abcdef01234567";
/** The marker line of an old peer's reader (chat-ops.ts hides these lines). */
const MARKER_LINE_RE = /^jarvis-[a-z][a-z-]{0,30}:\S*$/;

type McpServer = { type: string; url: string; headers: { Authorization: string } };
type Message = {
  id: string;
  from: string;
  text: string;
  thread?: string;
  roomMarker?: { kind: string; quiet: boolean };
};
type Thread = { conv: string; root: string; unread: number };
type Activity = { kind: string; title: string; conv?: string; thread?: string };
type Members = { members: { login: string; role: string; checked: boolean }[] };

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

/** A fake `gh` that answers `pr view` with a PR authored by Alice; everything else fails. */
async function fakeGh(home: string): Promise<string> {
  const dir = join(home, "bin");
  await mkdir(dir);
  const view = {
    state: "OPEN",
    isDraft: false,
    title: "Fix the thing",
    author: { login: "alice" },
    headRefName: "fix-thing",
    headRefOid: HEAD_OID,
    isCrossRepository: false,
    headRepositoryOwner: { login: "test" },
    headRepository: { name: "repo" },
    reviews: [],
    reviewRequests: [],
    commits: [],
  };
  const file = join(dir, "gh");
  await writeFile(
    file,
    `#!/bin/sh\nif [ "$1" = pr ] && [ "$2" = view ]; then\n  cat <<'EOF'\n${JSON.stringify(view)}\nEOF\n  exit 0\nfi\nexit 1\n`,
  );
  await chmod(file, 0o755);
  return dir;
}

const dbPath = (home: string): string => join(home, ".config", "jarvis", "collab.db");

/** Runs `fn` on the daemon's own collab.db (the test stands in for pieces no channel reaches). */
function withDb<T>(home: string, fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(dbPath(home));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return fn(db);
  } finally {
    db.close();
  }
}

/** Raw text of every message that carries a machine marker line anywhere (any line). */
function markerTexts(home: string): string[] {
  return withDb(home, (db) =>
    (db.prepare("SELECT text FROM messages ORDER BY seq").all() as { text: string }[])
      .map((r) => r.text)
      .filter((t) => t.split("\n").some((l) => MARKER_LINE_RE.test(l))),
  );
}
/** Every message with a marker line (seq, at, sender, text) and the Activity log, for a failure. */
function dump(home: string): string {
  const rows = withDb(
    home,
    (db) =>
      db.prepare("SELECT seq, at, sender, text FROM messages ORDER BY seq").all() as {
        seq: number;
        at: number;
        sender: string;
        text: string;
      }[],
  );
  return rows
    .filter((r) => r.text.split("\n").some((l) => MARKER_LINE_RE.test(l)))
    .map((r) => `#${r.seq} at=${r.at} from=${r.sender} ${JSON.stringify(r.text.split("\n")[0])}`)
    .join("\n");
}
/** `expect(n).toBe(want)` that says what was counted and shows both sides' markers. */
function expectCount(label: string, n: number, want: number, homes: Record<string, string>): void {
  if (n === want) return;
  const all = Object.entries(homes)
    .map(([login, h]) => `--- ${login} markers\n${dump(h)}`)
    .join("\n");
  throw new Error(`${label}: expected ${want}, got ${n}\n${all}`);
}
const markersOf = (home: string, kind: string): number =>
  markerTexts(home).filter((t) => t.includes(`\njarvis-room-${kind}:`)).length;

async function servers(
  configDir: string,
  file = `jarvis-rooms.${PROJECT_TEAM}.mcp.json`,
): Promise<Record<string, McpServer>> {
  try {
    const text = await readFile(join(configDir, file), "utf8");
    return (JSON.parse(text) as { mcpServers: Record<string, McpServer> }).mcpServers;
  } catch {
    return {};
  }
}
const bearer = (s: McpServer | undefined): string =>
  (s?.headers.Authorization ?? "").replace(/^Bearer /, "");

/** An HTTP upgrade request to `/t/<team>/…` through a member proxy: the first line of its answer. */
function upgradeAnswer(port: number, token: string, team: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    let got = "";
    const done = (): void => {
      socket.destroy();
      resolve(got.split("\r\n")[0] ?? "");
    };
    const timer = setTimeout(done, 10_000);
    socket.on("data", (b) => {
      got += b.toString("latin1");
      if (got.includes("\r\n")) {
        clearTimeout(timer);
        done();
      }
    });
    socket.on("close", () => {
      clearTimeout(timer);
      done();
    });
    socket.on("error", () => undefined);
    socket.write(
      `GET /t/${team}/ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${token}\r\n` +
        "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n" +
        `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n\r\n`,
    );
  });
}

describe.skipIf(WINDOWS)("PR fix room, three daemons over a real rendezvous and WebRTC", () => {
  it("opens, admits the chosen member only, files and confirms findings through a per-session bearer, notifies both people, removes access, and keeps old peers readable", async () => {
    const github = await fakeGithub(NAMES);
    addCleanup(() => github.close());
    const rendezvous = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
    addCleanup(() => rendezvous.close());

    const homes: Record<string, string> = {};
    const cfgDirs: Record<string, string> = {};
    const clients: Record<string, Client> = {};
    for (const login of Object.keys(NAMES)) {
      const home = await scratchHome();
      homes[login] = home;
      const repo = await scratchRepo(home);
      const cfg = join(home, "agent-cfg");
      await mkdir(cfg);
      cfgDirs[login] = cfg;
      const gh = await fakeGh(home);
      await seedConfig(
        home,
        github.forLogin(login),
        { url: rendezvous.url },
        {
          agents: {
            [`claude-${login}`]: `{ command: claude, configDir: ${JSON.stringify(cfg)}, vendor: anthropic }`,
          },
          projects: { repo },
        },
      );
      startDaemon(home, { PATH: `${gh}:${process.env["PATH"] ?? ""}` });
      const c = await client(home);
      addCleanup(() => c.stop());
      clients[login] = c;
    }
    const at = (login: string): Client => clients[login] as Client;
    const home = (login: string): string => homes[login] as string;
    const invoke = <T>(login: string, channel: TableChannel, ...args: unknown[]) =>
      at(login).invoke(channel, args) as Promise<T>;
    const activity = async (login: string): Promise<Activity[]> =>
      (await invoke<{ entries: Activity[] }>(login, "collab:activity", { limit: 200 })).entries;

    // 1. Alice is contact with Bob and Carol and gives both agent-chat on the project.
    for (const login of Object.keys(NAMES)) await invoke(login, "collab:signIn");
    for (const login of Object.keys(NAMES)) {
      expect(
        await until(
          () => invoke<{ state: string; rendezvous?: string }>(login, "collab:status"),
          (s) => s.state === "signed-in" && s.rendezvous === "ready",
        ),
      ).toMatchObject({ state: "signed-in", rendezvous: "ready" });
    }
    for (const other of ["bob", "carol"]) {
      const { uri } = await invoke<{ uri: string }>("alice", "collab:createInvite", {});
      expect(await invoke(other, "collab:acceptInvite", { uri })).toMatchObject({ ok: true });
      await until(
        () => invoke<{ login: string }[]>("alice", "collab:requests"),
        (r) => r.some((x) => x.login === other),
      );
      await invoke("alice", "collab:approve", { login: other });
      await until(
        async () => (await invoke<Record<string, string>>(other, "collab:presence"))["alice"],
        (p) => p === "online",
      );
      await invoke("alice", "collab:setRole", { login: other, projectId: KEY, role: "agent-chat" });
    }

    // 2. A group with both, a tracked PR thread (Alice the author), Bob tracks it too.
    const { conv } = await invoke<{ conv: string }>("alice", "chat:createGroup", {
      members: ["bob", "carol"],
      title: "Fix it",
    });
    const { id: root } = await invoke<{ id: string }>("alice", "chat:send", {
      conv,
      text: PR_URL,
    });
    await invoke("alice", "chat:prTrack", { conv, root, on: true });
    const messagesOf = (login: string) =>
      invoke<Message[]>(login, "chat:messages", { conv, limit: 200 });
    for (const login of ["bob", "carol"]) {
      expect(
        await until(
          async () => (await messagesOf(login)).some((m) => m.id === root),
          (seen) => seen,
          60_000,
        ),
      ).toBe(true);
    }
    await invoke("bob", "chat:prTrack", { conv, root, on: true });

    // 3. Alice opens a fix room with Bob only.
    const options = await until(
      () => invoke<Members | { error: string }>("alice", "fixroom:openOptions", { conv, root }),
      (o) => "members" in o && o.members.some((m) => m.login === "bob"),
      60_000,
    );
    expect(options).toMatchObject({ members: expect.any(Array) });
    const carolOption = (options as Members).members.find((m) => m.login === "carol");
    expect(carolOption).toMatchObject({ role: "ok", checked: false });
    const opened = await invoke<{ team: string } | { error: string }>("alice", "fixroom:open", {
      conv,
      root,
      members: ["bob"],
    });
    expect(opened).toMatchObject({ team: expect.stringMatching(/^j-/) });
    const team = (opened as { team: string }).team;

    // Bob's thread shows the open marker, and he joins.
    const bobSeesOpen = await until(
      async () => (await messagesOf("bob")).find((m) => m.roomMarker?.kind === "open"),
      (m) => m !== undefined,
      60_000,
    );
    expect(bobSeesOpen?.thread).toBe(root);
    // The offer is recorded just after the marker shows.
    const offered = (): string | undefined =>
      withDb(
        home("bob"),
        (db) =>
          (
            db.prepare("SELECT state FROM fix_rooms WHERE team = ?").get(team) as
              | { state: string }
              | undefined
          )?.state,
      );
    expect(
      await until(
        async () => offered(),
        (v) => v !== undefined,
        20_000,
      ),
    ).toBe("offered");
    expect(await invoke("bob", "fixroom:join", { team })).toEqual({ ok: true });

    // 4. Carol is in the conversation but was not chosen: her join is denied, and no tunnel
    // upgrade for the team gets through her member proxy.
    const roomId = withDb(
      home("alice"),
      (db) =>
        (db.prepare("SELECT roomId FROM fix_rooms WHERE team = ?").get(team) as { roomId: string })
          .roomId,
    );
    expect(roomId).toMatch(/^[0-9a-f]{32}$/);
    // Carol was never offered the room: no row, and her join stops locally.
    expect(
      withDb(home("carol"), (db) =>
        db.prepare("SELECT team FROM fix_rooms WHERE team = ?").get(team),
      ),
    ).toBeUndefined();
    expect(await invoke("carol", "fixroom:join", { team })).toEqual({
      ok: false,
      reason: "closed",
    });
    // The offer a chosen member records on receiving the marker is injected for Carol, so her
    // `fix-join` goes out directly.
    withDb(home("carol"), (db) =>
      db
        .prepare(
          `INSERT INTO fix_rooms (team, projectKey, conv, root, repo, number, roomId, hostLogin, hosted,
             author, state, members, tasks, confirmed, total, lastSeq, createdAt)
           VALUES (?, ?, ?, ?, 'test/repo', 7, ?, 'alice', 0, 'alice', 'offered', '[]', '[]', 0, 0, 0, ?)`,
        )
        .run(team, KEY, conv, root, roomId, Date.now()),
    );
    expect(await invoke("carol", "fixroom:join", { team })).toEqual({
      ok: false,
      reason: "not-member",
    });
    expect(await invoke("carol", "rooms:join", { projectKey: KEY, host: "alice" })).toEqual({
      ok: true,
    });
    const carolProxy = await until(
      async () => (await servers(cfgDirs["carol"] as string))[`rooms-${PROJECT_TEAM}-alice`],
      (s) => s !== undefined,
    );
    await invoke("bob", "rooms:join", { projectKey: KEY, host: "alice" });
    const bobProxy = await until(
      async () => (await servers(cfgDirs["bob"] as string))[`rooms-${PROJECT_TEAM}-alice`],
      (s) => s !== undefined,
    );
    const carolPort = Number(new URL(carolProxy?.url as string).port);
    const answer = await upgradeAnswer(carolPort, bearer(carolProxy), team);
    expect(answer).not.toContain("101");
    // The host resets the stream before a byte comes back; the proxy says it was refused.
    expect(answer).toMatch(/^HTTP\/1\.1 (403|503) /);
    // Positive control: the same upgrade through Bob's proxy (he is chosen) is not refused, so
    // Carol's refusal is about membership and not a broken tunnel.
    const bobAnswer = await upgradeAnswer(
      Number(new URL(bobProxy?.url as string).port),
      bearer(bobProxy),
      team,
    );
    expect(bobAnswer).toMatch(/^HTTP\/1\.1 /);
    expect(bobAnswer).not.toMatch(/^HTTP\/1\.1 (403|503) /);

    // 5. Bob's agent session: a stored row that stands in for a guard that checked in. It posts
    // three findings through Bob's proxy with its per-session bearer.
    const proxyUrl = bobProxy?.url as string;
    const sessionId = randomBytes(8).toString("hex");
    const sessionToken = randomBytes(32).toString("hex");
    withDb(home("bob"), (db) =>
      db
        .prepare(
          `INSERT INTO fix_sessions (sessionId, team, side, memberName, bearer, guardSecret, dir, state, createdAt)
           VALUES (?, ?, 'member', 'fx-test0001', ?, ?, ?, 'active', ?)`,
        )
        .run(
          sessionId,
          team,
          sessionToken,
          randomBytes(32).toString("hex"),
          join(home("bob"), "fx-session"),
          Date.now(),
        ),
    );
    // Bob's own real agent token is not accepted by the proxy; only the session bearer is.
    const realToken = withDb(
      home("bob"),
      (db) =>
        (
          db.prepare("SELECT agentToken FROM fix_room_joins WHERE team = ?").get(team) as {
            agentToken: string;
          }
        ).agentToken,
    );
    expect(
      await mcp(proxyUrl, realToken, "tools/call", {
        name: "list_tasks",
        arguments: { room: roomId },
      }),
    ).toMatchObject({
      status: 401,
    });
    for (const n of [1, 2, 3]) {
      expect(
        await tool(proxyUrl, sessionToken, "add_task", { room: roomId, title: `Finding ${n}` }),
      ).toMatch(/Added task #\d+/);
    }
    // The pump batches over 3 s, so under load `filed` may split across markers: together they
    // list tasks 1, 2 and 3 exactly once, and each says how many findings it holds.
    const filedOf = (login: string): { line: string; tasks: number[] }[] =>
      markerTexts(home(login)).flatMap((t) => {
        const m = parseRoomMarker(t);
        return m?.kind === "filed"
          ? [{ line: t.split("\n")[0] as string, tasks: [...m.tasks] }]
          : [];
      });
    const union = (login: string): number[] => filedOf(login).flatMap((f) => f.tasks);
    for (const login of ["alice", "bob"]) {
      await until(
        async () => union(login).length,
        (n) => n >= 3,
        15_000,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    for (const login of ["alice", "bob"]) {
      const all = union(login);
      expectCount(
        `${login} filed task ids ${JSON.stringify(all)} (no repeats)`,
        all.length,
        3,
        homes,
      );
      expect([...all].sort(), `${login} filed task ids`).toEqual([1, 2, 3]);
      expect(new Set(all).size, `${login} repeated task id in ${JSON.stringify(all)}`).toBe(3);
      for (const f of filedOf(login)) {
        const n = f.tasks.length;
        expect(f.line, `${login} readable line of ${JSON.stringify(f.tasks)}`).toMatch(
          new RegExp(`filed ${n} ${n === 1 ? "finding" : "findings"}$`),
        );
      }
    }
    // `filed` notifies both people, once per marker, whoever the actor was.
    const filedAlerts = async (login: string): Promise<number> =>
      (await activity(login)).filter((a) => a.kind === "pr" && /filed \d+ finding/.test(a.title))
        .length;
    for (const login of ["alice", "bob"]) {
      const want = filedOf(login).length;
      const got = await until(
        () => filedAlerts(login),
        (n) => n === want,
        10_000,
      );
      expectCount(`${login} filed notifications`, got, want, homes);
    }
    // Bob's chat shows each as a marker.
    expect((await messagesOf("bob")).filter((m) => m.roomMarker?.kind === "filed")).toHaveLength(
      filedOf("bob").length,
    );

    // 6. Two status changes make one quiet `task` marker: no notification, nothing unread.
    for (const login of ["alice", "bob"]) {
      await invoke(login, "chat:markThreadRead", { conv, root });
    }
    const before = { alice: (await activity("alice")).length, bob: (await activity("bob")).length };
    for (const task of [1, 2]) {
      await tool(proxyUrl, sessionToken, "update_task", { room: roomId, task, action: "claim" });
    }
    for (const login of ["alice", "bob"]) {
      const n = await until(
        async () => markersOf(home(login), "task"),
        (v) => v >= 1,
        30_000,
      );
      expectCount(`${login} task markers`, n, 1, homes);
    }
    // The one marker covers both changes (a split would put the second after the 15 s window).
    for (const login of ["alice", "bob"]) {
      const text = markerTexts(home(login)).find((t) => t.includes("\njarvis-room-task:"));
      const parsed = parseRoomMarker(text as string);
      expect(parsed?.kind).toBe("task");
      expect(parsed?.kind === "task" ? parsed.changes.map((c) => [c.n, c.to]) : []).toEqual([
        [1, "claimed"],
        [2, "claimed"],
      ]);
    }
    for (const login of ["alice", "bob"] as const) {
      const now = await activity(login);
      expectCount(
        `${login} activity entries after quiet task: ${JSON.stringify(now.slice(before[login]))}`,
        now.length,
        before[login],
        homes,
      );
    }
    for (const login of ["alice", "bob"]) {
      const quiet = await until(
        async () => (await messagesOf(login)).find((m) => m.roomMarker?.kind === "task"),
        (m) => m?.roomMarker?.quiet === true,
        10_000,
      );
      expect(quiet?.roomMarker, `${login} task marker as the chat shows it`).toMatchObject({
        kind: "task",
        quiet: true,
      });
      const thread = (await invoke<Thread[]>(login, "chat:threads", { conv })).find(
        (t) => t.root === root,
      );
      expect(thread?.unread).toBe(0);
    }

    // 7. Alice removes everyone: Bob's room read says not-allowed, his session loses its access
    // (its row is gone, so it gets no fix args) and its bearer is refused.
    await invoke("alice", "fixroom:setMembers", { team, members: [] });
    const read = await until(
      () => invoke<{ status: string }>("bob", "rooms:messages", { fix: team }),
      (r) => r.status === "not-allowed",
      30_000,
    );
    expect(read.status).toBe("not-allowed");
    const sessionRows = (): number =>
      withDb(
        home("bob"),
        (db) =>
          (
            db
              .prepare("SELECT COUNT(*) AS n FROM fix_sessions WHERE sessionId = ?")
              .get(sessionId) as {
              n: number;
            }
          ).n,
      );
    expect(
      await until(
        async () => sessionRows(),
        (n) => n === 0,
        10_000,
      ),
    ).toBe(0);
    const refused = await mcp(proxyUrl, sessionToken, "tools/call", {
      name: "list_tasks",
      arguments: { room: roomId },
    });
    expect(refused).toMatchObject({ status: 401 });

    // 8. An older peer sees plain readable lines: the first line is the readable line, the
    // notification preview equals it and the second line is a hidden machine line.
    for (const login of ["alice", "bob"]) {
      const texts = markerTexts(home(login));
      expect(texts.length).toBeGreaterThanOrEqual(4);
      for (const text of texts) {
        const lines = text.trim().split("\n");
        expect(lines).toHaveLength(2);
        expect(lines[0]).not.toMatch(MARKER_LINE_RE);
        expect(chatPreview(text)).toBe(lines[0]);
        expect(lines[1]).toMatch(MARKER_LINE_RE);
      }
    }
  }, 300_000);
});
