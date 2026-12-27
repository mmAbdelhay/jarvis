// What a file of "Terminal setup" is called to a person, from its path on the phone.
import type { MessageKey } from "./i18n";

export function setupName(target: string): { key: MessageKey; params?: { name: string } } {
  const [, kind, id, rest] =
    /^\.config\/(claude|codex|copilot)-accounts\/([^/]+)\/(.+)$/.exec(target) ?? [];
  if (kind !== undefined) return { key: "setup.file", params: { name: `${id}: ${rest}` } };
  if (target.endsWith("/shell.sh")) return { key: "setup.shell" };
  if (target.endsWith("/gitconfig")) return { key: "setup.git" };
  const managed = /\/(agents|plugins|tools)\/([^/]+)\.(json|sh)$/.exec(target);
  if (managed !== null) {
    const name = managed[2] as string;
    const keys = {
      agents: "setup.account",
      plugins: "setup.plugins",
      tools: "setup.tools",
    } as const;
    return { key: keys[managed[1] as keyof typeof keys], params: { name } };
  }
  return {
    key: "setup.file",
    params: { name: target.replace(/^\.(claude|codex|copilot)\//, "$1: ") },
  };
}
