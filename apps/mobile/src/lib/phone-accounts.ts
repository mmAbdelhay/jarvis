// "Accounts" on This phone: what its core says of each agent's sign-in.
import type { Read } from "./copy-replies";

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
