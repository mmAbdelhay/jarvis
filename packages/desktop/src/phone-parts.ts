// What a person's work needs on the phone, found by reading text only: nothing is run, and no AI is
// asked. The caller hands over what it may read, so an account or project left out never gets here.
import type { PartUse, PhonePart } from "@jarvis/wire";
import { type Meaning, MODULES, PROGRAMS, PROJECT_FILES } from "./phone-parts-catalog.js";

export type WorkText = {
  accounts: {
    id: string;
    cli: "claude" | "codex" | "copilot";
    /** `path` is inside the skill's folder. */
    skills: { name: string; files: { path: string; text: string }[] }[];
    tools: { name: string; command: string }[];
    /** Commands of the settings' hooks. */
    hooks: string[];
  }[];
  /** `files` are the names at the top of the project's folder. */
  projects: { name: string; files: string[] }[];
};

const baseName = (word: string) =>
  word
    .replace(/^["']|["']$/g, "")
    .split("/")
    .pop() ?? "";

/** The programs a shell text starts. Words inside quotes, comments and here-documents may slip in,
 *  which is why only names of the catalog count. */
function commands(shell: string): string[] {
  const found: string[] = [];
  for (const line of shell.split("\n")) {
    const text = line.replace(/^\s*(\$|>|%)\s+/, "").replace(/(^|\s)#.*$/, "");
    for (const part of text.split(/&&|\|\||[;|]|\$\(|`/)) {
      const words = part.trim().split(/\s+/);
      while (
        /^([A-Za-z_][A-Za-z0-9_]*=.*|sudo|exec|time|env|npx|bunx|then|do|if|!)$/.test(
          words[0] ?? "",
        )
      ) {
        words.shift();
      }
      // `php artisan` and `python3 -m playwright` name a second one.
      for (const word of [words[0], words[1] === "-m" ? words[2] : undefined]) {
        if (word) found.push(baseName(word));
      }
    }
  }
  return found;
}

const SHELL_FENCE = /```(?:bash|sh|shell|zsh|console|terminal)[^\n]*\n([\s\S]*?)```/g;
/** `code` in a sentence counts as a command only with something after the program. */
const INLINE = /`([a-z][A-Za-z0-9_.-]*(?: [^`\n]+))`/g;
const IMPORT = /^\s*(?:import|from)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;

function signs(path: string, text: string): { sign: string; meaning: Meaning }[] {
  const programs: string[] = [];
  const modules: string[] = [];
  if (/\.(md|mdx|txt)$/i.test(path)) {
    for (const [, body = ""] of text.matchAll(SHELL_FENCE)) programs.push(...commands(body));
    for (const [, body = ""] of text.replace(/```[\s\S]*?```/g, "").matchAll(INLINE)) {
      programs.push(...commands(body));
    }
  } else if (/\.(sh|bash|zsh)$/.test(path) || /^#!.*\b(ba|z)?sh\b/.test(text)) {
    programs.push(...commands(text));
  }
  if (/\.py$/.test(path)) for (const [, name = ""] of text.matchAll(IMPORT)) modules.push(name);
  return [
    ...programs.map((sign) => ({ sign, meaning: PROGRAMS.get(sign) })),
    ...modules.map((sign) => ({ sign, meaning: MODULES.get(sign) })),
  ].flatMap(({ sign, meaning }) => (meaning === undefined ? [] : [{ sign, meaning }]));
}

function idOf(meaning: Meaning): string {
  if (meaning.kind === "ready") return `pack:${meaning.pack}`;
  if (meaning.kind === "own") return `${meaning.package.from}:${meaning.package.name}`;
  return meaning.kind === "replaced" ? "docker" : meaning.why;
}

const ORDER = { ready: 0, own: 1, replaced: 2, impossible: 3 };

export function findParts(work: WorkText): PhonePart[] {
  const parts = new Map<string, PhonePart>();
  const add = (meaning: Meaning | undefined, use: PartUse) => {
    if (meaning === undefined) return;
    const id = idOf(meaning);
    const part = parts.get(id) ?? { id, uses: [], ...meaning };
    if (!part.uses.some((known) => JSON.stringify(known) === JSON.stringify(use))) {
      part.uses.push(use);
    }
    parts.set(id, part);
  };
  for (const project of work.projects) {
    for (const file of project.files) {
      add(PROJECT_FILES.get(file), { by: "project", project: project.name, sign: file });
    }
  }
  for (const { id: account, cli, skills, tools, hooks } of work.accounts) {
    if (cli !== "claude") add(PROGRAMS.get(cli), { by: "account", account, sign: cli });
    for (const { name, files } of skills) {
      for (const { path, text } of files) {
        for (const { sign, meaning } of signs(path, text)) {
          add(meaning, { by: "skill", account, name, sign });
        }
      }
    }
    for (const { name, command } of tools) {
      const sign = baseName(command);
      add(PROGRAMS.get(sign), { by: "tool", account, name, sign });
    }
    for (const hook of hooks) {
      for (const sign of commands(hook)) add(PROGRAMS.get(sign), { by: "hook", account, sign });
    }
  }
  return [...parts.values()].sort(
    (a, b) =>
      ORDER[a.kind] - ORDER[b.kind] || b.uses.length - a.uses.length || a.id.localeCompare(b.id),
  );
}
