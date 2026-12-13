// Test-only helpers shared by the collab e2e files (collab.e2e.test.ts,
// collab-peer.e2e.test.ts, rooms.e2e.test.ts and work.e2e.test.ts). Not shipped: electron-builder.yml excludes
// `*-e2e-support.js*` from the packaged app, like it does the test files.
//
// Everything here runs real `node dist/src/daemon-main.js run` daemons under a
// scratch HOME (so ~/.config/jarvis is scratch, never the user's), reached
// through the socket CoreClient the app uses. Never Electron, never the real
// config dir. Needs `pnpm build` first.
import { type ChildProcess, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { writeFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { connectSocketCoreClient } from "../core/socket-core-client.js";
import { readBuildId } from "./build-id.js";
import { connectControl } from "./control/client.js";
import { nodeControlDeps } from "./control/deps.js";
import { runDirectoryFor } from "./control/endpoint.js";

export const WINDOWS = process.platform === "win32";
const DIST_SRC = fileURLToPath(new URL("../../dist/src/", import.meta.url));
const SCRIPT = join(DIST_SRC, "daemon-main.js");

const cleanups: Array<() => Promise<void> | void> = [];
export function addCleanup(fn: () => Promise<void> | void): void {
  cleanups.push(fn);
}
/** Call from afterEach. Runs in reverse order of registration. */
export async function runCleanups(): Promise<void> {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}

export async function scratchHome(): Promise<string> {
  // Short: the socket path under it is capped near 104 bytes on macOS.
  const home = await mkdtemp(join(WINDOWS ? tmpdir() : "/tmp", "jd-"));
  addCleanup(() => rm(home, { recursive: true, force: true }));
  return home;
}

export type Daemon = { child: ChildProcess; exited: Promise<number | null>; stop(): Promise<void> };

/** Starts a daemon this test owns. `stop()` SIGTERMs it, then SIGKILLs after 10 s. */
export function startDaemon(home: string, env: NodeJS.ProcessEnv = {}): Daemon {
  const child = spawn(process.execPath, [SCRIPT, "run"], {
    env: { ...process.env, HOME: home, USERPROFILE: home, ...env },
    stdio: "ignore",
  });
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => resolve(code)),
  );
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    await exited;
    clearTimeout(timer);
    // JARVIS_E2E_LOG_DIR=<dir> keeps each daemon's log for debugging a failure.
    const logDir = process.env["JARVIS_E2E_LOG_DIR"];
    if (logDir) {
      await copyFile(
        join(home, ".config", "jarvis", "logs", "jarvisd.log"),
        join(logDir, `${home.split("/").pop()}-${Date.now()}.log`),
      ).catch(() => undefined);
    }
  };
  // Stopped, and waited for, before its scratch HOME is removed: a live
  // shell still writing there would make the removal fail.
  addCleanup(stop);
  return { child, exited, stop };
}

