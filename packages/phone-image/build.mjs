#!/usr/bin/env node
// Builds the phone image from this working tree:
//
//   node packages/phone-image/build.mjs --out <folder> [--version <v>]
//
// Writes <name>-<version>.tar.gz, .sha256 and .json (the manifest) for the base and each pack.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkArchive } from "./src/tar-check.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "../..");

/**
 * What the image is built from. Documents are left out, and of apps/ only the manifests the
 * lockfile needs, so editing the phone app does not rebuild (or break) the image.
 */
export function wanted(path) {
  if (/^(docs|design|\.github|packages\/phone-image)\//.test(path)) return false;
  return !path.startsWith("apps/") || path.endsWith("/package.json");
}

function sourceArchive(context) {
  const listed = execFileSync("git", ["ls-files", "-z", "-co", "--exclude-standard"], {
    cwd: repo,
    maxBuffer: 64 * 1024 * 1024,
  })
    .toString()
    .split("\0")
    // A file deleted and not yet committed is still listed.
    .filter((p) => p && wanted(p) && lstatSync(join(repo, p), { throwIfNoEntry: false }));
  const list = join(context, "files");
  writeFileSync(
    list,
    listed
      .sort()
      .map((p) => `${p}\0`)
      .join(""),
  );
  execFileSync("tar", ["--no-xattrs", "-cf", join(context, "src.tar"), "--null", "-T", list], {
    cwd: repo,
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  rmSync(list);
}

function sha256(path) {
  return new Promise((done, fail) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("error", fail)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => done(hash.digest("hex")));
  });
}

/** Checks one archive and writes it, its checksum and its manifest to `out`. */
async function publish({ built, part, version, out, baseLinks = new Set() }) {
  const archive = join(built, `${part}.tar.gz`);
  const checked = await checkArchive(archive, baseLinks);
  if (checked.problems.length > 0) {
    throw new Error(`${part}:\n${checked.problems.slice(0, 20).join("\n")}`);
  }
  const name = part === "base" ? "jarvis-phone-base" : `jarvis-phone-pack-${part}`;
  const file = `${name}-${version}.tar.gz`;
  const info = JSON.parse(readFileSync(join(built, `${part}.json`), "utf8"));
  const manifest = {
    name,
    version,
    file,
    sha256: await sha256(archive),
    bytes: statSync(archive).size,
    unpackedBytes: checked.unpackedBytes,
    entries: checked.count,
    arch: "arm64",
    ...info,
  };
  // The temporary folder may be on another volume than the output.
  copyFileSync(archive, join(out, `${file}.part`));
  renameSync(join(out, `${file}.part`), join(out, file));
  writeFileSync(join(out, `${file}.sha256`), `${manifest.sha256}  ${file}\n`);
  writeFileSync(join(out, `${name}-${version}.json`), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`PUBLISHED ${file}  ${manifest.bytes} bytes  ${manifest.sha256}`);
  return { links: checked.links };
}

async function main() {
  const { values } = parseArgs({
    options: { out: { type: "string" }, version: { type: "string" } },
  });
  if (!values.out) throw new Error("usage: build.mjs --out <folder> [--version <v>]");
  const out = resolve(values.out);
  const desktop = JSON.parse(readFileSync(join(repo, "packages/desktop/package.json"), "utf8"));
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 12);
  const version = values.version ?? `${desktop.version}-${stamp}`;
  // The app's installer accepts no other shape.
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(version)) throw new Error("Bad version");

  const work = mkdtempSync(join(tmpdir(), "jarvis-phone-image-"));
  try {
    const context = join(work, "context");
    mkdirSync(join(context, "image"), { recursive: true });
    sourceArchive(context);
    for (const folder of ["dbgate", "editor-extension"]) {
      mkdirSync(join(context, folder));
      for (const name of readdirSync(join(here, folder))) {
        copyFileSync(join(here, folder, name), join(context, folder, name));
      }
    }
    for (const name of readdirSync(join(here, "src"))) {
      if (/\.(mjs|md)$/.test(name))
        copyFileSync(join(here, "src", name), join(context, "image", name));
    }
    const docker = (...extra) =>
      execFileSync(
        "docker",
        [
          "build",
          "-f",
          join(here, "Dockerfile"),
          "--build-arg",
          `VERSION=${version}`,
          ...extra,
          context,
        ],
        { stdio: "inherit" },
      );
    mkdirSync(out, { recursive: true });
    const stages = (...targets) => {
      // One stage after another: BuildKit would otherwise run them all at once.
      for (const target of targets) docker("--target", target);
    };
    const output = (target, folder) => {
      docker("--target", target, "--output", `type=local,dest=${folder}`);
      return folder;
    };

    // The base is published as soon as it is built, before the packs.
    stages("jarvis", "os", "base");
    const baseOut = output("out-base", join(work, "base"));
    const base = await publish({ built: baseOut, part: "base", version, out });
    stages("mysql", "php", "go", "browser", "editor", "copilot", "codex");
    const packOut = output("out", join(work, "packs"));
    // A pack is checked against the links it will be unpacked over.
    for (const part of ["php", "go", "browser", "editor", "copilot", "codex"]) {
      await publish({ built: packOut, part, version, out, baseLinks: base.links });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
