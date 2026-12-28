// Runs inside the image build (never on a host). /roots holds whole filesystems: `os` (the base
// packages), `base` (os plus Jarvis) and one per pack (os plus its packages). The base archive is
// `base`; a pack archive is what its filesystem has that `os` does not.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addedEntries, mergeKind, STATE } from "./packs.mjs";

/** Whole folders never shipped (the empty folder is kept: /proc and /var/log must exist). */
const EMPTIED =
  /^(proc|sys|dev|tmp|run|var\/(lib\/apt\/lists|cache\/apt|cache\/fontconfig|log|lib\/mysql|lib\/redis)|usr\/share\/(man|info)|root\/\.(npm|cache))\//;
const BUILD_ONLY =
  /^(etc\/(resolv\.conf|hosts|hostname)|\.dockerenv|var\/lib\/dpkg\/(lock|lock-frontend|[a-z-]+-old)|var\/cache\/debconf\/.*-old)$/;
/** Built from the files present, so `jarvis-phone packs` makes it again after a pack. */
const PACK_ONLY =
  /^(etc\/ld\.so\.cache|var\/cache\/ldconfig\/.*|etc\/(passwd|group|shadow|gshadow|subuid|subgid)-)$/;

export function excluded(path, inPack) {
  if (EMPTIED.test(path) || BUILD_ONLY.test(path)) return true;
  // Of the documentation only the licence texts stay.
  if (/^usr\/share\/doc\/[^/]+\/./.test(path) && !/\/copyright$/.test(path)) return true;
  return inPack && PACK_ONLY.test(path);
}

/** path → stat and link target, for everything under root that may be shipped. */
export function walk(root, inPack) {
  const out = new Map();
  const visit = (folder) => {
    for (const name of readdirSync(join(root, folder))) {
      const path = folder ? `${folder}/${name}` : name;
      const stat = lstatSync(join(root, path));
      if (excluded(path, inPack) || stat.isSocket() || stat.isFIFO()) continue;
      const link = stat.isSymbolicLink() ? readlinkSync(join(root, path)) : undefined;
      out.set(path, { stat, link });
      if (stat.isDirectory()) visit(path);
    }
  };
  visit("");
  return out;
}

function same(a, b, rootA, rootB, path) {
  if (a.stat.mode !== b.stat.mode || a.stat.uid !== b.stat.uid || a.stat.gid !== b.stat.gid) {
    return false;
  }
  if (a.stat.isSymbolicLink()) return a.link === b.link;
  if (!a.stat.isFile()) return true;
  if (a.stat.size !== b.stat.size) return false;
  return readFileSync(join(rootA, path)).equals(readFileSync(join(rootB, path)));
}

/**
 * What the pack adds to `os`. Folders only when new: a changed mode on a shared one would depend on
 * the order of unpacking.
 */
export function diff(osRoot, packRoot) {
  const os = walk(osRoot, true);
  const pack = walk(packRoot, true);
  const files = [];
  const merged = [];
  for (const [path, entry] of pack) {
    const old = os.get(path);
    if (old && entry.stat.isDirectory() !== old.stat.isDirectory()) {
      throw new Error(`${path} is a folder in one image and not in the other`);
    }
    const changed =
      !old || (!entry.stat.isDirectory() && !same(old, entry, osRoot, packRoot, path));
    if (!changed) continue;
    if (mergeKind(path) && entry.stat.isFile()) merged.push(path);
    else files.push(path);
  }
  return { files: files.sort(), merged, removed: [...os.keys()].filter((p) => !pack.has(p)) };
}

/** What two packs would write differently. Such a file would depend on the unpack order. */
export function conflicts(packs) {
  const seen = new Map();
  const out = [];
  for (const { name, root, files } of packs) {
    for (const path of files) {
      const stat = lstatSync(join(root, path));
      if (stat.isDirectory()) continue;
      const full = join(root, path);
      const body = stat.isSymbolicLink() ? readlinkSync(full) : readFileSync(full);
      const signature = `${stat.mode}:${createHash("sha256").update(body).digest("hex")}`;
      const first = seen.get(path);
      if (first === undefined) seen.set(path, { name, signature });
      else if (first.signature !== signature) out.push(`${path} (${first.name}, ${name})`);
    }
  }
  return out;
}

