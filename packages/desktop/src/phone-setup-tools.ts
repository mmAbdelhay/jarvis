// "Tools" of Terminal setup: an account's MCP servers. The laptop sends them cleaned, in a file of
// their own; the phone puts them into the tool's own config, which holds much else that is the
// phone's (its sign-in, its history), and takes out again only what it put there.
import { readFile, rename, writeFile, mkdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SetupCli } from "@jarvis/wire";
import { isAccountFolder } from "./phone-setup-paths.js";
import { isSecretKey, looksSecret } from "./phone-setup-screen.js";

type Server = Record<string, unknown>;
type Servers = Record<string, Server>;
/** `projects` is by Jarvis project name: each machine has its own path for it. */
export type ToolSet = {
  cli: SetupCli;
  /** The account's config folder on the phone. */
  folder: string;
  user: Servers;
  projects: Record<string, Servers>;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What the phone's Linux has to start a server with. */
const PROGRAMS = new Set(["npx", "node", "uvx", "uv", "python3", "bash", "sh", "env"]);
const LOCAL = /^https?:\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0)/i;
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._:@/-]{0,127}$/;

/** One server as it may go, or why it may not. */
export function cleanServer(
  value: unknown,
  rewrite: (text: string) => string,
): Server | "secret" | "program" {
  if (!isObject(value)) return "program";
  const clean = JSON.parse(rewrite(JSON.stringify(value))) as Server;
  for (const group of ["env", "headers"]) {
    const entries = isObject(clean[group]) ? Object.entries(clean[group]) : [];
    // A reference such as ${NAME} holds nothing itself.
    const holds = entries.some(
      ([name, held]) =>
        typeof held === "string" &&
        held !== "" &&
        !/^(Bearer )?\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(held) &&
        (isSecretKey(name) || looksSecret(held)),
    );
    if (holds) return "secret";
  }
  if (looksSecret(JSON.stringify([clean["args"], clean["command"], clean["url"]]))) return "secret";
  if (typeof clean["url"] === "string") {
    return LOCAL.test(clean["url"]) ? "program" : clean;
  }
  if (typeof clean["command"] !== "string") return "program";
  // The laptop's own path to a program the phone has too.
  const program = clean["command"].slice(clean["command"].lastIndexOf("/") + 1);
  if (!PROGRAMS.has(program)) return "program";
  return { ...clean, command: program };
}

/** The account's servers, for all projects and for each of `projects` (name to path). */
export async function readTools(
  { cli, folder, file }: { cli: SetupCli; folder: string; file: string },
  projects: Record<string, string>,
  rewrite: (text: string) => string,
  skip: (name: string, why: "secret" | "program") => void,
): Promise<ToolSet | undefined> {
  let config: unknown;
  try {
    config = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return undefined;
  }
  if (!isObject(config)) return undefined;
  const cleaned = (value: unknown): Servers => {
    const out: Servers = {};
    for (const [name, server] of Object.entries(isObject(value) ? value : {})) {
      if (!NAME.test(name) || name === "__proto__") continue;
      const clean = cleanServer(server, rewrite);
      if (typeof clean === "string") skip(name, clean);
      else out[name] = clean;
    }
    return out;
  };
  const set: ToolSet = { cli, folder, user: cleaned(config["mcpServers"]), projects: {} };
  const byPath = isObject(config["projects"]) ? config["projects"] : {};
  for (const [name, path] of Object.entries(projects)) {
    const real = await realpath(path).catch(() => path);
    const entry = byPath[real] ?? byPath[path];
    const servers = cleaned(isObject(entry) ? entry["mcpServers"] : undefined);
    if (Object.keys(servers).length > 0) set.projects[name] = servers;
  }
  const any = Object.keys(set.user).length + Object.keys(set.projects).length;
  return any === 0 ? undefined : set;
}

export function parseTools(content: Buffer | undefined): ToolSet | undefined {
  try {
    const value = JSON.parse(content?.toString("utf8") ?? "") as unknown;
    if (!isObject(value) || !isObject(value["user"]) || !isObject(value["projects"]))
      return undefined;
    if (value["cli"] !== "claude" && value["cli"] !== "copilot") return undefined;
    if (!isAccountFolder(value["folder"])) return undefined;
    return value as ToolSet;
  } catch {
    return undefined;
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** `next` in place of `before`. One the user changed or made on the phone stays as it is. */
function put(there: unknown, before: Servers, next: Servers): Servers {
  const had = (isObject(there) ? there : {}) as Servers;
  const untouched = Object.keys(had).length === 0;
  const servers = { ...had };
  for (const [name, server] of Object.entries(before)) {
    if (same(servers[name], server)) delete servers[name];
  }
  for (const [name, server] of Object.entries(next)) {
    // Sent before and gone from here since: the user took it out on the phone.
    const removedHere = !untouched && !Object.hasOwn(had, name) && Object.hasOwn(before, name);
    if (!Object.hasOwn(servers, name) && !removedHere) servers[name] = server;
  }
  return servers;
}

/** Where the tool itself keeps its servers, under `home`. */
export const toolsFile = (home: string, cli: SetupCli, folder: string): string =>
  cli === "copilot"
    ? join(home, folder, "mcp-config.json")
    : folder === ".claude"
      ? join(home, ".claude.json")
      : join(home, folder, ".claude.json");

export async function applyTools(
  home: string,
  before: ToolSet | undefined,
  next: ToolSet | undefined,
  projects: Record<string, string>,
): Promise<void> {
  const set = next ?? before;
  if (set === undefined) return;
  const file = toolsFile(home, set.cli, set.folder);
  const text = await readFile(file, "utf8").catch(() => undefined);
  let config: Record<string, unknown> = {};
  if (text !== undefined) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!isObject(parsed)) return;
      config = parsed;
    } catch {
      // The tool is writing it: the next sync does this again.
      return;
    }
  }
  config["mcpServers"] = put(config["mcpServers"], before?.user ?? {}, next?.user ?? {});
  const names = new Set([
    ...Object.keys(before?.projects ?? {}),
    ...Object.keys(next?.projects ?? {}),
  ]);
  for (const name of names) {
    if (!Object.hasOwn(projects, name)) continue;
    const path = await realpath(projects[name] as string).catch(() => undefined);
    if (path === undefined) continue;
    const all = isObject(config["projects"]) ? config["projects"] : {};
    const entry = isObject(all[path]) ? all[path] : {};
    const servers = put(
      entry["mcpServers"],
      before?.projects[name] ?? {},
      next?.projects[name] ?? {},
    );
    config["projects"] = { ...all, [path]: { ...entry, mcpServers: servers } };
  }
  const result = JSON.stringify(config, null, 2);
  if (text !== undefined && same(JSON.parse(text), config)) return;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(`${file}.jarvis.tmp`, result, { mode: 0o600 });
  await rename(`${file}.jarvis.tmp`, file);
}
