// The sim world: a fake GitHub, a rendezvous and a virtual colleague ("Sim Gaber") for trying
// the chat round by hand in the real app. Long running: `sim-cli.mjs start` spawns this with
// `serve` and talks to it over a local HTTP API. Test tooling, never shipped, and never meant
// for production: the sign-in goes to a fake GitHub that accepts anybody it lists.
//
// It reuses the e2e helpers in dist (so `pnpm build` or `tsc -b` first): the fake GitHub, the
// scratch config seeding, the daemon launcher and the control-socket client.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { homedir, networkInterfaces, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startNodeRendezvous } from "@jarvis/rendezvous/node";
import { makeFixroom } from "./sim-fixroom.mjs";
import { makeTask } from "./sim-task.mjs";

const DESKTOP = fileURLToPath(new URL("../../", import.meta.url));
const SUPPORT = await import(
  new URL("../../dist/src/daemon/collab-e2e-support.js", import.meta.url)
);
const CONTROL_CLIENT = await import(
  new URL("../../dist/src/daemon/control/client.js", import.meta.url)
);
const CONTROL_DEPS = await import(
  new URL("../../dist/src/daemon/control/deps.js", import.meta.url)
);
const CONTROL_ENDPOINT = await import(
  new URL("../../dist/src/daemon/control/endpoint.js", import.meta.url)
);
const LIVENESS = await import(
  new URL("../../dist/src/daemon/control/liveness.js", import.meta.url)
);
const SERVICE_NAME = await import(
  new URL("../../dist/src/daemon/service-name.js", import.meta.url)
);
const BUILD_ID = await import(new URL("../../dist/src/daemon/build-id.js", import.meta.url));
const SOCKET_CLIENT = await import(
  new URL("../../dist/src/core/socket-core-client.js", import.meta.url)
);
const { avatarPng, fakeGithub, seedConfig, until } = SUPPORT;

export const SIM = join(homedir(), ".jarvis-sim");
export const YOU_HOME = join(SIM, "you");
export const GABER_HOME = join(SIM, "gaber");
const GABER_AGENT_CFG = join(GABER_HOME, "agent-cfg");
export const STATE_FILE = join(SIM, "state.json");
export const LOG_FILE = join(SIM, "sim.log");
export const PORTS = { control: 7790, rendezvous: 7791, github: 7792, bridge: 7728, debug: 9312 };
export const APP = join(
  DESKTOP,
  "release",
  "mac-arm64",
  "Jarvis.app",
  "Contents",
  "MacOS",
  "Jarvis",
);
const YOU = "you";
const GABER = "sim-gaber";
const MIB = 1024 * 1024;
/** The owner password the sim sets on the phone bridge (the bridge needs one before it pairs). */
export const OWNER_PASSWORD = "jarvis-sim-owner-1";

// The e2e helpers' own startDaemon/client resolve dist relative to their source file, so under
// dist they would look in the wrong place: these two are theirs, pointed at the right one.
const DIST = fileURLToPath(new URL("../../dist/", import.meta.url));
function startDaemon(home) {
  const child = spawn(process.execPath, [join(DIST, "src", "daemon-main.js"), "run"], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    stdio: "ignore",
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    await exited;
    clearTimeout(timer);
  };
  return { child, stop };
}
/** One file out of an Electron asar archive (plain node cannot open it): the header is a JSON
 *  tree after four size words, and file data starts right behind the header. */
function asarFile(archive, name) {
  const bytes = readFileSync(archive);
  const headerSize = bytes.readUInt32LE(4);
  const header = JSON.parse(bytes.toString("utf8", 16, 16 + bytes.readUInt32LE(12)));
  let node = header;
  for (const part of name.split("/")) node = node.files?.[part];
  if (!node || node.offset === undefined) throw new Error(`${name} is not in ${archive}`);
  const start = 8 + headerSize + Number(node.offset);
  return bytes.toString("utf8", start, start + node.size);
}
/** The build the desktop's daemon reports: the packaged app's own stamp once it was launched
 *  (a `pnpm build` since then changes dist's), else dist's. */
