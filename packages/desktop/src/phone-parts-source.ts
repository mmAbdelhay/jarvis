// Reads, on the laptop, what phone-parts.ts looks through: text of the ticked accounts' skills, the
// commands of their tools and hooks, and the names of the files at the top of the ticked projects.
// A file that looks secret is left out here, before anything looks at it.
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { WorkText } from "./phone-parts.js";
import { isCredentialName } from "./phone-setup-paths.js";
import { looksSecret } from "./phone-setup-screen.js";
import { accountFolders, type SetupDeps, walk } from "./phone-setup-source.js";
import { toolsFile } from "./phone-setup-tools.js";

const MAX_TEXT_BYTES = 262_144;
const TEXT = /\.(md|mdx|txt|sh|bash|zsh|py)$|\/[^./]+$/i;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function json(path: string): Promise<Record<string, unknown>> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as unknown;
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}

export async function skillsOf(folder: string): Promise<WorkText["accounts"][number]["skills"]> {
  const root = await realpath(folder).catch(() => folder);
  const skills = new Map<string, { path: string; text: string }[]>();
  const found = await walk(root, "skills");
  // A skill is the folder with SKILL.md, however deep: some sit in a folder of their own source.
  const homes = found.filter((f) => basename(f.path) === "SKILL.md").map((f) => dirname(f.path));
  for (const { path, full, problem } of found) {
    const home = homes.find((folder) => path.startsWith(`${folder}/`));
    if (problem || home === undefined || !TEXT.test(path)) continue;
    if (isCredentialName(basename(path))) continue;
    const info = await stat(full).catch(() => undefined);
    if (info === undefined || info.size > MAX_TEXT_BYTES) continue;
    const text = await readFile(full, "utf8").catch(() => "");
    if (text.includes("\0") || looksSecret(text)) continue;
    const name = basename(home);
    skills.set(name, [...(skills.get(name) ?? []), { path: path.slice(home.length + 1), text }]);
  }
  return [...skills].map(([name, files]) => ({ name, files }));
}

/** `{ hooks: { Event: [{ hooks: [{ command }] }] } }`: the commands, wherever they are in it. */
function hookCommands(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(hookCommands);
  if (!isObject(value)) return [];
  return Object.entries(value).flatMap(([key, held]) =>
    key === "command" && typeof held === "string" ? [held] : hookCommands(held),
  );
}

export async function readWork(
  deps: SetupDeps,
  chosen: { accounts: readonly string[]; projects: readonly string[] },
): Promise<WorkText> {
  const accounts: WorkText["accounts"] = [];
  for (const { id, cli, laptop } of await accountFolders(deps)) {
    if (!chosen.accounts.includes(id)) continue;
    const servers = (await json(toolsFile(deps.home, cli, relative(deps.home, laptop))))[
      "mcpServers"
    ];
    accounts.push({
      id,
      cli,
      skills: await skillsOf(laptop),
      tools: Object.entries(isObject(servers) ? servers : {}).flatMap(([name, server]) =>
        isObject(server) && typeof server["command"] === "string"
          ? [{ name, command: server["command"] }]
          : [],
      ),
      hooks: hookCommands((await json(join(laptop, "settings.json")))["hooks"]).filter(
        (command) => !looksSecret(command),
      ),
    });
  }
  const projects: WorkText["projects"] = [];
  // `deps.projects` holds only what a phone may have: a "Live only" project is not in it.
  for (const [name, path] of Object.entries(deps.projects?.() ?? {})) {
    if (!chosen.projects.includes(name)) continue;
    projects.push({ name, files: await readdir(path).catch(() => []) });
  }
  return { accounts, projects };
}
