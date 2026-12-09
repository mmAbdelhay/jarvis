// Manual two-instance test harness (not shipped, not run in CI).
//
// Starts a fake GitHub, a local rendezvous and TWO Jarvis desktop apps, each
// under its own scratch HOME and Electron --user-data-dir, so neither touches
// the real ~/.config/jarvis, ~/.claude or the user's running Jarvis.
// Each app gets a Chrome DevTools port (9301 = alice, 9302 = bob) so a script
// can drive and screenshot the renderer.
//
//   pnpm --filter @jarvis/desktop build && node packages/desktop/scripts/twin-test.mjs
//
// Writes the state (homes, ports) to $TWIN_STATE (default /tmp/jt/state.json).
// Ctrl-C / SIGTERM stops both apps and removes nothing (inspect, then rm -r /tmp/jt).
import { spawn, execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const desktop = fileURLToPath(new URL("..", import.meta.url));
const { fakeGithub, seedConfig } = await import(
  join(desktop, "dist/src/daemon/collab-e2e-support.js")
);
const { startNodeRendezvous } = await import("@jarvis/rendezvous/node");

// The real path: on macOS /tmp is a symlink to /private/tmp, and a project reached through a
// symlink is not what a user's checkout under /Users looks like.
const root =
  process.env.TWIN_ROOT ?? (process.platform === "darwin" ? "/private/tmp/jt" : "/tmp/jt");
const users = { alice: "Alice Test", bob: "Bob Test" };
const github = await fakeGithub(users);
// Connect from GitHub (beta 2): they follow each other, so each sees the other under From GitHub
// once that one turns on "Let people find me on GitHub".
github.follow("alice", "bob");
github.follow("bob", "alice");
const rendezvous = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
// TWIN_TWO_RELAYS=1: bob gets his own relay, so every message between them crosses two relays
// (each listens on its own home relay and reaches the other through the other's).
const bobRendezvous =
  process.env.TWIN_TWO_RELAYS === "1"
    ? await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] })
    : rendezvous;

const electron = require("electron");
const apps = [];
const state = { rendezvous: rendezvous.url, bobRendezvous: bobRendezvous.url, users: {} };
let port = Number(process.env.TWIN_PORT_BASE ?? 9301);
for (const login of Object.keys(users)) {
  const home = join(root, login);
  const project = join(home, "proj");
  await mkdir(project, { recursive: true });
  // Same git remote on both sides, so both map to one room / project key.
  const git = (...args) => execFileSync("git", args, { cwd: project, stdio: "ignore" });
  git("init", "-q");
  git("remote", "add", "origin", "https://github.com/jarvis-test/shared-proj.git");
  await writeFile(
    join(project, "README.md"),
    `# shared project (${login})\n\nhello from ${login}\n`,
  );
  git("-c", "user.email=t@t", "-c", "user.name=t", "add", ".");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
  await seedConfig(
    home,
    github.forLogin(login),
    { url: login === "bob" ? bobRendezvous.url : rendezvous.url },
    {
      projects: { shared: project },
    },
  );
  const devtools = port++;
  const child = spawn(
    electron,
    [
      desktop,
      `--user-data-dir=${join(home, "ud")}`,
      `--remote-debugging-port=${devtools}`,
      // TWIN_FAKE_MEDIA=1: Chromium's fake camera and microphone, no OS permission prompt.
      ...(process.env.TWIN_FAKE_MEDIA === "1"
        ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]
        : []),
    ],
    {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        JARVIS_TWIN: login,
        ...(process.env.TWIN_FAKE_MEDIA === "1" ? { JARVIS_TWIN_FAKE_MEDIA: "1" } : {}),
      },
      stdio: ["ignore", "inherit", "inherit"],
    },
  );
  apps.push(child);
  state.users[login] = { home, project, devtools, pid: child.pid };
}
await writeFile(process.env.TWIN_STATE ?? join(root, "state.json"), JSON.stringify(state, null, 2));
console.log(JSON.stringify(state));

const stop = async () => {
  for (const app of apps) app.kill("SIGTERM");
  await rendezvous.close();
  if (bobRendezvous !== rendezvous) await bobRendezvous.close();
  await github.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
