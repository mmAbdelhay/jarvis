// The phone imports @jarvis/wire through its compiled dist/ (package.json "main"). A release
// bundle built from a checkout whose dist was compiled before a newer wire source file (call-ext)
// shipped has no such exports, and the app dies on first use with "undefined is not a function"
// (the beta 2 release APK crashed that way when it opened the call screen). So Metro rebuilds the
// wire dist whenever any of its sources is newer than the compiled index.
const { execFileSync } = require("node:child_process");
const { existsSync, readdirSync, statSync } = require("node:fs");
const path = require("node:path");

/** True when `distMtime` is missing or older than the newest non-test source mtime. */
function wireDistStale(distMtime, srcMtimes) {
  if (distMtime === undefined) return true;
  return srcMtimes.some((m) => m > distMtime);
}

function newestSources(srcDir) {
  return readdirSync(srcDir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"))
    .map((f) => statSync(path.join(srcDir, f)).mtimeMs);
}

function ensureWireDist(repoRoot, run = execFileSync) {
  const srcDir = path.join(repoRoot, "packages", "wire", "src");
  const index = path.join(repoRoot, "packages", "wire", "dist", "index.js");
  if (!existsSync(srcDir)) return false;
  const distMtime = existsSync(index) ? statSync(index).mtimeMs : undefined;
  // The newest file in dist counts too: tsc -b only rewrites what changed.
  const distDir = path.dirname(index);
  const distNewest = existsSync(distDir)
    ? Math.max(0, ...readdirSync(distDir).map((f) => statSync(path.join(distDir, f)).mtimeMs))
    : undefined;
  const stamp = distMtime === undefined ? undefined : Math.min(distMtime, distNewest ?? distMtime);
  if (!wireDistStale(stamp, newestSources(srcDir))) return false;
  try {
    run(
      process.execPath,
      [
        require.resolve("typescript/bin/tsc", { paths: [repoRoot] }),
        "-b",
        path.join(repoRoot, "packages", "wire"),
      ],
      {
        stdio: "inherit",
      },
    );
    return true;
  } catch (e) {
    console.warn(`ensure-wire-dist: could not rebuild packages/wire (${e && e.message})`);
    return false;
  }
}

module.exports = { ensureWireDist, wireDistStale };
