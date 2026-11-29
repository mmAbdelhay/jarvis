import { execFileSync } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startNodeRendezvous } from "@jarvis/rendezvous/node";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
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

// B4 end to end: live co-editing between two real daemons (scratch HOMEs), a fake GitHub, an
// in-process rendezvous and real WebRTC over loopback. Alice shares, Bob joins. The editors are
// plain Yjs clients speaking the jarvis-coedit extension's protocol over each daemon's real
// loopback editor socket (R-B4: no code-server, no Electron). Needs `pnpm build`.

afterEach(runCleanups);

const NAMES = { alice: "Alice", bob: "Bob" };
const KEY = "github.com/test/repo";
const ORIGINAL = "hello\n";

type Status = {
  owned: {
    sid: string;
    participants: { login: string; state: string }[];
    conflicts: string[];
  }[];
  joined: { sid: string; owner: string; ready: boolean }[];
  invitations: { sid: string; owner: string }[];
};

async function scratchRepo(home: string, files: Record<string, string>): Promise<string> {
  const repo = join(home, "repo");
  await mkdir(join(repo, "src"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-q");
  git("remote", "add", "origin", `https://${KEY}.git`);
  for (const [rel, text] of Object.entries(files)) await writeFile(join(repo, rel), text);
  return repo;
}

type Editor = {
  frames: { t: string; sid?: string; doc?: string }[];
  /** Subscribes to one shared file: a fresh Y.Doc synced from the daemon. */
  open(sid: string, doc: string): Y.Doc;
  /** Sends a raw frame (for the refusal checks). */
  raw(frame: unknown): void;
  close(): void;
};

/** One simulated jarvis-coedit extension: endpoint.json, hello, then Yjs over `sv`/`up`. */
async function editor(home: string): Promise<Editor> {
  const file = join(
    home,
    ".config/jarvis/code-server/user-data/User/globalStorage/jarvis.jarvis-coedit/endpoint.json",
  );
  const endpoint = await until(
    () =>
      readFile(file, "utf8").then(
        (t) => JSON.parse(t) as { port: number; secret: string },
        () => undefined,
      ),
    (e) => e !== undefined,
  );
  if (endpoint === undefined) throw new Error("no endpoint.json");
  const ws = new WebSocket(`ws://127.0.0.1:${endpoint.port}`);
  const frames: Editor["frames"] = [];
  const docs = new Map<string, Y.Doc>();
  const REMOTE = Symbol("remote");
  ws.addEventListener("message", (e) => {
    const f = JSON.parse(String(e.data)) as { t: string; sid?: string; doc?: string; d?: string };
    frames.push(f);
    if (f.t === "up" && f.d !== undefined) {
      const d = docs.get(`${f.sid}\0${f.doc}`);
      if (d !== undefined) Y.applyUpdate(d, new Uint8Array(Buffer.from(f.d, "base64")), REMOTE);
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("editor socket failed")), { once: true });
  });
  ws.send(JSON.stringify({ t: "hello", secret: endpoint.secret }));
  await until(
    async () => frames[0]?.t,
    (t) => t === "ready",
    10_000,
  );
  if (frames[0]?.t !== "ready") throw new Error("editor socket never got ready");
  const send = (frame: unknown) => ws.send(JSON.stringify(frame));
  addCleanup(() => ws.close());
  return {
    frames,
    open(sid, doc) {
      const d = new Y.Doc();
      docs.set(`${sid}\0${doc}`, d);
      d.on("update", (u: Uint8Array, origin: unknown) => {
        if (origin !== REMOTE) send({ t: "up", sid, doc, d: Buffer.from(u).toString("base64") });
      });
      send({ t: "sv", sid, doc, d: Buffer.from(Y.encodeStateVector(d)).toString("base64") });
      return d;
    },
    raw: send,
    close: () => ws.close(),
  };
}

const text = (d: Y.Doc): string => d.getText("t").toString();

describe.skipIf(WINDOWS)("live co-editing B4, daemons over a real rendezvous and WebRTC", () => {
  it("converges concurrent edits onto the owner's disk, refuses traversal, kicks on a role drop, and ends", async () => {
    const github = await fakeGithub(NAMES);
    addCleanup(() => github.close());
    const rendezvous = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
    addCleanup(() => rendezvous.close());

    const homes: Record<string, string> = {};
    const repos: Record<string, string> = {};
    const clients: Record<string, Client> = {};
    for (const login of Object.keys(NAMES)) {
      const home = await scratchHome();
      homes[login] = home;
      // Bob's checkout differs on purpose: a participant edits the owner's text, never its own.
      repos[login] = await scratchRepo(home, {
        "src/a.ts": login === "alice" ? ORIGINAL : "bob's own copy\n",
        "b.md": "# notes\n",
      });
      await seedConfig(
        home,
        github.forLogin(login),
        { url: rendezvous.url },
        {
          projects: { repo: repos[login] as string },
        },
      );
      startDaemon(home);
      const c = await client(home);
      addCleanup(() => c.stop());
      clients[login] = c;
    }
    const aliceRepo = repos["alice"] as string;
    const bobRepo = repos["bob"] as string;
    await writeFile(join(homes["alice"] as string, "outside.txt"), "secret\n");
    await symlink(join(homes["alice"] as string, "outside.txt"), join(aliceRepo, "link.ts"));
    const invoke = <T>(login: string, channel: TableChannel, ...args: unknown[]) =>
      (clients[login] as Client).invoke(channel, args) as Promise<T>;
    const status = (login: string) => invoke<Status>(login, "coedit:status");

    // 1. Contacts; Alice gives Bob live-edit on the project key.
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
    await until(
      () => invoke<{ login: string; state: string }[]>("bob", "collab:contacts"),
      (cs) => cs.some((c) => c.login === "alice" && c.state === "active"),
    );
    await until(
      async () => (await invoke<Record<string, string>>("bob", "collab:presence"))["alice"],
      (p) => p === "online",
    );
    await invoke("alice", "collab:setRole", { login: "bob", projectId: KEY, role: "live-edit" });
    // R-B4-5: Bob takes invitations from an active contact with at least chat on that project.
    await invoke("bob", "collab:setRole", { login: "alice", projectId: KEY, role: "chat" });

    // 2. Traversal is refused at start: a path out of the project, and a symlink out of it.
    expect(
      await invoke("alice", "coedit:start", { project: "repo", files: ["../outside.txt"] }),
    ).toMatchObject({ ok: false, reason: "file-refused" });
    expect(
      await invoke("alice", "coedit:start", { project: "repo", files: ["link.ts"] }),
    ).toMatchObject({ ok: false, reason: "file-refused" });
    expect((await status("alice")).owned).toEqual([]);

    // 3. Alice shares two files and invites Bob; Bob joins.
    const started = await invoke<{ ok: boolean; sid: string }>("alice", "coedit:start", {
      project: "repo",
      files: ["src/a.ts", "b.md"],
    });
    expect(started.ok).toBe(true);
    const sid = started.sid;
    expect(await invoke("alice", "coedit:invite", { sid, login: "bob" })).toEqual({ ok: true });
    await until(
      () => status("bob"),
      (s) => s.invitations.some((i) => i.sid === sid && i.owner === "alice"),
      20_000,
    );
    expect(await invoke("bob", "coedit:join", { sid })).toEqual({ ok: true });
    const bobJoined = await until(
      () => status("bob"),
      (s) => s.joined.some((j) => j.sid === sid && j.ready),
      20_000,
    );
    expect(bobJoined.joined).toEqual([
      expect.objectContaining({ sid, owner: "alice", ready: true }),
    ]);
    expect((await status("alice")).owned[0]?.participants).toEqual([
      expect.objectContaining({ login: "bob", state: "joined" }),
    ]);

    // 4. Both editors open src/a.ts: both see the owner's text, not Bob's own checkout.
    const aliceEd = await editor(homes["alice"] as string);
    const bobEd = await editor(homes["bob"] as string);
    const aDoc = aliceEd.open(sid, "src/a.ts");
    const bDoc = bobEd.open(sid, "src/a.ts");
    await until(
      async () => [text(aDoc), text(bDoc)],
      ([a, b]) => a === ORIGINAL && b === ORIGINAL,
      20_000,
    );
    expect([text(aDoc), text(bDoc)]).toEqual([ORIGINAL, ORIGINAL]);

    // 5. Concurrent edits on both sides converge, and land on Alice's disk only.
    aDoc.getText("t").insert(0, "A-");
    bDoc.getText("t").insert(ORIGINAL.length, "-B");
    const want = `A-${ORIGINAL}-B`;
    await until(
      async () => [text(aDoc), text(bDoc)],
      ([a, b]) => a === want && b === want,
      20_000,
    );
    expect([text(aDoc), text(bDoc)]).toEqual([want, want]);
    expect(
      await until(
        () => readFile(join(aliceRepo, "src/a.ts"), "utf8"),
        (t) => t === want,
        10_000,
      ),
    ).toBe(want);
    expect(await readFile(join(bobRepo, "src/a.ts"), "utf8")).toBe("bob's own copy\n");

    // 6. An editor asking for a path outside the shared set (or out of the project) gets nothing.
    const before = aliceEd.frames.length;
    aliceEd.raw({ t: "sv", sid, doc: "../outside.txt", d: "AA==" });
    aliceEd.raw({ t: "sv", sid, doc: "link.ts", d: "AA==" });
    bobEd.raw({ t: "sv", sid, doc: "../outside.txt", d: "AA==" });
    await new Promise((r) => setTimeout(r, 1_000));
    expect(aliceEd.frames.slice(before).filter((f) => f.t === "up")).toEqual([]);
    expect(bobEd.frames.some((f) => f.t === "up" && f.doc !== "src/a.ts")).toBe(false);

    // 7. Alice drops Bob's role: Bob is out of the session, his editor told it ended, and his
    // later edits never reach Alice.
    await invoke("alice", "collab:setRole", { login: "bob", projectId: KEY, role: null });
    await until(
      () => status("bob"),
      (s) => s.joined.length === 0,
      20_000,
    );
    expect((await status("bob")).joined).toEqual([]);
    expect(
      await until(
        async () => (await status("alice")).owned[0]?.participants ?? [],
        (p) => p.length === 0,
        10_000,
      ),
    ).toEqual([]);
    await until(
      async () => bobEd.frames.some((f) => f.t === "end" && f.sid === sid),
      (b) => b,
      10_000,
    );
    expect(bobEd.frames.some((f) => f.t === "end" && f.sid === sid)).toBe(true);
    bDoc.getText("t").insert(0, "late-");
    await new Promise((r) => setTimeout(r, 1_500));
    expect(text(aDoc)).toBe(want);
    expect(await readFile(join(aliceRepo, "src/a.ts"), "utf8")).toBe(want);

    // 8. Alice ends: her editor is told, the session is gone, the file keeps the last text.
    aDoc.getText("t").insert(0, "//");
    await until(
      () => readFile(join(aliceRepo, "src/a.ts"), "utf8"),
      (t) => t === `//${want}`,
      10_000,
    );
    expect(await invoke("alice", "coedit:end", { sid })).toEqual({ ok: true });
    expect((await status("alice")).owned).toEqual([]);
    await until(
      async () => aliceEd.frames.some((f) => f.t === "end" && f.sid === sid),
      (b) => b,
      10_000,
    );
    expect(aliceEd.frames.some((f) => f.t === "end" && f.sid === sid)).toBe(true);
    expect(await readFile(join(aliceRepo, "src/a.ts"), "utf8")).toBe(`//${want}`);
  }, 180_000);
});
