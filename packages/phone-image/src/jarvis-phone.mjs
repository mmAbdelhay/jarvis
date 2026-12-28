#!/usr/bin/env node
// The real files, processes and sockets behind cli.mjs. Jarvis itself is used from its built
// dist, so the control protocol and the config rules are the daemon's own.
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { createConnection, createServer } from "node:net";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { main, readPassword } from "./cli.mjs";
import { cloneProject, githubTools } from "./clone.mjs";
import { ensurePnpmCopy, phoneEnv } from "./env.mjs";
import { applyPacks } from "./packs.mjs";
import { createProc } from "./proc.mjs";
import { editProject } from "./projects.mjs";
import { createServices } from "./services.mjs";
import { setup } from "./setup.mjs";
import { answer, cleanStaleDaemonLock, supervise } from "./supervisor.mjs";

// Taken out of the environment before anything is started, so no child inherits it.
const PASSWORD = process.env.JARVIS_PHONE_PASSWORD;
delete process.env.JARVIS_PHONE_PASSWORD;

const JARVIS = process.env.JARVIS_ROOT || "/opt/jarvis";
Object.assign(process.env, phoneEnv(process.env));
const HOME = process.env.HOME;
const STATE = join(HOME, ".jarvis-phone");
const SOCKET = join(STATE, "phone.sock");
// Databases: one of the two folders that outlive an image update.
const SERVICE_DATA = "/var/lib/jarvis/services";
const CONFIG = join(HOME, ".config/jarvis/jarvis.yaml");
const CLI = join(JARVIS, "dist/src/daemon/cli/jarvisd.js");

const jarvis = (path) => import(pathToFileURL(join(JARVIS, "dist/src", path)).href);
const yaml = () => createRequire(join(JARVIS, "package.json"))("yaml");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const proc = createProc();
const timing = { now: Date.now, sleep };

async function control() {
  const { connectControl } = await jarvis("daemon/control/client.js");
  const { nodeControlDeps } = await jarvis("daemon/control/deps.js");
  const { runDirectoryFor } = await jarvis("daemon/control/endpoint.js");
  const { readBuildId } = await jarvis("daemon/build-id.js");
  const runDirectory = runDirectoryFor({ platform: "linux", home: HOME });
  const build = readBuildId(join(JARVIS, "dist/build-stamp.json"));
  const deps = nodeControlDeps();
  return {
    runDirectory,
    connect: () => connectControl({ platform: "linux", runDirectory, build, deps }),
  };
}

/** Waits for a daemon that is still starting. */
async function connectWhenReady(limitMs = 90_000) {
  const { connect } = await control();
  const deadline = Date.now() + limitMs;
  for (;;) {
    try {
      return await connect();
    } catch (error) {
      const starting = error.code === "ENOENT" || error.code === "ECONNREFUSED";
      if (!starting || Date.now() >= deadline) throw error;
      await sleep(200);
    }
  }
}

const readText = (path) => {
  try {
    return fs.readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
};

const rm = (path) => fs.rmSync(path, { recursive: true, force: true });

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(1000, () => done(false));
  });
}

/** A server's output goes to its own log, restarted when it has grown large. */
function openLog(path) {
  const big = fs.existsSync(path) && fs.statSync(path).size > 5 * 1024 * 1024;
  return fs.openSync(path, big ? "w" : "a", 0o600);
}

function launch(bin, args, log) {
  const fd = openLog(log);
  const child = spawn(bin, args, { stdio: ["ignore", fd, fd] });
  fs.closeSync(fd);
  const exited = new Promise((resolve) => {
    child.once("error", () => resolve(127));
    child.once("exit", (code, signal) => resolve(code ?? signal));
  });
  return { pid: child.pid, exited, kill: (signal) => child.kill(signal) };
}

