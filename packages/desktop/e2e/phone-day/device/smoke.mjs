#!/usr/bin/env node
// Is this phone all right? Opens every main screen, runs one line in a terminal of the phone itself,
// and has the phone's Linux start each of its programs. The phone stays unlocked for it.
//
//   node packages/desktop/e2e/phone-day/device/smoke.mjs <serial> <app id> [--project <name>] [--out <folder>]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { adbDevice } from "./adb.mjs";
import { createDriver, report } from "./driver.mjs";
import { insideRepo, parseArgs } from "./run.mjs";
import { home, newTerminal, say, SCREENS } from "./scenes.mjs";

const PROGRAMS = new URL("./programs.sh", import.meta.url);
const PROGRAMS_MS = 12 * 60_000;

/** What programs.sh sent back. Nothing at all is a failure too. */
export function programResults(text) {
  const lines = text.split("\n").filter((line) => /^(PASS|FAIL|SKIP) /.test(line));
  const of = (kind) => lines.filter((line) => line.startsWith(kind));
  return {
    lines,
    failed: of("FAIL"),
    skipped: of("SKIP"),
    ok: of("PASS").length > 0 && of("FAIL").length === 0,
  };
}

/** The window in front, by name. */
const focus = (adb) => /mCurrentFocus=.*/.exec(adb("shell", "dumpsys", "window"))?.[0] ?? "";

/** Hands the phone the script and takes its answer, over the cable only. */
async function cable(adb) {
  let answered;
  const answer = new Promise((done) => {
    answered = done;
  });
  const server = createServer((request, response) => {
    if (request.method !== "POST") return response.end(readFileSync(PROGRAMS));
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      response.end();
      answered(body);
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  adb("reverse", `tcp:${port}`, `tcp:${port}`);
  return {
    url: `http://127.0.0.1:${port}`,
    answer,
    close() {
      server.close();
      adb("reverse", "--remove", `tcp:${port}`);
    },
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.out && insideRepo(options.out))
    throw new Error("--out must be outside the repository");
  const out = options.out ?? mkdtempSync(join(tmpdir(), "phone-smoke-"));
  mkdirSync(out, { recursive: true });
  const adb = (...args) =>
    execFileSync("adb", ["-s", options.serial, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  const pid = () => {
    try {
      return adb("shell", "pidof", options.app);
    } catch {
      return "";
    }
  };
  const d = createDriver(adbDevice(options.serial, options.app, out));
  const results = [];
  const step = async (name, work) => {
    const result = await d.scene(name, work);
    const why = result.error ? `: ${result.error}` : "";
    console.log(`${result.ok ? "ok  " : "FAIL"} ${name} (${result.seconds} s)${why}`);
    results.push(result);
  };

  // Only the person can pass Jarvis's own lock, or the phone's. The phone's own Jarvis also takes a
  // while to start after an install, and asks again once it is up.
  const locked = () => /biometric|Keyguard|NotificationShade/i.test(focus(adb));
  const starting = () => d.seek(/^Starting Jarvis$/, { optional: true, timeout: 0 });
  adb("shell", "monkey", "-p", options.app, "-c", "android.intent.category.LAUNCHER", "1");
  let asked = false;
  await step("ready", async () => {
    for (let calm = 0, i = 0; calm < 2; i += 1) {
      if (i > 300) throw new Error("still locked or starting after ten minutes");
      await d.sleep(2000);
      if (locked()) {
        if (!asked) console.log("Unlock the phone, and Jarvis with your fingerprint. Waiting…");
        asked = true;
        calm = 0;
      } else calm = (await starting()) ? 0 : calm + 1;
    }
  });

  let started;
  await step("opens", async () => {
    await home(d);
    started = pid();
  });
  if (results.some((r) => !r.ok))
    throw new Error("Jarvis did not open, so nothing else was checked");
  for (const [name, open] of SCREENS) await step(name, () => open(d));

  const line = await cable(adb);
  try {
    await step("programs", async (skip) => {
      await newTerminal(d, options.project ?? "phone");
      await say(d, `curl -s ${line.url} | bash -s ${line.url}`);
      const late = new Promise((_, fail) => {
        const give = () => fail(new Error("the phone's Linux did not answer"));
        setTimeout(give, PROGRAMS_MS).unref();
      });
      const answer = await Promise.race([line.answer, late]);
      const { lines, failed, skipped, ok } = programResults(answer);
      writeFileSync(join(out, "programs.txt"), `${lines.join("\n")}\n`);
      for (const each of lines) console.log(`     ${each}`);
      for (const each of skipped) skip(each.slice(5));
      if (!ok) throw new Error(failed.length ? failed.join("; ") : "no program answered");
    });
  } finally {
    line.close();
  }
  await step("stayed-open", async () => {
    await home(d);
    if (!started || pid() !== started) throw new Error("the app closed or restarted on the way");
  });

  const path = join(out, "report.md");
  writeFileSync(path, report(results, options.app));
  const bad = results.filter((r) => !r.ok).length;
  console.log(bad ? `${bad} of ${results.length} failed` : `All ${results.length} steps passed`);
  console.log(`Report: ${path}`);
  process.exitCode = bad ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
