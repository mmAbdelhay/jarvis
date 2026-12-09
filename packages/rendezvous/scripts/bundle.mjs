// Bundles src/worker.ts (with the shared core, verify and the one @jarvis/wire constant it uses)
// into dist/relay-worker.mjs: the single ES module the desktop's Cloudflare relay setup uploads
// as the Worker `jarvis-relay`. No Node built-ins: it runs on workerd. The name cannot collide
// with tsc's own dist/worker.js. An output directory may be given (tests bundle into a scratch dir).
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = process.argv[2] ?? join(root, "dist");
await mkdir(dist, { recursive: true });
const wireSource = join(root, "..", "wire", "src", "index.ts");
const outfile = join(dist, "relay-worker.mjs");
await build({
  entryPoints: [join(root, "src", "worker.ts")],
  outfile,
  bundle: true,
  platform: "neutral",
  format: "esm",
  target: "es2022",
  // @jarvis/wire from its source, so the bundle does not depend on tsc having run first.
  plugins: [
    {
      name: "jarvis-wire-source",
      setup(b) {
        b.onResolve({ filter: /^@jarvis\/wire$/ }, () => ({ path: wireSource }));
      },
    },
  ],
  logLevel: "warning",
});
// A Worker module that reaches for Node or the ws package would deploy and then fail at runtime.
const text = await readFile(outfile, "utf8");
// Static (`from "x"`), side-effect (`import "x"`) and dynamic (`import("x")`) forms, and require.
const NODE_ONLY = /(?:\bfrom|\bimport)\s*\(?\s*["'`](?:node:[^"'`]*|ws)["'`]|\brequire\s*\(/;
if (NODE_ONLY.test(text)) {
  throw new Error("relay-worker.mjs imports a Node-only module");
}
