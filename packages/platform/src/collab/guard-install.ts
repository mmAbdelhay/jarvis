import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { writePrivateFileAtomic } from "./private-file.js";

export interface InstallGuardOptions {
  configDir: string;
  /** Directory holding room-guard.mjs and weights.json (partyline's hooks/ dir). */
  guardSourceDir: string;
  /** Command prefix used to run the guard, e.g. ["/path/node"]. */
  nodeCommand: string[];
  /** Platform the hook will run on; selects shell quoting and the runtime shape. */
  platform: "darwin" | "linux" | "win32";
}

interface HookEntry {
  matcher?: string;
  hooks?: Array<{ type?: string; command?: string; timeout?: number }>;
}
type Settings = Record<string, unknown> & { hooks?: Record<string, HookEntry[]> };

const GUARD_FILE = "room-guard.mjs";
const WRAPPER_FILE = "run-guard.cmd";
const HOOK_EVENTS: Array<{ event: string; matcher?: string }> = [
  { event: "PreToolUse", matcher: "*" },
  { event: "PostToolUse", matcher: "^mcp__.+__.+$" },
  { event: "UserPromptSubmit" },
];
const ENV_ASSIGNMENT = /^[A-Z_]+=/;

export function quoteShellArg(
  arg: string,
  platform: NodeJS.Platform,
  opts: { batch?: boolean } = {},
): string {
  if (/^[A-Za-z0-9_@+=:,./-]+$/.test(arg)) return arg;
  if (platform === "win32") {
    const escaped = arg.replace(/"/g, '\\"');
    return `"${opts.batch ? escaped.replace(/%/g, "%%") : escaped}"`;
  }
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function exists(path: string): Promise<boolean> {
  return (await lstatOrNull(path)) !== null;
}

async function refuseSymlinks(paths: string[]): Promise<void> {
  for (const path of paths) {
    if ((await lstatOrNull(path))?.isSymbolicLink()) {
      throw new Error(`Refusing to touch ${path}: it is a symlink`);
    }
  }
}

function isOurs(entry: HookEntry): boolean {
  return (
    Array.isArray(entry.hooks) &&
    entry.hooks.some((h) => /partyline[\\/](room-guard\.mjs|run-guard\.cmd)/.test(h?.command ?? ""))
  );
}

function validateHooks(settings: Settings, path: string): void {
  const { hooks } = settings;
  if (hooks === undefined) return;
  if (hooks === null || typeof hooks !== "object" || Array.isArray(hooks)) {
    throw new Error(`Invalid ${path}: "hooks" must be an object`);
  }
  for (const { event } of HOOK_EVENTS) {
    const list = hooks[event];
    if (list === undefined) continue;
    if (!Array.isArray(list)) throw new Error(`Invalid ${path}: hooks.${event} must be an array`);
    for (const entry of list) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error(`Invalid ${path}: hooks.${event} contains a non-object entry`);
      }
    }
  }
}

async function readSettings(
  configDir: string,
): Promise<{ settings: Settings; raw: string | null }> {
  const path = join(configDir, "settings.json");
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { settings: {}, raw: null };
    throw error;
  }
  let settings: Settings;
  try {
    const parsed: unknown = raw.trim() === "" ? {} : JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not a JSON object");
    }
    settings = parsed as Settings;
  } catch (error) {
    throw new Error(`Cannot parse ${path}: ${(error as Error).message}`);
  }
  validateHooks(settings, path);
  return { settings, raw };
}

