// "Accounts" on This phone: what its core says of each agent's sign-in.
import type { GithubAccounts, Read } from "./copy-replies";

const PLUGINS = ["waiting", "installing", "installed", "failed"] as const;
export type PluginsState = (typeof PLUGINS)[number];

export type PhoneAccount = {
  id: string;
  cli: "claude" | "codex" | "copilot";
  installed: boolean;
  /** null: the tool cannot say. */
  signedIn: boolean | null;
  signInCommand: string;
  pluginsCommand?: string;
  plugins?: PluginsState;
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

function account(value: unknown): PhoneAccount[] {
  const { id, cli, installed, signedIn, signInCommand, pluginsCommand, plugins } = record(value);
  if (typeof id !== "string" || typeof signInCommand !== "string") return [];
  if (cli !== "claude" && cli !== "codex" && cli !== "copilot") return [];
  return [
    {
      id,
      cli,
      installed: installed === true,
      signedIn: typeof signedIn === "boolean" ? signedIn : null,
      signInCommand,
      ...(typeof pluginsCommand === "string" ? { pluginsCommand } : {}),
      ...(PLUGINS.includes(plugins as PluginsState) ? { plugins: plugins as PluginsState } : {}),
    },
  ];
}

export const readPhoneAccounts: Read<{ accounts: PhoneAccount[] }> = (value) => {
  const raw = record(value);
  if (raw.ok !== true) return { ok: false, reason: String(raw.reason ?? "failed"), text: "" };
  return { ok: true, accounts: Array.isArray(raw.accounts) ? raw.accounts.flatMap(account) : [] };
};

export const pluginsLine = {
  waiting: "accounts.pluginsWaiting",
  installing: "accounts.pluginsInstalling",
  installed: "accounts.pluginsInstalled",
  failed: "accounts.pluginsFailed",
} as const;

export function accountState(entry: PhoneAccount) {
  if (!entry.installed) return "accounts.missing" as const;
  if (entry.signedIn === null) return "accounts.unknown" as const;
  return entry.signedIn ? ("accounts.in" as const) : ("accounts.out" as const);
}

/** Adds an account to `gh`. The newest would become the default, which projects with no account
 *  of their own push as, so the one that was stays it. */
export function githubSignIn(github: GithubAccounts | undefined): string {
  const active = github?.accounts.find((entry) => entry.active)?.login;
  const login = "gh auth login --hostname github.com --git-protocol https --web";
  return active === undefined
    ? login
    : `${login} && gh auth switch --hostname github.com --user ${active}`;
}

export type SignInStep = { name: string; command: string };

/** What is not signed in: GitHub first, then each agent. A tool that cannot say comes last. */
export function stepsToSignIn(
  accounts: readonly PhoneAccount[],
  github: GithubAccounts | undefined,
): SignInStep[] {
  const command = githubSignIn(github);
  const names = github?.needed.map((login) => `GitHub ${login}`) ?? [];
  if (names.length === 0 && github?.accounts.length === 0) names.push("GitHub");
  const agents = (state: false | null) =>
    accounts
      .filter((entry) => entry.installed && entry.signedIn === state)
      .map((entry) => ({ name: entry.id, command: entry.signInCommand }));
  return [...names.map((name) => ({ name, command })), ...agents(false), ...agents(null)];
}

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** One line for the phone's terminal that runs every sign-in, one after another. It waits before
 *  each: the browser has to be in the right account first. */
export function signInAll(steps: readonly SignInStep[]): string {
  const ask = "Switch the browser to this account. Enter starts, s skips: ";
  const each = steps.map(
    ({ name, command }, i) =>
      `jarvis_in ${quoted(`${i + 1} of ${steps.length}: ${name}`)} ${quoted(command)}`,
  );
  return [
    "clear 2>/dev/null",
    `jarvis_in() { printf '\\n%s\\n%s' "$1" ${quoted(ask)}; read -r REPLY || return 0; [ "$REPLY" = s ] || eval "$2"; }`,
    ...each,
    "unset -f jarvis_in",
    "printf '\\nDone. Go back to Accounts.\\n'",
  ].join("; ");
}
