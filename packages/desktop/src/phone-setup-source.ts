// The laptop's side of "Terminal setup": what can be chosen (names only), and the content of what
// was. rc files are read as text and never run. Everything that goes is screened here, at read
// time; a link that leads out of the folder it was chosen in is refused.
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import type { AgentConfig } from "@jarvis/core";
import { isWithin } from "@jarvis/platform";
import {
  MAX_SECRET_BYTES,
  type PartsList,
  SETUP_PARTS,
  type SetupChoices,
  type SetupCli,
  type SetupDesktopView,
  type SetupPart,
  type SetupSkipReason,
} from "@jarvis/wire";
import { isSafeAgentId } from "./copy-agents.js";
import { cleanJson, cleanToml, pluginScript } from "./phone-setup-content.js";
import { importedFiles } from "./phone-setup-instructions.js";
import {
  agentTarget,
  GIT_TARGET,
  isCredentialName,
  isSetupTarget,
  isPictureOrFont,
  PARTS_TARGET,
  PHONE_HOME,
  phoneFolder,
  pluginsTarget,
  SHELL_TARGET,
  toolsTarget,
} from "./phone-setup-paths.js";
import { looksSecret } from "./phone-setup-screen.js";
import { lastDefinitions, parseShell, type ShellItem } from "./phone-setup-shell.js";
import { readTools, toolsFile } from "./phone-setup-tools.js";
import type { SecretRun } from "./phone-secrets-run.js";

export const MAX_SETUP_FILES = 4_000;
export const MAX_SETUP_FILE_BYTES = MAX_SECRET_BYTES;
export const MAX_SETUP_BYTES = 67_108_864;

export type SetupDeps = {
  home: string;
  env(): NodeJS.ProcessEnv;
  agents(): Record<string, Omit<AgentConfig, "id">>;
  run: SecretRun;
  /** The projects a phone may hold, by name: for the tools set up inside one. */
  projects?(): Record<string, string>;
  /** "Build your phone": the chosen parts, and the text of each account's guide. */
  parts?: { list: PartsList; guides: Record<string, string> };
};

export type SetupPlan = {
  view: Omit<SetupDesktopView, keyof SetupChoices>;
  items: { target: string; content: Buffer }[];
};

export const noSetup = (): SetupChoices => ({
  on: false,
  agents: [],
  shell: [],
  folders: {},
  git: false,
});

/** The files of each part, per CLI. A trailing slash is a folder, carried file by file. */
const FILES: Record<SetupCli, Partial<Record<SetupPart, string>>> = {
  claude: {
    instructions: "CLAUDE.md",
    settings: "settings.json",
    skills: "skills/",
    commands: "commands/",
    agents: "agents/",
    keybindings: "keybindings.json",
    plugins: "plugins/installed_plugins.json",
    tools: ".claude.json",
    memories: "projects/",
  },
  codex: {
    instructions: "AGENTS.md",
    settings: "config.toml",
    skills: "skills/",
    commands: "prompts/",
  },
  copilot: {
    instructions: "copilot-instructions.md",
    settings: "settings.json",
    skills: "skills/",
    agents: "agents/",
    tools: "mcp-config.json",
  },
};

/** Claude reads every Markdown file in it, as if it stood in CLAUDE.md. */
const RULES = "rules";

const HOME_VARIABLE: Record<SetupCli, string> = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
  copilot: "COPILOT_HOME",
};

export function agentCli(agent: Omit<AgentConfig, "id">): SetupCli | undefined {
  const name = basename(agent.command);
  if (agent.vendor === "github" || name.startsWith("copilot")) return "copilot";
  if (agent.vendor === "openai" || name.startsWith("codex")) return "codex";
  if (agent.vendor === "anthropic" || name.startsWith("claude")) return "claude";
  return undefined;
}

/** bash and zsh both read several files; the later one wins, as when a terminal starts. */
const RC_FILES = {
  zsh: [".zshenv", ".zprofile", ".zshrc", ".zlogin"],
  bash: [".profile", ".bash_profile", ".bashrc", ".bash_aliases"],
};

async function small(path: string): Promise<Buffer | undefined> {
  const info = await stat(path).catch(() => undefined);
  if (info === undefined || !info.isFile() || info.size > MAX_SETUP_FILE_BYTES) return undefined;
  return readFile(path).catch(() => undefined);
}

