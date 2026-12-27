// What of a config file may go: the sign-ins, variables and laptop-only parts are taken out, and
// hooks are made to do nothing where their program is missing.
import type { SetupDesktopView } from "@jarvis/wire";
import { isSecretKey, looksSecret } from "./phone-setup-screen.js";

export type Cleaned = {
  /** Undefined: the whole file stays on the laptop. */
  text?: string;
  /** Names of what was taken out because it looks secret. */
  secrets: string[];
  hooks: SetupDesktopView["hooks"];
};

/** Settings that are credentials, run a program for one, or hold variables. */
const DROPPED = [
  "env",
  "apiKeyHelper",
  "awsAuthRefresh",
  "awsCredentialExport",
  "otelHeadersHelper",
  "forceLoginOrgUUID",
  "mcpServers",
  "oauthAccount",
  "primaryApiKey",
];

const MAC =
  /\/Applications\/|\/opt\/homebrew|\/System\/|\/Library\/|\.app\/Contents|\bosascript\b|\bafplay\b|\bterminal-notifier\b/;

const BUILTIN = new Set(
  "if for while until case [ [[ test echo printf cd : exit true false export set source . ( { ! read".split(
    " ",
  ),
);

const SCRIPT = /\.(sh|bash|js|mjs|cjs|ts|py|rb|php|pl)["']?$/;

/** The command with a check in front that its program, and its script, are there. */
export function guardCommand(command: string): { command: string; program: string } | undefined {
  const words = command.trim().match(/"[^"]*"|'[^']*'|[^\s;&|()<>]+/g) ?? [];
  let at = 0;
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at] ?? "")) at++;
  const program = words[at];
  if (program === undefined || BUILTIN.has(program)) return undefined;
  const plain = (word: string) => /^["']?[A-Za-z0-9_./$~{}+-]+["']?$/.test(word);
  if (!plain(program)) return undefined;
  const checks = [`command -v ${program} >/dev/null 2>&1 || exit 0`];
  const script = words.slice(at + 1).find((word) => !word.startsWith("-"));
  if (script !== undefined && SCRIPT.test(script) && plain(script)) {
    checks.push(`[ -e ${script} ] || exit 0`);
  }
  const name = program.replace(/["']/g, "");
  return {
    command: `${checks.join("\n")}\n${command}`,
    program: name.slice(name.lastIndexOf("/") + 1),
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `rewrite` turns the laptop's paths into the phone's. */
export function cleanJson(
  file: string,
  source: string,
  rewrite: (text: string) => string,
): Cleaned {
  const secrets: string[] = [];
  const hooks: Cleaned["hooks"] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { secrets, hooks };
  }
  if (!isObject(parsed)) return { secrets, hooks };
  for (const key of DROPPED) delete parsed[key];

  /** A `{ type, command }`, or undefined when it cannot go at all. */
  const command = (entry: unknown, where: string): unknown => {
    if (!isObject(entry) || typeof entry["command"] !== "string") return entry;
    const text = entry["command"];
    if (MAC.test(text)) {
      hooks.push({ name: where, why: "removed" });
      return undefined;
    }
    const guarded = guardCommand(rewrite(text));
    if (guarded === undefined) return entry;
    hooks.push({ name: `${where}: ${guarded.program}`, why: "guarded" });
    return { ...entry, command: guarded.command };
  };

  const walk = (value: unknown, where: string): unknown => {
    if (typeof value === "string") {
      if (!looksSecret(value)) return value;
      secrets.push(`${file}: ${where}`);
      return undefined;
    }
    if (Array.isArray(value)) {
      return value.map((entry) => walk(entry, where)).filter((entry) => entry !== undefined);
    }
    if (!isObject(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const at = where === "" ? key : `${where}.${key}`;
      if (typeof entry === "string" && entry !== "" && isSecretKey(key)) {
        secrets.push(`${file}: ${at}`);
        continue;
      }
      const next = walk(entry, at);
      if (next !== undefined) out[key] = next;
    }
    return out;
  };

  // Screened first, so that the check put in front of a hook is not itself screened.
  const clean = walk(parsed, "") as Record<string, unknown>;
  if (isObject(clean["hooks"])) {
    for (const [event, groups] of Object.entries(clean["hooks"])) {
      if (!Array.isArray(groups)) continue;
      clean["hooks"][event] = groups.flatMap((group) => {
        if (!isObject(group) || !Array.isArray(group["hooks"])) return [group];
        const kept = group["hooks"].flatMap((entry) => command(entry, event) ?? []);
        return kept.length === 0 ? [] : [{ ...group, hooks: kept }];
      });
    }
  }
  if (clean["statusLine"] !== undefined) {
    const line = command(clean["statusLine"], "statusLine");
    if (line === undefined) delete clean["statusLine"];
    else clean["statusLine"] = line;
  }
  return { text: rewrite(`${JSON.stringify(clean, null, 2)}\n`), secrets, hooks };
}

/** Codex's config.toml, without the sections that hold variables, headers or laptop folders. */
export function cleanToml(
  file: string,
  source: string,
  rewrite: (text: string) => string,
): Cleaned {
  let skipping = false;
  const kept = source.split("\n").filter((line) => {
    const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    if (header) {
      skipping = /^(projects|mcp_servers|shell_environment_policy|model_providers)\b/.test(
        header[1] as string,
      );
    }
    return !skipping && !(MAC.test(line) && /^\s*notify\s*=/.test(line));
  });
  const text = kept.join("\n");
  return looksSecret(text)
    ? { secrets: [file], hooks: [] }
    : { text: rewrite(text), secrets: [], hooks: [] };
}

const PLUGIN = /^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SOURCE = /^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,300}$/;

/** A script that installs the same plugins from their marketplaces, on the phone. */
export function pluginScript(
  installed: string,
  marketplaces: string,
  configDir: string | undefined,
): { text?: string; skipped: string[] } {
  const skipped: string[] = [];
  let plugins: string[];
  let known: Record<string, { source?: Record<string, unknown> }>;
  try {
    plugins = Object.keys((JSON.parse(installed) as { plugins?: object }).plugins ?? {});
    known = JSON.parse(marketplaces) as typeof known;
  } catch {
    return { skipped };
  }
  const added = new Set<string>();
  const installs: string[] = [];
  for (const plugin of plugins.sort()) {
    const market = plugin.slice(plugin.lastIndexOf("@") + 1);
    const source = known[market]?.source;
    const from = source?.["repo"] ?? source?.["url"];
    if (
      !PLUGIN.test(plugin) ||
      typeof from !== "string" ||
      !SOURCE.test(from) ||
      looksSecret(from)
    ) {
      skipped.push(plugin);
      continue;
    }
    added.add(from);
    installs.push(`claude plugin install '${plugin}' || failed=1`);
  }
  if (installs.length === 0) return { skipped };
  const lines = [
    "#!/bin/sh",
    ...(configDir === undefined ? [] : [`export CLAUDE_CONFIG_DIR='${configDir}'`]),
    ...[...added].map((from) => `claude plugin marketplace add '${from}'`),
    // One that cannot be installed does not stop the others.
    "failed=0",
    ...installs,
    "exit $failed",
  ];
  return { text: `${lines.join("\n")}\n`, skipped };
}
