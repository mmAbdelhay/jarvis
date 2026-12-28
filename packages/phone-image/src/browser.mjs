#!/usr/bin/env node
// `jarvis-browser`: runs a Playwright script signed in as the person is in the app's browser.
//
// Two Chromiums cannot share a profile folder, so jarvisd closes its own and lends the project's
// profile for as long as this command holds the connection. Nothing is exported and no debugging
// port is opened: the script starts Chromium on the profile itself, over Playwright's own pipe.
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const USAGE = "jarvis-browser run [--project <name>] <script.js> [arguments…]";

const REASONS = {
  "no-project": "This folder is in no Jarvis project. Run inside one, or pass --project <name>.",
  "in-use": "Another jarvis-browser script holds the browser. Wait for it to end.",
  "no-pack": "The browser pack is not installed. Add it in the app: This phone, Packs.",
  "not-running": "Jarvis on this phone is stopping.",
};
const HOLDER_WAIT_MS = 10_000;

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command !== "run") return undefined;
  let project;
  if (rest[0] === "--project") {
    project = rest[1];
    if (!project) return undefined;
    rest.splice(0, 2);
  }
  const [script, ...args] = rest;
  return script && !script.startsWith("--") ? { project, script, args } : undefined;
}

/** Holds the connection open: closing it is what gives the profile back. */
function acquire(path, request) {
  return new Promise((done, fail) => {
    const socket = createConnection(path);
    let text = "";
    socket.setEncoding("utf8");
    socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk) => {
      text += chunk;
      const end = text.indexOf("\n");
      if (end === -1) return;
      try {
        done({ socket, answer: JSON.parse(text.slice(0, end)) });
      } catch {
        fail(new Error("Jarvis answered badly"));
      }
    });
    socket.on("error", () => fail(new Error("Jarvis is not running on this phone.")));
    socket.on("close", () => fail(new Error("Jarvis closed the connection")));
  });
}

/** Processes still on the profile: Chromium ends a moment after the script that started it. */
export function holders(profile, proc = "/proc") {
  let names;
  try {
    names = readdirSync(proc);
  } catch {
    return [];
  }
  return names
    .filter((name) => /^\d+$/.test(name))
    .filter((name) => {
      try {
        return readFileSync(join(proc, name, "cmdline"), "utf8").includes(
          `--user-data-dir=${profile}`,
        );
      } catch {
        return false;
      }
    })
    .map(Number);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const signal = (pid, name) => {
  try {
    process.kill(pid, name);
  } catch {
    // Already gone.
  }
};

export async function main(
  argv,
  { env = process.env, cwd = process.cwd(), print = console.error } = {},
) {
  const wanted = parseArgs(argv);
  if (!wanted) {
    print(USAGE);
    return 2;
  }
  const path = join(env.HOME || "/root", ".jarvis-phone/browser/control.sock");
  let held;
  try {
    held = await acquire(path, { op: "acquire", project: wanted.project, cwd });
  } catch (error) {
    print(error.message);
    return 1;
  }
  const { socket, answer } = held;
  if (!answer.ok) {
    socket.destroy();
    print(REASONS[answer.reason] ?? "Jarvis could not lend the browser.");
    return 1;
  }
  const child = spawn(process.execPath, [resolve(cwd, wanted.script), ...wanted.args], {
    cwd,
    // Its own group, so that everything it started ends with it.
    detached: true,
    stdio: "inherit",
    env: {
      ...env,
      JARVIS_BROWSER_PROFILE: answer.profile,
      JARVIS_BROWSER_OPTIONS: JSON.stringify(answer.options),
    },
  });
  const stop = () => signal(-child.pid, "SIGKILL");
  const forwarded = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const name of forwarded) process.on(name, stop);
  // jarvisd stopping takes its scripts with it.
  socket.once("close", stop);
  const code = await new Promise((done) => {
    child.once("error", () => done(1));
    child.once("exit", (status) => done(status ?? 1));
  });
  socket.off("close", stop);
  stop();
  const deadline = Date.now() + HOLDER_WAIT_MS;
  while (holders(answer.profile).length > 0 && Date.now() < deadline) await sleep(100);
  for (const pid of holders(answer.profile)) signal(pid, "SIGKILL");
  for (const name of forwarded) process.off(name, stop);
  socket.destroy();
  return code;
}

// Started through a link in /usr/local/bin, so compare what the link points to.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
