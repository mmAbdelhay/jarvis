#!/usr/bin/env node
// Writes the recipes the desktop app builds a phone's image from, out of an image build.mjs made
// and that was tested. Run at release time, after `pnpm exec tsc -b`:
//
//   node packages/phone-image/recipe.mjs --images <folder> --cache <folder> --out <folder>
//
// Every file of the image is looked up by its content in the makers' own downloads. What is in none
// of them (Jarvis itself, files a package's setup wrote) is carried: <part>.carry.tar.gz.
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { assemble, members, unpacked } from "../desktop/dist/src/phone-image/assemble.js";
import { fetchSource } from "../desktop/dist/src/phone-image/fetch.js";
import { dockerfileSources, loadedBytes } from "./recipe-sources.mjs";
import { padding, readTar, TAR_END, tarHeader } from "../desktop/dist/src/phone-image/tar.js";

const here = dirname(fileURLToPath(import.meta.url));
// A quarter of a second per address, the default, is too short for a slow connection.
setDefaultAutoSelectFamilyAttemptTimeout(5_000);

const DEBIAN = "https://deb.debian.org/debian";
const LISTS = [
  [`${DEBIAN}/dists/trixie/main/binary-arm64/Packages.xz`, DEBIAN],
  [`${DEBIAN}/dists/trixie-updates/main/binary-arm64/Packages.xz`, DEBIAN],
  [
    "https://deb.debian.org/debian-security/dists/trixie-security/main/binary-arm64/Packages.xz",
    "https://deb.debian.org/debian-security",
  ],
];
const REGISTRIES = ["registry-1.docker.io/library/node", "public.ecr.aws/docker/library/node"];

/** Other people's programs Jarvis may not hand on: each person's laptop fetches them itself. */
const NEVER_CARRIED = /^opt\/(claude|copilot)\//;
const JARVIS = /^(opt\/jarvis|usr\/local\/lib\/jarvis-phone)\//;
/** PHP comes from a package source that deletes a version when the next is out, so it is carried. */
const VANISHES = /^usr\/(bin\/php[\d.]+|lib\/php\/.+\.so)$/;
const MAX_OTHER_FILE = 1_500_000;
const MAX_OTHER_TOTAL = 40_000_000;

/** Python writes these again, and they would only fit files with the same time stamp. */
const dropped = (path) => /(^|\/)__pycache__(\/|$)/.test(path);
/** MySQL's programs are the maker's, without their debug symbols. */
const TRIMMED = /^opt\/mysql\//;

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const get = async (url, headers = {}) => {
  for (let left = 5; ; left--) {
    try {
      const answer = await fetch(url, { headers, signal: AbortSignal.timeout(300_000) });
      if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
      return Buffer.from(await answer.arrayBuffer());
    } catch (error) {
      if (left === 0) throw new Error(`${url}: ${error.message}`, { cause: error });
      await new Promise((done) => setTimeout(done, 2_000));
    }
  }
};

async function layerSources(dockerfile) {
  const index = /node:24-trixie-slim@(sha256:[0-9a-f]{64})/.exec(dockerfile)[1];
  const [host, ...rest] = REGISTRIES[0].split("/");
  const repository = rest.join("/");
  const { token } = JSON.parse(
    await get(
      `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${repository}:pull`,
    ),
  );
  const manifest = async (digest) => {
    const body = await get(`https://${host}/v2/${repository}/manifests/${digest}`, {
      authorization: `Bearer ${token}`,
      accept:
        "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, " +
        "application/vnd.docker.distribution.manifest.list.v2+json, " +
        "application/vnd.docker.distribution.manifest.v2+json",
    });
    if (`sha256:${sha256(body)}` !== digest) throw new Error("The registry sent another manifest");
    return JSON.parse(body);
  };
  let found = await manifest(index);
  if (found.manifests) {
    const arm = found.manifests.find(
      ({ platform }) => platform.os === "linux" && platform.architecture === "arm64",
    );
    found = await manifest(arm.digest);
  }
  return found.layers.map(({ digest, size }) => ({
    kind: "tar",
    urls: REGISTRIES.map((place) => `oci://${place}@${digest}`),
    sha256: digest.slice(7),
    bytes: size,
  }));
}

/** Only Debian's own: it keeps every version for good. Other archives' packages are carried. */
async function debSources(packages) {
  const known = new Map();
  for (const [list, root] of LISTS) {
    const pieces = [];
    for await (const piece of unpacked(Readable.from([await get(list)]))) pieces.push(piece);
    for (const stanza of Buffer.concat(pieces).toString("utf8").split("\n\n")) {
      const field = (name) => new RegExp(`^${name}: (.*)$`, "m").exec(stanza)?.[1];
      known.set(`${field("Package")}=${field("Version")}`, {
        kind: "deb",
        urls: [`${root}/${field("Filename")}`],
        sha256: field("SHA256"),
        bytes: Number(field("Size")),
      });
    }
  }
  return packages.flatMap((name) => known.get(name) ?? []);
}