function buildFor(home) {
  if (home === YOU_HOME && packagedLaunched) {
    try {
      const archive = join(APP, "..", "..", "Resources", "app.asar");
      return BUILD_ID.readBuildId("dist/build-stamp.json", () =>
        asarFile(archive, "dist/build-stamp.json"),
      );
    } catch {}
  }
  return BUILD_ID.readBuildId(join(DIST, "build-stamp.json"));
}
let packagedLaunched = false;
function client(home) {
  const platform = process.platform;
  const runDirectory = CONTROL_ENDPOINT.runDirectoryFor({ platform, home });
  const build = buildFor(home);
  return SOCKET_CLIENT.connectSocketCoreClient({
    connect: () =>
      CONTROL_CLIENT.connectControl({
        platform,
        runDirectory,
        build,
        deps: CONTROL_DEPS.nodeControlDeps(),
      }),
    now: Date.now,
    timers: {
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle),
      setInterval: (callback, ms) => setInterval(callback, ms),
      clearInterval: (handle) => clearInterval(handle),
    },
    log: () => {},
    initialTimeoutMs: 30_000,
  });
}

/** Waits until the daemon under `home` answers on its control socket (false after `ms`). */
async function daemonUp(home, ms) {
  const runDirectory = CONTROL_ENDPOINT.runDirectoryFor({ platform: process.platform, home });
  const deadline = Date.now() + ms;
  do {
    if (
      await LIVENESS.daemonAnswers(process.platform, runDirectory, CONTROL_DEPS.nodeControlDeps())
    )
      return true;
    await sleep(300);
  } while (Date.now() < deadline);
  return false;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** One room tool call over the MCP endpoint at `url`: its text, or a rejection with the reason. */
async function roomTool(url, token, name, args) {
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
      params: { name, arguments: args },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status !== 200) throw new Error(`${name}: HTTP ${res.status}`);
  const body = await res.text();
  const line = body.split("\n").find((l) => l.startsWith("data:")) ?? body;
  const json = JSON.parse(line.replace(/^data:\s*/, ""));
  const text = json.result?.content?.[0]?.text;
  if (json.result?.isError || typeof text !== "string")
    throw new Error(`${name}: ${text ?? "error"}`);
  return text;
}

/** The address the phone dials: the one the user's Wi-Fi gave this laptop, when it still has it. */
function bridgeAddress() {
  const wanted = "192.168.100.188";
  // Virtual-machine bridges (OrbStack, Docker, VMware) come first on some Macs; a phone cannot reach them.
  const all = Object.entries(networkInterfaces())
    .filter(([name]) => !/^(bridge|vmnet|utun|docker|veth)/.test(name))
    .flatMap(([, list]) => list ?? []);
  if (all.some((i) => i.family === "IPv4" && i.address === wanted)) return wanted;
  const lan = all.find(
    (i) =>
      i.family === "IPv4" &&
      !i.internal &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address),
  );
  return lan?.address ?? "0.0.0.0";
}

async function seedHomes(github, rendezvous, bridge) {
  const exists = (path) =>
    readFile(path, "utf8").then(
      () => true,
      () => false,
    );
  const gaberYaml = join(GABER_HOME, ".config", "jarvis", "jarvis.yaml");
  if (!(await exists(gaberYaml))) {
    await seedConfig(GABER_HOME, github.forLogin(GABER), { url: rendezvous.url });
  }
  // An agent config dir for Gaber: the room proxy files land there, which is how `fixroom` finds
  // his proxy to the room's host. Added to homes that were seeded before it existed.
  await mkdir(GABER_AGENT_CFG, { recursive: true });
  const gaberText = await readFile(gaberYaml, "utf8");
  if (!gaberText.includes("claude-sim:")) {
    const patched = gaberText.replace(
      /^agents:\n/m,
      `agents:\n  claude-sim: { command: claude, configDir: ${JSON.stringify(GABER_AGENT_CFG)}, vendor: anthropic }\n`,
    );
    if (patched === gaberText)
      throw new Error(`${gaberYaml} has no "agents:" line: add one, or start with --fresh`);
    await writeFile(gaberYaml, patched);
  }
  const youYaml = join(YOU_HOME, ".config", "jarvis", "jarvis.yaml");
  if (!(await exists(youYaml))) {
    await seedConfig(YOU_HOME, github.forLogin(YOU), { url: rendezvous.url });
    // The phone must be able to join calls: the real ICE candidates stay on (seedConfig sets
    // iceLoopbackOnly for the loopback-only e2e daemons). The bot stays loopback-only.
    const text = (await readFile(youYaml, "utf8")).replace(/^ {2}iceLoopbackOnly: true\n/m, "");
    await writeFile(
      youYaml,
      `${text}daemon: { enabled: true }\nremote:\n  enabled: true\n  bindAddress: ${bridge}\n  port: ${PORTS.bridge}\n  push: { enabled: true }\n  web: { enabled: false }\n`,
    );
  }
}

