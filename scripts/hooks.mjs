#!/usr/bin/env node
// `pnpm hooks`: turns on this repository's git hooks, once per clone. Every worktree shares them.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const hooks = resolve(
  root,
  execFileSync("git", ["rev-parse", "--git-path", "hooks"], { cwd: root, encoding: "utf8" }).trim(),
);
const from = join(root, ".githooks", "pre-push");
const to = join(hooks, "pre-push");
if (existsSync(to) && !readFileSync(to, "utf8").includes("scripts/scan.mjs")) {
  console.error(
    `${to} is somebody else's hook: add a call to scripts/scan.mjs --pre-push yourself.`,
  );
  process.exit(1);
}
mkdirSync(hooks, { recursive: true });
copyFileSync(from, to);
chmodSync(to, 0o755);
console.log("Every push from this clone is scanned first.");