function npmSources() {
  const { packages } = JSON.parse(readFileSync(join(here, "dbgate/package-lock.json"), "utf8"));
  return Object.values(packages)
    .filter((entry) => entry.resolved && !entry.dev)
    .map((entry) => ({ kind: "tar", urls: [entry.resolved], integrity: entry.integrity }));
}

/** Fetches what is not in the cache yet and fills in checksum and size. */
async function bring(source, cache) {
  const known = join(cache, `${sha256(source.urls[0])}.source.json`);
  if (existsSync(known)) Object.assign(source, JSON.parse(readFileSync(known, "utf8")));
  else {
    const here = source.sha256 && join(cache, source.sha256);
    if (here && existsSync(here)) source.bytes = statSync(here).size;
    if (source.integrity || source.bytes === undefined) {
      const body = await get(source.urls[0]);
      const sum = sha256(body);
      if (source.sha256 && source.sha256 !== sum) throw new Error(`${source.urls[0]}: checksum`);
      const [algorithm, expected] = (source.integrity ?? "").split(/-(.*)/);
      if (expected && createHash(algorithm).update(body).digest("base64") !== expected) {
        throw new Error(`${source.urls[0]}: integrity`);
      }
      Object.assign(source, { sha256: sum, bytes: body.length });
      writeFileSync(join(cache, sum), body);
    }
    const { urls, sha256: sum, bytes } = source;
    writeFileSync(known, JSON.stringify({ urls, sha256: sum, bytes }));
  }
  delete source.integrity;
  const path = await fetchSource(source, cache, {
    fetch,
    signal: AbortSignal.timeout(30 * 60_000),
    got: () => {},
  });
  if (source.kind === "deb" && source.urls.length === 1) {
    const sha1 = createHash("sha1").update(readFileSync(path)).digest("hex");
    source.urls.push(`https://snapshot.debian.org/file/${sha1}`);
  }
  return path;
}

async function inParallel(items, count, work) {
  const queue = items.entries();
  await Promise.all(
    Array.from({ length: count }, async () => {
      for (const [index, item] of queue) await work(item, index);
    }),
  );
}

/** name, sum and size of every file in a source; kept, as reading them all takes minutes. */
async function contents(source, path) {
  const kept = `${path}.contents.json`;
  if (existsSync(kept)) return JSON.parse(readFileSync(kept, "utf8"));
  const out = [];
  if (source.kind === "file") out.push(["", source.sha256, source.bytes]);
  else {
    for await (const member of members(
      source.kind,
      createReadStream(path, { highWaterMark: 1 << 20 }),
    )) {
      if (member.type !== "0") continue;
      const hash = createHash("sha256");
      for await (const piece of member.body) hash.update(piece);
      out.push([member.name, hash.digest("hex"), member.size]);
    }
  }
  writeFileSync(kept, JSON.stringify(out));
  return out;
}

