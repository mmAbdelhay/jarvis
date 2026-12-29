// Where "Terminal setup" may write on the phone: paths under the phone's home, nothing else.
import type { SetupCli } from "@jarvis/wire";

/** The home of the phone's Linux, as the image makes it. Laptop paths are rewritten to it. */
export const PHONE_HOME = "/root";

export const SETUP_DIR = ".config/jarvis/terminal-setup";
export const SHELL_TARGET = `${SETUP_DIR}/shell.sh`;
export const GIT_TARGET = `${SETUP_DIR}/gitconfig`;

/** The ready-made and own parts the phone should have. */
export const PARTS_TARGET = `${SETUP_DIR}/parts.json`;
export const agentTarget = (id: string) => `${SETUP_DIR}/agents/${id}.json`;
export const toolsTarget = (key: string) => `${SETUP_DIR}/tools/${key}.json`;
export const pluginsTarget = (key: string) => `${SETUP_DIR}/plugins/${key}.sh`;

/** An account's own config folder, or the CLI's usual one when the laptop's agent has none. */
export const phoneFolder = (cli: SetupCli, id: string | undefined) =>
  id === undefined ? `.${cli}` : `.config/${cli}-accounts/${id}`;

/** Never carried and never written, wherever they are found. */
export const isCredentialName = (name: string) =>
  /^(\.credentials\.json|\.claude\.json|auth\.json|\.env(\..*)?|\.netrc|\.npmrc|id_(rsa|dsa|ecdsa|ed25519))$|\.(pem|key|p12|pfx)$/i.test(
    name,
  );

const ID = "[A-Za-z0-9][A-Za-z0-9._-]{0,63}";
const FIXED = new RegExp(
  `^${SETUP_DIR.replaceAll(".", "\\.")}/(shell\\.sh|gitconfig|parts\\.json|(agents|tools)/${ID}\\.json|plugins/${ID}\\.sh)$`,
);
const ACCOUNT = new RegExp(
  `^(\\.(claude|codex|copilot)|\\.config/(claude|codex|copilot)-accounts/${ID})/(CLAUDE\\.md|AGENTS\\.md|copilot-instructions\\.md|settings\\.json|keybindings\\.json|config\\.toml|(skills|commands|agents|prompts)/.+)$`,
);

/** Claude's rules, and what its CLAUDE.md imports: Markdown only, not the history or a plugin. */
const RULE = new RegExp(
  `^(\\.claude|\\.config/claude-accounts/${ID})/(?!(projects|plugins)/)([^./][^/]*/)*[^./][^/]*\\.md$`,
);

const FOLDER = new RegExp(
  `^(\\.(claude|codex|copilot)|\\.config/(claude|codex|copilot)-accounts/${ID})$`,
);

/** An account's config folder, relative to the phone's home. */
export const isAccountFolder = (value: unknown): value is string =>
  typeof value === "string" && FOLDER.test(value);

/** What a skill may bring besides text. No archives or programs: those cannot be looked into. */
export const isPictureOrFont = (path: string) =>
  /\/skills\/.+\.(png|jpe?g|gif|webp|ico|pdf|ttf|otf|woff2?|docx|pptx|xlsx)$/i.test(path);

export function isSetupTarget(target: string): boolean {
  if (target.length > 500 || /[\p{Cc}\\]/u.test(target)) return false;
  if (FIXED.test(target)) return true;
  if (!ACCOUNT.test(target) && !RULE.test(target)) return false;
  return (
    target.split("/").every((part) => part !== "" && part !== "." && part !== "..") &&
    !isCredentialName(target.slice(target.lastIndexOf("/") + 1))
  );
}
