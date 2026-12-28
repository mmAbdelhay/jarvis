// What this computer holds for each sign-in, read at the moment it is asked for.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { MAX_SECRET_BYTES } from "@jarvis/wire";
import { isGithubLogin } from "./phone-secrets-config.js";
import { ghEnv, type SecretRun } from "./phone-secrets-run.js";

export type GhAccount = { login: string; sendable: boolean };

/**
 * gh 2.105+ can hold sign-ins that expire and renew themselves; a copy of one would be renewed
 * on the phone and signed out here. `gh auth status --json hosts` marks them `refreshable`, with
 * `tokenExpiresAt` / `refreshTokenExpiresAt` (cli/cli, pkg/cmd/auth/status/status.go). Anything
 * that cannot be told for sure counts as expiring.
 */
export async function ghAccounts(run: SecretRun, env: NodeJS.ProcessEnv): Promise<GhAccount[]> {
  const result = await run(
    "gh",
    ["auth", "status", "--hostname", "github.com", "--json", "hosts"],
    {
      env: ghEnv(env),
    },
  );
  try {
    const parsed = JSON.parse(result.stdout) as {
      hosts?: Record<string, Record<string, unknown>[]>;
    };
    return (parsed.hosts?.["github.com"] ?? []).flatMap((entry) => {
      const login = entry["login"];
      if (!isGithubLogin(login)) return [];
      const renews =
        entry["refreshable"] === true ||
        entry["tokenExpiresAt"] !== undefined ||
        entry["refreshTokenExpiresAt"] !== undefined;
      return [{ login, sendable: entry["state"] === "success" && !renews }];
    });
  } catch {
    return [];
  }
}

/** OAuth-app and personal tokens. `ghu_`/`ghs_` (GitHub App) tokens expire; anything unknown
 *  is treated the same way. */
const LASTING_TOKEN = /^(gho_|ghp_|github_pat_)[A-Za-z0-9_]+$|^[0-9a-f]{40}$/;

/** Undefined when it must not or cannot be sent. */
export async function ghToken(
  run: SecretRun,
  env: NodeJS.ProcessEnv,
  login: string,
): Promise<string | undefined> {
  const account = (await ghAccounts(run, env)).find((entry) => entry.login === login);
  if (account?.sendable !== true) return undefined;
  const result = await run("gh", ["auth", "token", "--hostname", "github.com", "--user", login], {
    env: ghEnv(env),
  });
  const token = result.stdout.trim();
  return result.code === 0 && LASTING_TOKEN.test(token) ? token : undefined;
}

/** The registry sign-in lines of an .npmrc, and nothing else in it. */
export const NPM_AUTH_LINE =
  /^\s*((?:\/\/[^=\s]+:)?_(?:authToken|auth|password)|\/\/[^=\s]+:username)\s*=\s*\S/;

export const npmKey = (line: string): string | undefined => NPM_AUTH_LINE.exec(line)?.[1];

/** One line per key (the last wins), sorted: the same content hashes the same on both sides. */
export function npmAuth(text: string): string | undefined {
  const lines = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const key = npmKey(line);
    if (key !== undefined) lines.set(key, line.trim());
  }
  if (lines.size === 0) return undefined;
  return `${[...lines.keys()]
    .sort()
    .map((key) => lines.get(key))
    .join("\n")}\n`;
}

async function readSmall(path: string): Promise<string | undefined> {
  try {
    const text = await readFile(path, "utf8");
    return Buffer.byteLength(text) > MAX_SECRET_BYTES ? undefined : text;
  } catch {
    return undefined;
  }
}

export async function laptopNpm(home: string, env: NodeJS.ProcessEnv) {
  const path = env["NPM_CONFIG_USERCONFIG"] || join(home, ".npmrc");
  const text = await readSmall(path);
  return text === undefined ? undefined : npmAuth(text);
}

/** auth.json, without GitLab's OAuth entries: those expire and renew. */
export async function laptopComposer(home: string, env: NodeJS.ProcessEnv) {
  const folders = [env["COMPOSER_HOME"], join(home, ".composer"), join(home, ".config/composer")];
  for (const folder of folders) {
    if (!folder) continue;
    const text = await readSmall(join(folder, "auth.json"));
    if (text === undefined) continue;
    try {
      const auth: unknown = JSON.parse(text);
      if (typeof auth !== "object" || auth === null || Array.isArray(auth)) return undefined;
      const { "gitlab-oauth": _renews, ...kept } = auth as Record<string, unknown>;
      return `${JSON.stringify(kept, null, 4)}\n`;
    } catch {
      // Never quoted: a parse error carries the text it failed on.
      return undefined;
    }
  }
  return undefined;
}

/**
 * The environment a login shell sets up, which a Jarvis opened from the dock does not have.
 * Read into memory for the chosen names only.
 */
export async function shellVariables(
  run: SecretRun,
  env: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  const mark = "__jarvis_env__";
  const shell = env["SHELL"] || "/bin/sh";
  const result = await run(shell, ["-ilc", `printf '${mark}'; env -0; printf '${mark}'`], {
    env,
    timeoutMs: 10_000,
  });
  const body = result.stdout.split(mark)[1];
  if (body === undefined) return env;
  const variables: NodeJS.ProcessEnv = { ...env };
  for (const entry of body.split("\0")) {
    const at = entry.indexOf("=");
    if (at > 0) variables[entry.slice(0, at)] = entry.slice(at + 1);
  }
  return variables;
}