/** The login shell's rc files and, one level down, what they source from the home folder. */
export async function shellItems(home: string, env: NodeJS.ProcessEnv): Promise<ShellItem[]> {
  const top = await realpath(home).catch(() => home);
  const files = RC_FILES[basename(env["SHELL"] ?? "").startsWith("zsh") ? "zsh" : "bash"];
  const seen = new Set<string>();
  const items: ShellItem[] = [];
  const read = async (path: string, follow: boolean): Promise<void> => {
    const real = await realpath(path).catch(() => undefined);
    if (real === undefined || seen.has(real) || !isWithin(real, top)) return;
    seen.add(real);
    const content = await small(real);
    if (content === undefined || content.includes(0)) return;
    const parsed = parseShell(content.toString("utf8"));
    if (follow) {
      for (const source of parsed.sources) {
        await read(source.replace(/^(~|\$HOME|\$\{HOME\})(?=\/)/, home), false);
      }
    }
    items.push(...parsed.items);
  };
  for (const file of files) await read(join(home, file), true);
  return lastDefinitions(items);
}

type Folder = {
  id: string;
  cli: SetupCli;
  laptop: string;
  phone: string;
};

type Agent = { id: string; cli: SetupCli; command: string; folder: Folder; own: boolean };

/** Which agents there are, and the config folder each one runs with. */
function accounts(deps: SetupDeps, shell: ShellItem[]): { agents: Agent[]; folders: Folder[] } {
  const folders: Folder[] = [];
  const agents: Agent[] = [];
  const expand = (path: string) => path.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, deps.home);
  for (const [id, config] of Object.entries(deps.agents())) {
    const cli = agentCli(config);
    if (cli === undefined || !isSafeAgentId(id)) continue;
    const command = basename(config.command);
    // An agent with no configDir may still have one in the alias of its name.
    const alias = shell.find((item) => item.kind === "alias" && item.name === command);
    const set = new RegExp(`${HOME_VARIABLE[cli]}=["']?([^\\s"';]+)`).exec(alias?.text ?? "");
    const configured = config.configDir ?? (set ? expand(set[1] as string) : undefined);
    const usual = join(deps.home, `.${cli}`);
    const laptop = configured ?? usual;
    const own = laptop !== usual;
    let folder = folders.find((entry) => entry.laptop === laptop);
    if (folder === undefined) {
      folder = { id, cli, laptop, phone: phoneFolder(cli, own ? id : undefined) };
      folders.push(folder);
    }
    agents.push({ id, cli, command, folder, own });
  }
  for (const cli of ["claude", "codex", "copilot"] as const) {
    const laptop = join(deps.home, `.${cli}`);
    if (folders.some((entry) => entry.laptop === laptop)) continue;
    const id = folders.some((entry) => entry.id === cli) ? `default-${cli}` : cli;
    folders.push({ id, cli, laptop, phone: phoneFolder(cli, undefined) });
  }
  return { agents, folders };
}

/** Where a path ends: not inside a longer name, but a sentence's full stop may follow. */
const END = "(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])";

/** The ticked accounts' folders, here and on the phone, for `memories:*`. */
export async function memoryFolders(
  deps: SetupDeps,
  choices: SetupChoices,
): Promise<{ laptop: string; phone: string }[]> {
  if (!choices.on) return [];
  const { folders } = accounts(deps, await shellItems(deps.home, deps.env()));
  return folders
    .filter((folder) => choices.folders[folder.id]?.includes("memories"))
    .map(({ laptop, phone }) => ({ laptop, phone }));
}

/** Every account that could be ticked, with the laptop folder its files are in. */
export async function accountFolders(
  deps: SetupDeps,
): Promise<{ id: string; cli: SetupCli; laptop: string }[]> {
  const { agents } = accounts(deps, await shellItems(deps.home, deps.env()));
  return agents.map(({ id, cli, folder }) => ({ id, cli, laptop: folder.laptop }));
}

/** Laptop paths to phone paths: the account folders first, longest first, then the home. */
function rewriter(home: string, folders: Folder[]): (text: string) => string {
  const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pairs = [...folders]
    .sort((a, b) => b.laptop.length - a.laptop.length)
    .flatMap((folder) => {
      const to = `${PHONE_HOME}/${folder.phone}`;
      const within = relative(home, folder.laptop).split(sep).join("/");
      const forms = within.startsWith("..")
        ? [literal(folder.laptop)]
        : [
            literal(folder.laptop),
            ...["~", "\\$HOME", "\\$\\{HOME\\}"].map((h) => `${h}/${literal(within)}`),
          ];
      return forms.map((form) => [new RegExp(`${form}${END}`, "g"), to] as const);
    });
  pairs.push([new RegExp(`${literal(home)}${END}`, "g"), PHONE_HOME] as const);
  return (text) => pairs.reduce((next, [from, to]) => next.replace(from, () => to), text);
}

