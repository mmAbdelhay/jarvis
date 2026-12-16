import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The tracker's test kit (fixture git repos, the fake GitHub server) lives in
// tracker/__fixtures__ and is for tests only. Shipped code that imports it
// would pull a fake HTTP server and throwaway-repo code into the app, so only
// *.test.* files may import it. The kit's own files import each other and are
// exempt (nothing inside a __fixtures__ folder is scanned).

const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../..");

// Every package that ships code into the app, scanned whole: a re-export from
// packages/platform/src/index.ts, or a desktop file that is not itself named
// "tracker", would leak the kit just as surely as a tracker module would.
const ROOTS = [
  "packages/platform/src",
  "packages/core/src",
  "packages/desktop/src",
  "packages/desktop/renderer",
];

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs"];
const SKIPPED_DIRS = new Set(["node_modules", "dist", "vendor", "__fixtures__"]);

// `from "x"` (import and re-export), `import "x"`, `import("x")`,
// `require("x")` (and so `import x = require("x")`), with any quote style.
const IMPORT_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'`])([^"'`]+)\1/g;

const fixtureImports = (source: string): string[] => {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const found: string[] = [];
  for (const match of code.matchAll(IMPORT_SPECIFIER)) {
    const specifier = match[2];
    if (specifier?.includes("__fixtures__")) found.push(specifier);
  }
  return found;
};

// A specifier is an offence when it names tracker/__fixtures__ outright, or
// when it is a relative __fixtures__ path from a file inside a tracker folder
// (`../__fixtures__/git.js` from tracker/store/).
const offendingImports = (source: string, file: string): string[] => {
  const inTracker = file.split(/[\\/]/).slice(0, -1).includes("tracker");
  return fixtureImports(source).filter(
    (specifier) =>
      specifier.includes("tracker/__fixtures__") || (inTracker && specifier.startsWith(".")),
  );
};

const isSourceFile = (name: string): boolean =>
  SOURCE_EXTENSIONS.some((ext) => name.endsWith(ext)) && !/\.test\./.test(name);

const sourceFiles = async (dir: string): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) found.push(...(await sourceFiles(path)));
      continue;
    }
    if (entry.isFile() && isSourceFile(entry.name)) found.push(path);
  }
  return found;
};

describe("the tracker test kit", () => {
  it("recognises an import from __fixtures__", () => {
    expect(fixtureImports('import { x } from "./__fixtures__/index.js";')).toEqual([
      "./__fixtures__/index.js",
    ]);
    expect(fixtureImports('const kit = await import("../__fixtures__/git.js");')).toEqual([
      "../__fixtures__/git.js",
    ]);
    expect(fixtureImports('// import { x } from "./__fixtures__/index.js";')).toEqual([]);
    expect(fixtureImports('import { x } from "./store.js";')).toEqual([]);
  });

  it("recognises require, import-equals and template-literal imports", () => {
    expect(fixtureImports('const kit = require("./__fixtures__/index.js");')).toEqual([
      "./__fixtures__/index.js",
    ]);
    expect(fixtureImports('import kit = require("../__fixtures__/git.js");')).toEqual([
      "../__fixtures__/git.js",
    ]);
    // The kit's path built at runtime: the literal "${name}" stays in the specifier.
    const placeholder = ["$", "{name}"].join("");
    expect(
      fixtureImports(`const kit = await import(\`../__fixtures__/${placeholder}.js\`);`),
    ).toEqual([`../__fixtures__/${placeholder}.js`]);
    expect(fixtureImports('export * from "./__fixtures__/index.js";')).toEqual([
      "./__fixtures__/index.js",
    ]);
  });

  it("flags tracker/__fixtures__ anywhere, and relative __fixtures__ only from tracker code", () => {
    const reexport = 'export * from "./tracker/__fixtures__/index.js";';
    expect(offendingImports(reexport, join("packages", "platform", "src", "index.ts"))).toEqual([
      "./tracker/__fixtures__/index.js",
    ]);
    expect(
      offendingImports('import { kit } from "@jarvis/platform/tracker/__fixtures__";', "main.ts"),
    ).toEqual(["@jarvis/platform/tracker/__fixtures__"]);
    const relativeKit = 'import { kit } from "../__fixtures__/git.js";';
    expect(offendingImports(relativeKit, `src${sep}tracker${sep}store${sep}store.ts`)).toEqual([
      "../__fixtures__/git.js",
    ]);
    expect(offendingImports(relativeKit, "src/tracker/store.ts")).toEqual([
      "../__fixtures__/git.js",
    ]);
    // Another package's own __fixtures__, outside any tracker folder, is not
    // this guard's business.
    expect(offendingImports(relativeKit, "src/session/runner.ts")).toEqual([]);
  });

  it("is imported only by test files", async () => {
    const offenders: string[] = [];
    for (const root of ROOTS) {
      const dir = join(repoRoot, root);
      if (!existsSync(dir)) continue;
      for (const path of await sourceFiles(dir)) {
        const file = relative(repoRoot, path);
        for (const specifier of offendingImports(await readFile(path, "utf8"), file)) {
          offenders.push(`${file} -> ${specifier}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
