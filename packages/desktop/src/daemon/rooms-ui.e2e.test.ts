import { execFile } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { projectKeyFromRemote } from "@jarvis/core";
import { startNodeRendezvous } from "@jarvis/rendezvous/node";
import { createRoomsApi } from "../core/rooms-api.js";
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

// A2 end to end: the Rooms UI channels between two real daemons (scratch HOMEs), a fake GitHub,
// an in-process rendezvous and real WebRTC over loopback. Needs `pnpm build` first.

afterEach(runCleanups);

const run = promisify(execFile);
const NAMES = { alice: "Alice", bob: "Bob" };
const ORIGIN = "https://github.com/acme-org/acme.git";
const KEY = projectKeyFromRemote(ORIGIN) as string;

type Status = { state: string; rendezvous?: string };
type Contact = { login: string; state: string };
type Message = { seq: number; from: string; text: string };
type MessagesResult = { messages: Message[]; stale: boolean; status: string };
type ListEntry = {
  key: string;
  remote: { host: string; status: string; rooms?: { id: string; title: string }[] }[];
};

/** The partyline MCP endpoint inside a daemon this test started: its loopback TCP listener that
 *  answers an MCP call. Only for the test's own child process. */
async function partylineUrl(pid: number, token: string, roomId: string): Promise<string> {
  const { stdout } = await run("lsof", [
    "-a",
    "-p",
    String(pid),
    "-iTCP",
    "-sTCP:LISTEN",
    "-nP",
    "-Fn",
  ]);
  const api = createRoomsApi({ timeoutMs: 3000 });
  for (const line of stdout.split("\n")) {
    const port = /^n127\.0\.0\.1:(\d+)$/.exec(line)?.[1];
    if (port === undefined) continue;
    const url = `http://127.0.0.1:${port}/mcp`;
    if ((await api.tasks(url, token, roomId)).kind === "ok") return url;
  }
  throw new Error("no partyline listener found");
}

/** A's own person-member token, read from its scratch collab.db. */
function hostUserToken(home: string): string {
  const db = new DatabaseSync(join(home, ".config", "jarvis", "collab.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT token FROM partyline_members WHERE name = 'host.user'").get() as
      | { token: string }
      | undefined;
    if (row === undefined) throw new Error("no host.user member");
    return row.token;
  } finally {
    db.close();
  }
}

