// Bundles src/index.ts (and the pinned partyline core .ts it imports, with ws, zod and the MCP
// server) into one dist/index.mjs that runs under plain Node 24 with no flags. node:* stays
// external, so node:sqlite is the runtime's own. LICENSE-partyline ships beside it.
import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
await mkdir(dist, { recursive: true });
await build({
  entryPoints: [join(root, "src", "index.ts")],
  outfile: join(dist, "index.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["node:*"],
  banner: {
    js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);",
  },
  logLevel: "warning",
});
await copyFile(join(root, "LICENSE-partyline"), join(dist, "LICENSE-partyline"));
