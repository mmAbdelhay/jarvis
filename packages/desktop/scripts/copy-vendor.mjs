// Copies the vendored browser libraries into the compiled output.
//
// The renderer's modules are emitted to `dist/renderer/`, but their source
// lives in `renderer/`, so a relative import that is correct in one tree is
// wrong in the other — the exact mismatch that silently killed the renderer
// three times during phase 1 (a `dist/renderer/app.js` importing a path that
// only existed beside the source). Rather than reasoning about `../..`
// hops, the vendor directory is placed at the same relative position in
// both trees, so `./vendor/xterm.mjs` resolves in each.
//
// These are pinned copies of the installed @xterm packages and adhan, checked in so
// the app has no runtime dependency on node_modules' layout and satisfies
// its own `script-src 'self'` CSP, which no CDN or bare specifier could.
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const from = join(here, "..", "renderer", "vendor");
const to = join(here, "..", "dist", "renderer", "vendor");

// Keep the renderer offline and its CSP closed: copy only the latin woff2
// files used by the UI, rather than shipping either font package wholesale.
const fontFiles = [
  ...[400, 500, 600, 700].map((weight) => [
    "@fontsource/manrope",
    `manrope-latin-${weight}-normal.woff2`,
  ]),
  ...[400, 500, 600, 700].map((weight) => [
    "@fontsource/jetbrains-mono",
    `jetbrains-mono-latin-${weight}-normal.woff2`,
  ]),
];
for (const [fontPackage, filename] of fontFiles) {
  const source = join(here, "..", "node_modules", fontPackage, "files", filename);
  await cp(source, join(from, filename));
}

const sourceAdhanPath = join(from, "adhan.mjs");
const adhanHeader = "/*! adhan 4.4.6 — MIT — Copyright (c) Batoul Apps */";
const sourceAdhan = await readFile(sourceAdhanPath, "utf8");
if (!sourceAdhan.startsWith(adhanHeader)) {
  await writeFile(sourceAdhanPath, `${adhanHeader}\n${sourceAdhan}`, "utf8");
}

await mkdir(to, { recursive: true });
await cp(from, to, { recursive: true });
const adhanPath = join(to, "adhan.mjs");
const adhan = await readFile(adhanPath, "utf8");
if (!adhan.startsWith(adhanHeader)) await writeFile(adhanPath, `${adhanHeader}\n${adhan}`, "utf8");

// The app icon, resolved from dist/src/main.js as ../../assets — so it has
// to exist beside the compiled output as well as beside the source.
const assetsFrom = join(here, "..", "assets");
const assetsTo = join(here, "..", "dist", "assets");
await mkdir(assetsTo, { recursive: true });
await cp(assetsFrom, assetsTo, { recursive: true });

// Beta 2 captions: transformers.js (its webpack build bundles onnxruntime-web) and the ONNX
// runtime's WASM, for the on-device Whisper worker. Copied from node_modules into the compiled
// tree only (the worker lives in dist/renderer and imports ./vendor/captions/...), not checked in:
// the wasm alone is 21 MB. The speech model itself is not shipped; it is downloaded on first use.
{
  const hf = join(here, "..", "node_modules", "@huggingface", "transformers", "dist");
  const captions = join(to, "captions");
  await mkdir(captions, { recursive: true });
  for (const name of [
    "transformers.js",
    "ort-wasm-simd-threaded.jsep.mjs",
    "ort-wasm-simd-threaded.jsep.wasm",
  ]) {
    await cp(join(hf, name), join(captions, name));
  }
}
