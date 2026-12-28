// A pack is only files, unpacked over the base image. The few files every package shares (the dpkg
// database, users, triggers) cannot travel as files: the second pack would replace the first one's.
// Each pack instead carries the entries it added, under var/lib/jarvis-phone/packs/<name>/, and
// they are merged here, entry by entry, so packs can be applied in any order.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const STATE = "var/lib/jarvis-phone";

/** Files merged by entry, never shipped whole in a pack. `kind` picks how. */
export const MERGED = {
  "var/lib/dpkg/status": "package",
  "var/lib/apt/extended_states": "package",
  "var/cache/debconf/config.dat": "debconf",
  "var/cache/debconf/templates.dat": "debconf",
  "var/cache/debconf/passwords.dat": "debconf",
  "etc/passwd": "account",
  "etc/shadow": "account",
  "etc/group": "group",
  "etc/gshadow": "group",
  "etc/shells": "line",
  "var/lib/dpkg/statoverride": "line",
  "var/lib/dpkg/triggers/File": "line",
};

/** Other trigger interest files are lists of package names, shared the same way. */
export function mergeKind(path) {
  if (Object.hasOwn(MERGED, path)) return MERGED[path];
  if (/^var\/lib\/dpkg\/triggers\/[^/]+$/.test(path) && !/\/(Lock|Unincorp)$/.test(path)) {
    return "line";
  }
  return undefined;
}

const field = (stanza, name) => new RegExp(`^${name}: (.*)$`, "m").exec(stanza)?.[1] ?? "";

const stanzaKey = {
  package: (s) => `${field(s, "Package")}:${field(s, "Architecture")}`,
  debconf: (s) => field(s, "Name"),
};

function entries(text, kind) {
  const split = kind === "package" || kind === "debconf" ? /\n{2,}/ : /\n/;
  return text
    .split(split)
    .map((e) => e.replace(/\n+$/, ""))
    .filter(Boolean);
}

function keyOf(entry, kind) {
  if (stanzaKey[kind]) return stanzaKey[kind](entry);
  if (kind === "account" || kind === "group") return entry.split(":")[0];
  return entry;
}

/** The entries of `after` that `before` does not have word for word. */
export function addedEntries(before, after, kind) {
  const old = new Set(entries(before, kind));
  return join_(
    entries(after, kind).filter((e) => !old.has(e)),
    kind,
  );
}

function join_(list, kind) {
  if (list.length === 0) return "";
  const separator = kind === "package" || kind === "debconf" ? "\n\n" : "\n";
  return `${list.join(separator)}${separator}`;
}

/** `fragment` laid over `current`: the same key is replaced in place, a new one is appended. */
export function mergeEntries(current, fragment, kind) {
  const out = new Map(entries(current, kind).map((e) => [keyOf(e, kind), e]));
  for (const entry of entries(fragment, kind)) {
    const key = keyOf(entry, kind);
    const had = out.get(key);
    out.set(key, kind === "group" && had !== undefined ? mergeMembers(had, entry) : entry);
  }
  return join_([...out.values()], kind);
}

/** Two packs can each add a user to the same group; neither may lose it. */
function mergeMembers(a, b) {
  const left = a.split(":");
  const right = b.split(":");
  const last = right.length - 1;
  right[last] = [...new Set([...(left[last] ?? "").split(","), ...right[last].split(",")])]
    .filter(Boolean)
    .join(",");
  return right.join(":");
}

const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");

function replace(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  // Renamed into place: a phone switched off mid-write must not leave half a package database.
  writeFileSync(`${path}.new`, text, { mode: existsSync(path) ? undefined : 0o644 });
  renameSync(`${path}.new`, path);
}

/**
 * Merges every unpacked pack not merged yet. `run` refreshes the caches that are built from the
 * files on disk (and so are never shipped).
 */
export function applyPacks(root, run = () => {}) {
  const base = JSON.parse(read(join(root, STATE, "base.json")) || "{}");
  const folder = join(root, STATE, "packs");
  const names = existsSync(folder) ? readdirSync(folder).sort() : [];
  const result = { installed: [], applied: [], mismatched: [] };
  for (const name of names) {
    const pack = JSON.parse(read(join(folder, name, "pack.json")) || "{}");
    // A pack built against other base packages could need libraries this base does not have.
    if (pack.baseId !== base.baseId) {
      result.mismatched.push(name);
      continue;
    }
    result.installed.push(name);
    const marker = join(root, STATE, "applied", name);
    // Once only: merging again after the user upgraded a package would put the old entry back.
    if (read(marker) === pack.version) continue;
    const fragments = join(folder, name, "merge");
    for (const path of listFiles(fragments)) {
      const kind = mergeKind(path);
      if (kind === undefined) continue;
      const target = join(root, path);
      replace(target, mergeEntries(read(target), read(join(fragments, path)), kind));
    }
    replace(marker, pack.version);
    result.applied.push(name);
  }
  if (result.applied.length > 0) run();
  return result;
}

function listFiles(folder, prefix = "") {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? listFiles(join(folder, e.name), `${prefix}${e.name}/`)
      : [`${prefix}${e.name}`],
  );
}
