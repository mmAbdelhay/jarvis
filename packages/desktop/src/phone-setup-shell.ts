// The aliases, functions and plain exports of shell rc files, read as text. Nothing here runs
// them; `bash -n` (parse only) is the one program asked, by the caller.
import type { SetupShellKind } from "@jarvis/wire";
import { looksSecret } from "./phone-setup-screen.js";

export type ShellItem = {
  name: string;
  kind: SetupShellKind;
  text: string;
  problem?: "mac" | "zsh" | "secret" | "too-large";
};

const MAX_ITEM_BYTES = 16_384;

type Scan = { quote: "'" | '"' | ""; depth: number; continued: boolean; heredoc: string[] };

const fresh = (): Scan => ({ quote: "", depth: 0, continued: false, heredoc: [] });

/** Follows quotes, comments, braces and here-documents across one more line. */
function scan(state: Scan, line: string): void {
  if (state.heredoc.length > 0) {
    if (line.trim() === state.heredoc[0]) state.heredoc.shift();
    return;
  }
  state.continued = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (state.quote === "'") {
      if (c === "'") state.quote = "";
      continue;
    }
    if (c === "\\") {
      if (i === line.length - 1) state.continued = true;
      i++;
      continue;
    }
    if (state.quote === '"') {
      if (c === '"') state.quote = "";
      continue;
    }
    if (c === "'" || c === '"') state.quote = c;
    else if (c === "#" && (i === 0 || /[\s;&|(]/.test(line[i - 1] as string))) break;
    else if (c === "{") state.depth++;
    else if (c === "}") state.depth--;
    else if (c === "<" && line[i + 1] === "<" && line[i + 2] !== "<" && line[i - 1] !== "<") {
      const word = /^<<-?\s*["']?([A-Za-z_][A-Za-z0-9_]*)/.exec(line.slice(i));
      if (word) state.heredoc.push(word[1] as string);
    }
  }
}

const open = (state: Scan) => state.quote !== "" || state.continued || state.heredoc.length > 0;

const ALIAS = /^\s*alias\s+(?:--\s+)?([A-Za-z0-9_.:!@,+-]+)=/;
const FUNCTION =
  /^(?:function\s+([A-Za-z_][A-Za-z0-9_:.-]*)\s*(?:\(\s*\))?|([A-Za-z_][A-Za-z0-9_:.-]*)\s*\(\s*\))\s*(.*)$/;
const EXPORT = /^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)=/;
const SOURCE =
  /^\s*(?:\[\[?[^\]]*\]\]?\s*&&\s*)?(?:source|\.)\s+["']?((?:~|\$HOME|\$\{HOME\}|\/)[^\s"';&|]+)/;
const BLOCK_START = /^\s*(if|for|while|until|case|select)\b/;
const BLOCK_END = /(?:^|;)\s*(fi|done|esac)\b/;

/** The top-level definitions of one file, and the files it sources by a literal path. */
export function parseShell(source: string): { items: ShellItem[]; sources: string[] } {
  const lines = source.split(/\r?\n/);
  const items: ShellItem[] = [];
  const sources: string[] = [];
  let block = 0;
  for (let i = 0; i < lines.length; ) {
    const line = lines[i] as string;
    const fn = FUNCTION.exec(line);
    const state = fresh();
    const taken = [line];
    scan(state, line);
    i++;
    const more = () => {
      const next = lines[i] as string;
      taken.push(next);
      scan(state, next);
      i++;
    };
    if (fn) {
      // The brace may sit on a later line.
      while (
        i < lines.length &&
        (open(state) || !taken.join("").includes("{") || state.depth > 0)
      ) {
        if (!taken.join("").includes("{") && taken.length > 2) break;
        more();
      }
    } else {
      while (i < lines.length && open(state)) more();
    }
    const text = taken.join("\n").trimEnd();
    if (BLOCK_START.test(line)) {
      if (!BLOCK_END.test(text)) block++;
      continue;
    }
    if (block > 0) {
      if (BLOCK_END.test(line)) block--;
      continue;
    }
    const alias = ALIAS.exec(line);
    const exported = EXPORT.exec(line);
    const sourced = SOURCE.exec(line);
    if (fn && text.includes("{")) {
      items.push(item((fn[1] ?? fn[2]) as string, "function", text));
    } else if (alias) {
      items.push(item(alias[1] as string, "alias", text.trimStart()));
    } else if (exported && !/\$\(|`/.test(text)) {
      items.push(item(exported[1] as string, "export", text.trimStart()));
    } else if (sourced) {
      sources.push(sourced[1] as string);
    }
  }
  return { items, sources };
}

const MAC_PATHS =
  /\/Applications\/|\/opt\/homebrew|\/usr\/local\/(?:Cellar|opt)\/|\/System\/|\/Library\/|\bLibrary\/Application Support|\.app\/Contents|\/Users\/Shared\/|\bHerd\b/;
const MAC_COMMANDS =
  /(?:^|[;&|(`{]|=\s*["']|\$\(|\bsudo\s+|\bxargs\s+)\s*(?:brew|open|pbcopy|pbpaste|osascript|defaults|launchctl|caffeinate|mdfind|sips|xcrun|xcodebuild|xed|say|diskutil|dscacheutil|networksetup|scutil|pmset|softwareupdate|herd|valet)(?=$|[\s"';&|)])/m;
const ZSH =
  /\$\{\(|\$\{[A-Za-z_][A-Za-z0-9_]*:[htreal]\}|^\s*alias\s+-[gs]\b|\b(?:setopt|unsetopt|autoload|compdef|bindkey|zle|vared|zstyle|zmodload|compinit)\b|\bprint\s+-[PrnlzD]|\$\+|\(\.[DNom]*\)|\$\{=|\$\{\^/m;

function item(name: string, kind: SetupShellKind, text: string): ShellItem {
  const problem =
    Buffer.byteLength(text) > MAX_ITEM_BYTES
      ? "too-large"
      : looksSecret(text) || (kind === "export" && secretExport(name, text))
        ? "secret"
        : MAC_PATHS.test(text) || MAC_COMMANDS.test(body(kind, text))
          ? "mac"
          : ZSH.test(text)
            ? "zsh"
            : undefined;
  return { name, kind, text, ...(problem === undefined ? {} : { problem }) };
}

/** A variable named like a credential with a literal value. */
function secretExport(name: string, text: string): boolean {
  if (!/(TOKEN|SECRET|PASSWORD|PASSWD|_KEY$|APIKEY|_PAT$|CREDENTIAL|_PWD$)/i.test(name)) {
    return false;
  }
  const value = text.slice(text.indexOf("=") + 1).replace(/^["']|["']$/g, "");
  return value !== "" && !value.startsWith("$") && !value.startsWith("/") && !value.startsWith("~");
}

/** An alias's value is a command line of its own. */
function body(kind: SetupShellKind, text: string): string {
  if (kind !== "alias") return text;
  return text.slice(text.indexOf("=") + 1).replace(/^["']|["']$/g, "");
}

/** The later definition of a name wins, as in a shell. Aliases and variables are apart. */
export function lastDefinitions(items: readonly ShellItem[]): ShellItem[] {
  const byName = new Map<string, ShellItem>();
  for (const entry of items) {
    byName.delete(entry.name);
    byName.set(entry.name, entry);
  }
  return [...byName.values()];
}
