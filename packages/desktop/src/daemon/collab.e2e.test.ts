import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { connectSocketCoreClient } from "../core/socket-core-client.js";
import { readBuildId } from "./build-id.js";
import { connectControl } from "./control/client.js";
import { nodeControlDeps } from "./control/deps.js";
import { runDirectoryFor } from "./control/endpoint.js";

// C0a end to end: two real daemons, a fake GitHub in this process.
// The real thing, end to end: `node dist/src/daemon-main.js run` under a
// scratch HOME (so ~/.config/jarvis is scratch, never the user's), reached
// through the socket CoreClient the app will use. Needs `pnpm build` first,
// like the other dist tests.

const WINDOWS = process.platform === "win32";
const DIST_SRC = fileURLToPath(new URL("../../dist/src/", import.meta.url));
const SCRIPT = join(DIST_SRC, "daemon-main.js");

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function scratchHome(): Promise<string> {
  // Short: the socket path under it is capped near 104 bytes on macOS.
  const home = await mkdtemp(join(WINDOWS ? tmpdir() : "/tmp", "jd-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  return home;
}

function startDaemon(
  home: string,
  env: NodeJS.ProcessEnv = {},
): { child: ChildProcess; exited: Promise<number | null> } {
  const child = spawn(process.execPath, [SCRIPT, "run"], {
    env: { ...process.env, HOME: home, USERPROFILE: home, ...env },
    stdio: "ignore",
  });
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => resolve(code)),
  );
  // Stopped, and waited for, before its scratch HOME is removed: a live
  // shell still writing there would make the removal fail.
  cleanups.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    await exited;
    clearTimeout(timer);
  });
  return { child, exited };
}

function client(home: string) {
  const platform = process.platform;
  const runDirectory = runDirectoryFor({ platform, home });
  const build = readBuildId(join(DIST_SRC, "..", "build-stamp.json"));
  return connectSocketCoreClient({
    connect: () => connectControl({ platform, runDirectory, build, deps: nodeControlDeps() }),
    now: Date.now,
    timers: {
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
      setInterval: (callback, ms) => setInterval(callback, ms),
      clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
    },
    log: () => {},
    // The core takes a moment to start; the socket is up before it is, and
    // requests wait for it.
    initialTimeoutMs: 30_000,
  });
}

// A fake GitHub: device flow, profile, and signing keys, enough for C0a.
type Fake = {
  base: string;
  deleteKeys(login: string): void;
  restoreKeys(login: string): void;
  close(): Promise<void>;
};