export type Found = { path: string; full: string; problem?: "outside" };

/** Every file under `root/start`, links followed only while they stay inside `root`. */
export async function walk(root: string, start: string): Promise<Found[]> {
  const found: Found[] = [];
  const visit = async (path: string, depth: number): Promise<void> => {
    if (found.length > MAX_SETUP_FILES) return;
    const full = join(root, path);
    const info = await lstat(full).catch(() => undefined);
    if (info === undefined) return;
    let real = full;
    let kind = info;
    if (info.isSymbolicLink()) {
      const target = await realpath(full).catch(() => undefined);
      if (target === undefined) return;
      if (!isWithin(target, root)) {
        found.push({ path, full, problem: "outside" });
        return;
      }
      real = target;
      kind = await stat(target);
    }
    if (kind.isFile()) found.push({ path, full: real });
    else if (kind.isDirectory() && depth < 8) {
      for (const name of (await readdir(real).catch(() => [])).sort()) {
        if (name.startsWith(".") || name === "node_modules" || name === "__pycache__") continue;
        await visit(`${path}/${name}`, depth + 1);
      }
    }
  };
  await visit(start, 0);
  return found;
}

const SAFE_GIT_KEY =
  /^(user\.(name|email)|init\.defaultbranch|pull\.(rebase|ff)|push\.(default|autosetupremote|followtags)|fetch\.(prune|prunetags)|rebase\.(autostash|autosquash|updaterefs)|merge\.(conflictstyle|ff)|diff\.(algorithm|colormoved|renames)|core\.(autocrlf|quotepath)|color\.ui|rerere\.enabled|branch\.sort|tag\.sort|commit\.verbose|help\.autocorrect|log\.date|alias\.[a-z0-9-]+)$/;

/** git's own safe settings: no helpers, keys, url rewrites or programs. */
async function gitConfig(
  deps: SetupDeps,
  skip: (name: string, why: SetupSkipReason) => void,
): Promise<string | undefined> {
  const listed = await deps.run("git", ["config", "--global", "--includes", "--list", "-z"], {
    env: { ...deps.env(), HOME: deps.home },
  });
  if (listed.code !== 0) return undefined;
  const values = new Map<string, string>();
  for (const entry of listed.stdout.split("\0")) {
    const at = entry.indexOf("\n");
    if (at < 0) continue;
    const key = entry.slice(0, at);
    if (SAFE_GIT_KEY.test(key)) values.set(key, entry.slice(at + 1));
  }
  const sections = new Map<string, string[]>();
  for (const [key, value] of values) {
    if (looksSecret(value)) {
      skip(`git ${key}`, "secret");
      continue;
    }
    if (/\/Applications\/|\/opt\/homebrew|\bosascript\b|\bpbcopy\b|\bopen\b/.test(value)) continue;
    const [section, name] = [key.slice(0, key.indexOf(".")), key.slice(key.indexOf(".") + 1)];
    const quoted = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
    sections.set(section, [...(sections.get(section) ?? []), `\t${name} = "${quoted}"`]);
  }
  if (sections.size === 0) return undefined;
  return [...sections].map(([section, lines]) => `[${section}]\n${lines.join("\n")}\n`).join("");
}

const parses = async (deps: SetupDeps, text: string): Promise<boolean> =>
  (await deps.run("bash", ["-n"], { env: deps.env(), input: `${text}\n` })).code === 0;