async function trimSizes(sources, paths) {
  const out = new Map();
  for (const [from, source] of sources.entries()) {
    if (!/\/mysql-/.test(source.urls[0])) continue;
    for await (const member of members(
      source.kind,
      createReadStream(paths[from], { highWaterMark: 1 << 20 }),
    )) {
      if (member.type !== "0" || member.size < 4096) continue;
      const pieces = [];
      let length = 0;
      for await (const piece of member.body) {
        pieces.push(piece);
        length += piece.length;
        if (length >= 4096) break;
      }
      const header = Buffer.concat(pieces);
      if (header.toString("latin1", 0, 4) !== "\x7fELF") continue;
      const inside = member.name.replace(/^[^/]+\//, "");
      out.set(`opt/mysql/${inside}`, { from, member: member.name, size: loadedBytes(header) });
    }
  }
  return out;
}

async function writeRecipe({ archive, info, sources, paths, index, trims, out, mtime }) {
  const part = info.kind === "base" ? "base" : info.name.replace("jarvis-phone-pack-", "");
  const folders = [];
  const links = [];
  const files = [];
  const carried = new Map();
  for await (const entry of readTar(unpacked(createReadStream(archive)))) {
    const path = entry.name.replace(/\/+$/, "");
    if (path === "" || dropped(path)) continue;
    if (entry.type === "5") folders.push([path, entry.mode]);
    else if (entry.type === "2") links.push([path, entry.link]);
    else if (entry.type === "0") {
      const pieces = [];
      const hash = createHash("sha256");
      const wantsBody = entry.size <= 60_000_000;
      for await (const piece of entry.body) {
        hash.update(piece);
        if (wantsBody) pieces.push(Buffer.from(piece));
      }
      const sum = hash.digest("hex");
      const places = index.get(sum) ?? [];
      // Many packages hold the same licence text: the one at the same place reads best.
      const place = places.find(([, member]) => path.endsWith(member)) ?? places[0];
      const file = { path, mode: entry.mode, size: entry.size };
      if (place) files.push({ ...file, from: place[0], member: place[1] });
      else if (TRIMMED.test(path) && trims.has(path)) {
        files.push({ ...file, ...trims.get(path), trim: true });
      } else {
        if (NEVER_CARRIED.test(path)) throw new Error(`${path} may not be carried`);
        if (!JARVIS.test(path) && !VANISHES.test(path) && entry.size > MAX_OTHER_FILE) {
          throw new Error(`${path} (${entry.size} bytes) is in no known download`);
        }
        carried.set(sum, Buffer.concat(pieces));
        files.push({ ...file, from: -1, member: sum, other: !JARVIS.test(path) });
      }
    } else throw new Error(`${path}: a ${entry.type} cannot be in a recipe`);
  }
  const other = files.filter((file) => file.other);
  const otherBytes = other.reduce((n, file) => n + file.size, 0);
  if (otherBytes > MAX_OTHER_TOTAL) throw new Error(`${part}: ${otherBytes} bytes carried`);
  for (const file of files) delete file.other;

  // Only the sources this part takes something from.
  const used = [...new Set(files.map((file) => file.from).filter((from) => from >= 0))].sort(
    (a, b) => a - b,
  );
  const place = new Map(used.map((from, at) => [from, at]));
  for (const file of files) if (file.from >= 0) file.from = place.get(file.from);

  const carry = [];
  for (const [sum, body] of [...carried].sort(([a], [b]) => (a < b ? -1 : 1))) {
    carry.push(
      tarHeader({ path: sum, type: "0", mode: 0o644, size: body.length, mtime }),
      body,
      padding(body.length),
    );
  }
  const carryPath = join(out, `${part}.carry.tar.gz`);
  writeFileSync(carryPath, gzipSync(Buffer.concat([...carry, TAR_END]), { level: 9 }));

  const { file: _file, sha256: _sum, bytes: _bytes, ...manifest } = info;
  const recipe = {
    format: 1,
    manifest: { ...manifest, entries: folders.length + files.length + links.length },
    tar: { sha256: "", bytes: 0 },
    packedBytes: 0,
    mtime,
    sources: used.map((from) => sources[from]),
    folders: folders.sort(([a], [b]) => (a < b ? -1 : 1)),
    files: files.sort((a, b) => (a.path < b.path ? -1 : 1)),
    links: links.sort(([a], [b]) => (a < b ? -1 : 1)),
  };
  recipe.manifest.unpackedBytes = files.reduce((n, file) => n + file.size, 0);
  // Made once here, which gives the checksum every laptop must reach.
  let bytes = 0;
  const built = await assemble(
    recipe,
    {
      sources: used.map((from) => paths[from]),
      carried: carryPath,
      out: join(out, `${part}.tar.gz`),
    },
    {
      signal: new AbortController().signal,
      wrote: (n) => (bytes += n),
      learn: (sum) => (recipe.tar.sha256 = sum),
    },
  );
  recipe.tar.bytes = bytes;
  recipe.packedBytes = built.bytes;
  const packed = gzipSync(JSON.stringify(recipe), { level: 9 });
  writeFileSync(join(out, `${part}.recipe.json.gz`), packed);
  const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
  const download = recipe.sources.reduce((n, source) => n + source.bytes, 0);
  console.log(
    `${part}: ${files.length} files from ${used.length} downloads (${mb(download)}), ` +
      `carries ${mb(readFileSync(carryPath).length)} + recipe ${mb(packed.length)}, ` +
      `other people's files carried ${other.length} (${mb(otherBytes)}), archive ${mb(built.bytes)}`,
  );
}

async function main() {
  const { values } = parseArgs({
    options: {
      images: { type: "string" },
      cache: { type: "string" },
      out: { type: "string" },
      part: { type: "string", multiple: true },
    },
  });
  if (!values.images || !values.cache || !values.out) {
    throw new Error("usage: recipe.mjs --images <folder> --cache <folder> --out <folder>");
  }
  const [images, cache, out] = [values.images, values.cache, values.out].map((p) => resolve(p));
  for (const folder of [cache, out]) mkdirSync(folder, { recursive: true });
  const infos = readdirSync(images)
    .filter((name) => /^jarvis-phone-.*\.json$/.test(name))
    .map((name) => JSON.parse(readFileSync(join(images, name), "utf8")));
  const dockerfile = readFileSync(join(here, "Dockerfile"), "utf8");
  const packages = [...new Set(infos.flatMap((info) => info.packages ?? []))];
  const sources = [
    ...(await layerSources(dockerfile)),
    ...(await debSources(packages)),
    ...dockerfileSources(dockerfile),
    ...npmSources(),
  ];
  const paths = [];
  await inParallel(sources, 8, async (source, at) => {
    paths[at] = await bring(source, cache);
  });
  const index = new Map();
  for (const [from, source] of sources.entries()) {
    for (const [member, sum] of await contents(source, paths[from])) {
      const places = index.get(sum) ?? [];
      index.set(sum, places);
      if (places.length < 20) places.push([from, member]);
    }
  }
  const trims = await trimSizes(sources, paths);
  const mtime = Math.floor(Date.now() / 86_400_000) * 86_400;
  for (const info of infos) {
    const part = basename(info.name.replace(/^jarvis-phone-(pack-)?/, ""));
    if (values.part && !values.part.includes(part)) continue;
    const archive = join(images, info.file);
    await writeRecipe({ archive, info, sources, paths, index, trims, out, mtime });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
