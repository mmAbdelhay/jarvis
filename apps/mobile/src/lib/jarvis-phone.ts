// Every word said to the phone's own Linux and every answer read back, so a change in the image
// (packages/phone-image) is corrected here alone. Each `jarvis-phone` command answers with one
// JSON line, the last of its output.

import type { RunResult } from "../phone-linux/phone-linux";

/** packages/phone-image/src/setup.mjs: not 7717, which a forward can give the laptop's bridge. */
export const PHONE_PORT = 7727;
export const PHONE_HOST = "127.0.0.1";

export const PROGRAM = "jarvis-phone";
export const RUN_ARGS = ["run"];

export const SETUP_TIMEOUT_MS = 180_000;
export const PAIR_TIMEOUT_MS = 100_000;
export const SERVICE_TIMEOUT_MS = 220_000;
export const USAGE_TIMEOUT_MS = 90_000;

const PLAIN = /^[A-Za-z0-9_-]+$/;
const NAME = /^[A-Za-z0-9 _-]+$/;

function quoted(value: string, allowed: RegExp): string {
  // Nothing else reaches a shell line: there is no escaping to get wrong.
  if (!allowed.test(value)) throw new Error("this phone: a value that cannot go on a command line");
  return `'${value}'`;
}

/** The variable cli.mjs reads: the run has no environment or input of its own to hand it in,
 *  and an argument of jarvis-phone would outlive the shell in every child's view. */
export function setupCommand(password: string): string {
  return `JARVIS_PHONE_PASSWORD=${quoted(password, PLAIN)} ${PROGRAM} setup`;
}

export function pairCommand(deviceName: string): string {
  return `${PROGRAM} pair ${quoted(deviceName, NAME)}`;
}

/** Merges what a pack's files cannot carry. The module runs it as the last step of adding one. */
export const APPLY_PACKS_COMMAND = `${PROGRAM} packs`;

/** packages/phone-image/build.mjs's parts besides the base. */
export const PACKS = ["php", "go", "browser", "editor", "copilot", "codex"] as const;
export type PackName = (typeof PACKS)[number];
export const isPackName = (name: unknown): name is PackName => PACKS.includes(name as PackName);

export const SERVICE_LIST_COMMAND = `${PROGRAM} service list`;

export function serviceCommand(action: "start" | "stop", name: string): string {
  return `${PROGRAM} service ${action} ${quoted(name, PLAIN)}`;
}

/** Guest processes are the traced ones: that keeps the app's own memory out of the sum. */
export const USAGE_COMMAND = [
  // On an iPhone or iPad (/run/jarvis-vm) this is a whole machine: the system and the work are two
  // disks there, and its own memory figures are the answer.
  `echo used $([ -d /run/jarvis-vm ] && df -kP / /root | awk 'NR>1{n+=$3} END{print n}' || du -skx --exclude=/proc --exclude=/sys --exclude=/dev / 2>/dev/null | cut -f1)`,
  `echo free $(df -kP /root | awk 'NR==2{print $4}')`,
  `echo memory $([ -d /run/jarvis-vm ] && awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{print t-a}' /proc/meminfo || for s in /proc/[0-9]*/status; do awk '/^TracerPid:/{t=$2} /^VmRSS:/{r=$2} END{if(t>0)print r+0}' "$s" 2>/dev/null; done | awk '{n+=$1} END{print n+0}')`,
  `echo total $(awk '/^MemTotal:/{print $2}' /proc/meminfo)`,
].join("; ");

export type Failure = { ok: false; code: string; message: string };

const MAX_MESSAGE = 300;