export function client(home: string) {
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
export type Client = Awaited<ReturnType<typeof client>>;

/** A small solid-colour square PNG whose colour comes from the login: a stand-in profile photo. */
export function avatarPng(login: string, size = 64): Buffer {
  let h = 0;
  for (const ch of login) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const rgb = [64 + (h & 0x7f), 64 + ((h >> 8) & 0x7f), 64 + ((h >> 16) & 0x7f)];
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) {
    row[1 + x * 3] = rgb[0] as number;
    row[2 + x * 3] = rgb[1] as number;
    row[3 + x * 3] = rgb[2] as number;
  }
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A fake GitHub: device flow, profile, signing keys, and (beta 2, "Connect from GitHub")
 *  followers/following and public gists. Each daemon gets its own URL prefix (`forLogin`), and
 *  that prefix, not call order, decides who the device flow signs in as. */
export type FakeGithub = {
  /** githubApiBase / githubLoginBase for the daemon that signs in as `login`. */
  forLogin(login: string): { apiBase: string; loginBase: string };
  deleteKeys(login: string): void;
  restoreKeys(login: string): void;
  /** `a` follows `b` on GitHub. */
  follow(a: string, b: string): void;
  /** Every scope string a login's device flows asked for, in order. */
  scopesAsked(login: string): string[];
  /** A login's public gists: id to file contents. */
  gistsOf(login: string): Record<string, Record<string, string>>;
  close(): Promise<void>;
};

/** `port` 0 (the default) picks a free one; the sim world pins it so a restart keeps the URLs. */
export async function fakeGithub(
  users: Record<string, string>,
  port = 0,
  /** A JSON file that keeps the signing keys across a restart (the sim world): without them a
   *  contact can no longer verify a peer that signed in before the restart. */
  keysFile?: string,
): Promise<FakeGithub> {
  const keys = new Map<string, string[]>();
  if (keysFile !== undefined) {
    try {
      const saved = JSON.parse(await readFile(keysFile, "utf8")) as Record<string, string[]>;
      for (const [login, list] of Object.entries(saved)) keys.set(login, list);
    } catch {
      // No file yet.
    }
  }
  const saveKeys = (): void => {
    if (keysFile !== undefined) {
      writeFileSync(keysFile, JSON.stringify(Object.fromEntries(keys)));
    }
  };
  const removed = new Map<string, string[]>();
  const tokenCalls = new Map<string, number>();
  /** "a>b": a follows b (lowercase). */
  const edges = new Set<string>();
  const asked = new Map<string, string[]>();
  /** The scopes each login's token holds (a later grant widens them, as GitHub does). */
  const granted = new Map<string, Set<string>>();
  const gists = new Map<string, { owner: string; files: Record<string, string> }>();
  let gistSeq = 0;
  const nameOf = (login: string): string | undefined => users[login];
  // Set once the server listens; the handlers only run after that.
  let base = "http://127.0.0.1";
  const avatarUrlOf = (login: string): string => `${base}/avatar/${encodeURIComponent(login)}.png`;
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
      // /as/<login>/... : which test daemon is calling.
      let path = url.pathname;
      let caller: string | undefined;
      const prefixed = /^\/as\/([^/]+)(\/.*)$/.exec(path);
      if (prefixed) {
        caller = decodeURIComponent(prefixed[1] as string);
        path = prefixed[2] as string;
      }
      const bearer = (req.headers.authorization ?? "").replace(/^Bearer tok-/, "");
      const me = nameOf(bearer) === undefined ? undefined : bearer;
      if (req.method === "POST" && path === "/login/device/code") {
        if (caller === undefined || nameOf(caller) === undefined) return send(400, {});
        const scope = new URLSearchParams(raw).get("scope") ?? "";
        asked.set(caller.toLowerCase(), [...(asked.get(caller.toLowerCase()) ?? []), scope]);
        // A new flow starts pending again, like a fresh code on GitHub.
        tokenCalls.delete(`dc-${caller}`);
        return send(200, {
          device_code: `dc-${caller}`,
          user_code: "ABCD-1234",
          verification_uri: "http://127.0.0.1/device",
          interval: 1,
          expires_in: 900,
        });
      }
      if (req.method === "POST" && path === "/login/oauth/access_token") {
        const device = new URLSearchParams(raw).get("device_code") ?? "";
        const n = (tokenCalls.get(device) ?? 0) + 1;
        tokenCalls.set(device, n);
        if (n === 1) return send(200, { error: "authorization_pending" });
        const who = device.slice(3).toLowerCase();
        const wanted = (asked.get(who) ?? []).at(-1)?.split(/\s+/).filter(Boolean) ?? [];
        const mine = granted.get(who) ?? new Set<string>();
        for (const sc of wanted) mine.add(sc);
        granted.set(who, mine);
        return send(200, {
          access_token: `tok-${device.slice(3)}`,
          scope: [...mine].sort().join(","),
        });
      }
      if (req.method === "GET" && path === "/user") {
        if (!me) return send(401, { message: "Bad credentials" });
        return send(200, { login: me, name: nameOf(me), avatar_url: avatarUrlOf(me) });
      }
      const avatar = /^\/avatar\/([^/]+)\.png$/.exec(url.pathname);
      if (req.method === "GET" && avatar) {
        const login = decodeURIComponent(avatar[1] as string);
        if (nameOf(login) === undefined) return send(404, { message: "Not Found" });
        res.writeHead(200, { "content-type": "image/png" });
        return res.end(avatarPng(login));
      }
      if (req.method === "POST" && path === "/user/ssh_signing_keys") {
        if (!me) return send(401, { message: "Bad credentials" });
        const { key } = JSON.parse(raw) as { key: string };
        const mine = keys.get(me.toLowerCase()) ?? [];
        mine.push(key);
        keys.set(me.toLowerCase(), mine);
        saveKeys();
        return send(201, { id: mine.length, key });
      }
      const list = /^\/users\/([^/]+)\/ssh_signing_keys$/.exec(path);
      if (req.method === "GET" && list) {
        const login = decodeURIComponent(list[1] as string).toLowerCase();
        return send(
          200,
          (keys.get(login) ?? []).map((key, id) => ({ id, key })),
        );
      }
      // ---- followers, following and gists (beta 2) ----
      const people = /^\/users\/([^/]+)\/(followers|following)$/.exec(path);
      if (req.method === "GET" && people) {
        const login = decodeURIComponent(people[1] as string).toLowerCase();
        const which = people[2];
        const page = Number(url.searchParams.get("page") ?? "1");
        const per = Number(url.searchParams.get("per_page") ?? "30");
        const all = [...edges]
          .map((e) => e.split(">") as [string, string])
          .filter(([a, b]) => (which === "followers" ? b === login : a === login))
          .map(([a, b]) => (which === "followers" ? a : b))
          .sort()
          // GitHub spells a login as its owner chose.
          .map((l) => Object.keys(users).find((u) => u.toLowerCase() === l) ?? l)
          .map((l) => ({ login: l, avatar_url: avatarUrlOf(l) }));
        return send(200, all.slice((page - 1) * per, page * per));
      }
      const edge = /^\/users\/([^/]+)\/following\/([^/]+)$/.exec(path);
      if (req.method === "GET" && edge) {
        const a = decodeURIComponent(edge[1] as string).toLowerCase();
        const b = decodeURIComponent(edge[2] as string).toLowerCase();
        res.writeHead(edges.has(`${a}>${b}`) ? 204 : 404);
        return res.end();
      }
      const listGists = /^\/users\/([^/]+)\/gists$/.exec(path);
      if (req.method === "GET" && listGists) {
        const login = decodeURIComponent(listGists[1] as string).toLowerCase();
        return send(
          200,
          [...gists]
            .filter(([, g]) => g.owner.toLowerCase() === login)
            .map(([id, g]) => ({
              id,
              owner: { login: g.owner },
              files: Object.fromEntries(Object.keys(g.files).map((f) => [f, { filename: f }])),
            })),
        );
      }
      const canWriteGists = (): boolean =>
        me !== undefined && granted.get(me.toLowerCase())?.has("gist") === true;
      if (req.method === "POST" && path === "/gists") {
        if (!me) return send(401, { message: "Bad credentials" });
        if (!canWriteGists()) return send(404, { message: "Not Found" });
        const body = JSON.parse(raw) as { files: Record<string, { content: string }> };
        const id = `f${(++gistSeq).toString(16).padStart(8, "0")}`;
        gists.set(id, {
          owner: me,
          files: Object.fromEntries(Object.entries(body.files).map(([k, v]) => [k, v.content])),
        });
        return send(201, { id, html_url: `https://gist.github.com/${me}/${id}` });
      }
      const oneGist = /^\/gists\/([^/]+)$/.exec(path);
      if (oneGist) {
        const id = decodeURIComponent(oneGist[1] as string);
        const g = gists.get(id);
        if (req.method === "GET") {
          if (!g) return send(404, { message: "Not Found" });
          return send(200, {
            id,
            owner: { login: g.owner },
            files: Object.fromEntries(
              Object.entries(g.files).map(([f, content]) => [f, { filename: f, content }]),
            ),
          });
        }
        if (!me) return send(401, { message: "Bad credentials" });
        if (!g || g.owner !== me) return send(404, { message: "Not Found" });
        if (!canWriteGists()) return send(404, { message: "Not Found" });
        if (req.method === "PATCH") {
          const body = JSON.parse(raw) as { files: Record<string, { content: string }> };
          for (const [k, v] of Object.entries(body.files)) g.files[k] = v.content;
          return send(200, { id, html_url: `https://gist.github.com/${me}/${id}` });
        }
        if (req.method === "DELETE") {
          gists.delete(id);
          res.writeHead(204);
          return res.end();
        }
      }
      send(404, { message: "Not Found" });
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const address = server.address();
  const bound = typeof address === "object" && address ? address.port : 0;
  base = `http://127.0.0.1:${bound}`;
  return {
    forLogin: (login) => ({
      apiBase: `${base}/as/${encodeURIComponent(login)}`,
      loginBase: `${base}/as/${encodeURIComponent(login)}/login`,
    }),
    deleteKeys: (login) => {
      const id = login.toLowerCase();
      removed.set(id, keys.get(id) ?? []);
      keys.delete(id);
    },
    restoreKeys: (login) => {
      const id = login.toLowerCase();
      keys.set(id, removed.get(id) ?? []);
    },
    follow: (a, b) => {
      edges.add(`${a.toLowerCase()}>${b.toLowerCase()}`);
    },
    scopesAsked: (login) => [...(asked.get(login.toLowerCase()) ?? [])],
    gistsOf: (login) =>
      Object.fromEntries(
        [...gists]
          .filter(([, g]) => g.owner.toLowerCase() === login.toLowerCase())
          .map(([id, g]) => [id, { ...g.files }]),
      ),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export async function seedConfig(
  home: string,
  github: { apiBase: string; loginBase: string },
  rendezvous?: { url: string },
  extra: {
    /** More `agents:` entries, as YAML flow maps keyed by id. */
    agents?: Record<string, string>;
    /** More `projects:` entries: name to path. */
    projects?: Record<string, string>;
    /** More `routing:` rules, before the default one: project name to agent id. */
    routing?: Record<string, string>;
  } = {},
): Promise<void> {
  const dir = join(home, ".config", "jarvis");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "jarvis.yaml"),
    [
      "agents:",
      "  claude-main: { command: claude-main, model: opus, default: true }",
      ...Object.entries(extra.agents ?? {}).map(([id, entry]) => `  ${id}: ${entry}`),
      "routing:",
      ...Object.entries(extra.routing ?? {}).flatMap(([project, agent]) => [
        `  - match: { project: ${JSON.stringify(project)} }`,
        `    agent: ${agent}`,
      ]),
      "  - match: { project: acme }",
      "    agent: claude-main",
      "projects:",
      `  acme: ${JSON.stringify(home)}`,
      ...Object.entries(extra.projects ?? {}).map(
        ([name, path]) => `  ${name}: ${JSON.stringify(path)}`,
      ),
      "brain: { systemPrompt: You are Jarvis., cwd: /tmp }",
      "collab:",
      "  githubClientId: test-client",
      `  githubApiBase: ${github.apiBase}`,
      `  githubLoginBase: ${github.loginBase}`,
      ...(rendezvous ? [`  rendezvousUrl: ${rendezvous.url}`, "  iceLoopbackOnly: true"] : []),
      "",
    ].join("\n"),
  );
}

/** Polls `read` until `done` or the deadline (default 30 s); returns the last value. */
export async function until<T>(
  read: () => Promise<T>,
  done: (v: T) => boolean,
  deadlineMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + deadlineMs;
  let last = await read();
  while (!done(last) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    last = await read();
  }
  return last;
}
