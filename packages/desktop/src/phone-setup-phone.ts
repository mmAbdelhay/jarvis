// The phone's side of "Terminal setup" beyond writing a file: the one line in ~/.bashrc and
// ~/.gitconfig that reads the managed file, and each account as a real agent in jarvis.yaml.
// The user's own lines in those files are never touched.
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SetupCli } from "@jarvis/wire";
import { parse, stringify } from "yaml";
import { isSafeAgentId } from "./copy-agents.js";
import { GIT_TARGET, phoneFolder, SHELL_TARGET } from "./phone-setup-paths.js";

export type PhoneAgentEntry = {
  command: string;
  configDir?: string;
  vendor?: "anthropic" | "openai" | "github";
  args?: string[];
  model?: string;
};

/** Changes jarvis.yaml's agents and routing in place. */
export type EditAgents = (
  change: (agents: Record<string, PhoneAgentEntry>, routing: { agent: string }[]) => void,
) => Promise<void>;

/** For when no daemon is writing it: the `jarvis-phone secrets-wipe` command. */
export function editAgentsInFile(home: string): EditAgents {
  return async (change) => {
    const path = join(home, ".config/jarvis/jarvis.yaml");
    const text = await readFile(path, "utf8").catch(() => undefined);
    if (text === undefined) return;
    const root = parse(text) as {
      agents?: Record<string, PhoneAgentEntry>;
      routing?: { agent: string }[];
    };
    root.agents ??= {};
    root.routing ??= [];
    change(root.agents, root.routing);
    await writeFile(`${path}.new`, stringify(root), { mode: 0o600 });
    await rename(`${path}.new`, path);
  };
}

type Daemon = {
  invoke(channel: string, args: unknown[]): Promise<unknown>;
  close(): void;
};

type Draft = {
  registry: { agents: Record<string, PhoneAgentEntry>; routing?: { agent: string }[] };
};

/** For a command beside a running daemon: its own settings writer, so it drops a removed agent at
 *  once. With no daemon to reach, the file. */
export function editAgentsThroughDaemon(home: string, connect: () => Promise<Daemon>): EditAgents {
  return async (change) => {
    const daemon = await connect().catch(() => undefined);
    if (daemon === undefined) return editAgentsInFile(home)(change);
    try {
      const draft = (await daemon.invoke("settings:read", [])) as Draft;
      draft.registry.routing ??= [];
      change(draft.registry.agents, draft.registry.routing);
      const saved = (await daemon.invoke("settings:save", [draft])) as { ok: boolean };
      if (!saved.ok) throw new Error("secrets: save failed");
    } finally {
      daemon.close();
    }
  };
}

const HOOKS: Record<string, { file: string; line: string; top: boolean }> = {
  [SHELL_TARGET]: {
    file: ".bashrc",
    line: `[ -f "$HOME/${SHELL_TARGET}" ] && . "$HOME/${SHELL_TARGET}"`,
    // First, so the user's own definitions further down win.
    top: true,
  },
  [GIT_TARGET]: {
    file: ".gitconfig",
    line: `[include]\n\tpath = ~/${GIT_TARGET}`,
    top: true,
  },
};

const MARK = "# jarvis terminal setup";

export async function setSourceLine(home: string, target: string, on: boolean): Promise<void> {
  const hook = HOOKS[target];
  if (hook === undefined) return;
  const path = join(home, hook.file);
  const text = await readFile(path, "utf8").catch(() => undefined);
  const block = `${MARK}\n${hook.line}\n${MARK} end\n`;
  const without = (text ?? "").replace(block, "");
  const next = on ? `${block}${without}` : without;
  if (next === (text ?? "")) return;
  if (next === "") await rm(path, { force: true });
  else await writeFile(path, next);
}

type Descriptor = {
  id: string;
  cli: SetupCli;
  own: boolean;
  args?: string[];
  model?: string;
};

export function readDescriptor(content: Buffer): Descriptor | undefined {
  try {
    const value = JSON.parse(content.toString("utf8")) as Partial<Descriptor>;
    const { id, cli, own, args, model } = value;
    if (typeof id !== "string" || !isSafeAgentId(id) || id === "__proto__") return undefined;
    if (cli !== "claude" && cli !== "codex" && cli !== "copilot") return undefined;
    if (args !== undefined && !(Array.isArray(args) && args.every((a) => typeof a === "string"))) {
      return undefined;
    }
    if (model !== undefined && typeof model !== "string") return undefined;
    return {
      id,
      cli,
      own: own === true,
      ...(args === undefined ? {} : { args }),
      ...(model === undefined ? {} : { model }),
    };
  } catch {
    return undefined;
  }
}

const VENDOR = { claude: "anthropic", codex: "openai", copilot: "github" } as const;
const VARIABLE = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME", copilot: "COPILOT_HOME" };

const wrapperPath = (home: string, cli: SetupCli, id: string) =>
  join(home, ".local/bin", `${cli}-account-${id}`);

/** The account's own folder, its wrapper command, and the agent that runs it. An agent of that
 *  id which the phone already has stays as it is. */
export async function addAgent(home: string, agent: Descriptor, edit: EditAgents): Promise<void> {
  const { id, cli, own } = agent;
  let command: string = cli;
  let configDir: string | undefined;
  if (own) {
    configDir = join(home, phoneFolder(cli, id));
    command = wrapperPath(home, cli, id);
    await mkdir(configDir, { recursive: true, mode: 0o700 });
    await mkdir(dirname(command), { recursive: true });
    const quoted = `'${configDir.replaceAll("'", `'\\''`)}'`;
    await writeFile(command, `#!/bin/sh\n${VARIABLE[cli]}=${quoted} exec ${cli} "$@"\n`);
    await chmod(command, 0o755);
  }
  await edit((agents) => {
    if (Object.hasOwn(agents, id) && agents[id]?.command !== command) return;
    agents[id] = {
      ...(Object.hasOwn(agents, id) ? agents[id] : {}),
      command,
      vendor: VENDOR[cli],
      ...(configDir === undefined ? {} : { configDir }),
      ...(agent.args === undefined ? {} : { args: agent.args }),
      ...(agent.model === undefined ? {} : { model: agent.model }),
    };
  });
}

/** Only an agent this made. Its sign-in stays in its folder, which is the phone's own. */
export async function removeAgent(home: string, agent: Descriptor, edit: EditAgents) {
  if (!agent.own) return;
  const command = wrapperPath(home, agent.cli, agent.id);
  await edit((agents, routing) => {
    // A config with no agent at all does not load.
    if (agents[agent.id]?.command !== command || Object.keys(agents).length < 2) return;
    delete agents[agent.id];
    for (let i = routing.length - 1; i >= 0; i--) {
      if (routing[i]?.agent === agent.id) routing.splice(i, 1);
    }
  });
  await rm(command, { force: true });
}
