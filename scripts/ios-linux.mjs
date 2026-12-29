#!/usr/bin/env node
// Makes what the iPhone and iPad app needs to run Jarvis's Linux, into
// apps/mobile/modules/phone-linux/ios (Frameworks and Kit, both left out of git). Run it on a Mac
// before `expo prebuild`; without it the app builds and says the device cannot run Linux.
//
//   node scripts/ios-linux.mjs [--kit <folder with vmlinuz, initrd.img, release>]
//
// Needs Xcode, Rust with the targets aarch64-apple-ios and aarch64-apple-ios-sim, and Docker for the
// kit unless --kit names one already made.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** The virtual computer: https://github.com/oneamendez/crate, MPL-2.0, with ios/patches on top. */
const ENGINE = "https://github.com/oneamendez/crate.git";
const ENGINE_COMMIT = "cca0da32f559fbfa5adecc09635279d920f5db5a";
/** Its network: libslirp (BSD-3-Clause) and GLib (LGPL-2.1-or-later), as crate's own app ships them. */
const FRAMEWORKS =
  "https://github.com/oneamendez/crate-ios/releases/download/frameworks-2026.12.01/Frameworks.zip";
const FRAMEWORKS_SHA256 = "9e842d70ec8d95ef25ae3f9e54428800209c78854cb1b47767f0ecc907ccdea7";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const ios = join(repo, "apps/mobile/modules/phone-linux/ios");
const cache = join(repo, "node_modules/.cache/ios-linux");
const run = (file, args, options = {}) =>
  execFileSync(file, args, { stdio: ["ignore", "inherit", "inherit"], ...options });

const { values } = parseArgs({ options: { kit: { type: "string" } } });

function engine(out) {
  const source = join(cache, "crate");
  if (!existsSync(join(source, ".git"))) {
    mkdirSync(source, { recursive: true });
    run("git", ["init", "-q", source]);
    run("git", ["-C", source, "remote", "add", "origin", ENGINE]);
  }
  run("git", ["-C", source, "fetch", "-q", "--depth", "1", "origin", ENGINE_COMMIT]);
  run("git", ["-C", source, "checkout", "-q", "-f", ENGINE_COMMIT]);
  // `checkout -f` leaves files a patch added.
  run("git", ["-C", source, "clean", "-q", "-f", "crates"]);
  for (const patch of ["access-flag.patch", "sleep-in-a-file.patch"]) {
    run("git", ["-C", source, "apply", join(ios, "patches", patch)]);
  }
  const headers = join(cache, "headers/CrateEngine");
  rmSync(join(cache, "headers"), { recursive: true, force: true });
  mkdirSync(headers, { recursive: true });
  cpSync(join(source, "include/crate.h"), join(headers, "crate.h"));
  writeFileSync(
    join(headers, "module.modulemap"),
    'module CrateEngine {\n    header "crate.h"\n    export *\n}\n',
  );
  const libraries = [];
  for (const target of ["aarch64-apple-ios", "aarch64-apple-ios-sim"]) {
    run("cargo", ["build", "--locked", "-p", "crate-ffi", "--release", "--target", target], {
      cwd: source,
      env: { ...process.env, IPHONEOS_DEPLOYMENT_TARGET: "17.0" },
    });
    const folder = join(cache, target);
    mkdirSync(folder, { recursive: true });
    cpSync(join(source, "target", target, "release/libcrate_ffi.a"), join(folder, "libcrate.a"));
    libraries.push("-library", join(folder, "libcrate.a"), "-headers", join(cache, "headers"));
  }
  run("xcodebuild", [
    "-create-xcframework",
    ...libraries,
    "-output",
    join(out, "Crate.xcframework"),
  ]);
}

async function network(out) {
  const zip = join(cache, `${FRAMEWORKS_SHA256}.zip`);
  if (!existsSync(zip)) {
    const answer = await fetch(FRAMEWORKS);
    if (!answer.ok) throw new Error(`${FRAMEWORKS}: ${answer.status}`);
    const body = Buffer.from(await answer.arrayBuffer());
    if (createHash("sha256").update(body).digest("hex") !== FRAMEWORKS_SHA256) {
      throw new Error(`${FRAMEWORKS}: not the expected file`);
    }
    writeFileSync(zip, body);
  }
  const folder = mkdtempSync(join(tmpdir(), "jarvis-ios-linux-"));
  try {
    run("ditto", ["-x", "-k", zip, folder]);
    for (const name of ["Slirp.xcframework", "GLib.xcframework"]) {
      // CocoaPods names what it puts in the app after this folder, and an iPad, unlike most Macs,
      // does not find `slirp.framework` under `Slirp.framework`.
      cpSync(join(folder, "Frameworks", name), join(out, name.toLowerCase()), {
        recursive: true,
        verbatimSymlinks: true,
      });
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function kit(out) {
  if (values.kit) cpSync(values.kit, out, { recursive: true });
  else {
    const vm = join(repo, "packages/phone-image/vm");
    run("docker", ["build", "--platform", "linux/arm64", "-o", `type=local,dest=${out}`, vm]);
  }
  for (const name of ["vmlinuz", "initrd.img", "release"]) {
    if (!existsSync(join(out, name))) throw new Error(`The kit has no ${name}`);
  }
}

mkdirSync(cache, { recursive: true });
for (const name of ["Frameworks", "Kit"]) rmSync(join(ios, name), { recursive: true, force: true });
mkdirSync(join(ios, "Frameworks"), { recursive: true });
mkdirSync(join(ios, "Kit"), { recursive: true });
kit(join(ios, "Kit"));
await network(join(ios, "Frameworks"));
engine(join(ios, "Frameworks"));
console.log(
  `Linux ${readFileSync(join(ios, "Kit/release"), "utf8").trim()} is ready for the iOS app`,
);
