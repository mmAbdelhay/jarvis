// The `secrets:` section of jarvis.yaml: what the user chose on this computer to keep on their
// phone. Choices and names only, never a value. Everything is off until chosen, and anything
// the section says that cannot be read is read as off.
//
//     secrets:
//       projects:
//         acme: { on: true, root: /home/me/acme, files: [.env] }
//       signins: { github: [me], npm: true, composer: false, env: [NPM_TOKEN] }
//
// `root` is the project's folder at the time it was chosen: a project whose folder was changed
// since (a phone may save settings) is off until the desktop chooses again.

import { SETUP_PARTS, type SecretsSignins, type SetupChoices, type SetupPart } from "@jarvis/wire";

export type SecretProjectChoice = { on: boolean; root: string; files: string[] };

export type SecretsConfig = {
  projects: Record<string, SecretProjectChoice>;
  signins: SecretsSignins;
  /** "Terminal setup"; absent until something of it is chosen. */
  terminal?: SetupChoices;
};

export const MAX_SECRET_FILES = 50;
export const MAX_SECRET_NAMES = 50;

export const noSecrets = (): SecretsConfig => ({
  projects: Object.create(null) as Record<string, SecretProjectChoice>,
  signins: { github: [], npm: false, composer: false, env: [] },
});

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/;
export const isGithubLogin = (value: unknown): value is string =>
  typeof value === "string" && GITHUB_LOGIN.test(value);

/** Cloud and cluster sign-ins are not offered: they often reach production. Claude signs in
 *  on the phone itself. The rest would change what programs run. */
const REFUSED_ENV =
  /^(AWS_|AZURE_|ARM_|GOOGLE_|GCLOUD_|GCP_|CLOUDSDK_|KUBE|ANTHROPIC_|CLAUDE_|LD_|DYLD_|JARVIS_|GIT_|BASH_)/i;
const REFUSED_ENV_EXACT = new Set([
  "PATH",
  "HOME",
  "SHELL",
  "ENV",
  "IFS",
  "NODE_OPTIONS",
  "NODE_PATH",
  "PYTHONPATH",
  "PERL5OPT",
  "RUBYOPT",
  "PROMPT_COMMAND",
  "ZDOTDIR",
]);

export function isSecretEnvName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value) &&
    !REFUSED_ENV.test(value) &&
    !REFUSED_ENV_EXACT.has(value)
  );
}

const CLOUD_FILE =
  /(^|\/)(\.aws|\.azure|\.kube|\.config\/gcloud)(\/|$)|(^|\/)(kubeconfig[^/]*|application_default_credentials\.json)$/i;

/** A relative path, forward slashes, inside the project and outside git's own folder. */
export function isSecretPath(value: unknown): value is string {
  if (typeof value !== "string" || value === "" || value.length > 500) return false;
  if (/[\p{Cc}\\]/u.test(value) || value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  if (CLOUD_FILE.test(value)) return false;
  return value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

/** A path or variable name that sounds like it reaches production: ticked only twice. */
export function isProductionName(name: string): boolean {
  return /(^|[^a-z])(prod|production|live)([^a-z]|$)/i.test(name);
}

/** Ignored files worth offering: the usual places local settings and sign-ins live. */
export function isSecretCandidate(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return (
    isSecretPath(path) &&
    !/\.(example|sample|template|dist)$/i.test(base) &&
    /^\.env(\.|$)|\.local(\.|$)|^(auth\.json|\.npmrc|\.yarnrc\.yml|\.pypirc|\.netrc|local\.properties|secrets?\.(json|ya?ml|env))$/i.test(
      base,
    )
  );
}

const object = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const names = (value: unknown, ok: (entry: unknown) => entry is string, max: number): string[] =>
  Array.isArray(value) ? [...new Set(value.filter(ok))].slice(0, max) : [];

/** Never throws: what cannot be read is off. */
export function parseSecrets(raw: unknown, projects: Record<string, unknown>): SecretsConfig {
  const result = noSecrets();
  const root = object(raw);
  for (const [project, entry] of Object.entries(object(root["projects"]))) {
    if (!Object.hasOwn(projects, project)) continue;
    const choice = object(entry);
    if (typeof choice["root"] !== "string") continue;
    result.projects[project] = {
      on: choice["on"] === true,
      root: choice["root"],
      files: names(choice["files"], isSecretPath, MAX_SECRET_FILES),
    };
  }
  const signins = object(root["signins"]);
  result.signins = {
    github: names(signins["github"], isGithubLogin, MAX_SECRET_NAMES),
    npm: signins["npm"] === true,
    composer: signins["composer"] === true,
    env: names(signins["env"], isSecretEnvName, MAX_SECRET_NAMES),
  };
  const terminal = parseSetupChoices(root["terminal"]);
  if (terminal !== undefined) result.terminal = terminal;
  return result;
}

export const MAX_SETUP_NAMES = 500;
export const isSetupName = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.:!@,+-]{0,127}$/.test(value);
export const isSetupPart = (value: unknown): value is SetupPart =>
  SETUP_PARTS.includes(value as SetupPart);

/** Undefined when nothing is on or chosen. */
export function parseSetupChoices(raw: unknown): SetupChoices | undefined {
  const root = object(raw);
  const folders: Record<string, SetupPart[]> = {};
  for (const [id, parts] of Object.entries(object(root["folders"]))) {
    const chosen = names(parts, isSetupPart, SETUP_PARTS.length) as SetupPart[];
    if (isSetupName(id) && id !== "__proto__" && chosen.length > 0) folders[id] = chosen;
  }
  const choices: SetupChoices = {
    on: root["on"] === true,
    agents: names(root["agents"], isSetupName, MAX_SECRET_NAMES),
    shell: names(root["shell"], isSetupName, MAX_SETUP_NAMES),
    folders,
    git: root["git"] === true,
  };
  const chosen = choices.agents.length + choices.shell.length + Object.keys(folders).length;
  return choices.on || choices.git || chosen > 0 ? choices : undefined;
}

/** What the file gets; undefined when nothing is chosen. */
export function secretsForFile(
  secrets: SecretsConfig | undefined,
  projects: Record<string, unknown>,
): SecretsConfig | undefined {
  if (secrets === undefined) return undefined;
  // Read again: a draft may carry anything here.
  const { projects: chosen, signins, terminal } = parseSecrets(secrets, projects);
  const kept = Object.entries(chosen).filter(([, choice]) => choice.on || choice.files.length > 0);
  const { github, npm, composer, env } = signins;
  const signsIn = github.length > 0 || env.length > 0 || npm || composer;
  if (kept.length === 0 && !signsIn && terminal === undefined) {
    return undefined;
  }
  return {
    projects: Object.fromEntries(kept),
    signins,
    ...(terminal === undefined ? {} : { terminal }),
  };
}
