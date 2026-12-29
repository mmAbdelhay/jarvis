// What an account's instructions are made of: its CLAUDE.md, the Markdown files that one brings in
// with `@path`, and the rules folder beside it.
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { isWithin } from "@jarvis/platform";
import type { Found } from "./phone-setup-source.js";

/** Claude follows an import inside an import this far. */
const MAX_HOPS = 4;
const MAX_BYTES = 1_048_576;

/** The `@path.md` of a text, as Claude reads them: not in code, not inside a word. */
export function importsOf(text: string): string[] {
  const prose = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");
  return [...prose.matchAll(/(?:^|\s)@([^\s@]+\.md)(?![A-Za-z0-9_/-])/g)].map(
    (match) => match[1] as string,
  );
}

/** The files that `start` (a full path) imports, below `root` only. One that leads out is named, not followed. */
export async function importedFiles(root: string, home: string, start: string): Promise<Found[]> {
  const seen = new Set([start]);
  const found: Found[] = [];
  let level = [start];
  for (let hop = 0; hop < MAX_HOPS && level.length > 0; hop++) {
    const next: string[] = [];
    for (const file of level) {
      for (const name of importsOf(await readFile(file, "utf8").catch(() => ""))) {
        const wanted = resolve(dirname(file), name.replace(/^~(?=\/)/, home));
        const full = await realpath(wanted).catch(() => undefined);
        if (full === undefined || seen.has(full)) continue;
        seen.add(full);
        const info = await stat(full).catch(() => undefined);
        if (info === undefined || !info.isFile()) continue;
        if (!isWithin(full, root)) {
          found.push({ path: `@${name}`, full, problem: "outside" });
          continue;
        }
        found.push({ path: relative(root, full).split(sep).join("/"), full });
        if (info.size <= MAX_BYTES) next.push(full);
      }
    }
    level = next;
  }
  return found;
}