async function fakeGithub(): Promise<Fake> {
  const keys = new Map<string, string[]>();
  const removed = new Map<string, string[]>();
  const tokenCalls = new Map<string, number>();
  const users: Record<string, { login: string; name: string }> = {
    "tok-Alice-Dev": { login: "Alice-Dev", name: "Alice" },
    "tok-bob": { login: "bob", name: "Bob" },
  };
  let deviceCount = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      const raw = Buffer.concat(chunks).toString("utf8");
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      const user = users[bearer];
      if (req.method === "POST" && url.pathname === "/login/device/code") {
        // Device code encodes who signs in: Alice first, then bob.
        const login = deviceCount++ === 0 ? "Alice-Dev" : "bob";
        return send(200, {
          device_code: `dc-${login}`,
          user_code: "ABCD-1234",
          verification_uri: "http://127.0.0.1/device",
          interval: 1,
          expires_in: 900,
        });
      }
      if (req.method === "POST" && url.pathname === "/login/oauth/access_token") {
        const device = new URLSearchParams(raw).get("device_code") ?? "";
        const n = (tokenCalls.get(device) ?? 0) + 1;
        tokenCalls.set(device, n);
        if (n === 1) return send(200, { error: "authorization_pending" });
        return send(200, { access_token: `tok-${device.slice(3)}` });
      }
      if (req.method === "GET" && url.pathname === "/user") {
        if (!user) return send(401, { message: "Bad credentials" });
        return send(200, { ...user, avatar_url: "http://127.0.0.1/a.png" });
      }
      if (req.method === "POST" && url.pathname === "/user/ssh_signing_keys") {
        if (!user) return send(401, { message: "Bad credentials" });
        const { key } = JSON.parse(raw) as { key: string };
        const mine = keys.get(user.login.toLowerCase()) ?? [];
        mine.push(key);
        keys.set(user.login.toLowerCase(), mine);
        return send(201, { id: mine.length, key });
      }
      const list = /^\/users\/([^/]+)\/ssh_signing_keys$/.exec(url.pathname);
      if (req.method === "GET" && list) {
        const login = decodeURIComponent(list[1] as string).toLowerCase();
        return send(
          200,
          (keys.get(login) ?? []).map((key, id) => ({ id, key })),
        );
      }
      send(404, { message: "Not Found" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    base: `http://127.0.0.1:${port}`,
    deleteKeys: (login) => {
      const id = login.toLowerCase();
      removed.set(id, keys.get(id) ?? []);
      keys.delete(id);
    },
    restoreKeys: (login) => {
      const id = login.toLowerCase();
      keys.set(id, removed.get(id) ?? []);
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function seedConfig(home: string, base: string): Promise<void> {
  const dir = join(home, ".config", "jarvis");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "jarvis.yaml"),
    [
      "agents:",
      "  claude-main: { command: claude-main, model: opus, default: true }",
      "routing:",
      "  - match: { project: acme }",
      "    agent: claude-main",
      "projects:",
      `  acme: ${JSON.stringify(home)}`,
      "brain: { systemPrompt: You are Jarvis., cwd: /tmp }",
      "collab:",
      "  githubClientId: test-client",
      `  githubApiBase: ${base}`,
      `  githubLoginBase: ${base}/login`,
      "",
    ].join("\n"),
  );
}

type Status = { state: string; login?: string; keyPublished?: boolean; userCode?: string };

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean): Promise<T> {
  const deadline = Date.now() + 30_000;
  let last = await read();
  while (!done(last) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    last = await read();
  }
  return last;
}

describe.skipIf(WINDOWS)("collaboration C0a, two daemons and a fake GitHub", () => {
  it("signs in, invites, previews, accepts, persists, and signs out", async () => {
    const github = await fakeGithub();
    cleanups.push(() => github.close());
    const homeA = await scratchHome();
    const homeB = await scratchHome();
    await seedConfig(homeA, github.base);
    await seedConfig(homeB, github.base);

    startDaemon(homeA);
    const a = await client(homeA);
    cleanups.push(() => a.stop());
    const b0 = startDaemon(homeB);
    let b = await client(homeB);
    cleanups.push(() => b.stop());
    const status = (c: typeof a) => c.invoke("collab:status", []) as Promise<Status>;

    // 1. Alice signs in.
    expect(await status(a)).toMatchObject({ state: "signed-out" });
    const started = (await a.invoke("collab:signIn", [])) as Status;
    expect(started).toMatchObject({ state: "signing-in", userCode: "ABCD-1234" });
    const signedA = await until(
      () => status(a),
      (s) => s.state === "signed-in",
    );
    expect(signedA).toMatchObject({ state: "signed-in", login: "Alice-Dev", keyPublished: true });
    const collabA = join(homeA, ".config", "jarvis", "collab");
    expect((await stat(join(collabA, "github-token.json"))).mode & 0o777).toBe(0o600);
    expect((await stat(join(collabA, "device-key.pem"))).mode & 0o777).toBe(0o600);

    // 2. Bob signs in.
    await b.invoke("collab:signIn", []);
    const signedB = await until(
      () => status(b),
      (s) => s.state === "signed-in",
    );
    expect(signedB).toMatchObject({ login: "bob", keyPublished: true });

    // 3. Alice's invite.
    const invite = (await a.invoke("collab:createInvite", [{}])) as { uri: string };
    expect(invite.uri.startsWith("jarvis://invite#")).toBe(true);

    // 4-5. Bob previews it; a truncated link is malformed; Alice's own is "self".
    expect(await b.invoke("collab:previewInvite", [{ uri: invite.uri }])).toMatchObject({
      ok: true,
      displayLogin: "Alice-Dev",
      login: "alice-dev",
    });
    expect(
      await b.invoke("collab:previewInvite", [{ uri: invite.uri.slice(0, -5) }]),
    ).toMatchObject({ ok: false, reason: "malformed" });
    expect(await a.invoke("collab:previewInvite", [{ uri: invite.uri }])).toMatchObject({
      ok: false,
      reason: "self",
    });

    // 7. Alice's key disappears from GitHub: a fresh preview says unknown-key
    // (before Bob is her contact, which is checked first); then it returns.
    github.deleteKeys("Alice-Dev");
    expect(await b.invoke("collab:previewInvite", [{ uri: invite.uri }])).toMatchObject({
      ok: false,
      reason: "unknown-key",
    });
    github.restoreKeys("Alice-Dev");

    // 6. Bob accepts; the contact survives a daemon restart.
    expect(await b.invoke("collab:acceptInvite", [{ uri: invite.uri }])).toMatchObject({
      ok: true,
      contact: { login: "alice-dev", state: "pending-outgoing" },
    });
    const contacts = (await b.invoke("collab:contacts", [])) as Array<{ login: string }>;
    expect(contacts.map((c) => c.login)).toContain("alice-dev");

    await b.stop();
    b0.child.kill("SIGTERM");
    await b0.exited;
    startDaemon(homeB);
    b = await client(homeB);
    cleanups.push(() => b.stop());
    const after = (await b.invoke("collab:contacts", [])) as Array<{ login: string }>;
    expect(after.map((c) => c.login)).toContain("alice-dev");
    expect(await status(b)).toMatchObject({ state: "signed-in", login: "bob" });

    // 8. Sign out removes the token and keeps the device key.
    await a.invoke("collab:signOut", []);
    expect(existsSync(join(collabA, "github-token.json"))).toBe(false);
    expect(existsSync(join(collabA, "device-key.pem"))).toBe(true);
    expect(await status(a)).toMatchObject({ state: "signed-out" });
  }, 120_000);
});
