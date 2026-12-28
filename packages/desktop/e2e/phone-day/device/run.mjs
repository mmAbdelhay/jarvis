#!/usr/bin/env node
// The day on a real phone. Nothing is assumed about which phone or app: both are required.
//
//   node packages/desktop/e2e/phone-day/device/run.mjs <serial> <app id> [options] [scene…]
//
// --contact <name> --project <name> --project2 <name> --pr-url <url> --laptop-off
// --toggle-network --out <folder outside the repository>
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adbDevice } from "./adb.mjs";
import { createDriver, report } from "./driver.mjs";
import { SCENES } from "./scenes.mjs";

export function parseArgs(argv) {
  const options = { scenes: [] };
  const values = {
    "--contact": "contact",
    "--project": "project",
    "--project2": "project2",
    "--pr-url": "prUrl",
    "--out": "out",
  };
  const switches = { "--laptop-off": "laptopOff", "--toggle-network": "toggleNetwork" };
  const plain = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (values[argv[i]]) options[values[argv[i]]] = argv[++i];
    else if (switches[argv[i]]) options[switches[argv[i]]] = true;
    else if (argv[i].startsWith("--")) throw new Error(`unknown option ${argv[i]}`);
    else plain.push(argv[i]);
  }
  [options.serial, options.app, ...options.scenes] = plain;
  if (!options.serial || !/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(options.app ?? "")) {
    throw new Error("usage: run.mjs <serial> <app id> [options] [scene…]");
  }
  return options;
}

export const insideRepo = (folder) => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");
  return !relative(root, resolve(folder)).startsWith("..");
};

async function main() {
  const options = parseArgs(process.argv.slice(2));
  // Screenshots show real chats and code: never into the repository.
  if (options.out && insideRepo(options.out))
    throw new Error("--out must be outside the repository");
  const out = options.out ?? mkdtempSync(join(tmpdir(), "phone-day-device-"));
  mkdirSync(out, { recursive: true });
  const driver = createDriver(adbDevice(options.serial, options.app, out));
  const results = [];
  for (const [name, work] of SCENES) {
    if (options.scenes.length && !options.scenes.some((s) => name.includes(s))) continue;
    const result = await driver.scene(name, (skip) => work(driver, options, skip));
    console.log(
      `${result.ok ? "ok  " : "FAIL"} ${name}: ${result.taps} taps, ${result.seconds} s, ${result.flags.length} flags${result.error ? ` (${result.error})` : ""}`,
    );
    results.push(result);
  }
  const path = join(out, "report.md");
  writeFileSync(path, report(results, options.app));
  console.log(`Report: ${path}`);
  process.exitCode = results.every((r) => r.ok) ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(2);
  });
}