function installedPackages(root) {
  return readFileSync(join(root, "var/lib/dpkg/status"), "utf8")
    .split("\n\n")
    .filter((s) => /^Status: install ok installed$/m.test(s))
    .map((s) => `${/^Package: (.*)$/m.exec(s)[1]}=${/^Version: (.*)$/m.exec(s)[1]}`)
    .sort();
}

function archive(root, paths, target) {
  const list = `${target}.list`;
  writeFileSync(list, paths.map((p) => `${p}\0`).join(""));
  execFileSync("tar", [
    "--format=gnu",
    "--numeric-owner",
    // Hard links are refused by the app sandbox, so each name carries its own copy.
    "--hard-dereference",
    "--no-recursion",
    "-I",
    "gzip -6 -n",
    "-cf",
    target,
    "-C",
    root,
    "--null",
    "-T",
    list,
  ]);
  rmSync(list);
}

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export function build({ roots, out, version, packs }) {
  const os = join(roots, "os");
  const base = join(roots, "base");
  const osPackages = installedPackages(os);
  const baseId = createHash("sha256").update(osPackages.join("\n")).digest("hex").slice(0, 16);
  mkdirSync(out, { recursive: true });

  const built = packs.map((name) => {
    const root = join(roots, name);
    return { name, root, ...diff(os, root) };
  });
  const clash = conflicts(built);
  // A pack must not replace what the base added either (Jarvis, jarvis-phone, gh, claude).
  const added = new Set(
    diff(os, base).files.filter((p) => !lstatSync(join(base, p)).isDirectory()),
  );
  for (const pack of built) {
    clash.push(...pack.files.filter((p) => added.has(p)).map((p) => `${p} (base, ${pack.name})`));
  }
  if (clash.length > 0) {
    throw new Error(`Files that would depend on the unpack order:\n${clash.join("\n")}`);
  }

  write(join(base, STATE, "base.json"), `${JSON.stringify({ baseId, version })}\n`);
  // The build's own copies of these two are left out by the walk; the phone rewrites resolv.conf.
  write(join(base, "etc/hosts"), "127.0.0.1 localhost\n::1 localhost ip6-localhost\n");
  write(join(base, "etc/resolv.conf"), "nameserver 1.1.1.1\nnameserver 8.8.8.8\n");
  const baseFiles = [...walk(base, false).keys(), "etc/hosts", "etc/resolv.conf"].sort();
  archive(base, baseFiles, join(out, "base.tar.gz"));
  const info = (name, value) => write(join(out, `${name}.json`), `${JSON.stringify(value)}\n`);
  info("base", { kind: "base", baseId, packages: installedPackages(base) });

  const had = new Set(osPackages);
  for (const { name, root, files, merged, removed } of built) {
    const folder = `${STATE}/packs/${name}`;
    const own = [];
    const add = (path, text) => {
      write(join(root, path), text);
      own.push(path);
    };
    add(`${folder}/pack.json`, `${JSON.stringify({ name, baseId, version })}\n`);
    for (const path of merged) {
      const before = existsSync(join(os, path)) ? readFileSync(join(os, path), "utf8") : "";
      const fragment = addedEntries(
        before,
        readFileSync(join(root, path), "utf8"),
        mergeKind(path),
      );
      if (fragment) add(`${folder}/merge/${path}`, fragment);
    }
    archive(root, [...files, ...own].sort(), join(out, `${name}.tar.gz`));
    const packages = installedPackages(root).filter((p) => !had.has(p));
    // Files an upgrade renamed stay on the phone: a pack can only add and replace.
    info(name, { kind: "pack", baseId, packages, notRemoved: removed.length });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [roots, out, version, ...packs] = process.argv.slice(2);
  build({ roots, out, version, packs });
}
