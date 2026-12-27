#!/usr/bin/env node
// Checks the built archives in throwaway containers. Not part of `pnpm test`: it needs Docker and
// the archives.
//
//   node packages/phone-image/test/container.mjs --dist <folder build.mjs wrote>
//
// The base archive is imported as it will be unpacked on the phone, the packs are unpacked over it,
// and programs start with the environment the app gives. No network, no published port, no folder
// of the host mounted.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({ options: { dist: { type: "string" }, keep: { type: "string" } } });
const dist = resolve(values.dist);
const manifests = readdirSync(dist)
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(join(dist, f), "utf8")));
const latest = (name) => {
  const found = manifests
    .filter((m) => m.name === name)
    .map((m) => m.version)
    .sort()
    .at(-1);
  if (!found) throw new Error(`No ${name} in ${dist}`);
  return join(dist, `${name}-${found}.tar.gz`);
};

const docker = (args, options = {}) =>
  execFileSync("docker", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });

const IMAGE = "jarvis-phone-test";
/** What modules/phone-linux starts a program with. */
const ENV = [
  "/usr/bin/env",
  "-i",
  "HOME=/root",
  "TERM=xterm-256color",
  "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  "LANG=C.UTF-8",
  "TMPDIR=/tmp",
];

function start(packs) {
  const id = docker([
    "run",
    "-d",
    "--init",
    "--platform",
    "linux/arm64",
    "--network",
    "none",
    "--cpus",
    "4",
    "--memory",
    "6g",
    "-v",
    "/root",
    "-v",
    "/var/lib/jarvis",
    "-w",
    "/root",
    IMAGE,
    "/usr/bin/sleep",
    "infinity",
  ]).trim();
  for (const pack of packs) {
    docker(["cp", latest(`jarvis-phone-pack-${pack}`), `${id}:/tmp/pack.tar.gz`]);
    docker(["exec", id, "tar", "-xzf", "/tmp/pack.tar.gz", "-C", "/"]);
    docker(["exec", id, "rm", "/tmp/pack.tar.gz"]);
  }
  return id;
}

/** The package database after merging, order aside, and whether apt still accepts it. */
function database(id) {
  const merged = JSON.parse(docker(["exec", id, ...ENV, "jarvis-phone", "packs"]));
  const audit = docker(["exec", id, "dpkg", "--audit"]);
  docker(["exec", id, "apt-get", "check"]);
  const status = docker(["exec", id, "cat", "/var/lib/dpkg/status"])
    .split("\n\n")
    .filter(Boolean)
    .sort()
    .join("\n\n");
  return { merged, audit, status };
}

docker(["import", "--platform", "linux/arm64", latest("jarvis-phone-base"), IMAGE]);
const containers = [];
let failed = false;
try {
  const main = start(["php", "go", "browser", "editor", "copilot", "codex"]);
  containers.push(main);
  const other = start(["codex", "copilot", "editor", "browser", "go", "php"]);
  containers.push(other);
  const a = database(main);
  const b = database(other);
  const orderOk = a.status === b.status && a.audit === "" && b.audit === "";
  console.log(`${orderOk ? "PASS" : "FAIL"} packs in either order: ${JSON.stringify(a.merged)}`);
  if (!orderOk) console.log(a.audit, b.audit);
  failed = !orderOk;

  // The base alone: the browser command must say what is missing.
  const bare = start([]);
  containers.push(bare);
  const script = [
    "jarvis-phone setup >/dev/null",
    "(jarvis-phone run >/dev/null 2>&1 &)",
    "for i in $(seq 1 100); do [ -S .jarvis-phone/browser/control.sock ] && break; sleep 0.2; done",
    "cd projects/phone && jarvis-browser run x.js 2>&1",
  ].join("; ");
  const said = docker(["exec", bare, ...ENV, "bash", "-c", `${script}; true`]).trim();
  const missing = said.includes("browser pack is not installed");
  console.log(`${missing ? "PASS" : "FAIL"} jarvis-browser without its pack: ${said}`);
  failed ||= !missing;

  docker(["cp", join(here, "inside.mjs"), `${main}:/tmp/inside.mjs`]);
  docker(["cp", join(here, "fake-gh.mjs"), `${main}:/tmp/fake-gh.mjs`]);
  try {
    docker(["exec", main, ...ENV, "node", "/tmp/inside.mjs"], {
      stdio: "inherit",
      timeout: 900_000,
    });
  } catch {
    failed = true;
  }
  // Kept after a failure too: these show what the page looked like.
  if (values.keep) {
    for (const shot of ["arabic.png", "editor.png", "database.png"]) {
      const target = join(dirname(resolve(values.keep)), shot);
      try {
        docker(["cp", `${main}:/tmp/${shot}`, target], { stdio: "pipe" });
      } catch {}
    }
  }
} finally {
  for (const id of containers) docker(["rm", "-f", "-v", id]);
  docker(["rmi", IMAGE]);
}
process.exitCode = failed ? 1 : 0;