/** Writes `data` to `dest` via a temp file in the same dir; returns whether it changed. */
async function writeFileIfChanged(dest: string, data: Buffer | string): Promise<boolean> {
  const next = typeof data === "string" ? Buffer.from(data) : data;
  const current = await readFile(dest).catch(() => null);
  if (current?.equals(next)) return false;
  const tmp = `${dest}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmp, next, { mode: 0o600 });
  try {
    await rename(tmp, dest);
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
  return true;
}

export async function guardInstalled(configDir: string): Promise<boolean> {
  try {
    const { settings } = await readSettings(configDir);
    const guardPath = join(configDir, "partyline", GUARD_FILE);
    const wrapperPath = join(configDir, "partyline", WRAPPER_FILE);
    let usesWrapper = false;
    for (const { event, matcher } of HOOK_EVENTS) {
      const ours = (settings.hooks?.[event] ?? []).filter(isOurs);
      const entry = ours[0];
      if (ours.length !== 1 || !entry || entry.matcher !== matcher) return false;
      const commands = (entry.hooks ?? []).map((h) => h?.command ?? "");
      if (commands.length !== 1) return false;
      const command = commands[0] ?? "";
      if (command.includes(wrapperPath)) usesWrapper = true;
      else if (!command.includes(guardPath)) return false;
    }
    return (await exists(guardPath)) && (!usesWrapper || (await exists(wrapperPath)));
  } catch {
    return false;
  }
}

/**
 * Not safe against concurrent writers: there is no locking, so call this
 * while the agent that owns `configDir` is not running.
 */
export async function installGuard(opts: InstallGuardOptions): Promise<{ changed: boolean }> {
  const { configDir, guardSourceDir, nodeCommand, platform } = opts;
  const partylineDir = join(configDir, "partyline");
  const settingsPath = join(configDir, "settings.json");
  const backup = join(configDir, "settings.json.bak-jarvis");

  // Everything that can fail runs before the first write.
  const sources: Record<string, Buffer> = {};
  for (const name of [GUARD_FILE, "weights.json"]) {
    try {
      sources[name] = await readFile(join(guardSourceDir, name));
    } catch {
      throw new Error(`Guard source file missing: ${join(guardSourceDir, name)}`);
    }
  }
  await refuseSymlinks([settingsPath, backup, partylineDir]);
  const { settings, raw } = await readSettings(configDir);

  const guardPath = join(partylineDir, GUARD_FILE);
  const envAssignments = nodeCommand.filter((a) => ENV_ASSIGNMENT.test(a));
  let command: string;
  let wrapper: string | null = null;
  if (platform === "win32" && envAssignments.length > 0) {
    const exe = nodeCommand.filter(
      (a) => !ENV_ASSIGNMENT.test(a) && !/^env(\.exe)?$/i.test(basename(a.replace(/\\/g, "/"))),
    );
    const q = (a: string) => quoteShellArg(a, platform, { batch: true });
    wrapper = [
      "@echo off",
      ...envAssignments.map((a) => `@set ${q(a)}`),
      `${[...exe, guardPath].map(q).join(" ")} %*`,
      "",
    ].join("\r\n");
    command = quoteShellArg(join(partylineDir, WRAPPER_FILE), platform);
  } else {
    command = [...nodeCommand, guardPath].map((a) => quoteShellArg(a, platform)).join(" ");
  }

  let changed = false;
  await mkdir(partylineDir, { recursive: true });
  if (await writeFileIfChanged(guardPath, sources[GUARD_FILE] as Buffer)) changed = true;
  const defaults = join(partylineDir, "weights.default.json");
  if (await writeFileIfChanged(defaults, sources["weights.json"] as Buffer)) changed = true;
  const weightsPath = join(partylineDir, "weights.json");
  if (!(await exists(weightsPath))) {
    await writeFileIfChanged(weightsPath, sources["weights.json"] as Buffer);
    changed = true;
  }
  if (wrapper !== null && (await writeFileIfChanged(join(partylineDir, WRAPPER_FILE), wrapper))) {
    changed = true;
  }

  const hooks = settings.hooks ?? {};
  settings.hooks = hooks;
  let settingsChanged = false;
  for (const { event, matcher } of HOOK_EVENTS) {
    const list = hooks[event] ?? [];
    const existing = list.filter(isOurs);
    const upToDate =
      existing.length === 1 &&
      existing[0]?.matcher === matcher &&
      existing[0]?.hooks?.length === 1 &&
      existing[0].hooks[0]?.command === command &&
      existing[0].hooks[0]?.timeout === 10;
    if (upToDate) continue;
    hooks[event] = list.filter((e) => !isOurs(e));
    hooks[event].push({
      ...(matcher ? { matcher } : {}),
      hooks: [{ type: "command", command, timeout: 10 }],
    });
    settingsChanged = true;
  }

  if (settingsChanged) {
    if (raw !== null && !(await exists(backup))) {
      await writeFile(backup, raw, { mode: 0o600 });
    }
    await writePrivateFileAtomic(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
    changed = true;
  }
  return { changed };
}

export async function uninstallGuard(
  configDir: string,
  opts: { removeFiles?: boolean } = {},
): Promise<{ changed: boolean }> {
  const partylineDir = join(configDir, "partyline");
  await refuseSymlinks([join(configDir, "settings.json"), partylineDir]);
  const { settings } = await readSettings(configDir);
  let changed = false;
  const hooks = settings.hooks;
  if (hooks) {
    for (const { event } of HOOK_EVENTS) {
      const list = hooks[event];
      if (!list) continue;
      const kept = list.filter((e) => !isOurs(e));
      if (kept.length === list.length) continue;
      changed = true;
      if (kept.length > 0) hooks[event] = kept;
      else delete hooks[event];
    }
    if (changed && Object.keys(hooks).length === 0) delete settings.hooks;
  }
  if (changed) {
    await writePrivateFileAtomic(
      join(configDir, "settings.json"),
      `${JSON.stringify(settings, null, 2)}\n`,
    );
  }
  if (opts.removeFiles) {
    // Only what we installed; weights.json and log.jsonl are the user's state.
    for (const name of [GUARD_FILE, "weights.default.json", WRAPPER_FILE]) {
      const file = join(partylineDir, name);
      if (await exists(file)) {
        await rm(file, { force: true });
        changed = true;
      }
    }
  }
  return { changed };
}
