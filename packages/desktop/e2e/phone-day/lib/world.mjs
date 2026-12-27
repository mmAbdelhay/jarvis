// The day's world, inside one throwaway container: a fake GitHub, the repository's own
// rendezvous, the laptop's core, the phone's core (`jarvis-phone`), a colleague's core (the
// simulated peer, as `pnpm sim` runs one) and this process as the phone app, which reaches
// alex's cores only over the paired bridge. Every name here is invented.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const JARVIS = "/opt/jarvis";
const load = (path) => import(pathToFileURL(path).href);
const pkg = (name) => realpathSync(`${JARVIS}/node_modules/@jarvis/${name}`);
const support = await load(`${JARVIS}/dist/src/daemon/collab-e2e-support.js`);
const probe = await load(`${pkg("remote")}/dist/probe-client.js`);
const wire = await load(`${pkg("wire")}/dist/index.js`);
const { startNodeRendezvous } = await load(`${pkg("rendezvous")}/dist/node.js`);
const { startPrApi } = await load("/opt/day/lib/pr-api.mjs");
const { parse, stringify } = createRequire(`${JARVIS}/package.json`)("yaml");

const src = `${JARVIS}/dist/src`;
const { connectSocketCoreClient } = await load(`${src}/core/socket-core-client.js`);
const { connectControl } = await load(`${src}/daemon/control/client.js`);
const { nodeControlDeps } = await load(`${src}/daemon/control/deps.js`);
const { runDirectoryFor } = await load(`${src}/daemon/control/endpoint.js`);
const { readBuildId } = await load(`${src}/daemon/build-id.js`);

/** A core's control socket: what alex (or sam) does at that machine itself. */
function controlClient(home) {
  const runDirectory = runDirectoryFor({ platform: "linux", home });
  const build = readBuildId(`${JARVIS}/dist/build-stamp.json`);
  return connectSocketCoreClient({
    connect: () =>
      connectControl({ platform: "linux", runDirectory, build, deps: nodeControlDeps() }),
    now: Date.now,
    timers: {
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle),
      setInterval: (run, ms) => setInterval(run, ms),
      clearInterval: (handle) => clearInterval(handle),
    },
    log: () => {},
    initialTimeoutMs: 30_000,
  });
}

export const until = support.until;
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export const load_ = load;
export const jarvisDir = { root: JARVIS, pkg };

const PASSWORD = "test-password-1234";
export const HOMES = { laptop: "/root/lap", phone: "/root", sam: "/root/sam" };
const PORTS = { laptop: 7717, phone: 7727, rendezvous: 7791, github: 7792, prApi: 7799 };
const NAMES = { alex: "Alex Example", sam: "Sam Example" };
export const PROJECTS = { shop: "acme/shop", billing: "globex/billing" };
const CLAUDES = { "claude-acme": "acme", "claude-personal": "personal", "claude-globex": "globex" };
const accountDir = (home, name) => `${home}/.config/claude-accounts/${name}`;