/** A message is shown and may be copied: no link with a secret in it. */
export function redact(text: string): string {
  return text.replace(/jarvis(-ao)?:\/\/\S*/g, "[link]").slice(0, MAX_MESSAGE);
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function answer(result: RunResult): { ok: true; body: Record<string, unknown> } | Failure {
  if (result.timedOut) return { ok: false, code: "timeout", message: "no answer in time" };
  const lines = result.output.split("\n").filter((line) => line.trim() !== "");
  let body: Record<string, unknown> = {};
  try {
    body = record(JSON.parse(lines[lines.length - 1] ?? ""));
  } catch {
    // Not quoted: what could not be read could be anything.
  }
  if (body.ok === true) return { ok: true, body };
  if (body.ok === false) {
    return {
      ok: false,
      code: typeof body.error === "string" ? body.error : "failed",
      message: redact(typeof body.message === "string" ? body.message : ""),
    };
  }
  return { ok: false, code: "unreadable", message: `exit ${result.exitCode}` };
}

export function parseSetup(
  result: RunResult,
): { ok: true; password: "set" | "kept" | "missing" } | Failure {
  const parsed = answer(result);
  if (!parsed.ok) return parsed;
  const { password } = parsed.body;
  return {
    ok: true,
    password: password === "set" || password === "kept" ? password : "missing",
  };
}

export function parsePair(result: RunResult): { ok: true; link: string } | Failure {
  const parsed = answer(result);
  if (!parsed.ok) return parsed;
  const { link } = parsed.body;
  if (typeof link !== "string") return { ok: false, code: "unreadable", message: "no link" };
  return { ok: true, link };
}

export type DatabaseSignIn = { user: string; password: string };

export type PhoneService = {
  name: string;
  running: boolean;
  port: number;
  memoryKb?: number;
  /** MySQL and MariaDB: root over TCP. */
  login?: DatabaseSignIn;
};

/** What a project's .env needs to reach a database on this phone. */
export function envBlock(port: number, login: DatabaseSignIn): string {
  return [
    "DB_HOST=127.0.0.1",
    `DB_PORT=${port}`,
    `DB_USERNAME=${login.user}`,
    `DB_PASSWORD=${login.password}`,
  ].join("\n");
}

export function parseServices(result: RunResult): { ok: true; services: PhoneService[] } | Failure {
  const parsed = answer(result);
  if (!parsed.ok) return parsed;
  const services: PhoneService[] = [];
  for (const item of Array.isArray(parsed.body.services) ? parsed.body.services : []) {
    const { name, running, port, memoryKb, login } = record(item);
    if (typeof name !== "string" || !PLAIN.test(name) || typeof port !== "number") continue;
    const service: PhoneService = { name, running: running === true, port };
    if (typeof memoryKb === "number") service.memoryKb = memoryKb;
    const { user, password } = record(login);
    if (typeof user === "string" && PLAIN.test(user) && typeof password === "string") {
      // It goes into a .env line as it is.
      if (PLAIN.test(password)) service.login = { user, password };
    }
    services.push(service);
  }
  return { ok: true, services };
}

export function parseServiceAction(result: RunResult): { ok: true } | Failure {
  const parsed = answer(result);
  return parsed.ok ? { ok: true } : parsed;
}

/** Removes everything a laptop sent to this phone (secrets-wipe.ts). A machine id. */
export function secretsWipeCommand(source: string): string {
  return `${PROGRAM} secrets-wipe ${quoted(source, /^[A-Za-z0-9._-]+$/)}`;
}

export type PhoneUsage = {
  usedKb?: number;
  freeKb?: number;
  memoryKb?: number;
  totalKb?: number;
};

const USAGE_KEYS = {
  used: "usedKb",
  free: "freeKb",
  memory: "memoryKb",
  total: "totalKb",
} as const;

export function parseUsage(result: RunResult): PhoneUsage {
  const usage: PhoneUsage = {};
  for (const match of result.output.matchAll(/^(used|free|memory|total) (\d+)$/gm)) {
    usage[USAGE_KEYS[match[1] as keyof typeof USAGE_KEYS]] = Number(match[2]);
  }
  return usage;
}

export type ImageSpec = {
  /** A file address or an https address of the .tar.gz. */
  source: string;
  sha256: string;
  version: string;
  unpackedBytes?: number;
};

const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export function imageFields(raw: Record<string, unknown>): Omit<ImageSpec, "source"> | undefined {
  const { version, sha256, unpackedBytes } = raw;
  if (typeof version !== "string" || !VERSION.test(version)) return undefined;
  if (typeof sha256 !== "string" || !SHA256.test(sha256.toLowerCase())) return undefined;
  const fields: Omit<ImageSpec, "source"> = { version, sha256: sha256.toLowerCase() };
  const size = Number(unpackedBytes);
  if (Number.isFinite(size) && size > 0) fields.unpackedBytes = size;
  return fields;
}

/** packages/phone-image/build.mjs names what it writes; the packs are not images of their own. */
const BASE_IMAGE = "jarvis-phone-base";

/** The image a manifest describes, sitting beside it. https only. */
function besideIt(raw: Record<string, unknown>, base: string): string | undefined {
  const named = typeof raw.url === "string" ? raw.url : raw.file;
  if (typeof named !== "string" || named === "") return undefined;
  try {
    const source = new URL(named, base).href;
    return source.startsWith("https://") ? source : undefined;
  } catch {
    return undefined;
  }
}

function manifestObject(text: string): Record<string, unknown> {
  try {
    return record(JSON.parse(text));
  } catch {
    return {};
  }
}

/** `{name?, version, sha256, unpackedBytes?, url? | file?}`. With `base`, the manifest's own address,
 *  the image is beside it and `source` is filled in; a picked manifest leaves it to the picked
 *  image file. */
export function parseManifest(
  text: string,
  base: string | undefined,
): (Omit<ImageSpec, "source"> & { source?: string }) | undefined {
  const raw = manifestObject(text);
  if (raw.name !== undefined && raw.name !== BASE_IMAGE) return undefined;
  const fields = imageFields(raw);
  if (fields === undefined || base === undefined) return fields;
  const source = besideIt(raw, base);
  return source === undefined ? undefined : { ...fields, source };
}

/** A pack's manifest says which pack it is; `bytes` is the download's size. */
export function parsePackManifest(
  text: string,
  pack: PackName,
  base: string | undefined,
): (Omit<ImageSpec, "source"> & { source?: string; bytes?: number }) | undefined {
  const raw = manifestObject(text);
  if (raw.name !== `jarvis-phone-pack-${pack}`) return undefined;
  const fields = imageFields(raw);
  if (fields === undefined) return undefined;
  const sized = typeof raw.bytes === "number" ? { ...fields, bytes: raw.bytes } : fields;
  if (base === undefined) return sized;
  const source = besideIt(raw, base);
  return source === undefined ? undefined : { ...sized, source };
}

/** build.mjs writes every manifest of one build beside the others, so an image that came from an
 *  address says where its packs are. */
export function packManifestAddress(
  imageSource: string,
  pack: PackName,
  version: string,
): string | undefined {
  if (!imageSource.startsWith("https://")) return undefined;
  return new URL(`jarvis-phone-pack-${pack}-${encodeURIComponent(version)}.json`, imageSource).href;
}
