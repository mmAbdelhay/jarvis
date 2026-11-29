import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { writePrivateFileAtomic } from "./private-file.js";

export interface InstallGuardOptions {
  configDir: string;
  /** Directory holding room-guard.mjs, weights.json and weights.default.json. */
  guardSourceDir: string;
  /** Command prefix used to run the guard, e.g. ["/path/node"]. */
  nodeCommand: string[];
}

interface HookEntry {
  matcher?: string;
  hooks?: Array<{ type?: string; command?: string; timeout?: number }>;
}
type Settings = Record<string, unknown> & { hooks?: Record<string, HookEntry[]> };

const GUARD_FILE = "room-guard.mjs";
const HOOK_EVENTS: Array<{ event: string; matcher?: string }> = [
  { event: "PreToolUse", matcher: "*" },
  { event: "PostToolUse", matcher: "^mcp__.+__.+$" },
  { event: "UserPromptSubmit" },
];

export function quoteShellArg(arg: string, platform: NodeJS.Platform): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
  if (platform === "win32") return `"${arg.replace(/"/g, '\\"')}"`;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

// Our entries are the ones running a partyline/room-guard.mjs.
function isOurs(entry: HookEntry): boolean {
  return (entry.hooks ?? []).some((h) => /partyline[\\/]room-guard\.mjs/.test(h.command ?? ""));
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
  try {
    const parsed: unknown = raw.trim() === "" ? {} : JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not a JSON object");
    }
    return { settings: parsed as Settings, raw };
  } catch (error) {
    throw new Error(`Cannot parse ${path}: ${(error as Error).message}`);
  }
}

function countOurs(settings: Settings): number {
  let n = 0;
  for (const { event } of HOOK_EVENTS) {
    for (const entry of settings.hooks?.[event] ?? []) if (isOurs(entry)) n++;
  }
  return n;
}

export async function guardInstalled(configDir: string): Promise<boolean> {
  try {
    const { settings } = await readSettings(configDir);
    return countOurs(settings) === HOOK_EVENTS.length;
  } catch {
    return false;
  }
}

async function syncFile(src: string, dest: string): Promise<boolean> {
  const next = await readFile(src);
  const current = await readFile(dest).catch(() => null);
  if (current?.equals(next)) return false;
  await copyFile(src, dest);
  return true;
}

export async function installGuard(opts: InstallGuardOptions): Promise<{ changed: boolean }> {
  const { configDir, guardSourceDir, nodeCommand } = opts;
  // Parse first so a broken settings.json aborts before anything is written.
  const { settings, raw } = await readSettings(configDir);

  const partylineDir = join(configDir, "partyline");
  const guardPath = join(partylineDir, GUARD_FILE);
  // Windows-style config dirs get double-quoting; the path shape tells us.
  const platform: NodeJS.Platform = /^[A-Za-z]:|\\/.test(configDir) ? "win32" : "linux";
  const command = [...nodeCommand, guardPath].map((a) => quoteShellArg(a, platform)).join(" ");

  let changed = false;
  await mkdir(partylineDir, { recursive: true });
  if (await syncFile(join(guardSourceDir, GUARD_FILE), guardPath)) changed = true;
  if (
    await syncFile(
      join(guardSourceDir, "weights.default.json"),
      join(partylineDir, "weights.default.json"),
    )
  ) {
    changed = true;
  }
  const weightsPath = join(partylineDir, "weights.json");
  if (!(await exists(weightsPath))) {
    await copyFile(join(guardSourceDir, "weights.json"), weightsPath);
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
    const backup = join(configDir, "settings.json.bak-jarvis");
    if (raw !== null && !(await exists(backup))) {
      await writeFile(backup, raw, { mode: 0o600 });
    }
    await writePrivateFileAtomic(
      join(configDir, "settings.json"),
      `${JSON.stringify(settings, null, 2)}\n`,
    );
    changed = true;
  }
  return { changed };
}

export async function uninstallGuard(
  configDir: string,
  opts: { removeFiles?: boolean } = {},
): Promise<{ changed: boolean }> {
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
    await rm(join(configDir, "partyline"), { recursive: true, force: true });
    changed = true;
  }
  return { changed };
}