export function sh(command, home = HOMES.laptop, env = {}) {
  return execFileSync("/bin/bash", ["-c", command], {
    env: { ...process.env, HOME: home, ...env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const ESCAPES = [
  new RegExp(`${ESC}\\][^${BEL}${ESC}]*(${BEL}|${ESC}\\\\)`, "g"),
  new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g"),
  new RegExp(`${ESC}[=>()][0-9A-Za-z]?`, "g"),
  /\r/g,
];

/** What a terminal shows: the text after the last screen clear, without colour codes. */
export function screenText(data) {
  const last = data.split("\x1b[2J").at(-1) ?? "";
  return ESCAPES.reduce((text, code) => text.replace(code, ""), last);
}

function installFakes() {
  const wrap = (name, body) => writeFileSync(`/usr/local/bin/${name}`, body, { mode: 0o755 });
  rmSync("/usr/local/bin/claude", { force: true });
  // `exec -a`: the process list shows the program's own name, as the real one would.
  const node = (name) => `#!/bin/bash\nexec -a ${name} node /opt/day/fakes/${name}.mjs "$@"\n`;
  wrap("claude", node("claude"));
  wrap("copilot", node("copilot"));
  wrap("gh", `#!/bin/sh\nexec node /opt/day/fakes/gh.mjs "$@"\n`);
  for (const [command, account] of Object.entries(CLAUDES)) {
    wrap(
      command,
      `#!/bin/sh\nCLAUDE_CONFIG_DIR="$HOME/.config/claude-accounts/${account}" exec claude "$@"\n`,
    );
  }
  try {
    execFileSync("which", ["php"], { stdio: "ignore" });
    return { php: true };
  } catch {
    wrap("php", readFileSync("/opt/day/fakes/php.sh", "utf8"));
    return { php: false };
  }
}

const gitSetup = (home) => {
  sh(
    `git config --global user.name 'Alex Example'; git config --global user.email alex@example.invalid;
     git config --global init.defaultBranch main;
     git config --global url."file:///root/remotes/".insteadOf https://github.com/`,
    home,
  );
};

/** The two companies' repositories: a bare remote each and the laptop's checkout. */
function makeRepos() {
  const files = {
    shop: { "src/total.js": "export function total(a, b) {\n  return a - b;\n}\n" },
    billing: {
      "src/Total.php": "<?php\nfunction total($a, $b) { return $a - $b; }\n",
      "tests/TotalTest.php": "<?php // total(2, 3) === 5\n",
    },
  };
  for (const [name, repo] of Object.entries(PROJECTS)) {
    const work = `${HOMES.laptop}/work/${name}`;
    mkdirSync(`${work}/src`, { recursive: true });
    mkdirSync(`${work}/tests`, { recursive: true });
    for (const [path, text] of Object.entries(files[name])) writeFileSync(`${work}/${path}`, text);
    writeFileSync(`${work}/.gitignore`, ".env\n");
    writeFileSync(`${work}/.env`, `APP_NAME=${name}\n`);
    sh(
      `git init -q --bare /root/remotes/${repo}.git; cd ${work}; git init -q; git add -A;
       git commit -qm start; git remote add origin https://github.com/${repo}.git;
       git push -q -u origin main`,
    );
  }
}

export async function createDay(name) {
  const started = Date.now();
  const results = { scene: name, steps: [], skipped: [], problems: [] };
  const children = [];
  const closers = [];
  const env = { DAY_GH_API: `http://127.0.0.1:${PORTS.prApi}` };
  Object.assign(process.env, env);

  for (const home of Object.values(HOMES))
    mkdirSync(`${home}/.config/jarvis`, { recursive: true, mode: 0o700 });
  const tools = installFakes();
  for (const home of [HOMES.laptop, HOMES.phone]) {
    gitSetup(home);
    for (const account of Object.values(CLAUDES)) {
      mkdirSync(accountDir(home, account), { recursive: true });
      writeFileSync(`${accountDir(home, account)}/.credentials.json`, "{}");
    }
    mkdirSync(`${home}/.copilot/session-state`, { recursive: true });
  }
  makeRepos();

  const github = await support.fakeGithub(NAMES, PORTS.github);
  const rendezvous = await startNodeRendezvous({
    host: "127.0.0.1",
    port: PORTS.rendezvous,
    iceServers: [],
  });
  const prApi = await startPrApi(PORTS.prApi);
  closers.push(
    () => github.close(),
    () => rendezvous.close(),
    () => prApi.close(),
  );

  const agents = (home) => ({
    "claude-acme": {
      command: "claude-acme",
      configDir: accountDir(home, "acme"),
      vendor: "anthropic",
      default: true,
    },
    "claude-personal": {
      command: "claude-personal",
      configDir: accountDir(home, "personal"),
      vendor: "anthropic",
    },
    "claude-globex": {
      command: "claude-globex",
      configDir: accountDir(home, "globex"),
      vendor: "anthropic",
    },
    copilot: { command: "copilot", configDir: `${home}/.copilot`, vendor: "github" },
  });
  const collab = (login) => ({
    githubClientId: "test-client",
    githubApiBase: github.forLogin(login).apiBase,
    githubLoginBase: github.forLogin(login).loginBase,
    rendezvousUrl: rendezvous.url,
    iceLoopbackOnly: true,
  });
  const writeConfig = (who, extra = {}) => {
    const home = HOMES[who];
    const path = `${home}/.config/jarvis/jarvis.yaml`;
    let current = {};
    try {
      current = parse(readFileSync(path, "utf8")) ?? {};
    } catch {
      // First start.
    }
    const login = who === "sam" ? "sam" : "alex";
    const config = {
      brain: { systemPrompt: "You are Jarvis.", cwd: "/tmp" },
      ...current,
      agents: agents(home),
      routing: [
        { match: { project: "billing" }, agent: "claude-globex" },
        { match: { project: "shop" }, agent: "claude-acme" },
      ],
      collab: collab(login),
      ...extra,
    };
    writeFileSync(path, stringify(config));
  };
  const remote = (port) => ({
    enabled: true,
    bindAddress: "127.0.0.1",
    port,
    tailnet: { enabled: false, relay: false },
    web: { enabled: false },
  });

  writeConfig("laptop", {
    projects: { shop: `${HOMES.laptop}/work/shop`, billing: `${HOMES.laptop}/work/billing` },
    routing: [
      { match: { project: "billing" }, agent: "claude-globex" },
      { match: { project: "shop" }, agent: "claude-acme" },
    ],
    access: { shop: { phone: "full" }, billing: { phone: "full" } },
    remote: remote(PORTS.laptop),
  });
  writeConfig("sam", { projects: { shop: HOMES.sam } });

  const cores = {};
  function spawnCore(who, extraEnv = {}) {
    const home = HOMES[who];
    const log = [];
    const [command, args] =
      who === "phone"
        ? ["jarvis-phone", ["run"]]
        : [process.execPath, [`${JARVIS}/dist/src/daemon-main.js`, "run"]];
    const child = spawn(command, args, {
      env: {
        ...process.env,
        HOME: home,
        ...extraEnv,
        ...(who === "phone" ? { JARVIS_PHONE: "1" } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (d) => log.push(String(d)));
    const exited = new Promise((done) => child.once("exit", done));
    const stop = async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {}
      const timer = setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }, 8000);
      await exited;
      clearTimeout(timer);
    };
    children.push(stop);
    return { child, stop, log };
  }

  /** Starts a core (again) and opens its control socket: what alex does at that machine. */
  async function startCore(who, extraEnv) {
    const core = spawnCore(who, extraEnv);
    // The socket appears a moment after the process.
    let control;
    for (let i = 0; control === undefined; i += 1) {
      try {
        const next = await controlClient(HOMES[who]);
        await next.invoke("remote:ownerStatus", []);
        control = next;
      } catch (error) {
        if (i > 40)
          throw new Error(
            `${who} core did not start: ${error.message}\n${core.log.join("").slice(-800)}`,
          );
        await sleep(500);
      }
    }
    core.control = control;
    core.invoke = (channel, ...args) => control.invoke(channel, args);
    const stop = core.stop;
    core.stop = async () => {
      control.stop?.();
      await stop();
    };
    cores[who] = core;
    return core;
  }

  /** `bare`: This phone as its own setup leaves it, with no accounts of the laptop's yet. */
  async function startPhone({ bare = false } = {}) {
    if (!cores.phoneReady) {
      sh("jarvis-phone setup", HOMES.phone, { JARVIS_PHONE_PASSWORD: PASSWORD, JARVIS_PHONE: "1" });
      if (!bare) writeConfig("phone", { remote: remote(PORTS.phone) });
      cores.phoneReady = true;
    }
    return startCore("phone");
  }

  /** The phone app, paired with one of alex's cores over the bridge. */
  async function app(who) {
    const core = cores[who];
    const status = await core.invoke("remote:ownerStatus");
    if (!status.hasPassword) await core.invoke("remote:setOwnerPassword", null, PASSWORD);
    await until(
      () => core.invoke("remote:pair"),
      (r) => r.ok,
    );
    const open = await core.invoke("remote:status");
    const link = wire.parsePairingUri(open.pairing.uri);
    const pairing = probe.pairDevice(link, "Test phone", { timeoutMs: 30_000 });
    const confirming = await until(
      () => core.invoke("remote:status"),
      (s) => s.pairing.kind === "confirming",
    );
    await core.invoke("remote:decidePair", confirming.pairing.requestId, true);
    const credential = await pairing;
    const session = { calls: 0 };
    let live;
    session.connect = async () => {
      live = await probe.connectDevice(link, credential);
      const login = await live.call("auth:login", { password: PASSWORD });
      if (login.t !== "res") throw new Error(`sign in: ${JSON.stringify(login)}`);
    };
    session.disconnect = () => live.bye();
    session.pushes = (channel) => live.pushes(channel);
    session.subscribe = (targets) => live.subscribe(targets);
    /** One request, as the app sends it. A refusal is an error; `{ ok: false }` is returned. */
    session.call = async (channel, ...args) => {
      for (let i = 0; ; i += 1) {
        const reply = await live.call(channel, ...args);
        session.calls += 1;
        if (reply.t === "res") return reply.v;
        if (reply.code !== "rate-limited" || i > 20) {
          throw new Error(`${channel}: ${reply.code ?? JSON.stringify(reply)}`);
        }
        await sleep(1000);
      }
    };
    /** The same, when `{ ok: false }` means the step failed. */
    session.must = async (channel, ...args) => {
      const value = await session.call(channel, ...args);
      if (value?.ok === false)
        throw new Error(
          `${channel}: ${value.reason ?? ""} ${value.text ?? ""} ${value.detail ?? ""}`,
        );
      return value;
    };
    await session.connect();
    return session;
  }

  // ---- terminals, as the app's terminal screen uses them ----
  async function openTerminal(phone, project) {
    const tabs = async () =>
      (await phone.call("workspace:snapshot")).tabs.filter((t) => t.kind === "terminal");
    const before = new Set((await tabs()).map((t) => t.id));
    await phone.must("terminal:open", project);
    const all = await until(tabs, (list) => list.some((t) => !before.has(t.id)), 8000);
    const tab =
      all.find((t) => !before.has(t.id)) ?? all.find((t) => JSON.stringify(t).includes(project));
    const panes = await until(
      () => phone.call("terminal:panes", tab.id),
      (p) => p.length > 0,
    );
    const key = panes[0].paneKey;
    await phone.call("terminal:resize", key, 100, 40);
    const read = async () => {
      const shot = await phone.call("terminal:snapshot", key);
      return screenText(typeof shot === "string" ? shot : (shot?.text ?? ""));
    };
    const waitFor = async (pattern, ms = 20_000) => {
      const text = await until(read, (t) => pattern.test(t), ms);
      if (!pattern.test(text))
        throw new Error(`terminal never showed ${pattern}:\n${text.slice(-600)}`);
      return text;
    };
    const type = async (text) => {
      await phone.call("terminal:input", key, text);
      await phone.call("terminal:input", key, "\r");
    };
    /** Leaves an agent, and waits for the shell: keys typed before that are still the agent's. */
    const quit = async () => {
      await type("/exit");
      await waitFor(/[$#] *$/);
    };
    await sleep(600);
    return { key, tab, read, waitFor, type, quit };
  }

  // ---- the colleague ----
  async function contacts() {
    const sam = cores.sam ?? (await startCore("sam"));
    const laptop = cores.laptop;
    for (const core of [laptop, sam]) {
      await core.invoke("collab:signIn");
      await until(
        () => core.invoke("collab:status"),
        (s) => s.state === "signed-in" && s.rendezvous === "ready",
      );
    }
    const { uri } = await laptop.invoke("collab:createInvite", {});
    await sam.invoke("collab:acceptInvite", { uri });
    await until(
      () => laptop.invoke("collab:requests"),
      (r) => r.some((x) => x.login === "sam"),
    );
    await laptop.invoke("collab:approve", { login: "sam" });
    await until(
      async () => (await sam.invoke("collab:contacts")).find((c) => c.login === "alex")?.state,
      (state) => state === "active",
    );
    const { conv } = await sam.invoke("chat:send", { to: "alex", text: "hi, it's Sam" });
    await until(
      async () => (await laptop.invoke("chat:messages", { conv, limit: 50 })).length,
      (n) => n >= 1,
      60_000,
    );
    return {
      conv,
      sam,
      say: (text, thread) => sam.invoke("chat:send", { conv, text, ...(thread ? { thread } : {}) }),
    };
  }

  const day = {
    results,
    tools,
    github,
    prApi,
    rendezvousUrl: rendezvous.url,
    cores,
    writeConfig,
    startCore,
    startPhone,
    app,
    openTerminal,
    contacts,
    async step(title, work) {
      const at = Date.now();
      try {
        const value = await work();
        const ms = Date.now() - at;
        results.steps.push({ title, ok: true, ms });
        console.log(`  ok    ${title} (${(ms / 1000).toFixed(1)}s)`);
        return value;
      } catch (error) {
        results.steps.push({ title, ok: false, ms: Date.now() - at, error: error.message });
        console.log(`  FAIL  ${title}: ${error.message}`);
        throw Object.assign(error, { reported: true });
      }
    },
    /** A check the day can go on without: a failure is counted, and the scene continues. */
    async check(title, work) {
      return day.step(title, work).catch(() => undefined);
    },
    skip(title, reason) {
      results.skipped.push({ title, reason });
      console.log(`  skip  ${title}: ${reason}`);
    },
    problem(text) {
      results.problems.push(text);
      console.log(`  note  ${text}`);
    },
    async close() {
      for (const core of Object.values(cores)) core.control?.stop?.();
      for (const stop of children.reverse()) await stop().catch(() => {});
      for (const close of closers.reverse()) await Promise.resolve(close()).catch(() => {});
      results.seconds = Math.round((Date.now() - started) / 1000);
    },
  };
  return day;
}
