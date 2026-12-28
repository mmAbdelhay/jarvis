#!/usr/bin/env node
// Runs the day's scenes, each in its own throwaway container with no network, over the built
// packages of this checkout. See docs/develop/phone-day.md.
//
//   node packages/desktop/e2e/phone-day/run.mjs [scene…] [--no-build] [--jobs N]
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const args = process.argv.slice(2);
const image = process.env.PHONE_DAY_IMAGE ?? "jarvis-ao-base:413";
const jobsAt = args.indexOf("--jobs");
// At most three containers: each runs up to three cores.
const jobs = Math.min(3, Number(jobsAt === -1 ? 3 : args[jobsAt + 1]) || 3);
const wanted = args.filter((a, i) => !a.startsWith("--") && !(jobsAt !== -1 && i === jobsAt + 1));
const all = readdirSync(join(here, "scenes"))
  .filter((f) => f.endsWith(".mjs"))
  .map((f) => f.slice(0, -4))
  .sort();
const scenes = wanted.length ? all.filter((s) => wanted.some((w) => s.includes(w))) : all;
if (scenes.length === 0) {
  console.error(`No scene matches. Scenes: ${all.join(", ")}`);
  process.exit(2);
}
const run = (command, argv, options = {}) =>
  execFileSync(command, argv, { cwd: root, stdio: "inherit", ...options });

if (!args.includes("--no-build")) {
  try {
    run("pnpm", ["exec", "tsc", "-b"]);
  } catch {
    console.warn("The type check failed; the scenes run over what it could emit.");
  }
}

const out = mkdtempSync(join(tmpdir(), "phone-day-"));
const over = join(out, "over");
const put = (from, to) => {
  if (!existsSync(from)) throw new Error(`${from} is missing: build first`);
  cpSync(from, join(over, to), {
    recursive: true,
    dereference: true,
    filter: (path) => !/\.(map|d\.ts|d\.cts)$|\.test\.js$/.test(path),
  });
};
for (const name of ["wire", "core", "platform", "remote", "rendezvous"]) {
  const to = `opt/jarvis/node_modules/@jarvis/${name}`;
  put(join(root, "packages", name, "dist"), `${to}/dist`);
  put(join(root, "packages", name, "package.json"), `${to}/package.json`);
}
put(join(root, "packages/desktop/dist"), "opt/jarvis/dist");
put(join(root, "packages/phone-image/src"), "usr/local/lib/jarvis-phone");
for (const folder of ["lib", "fakes", "scenes"]) put(join(here, folder), `opt/day/${folder}`);
// The phone app's own sync code, as the app runs it.
const esbuildDir = readdirSync(join(root, "node_modules/.pnpm")).find((d) => /^esbuild@/.test(d));
for (const module of [
  "people-sync",
  "secrets-sync",
  "memory-sync",
  "own-todos-sync",
  "transfer",
  "move-work",
]) {
  run(join(root, "node_modules/.pnpm", esbuildDir, "node_modules/esbuild/bin/esbuild"), [
    `apps/mobile/src/lib/${module}.ts`,
    "--bundle",
    "--format=esm",
    "--log-level=warning",
    `--outfile=${join(over, `opt/day/app/${module}.mjs`)}`,
  ]);
}
run("tar", ["--no-mac-metadata", "--no-xattrs", "-czf", join(out, "over.tgz"), "-C", over, "."], {
  env: { ...process.env, COPYFILE_DISABLE: "1" },
});

function scene(name) {
  return new Promise((done) => {
    let text = "";
    const container = `phone-day-${process.pid}-${name}`;
    const child = spawn("docker", [
      "run",
      "--rm",
      "--init",
      "--name",
      container,
      "--network",
      "none",
      "--cpus",
      "2",
      "--platform",
      "linux/arm64",
      "-v",
      `${join(out, "over.tgz")}:/tmp/over.tgz:ro`,
      image,
      "/bin/bash",
      "-c",
      `export HOME=/root PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 SHELL=/bin/bash
       tar -xzf /tmp/over.tgz --no-same-owner --no-overwrite-dir -C / && cd /root && exec timeout 420 node /opt/day/lib/scene.mjs ${name}`,
    ]);
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (d) => {
        text += d;
      });
    // Only the container this run started.
    const timer = setTimeout(
      () => spawn("docker", ["kill", container], { stdio: "ignore" }),
      480_000,
    );
    child.on("close", (code) => {
      clearTimeout(timer);
      writeFileSync(join(out, `${name}.log`), text);
      const line = text.split("\n").findLast((l) => l.startsWith("PHONE-DAY-RESULT "));
      const result = line
        ? JSON.parse(line.slice(17))
        : {
            scene: name,
            steps: [
              {
                title: "scene did not finish",
                ok: false,
                error: `exit ${code}: ${text.slice(-800)}`,
              },
            ],
            skipped: [],
            problems: [],
          };
      console.log(
        `\n== ${name} (${result.seconds ?? "?"}s)\n${text
          .split("\n")
          .filter((l) => /^ {2}(ok|FAIL|skip|note) /.test(l))
          .join("\n")}`,
      );
      done(result);
    });
  });
}

const queue = [...scenes];
const results = [];
await Promise.all(
  Array.from({ length: jobs }, async () => {
    while (queue.length) results.push(await scene(queue.shift()));
  }),
);
results.sort((a, b) => a.scene.localeCompare(b.scene));
writeFileSync(join(out, "report.json"), JSON.stringify(results, null, 2));
rmSync(over, { recursive: true, force: true });
let failed = 0;
console.log("\nscene                 passed failed skipped seconds");
for (const r of results) {
  const bad = r.steps.filter((s) => !s.ok).length;
  failed += bad;
  console.log(
    `${r.scene.padEnd(22)}${String(r.steps.length - bad).padEnd(7)}${String(bad).padEnd(7)}${String(r.skipped.length).padEnd(8)}${r.seconds ?? "?"}`,
  );
}
console.log(`\nLogs and report.json: ${out}`);
process.exit(failed ? 1 : 0);