/** The sim world, in this process. */
export async function serve({ fresh = false, auto = true } = {}) {
  await mkdir(SIM, { recursive: true });
  if (fresh) {
    await rm(YOU_HOME, { recursive: true, force: true });
    await rm(GABER_HOME, { recursive: true, force: true });
    await rm(join(SIM, "github-keys.json"), { force: true });
  }
  await mkdir(YOU_HOME, { recursive: true });
  await mkdir(GABER_HOME, { recursive: true });

  const github = await fakeGithub(
    { [YOU]: "You Tester", [GABER]: "Sim Gaber" },
    PORTS.github,
    join(SIM, "github-keys.json"),
  );
  const rendezvous = await startNodeRendezvous({
    host: "127.0.0.1",
    port: PORTS.rendezvous,
    iceServers: [],
  });
  const bridge = bridgeAddress();
  await seedHomes(github, rendezvous, bridge);

  const previous = await readFile(STATE_FILE, "utf8").then(JSON.parse, () => undefined);
  const state = {
    pid: process.pid,
    ready: false,
    startedAt: Date.now(),
    control: `http://127.0.0.1:${PORTS.control}`,
    github: `http://127.0.0.1:${PORTS.github}`,
    rendezvous: rendezvous.url,
    bridge: `${bridge}:${PORTS.bridge}`,
    youHome: YOU_HOME,
    gaberHome: GABER_HOME,
    gaberPid: undefined,
    desktopPid:
      previous?.desktopPid && alive(previous.desktopPid) ? previous.desktopPid : undefined,
    auto,
  };
  packagedLaunched = state.desktopPid !== undefined;
  const save = () => writeFile(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`);

  // ---- Gaber ----
  const gaberDaemon = startDaemon(GABER_HOME);
  state.gaberPid = gaberDaemon.child.pid;
  if (!(await daemonUp(GABER_HOME, 30_000))) throw new Error("gaber's daemon did not start");
  const gaber = await client(GABER_HOME);
  const g = (channel, arg) => gaber.invoke(channel, arg === undefined ? [] : [arg]);
  const gTask = (channel, ...args) => gaber.invoke(channel, args);
  const statusOf = (c) => c.invoke("collab:status", []);
  if ((await statusOf(gaber)).state !== "signed-in") await gaber.invoke("collab:signIn", []);
  await until(
    () => statusOf(gaber),
    (s) => s.state === "signed-in" && s.rendezvous === "ready",
    60_000,
  );

  // The desktop's daemon, reached only once it is up.
  let youClient;
  const youLink = async () => {
    if (youClient === undefined) {
      if (!(await daemonUp(YOU_HOME, 2000))) {
        throw new Error(
          "the desktop is not running (its daemon does not answer): `pnpm sim desktop`",
        );
      }
      youClient = await client(YOU_HOME);
    }
    return youClient;
  };
  const y = async (channel, arg) =>
    (await youLink()).invoke(channel, arg === undefined ? [] : Array.isArray(arg) ? arg : [arg]);

  // ---- bot helpers (all act as sim-gaber toward `you`) ----
  const convOf = async () =>
    (await g("chat:list")).find((c) => c.kind === "direct" && c.members.includes(YOU))?.id;
  const needConv = async () => {
    const conv = await convOf();
    if (conv === undefined) throw new Error("no conversation with you yet: run `sim connect`");
    return conv;
  };
  const messagesOf = async (conv) => g("chat:messages", { conv, limit: 300 });
  const send = async (text, thread) => {
    const conv = await convOf();
    return g(
      "chat:send",
      conv === undefined ? { to: YOU, text } : { conv, text, ...(thread ? { thread } : {}) },
    );
  };
  const latestThread = async (root) => {
    if (root) return root;
    const conv = await needConv();
    const t = (await g("chat:threads", { conv }))[0];
    if (!t) throw new Error("no thread yet: start one in the app (reply to a message)");
    return t.root;
  };
  const lastFrom = async (login) => {
    const conv = await needConv();
    return (await messagesOf(conv))
      .filter((m) => m.from === login && !m.deleted && !m.thread)
      .sort((a, b) => a.at - b.at)
      .at(-1);
  };

  // ---- auto reply ----
  const seen = new Set();
  const seedSeen = async () => {
    const conv = await convOf();
    if (conv === undefined) return;
    for (const m of await messagesOf(conv)) if (m.from === YOU) seen.add(m.id);
  };
  let scanning = false;
  const scan = async () => {
    if (!state.auto || scanning) return;
    scanning = true;
    try {
      const conv = await convOf();
      if (conv === undefined) return;
      for (const m of await messagesOf(conv)) {
        if (m.from !== YOU || seen.has(m.id)) continue;
        seen.add(m.id);
        if (m.deleted || m.prMarker || m.taskLine !== undefined || !m.text.trim()) continue;
        const text = m.text.length > 200 ? `${m.text.slice(0, 200)}...` : m.text;
        setTimeout(() => {
          send(`got it: ${text}`, m.thread).catch((e) => console.error(`auto reply: ${e.message}`));
        }, 2000);
      }
    } catch (e) {
      console.error(`auto scan: ${e.message}`);
    } finally {
      scanning = false;
    }
  };
  gaber.onPush((channel) => {
    if (channel === "chat:update") setTimeout(scan, 300);
  });
  const scanTimer = setInterval(scan, 5000);
  await seedSeen();

  // ---- the pairing link ----
  const pairingLink = async () => {
    let s = await y("remote:status");
    if (s.problem === "no-owner-password") {
      const set = await y("remote:setOwnerPassword", [null, OWNER_PASSWORD]).catch(() => undefined);
      if (set?.ok !== true)
        throw new Error(`could not set the owner password: ${JSON.stringify(set)}`);
      s = await y("remote:status");
    }
    if (s.pairing.kind !== "open") {
      const opened = await y("remote:pair");
      if (!opened.ok) throw new Error(opened.text);
      s = await y("remote:status");
    }
    if (s.pairing.kind !== "open") throw new Error(`pairing is ${s.pairing.kind}`);
    return {
      ownerPassword: OWNER_PASSWORD,
      uri: s.pairing.uri,
      expiresInSeconds: Math.round((s.pairing.expiresAt - Date.now()) / 1000),
    };
  };

  // ---- commands ----
  const flagValue = (args, name) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args[i + 1];
  };
  const rest = (args) =>
    args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
  const PR_STATES = {
    "request-changes": "changes-requested",
    fixed: "fixed",
    approve: "approved",
    merged: "merged",
  };

  const runTask = makeTask({ g: gTask, needConv, you: YOU, gaber: GABER, sleep });
  const runFixroom = makeFixroom({
    g: gTask,
    you: YOU,
    dir: join(GABER_HOME, "sim-fix-session"),
    sleep,
    db: (fn) => {
      const db = new DatabaseSync(join(GABER_HOME, ".config", "jarvis", "collab.db"));
      try {
        db.exec("PRAGMA busy_timeout = 5000");
        return fn(db);
      } finally {
        db.close();
      }
    },
    servers: async () => {
      const out = {};
      for (const file of await readdir(GABER_AGENT_CFG).catch(() => [])) {
        if (!/^jarvis-rooms\..+\.mcp\.json$/.test(file)) continue;
        try {
          const parsed = JSON.parse(await readFile(join(GABER_AGENT_CFG, file), "utf8"));
          for (const [name, s] of Object.entries(parsed.mcpServers ?? {}))
            out[name] = { url: s.url };
        } catch {}
      }
      return out;
    },
    call: roomTool,
  });
  const commands = {
    async status() {
      const you = await Promise.race([
        youLink().then((c) => c.invoke("collab:status", [])),
        sleep(1500).then(() => undefined),
      ]);
      return {
        ...state,
        gaber: await statusOf(gaber),
        you: you ?? "desktop daemon not reachable",
        conv: await convOf(),
      };
    },
    async connect() {
      const you = await youLink();
      const yc = (channel, arg) => you.invoke(channel, arg === undefined ? [] : [arg]);
      if ((await yc("collab:status")).state !== "signed-in") await yc("collab:signIn");
      await until(
        () => yc("collab:status"),
        (s) => s.state === "signed-in" && s.rendezvous === "ready",
        90_000,
      );
      const stateOf = async (c, other) =>
        (await c.invoke("collab:contacts", [])).find((x) => x.login === other)?.state;
      if ((await stateOf(you, GABER)) !== "active") {
        const { uri } = await yc("collab:createInvite", {});
        const accepted = await g("collab:acceptInvite", { uri });
        if (!accepted.ok)
          throw new Error(`gaber could not accept the invite: ${JSON.stringify(accepted)}`);
        await until(
          async () => (await yc("collab:requests")).map((r) => r.login),
          (r) => r.includes(GABER),
          60_000,
        );
        await yc("collab:approve", { login: GABER });
        await until(
          async () => [await stateOf(you, GABER), await stateOf(gaber, YOU)],
          (s) => s[0] === "active" && s[1] === "active",
          60_000,
        );
      }
      if ((await convOf()) === undefined) await send("Hi, Sim Gaber here.");
      await seedSeen();
      const pairing = await pairingLink().catch((e) => ({ error: e.message }));
      return { connected: true, conv: await convOf(), pairing };
    },
    async pair() {
      return pairingLink();
    },
    async "approve-pair"() {
      const s = await y("remote:status");
      if (s.pairing.kind !== "confirming") return { approved: false, pairing: s.pairing.kind };
      const you = await youLink();
      return { approved: await you.invoke("remote:decidePair", [s.pairing.requestId, true]) };
    },
    async desktop() {
      if (state.desktopPid && alive(state.desktopPid))
        return { already: true, pid: state.desktopPid };
      const log = openSync(join(YOU_HOME, "jarvis.log"), "a");
      const child = spawn(
        APP,
        [`--user-data-dir=${join(YOU_HOME, "ud")}`, `--remote-debugging-port=${PORTS.debug}`],
        {
          env: { ...process.env, HOME: YOU_HOME, USERPROFILE: YOU_HOME },
          detached: true,
          stdio: ["ignore", log, log],
        },
      );
      child.unref();
      closeSync(log);
      state.desktopPid = child.pid;
      packagedLaunched = true;
      await save();
      return { pid: child.pid, debugPort: PORTS.debug, log: join(YOU_HOME, "jarvis.log") };
    },
    /** A raw call to the "you" daemon (what the desktop would send): `rpc <channel> [json]`. */
    async rpc(args) {
      const [channel, json] = rest(args);
      return y(channel, json === undefined ? undefined : JSON.parse(json));
    },
    async say(args) {
      return send(rest(args).join(" "));
    },
    async reply(args) {
      const root = await latestThread(flagValue(args, "--root"));
      return send(rest(args).join(" "), root);
    },
    async typing(args) {
      const conv = await needConv();
      const thread = args.includes("--thread") ? await latestThread() : undefined;
      for (let i = 0; i < 2; i++) {
        await g("chat:typing", { conv, ...(thread ? { thread } : {}) });
        await sleep(3100);
      }
      return { conv, thread: thread ?? null };
    },
    async burst(args) {
      const n = Math.min(Math.max(Number(rest(args)[0] ?? 10), 1), 200);
      for (let i = 1; i <= n; i++) {
        await send(`burst ${i}/${n}`);
        if (i < n) await sleep(1000);
      }
      return { sent: n };
    },
    async mention() {
      return send("@you are you around? Could you take a look at this?");
    },
    async pr(args) {
      const [sub, ...more] = rest(args);
      const conv = await needConv();
      if (sub === "open") {
        const url = more[0];
        if (!url) throw new Error("usage: pr open <github pull request url>");
        const { id } = await send(url);
        await g("chat:prTrack", { conv, root: id, on: true });
        return { root: id };
      }
      const state2 = PR_STATES[sub];
      if (!state2)
        throw new Error("usage: pr open <url> | pr request-changes|fixed|approve|merged");
      const root = (await messagesOf(conv))
        .filter((m) => m.pr && (m.pr.mode === "tracking" || m.pr.mode === "offered"))
        .sort((a, b) => a.at - b.at)
        .at(-1);
      if (!root) throw new Error("no PR thread yet: `pr open <url>` or track one in the app");
      if (root.pr.mode !== "tracking") await g("chat:prTrack", { conv, root: root.id, on: true });
      await g("chat:prSetState", { conv, root: root.id, state: state2 });
      return { root: root.id, state: state2 };
    },
    /** Sim Gaber works on shared todos: `task share|status|sub|assign|owner|unshare|flood`. */
    async task(args) {
      return runTask(args);
    },
    /** Sim Gaber as the reviewer in a fix room: `fixroom join|file|status|block`. */
    async fixroom(args) {
      return runFixroom(args);
    },
    async "call-miss"() {
      const started = await g("call:start", { logins: [YOU], kind: "audio" });
      if (!started.ok) throw new Error(`could not ring: ${started.error}`);
      await sleep(8000);
      return g("call:hangup", { call: started.call });
    },
    async file(args) {
      const mb = Math.min(Math.max(Number(rest(args)[0] ?? 1), 1), 512);
      const conv = await needConv();
      const path = join(GABER_HOME, `sim-file-${mb}mb.bin`);
      await writeFile(path, randomBytes(mb * MIB));
      return g("files:offer", { conv, path });
    },
    async image() {
      const conv = await needConv();
      const path = join(GABER_HOME, "sim-image.png");
      await writeFile(path, avatarPng("sim-image", 320));
      return g("files:offer", { conv, path });
    },
    async "edit-last"(args) {
      const conv = await needConv();
      const mine = (await messagesOf(conv))
        .filter((m) => m.mine && !m.deleted && !m.prMarker && !m.pr && !m.thread)
        .sort((a, b) => a.at - b.at)
        .at(-1);
      if (!mine) throw new Error("gaber has no message to edit");
      await g("chat:edit", { conv, id: mine.id, text: rest(args).join(" ") });
      return { id: mine.id };
    },
    async react(args) {
      const conv = await needConv();
      const latest = await lastFrom(YOU);
      if (!latest) throw new Error("you have not sent anything yet");
      await g("chat:react", { conv, id: latest.id, emoji: rest(args)[0] ?? "👍", on: true });
      return { id: latest.id };
    },
    async auto(args) {
      const on = rest(args)[0] !== "off";
      state.auto = on;
      if (on) await seedSeen();
      await save();
      return { auto: on };
    },
  };

  // ---- shutdown ----
  let stopping = false;
  const stopAll = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(scanTimer);
    // The desktop first (it owns the "you" daemon), then the daemon through its control socket.
    if (state.desktopPid && alive(state.desktopPid)) {
      try {
        process.kill(state.desktopPid, "SIGTERM");
      } catch {}
      for (let i = 0; i < 30 && alive(state.desktopPid); i++) await sleep(500);
    }
    // The desktop may have installed a launchd job for its daemon (a label of its own, since this
    // HOME is not the account's); take only that one down, or launchd would respawn the daemon.
    const instance = SERVICE_NAME.serviceInstanceId(YOU_HOME, userInfo().homedir);
    if (process.platform === "darwin" && instance !== undefined) {
      await new Promise((resolve) =>
        execFile(
          "launchctl",
          ["bootout", `gui/${process.getuid()}/dev.jarvis.daemon.${instance}`],
          () => resolve(),
        ),
      );
    }
    try {
      await CONTROL_CLIENT.requestControlStop({
        platform: process.platform,
        runDirectory: CONTROL_ENDPOINT.runDirectoryFor({
          platform: process.platform,
          home: YOU_HOME,
        }),
        build: buildFor(YOU_HOME),
        deps: CONTROL_DEPS.nodeControlDeps(),
      });
    } catch {}
    try {
      youClient?.stop();
    } catch {}
    try {
      gaber.stop();
    } catch {}
    await gaberDaemon.stop().catch(() => {});
    await github.close().catch(() => {});
    await rendezvous.close().catch(() => {});
    await rm(STATE_FILE, { force: true });
    server.close();
    process.exit(0);
  };
  commands.stop = async () => {
    setTimeout(stopAll, 100);
    return { stopping: true };
  };

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const reply = (code, body) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      try {
        const { cmd, args = [] } = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const run = commands[cmd];
        if (!run) return reply(400, { error: `unknown command ${cmd}` });
        reply(200, { ok: true, result: await run(args) });
      } catch (e) {
        reply(500, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORTS.control, "127.0.0.1", resolve);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, stopAll);
  state.ready = true;
  await save();
  console.log(`sim world ready on ${state.control}`);
}

if (process.argv[2] === "serve") {
  await serve({
    fresh: process.argv.includes("--fresh"),
    auto: !process.argv.includes("--no-auto"),
  });
}
