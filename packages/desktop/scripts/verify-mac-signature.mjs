// Fails (exit 1) unless the packaged mac app is validly signed under its own identifier.
// macOS only delivers notifications to a bundle whose signature verifies and whose identifier is
// com.jarvis.desktop; electron-builder signs it ad hoc (`identity: "-"` in electron-builder.yml).
// Run after `electron-builder --mac` (package:mac chains it, so does `pnpm package`).
import { spawnSync } from "node:child_process";

const app = process.argv[2] ?? "release/mac-arm64/Jarvis.app";
const run = (args) => spawnSync("codesign", args, { encoding: "utf8" });

const verify = run(["--verify", "--deep", "--strict", app]);
if (verify.status !== 0) {
  console.error(`codesign --verify failed for ${app}:\n${verify.stderr}`);
  process.exit(1);
}
const info = run(["-dv", app]);
if (!/^Identifier=com\.jarvis\.desktop$/m.test(info.stderr)) {
  console.error(`${app} is not signed as com.jarvis.desktop:\n${info.stderr}`);
  process.exit(1);
}
console.log(`  • signature ok: ${app} (com.jarvis.desktop)`);
