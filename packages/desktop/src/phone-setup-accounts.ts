// "Accounts" on the phone: each agent, whether its CLI says it is signed in, and the command that
// signs it in. Only the CLI's own status command is asked; no credential file is read.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AgentConfig } from "@jarvis/core";
import type { PhoneAccount, SetupCli } from "@jarvis/wire";
import { isSafeAgentId } from "./copy-agents.js";
import { pluginsTarget } from "./phone-setup-paths.js";
import { agentCli } from "./phone-setup-source.js";
import type { SecretRun } from "./phone-secrets-run.js";

const VARIABLE = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME", copilot: "COPILOT_HOME" };
const SIGN_IN = {
  claude: "claude auth login",
  codex: "codex login --device-auth",
  copilot: "copilot login --device-code",
};

export async function phoneAccounts(deps: {
  home: string;
  env(): NodeJS.ProcessEnv;
  agents(): Record<string, Omit<AgentConfig, "id">>;
  run: SecretRun;
  plugins?: () => Promise<Record<string, NonNullable<PhoneAccount["plugins"]>>>;
}): Promise<PhoneAccount[]> {
  const ask = async (cli: SetupCli, configDir: string | undefined) => {
    const env = { ...deps.env(), ...(configDir ? { [VARIABLE[cli]]: configDir } : {}) };
    const run = (args: string[]) => deps.run(cli, args, { env, timeoutMs: 20_000 });
    // Copilot has no command that says whether it is signed in.
    if (cli === "copilot") {
      return { installed: (await run(["--version"])).code !== 127, signedIn: null };
    }
    if (cli === "codex") {
      const { code } = await run(["login", "status"]);
      return { installed: code !== 127, signedIn: code === 127 ? null : code === 0 };
    }
    const result = await run(["auth", "status", "--json"]);
    if (result.code === 127) return { installed: false, signedIn: null };
    try {
      const { loggedIn } = JSON.parse(result.stdout) as { loggedIn?: unknown };
      return { installed: true, signedIn: typeof loggedIn === "boolean" ? loggedIn : null };
    } catch {
      return { installed: true, signedIn: null };
    }
  };

  const wanted = Object.entries(deps.agents()).flatMap(([id, agent]) => {
    const cli = agentCli(agent);
    return cli === undefined || !isSafeAgentId(id) ? [] : [{ id, cli, configDir: agent.configDir }];
  });
  // An installed CLI with no agent of its own still needs its sign-in.
  const spare: { id: string; cli: SetupCli; configDir: undefined }[] = (
    ["codex", "copilot"] as const
  )
    .filter((cli) => !wanted.some((entry) => entry.cli === cli))
    .map((cli) => ({ id: cli, cli, configDir: undefined }));

  const plugins = (await deps.plugins?.()) ?? {};
  const found = await Promise.all(
    [...wanted, ...spare].map(async ({ id, cli, configDir }): Promise<PhoneAccount> => {
      const state = await ask(cli, configDir);
      const quoted = configDir?.replaceAll("'", `'\\''`);
      const prefix = quoted === undefined ? "" : `${VARIABLE[cli]}='${quoted}' `;
      const script = pluginsTarget(id);
      return {
        id,
        cli,
        ...state,
        signInCommand: `${prefix}${SIGN_IN[cli]}`,
        ...(existsSync(join(deps.home, script)) ? { pluginsCommand: `sh ~/${script}` } : {}),
        ...(plugins[id] === undefined ? {} : { plugins: plugins[id] }),
      };
    }),
  );
  return found.filter((entry) => entry.installed || !spare.some((s) => s.id === entry.id));
}