/** Made once and kept with the data it opens, which outlives an image update. */
function databasePassword() {
  const path = join(SERVICE_DATA, "db-password");
  const kept = readText(path)?.trim();
  if (kept) return kept;
  const made = randomBytes(18).toString("hex");
  fs.mkdirSync(SERVICE_DATA, { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${path}.new`, `${made}\n`, { mode: 0o600 });
  fs.renameSync(`${path}.new`, path);
  return made;
}

const serviceDeps = {
  exists: fs.existsSync,
  mkdir: (path) => fs.mkdirSync(path, { recursive: true, mode: 0o700 }),
  rm,
  rename: fs.renameSync,
  readFile: (path) => fs.readFileSync(path, "utf8"),
  writeFile: fs.writeFileSync,
  spawn: launch,
  run: (bin, args, log) => launch(bin, args, log).exited,
  portOpen,
  password: databasePassword,
  query: (bin, args, input, env = {}) =>
    new Promise((resolve) => {
      const child = execFile(
        bin,
        args,
        { env: { ...process.env, ...env }, timeout: 30_000 },
        (error, stdout) => resolve({ code: error ? 1 : 0, stdout }),
      );
      child.stdin.end(input);
    }),
  kill: (pid, signal) => {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  },
  startTime: proc.startTime,
  treeKb: proc.treeKb,
  count: proc.count,
  tail: (path) => (readText(path) ?? "").trim().split("\n").slice(-5).join("\n").slice(-800),
  uid: process.getuid(),
  ...timing,
};

const services = () => createServices(SERVICE_DATA, serviceDeps);

const mergePacks = () =>
  applyPacks("/", () => {
    // Built from what is on disk, so they are made again here rather than shipped by a pack.
    for (const [bin, args] of [
      ["/usr/sbin/ldconfig", []],
      ["/usr/bin/fc-cache", ["-s"]],
    ]) {
      if (fs.existsSync(bin)) execFileSync(bin, args, { stdio: "ignore" });
    }
  });

function configurePnpm() {
  const path = join(HOME, ".config/pnpm/rc");
  const text = ensurePnpmCopy(readText(path));
  if (text === undefined) return;
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(`${path}.new`, text);
  fs.renameSync(`${path}.new`, path);
}

/** Asks `run`. Without it there is no process that could keep the answer true. */
function ask(request) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(SOCKET);
    let text = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk) => {
      text += chunk;
    });
    socket.on("error", (error) => {
      const down = error.code === "ENOENT" || error.code === "ECONNREFUSED";
      reject(
        down ? Object.assign(new Error("Jarvis is not running"), { code: "not-running" }) : error,
      );
    });
    socket.on("end", () => {
      try {
        const { ok, ...rest } = JSON.parse(text);
        if (ok) resolve(rest);
        else reject(Object.assign(new Error(rest.message), { code: rest.error }));
      } catch {
        reject(new Error("Jarvis stopped while answering"));
      }
    });
  });
}

async function listen(deps) {
  fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
  if (
    await ask({ op: "ping" }).then(
      () => true,
      () => false,
    )
  ) {
    throw Object.assign(new Error("Jarvis is already running"), { code: "already-running" });
  }
  rm(SOCKET);
  const server = createServer((socket) => {
    let text = "";
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on("data", async (chunk) => {
      text += chunk;
      const end = text.indexOf("\n");
      if (end === -1) {
        if (text.length > 4096) socket.destroy();
        return;
      }
      const line = text.slice(0, end);
      text = "";
      socket.end(`${JSON.stringify(await answer(line, deps))}\n`);
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(SOCKET, resolve);
  });
  return server;
}

const handlers = {
  async setup(args) {
    mergePacks();
    configurePnpm();
    const password = readPassword(args, {
      env: PASSWORD,
      home: HOME,
      realPath: fs.realpathSync,
      fileMode: (path) => fs.statSync(path).mode,
      readFile: (path) => fs.readFileSync(path, "utf8"),
      rm: fs.unlinkSync,
    });
    // The image's /root is copied to the phone once, so make sure of it on every setup.
    fs.mkdirSync(join(HOME, "projects"), { recursive: true });
    return setup(
      { password },
      {
        connect: async () => (await control()).connect(),
        startDaemon: async () => {
          const child = spawn(process.execPath, [CLI, "run"], { stdio: "ignore" });
          const exited = new Promise((resolve) => child.once("exit", resolve));
          (await connectWhenReady()).close();
          return async () => {
            child.kill("SIGTERM");
            await exited;
          };
        },
        readConfigText: () => readText(CONFIG),
        parseYaml: (text) => yaml().parse(text),
        randomPassword: () => randomBytes(24).toString("base64url"),
        createStarter,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      },
    );
  },

  async run() {
    mergePacks();
    configurePnpm();
    // Before jarvisd, which hands it to DbGate.
    databasePassword();
    const owned = services();
    const log = (line) => console.log(`[phone] ${line}`);
    const server = await listen({
      services: owned,
      connect: () => connectWhenReady(),
      log,
      ...timing,
    });
    const { runDirectory } = await control();
    const { daemonAnswers } = await jarvis("daemon/control/liveness.js");
    const { nodeControlDeps } = await jarvis("daemon/control/deps.js");
    const lock = await cleanStaleDaemonLock(runDirectory, {
      daemonAnswers: () => daemonAnswers("linux", runDirectory, nodeControlDeps()),
      readFile: readText,
      startTime: proc.startTime,
      rm,
    });
    if (lock === "running") {
      server.close();
      throw Object.assign(new Error("A jarvisd is already running"), { code: "already-running" });
    }
    const code = await supervise({
      spawnDaemon: () => {
        const child = spawn(process.execPath, [CLI, "run"], { stdio: "inherit" });
        return {
          exited: new Promise((resolve) => child.once("exit", (c) => resolve(c ?? 1))),
          kill: (signal) => child.kill(signal),
        };
      },
      services: owned,
      onSignal: (listener) => {
        for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, listener);
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
    });
    server.close();
    process.exit(code);
  },

  pair: (args) => ask({ op: "pair", name: args.name }),

  async service(args) {
    // Listing is true without `run`: it reads what is installed and which processes live.
    if (args.action === "list") {
      const owned = services();
      return { services: owned.list(), processes: owned.processes() };
    }
    return ask({ op: "service", action: args.action, name: args.name });
  },

  async project(args) {
    if (args.action === "clone") return clone(args);
    return edit(args.name, args.path);
  },

  async packs() {
    return mergePacks();
  },

  // The pairing with a laptop was removed: everything it sent goes.
  async "secrets-wipe"(args) {
    const { createSecretsStore } = await jarvis("phone-secrets-store.js");
    const { editAgentsThroughDaemon } = await jarvis("phone-setup-phone.js");
    const store = createSecretsStore({
      home: HOME,
      env: () => process.env,
      projects: () => ({}),
      editAgents: editAgentsThroughDaemon(HOME, async () => (await control()).connect()),
    });
    const { removed, failed } = await store.wipe(args.source);
    if (failed > 0) {
      throw Object.assign(new Error("Some secrets could not be removed"), { code: "secrets-left" });
    }
    return { removed };
  },
};

async function edit(name, path) {
  const { parseConfig } = await jarvis("config.js");
  return editProject(name, path, {
    connect: async () => (await control()).connect(),
    readConfigText: () => readText(CONFIG),
    writeConfig: (text) => {
      fs.mkdirSync(dirname(CONFIG), { recursive: true });
      fs.writeFileSync(`${CONFIG}.new`, text, { mode: 0o600 });
      fs.renameSync(`${CONFIG}.new`, CONFIG);
    },
    parseDocument: (text) => yaml().parseDocument(text),
    validate: parseConfig,
    isDirectory: (path) => fs.statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false,
  });
}

function createStarter() {
  const folder = join(HOME, "projects/phone");
  fs.mkdirSync(folder, { recursive: true });
  try {
    const readme =
      "A scratch project on this phone: open a terminal here to sign in or try things.\n";
    fs.writeFileSync(join(folder, "README.md"), readme, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  if (!fs.existsSync(join(folder, ".git"))) {
    execFileSync("git", ["init", "-q", "-b", "main", folder], { stdio: "ignore" });
  }
  return folder;
}

async function clone(args) {
  const platform = fs.realpathSync(join(JARVIS, "node_modules/@jarvis/platform"));
  const accounts = await import(pathToFileURL(join(platform, "dist/github-account.js")).href);
  return cloneProject(args, {
    ...githubTools({
      env: process.env,
      cwd: HOME,
      githubAccounts: accounts.githubAccounts,
      setRepoGithubUser: accounts.setRepoGithubUser,
    }),
    root: join(HOME, "projects"),
    projects: () => yaml().parse(readText(CONFIG) ?? "")?.projects ?? {},
    exists: (path) => fs.lstatSync(path, { throwIfNoEntry: false }) !== undefined,
    mkdir: (path) => fs.mkdirSync(path, { recursive: true }),
    rm,
    rename: fs.renameSync,
    add: edit,
  });
}

process.exitCode = await main(process.argv.slice(2), handlers, (line) => console.log(line));
