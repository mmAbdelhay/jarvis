// `pnpm sim <command>`: starts, stops and drives the sim world (sim-world.mjs). See
// docs/develop/sim-peer.md. Test tooling only: it signs in against a fake GitHub.
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { LOG_FILE, PORTS, SIM, STATE_FILE } from "./sim-world.mjs";

const WORLD = fileURLToPath(new URL("./sim-world.mjs", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const [cmd, ...args] = process.argv.slice(2);

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const readState = async () => {
  try {
    return JSON.parse(await readFile(STATE_FILE, "utf8"));
  } catch {
    return undefined;
  }
};
const call = async (name, list = []) => {
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${PORTS.control}/cmd`, {
      method: "POST",
      body: JSON.stringify({ cmd: name, args: list }),
    });
  } catch {
    throw new Error("the sim world is not running: `pnpm sim start`");
  }
  const body = await response.json();
  if (!body.ok) throw new Error(body.error);
  return body.result;
};
const print = (value) => console.log(JSON.stringify(value, null, 2));

async function start() {
  const existing = await readState();
  if (existing?.pid && alive(existing.pid)) {
    if (!args.includes("--fresh")) {
      console.log("the sim world is already running");
      return print(existing);
    }
    await call("stop");
    for (let i = 0; i < 60 && alive(existing.pid); i++) await sleep(500);
  }
  await mkdir(SIM, { recursive: true });
  if (args.includes("--foreground")) {
    const { serve } = await import("./sim-world.mjs");
    return serve({ fresh: args.includes("--fresh"), auto: !args.includes("--no-auto") });
  }
  const log = openSync(LOG_FILE, "a");
  const child = spawn(
    process.execPath,
    [WORLD, "serve", ...args.filter((a) => a === "--fresh" || a === "--no-auto")],
    { detached: true, stdio: ["ignore", log, log] },
  );
  child.unref();
  closeSync(log);
  for (let i = 0; i < 180; i++) {
    await sleep(500);
    const state = await readState();
    if (state?.ready && state.pid === child.pid) {
      console.log("the sim world is up (log: ~/.jarvis-sim/sim.log)");
      return print(state);
    }
    if (!alive(child.pid)) break;
  }
  throw new Error(`the sim world did not start; see ${LOG_FILE}`);
}

async function stop() {
  const state = await readState();
  if (!state?.pid || !alive(state.pid)) {
    console.log("the sim world is not running");
    return;
  }
  await call("stop").catch(() => {});
  for (let i = 0; i < 90 && alive(state.pid); i++) await sleep(500);
  if (alive(state.pid)) throw new Error(`pid ${state.pid} is still running`);
  console.log("the sim world is stopped");
}

async function status() {
  const state = await readState();
  if (!state?.pid || !alive(state.pid)) return console.log("the sim world is not running");
  print(await call("status"));
}

try {
  if (cmd === undefined || cmd === "help") {
    console.log(
      "usage: pnpm sim start [--fresh] [--no-auto] | stop | status | desktop | connect | pair | approve-pair\n" +
        "  say <text> | reply <text> [--root id] | typing [--thread] | burst <n> | mention\n" +
        "  pr open <url> | pr request-changes|fixed|approve|merged | call-miss | file <MB> | image\n" +
        '  task share "<title>" [--assign you|gaber] [--owner gaber|you] [--subs n] | task status todo|doing|blocked|done\n' +
        "  task sub <n> done | task assign you|gaber|none | task owner you|gaber | task unshare | task flood <n>\n" +
        '  fixroom join | fixroom file <n> | fixroom status <task> claimed|done|confirmed|open | fixroom block <task> "<reason>"\n' +
        "  edit-last <text> | react <emoji> | auto on|off\n  rpc <channel> [json]   (a raw call to the you daemon)",
    );
  } else if (cmd === "start") await start();
  else if (cmd === "stop") await stop();
  else if (cmd === "status") await status();
  else if (cmd === "pair") console.log((await call("pair")).uri);
  else {
    const result = await call(cmd, args);
    if (cmd === "connect") {
      console.log(`connected; conversation ${result.conv}`);
      if (result.pairing.error) console.log(`no pairing link: ${result.pairing.error}`);
      else {
        console.log(`pairing link (expires in ${result.pairing.expiresInSeconds}s):`);
        console.log(result.pairing.uri);
        console.log(`owner password for the phone: ${result.pairing.ownerPassword}`);
      }
    } else print(result);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
