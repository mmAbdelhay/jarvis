// Bundles src/extension.ts (with yjs and the co-edit rules from @jarvis/core) into one CommonJS
// extension.js, then packs dist/jarvis-coedit.vsix by hand (src/zip.ts) — code-server installs it
// with `--install-extension`, offline. `vscode` stays external: the extension host provides it.
// Only the co-edit module of @jarvis/core is bundled, not the whole package.
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { buildVsix } from "../src/zip.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// An output directory may be given (the vsix smoke test packs into a scratch dir).
const dist = process.argv[2] ?? join(root, "dist");
await mkdir(dist, { recursive: true });
const coreCoedit = join(root, "..", "core", "src", "collab", "coedit.ts");
const out = await build({
  entryPoints: [join(root, "src", "extension.ts")],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  plugins: [
    {
      name: "jarvis-core-coedit",
      setup(b) {
        b.onResolve({ filter: /^@jarvis\/core$/ }, () => ({ path: coreCoedit }));
      },
    },
  ],
  logLevel: "warning",
});
const js = out.outputFiles[0]?.contents;
if (js === undefined) throw new Error("esbuild produced no output");
const notices = [];
// pnpm keeps lib0 (yjs's one dependency) beside yjs in the store.
const yjsDir = await realpath(join(root, "node_modules", "yjs"));
for (const [pkg, dir] of [
  ["yjs", yjsDir],
  ["lib0", join(yjsDir, "..", "lib0")],
]) {
  notices.push(`${pkg}\n\n${await readFile(join(dir, "LICENSE"), "utf8")}`);
}
const manifest = JSON.parse(await readFile(join(root, "extension.json"), "utf8"));
await writeFile(
  join(dist, "jarvis-coedit.vsix"),
  buildVsix({
    manifest,
    files: [
      { name: "extension.js", data: Buffer.from(js) },
      { name: "THIRD-PARTY-NOTICES.txt", data: Buffer.from(notices.join("\n\n---\n\n")) },
    ],
  }),
);
