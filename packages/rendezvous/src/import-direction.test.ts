import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The rendezvous must stay deployable on a Worker: production source imports
// only @jarvis/wire, relative files, and `ws` (node.ts alone, plus node:*
// there and in node-main.ts). Tests may also import vitest, @jarvis/platform
// (to mint real device keys) and node:*.
const ROOT = fileURLToPath(new URL(".", import.meta.url));

const NODE_ONLY = new Set(["node.ts", "node-main.ts"]);

function files(): string[] {
  return readdirSync(ROOT)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => `${ROOT}${f}`);
}

function specifiers(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  return [
    ...code.matchAll(/(?<!\.)\bfrom\s+(["`])([^"`]*)\1/g),
    ...code.matchAll(/\bimport\s*\(?\s*(["`])([^"`]*)\1/g),
    ...code.matchAll(/\brequire\(\s*(["`])([^"`]*)\1\s*\)/g),
  ].map((m) => m[2] ?? "");
}

function violations(list: { path: string; source: string }[]): [string, string][] {
  const found: [string, string][] = [];
  for (const { path, source } of list) {
    const name = path.slice(ROOT.length);
    const isTest = name.endsWith(".test.ts");
    for (const spec of specifiers(source)) {
      if (spec === "@jarvis/wire") continue;
      if (spec.startsWith(".") && resolve(dirname(path), spec).startsWith(ROOT)) continue;
      if (spec.startsWith("node:") && (isTest || NODE_ONLY.has(name))) continue;
      if (spec === "ws" && (name === "node.ts" || name === "node.test.ts")) continue;
      if (isTest && (spec === "vitest" || spec === "@jarvis/platform")) continue;
      found.push([name, spec]);
    }
  }
  return found;
}

const Q = '"';
const imp = (spec: string) => `import x from ${Q}${spec}${Q};`;

describe("@jarvis/rendezvous import direction", () => {
  it.each([
    ["core.ts", "@jarvis/platform"],
    ["core.ts", "node:crypto"],
    ["verify.ts", "ws"],
    ["worker.ts", "ws"],
    ["core.ts", "@jarvis/core"],
    ["core.ts", "../../remote/src/x.js"],
    ["core.ts", "vitest"],
  ])("flags %s importing %s", (name, spec) => {
    expect(violations([{ path: `${ROOT}${name}`, source: imp(spec) }])).toEqual([[name, spec]]);
  });

  it("allows ws in node.ts and platform only in tests", () => {
    expect(violations([{ path: `${ROOT}node.ts`, source: imp("ws") }])).toEqual([]);
    expect(violations([{ path: `${ROOT}a.test.ts`, source: imp("@jarvis/platform") }])).toEqual([]);
  });

  it("has no violations across the real tree", () => {
    const list = files().map((path) => ({ path, source: readFileSync(path, "utf8") }));
    expect(violations(list)).toEqual([]);
  });
});