export async function planSetup(deps: SetupDeps, choices: SetupChoices): Promise<SetupPlan> {
  const skipped: SetupDesktopView["skipped"] = [];
  const hooks: SetupDesktopView["hooks"] = [];
  const skip = (name: string, why: SetupSkipReason) => skipped.push({ name, why });
  const shell = await shellItems(deps.home, deps.env());
  const { agents, folders } = accounts(deps, shell);
  const rewrite = rewriter(deps.home, folders);
  const items: SetupPlan["items"] = [];
  let bytes = 0;
  const send = (target: string, body: string | Buffer, name: string) => {
    const content = Buffer.from(body as string);
    // A rule may import a file that another part carries.
    if (!isSetupTarget(target) || items.some((item) => item.target === target)) return;
    if (items.length >= MAX_SETUP_FILES || bytes + content.length > MAX_SETUP_BYTES) {
      skip(name, "over-cap");
      return;
    }
    bytes += content.length;
    items.push({ target, content });
  };

  const aliases: string[] = [];
  if (choices.on) {
    for (const agent of agents.filter((entry) => choices.agents.includes(entry.id))) {
      const config = deps.agents()[agent.id] as Omit<AgentConfig, "id">;
      const args = (config.args ?? []).map(rewrite);
      const secret = looksSecret(args.join(" "));
      if (secret) skip(`${agent.id}: args`, "secret");
      send(
        agentTarget(agent.id),
        `${JSON.stringify({
          id: agent.id,
          cli: agent.cli,
          own: agent.own,
          ...(args.length === 0 || secret ? {} : { args }),
          ...(config.model === undefined ? {} : { model: config.model }),
        })}\n`,
        agent.id,
      );
      if (
        agent.own &&
        /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(agent.command) &&
        agent.command !== agent.cli
      ) {
        aliases.push(`alias ${agent.command}="$HOME/.local/bin/${agent.cli}-account-${agent.id}"`);
      }
    }
  }

  // Shell shortcuts: one managed file, exports first and aliases last.
  const chosen: { kind: ShellItem["kind"]; text: string }[] = [];
  const broken = new Set<string>();
  if (choices.on) {
    for (const item of shell.filter((entry) => choices.shell.includes(entry.name))) {
      if (item.problem === "secret") skip(item.name, "secret");
      else if (item.problem === "too-large") skip(item.name, "too-large");
      else if (item.problem !== "zsh") {
        const text = rewrite(item.text);
        if (await parses(deps, text)) chosen.push({ kind: item.kind, text });
        else broken.add(item.name);
      }
    }
    if (chosen.length + aliases.length > 0) {
      const of = (kind: ShellItem["kind"]) =>
        chosen.filter((entry) => entry.kind === kind).map((entry) => entry.text);
      const lines = [
        "# From the laptop (Jarvis, Terminal setup). Your own lines belong in ~/.bashrc.",
        ...of("export"),
        ...of("function"),
        ...aliases,
        ...of("alias"),
      ];
      send(SHELL_TARGET, `${lines.join("\n")}\n`, "shell");
    }
  }

  // Windows takes "/" and "\\" alike, and a config may mix them.
  const slashed = (path: string) => path.split(sep).join("/");
  const shown = (path: string) => {
    const home = slashed(deps.home);
    const at = slashed(path);
    return at.startsWith(`${home}/`) ? `~${at.slice(home.length)}` : path;
  };
  // Claude keeps the usual account's servers beside its folder, not in it.
  const toolsPath = (folder: Folder, root: string) =>
    folder.phone === ".claude"
      ? toolsFile(deps.home, "claude", ".claude")
      : join(root, FILES[folder.cli].tools as string);
  const availableFolders: SetupDesktopView["available"]["folders"] = [];
  for (const folder of folders) {
    const root = await realpath(folder.laptop).catch(() => undefined);
    if (root === undefined) continue;
    const present: SetupPart[] = [];
    for (const part of SETUP_PARTS) {
      const file = FILES[folder.cli][part];
      if (file === undefined) continue;
      const full = part === "tools" ? toolsPath(folder, root) : join(root, file.replace(/\/$/, ""));
      const there = async (path: string) =>
        (await lstat(path).catch(() => undefined)) !== undefined;
      const rules = part === "instructions" && folder.cli === "claude";
      if ((await there(full)) || (rules && (await there(join(root, RULES))))) present.push(part);
    }
    // Below the account's own instructions, in the copy only: every CLI reads that file, and
    // nothing of it comes back to the laptop.
    const guide = choices.on ? deps.parts?.guides[folder.id] : undefined;
    const instructions = `${folder.phone}/${FILES[folder.cli].instructions as string}`;
    let guided = false;
    const instruct = (own: string, name: string) => {
      guided = true;
      send(
        instructions,
        guide === undefined ? own : `${own.trimEnd()}\n\n${guide}`.trimStart(),
        name,
      );
    };
    if (present.length === 0 && guide === undefined) continue;
    if (present.length > 0)
      availableFolders.push({
        id: folder.id,
        cli: folder.cli,
        folder: shown(folder.laptop),
        parts: present,
      });
    const wanted = choices.on ? (choices.folders[folder.id] ?? []) : [];
    for (const part of present.filter((entry) => wanted.includes(entry))) {
      // Carried by `memories:*`, both ways.
      if (part === "memories") continue;
      if (part === "tools") {
        const set = await readTools(
          { cli: folder.cli, folder: folder.phone, file: toolsPath(folder, root) },
          deps.projects?.() ?? {},
          rewrite,
          (name, why) => skip(`${folder.id}: ${name}`, why),
        );
        if (set !== undefined) {
          send(toolsTarget(folder.id), `${JSON.stringify(set)}\n`, `${folder.id}: tools`);
        }
        continue;
      }
      if (part === "plugins") {
        const read = async (name: string) => {
          const found = (await walk(root, `plugins/${name}`)).find((entry) => !entry.problem);
          return found === undefined ? "" : ((await small(found.full))?.toString("utf8") ?? "");
        };
        const script = pluginScript(
          await read("installed_plugins.json"),
          await read("known_marketplaces.json"),
          folder.phone === `.${folder.cli}` ? undefined : `${PHONE_HOME}/${folder.phone}`,
        );
        for (const plugin of script.skipped) skip(`${folder.id}: ${plugin}`, "outside");
        if (script.text !== undefined) {
          send(pluginsTarget(folder.id), script.text, `${folder.id}: plugins`);
        }
        continue;
      }
      const file = FILES[folder.cli][part] as string;
      const files = await walk(root, file.replace(/\/$/, ""));
      if (part === "instructions" && folder.cli === "claude") {
        const main = files.find((entry) => entry.problem === undefined);
        const imported = main === undefined ? [] : await importedFiles(root, deps.home, main.full);
        const rules = (await walk(root, RULES)).filter((entry) => entry.path.endsWith(".md"));
        files.push(...rules);
        files.push(...imported.filter((i) => !rules.some((entry) => entry.path === i.path)));
      }
      for (const found of files) {
        const name = `${folder.id}: ${found.path}`;
        if (isCredentialName(basename(found.path))) continue;
        if (found.problem !== undefined) {
          skip(name, "outside");
          continue;
        }
        const content = await small(found.full);
        if (content === undefined) {
          skip(name, "too-large");
          continue;
        }
        if (content.includes(0)) {
          const to = `${folder.phone}/${found.path}`;
          if (isPictureOrFont(to)) send(to, content, name);
          else skip(name, "not-text");
          continue;
        }
        const source = content.toString("utf8");
        const target = `${folder.phone}/${found.path}`;
        if (found.path === "settings.json" || found.path === "keybindings.json") {
          const clean = cleanJson(name, source, rewrite);
          for (const secret of clean.secrets) skip(secret, "secret");
          hooks.push(
            ...clean.hooks.map((hook) => ({ ...hook, name: `${folder.id}: ${hook.name}` })),
          );
          if (clean.text === undefined) skip(name, "not-text");
          else send(target, clean.text, name);
        } else if (found.path === "config.toml") {
          const clean = cleanToml(name, source, rewrite);
          if (clean.text === undefined) skip(name, "secret");
          else send(target, clean.text, name);
        } else if (looksSecret(source)) {
          skip(name, "secret");
        } else if (part === "instructions" && found.path === file) {
          instruct(rewrite(source), name);
        } else {
          send(target, rewrite(source), name);
        }
      }
    }
    if (guide !== undefined && !guided) instruct("", `${folder.id}: guide`);
  }

  const list = deps.parts?.list;
  if (choices.on && list !== undefined && list.packs.length + list.own.length > 0) {
    send(PARTS_TARGET, `${JSON.stringify(list)}\n`, "parts");
  }

  const git = await gitConfig(deps, skip);
  if (choices.on && choices.git && git !== undefined) send(GIT_TARGET, git, "git");

  return {
    items,
    view: {
      available: {
        agents: agents.map(({ id, cli, command, folder }) => ({
          id,
          cli,
          command,
          folder: shown(folder.laptop),
        })),
        shell: shell.map(({ name, kind, problem }) => {
          const why = problem ?? (broken.has(name) ? ("zsh" as const) : undefined);
          return { name, kind, ...(why === undefined ? {} : { problem: why }) };
        }),
        folders: availableFolders,
        git: git !== undefined,
      },
      skipped,
      hooks,
    },
  };
}
