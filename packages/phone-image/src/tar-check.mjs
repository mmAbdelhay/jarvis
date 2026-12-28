// Reads a gzip tar the way the phone's installer must be able to: refuses link targets that
// Android's tar would cut, and any name that would leave the root.
import { createReadStream } from "node:fs";
import { posix } from "node:path";
import { createGunzip } from "node:zlib";

export const LINK_LIMIT = 100;
const BLOCK = 512;

const text = (buffer) => {
  const end = buffer.indexOf(0);
  return buffer.subarray(0, end === -1 ? buffer.length : end).toString("utf8");
};

/** GNU writes large numbers in base 256 with the top bit set. */
function number(field) {
  if (field[0] & 0x80) return [...field.subarray(1)].reduce((n, byte) => n * 256 + byte, 0);
  return Number.parseInt(text(field).trim() || "0", 8);
}

function paxRecords(data) {
  const out = {};
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(32, at);
    const length = Number(data.subarray(at, space).toString());
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    out[record.slice(0, eq)] = record.slice(eq + 1);
    at += length;
  }
  return out;
}

/** Yields { name, link, type, size } for every real entry. */
export async function* entries(source) {
  let pending = Buffer.alloc(0);
  let skip = 0;
  let meta;
  let extended = {};
  for await (const chunk of source) {
    let data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    for (;;) {
      if (skip > 0) {
        const n = Math.min(skip, data.length);
        skip -= n;
        data = data.subarray(n);
        if (skip > 0) break;
      }
      if (meta) {
        const padded = Math.ceil(meta.size / BLOCK) * BLOCK;
        if (data.length < padded) break;
        const body = data.subarray(0, meta.size);
        if (meta.type === "L") extended.path = text(body);
        else if (meta.type === "K") extended.linkpath = text(body);
        else if (meta.type === "x") Object.assign(extended, paxRecords(body));
        data = data.subarray(padded);
        meta = undefined;
        continue;
      }
      if (data.length < BLOCK) break;
      const header = data.subarray(0, BLOCK);
      data = data.subarray(BLOCK);
      if (header.every((byte) => byte === 0)) continue;
      const type = String.fromCharCode(header[156] || 48);
      const size = number(header.subarray(124, 136));
      if ("LKxg".includes(type)) {
        meta = { type, size };
        continue;
      }
      // GNU tar puts other fields where ustar keeps the name's prefix.
      const ustar = text(header.subarray(257, 263)) === "ustar" && header[262] === 0;
      const prefix = ustar ? text(header.subarray(345, 500)) : "";
      const name = text(header.subarray(0, 100));
      const real = Number(extended.size ?? size);
      yield {
        name: extended.path ?? (prefix ? `${prefix}/${name}` : name),
        link: extended.linkpath ?? text(header.subarray(157, 257)),
        type,
        size: real,
      };
      extended = {};
      skip = type === "0" || type === "7" ? Math.ceil(real / BLOCK) * BLOCK : 0;
    }
    pending = Buffer.from(data);
  }
  if (pending.length || skip || meta) throw new Error("The archive is cut short");
}

const clean = (name) => name.replace(/^(\.\/)+/, "").replace(/\/+$/, "");

const leaves = (path) => path.startsWith("/") || path.split("/").includes("..");

/**
 * Problems with one entry. `links` collects the symbolic links seen (seed it with the base's for a
 * pack): nothing may be written through one.
 */
export function problems(entry, links) {
  const name = clean(entry.name);
  const out = [];
  if (leaves(name)) return [`${entry.name}: the name leaves the root`];
  const parts = name.split("/");
  for (let i = 1; i < parts.length; i++) {
    if (links.has(parts.slice(0, i).join("/"))) out.push(`${name}: passes through a symbolic link`);
  }
  if (entry.type !== "2") {
    links.delete(name);
    if (entry.type === "1" && leaves(clean(entry.link))) {
      out.push(`${name}: hard link leaves the root`);
    }
    return out;
  }
  links.add(name);
  if (Buffer.byteLength(entry.link) > LINK_LIMIT) {
    out.push(`${name}: link target longer than ${LINK_LIMIT} characters`);
  }
  // An absolute target is inside the guest's root; a relative one must not climb above it.
  if (!entry.link.startsWith("/")) {
    const to = posix.normalize(posix.join(posix.dirname(name), entry.link));
    if (to === ".." || to.startsWith("../")) out.push(`${name}: link leaves the root`);
  }
  return out;
}

export async function checkArchive(path, baseLinks = new Set()) {
  const links = new Set(baseLinks);
  const found = [];
  let count = 0;
  let unpackedBytes = 0;
  for await (const entry of entries(createReadStream(path).pipe(createGunzip()))) {
    count++;
    unpackedBytes += entry.size;
    found.push(...problems(entry, links));
  }
  return { count, unpackedBytes, links, problems: found };
}