describe.skipIf(WINDOWS)("rooms UI A2, two daemons over a real rendezvous and WebRTC", () => {
  it("creates, joins, posts, reads, lists tasks, and serves stale history when the host stops", async () => {
    const github = await fakeGithub(NAMES);
    addCleanup(() => github.close());
    const rendezvous = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
    addCleanup(() => rendezvous.close());

    const homes: Record<string, string> = {};
    const clients: Record<string, Client> = {};
    const daemons: Record<string, Daemon> = {};
    for (const login of Object.keys(NAMES)) {
      const home = await scratchHome();
      homes[login] = home;
      // The project is the scratch HOME itself; both sides share one git origin, so one key.
      await run("git", ["init", "-q", home]);
      await run("git", ["-C", home, "remote", "add", "origin", ORIGIN]);
      await seedConfig(home, github.forLogin(login), { url: rendezvous.url });
      daemons[login] = startDaemon(home);
      const c = await client(home);
      addCleanup(() => c.stop());
      clients[login] = c;
    }
    const at = (login: string): Client => clients[login] as Client;
    const stateOf = async (login: string, other: string): Promise<string | undefined> =>
      ((await at(login).invoke("collab:contacts", [])) as Contact[]).find((c) => c.login === other)
        ?.state;

    // Sign in, connect alice and bob, and let bob into alice's rooms on the project.
    for (const login of Object.keys(NAMES)) await at(login).invoke("collab:signIn", []);
    for (const login of Object.keys(NAMES)) {
      await until(
        () => at(login).invoke("collab:status", []) as Promise<Status>,
        (s) => s.state === "signed-in" && s.rendezvous === "ready",
      );
    }
    const { uri } = (await at("alice").invoke("collab:createInvite", [{}])) as { uri: string };
    expect(await at("bob").invoke("collab:acceptInvite", [{ uri }])).toMatchObject({ ok: true });
    await until(
      async () => (await at("alice").invoke("collab:requests", [])) as { login: string }[],
      (r) => r.some((x) => x.login === "bob"),
    );
    await at("alice").invoke("collab:approve", [{ login: "bob" }]);
    expect(
      await until(
        () => stateOf("bob", "alice"),
        (s) => s === "active",
      ),
    ).toBe("active");
    await at("alice").invoke("collab:setRole", [
      { login: "bob", projectId: KEY, role: "agent-chat" },
    ]);

    // 1. A creates a room.
    const { roomId } = (await at("alice").invoke("rooms:create", [
      { projectKey: KEY, title: "Design review" },
    ])) as { roomId: string };
    expect(roomId).toMatch(/^[0-9a-f]{32}$/);

    // 2. B joins, and its list learns A's room through room-list / room-rooms.
    const joined = await until(
      () =>
        at("bob").invoke("rooms:join", [{ projectKey: KEY, host: "alice" }]) as Promise<{
          ok: boolean;
        }>,
      (o) => o.ok,
      60_000,
    );
    expect(joined).toEqual({ ok: true });
    const list = await until(
      () => at("bob").invoke("rooms:list", []) as Promise<{ rooms: ListEntry[] }>,
      (l) =>
        l.rooms
          .find((e) => e.key === KEY)
          ?.remote.find((g) => g.host === "alice")
          ?.rooms?.some((r) => r.id === roomId) === true,
      30_000,
    );
    const group = list.rooms.find((e) => e.key === KEY)?.remote.find((g) => g.host === "alice");
    expect(group?.rooms?.find((r) => r.id === roomId)?.title).toBe("Design review");

    // 3. B posts as the person (bob-user), never as its agent.
    const posted = (await at("bob").invoke("rooms:post", [
      { projectKey: KEY, host: "alice", roomId, text: "hello from bob" },
    ])) as { seq: number };
    expect(posted.seq).toBeGreaterThan(0);

    // 4. A sees it.
    const seen = await until(
      () =>
        at("alice").invoke("rooms:messages", [
          { projectKey: KEY, roomId },
        ]) as Promise<MessagesResult>,
      (r) => r.messages.some((m) => m.text === "hello from bob"),
    );
    expect(seen.messages.find((m) => m.text === "hello from bob")?.from).toBe("bob-user");

    // 5. A task added over MCP shows in rooms:tasks, on both sides.
    const token = hostUserToken(homes["alice"] as string);
    const url = await partylineUrl(daemons["alice"]?.child.pid as number, token, roomId);
    const added = await createRoomsApi().addTask(url, token, roomId, "Write the release notes");
    expect(added.kind).toBe("ok");
    const tasksA = (await at("alice").invoke("rooms:tasks", [{ projectKey: KEY, roomId }])) as {
      tasks: { title: string }[];
    };
    expect(tasksA.tasks.map((t) => t.title)).toContain("Write the release notes");
    const tasksB = (await at("bob").invoke("rooms:tasks", [
      { projectKey: KEY, host: "alice", roomId },
    ])) as { tasks: { title: string }[]; stale: boolean };
    expect(tasksB.stale).toBe(false);
    expect(tasksB.tasks.map((t) => t.title)).toContain("Write the release notes");

    // B reads (and so caches) the room while A is up.
    const live = (await at("bob").invoke("rooms:messages", [
      { projectKey: KEY, host: "alice", roomId },
    ])) as MessagesResult;
    expect(live.stale).toBe(false);
    expect(live.messages.some((m) => m.text === "hello from bob")).toBe(true);

    // 6. A stops: B's read is served stale from its cache, and a post fails without queueing.
    await at("alice").stop();
    await daemons["alice"]?.stop();
    const stale = await until(
      () =>
        at("bob").invoke("rooms:messages", [
          { projectKey: KEY, host: "alice", roomId },
        ]) as Promise<MessagesResult>,
      (r) => r.stale,
      60_000,
    );
    expect(stale.stale).toBe(true);
    expect(stale.messages.some((m) => m.text === "hello from bob")).toBe(true);
    await expect(
      at("bob").invoke("rooms:post", [{ projectKey: KEY, host: "alice", roomId, text: "anyone?" }]),
    ).rejects.toThrow();
  }, 240_000);
});
